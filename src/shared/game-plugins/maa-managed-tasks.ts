import type { Field as FormField } from '@auto-mas/plugin-sdk/server/fields'
import { gameDay, serverClock, type GameClock, type GameDay } from '@auto-mas/plugin-sdk/server/game-clock'
import { anchorFromOrdinal, type PlanBody, type PlanSlot } from '@auto-mas/plugin-sdk/server/plans'
import { overlay } from '@auto-mas/plugin-sdk/server/adapters'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { latestStageOptions, type StageCandidate } from './maa-stages.ts'

type Value = boolean | number | string
type Field = {
  key: string
  label: string
  kind: 'boolean' | 'number' | 'select'
  value: Value
  min?: number
  max?: number
  options?: { label: string; value: string | number }[]
  /** On a template row: the template's own value is not known, `value` is only the field's default. */
  unknown?: true
}
type FieldSpec = Field & { legacyValue?: Value }
export type TaskKey = 'StartUp' | 'Fight' | 'Infrast' | 'Recruit' | 'Mall' | 'Award'
type Settings = Partial<Record<TaskKey, Record<string, Value>>>
/** Saved task overrides, by task and MASuzuran parameter name. */
export type MaaTaskSettings = Settings
type TaskSpec = { key: TaskKey; label: string; fields: FieldSpec[] }
export type TaskRow = { key: TaskKey; label: string; fields: Field[]; note?: string }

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
const annihilationOptions = [
  { label: '不使用剿灭', value: 'Close' }, { label: '剿灭', value: 'Annihilation' },
  { label: '龙门市区', value: 'LungmenDowntown@Annihilation' }, { label: '龙门外环', value: 'LungmenOutskirts@Annihilation' },
  { label: '切尔诺伯格', value: 'Chernobog@Annihilation' },
]
const taskSpecs: TaskSpec[] = [
  { key: 'StartUp', label: '开始唤醒', fields: [enable, client,
    { key: 'start_game_enabled', label: '自动启动游戏', kind: 'boolean', value: true, legacyValue: false },
  ] },
  { key: 'Fight', label: '理智作战', fields: [enable,
    { key: 'times', label: '作战次数上限', kind: 'number', value: 1, legacyValue: 2147483647, min: 0, max: 2147483647 },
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

// taskSettings carries the client type the stage list is read for.
const stageSource = () => ({ kind: 'select' as const, source: 'maa.stages', sourceBy: 'scriptId', sourceInputs: ['taskSettings'], allowCustom: true, plannable: true })
const stageKeys = [['fightStage', '关卡'], ['fightStage1', '备选关卡 1'], ['fightStage2', '备选关卡 2'], ['fightStage3', '备选关卡 3']] as const
const seriesOptions = [{ label: 'AUTO', value: 0 }, ...[1, 2, 3, 4, 5, 6].map(value => ({ label: String(value), value })), { label: '不切换', value: -1 }]

/** Declarative account fields of the Fight task; all of them can be planned per day (docs/contracts/plans.md). */
export function maaFightFields(section: string): FormField[] {
  return [
    { key: 'fightStage', label: '关卡', ...stageSource(), section, options: [{ label: '当前或上次关卡（图形版或任务文件模式沿用 MAA）', value: '' }, ...latestStageOptions],
      hint: '可选择列表中的关卡，或直接输入关卡码。「活动倒一」等在运行时按当前活动的关卡顺序选择。今天未开放或活动已结束时依次改用备选关卡。' },
    ...stageKeys.slice(1).map(([key, label]): FormField => ({ key, label, ...stageSource(), section, options: [{ label: '不使用', value: '' }, ...latestStageOptions] })),
    // Override fields: empty keeps the MAA configuration or task file the run uses as its template; MASuzuran's own tasks use 0 and 1.
    { key: 'fightMedicine', label: '理智药上限', kind: 'number', min: 0, max: 9999, section, plannable: true, inherit: '沿用 MAA',
      hint: '填写的项优先，留空的项沿用 MAA；由 MASuzuran 生成任务时留空不使用理智药。' },
    { key: 'fightSeries', label: '连战次数', kind: 'select', options: seriesOptions, section, plannable: true, inherit: '沿用 MAA',
      hint: '填写的项优先，留空的项沿用 MAA；由 MASuzuran 生成任务时留空为 1 次。' },
    { key: 'fightRemainStage', label: '剩余理智关卡', ...stageSource(), section, options: [{ label: '不使用（图形版或任务文件模式沿用 MAA）', value: '' }, ...latestStageOptions],
      hint: '日常作战结束后，用剩余理智再刷一次这个关卡。' },
    { key: 'fightAnnihilation', label: '剿灭作战', kind: 'select', options: annihilationOptions, section, plannable: true, inherit: '沿用 MAA',
      hint: '先于日常作战执行，本周剿灭奖励领满后 MAA 自动结束。留空沿用 MAA；由 MASuzuran 生成任务时留空不打剿灭。' },
  ]
}

/** The Fight values of an account after plans apply; undefined keys were never configured. */
export type MaaFightConfig = { candidates: StageCandidate[]; medicine?: number; series?: number; remainStage?: string; annihilation?: string }
/** The Fight values a run uses: `stage` undefined keeps the default, null skips the daily Fight. */
export type MaaFight = Omit<MaaFightConfig, 'candidates'> & { stage?: string | null }

function stageCode(account: Input, key: string, label: string) {
  const value = account[key]
  if (value === undefined || value === null || value === '') return undefined
  const code = typeof value === 'number' ? String(value) : value
  if (typeof code !== 'string' || code.length > 128 || /[\u0000-\u001f\u007f]/u.test(code)) throw new Error(`「${label}」无效`)
  return code.trim() || undefined
}

export function readMaaFight(account: Input): MaaFightConfig {
  const candidates = stageKeys.flatMap(([key, label]) => {
    const stage = stageCode(account, key, label)
    return stage ? [{ label, stage }] : []
  })
  const result: MaaFightConfig = { candidates }
  const value = (key: string) => account[key] === null || account[key] === '' ? undefined : account[key]
  const [medicine, series, annihilation] = [value('fightMedicine'), value('fightSeries'), value('fightAnnihilation')]
  if (medicine !== undefined) {
    if (typeof medicine !== 'number' || !Number.isInteger(medicine) || medicine < 0 || medicine > 9999) throw new Error('「理智药上限」无效')
    result.medicine = medicine
  }
  if (series !== undefined) {
    if (!seriesOptions.some(option => option.value === series)) throw new Error('「连战次数」无效')
    result.series = series as number
  }
  const remainStage = stageCode(account, 'fightRemainStage', '剩余理智关卡')
  if (remainStage && remainStage !== '-') result.remainStage = remainStage
  if (annihilation !== undefined) {
    if (!annihilationOptions.some(option => option.value === annihilation)) throw new Error('「剿灭作战」无效')
    result.annihilation = annihilation as string
  }
  return result
}

/** The Fight values without looking at open days: the first stage candidate. */
export function staticMaaFight({ candidates, ...fight }: MaaFightConfig): MaaFight {
  return { ...fight, ...candidates.length ? { stage: candidates[0]!.stage } : {} }
}

/**
 * The client type of an account: the StartUp override, else `maaClient`, the server of the account's template (the MAA
 * configuration or task file) when the account was last saved, else the official server. Runs read the template again.
 */
export function maaClientType(account: Input): string {
  let selected: unknown
  try { selected = readSettings(account.taskSettings).StartUp?.client_type } catch { /* an unreadable override selects nothing */ }
  return [selected, account.maaClient].find(value => valid(client, value)) as string | undefined ?? String(client.value)
}

const clocks: Record<string, GameClock> = {
  Official: serverClock('国服', 8, 4), Bilibili: serverClock('国服', 8, 4), txwy: serverClock('国服', 8, 4),
  YoStarEN: serverClock('国际服', -7, 4), YoStarJP: serverClock('日服', 9, 4), YoStarKR: serverClock('韩服', 9, 4),
}

/** MAA's day changes at 04:00 server time; the server follows the account's client type. */
export function maaGameClock(account: Input): GameClock {
  return clocks[maaClientType(account)] ?? clocks.Official!
}

export function managedMaaTaskLabel(key: string) {
  return taskSpecs.find(task => task.key === key)?.label
}

export function maaTaskTags(document: Input, alternates: readonly string[] = []) {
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
    if (dynamic(task) || stage !== undefined && typeof stage !== 'string') return '按任务配置'
    return typeof stage === 'string' && stage.trim() ? stage.trim() : '当前或上次关卡'
  }))
  tags.push({ text: stages.size ? `关卡：${[...stages].join('、')}` : '作战：关闭', tone: stages.size ? 'primary' : 'info' })
  if (stages.size && alternates.length) tags.push({ text: `备选：${alternates.join('、')}`, tone: 'primary' })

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
    case 'select': return field.options!.some(option => option.value === value)
    case 'number':
      return typeof value === 'number' && Number.isInteger(value) && value >= field.min! && value <= field.max!
  }
}

