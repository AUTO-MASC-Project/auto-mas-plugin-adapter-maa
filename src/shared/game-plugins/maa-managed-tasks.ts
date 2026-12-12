import type { Input } from '@auto-mas/plugin-sdk/server/ui'

type Value = boolean | number | string
type Field = {
  key: string
  label: string
  kind: 'boolean' | 'number' | 'text' | 'select'
  value: Value
  min?: number
  max?: number
  options?: { label: string; value: string | number }[]
  /** Not a MAA parameter: expands into additional tasks and exists only for tasks MASC builds itself. */
  extra?: boolean
}
type FieldSpec = Field & { legacyValue?: Value }
type TaskKey = 'StartUp' | 'Fight' | 'Infrast' | 'Recruit' | 'Mall' | 'Award'
type Settings = Partial<Record<TaskKey, Record<string, Value>>>
type TaskSpec = { key: TaskKey; label: string; fields: FieldSpec[] }
type TaskRow = { key: TaskKey; label: string; fields: Field[]; note?: string }
type LegacyRow = { view: TaskRow; spec: TaskSpec; index?: number; entry?: Input }

const enable: FieldSpec = { key: 'enable', label: '启用任务', kind: 'boolean', value: false, legacyValue: true }
const client: FieldSpec = {
  key: 'client_type', label: '游戏服务器', kind: 'select', value: 'Official', options: [
    { label: '官服', value: 'Official' },
    { label: 'B 服', value: 'Bilibili' },
    { label: '繁中服', value: 'txwy' },
    { label: '国际服（英语）', value: 'YoStarEN' },
    { label: '日服', value: 'YoStarJP' },
    { label: '韩服', value: 'YoStarKR' },
  ],
}
const stageField: FieldSpec = { key: 'stage', label: '关卡（留空使用当前或上次关卡）', kind: 'text', value: '' }
const medicineField: FieldSpec = { key: 'medicine', label: '理智药上限', kind: 'number', value: 0, min: 0, max: 9999 }
const seriesField: FieldSpec = { key: 'series', label: '连战倍率（−1 保持，0 自动）', kind: 'number', value: 1, min: -1, max: 10 }
const annihilationOptions = [
  { label: '不使用剿灭', value: 'Close' }, { label: '剿灭', value: 'Annihilation' },
  { label: '龙门市区', value: 'LungmenDowntown@Annihilation' }, { label: '龙门外环', value: 'LungmenOutskirts@Annihilation' },
  { label: '切尔诺伯格', value: 'Chernobog@Annihilation' },
]
const taskSpecs: TaskSpec[] = [
  { key: 'StartUp', label: '开始唤醒', fields: [enable, client,
    { key: 'start_game_enabled', label: '自动启动游戏', kind: 'boolean', value: true, legacyValue: false },
  ] },
  { key: 'Fight', label: '理智作战', fields: [enable, stageField, medicineField, seriesField,
    { key: 'times', label: '作战次数上限', kind: 'number', value: 1, legacyValue: 2147483647, min: 0, max: 2147483647 },
    { key: 'remain_stage', label: '剩余理智关卡（作战后追加一次，留空不使用）', kind: 'text', value: '', extra: true },
    { key: 'annihilation', label: '剿灭作战（先于日常作战执行）', kind: 'select', value: 'Close', extra: true, options: annihilationOptions },
  ] },
  { key: 'Infrast', label: '基建换班', fields: [enable,
    { key: 'mode', label: '换班模式', kind: 'select', value: 0, options: [
      { label: '普通换班', value: 0 }, { label: '一键轮换', value: 20000 },
    ] },
    { key: 'drones', label: '无人机用途', kind: 'select', value: '_NotUse', options: [
      { label: '不使用', value: '_NotUse' }, { label: '龙门币', value: 'Money' },
      { label: '合成玉', value: 'SyntheticJade' }, { label: '作战记录', value: 'CombatRecord' },
      { label: '赤金', value: 'PureGold' }, { label: '源石碎片', value: 'OriginStone' }, { label: '芯片', value: 'Chip' },
    ] },
    { key: 'dorm_trust_enabled', label: '宿舍补充信赖未满干员', kind: 'boolean', value: false },
  ] },
  { key: 'Recruit', label: '公开招募', fields: [enable,
    { key: 'times', label: '招募次数（0 仅识别）', kind: 'number', value: 1, legacyValue: 0, min: 0, max: 9999 },
    { key: 'refresh', label: '刷新三星标签', kind: 'boolean', value: false },
  ] },
  { key: 'Mall', label: '信用收支', fields: [enable,
    { key: 'visit_friends', label: '访问好友基建', kind: 'boolean', value: true },
    { key: 'shopping', label: '使用信用购买商品', kind: 'boolean', value: false, legacyValue: true },
    { key: 'credit_fight', label: '借助战完成一次信用关卡', kind: 'boolean', value: false },
  ] },
  { key: 'Award', label: '领取奖励', fields: [enable,
    { key: 'award', label: '领取每日和每周任务奖励', kind: 'boolean', value: true },
    { key: 'mail', label: '领取邮件奖励', kind: 'boolean', value: false },
    { key: 'recruit', label: '领取限时卡池每日免费单抽', kind: 'boolean', value: false },
  ] },
]

