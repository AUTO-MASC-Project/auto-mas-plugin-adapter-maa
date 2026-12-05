import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type { Script } from '@auto-mas/plugin-sdk/server/execution'
import type { RunOptions } from '@auto-mas/plugin-sdk/server/run-lifecycle'
import { assertWindowsProgramIdle, runObservedProcess } from './shared/game-plugins/native.ts'

export async function nativeProgram(value: unknown) {
  if (process.platform !== 'win32') throw new Error('MAA 原生窗口需要 Windows 桌面')
  if (typeof value !== 'string' || !isAbsolute(value) || basename(value).toLowerCase() !== 'maa.exe') throw new Error('请选择 Windows 图形版 MAA.exe')
  const path = await realpath(value)
  for (const file of [path, join(dirname(path), 'MAA.dll'), join(dirname(path), 'MAA.deps.json')]) {
    if (!(await stat(file).catch(() => undefined))?.isFile()) throw new Error('所选目录缺少 Windows 图形版 MAA 组件')
  }
  return path
}

function profileRoot(script: Script, accountId?: unknown) {
  if (typeof accountId !== 'string' || !accountId) throw new Error('请先保存账号，并选择该账号执行原生 MAA')
  const key = createHash('sha256').update(JSON.stringify([script.id, accountId])).digest('hex')
  return join(process.env.LOCALAPPDATA || homedir(), 'AUTO-MASC', 'maa-native', key)
}

async function exists(path: string) {
  return lstat(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
}

export function hasNativeConfig(script: Script, accountId: string) {
  return exists(join(profileRoot(script, accountId), 'editor', 'config', 'gui.new.json'))
}

async function copyTree(from: string, to: string) {
  await cp(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE, preserveTimestamps: true,
    filter: async path => {
      if ((await lstat(path)).isSymbolicLink()) throw new Error('MAA 工作副本不支持符号链接或目录联接：' + basename(path))
      return true
    } })
}

async function copyProgram(command: string, target: string) {
  const source = dirname(command)
  if ((resolve(target) + sep).toLowerCase().startsWith((resolve(source) + sep).toLowerCase())) throw new Error('请从独立的 MAA 安装目录选择程序')
  const omit = new Set(['config', 'debug', 'cache', 'achievement', '.git'])
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (!omit.has(entry.name.toLowerCase())) await copyTree(join(source, entry.name), join(target, entry.name))
  }
}

async function discard(parent: string, path: string) {
  if (dirname(resolve(path)) !== resolve(parent) || !/^(run|init)-[a-zA-Z0-9]+$/.test(basename(path))) throw new Error('临时工作目录无效')
  await rm(path, { recursive: true, force: true })
}

export async function openNativeAccount(script: Script, accountId: string, seed: unknown, release: () => void) {
  const command = await nativeProgram((script.adapterConfig as { guiCommand?: unknown } | undefined)?.guiCommand)
  const root = profileRoot(script, accountId)
  await mkdir(root, { recursive: true })
  const editor = join(root, 'editor'), exe = join(editor, 'MAA.exe')
  await assertWindowsProgramIdle(exe, AbortSignal.timeout(10000))
  if (!await exists(editor)) {
    const temp = await mkdtemp(join(root, 'init-'))
    try {
      await copyProgram(command, temp)
      if (seed === 'installed') {
        await copyTree(join(dirname(command), 'config'), join(temp, 'config'))
      } else if (seed !== 'blank') throw new Error('请选择新建空白配置或从安装目录导入')
      await rename(temp, editor)
    } finally { await discard(root, temp) }
  } else if (seed === 'installed') throw new Error('此账号已有工作副本，请直接编辑')
  // Start-up settings are only forced in the separate unattended run copy.
  const child = spawn(exe, ['--skip-startup-auto-run'], { cwd: editor, detached: true, stdio: 'ignore', shell: false })
  child.once('close', release)
  await new Promise<void>((ok, fail) => { child.once('spawn', ok); child.once('error', fail) })
  child.unref()
}

export async function validateNative(script: Script) {
  const command = await nativeProgram((script.adapterConfig as { guiCommand?: unknown } | undefined)?.guiCommand)
  const root = profileRoot(script, script.accountId)
  const editor = join(root, 'editor')
  if (!await exists(join(editor, 'config', 'gui.new.json'))) throw new Error('请先在该账号点击「用 MAA 编辑」，保存任务并退出窗口')
  return { command, root, editor }
}

export async function runNative(script: Script, options: RunOptions) {
  const { command, root, editor } = await validateNative(script)
  await assertWindowsProgramIdle(join(editor, 'MAA.exe'), options.signal)
  const temp = await mkdtemp(join(root, 'run-'))
  try {
    await copyProgram(command, temp)
    await copyTree(join(editor, 'config'), join(temp, 'config'))
    const file = join(temp, 'config', 'gui.new.json')
    const doc = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    const selected = doc.Configurations?.[doc.Current || 'Default']
    if (!selected || !Array.isArray(selected.TaskQueue) || !selected.TaskQueue.some((task: {IsEnable?: boolean}) => task.IsEnable !== false)) {
      throw new Error('请在原生窗口中启用至少一项任务并保存')
    }
    const gui = selected.Gui ??= {}
    Object.assign(gui.StartUpSettings ??= {}, { RunDirectly: true, StartEmulator: false })
    Object.assign(gui.RuntimeSettings ??= {}, { StartGame: true })
    gui.PostActions = 8 // Exit MAA after the queue completes.
    if (script.address) Object.assign(gui.ConnectSettings ??= {}, { Address: script.address, AutoDetect: false, AlwaysAutoDetect: false })
    if (script.loginAccount) {
      const startup = selected.TaskQueue.find((task: {TaskType?: string; IsEnable?: boolean}) => task.TaskType === 'StartUp' && task.IsEnable !== false)
      if (!startup) throw new Error('指定登录账号时，请在原生配置启用开始唤醒任务')
      startup.AccountName = gui.RuntimeSettings.ClientType === 0 && /^\d{11}$/.test(script.loginAccount)
        ? script.loginAccount.slice(0, 3) + '****' + script.loginAccount.slice(7) : script.loginAccount
      startup.AccountSwitchEnabled = true
    }
    for (const timer of doc.Timers?.List ?? []) timer.IsEnabled = false
    Object.assign(doc.Update ??= {}, { CheckOnSchedule: false, AutoDownloadUpdatePackage: false, AutoInstallUpdatePackage: false })
    await writeFile(file, JSON.stringify(doc))
    options.signal.throwIfAborted()
    let completed = false
    await runObservedProcess({ ...script, command: join(temp, 'MAA.exe'), cwd: temp, args: [] },
      { ...options, log: () => {} }, { directory: join(temp, 'debug'), filenames: /^gui\.log$/i }, {
        get complete() { return completed },
        consume(line) { if (/任务已全部完成|任務已全部完成|All tasks (?:have been )?completed|모든 작업을 완료|全てのタスクが完了/i.test(line)) completed = true },
        finish(error) {
          if (error) throw error
          if (!completed) throw new Error('MAA 已退出，但原生日志未确认任务全部完成')
          options.log('原生 MAA 任务已全部完成')
        },
      })
  } finally { await discard(root, temp) }
}
