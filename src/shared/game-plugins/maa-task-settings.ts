import { createHash } from 'node:crypto'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'

type Value = boolean | string | number
type Field = { key: string; label: string; kind: 'boolean' | 'string' | 'number'; value: Value; min?: number; max?: number }
type Task = { index: number; label: string; fields: Field[]; note?: string }
const labels = new Map(Object.entries({ Fight: '理智作战', Infrast: '基建换班', Recruit: '公开招募', Mall: '信用收支', Award: '领取奖励' }))
const enable: Field = { key: 'enable', label: '启用任务', kind: 'boolean', value: true }
const fight: Field[] = [
  { key: 'stage', label: '关卡（留空使用当前关卡）', kind: 'string', value: '' },
  { key: 'medicine', label: '理智药上限', kind: 'number', value: 0, min: 0, max: 9999 },
  { key: 'series', label: '连战次数（−1 保持，0 自动）', kind: 'number', value: 1, min: -1, max: 10 },
  { key: 'times', label: '作战次数上限', kind: 'number', value: 2147483647, min: 0, max: 2147483647 },
]

function object(value: unknown): value is Input {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function valid(field: Field, value: unknown): value is Value {
  if (field.kind === 'number') return typeof value === 'number' && Number.isInteger(value) && value >= field.min! && value <= field.max!
  if (field.kind === 'string') return typeof value === 'string' && value.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(value)
  return typeof value === 'boolean'
}

export function describeMaaTasks(name: string, template: Input) {
  if (!Array.isArray(template.tasks)) throw new Error('MAA 任务文件缺少 tasks 列表')
  const tasks: Task[] = []
  for (const [index, entry] of template.tasks.entries()) {
    if (!object(entry) || typeof entry.type !== 'string') continue
    const typeLabel = labels.get(entry.type)
    if (!typeLabel) continue
    const label = typeof entry.name === 'string' && entry.name.trim() ? `${entry.name} · ${typeLabel}` : typeLabel
    const row: Task = { index, label, fields: [] }
    tasks.push(row)
    if (entry.condition !== undefined || (entry.variants !== undefined && (!Array.isArray(entry.variants) || entry.variants.length))) {
      row.note = '此任务含条件或变体，请在任务文件中编辑。'
      continue
    }
    const params = entry.params === undefined ? {} : entry.params
    if (!object(params)) {
      row.note = '此任务的参数格式无法在此编辑。'
      continue
    }
    for (const field of entry.type === 'Fight' ? [enable, ...fight] : [enable]) {
      if (field.key === 'times' && !Object.hasOwn(params, field.key)) continue
      const value = Object.hasOwn(params, field.key) ? params[field.key] : field.value
      if (valid(field, value)) row.fields.push({ ...field, value })
      else row.note = '部分参数由任务文件动态决定或超出编辑范围，已保留原设置。'
    }
  }
  return { name, revision: createHash('sha256').update(JSON.stringify([name, template])).digest('hex'), tasks }
}

export function applyMaaOverrides(name: string, template: Input, raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 128 * 1024) throw new Error('MAA 任务覆写格式无效')
  let patch: unknown
  try { patch = JSON.parse(raw) } catch { throw new Error('MAA 任务覆写必须是有效的 JSON') }
  if (!object(patch) || typeof patch.revision !== 'string' || !/^[a-f\d]{64}$/u.test(patch.revision) ||
      !object(patch.changes) || Object.keys(patch).some(key => key !== 'revision' && key !== 'changes')) {
    throw new Error('MAA 任务覆写格式无效')
  }
  const settings = describeMaaTasks(name, template)
  if (settings.revision !== patch.revision) throw new Error('MAA 任务文件已变化，请重新读取并确认任务设置')
  const rows = new Map(settings.tasks.map(task => [String(task.index), task]))
  const tasks = [...template.tasks as Input[]]
  for (const [index, changes] of Object.entries(patch.changes)) {
    const row = rows.get(index)
    if (!row || !object(changes) || !Object.keys(changes).length) throw new Error('MAA 任务覆写包含不可编辑的任务')
    const entry = tasks[row.index]
    const params = { ...entry.params as Input }
    for (const [key, value] of Object.entries(changes)) {
      const field = row.fields.find(item => item.key === key)
      if (!field || !valid(field, value)) throw new Error('MAA 任务覆写包含不可编辑或无效的参数')
      params[key] = value
    }
    tasks[row.index] = { ...entry, params }
  }
  return { ...template, tasks }
}