export function managedMaaTaskLabel(key: string) {
  return taskSpecs.find(task => task.key === key)?.label
}

export function maaTaskTags(document: Input) {
  const tasks = entries(document).map(object).filter(task => task !== undefined)
  const tags: { text: string; tone: 'primary' | 'info' | 'success' }[] = []
  const hasVariants = (task: Input) => Array.isArray(task.variants) && task.variants.length > 0
  const active = (key: TaskKey) => tasks.filter(task => task.type === key && (object(task.params)?.enable !== false || hasVariants(task)))
  const dynamic = (task: Input) => task.condition !== undefined || hasVariants(task)
    || task.params !== undefined && !object(task.params)
  const [startup] = active('StartUp')
  const server = client.options?.find(option => option.value === (document.client_type ?? (startup && !dynamic(startup) ? object(startup.params)?.client_type : undefined)))
  if (server) tags.push({ text: server.label, tone: 'primary' })

  const fights = active('Fight')
  const stages = new Set(fights.map(task => {
    const stage = object(task.params)?.stage
    if (dynamic(task) || stage !== undefined && !valid(stageField, stage)) return '按任务配置'
    return typeof stage === 'string' && stage.trim() ? stage.trim() : '当前或上次关卡'
  }))
  tags.push({ text: stages.size ? `关卡：${[...stages].join('、')}` : '作战：关闭', tone: stages.size ? 'primary' : 'info' })

  const modes = new Set(active('Infrast').map(task => {
    if (dynamic(task)) return '按任务配置'
    switch (object(task.params)?.mode ?? 0) {
      case 0: return '普通换班'
      case 10000: return '自定义排班'
      case 20000: return '一键轮换'
      default: return '按任务配置'
    }
  }))
  tags.push({ text: `基建：${modes.size ? [...modes].join('、') : '关闭'}`, tone: modes.size ? 'success' : 'info' })
  for (const spec of taskSpecs.filter(spec => ['Recruit', 'Mall', 'Award'].includes(spec.key))) {
    if (active(spec.key).some(task => !dynamic(task))) tags.push({ text: spec.label, tone: 'success' })
  }
  return tags
}

function object(value: unknown): Input | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : undefined
}

function valid(field: Field, value: unknown): value is Value {
  switch (field.kind) {
    case 'boolean': return typeof value === 'boolean'
    case 'text': return typeof value === 'string' && value.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(value)
    case 'select': return field.options!.some(option => option.value === value)
    case 'number':
      return typeof value === 'number' && Number.isInteger(value) && value >= field.min! && value <= field.max!
  }
}

