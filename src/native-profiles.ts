import { lstat, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { copyNativeProfile, exists, inside } from './native-copy.ts'
import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import { assertWindowsProgramIdle } from '@auto-mas/plugin-sdk/server/native-program'

export type NativeProfileRoot = (scriptId: string, accountId?: string) => Promise<string>

async function physicalPath(path: string): Promise<string> {
  try { return await realpath(path) }
  catch (error) {
    const parent = dirname(path)
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) throw error
    return join(await physicalPath(parent), basename(path))
  }
}

async function assertPersistent(path: string) {
  const temps = [tmpdir(), process.env.TEMP, process.env.TMP, process.env.TMPDIR].filter((dir): dir is string => !!dir)
  const actual = await physicalPath(resolve(path))
  for (const temp of new Set(temps)) {
    if (inside(resolve(temp), path) || (await exists(temp) && inside(await realpath(temp), actual))) {
      throw new Error('MAA 原生窗口需要持久工作目录，请在 Runtime 中选择系统临时目录以外的数据目录：' + path)
    }
  }
}

const migrationMark = '.masc-migrated.json'

export async function migratedInstallationStamp(editor: string): Promise<string | undefined> {
  const mark = join(editor, migrationMark)
  if (!await exists(mark)) return
  return JSON.parse(await readFile(mark, 'utf8')).installation
}

async function publishEditor(stage: string, editor: string) {
  for (let attempt = 0; ; attempt++) {
    try { await rename(stage, editor); return }
    catch (error) {
      if (await exists(join(editor, migrationMark))) return
      const code = (error as NodeJS.ErrnoException).code
      if (attempt === 3 || (code !== 'EPERM' && code !== 'EBUSY') || await exists(editor)) throw error
      await wait(100 * (attempt + 1))
    }
  }
}

async function migrate(root: string, dataDir: string) {
  const editor = join(root, 'editor')
  if (await exists(join(editor, migrationMark))) return
  const homes = [dataDir, join(homedir(), '.cordis-mas'), join(homedir(), 'AUTO-MASC')]
  if (process.env.LOCALAPPDATA) homes.push(join(process.env.LOCALAPPDATA, 'AUTO-MASC'))
  const sources: string[] = []
  const candidates = new Set(homes.map(home => join(home, 'maa-native', basename(root))))
  for (const source of candidates) {
    if (!await exists(join(source, 'editor')) && !await exists(join(source, 'saved-config'))) continue
    const actual = await realpath(source)
    if (!sources.some(path => relative(path, actual) === '')) sources.push(actual)
  }
  if (!sources.length) return
  // A concurrent migration may have published the editor while this caller was looking for sources.
  if (await exists(join(editor, migrationMark))) return
  if (sources.length > 1 || await exists(editor) || await exists(join(root, 'saved-config'))) {
    throw new Error('发现多个 MAA 账号工作副本。请备份并移开不使用的副本，然后重试。新目录：' + root + '；旧目录：' + sources.join('、'))
  }
  const source = sources[0]
  const oldEditor = join(source, 'editor')
  if (inside(source, await realpath(root))) throw new Error('Runtime 数据目录不能位于旧 MAA 账号目录内部：' + source)
  if (process.platform === 'win32' && await exists(join(oldEditor, 'MAA.exe'))) {
    await assertWindowsProgramIdle(join(oldEditor, 'MAA.exe'), AbortSignal.timeout(10000))
  }
  const stage = await mkdtemp(join(root, 'init-'))
  try {
    const originalStamp = join(source, 'installation.json')
    const readStamp = async () => {
      if (!await exists(originalStamp)) return
      if (!(await lstat(originalStamp)).isFile()) throw new Error('MAA 安装记录必须是普通文件：' + originalStamp)
      return readFile(originalStamp, 'utf8')
    }
    const installation = await readStamp()
    await copyNativeProfile(source, stage, editor, candidates)
    if (installation !== await readStamp()) throw new Error('MAA 安装记录在迁移过程中发生变化，请重试：' + source)
    await writeFile(join(stage, migrationMark), JSON.stringify({ source, installation }), { flag: 'wx' })
    await publishEditor(stage, editor)
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
}

export function createNativeProfileRoot(files: PluginFiles, dataDir: string): NativeProfileRoot {
  const pending = new Map<string, Promise<void>>()
  return async (scriptId, accountId) => {
    if (!accountId) throw new Error('请先保存账号，并选择该账号执行原生 MAA')
    await assertPersistent(dataDir)
    const root = await files.account(scriptId, accountId)
    let migration = pending.get(root)
    if (!migration) {
      migration = migrate(root, dataDir).finally(() => pending.delete(root))
      pending.set(root, migration)
    }
    await migration
    return root
  }
}
