import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { copyTree, exists } from './native-copy.ts'
import { migratedInstallationStamp, type NativeProfileRoot } from './native-profiles.ts'
import { listConfigBackups, restoreConfigBackup, snapshotConfig } from './native-config-backups.ts'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type { Script } from '@auto-mas/plugin-sdk/server/execution'
import type { InstallationSnapshot } from '@auto-mas/plugin-sdk/server/environment'
import type { RunOptions, RunTarget } from '@auto-mas/plugin-sdk/server/run-lifecycle'
import { isSixStarLine, maaFailureReason } from './maa-log.ts'
import { nativeTaskQueue, type NativeOverrides, type NativeStartUp } from './native-fight.ts'
import { knownClientType, managedMaaTaskField } from './shared/game-plugins/maa-managed-tasks.ts'
import { assertWindowsProgramIdle, closeRunningPrograms, runObservedProcess } from '@auto-mas/plugin-sdk/server/native-program'
import { runLogger } from '@auto-mas/plugin-sdk/server/logging'

/** The ADB serial of the emulator target the host prepared; other targets leave the connection to the MAA profile. */
export function targetSerial(target: RunTarget | undefined) {
  return target?.kind === 'emulator' ? target.adb.serial : undefined
}

/** Script program kinds: the Windows GUI drives native mode, maa-cli the managed task mode. */
export const maaGuiKind = 'maa-gui'
export const maaCliKind = 'maa-cli'

/** The MAA.exe of a registered `maa-gui` installation. */
export const maaGuiProgram = (installation: Pick<InstallationSnapshot, 'path'>) => join(installation.path, 'MAA.exe')

export const isNativeInstallation = (installation: Pick<InstallationSnapshot, 'kind'> | undefined) => installation?.kind === maaGuiKind

/** MAA.exe of the script's program; throws unless it is a registered `maa-gui` installation. */
export function scriptGuiProgram(script: Pick<Script, 'installation'>) {
  if (!isNativeInstallation(script.installation)) throw new Error('请在托管配置中选择 MAA（图形版）脚本程序')
  return nativeProgram(maaGuiProgram(script.installation!))
}

export async function nativeProgram(value: unknown) {
  if (process.platform !== 'win32') throw new Error('MAA 原生窗口需要 Windows 桌面')
  if (typeof value === 'string') value = value.trim()
  if (typeof value !== 'string' || !isAbsolute(value) || basename(value).toLowerCase() !== 'maa.exe') throw new Error('请选择 Windows 图形版 MAA.exe')
  const path = await realpath(value)
  for (const file of [path, join(dirname(path), 'MAA.dll'), join(dirname(path), 'MAA.deps.json')]) {
    if (!(await stat(file).catch(() => undefined))?.isFile()) throw new Error('所选目录缺少 Windows 图形版 MAA 组件')
  }
  return path
}

export async function nativeAccountStatus(profileRoot: NativeProfileRoot, script: Script, accountId: string) {
  const root = await profileRoot(script.id, accountId)
  return { configured: await exists(join(root, 'editor')), backups: await listConfigBackups(root) }
}

/** The account's saved MAA configuration. During a run the editor directory holds the run's copy instead. */
async function savedConfig(root: string) {
  const saved = join(root, 'saved-config')
  return await exists(saved) ? saved : join(root, 'editor', 'config')
}

/** The task queue and game server of the account's MAA configuration, undefined before MAA saved one. */
export async function nativeAccountConfig(profileRoot: NativeProfileRoot, scriptId: string, accountId: string): Promise<{ tasks: unknown[] } & NativeStartUp | undefined> {
  try {
    const config = await savedConfig(await profileRoot(scriptId, accountId))
    const doc = await readJson(join(config, 'gui.new.json'))
    const selected = doc.Configurations?.[doc.Current || 'Default']
    if (!Array.isArray(selected?.TaskQueue)) return
    const legacy = await readJson(join(config, 'gui.json')).catch(() => undefined)
    const old = legacy?.Configurations?.[legacy.Current || 'Default']
    const runtime = selected.Gui?.RuntimeSettings
    return { tasks: selected.TaskQueue, client: knownClientType(runtime?.ClientType) ?? knownClientType(old?.['Start.ClientType']) }
  } catch { return }
}