function readSettings(raw: unknown): Settings {
  if (raw === undefined) return {}
  const formatError = 'MAA 任务配置格式无效'
  if (typeof raw !== 'string' || raw.length > 16 * 1024) throw new Error(formatError)
  let parsed: unknown
  try { parsed = JSON.parse(raw) }
  catch { throw new Error(formatError) }
  const data = object(parsed)
  if (!data) throw new Error(formatError)
  const result: Settings = {}
  for (const [key, rawParams] of Object.entries(data)) {
    const spec = taskSpecs.find(task => task.key === key)
    const params = object(rawParams)
    if (!spec || !params) throw new Error(formatError)
    const values: Record<string, Value> = {}
    for (const [param, value] of Object.entries(params)) {
      const field = spec.fields.find(option => option.key === param)
      if (!field || !valid(field, value)) throw new Error(`「${spec.label}」包含无效的任务参数`)
      values[param] = value
    }
    if (Object.keys(values).length) result[spec.key] = values
  }
  return result
}

export function normalizeManagedMaaSettings(settings: unknown): string {
  return JSON.stringify(readSettings(settings))
}

export function readHostedMaaSettings(settings: unknown): string {
  const { StartUp, ...business } = readSettings(settings)
  return JSON.stringify(business)
}

export function mergeHostedMaaSettings(settings: unknown, previous: unknown): string {
  const business = readSettings(settings)
  if (business.StartUp) throw new Error('开始唤醒设置由管理员维护')
  const { StartUp } = readSettings(previous)
  return JSON.stringify({ ...(StartUp ? { StartUp } : {}), ...business })
}

function legacyNumber(value: unknown): unknown {
  return typeof value === 'string' && /^-?\d+$/u.test(value) ? Number(value) : value
}

export function migrateLegacyMaaSettings(raw: unknown): string | undefined {
  const source = object(raw)
  const info = object(source?.Info) ?? {}
  const task = object(source?.Task) ?? {}
  const stage = object(source?.Stage) ?? {}
  const settings: Settings = {}
  if (valid(client, info.Server)) settings.StartUp = { client_type: info.Server }

  if (info.IfQuickConfig !== false) {
    if (typeof task.IfStartUp === 'boolean') {
      settings.StartUp = { ...settings.StartUp, start_game_enabled: task.IfStartUp }
    }
    for (const key of ['Recruit', 'Mall', 'Award'] as const) {
      const enabled = task[`If${key}`]
      if (typeof enabled === 'boolean') settings[key] = { enable: enabled }
    }
    const infrastMode = task.InfrastMode ?? info.InfrastMode
    if (task.IfInfrast === false || (task.IfInfrast === true && infrastMode !== 'Custom')) {
      settings.Infrast = { enable: task.IfInfrast }
    }
    if (infrastMode === 'Normal' || infrastMode === 'Rotation') {
      settings.Infrast = { ...settings.Infrast, mode: infrastMode === 'Normal' ? 0 : 20000 }
    }
    const stageMode = stage.StageMode ?? info.StageMode ?? info.PlanMode ?? info.SanityMode
    const fight: NonNullable<Settings['Fight']> = {}
    if (stageMode === undefined || stageMode === 'Fixed') {
      const rawStage = stage.Stage ?? info.Stage
      const primary = typeof rawStage === 'string' ? rawStage.trim() : rawStage
      const medicine = legacyNumber(stage.MedicineNumb ?? info.MedicineNumb)
      const series = legacyNumber(stage.SeriesNumb ?? info.SeriesNumb)
      if (valid(stageField, primary) && primary && primary !== '-') fight.stage = primary
      if (valid(medicineField, medicine)) fight.medicine = medicine
      if (valid(seriesField, series)) fight.series = series
    }
    const remain = typeof stage.Stage_Remain === 'string' ? stage.Stage_Remain.trim() : ''
    if (valid(stageField, remain) && remain && remain !== '-' && remain !== '*') fight.remain_stage = remain
    const annihilation = info.Annihilation ?? task.Annihilation
    if (typeof annihilation === 'string' && annihilation !== 'Close' && annihilationOptions.some(option => option.value === annihilation)) {
      fight.annihilation = annihilation
    }
    // Do not turn a missing stage or unresolved plan into a run of the last played stage.
    if (task.IfFight === false || (task.IfFight === true && fight.stage !== undefined)) fight.enable = task.IfFight
    if (Object.keys(fight).length) settings.Fight = fight
  }
  return Object.keys(settings).length ? JSON.stringify(settings) : undefined
}

