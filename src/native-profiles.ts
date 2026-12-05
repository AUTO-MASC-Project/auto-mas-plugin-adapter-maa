import { constants } from 'node:fs'
import { cp, lstat, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createScanner, SyntaxKind } from 'jsonc-parser'
import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import { assertWindowsProgramIdle } from './shared/game-plugins/native.ts'

export type NativeProfileRoot = (scriptId: string, accountId?: string) => Promise<string>

export async function exists(path: string) {
  return lstat(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
}

export async function copyTree(from: string, to: string, omit?: string) {
  await cp(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE, preserveTimestamps: true,
    filter: async path => {
      if (path === omit) return false
      if ((await lstat(path)).isSymbolicLink()) throw new Error('MAA 工作副本不支持符号链接或目录联接：' + path)
      return true
    } })
}

function inside(parent: string, path: string) {
  const suffix = relative(parent, path)
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep)
}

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

type Relocation = { from: string; to: string }

async function relocateConfig(directory: string, paths: Relocation[]) {
  if (!await exists(directory)) return
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) { await relocateConfig(path, paths); continue }
    if (!/\.jsonc?$/iu.test(entry.name)) continue
    const input = await readFile(path, 'utf8')
    const scanner = createScanner(input, true)
    let output = '', offset = 0
    for (let token = scanner.scan(); token !== SyntaxKind.EOF; token = scanner.scan()) {
      if (token !== SyntaxKind.StringLiteral) continue
      const value = scanner.getTokenValue()
      if (!isAbsolute(value)) continue
      const match = paths.find(path => inside(path.from, value))
      if (!match) continue
      const mapped = join(match.to, relative(match.from, value))
      output += input.slice(offset, scanner.getTokenOffset()) + JSON.stringify(mapped)
      offset = scanner.getTokenOffset() + scanner.getTokenLength()
    }
    if (offset) await writeFile(path, output + input.slice(offset))
  }
}

const migrationMark = '.masc-migrated.json'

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
  const oldEditor = join(source, 'editor'), saved = join(source, 'saved-config')
  if (inside(source, await realpath(root))) throw new Error('Runtime 数据目录不能位于旧 MAA 账号目录内部：' + source)
  if (process.platform === 'win32' && await exists(join(oldEditor, 'MAA.exe'))) {
    await assertWindowsProgramIdle(join(oldEditor, 'MAA.exe'), AbortSignal.timeout(10000))
  }
  const stage = await mkdtemp(join(root, 'init-'))
  try {
    const hasSaved = await exists(saved)
    if (await exists(oldEditor)) await copyTree(oldEditor, stage, hasSaved ? join(oldEditor, 'config') : undefined)
    if (hasSaved) await copyTree(saved, join(stage, 'config'))
    // A copied data directory or a junction can leave absolute paths using an earlier spelling.
    const paths = [...new Set([...candidates, source])].flatMap(base => [
      { from: join(base, 'editor'), to: editor },
      { from: join(base, 'saved-config'), to: join(editor, 'config') },
    ])
    await relocateConfig(join(stage, 'config'), paths)
    await writeFile(join(stage, migrationMark), JSON.stringify({ source }), { flag: 'wx' })
    try { await rename(stage, editor) }
    catch (error) { if (!await exists(join(editor, migrationMark))) throw error }
  } finally {
    await rm(stage, { recursive: true, force: true })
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