function readSettings(raw: unknown): Settings {
  if (raw === undefined || raw === '') return {}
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

/** The level that changes how the game is started; below it the StartUp task is left out. */
export const startUpLevel = 3

/** Level hooks of the task form (docs/contracts/access.md): StartUp belongs to who maintains the environment. */
export function readMaaSettingsFor(settings: unknown, level: number): string {
  const { StartUp, ...rest } = readSettings(settings)
  return JSON.stringify(level >= startUpLevel && StartUp ? { StartUp, ...rest } : rest)
}

export function mergeMaaSettingsFor(settings: unknown, previous: unknown, level: number): string | undefined {
  // Nothing submitted and nothing stored: the account keeps following its original task file.
  if ((settings === undefined || settings === '') && previous === undefined) return undefined
  const submitted = readSettings(settings)
  if (level >= startUpLevel) return JSON.stringify(submitted)
  if (submitted.StartUp) throw new Error('没有权限修改开始唤醒设置')
  const { StartUp } = readSettings(previous)
  return JSON.stringify({ ...StartUp ? { StartUp } : {}, ...submitted })
}

/** The client type MAA's own configuration names, in the spelling the task settings use. */
export function knownClientType(value: unknown): string | undefined {
  if (value === 0) return 'Official'
  if (typeof value !== 'string') return undefined
  return client.options!.find(option => String(option.value).toLowerCase() === value.toLowerCase())?.value as string | undefined
}

/** All saved task overrides; keys left out keep the template's value. */
export function maaTaskOverrides(settings: unknown): MaaTaskSettings {
  return readSettings(settings)
}

export function managedMaaTaskField(task: TaskKey, key: string) {
  return taskSpecs.find(spec => spec.key === task)?.fields.find(field => field.key === key)?.label
}

export function maaSeriesLabel(value: unknown) {
  return seriesOptions.find(option => option.value === value)?.label
}

/**
 * A task row showing a template's values. Keys of `values` left undefined, and values the field cannot show, fall back to
 * the field's default and are marked `unknown`, so the form keeps an explicit choice of the default as an override;
 * values it cannot show are also named in the note.
 */
export function templateTaskRow(key: TaskKey, values: Record<string, unknown>, notes: readonly string[] = []): TaskRow {
  const spec = taskSpecs.find(task => task.key === key)!
  const unshown: string[] = []
  const fields = spec.fields.filter(field => key !== 'StartUp' || field !== enable).map(field => {
    const value = values[field.key]
    if (value !== undefined && !valid(field, value)) unshown.push(field.label)
    return value !== undefined && valid(field, value) ? withValue(field, value) : { ...withValue(field, field.value), unknown: true as const }
  })
  const note = [...notes, ...unshown.length ? [`「${unshown.join('」「')}」的原值无法在此显示`] : []].join('；')
  return { key, label: spec.label, fields, ...note ? { note } : {} }
}

function legacyNumber(value: unknown): unknown {
  return typeof value === 'string' && /^-?\d+$/u.test(value) ? Number(value) : value
}

/** An original stage value: '-' is unset, '*' is the current stage (''). */
function legacyStage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const stage = value.trim()
  if (!stage || stage === '-' || stage.length > 128 || /[\u0000-\u001f\u007f]/u.test(stage)) return undefined
  return stage === '*' ? '' : stage
}

