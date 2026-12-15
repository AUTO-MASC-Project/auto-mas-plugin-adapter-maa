// Field editor for `taskSettings` (editor 'maa-task-settings'). Drawn by the console through context.render, so it needs no build step.

const stagePicker = '$stage'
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
  let stageServer
  let stageRequest
  let stageOptions = []
  let stageLoading = false
  let stageHint = ''
  let disposed = false

  const draft = () => readSettings(modelValue)

  function fieldValue(task, field) {
    const values = draft()?.[task.key]
    return values && Object.hasOwn(values, field.key) ? values[field.key] : field.value
  }

  function currentStageServer() {
    if (!settings?.tasks.some(task => task.key === 'Fight' && task.fields.some(field => field.key === 'stage'))) return undefined
    return String(draft()?.StartUp?.client_type ?? settings.stageServer ?? 'Official')
  }

  function fieldMaximum(field) {
    const editsClient = settings?.tasks.some(task => task.key === 'StartUp' && task.fields.some(item => item.key === 'client_type'))
    const server = currentStageServer()
    if (field.key !== 'series' || !editsClient || !server) return field.max
    return ['Official', 'Bilibili'].includes(server) ? 10 : 6
  }

  async function loadStages(server) {
    stageRequest?.abort()
    stageRequest = undefined
    stageServer = server
    stageOptions = []
    stageHint = ''
    stageLoading = !!server
    if (!server) return
    const request = stageRequest = new AbortController()
    try {
      const data = await context.query('maa.stage.options', { server }, request.signal)
      if (request.signal.aborted) return
      stageOptions = Array.isArray(data?.options) ? data.options : []
      if (data?.stale) stageHint = '活动关卡暂时无法更新，仍可选择常驻关卡或输入关卡码。'
    } catch {
      if (!request.signal.aborted) stageHint = '无法读取关卡列表，可输入自定义关卡码。'
    } finally {
      if (!request.signal.aborted) {
        stageLoading = false
        draw()
      }
    }
  }

  function syncStages() {
    const server = currentStageServer()
    if (server !== stageServer) void loadStages(server)
  }

  async function load() {
    settingsRequest?.abort()
    const request = settingsRequest = new AbortController()
    const { scriptId, accountId, businessOnly } = context
    notice = selectedBackup = error = ''
    settings = undefined
    loading = true
    saved = draft() ?? {}
    syncStages()
    draw()
    try {
      const result = await context.query('maa.task.settings', { scriptId, accountId, businessOnly: businessOnly === true }, request.signal)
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
        syncStages()
        draw()
      }
    }
  }

  function emit(next) {
    modelValue = Object.keys(next).length ? JSON.stringify(next) : ''
    context.onChange(modelValue)
    syncStages()
    draw()
  }

  /** Applies the edited values of one task block, dropping overrides that return to the default and were not saved before. */
  function updateTask(task, values) {
    const current = draft()
    if (!current) return
    let next = current
    for (const field of task.fields) {
      let value = values[field.key]
      if (field.key === 'stage' && values[stagePicker] !== undefined && values[stagePicker] !== stageValue(task, field)) value = values[stagePicker]
      if (!isScalar(value) || value === fieldValue(task, field)) continue
      const params = { ...next[task.key], [field.key]: value }
      if (value === field.value && !Object.hasOwn(saved[task.key] ?? {}, field.key)) delete params[field.key]
      next = { ...next, [task.key]: params }
      if (!Object.keys(params).length) delete next[task.key]
    }
    if (next !== current) emit(next)
  }

  function stageValue(task, field) {
    const value = String(fieldValue(task, field))
    return stageOptions.some(option => option.value === value) ? value : undefined
  }

  function taskFields(task) {
    return task.fields.flatMap(field => {
      if (field.kind === 'boolean') return [{ key: field.key, label: field.label, kind: 'boolean' }]
      if (field.kind === 'number') return [{ key: field.key, label: field.label, kind: 'number', min: field.min, max: fieldMaximum(field) }]
      if (field.kind === 'select') return [{ key: field.key, label: field.label, kind: 'text', options: field.options ?? [] }]
      if (task.key === 'Fight' && field.key === 'stage') {
        const hint = stageLoading ? '正在读取关卡列表…' : stageHint || undefined
        const input = { key: field.key, label: field.label, kind: 'text', maxLength: 128, placeholder: '选择或输入关卡码', ...(hint ? { hint } : {}) }
        if (!stageOptions.length) return [input]
        return [input, { key: stagePicker, label: '从关卡列表选择', kind: 'text', options: stageOptions.map(option => ({ label: option.label, value: option.value })) }]
      }
      return [{ key: field.key, label: field.label, kind: 'text', maxLength: 128 }]
    })
  }

  function taskBlock(task) {
    const enable = task.fields.find(field => field.key === 'enable' && field.kind === 'boolean')
    const state = enable ? fieldValue(task, enable) === true ? '已启用' : '未启用' : undefined
    const description = [state, task.note].filter(Boolean).join(' · ')
    const values = Object.fromEntries(task.fields.map(field => [field.key, fieldValue(task, field)]))
    const stage = task.key === 'Fight' && task.fields.find(field => field.key === 'stage')
    if (stage && stageOptions.length) values[stagePicker] = stageValue(task, stage)
    return {
      type: 'fields', title: task.label, ...(description ? { description } : {}), disabled: draft() === null,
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
    if (!settings.canOpen) return [{ type: 'notice', text: '原生配置由托管管理员维护。' }]
    const blocks = [
      { type: 'actions', items: [
        { label: settings.configured ? '用 MAA 编辑' : '用 MAA 编辑（新建空白配置）', disabled: opening || restoring, loading: opening, onClick: () => openMaa('blank') },
        ...settings.configured ? [] : [{ label: '从安装目录配置开始', disabled: opening, onClick: () => openMaa('installed') }],
      ] },
      { type: 'notice', text: '在后端 Windows 桌面编辑。退出 MAA 后，下次托管使用此账号的配置。' },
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
    if (error || (!settings?.native && draft() === null)) blocks.push({ type: 'notice', tone: 'error', text: error || '无法编辑已保存的 MAA 任务设置。' })
    else if (loading) blocks.push({ type: 'notice', text: '正在读取任务设置…' })
    for (const task of settings?.tasks ?? []) blocks.push(taskBlock(task))
    context.render({ blocks })
  }

  void load()

  return {
    update(next) {
      const reload = next.scriptId !== context.scriptId || next.accountId !== context.accountId || next.businessOnly !== context.businessOnly
      const value = next.modelValue ?? ''
      context = next
      if (reload) {
        modelValue = value
        void load()
      } else if (value !== modelValue) {
        // Only a value from outside the editor replaces the draft; the echo of our own change keeps it.
        modelValue = value
        syncStages()
        draw()
      }
    },
    dispose() {
      disposed = true
      settingsRequest?.abort()
      stageRequest?.abort()
      context.render(undefined)
    },
  }
}