/** The game server override in MAA's own spelling: a client type name, or the number older versions store (0 is the official server). */
function clientTypeValue(current: unknown, value: string) {
  if (typeof current === 'string') return value
  if (typeof current === 'number' && value === 'Official') return 0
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

async function readJson(path: string) {
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
}

async function saveJson(path: string, value: unknown) {
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(value))
    await rename(temp, path)
  } finally { await rm(temp, { force: true }) }
}

// Older WPF versions keep the task queue in gui.new.json and the launch flags as strings in gui.json.
async function configureWindow(directory: string, run?: Script, address?: string, overrides?: NativeOverrides, log?: (line: string) => void) {
  const config = join(directory, 'config')
  const modern = join(config, 'gui.new.json')
  const legacy = join(config, 'gui.json')
  const { client_type: clientType, start_game_enabled: startGame } = overrides?.tasks.StartUp ?? {}
  let officialClient = false
  let clientWritten = false
  if (await exists(legacy)) {
    const doc = await readJson(legacy)
    const selected = doc.Configurations?.[doc.Current || 'Default']
    if (selected) {
      selected['Start.RunDirectly'] = run ? 'True' : 'False'
      selected['Start.OpenEmulatorAfterLaunch'] = 'False'
      if (run && typeof clientType === 'string' && typeof selected['Start.ClientType'] === 'string') {
        selected['Start.ClientType'] = clientType
        clientWritten = true
      }
      officialClient = selected['Start.ClientType'] === 'Official'
      if (run) {
        // Unattended runs start the game unless the account's 自动启动游戏 says otherwise.
        selected['Start.StartGame'] = typeof startGame === 'boolean' && !startGame ? 'False' : 'True'
        selected['MainFunction.PostActions'] = '8'
        if (address) Object.assign(selected, { 'Connect.Address': address, 'Connect.AutoDetect': 'False', 'Connect.AlwaysAutoDetect': 'False' })
      }
    }
    const global = doc.Global ??= {}
    if (!run) global['Start.MinimizeDirectly'] = 'False'
    for (const key of Object.keys(global)) if (/^Timer\.Timer\d+$/.test(key)) global[key] = 'False'
    for (const key of ['StartupUpdateCheck', 'ScheduledUpdateCheck', 'AutoDownloadUpdatePackage', 'AutoInstallUpdatePackage']) global['VersionUpdate.' + key] = 'False'
    await saveJson(legacy, doc)
  }
  if (!await exists(modern) && !run) return // MAA creates its initial configuration on first launch.
  const doc = await readJson(modern)
  const selected = doc.Configurations?.[doc.Current || 'Default']
  if (!selected) throw new Error('无法读取 MAA 当前选中的原生配置')
  const gui = selected.Gui ??= {}
  Object.assign(gui.StartUpSettings ??= {}, { RunDirectly: !!run, StartEmulator: false })
  if (run) {
    if (!Array.isArray(selected.TaskQueue)) throw new Error('请在原生窗口中启用至少一项任务并保存')
    if (overrides) selected.TaskQueue = nativeTaskQueue(selected.TaskQueue, overrides, log)
    const tasks = selected.TaskQueue
    if (!tasks.some((task: { IsEnable?: unknown } | null) => task && task.IsEnable !== false)) throw new Error('没有启用任何 MAA 任务，请在账号的「MAA 任务」或原生窗口中启用至少一项')
    const runtime = gui.RuntimeSettings ??= {}
    // Unattended runs start the game unless the account's 自动启动游戏 says otherwise.
    runtime.StartGame = typeof startGame === 'boolean' ? startGame : true
    if (typeof clientType === 'string' && Object.hasOwn(runtime, 'ClientType')) {
      const value = clientTypeValue(runtime.ClientType, clientType)
      if (value !== undefined) {
        runtime.ClientType = value
        clientWritten = true
      }
    }
    if (typeof clientType === 'string' && !clientWritten) {
      log?.(`「开始唤醒 · ${managedMaaTaskField('StartUp', 'client_type')}」本次未能写入：MAA 中没有这一项或格式不同`)
    }
    gui.PostActions = 8 // ExitSelf
    if (address) Object.assign(gui.ConnectSettings ??= {}, { Address: address, AutoDetect: false, AlwaysAutoDetect: false })
    if (run.loginAccount) {
      const startup = tasks.find((task: { TaskType?: unknown; IsEnable?: unknown } | null) => task?.TaskType === 'StartUp' && task.IsEnable !== false)
      if (!startup) throw new Error('指定登录账号时，请在原生配置启用开始唤醒任务')
      const official = gui.RuntimeSettings.ClientType === undefined ? officialClient : [0, 'Official'].includes(gui.RuntimeSettings.ClientType)
      startup.AccountName = official && /^\d{11}$/.test(run.loginAccount)
        ? run.loginAccount.slice(0, 3) + '****' + run.loginAccount.slice(7) : run.loginAccount
      startup.AccountSwitchEnabled = true
    }
  } else {
    (doc.Gui ??= {}).MinimizeOnStartup = false
  }
  for (const timer of Object.values(doc.Timers?.List ?? doc.Timers ?? {})) {
    if (timer && typeof timer === 'object' && 'IsEnabled' in timer) timer.IsEnabled = false
  }
  Object.assign(doc.Update ??= {}, { CheckOnStartup: false, CheckOnSchedule: false, AutoDownloadUpdatePackage: false, AutoInstallUpdatePackage: false })
  if (doc.VersionUpdate) Object.assign(doc.VersionUpdate, { UpdateCheck: false, UpdateAutoCheck: false, AutoDownloadUpdatePackage: false, AutoInstallUpdatePackage: false })
  await saveJson(modern, doc)
}