function withValue({ legacyValue: _legacyValue, ...field }: FieldSpec, value: Value): Field {
  return { ...field, value }
}

function entries(input: Input): unknown[] {
  if (!Array.isArray(input.tasks)) throw new Error('MAA 任务配置缺少任务列表')
  return input.tasks
}

function legacyTaskParams(base: Input, key: TaskKey) {
  const tasks = entries(base).map(object).filter(task => task?.type === key)
  const [task] = tasks
  if (tasks.length === 1 && task?.condition === undefined &&
      (task?.variants === undefined || Array.isArray(task.variants) && !task.variants.length)) return object(task?.params)
}

function settingsClient(stored: Settings, base?: Input) {
  if (!base) return stored.StartUp?.client_type ?? client.value
  return [legacyTaskParams(base, 'Fight')?.client_type, base.client_type, legacyTaskParams(base, 'StartUp')?.client_type]
    .find(value => valid(client, value))
}

function seriesLimit(clientType: Value | undefined, base?: Input) {
  const server = base && legacyTaskParams(base, 'Fight')?.server
  if (typeof server === 'string' && server && server !== 'CN') return 6
  return clientType === 'Official' || clientType === 'Bilibili' ? 10 : 6
}

function checkSeries(series: Value | undefined, limit: number) {
  if (typeof series === 'number' && series > limit) throw new Error(`当前区服的连战倍率上限为 ${limit}`)
}

function legacyRows(base: Input): LegacyRow[] {
  const tasks = entries(base)
  return taskSpecs.map(spec => {
    const view: TaskRow = { key: spec.key, label: spec.label, fields: [] }
    const row: LegacyRow = { view, spec }
    const found = tasks.flatMap((item, index) => {
      const entry = object(item)
      return entry?.type === spec.key ? [{ entry, index }] : []
    })
    if (found.length > 1) {
      view.note = '原配置中有多条同类任务，沿用原设置。'
      return row
    }
    if (spec.key === 'StartUp' && Object.hasOwn(base, 'startup')) {
      view.note = '开始唤醒由原配置的启动设置控制。'
      return row
    }
    const { entry, index } = found[0] ?? {}
    const params = entry?.params === undefined ? {} : object(entry.params)
    if (!params || entry?.condition !== undefined || entry?.variants !== undefined &&
      (!Array.isArray(entry.variants) || entry.variants.length > 0)) {
      view.note = '原任务使用条件、变体或动态设置，沿用原设置。'
      return row
    }
    for (const field of spec.fields) {
      // The existing document and resource configuration select the client.
      if (field === client || field.extra) continue
      if (spec.key === 'Infrast' && params.mode === 10000 && ['mode', 'drones'].includes(field.key)) {
        view.note = '原任务的自定义排班模式和无人机设置保持原样。'
        continue
      }
      const value = Object.hasOwn(params, field.key) ? params[field.key] : entry ? field.legacyValue ?? field.value : field.value
      if (valid(field, value)) view.fields.push(withValue(field, value))
      else view.note = '部分参数沿用原任务设置。'
    }
    return { ...row, entry, index }
  })
}

export function describeManagedMaaTasks(settings?: unknown, base?: Input): { tasks: TaskRow[]; stageServer: Value } {
  const stored = readSettings(settings)
  const selected = settingsClient(stored, base)
  const stageServer = selected ?? client.value
  const max = seriesLimit(selected, base)
  const describedField = (key: TaskKey, field: FieldSpec) => {
    const result = withValue(field, stored[key]?.[field.key] ?? field.value)
    return field.key === 'series' ? { ...result, max } : result
  }
  if (base) return { stageServer, tasks: legacyRows(base).map(({ view }) => ({
    ...view, fields: view.fields.map(field => describedField(view.key, field)),
  })) }
  return { stageServer, tasks: taskSpecs.map(spec => ({
    key: spec.key, label: spec.label,
    fields: spec.fields.filter(field => spec.key !== 'StartUp' || field !== enable)
      .map(field => describedField(spec.key, field)),
  })) }
}