/** The Fight account fields of one original stage group (fixed user settings or a plan slot). */
function legacyFight(group: Input): Input {
  const values: Input = {}
  const stages: [string, unknown][] = [['fightStage', group.Stage], ['fightStage1', group.Stage_1], ['fightStage2', group.Stage_2], ['fightStage3', group.Stage_3]]
  for (const [key, raw] of stages) {
    const stage = legacyStage(raw)
    if (stage !== undefined) values[key] = stage
  }
  const remain = legacyStage(group.Stage_Remain)
  if (remain) values.fightRemainStage = remain
  const medicine = legacyNumber(group.MedicineNumb)
  if (typeof medicine === 'number' && Number.isInteger(medicine) && medicine >= 0 && medicine <= 9999) values.fightMedicine = medicine
  const series = legacyNumber(group.SeriesNumb)
  if (seriesOptions.some(option => option.value === series)) values.fightSeries = series
  return values
}

/** Account form values of an original MaaUserConfig: task overrides in `taskSettings`, fixed Fight settings in their own fields. */
export function migrateLegacyMaaAccount(raw: unknown): Input {
  const source = object(raw)
  const info = object(source?.Info) ?? {}
  const task = object(source?.Task) ?? {}
  const stage = object(source?.Stage) ?? {}
  const settings: Settings = {}
  const values: Input = {}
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
    const fixed = stageMode === undefined || stageMode === 'Fixed'
    // A plan table converts into a MASuzuran plan the host binds to the account (plans.fromLegacy).
    if (fixed) {
      Object.assign(values, legacyFight({ ...info, ...stage }))
    } else {
      const remain = legacyStage(stage.Stage_Remain)
      if (remain) values.fightRemainStage = remain
    }
    const annihilation = info.Annihilation ?? task.Annihilation
    if (typeof annihilation === 'string' && annihilation !== 'Close' && annihilationOptions.some(option => option.value === annihilation)) {
      values.fightAnnihilation = annihilation
    }
    // Do not turn a missing stage or an unresolved plan into a run of the last played stage: in plan mode the stages come
    // from a plan the host may fail to convert or bind, so Fight stays as it is until the user checks the plan.
    const hasStage = fixed && ['fightStage', 'fightStage1', 'fightStage2', 'fightStage3'].some(key => values[key] !== undefined)
    if (task.IfFight === false || (task.IfFight === true && hasStage)) settings.Fight = { enable: task.IfFight }
  }
  // '' (the current stage) is how an empty field is stored.
  for (const [key, value] of Object.entries(values)) if (value === '') delete values[key]
  return { ...values, ...Object.keys(settings).length ? { taskSettings: JSON.stringify(settings) } : {} }
}

const legacyWeekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

function legacySlot(group: unknown): PlanSlot {
  const account = legacyFight(object(group) ?? {})
  return Object.keys(account).length ? { account } : {}
}

/** An original MaaPlanConfig (ALL / Weekly / Rotate) as a MASuzuran plan; `day` places today's rotation day as the original did. */
export function maaPlanFromLegacy(config: Input, day: GameDay = gameDay(clocks.Official!)): PlanBody | undefined {
  const info = object(config.Info) ?? {}
  const name = typeof info.Name === 'string' && info.Name.trim() ? info.Name.trim() : undefined
  const named = name ? { name } : {}
  switch (info.Mode ?? 'ALL') {
    case 'ALL':
      return { ...named, cycle: { kind: 'fixed' }, base: legacySlot(config.ALL), days: {}, dates: {} }
    case 'Weekly':
      return { ...named, cycle: { kind: 'weekly' }, base: {}, dates: {},
        days: Object.fromEntries(legacyWeekdays.map((weekday, index) => [String(index), legacySlot(config[weekday])])) }
    case 'Rotate': {
      const length = legacyNumber(info.RotateDays ?? 7)
      if (typeof length !== 'number' || !Number.isInteger(length) || length < 1 || length > 31) return undefined
      // One rotation day is every day the same.
      if (length === 1) return { ...named, cycle: { kind: 'fixed' }, base: legacySlot(config.Day1), days: {}, dates: {} }
      return { ...named, cycle: { kind: 'rotate', length, anchor: anchorFromOrdinal(length, day) }, base: {}, dates: {},
        days: Object.fromEntries(Array.from({ length }, (_, index) => [String(index + 1), legacySlot(config[`Day${index + 1}`])])) }
    }
    default:
      return undefined
  }
}

