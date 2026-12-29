import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import {
  maaSeriesLabel, managedMaaTaskField, managedMaaTaskLabel, templateTaskRow,
  type MaaFight, type MaaTaskSettings, type TaskKey, type TaskRow,
} from './shared/game-plugins/maa-managed-tasks.ts'

/**
 * What an account's settings change in the configuration of the native MAA window, which is the template
 * (docs/contracts/isolation.md §7): `tasks` holds the saved task overrides, `fight` the Fight account fields. Keys left
 * out keep MAA's own setting.
 */
export type NativeOverrides = { fight: MaaFight; tasks: MaaTaskSettings }

type Value = boolean | number | string
/** How one MASuzuran task parameter maps onto MAA's WPF task object (MaaWpfGui Configuration/Single/MaaTask). */
type NativeKey = {
  read(task: Input): unknown
  /** Writes the value; returns why it could not, e.g. the MAA version has no such option. */
  write(task: Input, value: Value): string | undefined
}

const missing = 'MAA 中没有这一项'
const mismatch = 'MAA 中这一项的格式不同'

/** A WPF property of the same meaning: written only where the template has it, in the template's own type. */
function same(name: string): NativeKey {
  return {
    read: task => task[name],
    write(task, value) {
      if (!Object.hasOwn(task, name)) return missing
      if (typeof task[name] !== typeof value) return mismatch
      task[name] = value
    },
  }
}

// InfrastMode: Normal 0, Custom 10000, Rotation 20000; WPF stores the name, older versions the number.
const infrastModes: Record<number, string> = { 0: 'Normal', 10000: 'Custom', 20000: 'Rotation' }
const unlimited = 2147483647

const nativeKeys: Partial<Record<TaskKey, Record<string, NativeKey>>> = {
  Fight: {
    times: {
      read: task => typeof task.EnableTimesLimit !== 'boolean' ? undefined : task.EnableTimesLimit ? task.TimesLimit : unlimited,
      write(task, value) {
        if (!Object.hasOwn(task, 'EnableTimesLimit') || !Object.hasOwn(task, 'TimesLimit')) return missing
        if (typeof value !== 'number') return mismatch
        Object.assign(task, value >= unlimited ? { EnableTimesLimit: false } : { EnableTimesLimit: true, TimesLimit: value })
      },
    },
  },
  Infrast: {
    mode: {
      read(task) {
        if (typeof task.Mode === 'number') return task.Mode
        const entry = Object.entries(infrastModes).find(([, name]) => name === task.Mode)
        return entry ? Number(entry[0]) : task.Mode
      },
      write(task, value) {
        if (!Object.hasOwn(task, 'Mode')) return missing
        if (typeof value !== 'number' || !infrastModes[value]) return mismatch
        if (typeof task.Mode === 'number') task.Mode = value
        else if (typeof task.Mode === 'string') task.Mode = infrastModes[value]
        else return mismatch
      },
    },
    drones: same('UsesOfDrones'),
    dorm_trust_enabled: same('DormTrustEnabled'),
  },
  Recruit: { times: same('MaxTimes'), refresh: same('RefreshLevel3') },
  Mall: { visit_friends: same('VisitFriends'), shopping: same('Shopping'), credit_fight: same('CreditFight') },
  Award: { award: same('Award'), mail: same('Mail'), recruit: same('FreeGacha') },
}

const weekly = Object.fromEntries(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map(day => [day, true]))

/** The FightTask fields both extra tasks share, as the original AUTO-MAS writes them. */
const extraFight = {
  $type: 'FightTask', UseMedicine: false, MedicineCount: 0, UseStone: false, StoneCount: 0, EnableTargetDrop: false, DropId: '', DropCount: 0,
  EnableTimesLimit: false, TimesLimit: 999, Series: 0, IsDrGrandet: false, HideUnavailableStage: true, UseOptionalStage: false,
  UseStoneAllowSave: false, HideSeries: false, UseWeeklySchedule: false, WeeklySchedule: weekly, IsEnable: true, TaskType: 'Fight',
}