function newTask(spec: TaskSpec, patch: Settings[TaskKey], clientType?: Value) {
  const params: Input = { ...Object.fromEntries(spec.fields.filter(field => !field.extra).map(field => [field.key, field.value])), ...patch }
  for (const field of spec.fields) if (field.extra) delete params[field.key]
  switch (spec.key) {
    case 'StartUp':
      params.enable = true
      if (clientType !== undefined) params.client_type = clientType
      else delete params.client_type
      break
    case 'Fight':
      params.stone = 0
      break
    case 'Infrast':
      params.facility = ['Mfg', 'Trade', 'Power', 'Control', 'Reception', 'Office', 'Dorm']
      break
    case 'Recruit':
      params.select = [4, 5]
      params.confirm = params.times === 0 ? [] : [3, 4]
      params.expedite = false
      params.set_time = false
      break
    case 'Mall':
      params.force_shopping_if_credit_full = false
      break
  }
  return { type: spec.key, params }
}

export function compileManagedMaaTasks(settings?: unknown, base?: Input): Input {
  const stored = readSettings(settings)
  if (!base) {
    if (stored.StartUp?.enable === false) throw new Error('MAA 任务需要先唤醒游戏')
    const clientType = stored.StartUp?.client_type ?? client.value
    if (stored.Fight?.enable === true) checkSeries(stored.Fight.series, seriesLimit(clientType))
    return {
      client_type: clientType,
      tasks: taskSpecs.flatMap(spec => {
        const patch = stored[spec.key]
        if (spec.key === 'StartUp') return [newTask(spec, patch, clientType)]
        const list: ReturnType<typeof newTask>[] = []
        if (spec.key === 'Fight') {
          const annihilation = patch?.annihilation
          if (typeof annihilation === 'string' && annihilation !== 'Close') {
            // MAA ends the stage by itself once the weekly reward is complete.
            list.push({ type: 'Fight', params: { stage: annihilation, medicine: 0, series: 1, times: 2147483647, stone: 0 } })
          }
        }
        if (patch?.enable !== true) return list
        list.push(newTask(spec, patch, clientType))
        const remain = spec.key === 'Fight' ? patch.remain_stage : undefined
        if (typeof remain === 'string' && remain.trim() && remain.trim() !== '-') {
          list.push({ type: 'Fight', params: { stage: remain.trim(), medicine: 0, series: 0, times: 2147483647, stone: 0 } })
        }
        return list
      }),
    }
  }

  const tasks = [...entries(base)]
  // Without a document-wide client type, let maa-cli evaluate the existing tasks before picking one.
  const clientType = valid(client, base.client_type) ? base.client_type : undefined
  const limit = seriesLimit(settingsClient(stored, base), base)
  let startup: ReturnType<typeof newTask> | undefined
  for (const { view, spec, entry, index } of legacyRows(base)) {
    const patch = stored[spec.key]
    if (!patch) continue
    if (Object.keys(patch).some(key => !view.fields.some(field => field.key === key))) {
      throw new Error(`「${spec.label}」的覆盖项与原任务设置冲突，请清除覆盖后重试`)
    }
    if (spec.key === 'Fight' && (patch.enable ?? (entry && object(entry.params)?.enable !== false))) checkSeries(patch.series, limit)
    if (entry && index !== undefined) {
      tasks[index] = { ...entry, params: { ...object(entry.params), ...patch } }
    } else if (patch.enable === true) {
      const task = newTask(spec, patch, clientType)
      if (spec.key === 'StartUp') startup = task
      else tasks.push(task)
    }
  }
  return { ...base, tasks: startup ? [startup, ...tasks] : tasks }
}