function withValue({ legacyValue: _legacyValue, ...field }: FieldSpec, value: Value): Field {
  return { ...field, value }
}

function entries(input: Input): unknown[] {
  if (!Array.isArray(input.tasks)) throw new Error('MAA 任务配置缺少任务列表')
  return input.tasks
}

/** The client type a task file names: its document-wide setting, else its StartUp or Fight task's. */
export function maaTemplateClient(base: Input): string | undefined {
  const params = (key: TaskKey) => entries(base).map(object).filter(task => task?.type === key).map(task => object(task!.params)?.client_type)
  return [base.client_type, ...params('StartUp'), ...params('Fight')].find(value => valid(client, value)) as string | undefined
}

function seriesLimit(clientType: Value | undefined, base?: Input) {
  const server = base && entries(base).map(object).filter(task => task?.type === 'Fight').map(task => object(task!.params)?.server)
    .find(value => typeof value === 'string' && value)
  if (typeof server === 'string' && server !== 'CN') return 6
  return clientType === 'Official' || clientType === 'Bilibili' ? 10 : 6
}

function checkSeries(series: Value | undefined, limit: number) {
  if (typeof series === 'number' && series > limit) throw new Error(`当前区服的连战倍率上限为 ${limit}`)
}

const isTaskAnnihilation = (task: Input) => {
  const stage = object(task.params)?.stage
  return typeof stage === 'string' && stage.endsWith('Annihilation')
}
const isTaskActive = (task: Input) => object(task.params)?.enable !== false
const isDynamic = (task: Input) => task.condition !== undefined || task.variants !== undefined && (!Array.isArray(task.variants) || task.variants.length > 0)

/** Tasks of one kind in a task file; for Fight only the daily ones, since annihilation entries follow the 剿灭作战 field. */
function fileTasks(tasks: readonly unknown[], key: TaskKey) {
  return tasks.map(object).filter((task): task is Input => task?.type === key && (key !== 'Fight' || !isTaskAnnihilation(task)))
}

/** Rows of a task file used as the template: the values of the first active task of each kind. */
function templateRows(base: Input): TaskRow[] {
  const tasks = entries(base)
  return taskSpecs.map(spec => {
    const own = fileTasks(tasks, spec.key)
    const shown = own.find(isTaskActive) ?? own[0]
    const params = object(shown?.params) ?? {}
    const notes: string[] = []
    if (own.length > 1) notes.push(`任务文件中有 ${own.length} 条${spec.label}任务，填写的项写入每一条`)
    if (own.some(isDynamic)) notes.push('原任务带条件或变体，填写的项同时改写变体中已有的同名参数')
    if (own.some(task => task.params !== undefined && !object(task.params))) notes.push('部分原任务的参数格式无法覆盖')
    if (spec.key === 'StartUp' && !own.length && Object.hasOwn(base, 'startup')) notes.push('任务文件用 startup 唤醒游戏，「自动启动游戏」不生效')
    const values: Record<string, unknown> = {}
    for (const field of spec.fields) {
      if (field === enable) values.enable = own.length ? own.some(isTaskActive) : false
      else if (field === client) values.client_type = maaTemplateClient(base)
      else values[field.key] = Object.hasOwn(params, field.key) ? params[field.key] : shown ? field.legacyValue ?? field.value : field.value
    }
    return templateTaskRow(spec.key, values, notes)
  })
}

