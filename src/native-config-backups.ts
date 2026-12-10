import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { copyTree } from './native-copy.ts'

const backupId = /^(\d{13})-[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u
const limit = 10

export async function listConfigBackups(root: string) {
  const entries = await readdir(join(root, 'config-backups'), { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return entries.flatMap(entry => {
    const match = entry.isDirectory() && backupId.exec(entry.name)
    return match ? [{ id: entry.name, createdAt: Number(match[1]) }] : []
  }).sort((a, b) => b.createdAt - a.createdAt)
}

export async function snapshotConfig(root: string, config: string) {
  const dir = join(root, 'config-backups')
  await mkdir(dir, { recursive: true })
  const backups = await listConfigBackups(root)
  const createdAt = Math.max(Date.now(), (backups[0]?.createdAt ?? 0) + 1)
  const id = `${createdAt}-${randomUUID()}`
  const stage = await mkdtemp(join(dir, 'snapshot-'))
  try {
    await copyTree(config, stage)
    await rename(stage, join(dir, id))
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
  for (const old of backups.slice(limit - 1)) await rm(join(dir, old.id), { recursive: true, force: true })
  return { id, createdAt }
}

export async function restoreConfigBackup(root: string, config: string, id: unknown, isCurrent?: () => boolean) {
  if (typeof id !== 'string' || !backupId.test(id) || !(await listConfigBackups(root)).some(item => item.id === id)) {
    throw new Error('未找到该账号的配置备份')
  }
  const stage = await mkdtemp(join(root, 'run-'))
  const incoming = join(stage, 'config')
  const saved = join(root, 'saved-config')
  try {
    await copyTree(join(root, 'config-backups', id), incoming)
    if (isCurrent?.() === false) throw new Error('授权已变更')
    await snapshotConfig(root, config)
    if (isCurrent?.() === false) throw new Error('授权已变更')
    // Leave saved-config in place until the restored directory is ready. An
    // interrupted restore can then use the same recovery path as a task run.
    await rename(config, saved)
    try { await rename(incoming, config) }
    catch (error) { await rename(saved, config); throw error }
    await rename(saved, join(stage, 'previous'))
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