async function installationStamp(command: string) {
  const library = await stat(join(dirname(command), 'MAA.dll'))
  const core = await stat(join(dirname(command), 'MaaCore.dll')).catch(() => undefined)
  return JSON.stringify([command, library.size, library.mtimeMs, core?.size, core?.mtimeMs])
}

async function refreshEditor(command: string, root: string, editor: string) {
  const stamp = await installationStamp(command)
  const marker = join(root, 'installation.json')
  const existing = await exists(marker)
  const previous = existing ? await readFile(marker, 'utf8') : await migratedInstallationStamp(editor)
  if (previous === stamp && existing) return
  if (previous !== stamp) await copyProgram(command, editor)
  await writeFile(marker, stamp)
}

// A terminated host may leave the run configuration mounted. The saved directory is always
// the editor's original, even if termination occurred between the two directory renames.
async function restoreEditorConfig(root: string, editor: string) {
  const saved = join(root, 'saved-config')
  if (!await exists(saved)) return
  const config = join(editor, 'config')
  const trash = await mkdtemp(join(root, 'run-'))
  try {
    if (await exists(config)) await rename(config, join(trash, 'config'))
    await rename(saved, config)
  } finally { await discard(root, trash) }
}

export async function openNativeAccount(profileRoot: NativeProfileRoot, script: Script, accountId: string, seed: unknown, release: () => void, isCurrent?: () => boolean) {
  const command = await scriptGuiProgram(script)
  const root = await profileRoot(script.id, accountId)
  const editor = join(root, 'editor'), exe = join(editor, 'MAA.exe')
  await assertWindowsProgramIdle(exe, AbortSignal.timeout(10000))
  if (!await exists(editor)) {
    const temp = await mkdtemp(join(root, 'init-'))
    try {
      await copyProgram(command, temp)
      if (seed === 'installed') {
        await copyTree(join(dirname(command), 'config'), join(temp, 'config'))
      } else if (seed === 'blank') {
        // A valid empty legacy shell avoids the corrupt-config warning on MAA 6.12.
        // Leave gui.new.json absent so WPF creates its own version-specific default task list.
        await mkdir(join(temp, 'config'))
        await saveJson(join(temp, 'config', 'gui.json'), { Current: 'Default', Configurations: { Default: {} }, Global: {} })
      } else throw new Error('请选择新建空白配置或从安装目录导入')
      await configureWindow(temp)
      await rename(temp, editor)
      await writeFile(join(root, 'installation.json'), await installationStamp(command))
    } finally { await discard(root, temp) }
  } else {
    if (seed === 'installed') throw new Error('此账号已有工作副本，请直接编辑')
    await restoreEditorConfig(root, editor)
    await refreshEditor(command, root, editor)
    const config = join(editor, 'config')
    if (await exists(join(config, 'gui.new.json'))) await snapshotConfig(root, config)
    await configureWindow(editor)
  }
  const backups = await listConfigBackups(root)
  if (isCurrent?.() === false) throw new Error('授权已变更')
  const child = spawn(exe, ['--skip-startup-auto-run'], { cwd: editor, detached: true, stdio: 'ignore', shell: false })
  child.once('close', release)
  await new Promise<void>((ok, fail) => { child.once('spawn', ok); child.once('error', fail) })
  child.unref()
  return backups
}