/** The rows of the task form: the template's own values, or the defaults of the tasks MASuzuran generates. Saved overrides are drawn over them. */
export function describeManagedMaaTasks(base?: Input): TaskRow[] {
  if (base) return templateRows(base)
  return taskSpecs.map(spec => ({
    key: spec.key, label: spec.label,
    fields: spec.fields.filter(field => spec.key !== 'StartUp' || field !== enable).map(field => withValue(field, field.value)),
  }))
}

function newTask(spec: TaskSpec, patch: Settings[TaskKey], clientType?: Value, fight: MaaFight = {}) {
  const params: Input = { ...Object.fromEntries(spec.fields.map(field => [field.key, field.value])), ...patch }
  switch (spec.key) {
    case 'StartUp':
      params.enable = true
      if (clientType !== undefined) params.client_type = clientType
      else delete params.client_type
      break
    case 'Fight':
      Object.assign(params, { stage: fight.stage ?? '', medicine: fight.medicine ?? 0, series: fight.series ?? 1, stone: 0 })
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

/** Overrides of a task file's daily Fight entries from the Fight account fields; unset fields keep the file's values. */
function fightOverlay(fight: MaaFight): Input {
  return {
    ...typeof fight.stage === 'string' && fight.stage ? { stage: fight.stage } : {},
    ...fight.stage === null ? { enable: false } : {},
    ...fight.medicine !== undefined ? { medicine: fight.medicine } : {},
    ...fight.series !== undefined ? { series: fight.series } : {},
  }
}

// MAA ends the stage by itself once the weekly reward is complete.
const annihilationTask = (stage: string) => ({ type: 'Fight', params: { stage, medicine: 0, series: 1, times: 2147483647, stone: 0 } })
const remainTask = (stage: string) => ({ type: 'Fight', params: { stage, medicine: 0, series: 0, times: 2147483647, stone: 0 } })

/**
 * Writes `changes` into a task file entry's params and into the same keys its variants already set, so the override
 * wins whichever variant maa-cli picks. Returns false when the params are not an object and cannot take overrides.
 */
function writeTask(task: Input, changes: Input) {
  if (task.params !== undefined && !object(task.params)) return false
  task.params = overlay(object(task.params) ?? {}, changes)
  if (Array.isArray(task.variants)) {
    for (const variant of task.variants) {
      const params = object(object(variant)?.params)
      if (params) for (const [key, value] of Object.entries(changes)) if (Object.hasOwn(params, key)) params[key] = value
    }
  }
  return true
}

/**
 * The maa-cli task document of an account. Without `base` MASuzuran builds the tasks; with `base`, a task file read for this
 * run, the file is the template and the saved settings and Fight fields override it key by key (docs/contracts/isolation.md
 * §7). `fight` holds the Fight account fields (after plans apply and the open stage was chosen); `log` receives notes about
 * settings that do not apply.
 */
export function compileManagedMaaTasks(settings?: unknown, base?: Input, fight: MaaFight = {}, log?: (line: string) => void): Input {
  const stored = readSettings(settings)
  const annihilation = fight.annihilation && fight.annihilation !== 'Close' ? fight.annihilation : undefined
  if (!base) {
    if (stored.StartUp?.enable === false) throw new Error('MAA 任务需要先唤醒游戏')
    const clientType = stored.StartUp?.client_type ?? client.value
    if (stored.Fight?.enable === true) checkSeries(fight.series, seriesLimit(clientType))
    return {
      client_type: clientType,
      tasks: taskSpecs.flatMap(spec => {
        const patch = stored[spec.key]
        if (spec.key === 'StartUp') return [newTask(spec, patch, clientType)]
        const list: Input[] = []
        if (spec.key === 'Fight' && annihilation) list.push(annihilationTask(annihilation))
        if (patch?.enable !== true) return list
        // No stage open today: skip the daily Fight, the remaining sanity stage still uses up the sanity.
        if (spec.key !== 'Fight' || fight.stage !== null) list.push(newTask(spec, patch, clientType, fight))
        if (spec.key === 'Fight' && fight.remainStage) list.push(remainTask(fight.remainStage))
        return list
      }),
    }
  }

  const document: Input = { ...base, tasks: structuredClone(entries(base)) }
  const tasks = document.tasks as unknown[]
  const write = (list: readonly Input[], changes: Input, label: string) => {
    if (!Object.keys(changes).length) return
    if (list.filter(task => !writeTask(task, changes)).length) log?.(`任务文件中有${label}任务的参数格式无法覆盖，这些任务沿用原设置`)
  }
  for (const spec of taskSpecs) {
    const { enable: switched, ...patch } = stored[spec.key] ?? {}
    const own = fileTasks(tasks, spec.key)
    if (spec.key === 'StartUp' && patch.client_type !== undefined) {
      // maa-cli starts and closes the game and reads resources by the document's client type.
      document.client_type = patch.client_type
      for (const task of tasks.map(object)) {
        const params = object(task?.params)
        if (params && Object.hasOwn(params, 'client_type')) params.client_type = patch.client_type
      }
      delete patch.client_type
    }
    const changes: Input = spec.key === 'Fight' ? { ...patch, ...fightOverlay(fight) } : patch
    // A Fight with no stage open today counts as active, so the remaining sanity stage still runs.
    const active = switched ?? own.some(isTaskActive)
    if (spec.key === 'Fight' && active) checkSeries(fight.series, seriesLimit(stored.StartUp?.client_type ?? maaTemplateClient(base), base))
    let created: Input | undefined
    if (own.length) {
      if (switched === false) write(own, { enable: false }, spec.label)
      else if (switched === true && !own.some(isTaskActive)) write(own.slice(0, 1), { enable: true }, spec.label)
      write(own, changes, spec.label)
    } else if (switched === true && changes.enable !== false) {
      created = newTask(spec, { ...stored[spec.key] }, document.client_type as Value | undefined, fight)
      if (spec.key === 'StartUp') tasks.unshift(created)
      else {
        const last = tasks.map(object).findLastIndex(task => task?.type === spec.key)
        tasks.splice(last < 0 ? tasks.length : last + 1, 0, created)
      }
    } else if (spec.key === 'StartUp' && Object.keys(changes).length) {
      log?.(Object.hasOwn(base, 'startup') ? '任务文件用 startup 唤醒游戏，「自动启动游戏」本次不生效' : '任务文件中没有开始唤醒任务，「开始唤醒」的设置本次不生效')
    } else if (Object.keys(changes).filter(key => key !== 'enable').length) {
      log?.(`任务文件中没有${spec.label}任务，「${spec.label}」的设置本次不生效`)
    }
    if (spec.key !== 'Fight') continue

    const fights = tasks.map(object).filter((task): task is Input => task?.type === 'Fight')
    if (fight.annihilation !== undefined) {
      write(fights.filter(isTaskAnnihilation), { enable: false }, '剿灭作战')
      if (annihilation) tasks.splice(fights.length ? tasks.indexOf(fights[0]) : tasks.length, 0, annihilationTask(annihilation))
    }
    if (fight.remainStage) {
      const after = created ?? own.at(-1) ?? fights.at(-1)
      if (active) tasks.splice(after ? tasks.indexOf(after) + 1 : tasks.length, 0, remainTask(fight.remainStage))
      else log?.(`理智作战未启用，剩余理智关卡「${fight.remainStage}」本次不使用`)
    }
  }
  return document
}
