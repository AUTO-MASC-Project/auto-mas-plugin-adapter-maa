import { createHash, hash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { cp, lstat, readFile, readdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createScanner, SyntaxKind } from 'jsonc-parser'

export async function exists(path: string) {
  return lstat(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
}

export async function copyTree(from: string, to: string, omit?: string) {
  await cp(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE, preserveTimestamps: true,
    filter: async path => {
      if (omit && relative(path, omit) === '') return false
      if ((await lstat(path)).isSymbolicLink()) throw new Error('MAA 工作副本不支持符号链接或目录联接：' + path)
      return true
    } })
}

export function inside(parent: string, path: string) {
  const suffix = relative(parent, path)
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep)
}

type Relocation = { from: string; to: string }

function relocateJson(input: string, paths: Relocation[]) {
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
  return offset ? output + input.slice(offset) : undefined
}

type Entry = { directory: boolean; size: bigint; modified: bigint; changed: bigint; digest?: string; relocated?: string }

async function fileDigest(path: string) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path)) digest.update(chunk)
  return digest.digest('hex')
}

// Snapshot the effective editor. During an interrupted run, saved-config is the authoritative config.
async function inventory(editor: string, saved: string | undefined, paths: Relocation[] = []) {
  const entries = new Map<string, Entry>()
  async function visit(path: string, name: string) {
    const info = await lstat(path, { bigint: true })
    if (!info.isDirectory() && !info.isFile()) throw new Error('MAA 工作副本不支持链接或特殊文件：' + path)
    const entry: Entry = { directory: info.isDirectory(), size: info.size, modified: info.mtimeNs, changed: info.ctimeNs }
    if (name) entries.set(name, entry)
    if (entry.directory) {
      for (const child of await readdir(path)) {
        if (!name && saved && relative('config', child) === '') continue
        await visit(join(path, child), join(name, child))
      }
    } else if (inside('config', name)) {
      if (paths.length && /\.jsonc?$/iu.test(name)) {
        const bytes = await readFile(path)
        entry.digest = hash('sha256', bytes)
        const mapped = relocateJson(bytes.toString('utf8'), paths)
        if (mapped !== undefined) entry.relocated = hash('sha256', mapped)
      } else entry.digest = await fileDigest(path)
    }
  }
  if (await exists(editor)) await visit(editor, '')
  if (saved) await visit(saved, 'config')
  return entries
}

export async function copyNativeProfile(source: string, stage: string, editor: string, candidates: Set<string>) {
  const oldEditor = join(source, 'editor'), saved = join(source, 'saved-config')
  const hasEditor = await exists(oldEditor), hasSaved = await exists(saved)
  if (!hasEditor && !hasSaved) throw new Error('MAA 旧账号配置已移动，请重试：' + source)
  // A copied data directory or a junction can leave absolute paths using an earlier spelling.
  const paths = [...new Set([...candidates, source])].flatMap(base => [
    { from: join(base, 'editor'), to: editor },
    { from: join(base, 'saved-config'), to: join(editor, 'config') },
  ])
  const before = await inventory(oldEditor, hasSaved ? saved : undefined, paths)
  if (hasEditor) await copyTree(oldEditor, stage, hasSaved ? join(oldEditor, 'config') : undefined)
  if (hasSaved) await copyTree(saved, join(stage, 'config'))
  for (const [name, entry] of before) {
    if (!entry.relocated) continue
    const target = join(stage, name)
    const mapped = relocateJson(await readFile(target, 'utf8'), paths)
    if (mapped !== undefined) await writeFile(target, mapped)
  }
  const copied = await inventory(stage, undefined)
  if (copied.size !== before.size) throw new Error('MAA 迁移副本的文件清单与原目录不一致：' + source)
  for (const [name, expected] of before) {
    const actual = copied.get(name)
    if (!actual || actual.directory !== expected.directory || (!expected.directory &&
      (expected.digest ? actual.digest !== (expected.relocated ?? expected.digest) : actual.size !== expected.size))) {
      throw new Error('MAA 迁移副本校验失败：' + name)
    }
  }
  const sameLayout = hasEditor === await exists(oldEditor) && hasSaved === await exists(saved)
  if (!sameLayout || !isDeepStrictEqual(before, await inventory(oldEditor, hasSaved ? saved : undefined, paths))) {
    throw new Error('MAA 旧账号文件在迁移过程中发生变化，请关闭写入程序后重试：' + source)
  }
}
