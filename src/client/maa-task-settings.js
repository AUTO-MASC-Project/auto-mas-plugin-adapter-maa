// Field editor for `taskSettings` (editor 'maa-task-settings'). Drawn by the console through context.render, so it needs no build step.

const backupDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
const overrideNote = '本页的设置在托管运行时覆盖 MAA 中的同名设置，不写回 MAA 窗口。填写的项优先，留空的项沿用 MAA。'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isScalar(value) {
  return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
}

/** Saved overrides: `{}` when empty, `null` when the stored text cannot be edited here. */
function readSettings(value) {
  if (typeof value !== 'string' || !value.trim()) return {}
  try {
    const data = JSON.parse(value)
    if (isRecord(data) && Object.values(data).every(task => isRecord(task) && Object.values(task).every(isScalar))) return data
  } catch {
    return null
  }
  return null
}

function errorMessage(cause) {
  return cause instanceof Error && cause.name === 'ApiError' ? cause.message : '无法连接到 AUTO-MASC 服务。'
}

export function mount(element, initialContext) {
  let context = initialContext
  let modelValue = context.modelValue ?? ''
  let settings
  let loading = false
  let error = ''
  let notice = ''
  let selectedBackup = ''
  let opening = false
  let restoring = false
  let saved = {}
  let settingsRequest
  let disposed = false

  const draft = () => readSettings(modelValue)

  /** The shown value: the override, else the template's; a template value that is not known shows nothing. */
  function fieldValue(task, field) {
    const values = draft()?.[task.key]
    return values && Object.hasOwn(values, field.key) ? values[field.key] : field.unknown ? undefined : field.value
  }

  async function load() {
    settingsRequest?.abort()
    const request = settingsRequest = new AbortController()
    const { scriptId, accountId } = context
    notice = selectedBackup = error = ''
    settings = undefined
    loading = true
    saved = draft() ?? {}
    draw()
    try {
      const result = await context.query('maa.task.settings', { scriptId, accountId }, request.signal)
      if (request.signal.aborted) return
      if (!isRecord(result) || !Array.isArray(result.tasks)) {
        error = '无法读取 MAA 任务设置。'
        return
      }
      settings = result
    } catch (cause) {
      if (!request.signal.aborted) error = errorMessage(cause)
    } finally {
      if (!request.signal.aborted) {
        loading = false
        draw()
      }
    }
  }

  function emit(next) {
    // '{}' rather than '': an empty value would not be submitted, and the previous overrides would be kept.
    modelValue = JSON.stringify(next)
    context.onChange(modelValue)
    draw()
  }

  /** Applies the edited values of one task block, dropping overrides that return to the default and were not saved before. */
  function updateTask(task, values) {
    const current = draft()
    if (!current) return
    let next = current
    for (const field of task.fields) {
      const value = values[field.key]
      if (!isScalar(value) || value === fieldValue(task, field)) continue
      const params = { ...next[task.key], [field.key]: value }
      // Only a value equal to a known template value is "no override"; the default shown for an unknown one is a choice.
      if (value === field.value && !field.unknown && !Object.hasOwn(saved[task.key] ?? {}, field.key)) delete params[field.key]
      next = { ...next, [task.key]: params }
      if (!Object.keys(params).length) delete next[task.key]
    }
    if (next !== current) emit(next)
  }

  /** Whether the rows show a template (the MAA configuration or a task file) that the saved settings override. */
  const hasTemplate = () => settings?.native === true || settings?.template === 'file'

  function overridden(task) {
    const values = draft()?.[task.key] ?? {}
    return task.fields.filter(field => Object.hasOwn(values, field.key))
  }

  function taskFields(task) {
    const marked = new Set(hasTemplate() ? overridden(task).map(field => field.key) : [])
    return task.fields.flatMap(field => {
      const hint = marked.has(field.key) ? { hint: settings.native ? '已覆盖 MAA 中的设置' : '已覆盖任务文件中的设置' } : {}
      if (field.kind === 'boolean') return [{ key: field.key, label: field.label, kind: 'boolean', ...hint }]
      if (field.kind === 'number') return [{ key: field.key, label: field.label, kind: 'number', min: field.min, max: field.max, ...hint }]
      if (field.kind === 'select') return [{ key: field.key, label: field.label, kind: 'text', options: field.options ?? [], ...hint }]
      return []
    })
  }

  /** Drops every saved override of one task, so all its parameters follow the template again. */
  function inheritTask(task) {
    const current = draft()
    if (!current?.[task.key]) return
    const { [task.key]: _cleared, ...rest } = current
    emit(rest)
  }

  function taskBlocks(task) {
    const enable = task.fields.find(field => field.key === 'enable' && field.kind === 'boolean')
    const state = enable ? fieldValue(task, enable) === true ? '已启用' : '未启用' : undefined
    // Stage, sanity potions, series, remaining sanity and annihilation are account fields that plans can change per day.
    const fight = task.key === 'Fight' ? '关卡与消耗在「理智作战」分组中设置' : undefined
    const changed = hasTemplate() ? overridden(task) : []
    const marks = changed.length ? `已覆盖：${changed.map(field => field.label).join('、')}` : undefined
    const description = [state, marks, task.note, fight].filter(Boolean).join(' · ')
    const values = Object.fromEntries(task.fields.map(field => [field.key, fieldValue(task, field)]))
    const disabled = draft() === null || context.readonly
    const blocks = [{
      type: 'fields', title: task.label, ...(description ? { description } : {}), disabled,
      fields: taskFields(task), values, onChange: next => updateTask(task, next),
    }]
    if (hasTemplate()) {
      blocks.push({ type: 'actions', items: [{
        label: settings.native ? '全部沿用 MAA' : '全部沿用任务文件', disabled: disabled || !changed.length, onClick: () => inheritTask(task),
      }] })
    }
    return blocks
  }

  async function openMaa(seed) {
    const current = settings
    if (opening || !context.accountId || !current) return
    opening = true
    notice = error = ''
    draw()
    try {
      const result = await context.act('maa.native.open', { scriptId: context.scriptId, accountId: context.accountId, seed })
      if (settings !== current) return
      current.configured = true
      current.backups = result?.backups
      selectedBackup = ''
      notice = result?.message ?? ''
    } catch (cause) {
      if (settings === current) error = errorMessage(cause)
    } finally {
      opening = false
      draw()
    }
  }

  async function restoreBackup() {
    const current = settings
    const { scriptId, accountId } = context
    const backupId = selectedBackup
    if (!accountId || !backupId || !current?.canOpen || opening || restoring) return
    restoring = true
    notice = error = ''
    draw()
    try {
      const result = await context.act('maa.native.restore', { scriptId, accountId, backupId })
      if (settings !== current) return
      current.backups = result?.backups
      selectedBackup = ''
      notice = '已恢复 MAA 模板。'
    } catch (cause) {
      if (settings === current) error = errorMessage(cause)
    } finally {
      restoring = false
      draw()
    }
  }

  function nativeBlocks() {
    if (!context.accountId) return [{ type: 'notice', text: '先保存账号，再打开 MAA 配置。' }]
    if (!settings.canOpen) return [{ type: 'notice', text: settings.tasks.length ? overrideNote : '此账号的 MAA 配置尚未准备好，暂时没有可调整的任务。' }]
    const blocks = [
      { type: 'actions', items: [
        { label: settings.configured ? '用 MAA 编辑' : '用 MAA 编辑（新建空白配置）', disabled: opening || restoring, loading: opening, onClick: () => openMaa('blank') },
        ...settings.configured ? [] : [{ label: '从安装目录配置开始', disabled: opening, onClick: () => openMaa('installed') }],
      ] },
      { type: 'notice', text: `在后端 Windows 桌面编辑。退出 MAA 后，下次托管以此账号的 MAA 配置为模板。${overrideNote}` },
    ]
    if (settings.backups?.length) {
      blocks.push({
        type: 'fields', disabled: opening || restoring, description: '每次用 MAA 编辑前保存的 MAA 配置，托管运行以它为模板。',
        fields: [{ key: 'backup', label: 'MAA 模板备份', kind: 'text', placeholder: '选择备份时间',
          options: settings.backups.map(point => ({ label: backupDate.format(point.createdAt), value: point.id })) }],
        values: { backup: selectedBackup || undefined },
        onChange(values) {
          selectedBackup = typeof values.backup === 'string' ? values.backup : ''
          draw()
        },
      }, { type: 'actions', items: [{
        label: '恢复模板', disabled: !selectedBackup || opening, loading: restoring,
        confirm: '当前模板会先保存为备份。请关闭 MAA 窗口后恢复。', onClick: () => void restoreBackup(),
      }] })
    }
    return blocks
  }

  function draw() {
    if (disposed) return
    const blocks = settings?.native
      ? [...nativeBlocks(), ...notice ? [{ type: 'notice', text: notice, tone: 'success' }] : []]
      : settings?.template === 'file' ? [{ type: 'notice', text: '此账号以 maa-cli 任务文件为模板，下方显示任务文件中的值。本页的设置在托管运行时覆盖任务文件中的同名设置，不写回任务文件。填写的项优先，留空的项沿用 MAA。' }]
      : settings?.template === 'unreadable' ? [{ type: 'notice', tone: 'warning', text: '此账号以 maa-cli 任务文件为模板，但现在无法读取该文件，下方显示默认值。托管运行时仍以任务文件为模板，本页填写的项覆盖其中的同名设置。' }]
      : [{ type: 'notice', text: '改动只应用到此账号的运行。' }]
    if (error || draft() === null) blocks.push({ type: 'notice', tone: 'error', text: error || '无法编辑已保存的 MAA 任务设置。' })
    else if (loading) blocks.push({ type: 'notice', text: '正在读取任务设置…' })
    for (const task of settings?.tasks ?? []) blocks.push(...taskBlocks(task))
    context.render({ blocks })
  }

  void load()

  return {
    update(next) {
      const reload = next.scriptId !== context.scriptId || next.accountId !== context.accountId || next.level !== context.level
      const value = next.modelValue ?? ''
      context = next
      if (reload) {
        modelValue = value
        void load()
      } else if (value !== modelValue) {
        // Only a value from outside the editor replaces the draft; the echo of our own change keeps it.
        modelValue = value
        draw()
      }
    },
    dispose() {
      disposed = true
      settingsRequest?.abort()
      context.render(undefined)
    },
  }
}