export async function restoreNativeAccount(profileRoot: NativeProfileRoot, script: Script, accountId: string, backupId: unknown, isCurrent?: () => boolean) {
  const root = await profileRoot(script.id, accountId)
  const editor = join(root, 'editor')
  await assertWindowsProgramIdle(join(editor, 'MAA.exe'), AbortSignal.timeout(10000))
  if (isCurrent?.() === false) throw new Error('授权已变更')
  await restoreEditorConfig(root, editor)
  await restoreConfigBackup(root, join(editor, 'config'), backupId, isCurrent)
  return listConfigBackups(root)
}

export async function validateNative(profileRoot: NativeProfileRoot, script: Script) {
  const command = await scriptGuiProgram(script)
  const root = await profileRoot(script.id, script.accountId)
  const editor = join(root, 'editor')
  if (!await exists(join(editor, 'config', 'gui.new.json')) && !await exists(join(root, 'saved-config', 'gui.new.json'))) throw new Error('请先在该账号点击「用 MAA 编辑」，保存任务并退出窗口')
  return { command, root, editor }
}

export async function runNative(profileRoot: NativeProfileRoot, script: Script, options: RunOptions, overrides?: NativeOverrides) {
  const logger = runLogger(options)
  const { command, root, editor } = await validateNative(profileRoot, script)
  await closeRunningPrograms([join(editor, 'MAA.exe')], { signal: options.signal, logger, executionTarget: script.executionTarget })
  if (await exists(join(root, 'saved-config'))) logger.warn('上次运行没有正常收尾，先还原此账号的 MAA 配置')
  await restoreEditorConfig(root, editor)
  await refreshEditor(command, root, editor)
  const config = join(editor, 'config')
  const temp = await mkdtemp(join(root, 'run-'))
  let mounted = false
  try {
    await copyTree(config, join(temp, 'config'))
    await configureWindow(temp, script, targetSerial(options.target), overrides, logger.warn)
    logger.debug(`使用图形版 MAA${script.installation?.version ? ` ${script.installation.version}` : ''}，本次配置已写入账号工作副本`)
    options.signal.throwIfAborted()
    await rename(config, join(root, 'saved-config'))
    mounted = true
    await rename(join(temp, 'config'), config)
    let completed = false
    const seen: string[] = []
    let sixStar = false
    const login = (script as { loginAccount?: unknown }).loginAccount
    // The GUI log is shown so the timeline and result work, but the login selector and local paths stay private.
    const clean = (line: string) => {
      let text = typeof login === 'string' && login ? line.replaceAll(login, '[已隐藏账号]') : line
      text = text.replace(/[A-Za-z]:\\[^\s"'<>|]+/gu, '[路径]')
      return text
    }
    await runObservedProcess({ ...script, command: join(editor, 'MAA.exe'), cwd: editor, args: [] },
      { ...options, log: line => {
        const text = clean(line)
        if (seen.length < 1000) seen.push(text)
        if (!sixStar && isSixStarLine(text)) {
          sixStar = true
          options.notice?.({ key: 'six-star', title: '喜报：公招出六星', body: '本次自动代理的公开招募出现了六星干员。' })
        }
        options.log(text)
      } }, { directory: join(editor, 'debug'), filenames: /^gui\.log$/i }, {
        get complete() { return completed },
        consume(line, source) {
          if (source === 'file' && /任务已全部完成|任務已全部完成|All (?:task\(s\)|tasks) (?:have been )?completed|모든 작업을 완료|(?:すべて|全て)のタスクが完了/i.test(line)) completed = true
        },
        finish(error) {
          const reason = maaFailureReason(seen)
          if (error) {
            if (reason && error instanceof Error && !error.message.includes(reason)) error.message = `${error.message}（${reason}）`
            throw error
          }
          if (!completed) throw new Error(`MAA 已退出，但原生日志未确认任务全部完成${reason ? `（${reason}）` : ''}`)
          logger.debug('原生 MAA 任务已全部完成')
        },
      })
  } finally {
    try { if (mounted) await restoreEditorConfig(root, editor) }
    finally { await discard(root, temp) }
  }
}