const annihilationFight = (stage: string) => ({ ...extraFight, Name: '剿灭作战', StagePlan: ['Annihilation'], IsStageManually: false,
  UseCustomAnnihilation: true, AnnihilationStage: stage, UseExpiringMedicine: true })

const remainFight = (stage: string) => ({ ...extraFight, Name: '剩余理智', StagePlan: [stage], IsStageManually: true,
  UseCustomAnnihilation: false, AnnihilationStage: 'Annihilation', UseExpiringMedicine: false })

const isEnabled = (task: Input) => task.IsEnable !== false

function isAnnihilation(task: Input) {
  const plan = Array.isArray(task.StagePlan) ? task.StagePlan.filter(stage => typeof stage === 'string' && stage) : []
  return plan.length > 0 && plan.every(stage => stage.endsWith('Annihilation'))
}

const isTask = (task: unknown): task is Input => !!task && typeof task === 'object' && !Array.isArray(task)

/** What the settings left empty in the 理智作战 group fall back to: the daily Fight task saved in MAA. */
function nativeFightNote(tasks: readonly Input[]): string | undefined {
  const plan = (task: Input) => Array.isArray(task.StagePlan) ? task.StagePlan.filter((stage): stage is string => typeof stage === 'string') : []
  const daily = tasks.find(task => isEnabled(task) && !isAnnihilation(task))
  if (!daily) return
  const stages = plan(daily).map(stage => stage || '当前或上次关卡')
  const series = maaSeriesLabel(daily.Series)
  return `MAA 中的设置：${[`关卡 ${stages.join('、') || '当前或上次关卡'}`,
    `理智药 ${daily.UseMedicine === true && typeof daily.MedicineCount === 'number' ? daily.MedicineCount : '不使用'}`,
    ...series ? [`连战 ${series}`] : []].join('，')}`
}

/** The template value of the game server, read from MAA's configuration. */
export type NativeStartUp = { client?: string }

/**
 * Task rows of native mode: every MASuzuran field of each kind of task in MAA's queue, showing the value MAA has saved (the
 * template). Kinds MAA's queue lacks have nothing to override and are left out; StartUp lives in MAA's settings.
 */
export function describeNativeTasks(queue: readonly unknown[], startUp: NativeStartUp): TaskRow[] {
  const tasks = queue.filter(isTask)
  // Unattended runs always start the game unless the account turns it off, so MAA's own StartGame is not the template.
  const rows = [templateTaskRow('StartUp', { client_type: startUp.client, start_game_enabled: true }, ['托管运行默认自动启动游戏，不沿用 MAA 中的“启动游戏”'])]
  for (const key of ['Fight', 'Infrast', 'Recruit', 'Mall', 'Award'] as const) {
    const own = tasks.filter(task => task.TaskType === key)
    const daily = own.filter(task => key !== 'Fight' || !isAnnihilation(task))
    const shown = daily.find(isEnabled) ?? daily[0] ?? own[0]
    if (!shown) continue
    const values: Record<string, unknown> = { enable: own.some(isEnabled) }
    const absent: string[] = []
    for (const [param, codec] of Object.entries(nativeKeys[key] ?? {})) {
      const value = codec.read(shown)
      if (value === undefined) absent.push(managedMaaTaskField(key, param) ?? param)
      else values[param] = value
    }
    const notes = [
      ...key === 'Fight' ? [nativeFightNote(own)].filter(note => note !== undefined) : [],
      ...daily.length > 1 ? [`MAA 中有 ${daily.length} 条${managedMaaTaskLabel(key)}任务，填写的项写入每一条已启用的任务`] : [],
      ...absent.length ? [`MAA 中没有「${absent.join('」「')}」，填写后不生效`] : [],
    ]
    rows.push(templateTaskRow(key, values, notes))
  }
  return rows
}

