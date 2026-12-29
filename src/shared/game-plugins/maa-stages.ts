import type { FieldOption } from '@auto-mas/plugin-sdk/server/fields'

export const activityGroup = '活动关卡'
const regularGroup = '常驻关卡'
const weekdayNames = '日一二三四五六'

// MAA publishes no readable list of the regular stages, so they are kept here (option.hardcoded).
// Open days use 0 = Sunday … 6 = Saturday; stages without days are always open.
const regularStages: { value: string; name?: string; days?: string }[] = [
  { value: '1-7' }, { value: 'R8-11' }, { value: '12-17-HARD' },
  { value: 'LS-6', name: '作战记录' }, { value: 'CE-6', name: '龙门币', days: '二四六日' }, { value: 'AP-5', name: '采购凭证', days: '一四六日' },
  { value: 'CA-5', name: '技巧概要', days: '二三五日' }, { value: 'SK-5', name: '碳', days: '一三五六' },
  { value: 'PR-A-1', name: '医疗/重装芯片', days: '一四五日' }, { value: 'PR-A-2', name: '医疗/重装芯片组', days: '一四五日' },
  { value: 'PR-B-1', name: '术师/狙击芯片', days: '一二五六' }, { value: 'PR-B-2', name: '术师/狙击芯片组', days: '一二五六' },
  { value: 'PR-C-1', name: '先锋/辅助芯片', days: '三四六日' }, { value: 'PR-C-2', name: '先锋/辅助芯片组', days: '三四六日' },
  { value: 'PR-D-1', name: '近卫/特种芯片', days: '二三六日' }, { value: 'PR-D-2', name: '近卫/特种芯片组', days: '二三六日' },
]

export const regularStageOptions: FieldOption[] = regularStages.map(({ value, name, days }) => ({
  value, label: name ? `${value} · ${name}` : value, group: regularGroup,
  ...name ? { description: days ? `${days}开放` : '每日开放' } : {},
}))

// Stage values resolved when a run starts. They are never sent to MAA, and read as they are in tags and logs.
const latestStages = ['活动倒一', '活动倒二', '活动倒三']

export const latestStageOptions = latestStages.map((value, index) => ({
  value, label: value, description: `当前活动的${['最后一', '倒数第二', '倒数第三'][index]}关，不含 SSReopen、EX、S 关和 10 及以上的关卡`,
}))

export function isLatestStage(stage: string) {
  return latestStages.includes(stage)
}

/**
 * The stages 活动倒一 to 倒三 choose from: codes of letters and one digit (UR-8), the highest number of each activity first.
 * That leaves out SSReopen-UR, EX and S stages, and stages from 10 on, which are rarely farmed. Activities keep the catalog's order.
 */
function lastStageFirst(codes: readonly string[]) {
  const stages = codes.flatMap(code => {
    const [, activity, number] = /^([A-Z]+)-(\d)$/iu.exec(code) ?? []
    return activity ? [{ code, activity, number: Number(number) }] : []
  })
  return [...Map.groupBy(stages, stage => stage.activity).values()]
    .flatMap(group => group.toSorted((left, right) => right.number - left.number).map(stage => stage.code))
}

/** The code 活动倒一, 倒二 or 倒三 stands for. */
function latestStage(stage: string, activities?: ReadonlyMap<string, boolean>): { stage: string } | { reason: string } {
  if (!activities) return { reason: '无法读取活动关卡，不能确定是哪一关' }
  const codes = lastStageFirst([...activities].filter(([, open]) => open).map(([code]) => code))
  const code = codes[latestStages.indexOf(stage)]
  return code ? { stage: code } : { reason: codes.length ? `当前活动只有 ${codes.length} 个可选关卡` : '当前没有可选的活动关卡' }
}

export function weekdayName(weekday: number) {
  return `周${weekdayNames[weekday]}`
}

// Activity codes start with letters only (DH-9). Main story codes have digits before the dash, and the resource stages stay.
const activityPrefix = (stage: string) => /^(?!(?:LS|CE|AP|CA|SK|PR)-)[A-Z]{2,}-/u.exec(stage)?.[0]

/** Whether a stage looks like one of an activity the catalog no longer lists. It lists only some stages of each activity. */
function delisted(stage: string, activities?: ReadonlyMap<string, boolean>) {
  const prefix = activityPrefix(stage)
  return !!prefix && !!activities && ![...activities.keys()].some(code => code.startsWith(prefix))
}

/**
 * Whether `selected` can be fought on `weekday`, and the stage code it stands for; `activities` maps activity stage codes to
 * whether they are open now, in the catalog's order.
 */
export function stageOpen(selected: string, weekday: number, activities?: ReadonlyMap<string, boolean>): { open: true; stage: string } | { open: false; reason: string } {
  const latest = isLatestStage(selected) ? latestStage(selected, activities) : undefined
  if (latest && 'reason' in latest) return { open: false, reason: latest.reason }
  const stage = latest?.stage ?? selected
  const regular = regularStages.find(item => item.value === stage)
  if (regular) {
    if (!regular.days || regular.days.includes(weekdayNames[weekday]!)) return { open: true, stage }
    return { open: false, reason: `${weekdayName(weekday)}未开放（${regular.days}开放）` }
  }
  if (activities?.get(stage) === false) return { open: false, reason: '活动当前未开放' }
  // Open activity stages, and codes MASuzuran does not know, are left to MAA.
  return { open: true, stage }
}

export type StageCandidate = { label: string; stage: string }

/** `stage` is undefined without candidates (MAA fights the current or last stage) and null when every candidate is closed. */
export type StageChoice = { stage: string | null | undefined; chosen?: StageCandidate; skipped: string[] }

/**
 * The first candidate open on `weekday`, as MAA's StagePlan of the original AUTO-MAS did. A code whose activity is no longer
 * listed gives way to a later open candidate, and is left to MAA when there is none.
 */
export function chooseStage(candidates: readonly StageCandidate[], weekday: number, activities?: ReadonlyMap<string, boolean>): StageChoice {
  const skipped: string[] = []
  let doubtful: StageChoice | undefined
  for (const candidate of candidates) {
    const result = stageOpen(candidate.stage, weekday, activities)
    if (result.open) {
      const choice: StageChoice = { stage: result.stage, chosen: candidate, skipped: [...skipped] }
      if (!delisted(result.stage, activities)) return choice
      doubtful ??= choice
    }
    skipped.push(`${candidate.label}「${candidate.stage}」${result.open ? '已不在活动关卡列表中' : result.reason}`)
  }
  if (doubtful) return doubtful
  return { stage: candidates.length ? null : undefined, skipped }
}

export function isRegularStage(stage: string) {
  return regularStages.some(item => item.value === stage)
}
