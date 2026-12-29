import type { Field } from '@auto-mas/plugin-sdk/server/fields'
import type { FieldForm, FormAction, FormBlock } from '@auto-mas/plugin-sdk/server/field-forms'
import type { TaskRow } from './shared/game-plugins/maa-managed-tasks.ts'

/** What the rows show: MAA's own configuration, the account's maa-cli task file, or the defaults of tasks MASuzuran generates. */
type Template = 'native' | 'file' | 'unreadable' | undefined
/** The native MAA window of an account, for callers who may open it. */
export type NativeWindow = { configured: boolean; backups: readonly { id: string; createdAt: number }[] }

const overrideNote = '本页的设置在托管运行时覆盖 MAA 中的同名设置，不写回 MAA 窗口。填写的项优先，留空的项沿用 MAA。'
const overrides = {
  native: { hint: '已覆盖 MAA 中的设置', reset: '全部沿用 MAA' },
  file: { hint: '已覆盖任务文件中的设置', reset: '全部沿用任务文件' },
}
const notices: Record<'file' | 'unreadable' | 'none', FormBlock> = {
  file: { type: 'notice', text: '此账号以 maa-cli 任务文件为模板，下方显示任务文件中的值。本页的设置在托管运行时覆盖任务文件中的同名设置，不写回任务文件。填写的项优先，留空的项沿用 MAA。' },
  unreadable: { type: 'notice', tone: 'warning', text: '此账号以 maa-cli 任务文件为模板，但现在无法读取该文件，下方显示默认值。托管运行时仍以任务文件为模板，本页填写的项覆盖其中的同名设置。' },
  none: { type: 'notice', text: '改动只应用到此账号的运行。' },
}

/** A template value that is not known shows nothing, so choosing the default is still a choice. */
function rowField({ key, label, kind, min, max, options, unknown }: TaskRow['fields'][number]): Field {
  const common = { key, label, ...unknown ? { inherit: '沿用模板' } : {} }
  if (kind === 'number') return { ...common, kind, min, max }
  return kind === 'select' ? { ...common, kind, options } : { ...common, kind }
}

/** One block per task. Its key is the task's key, so the value of the form is `taskSettings` as runs read it. */
function taskBlock(row: TaskRow, template: Template): FormBlock {
  // Stage, sanity potions, series, remaining sanity and annihilation are account fields that plans can change per day.
  const description = [row.note, row.key === 'Fight' ? '关卡与消耗在「理智作战」分组中设置' : undefined].filter(Boolean).join(' · ')
  return {
    type: 'fields', key: row.key, title: row.label, ...description ? { description } : {},
    fields: row.fields.map(rowField),
    values: Object.fromEntries(row.fields.filter(field => !field.unknown).map(field => [field.key, field.value])),
    ...row.fields.some(field => field.key === 'enable') ? { status: 'enable' } : {},
    ...template === 'native' || template === 'file' ? { overrides: overrides[template] } : {},
  }
}

export function managedTaskForm(tasks: readonly TaskRow[], template?: 'file' | 'unreadable'): FieldForm {
  return { blocks: [notices[template ?? 'none'], ...tasks.map(task => taskBlock(task, template))] }
}

/** `window` is left out for callers who may not open MAA on the host. */
export function nativeTaskForm(tasks: readonly TaskRow[], saved: boolean, window?: NativeWindow): FieldForm {
  const blocks = tasks.map(task => taskBlock(task, 'native'))
  if (!saved) return { blocks: [{ type: 'notice', text: '先保存账号，再打开 MAA 配置。' }, ...blocks] }
  if (!window) return { blocks: [{ type: 'notice', text: tasks.length ? overrideNote : '此账号的 MAA 配置尚未准备好，暂时没有可调整的任务。' }, ...blocks] }
  const open = (label: string, seed: 'blank' | 'installed'): FormAction => ({ id: 'maa.native.open', label, input: { seed } })
  return { blocks: [
    { type: 'actions', items: window.configured ? [open('用 MAA 编辑', 'blank')]
      : [open('用 MAA 编辑（新建空白配置）', 'blank'), open('从安装目录配置开始', 'installed')] },
    { type: 'notice', text: `在后端 Windows 桌面编辑。退出 MAA 后，下次托管以此账号的 MAA 配置为模板。${overrideNote}` },
    ...window.backups.length ? [{ type: 'actions' as const, items: [{
      id: 'maa.native.restore', label: '恢复模板', confirm: '当前模板会先保存为备份。请关闭 MAA 窗口后恢复。',
      fields: [{ key: 'backupId', label: 'MAA 模板备份', kind: 'select' as const, required: true, hint: '每次用 MAA 编辑前保存的 MAA 配置，托管运行以它为模板。',
        options: window.backups.map(({ id, createdAt }) => ({ value: id, label: new Date(createdAt).toLocaleString('zh-CN', { hour12: false }) })) }],
    }] }] : [],
    ...blocks,
  ], reload: '重新读取' }
}