/** Writes the task overrides of one kind into the enabled tasks of the queue; `log` names those that do not apply. */
function writeTasks(key: TaskKey, params: Record<string, Value>, tasks: readonly Input[], log?: (line: string) => void) {
  for (const [param, value] of Object.entries(params)) {
    if (param === 'enable') continue
    const codec = nativeKeys[key]?.[param]
    const label = `「${managedMaaTaskLabel(key)} · ${managedMaaTaskField(key, param) ?? param}」`
    if (!codec) { log?.(`${label}在图形版 MAA 中没有对应设置，本次不生效`); continue }
    const reasons = new Set(tasks.map(task => codec.write(task, value)).filter(reason => reason !== undefined))
    if (reasons.size) log?.(`${label}本次未能写入${tasks.length > 1 ? '部分任务' : ''}：${[...reasons].join('、')}`)
  }
}

/**
 * The task queue of one run. Works on a copy, so the account's own MAA configuration stays as it was saved. `log` receives
 * notes about settings that do not apply.
 */
export function nativeTaskQueue(saved: readonly unknown[], { fight, tasks: settings }: NativeOverrides, log?: (line: string) => void): unknown[] {
  const queue = structuredClone(saved) as unknown[]
  const ofType = (type: string) => queue.filter((task): task is Input => isTask(task) && task.TaskType === type)
  for (const [type, params] of Object.entries(settings) as [TaskKey, Record<string, Value>][]) {
    // StartUp settings live in MAA's settings, not in the queue (configureWindow).
    if (type === 'StartUp') continue
    const tasks = ofType(type)
    if (!tasks.length) {
      if (Object.keys(params).length) log?.(`MAA 中没有${managedMaaTaskLabel(type)}任务，「${managedMaaTaskLabel(type)}」的设置本次不生效`)
      continue
    }
    if (params.enable === false) for (const task of tasks) task.IsEnable = false
    else if (params.enable === true && !tasks.some(isEnabled)) (tasks.find(task => !isAnnihilation(task)) ?? tasks[0]!).IsEnable = true
    // Fight parameters go to the daily tasks once the Fight fields below placed them.
    if (type !== 'Fight') writeTasks(type, params, tasks.filter(isEnabled), log)
  }
  const fightParams = settings.Fight ?? {}

  const annihilation = fight.annihilation && fight.annihilation !== 'Close' ? fight.annihilation : undefined
  const fights = ofType('Fight').filter(isEnabled)
  if (!fights.length) {
    if (fight.stage || fight.remainStage || annihilation) log?.('MAA 中没有启用理智作战任务，「理智作战」分组的设置本次不生效')
    return queue
  }
  const daily = fights.find(task => !isAnnihilation(task))
  if (fight.annihilation !== undefined) {
    for (const task of fights) if (isAnnihilation(task)) task.IsEnable = false
    if (annihilation) queue.splice(queue.indexOf(fights[0]), 0, annihilationFight(annihilation))
  }
  let target = daily
  if (!target && fight.stage) {
    // MAA only runs annihilation, so the daily stage needs a task of its own.
    target = remainFight(fight.stage)
    target.Name = '理智作战'
    queue.splice(queue.indexOf(fights.at(-1)) + 1, 0, target)
  }
  writeTasks('Fight', fightParams, [...new Set([...fights.filter(task => !isAnnihilation(task)), ...target ? [target] : []])], log)
  // The stage fields pick one stage for the day, so they go to the first daily task only.
  if (target) {
    if (fight.stage === null) target.IsEnable = false
    // The run already picked the stage that is open today, so MAA must not choose again by weekday.
    else if (fight.stage) Object.assign(target, { StagePlan: [fight.stage], IsStageManually: true, UseOptionalStage: true, UseWeeklySchedule: false })
    if (fight.medicine !== undefined) Object.assign(target, { UseMedicine: fight.medicine > 0, MedicineCount: fight.medicine })
    if (fight.series !== undefined) Object.assign(target, { Series: fight.series, HideSeries: false })
  }
  if (fight.remainStage) queue.splice(queue.indexOf(target ?? fights.at(-1)) + 1, 0, remainFight(fight.remainStage))
  return queue
}
