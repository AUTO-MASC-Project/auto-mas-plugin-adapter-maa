const activityFeed = 'https://api.maa.plus/MaaAssistantArknights/api/gui/StageActivityV2.json'
const regularStages = [
  ['1-7', '1-7'], ['R8-11', 'R8-11'], ['12-17-HARD', '12-17-HARD'],
  ['LS-6', '作战记录 · 每日'], ['CE-6', '龙门币 · 二四六日'], ['AP-5', '采购凭证 · 一四六日'],
  ['CA-5', '技巧概要 · 二三五日'], ['SK-5', '碳 · 一三五六'],
  ['PR-A-1', '医疗/重装芯片 · 一四五日'], ['PR-A-2', '医疗/重装芯片组 · 一四五日'],
  ['PR-B-1', '术师/狙击芯片 · 一二五六'], ['PR-B-2', '术师/狙击芯片组 · 一二五六'],
  ['PR-C-1', '先锋/辅助芯片 · 三四六日'], ['PR-C-2', '先锋/辅助芯片组 · 三四六日'],
  ['PR-D-1', '近卫/特种芯片 · 二三六日'], ['PR-D-2', '近卫/特种芯片组 · 二三六日'],
].map(([value, label]) => ({ value, label: value === label ? value : `${value} · ${label}` }))

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function activityTime(value: unknown, offset: number) {
  if (typeof value !== 'string' || !/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/u.test(value)) return NaN
  return Date.parse(value.replaceAll('/', '-').replace(' ', 'T') + 'Z') - offset * 3_600_000
}

export function createStageOptions() {
  let catalog: Record<string, unknown> = {}
  let nextCheck = 0
  let stale = true
  let pending: Promise<void> | undefined
  async function refresh() {
    try {
      const response = await fetch(activityFeed, { signal: AbortSignal.timeout(5000) })
      if (!response.ok) throw new Error('活动关卡服务暂不可用')
      const data = record(await response.json())
      if (!record(data.Official).sideStoryStage) throw new Error('活动关卡目录无效')
      catalog = data
      stale = false
      nextCheck = Date.now() + 30 * 60_000
    } catch {
      stale = true
      nextCheck = Date.now() + 60_000
    }
  }
  return async (server: unknown) => {
    if (Date.now() >= nextCheck) await (pending ??= refresh().finally(() => { pending = undefined }))
    const region = record(catalog[typeof server === 'string' && server !== 'Bilibili' ? server : 'Official'])
    const options = new Map<string, string>()
    const now = Date.now()
    for (const entry of Object.values(record(region.sideStoryStage))) {
      const { Activity, Stages } = record(entry)
      const { UtcStartTime, UtcExpireTime, TimeZone } = record(Activity)
      const offset = typeof TimeZone === 'number' ? TimeZone : 8
      if (!(activityTime(UtcStartTime, offset) <= now && now < activityTime(UtcExpireTime, offset)) || !Array.isArray(Stages)) continue
      for (const stage of Stages) {
        const { Value, Display } = record(stage)
        if (typeof Value === 'string' && Value) options.set(Value, `${typeof Display === 'string' ? Display : Value} · 活动`)
      }
    }
    for (const { value, label } of regularStages) if (!options.has(value)) options.set(value, label)
    return { options: Array.from(options, ([value, label]) => ({ value, label })), stale: stale || !region.sideStoryStage }
  }
}
