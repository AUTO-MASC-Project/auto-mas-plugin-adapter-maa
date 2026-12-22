// Field editor for `taskSettings` (editor 'maa-task-settings'). Drawn by the console through context.render, so it needs no build step.

const backupDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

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

  function fieldValue(task, field) {
    const values = draft()?.[task.key]
    return values && Object.hasOwn(values, field.key) ? values[field.key] : field.value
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
    modelValue = Object.keys(next).length ? JSON.stringify(next) : ''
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
      if (value === field.value && !Object.hasOwn(saved[task.key] ?? {}, field.key)) delete params[field.key]
      next = { ...next, [task.key]: params }
      if (!Object.keys(params).length) delete next[task.key]
    }
    if (next !== current) emit(next)
  }

  function taskFields(task) {
    return task.fields.flatMap(field => {
      if (field.kind === 'boolean') return [{ key: field.key, label: field.label, kind: 'boolean' }]
      if (field.kind === 'number') return [{ key: field.key, label: field.label, kind: 'number', min: field.min, max: field.max }]
      if (field.kind === 'select') return [{ key: field.key, label: field.label, kind: 'text', options: field.options ?? [] }]
      return []
    })
  }

  function taskBlock(task) {
    const enable = task.fields.find(field => field.key === 'enable' && field.kind === 'boolean')
    const state = enable ? fieldValue(task, enable) === true ? '已启用' : '未启用' : undefined
    // Stage, sanity potions, series, remaining sanity and annihilation are account fields that plans can change per day.
    const fight = task.key === 'Fight' ? settings.native ? '「理智作战」分组填写的项优先，留空的项沿用 MAA' : '关卡与消耗在「理智作战」分组中设置' : undefined
    const description = [state, task.note, fight].filter(Boolean).join(' · ')
    const values = Object.fromEntries(task.fields.map(field => [field.key, fieldValue(task, field)]))
    return {
      type: 'fields', title: task.label, ...(description ? { description } : {}), disabled: draft() === null || context.readonly,
      fields: taskFields(task), values, onChange: next => updateTask(task, next),
    }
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
      notice = '已恢复原生 MAA 配置。'
    } catch (cause) {
      if (settings === current) error = errorMessage(cause)
    } finally {
      restoring = false
      draw()
    }
  }

  function nativeBlocks() {
    if (!context.accountId) return [{ type: 'notice', text: '先保存账号，再打开 MAA 配置。' }]
    if (!settings.canOpen) return [{ type: 'notice', text: settings.tasks.length ? '开关只应用到此账号的运行，任务的其他参数由管理员维护。' : '管理员尚未准备好此账号的 MAA 配置，暂时没有可调整的任务。' }]
    const blocks = [
      { type: 'actions', items: [
        { label: settings.configured ? '用 MAA 编辑' : '用 MAA 编辑（新建空白配置）', disabled: opening || restoring, loading: opening, onClick: () => openMaa('blank') },
        ...settings.configured ? [] : [{ label: '从安装目录配置开始', disabled: opening, onClick: () => openMaa('installed') }],
      ] },
      { type: 'notice', text: '在后端 Windows 桌面编辑。退出 MAA 后，下次托管使用此账号的配置。本页「理智作战」和下方开关由管理员和用户共同编辑，托管运行时优先于 MAA 中的设置，不会写回 MAA 窗口。' },
    ]
    if (settings.backups?.length) {
      blocks.push({
        type: 'fields', disabled: opening || restoring,
        fields: [{ key: 'backup', label: 'MAA 配置备份', kind: 'text', placeholder: '选择备份时间',
          options: settings.backups.map(point => ({ label: backupDate.format(point.createdAt), value: point.id })) }],
        values: { backup: selectedBackup || undefined },
        onChange(values) {
          selectedBackup = typeof values.backup === 'string' ? values.backup : ''
          draw()
        },
      }, { type: 'actions', items: [{
        label: '恢复配置', disabled: !selectedBackup || opening, loading: restoring,
        confirm: '当前配置会先保存为备份。请关闭 MAA 窗口后恢复。', onClick: () => void restoreBackup(),
      }] })
    }
    return blocks
  }

  function draw() {
    if (disposed) return
    const blocks = settings?.native
      ? [...nativeBlocks(), ...notice ? [{ type: 'notice', text: notice, tone: 'success' }] : []]
      : [{ type: 'notice', text: '改动只应用到此账号的运行。' }]
    if (settings?.legacy) blocks.push({ type: 'notice', text: '此账号沿用旧版设置。编辑并保存后将使用可视化任务设置。' })
    if (error || draft() === null) blocks.push({ type: 'notice', tone: 'error', text: error || '无法编辑已保存的 MAA 任务设置。' })
    else if (loading) blocks.push({ type: 'notice', text: '正在读取任务设置…' })
    for (const task of settings?.tasks ?? []) blocks.push(taskBlock(task))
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
