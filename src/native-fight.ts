import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import type { MaaFight, TaskKey } from './shared/game-plugins/maa-managed-tasks.ts'

/** What an account's settings change in the task queue of the native MAA window; keys left out keep MAA's own setting. */
export type NativeOverrides = { fight: MaaFight; switches: Partial<Record<TaskKey, boolean>> }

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

/**
 * The task queue of one run. Works on a copy, so the account's own MAA configuration stays as it was saved. `log` receives
 * notes about settings that do not apply.
 */
export function nativeTaskQueue(saved: readonly unknown[], { fight, switches }: NativeOverrides, log?: (line: string) => void): unknown[] {
  const queue = structuredClone(saved) as unknown[]
  const ofType = (type: string) => queue.filter((task): task is Input => !!task && typeof task === 'object' && (task as Input).TaskType === type)
  for (const [type, enabled] of Object.entries(switches)) {
    const tasks = ofType(type)
    if (!enabled) for (const task of tasks) task.IsEnable = false
    else if (tasks.length && !tasks.some(isEnabled)) (tasks.find(task => !isAnnihilation(task)) ?? tasks[0]!).IsEnable = true
  }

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
