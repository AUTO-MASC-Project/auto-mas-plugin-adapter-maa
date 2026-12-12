import { stripVTControlCharacters } from 'node:util'
import type { LogObserver, RunResult } from '@auto-mas/plugin-sdk/server/run-lifecycle'

// Both log formats are understood: maa-cli prints English keys, the Windows GUI writes localized (zh-cn) text.
// Lines arrive already masked by the adapter, so nothing here sees the login account.

type Drops = Map<string, number>

const prefix = String.raw`^(?:\[[^\]]*\]\s*)*`
const sanity = new RegExp(`${prefix}(?:Current sanity|当前理智|理智)\\s*[:：]\\s*(\\d+)\\s*/\\s*(\\d+)`, 'u')
const sanityFull = /理智将在\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s*回满/u
const cliDrops = new RegExp(`${prefix}Drops:\\s*(.+)$`, 'u')
const cliStage = new RegExp(`${prefix}StartCombat\\s+(\\S+)\\s*$`, 'u')
const cliRecruit = new RegExp(`${prefix}RecruitResult:\\s*(★+)`, 'u')
const cliRecruitConfirm = new RegExp(`${prefix}Recruit\\s*$`, 'u')
const medicine = new RegExp(`${prefix}Use (\\d+) (expiring )?medicine\\s*$`, 'u')
const stones = new RegExp(`${prefix}Use (\\d+) stones\\s*$`, 'u')
const guiStage = /([一-鿿A-Za-z0-9-]+) 掉落统计[:：]/u
const guiItem = /^(?!\[)(\S+?)\s*[:：]\s*([\d,]+(?:\.\d+)?[kKmM]?)(?:\s*\(\+[\d,]+(?:\.\d+)?[kKmM]?\))?\s*$/u
const guiRecruit = /(\d+)\s*★ Tags/u
const guiRecruitConfirm = /已确认招募/u
const taskChain = new RegExp(`${prefix}([A-Za-z][A-Za-z0-9]*) (Start|Completed|Error|Stopped)\\s*$`, 'u')
const guiTask = /(开始任务|完成任务|任务出错)\s*[:：]\s*(.+?)\s*$/u
const guiNoise = new Set(['当前次数', '理智', '最快截图耗时', '专精等级', '剩余时间'])
const failureSummary = /任务已结束，以下任务出现错误[:：]\s*(.+)$/u

const reasons: [RegExp, string][] = [
  [/ConnectFailed|ScreencapFailed|UnsupportedResolution|检查连接设置|连接失败/u, 'ADB 连接异常'],
  [/未检测到任何模拟器/u, '未检测到模拟器'],
  [/FailedToStartGame|InitializationError/u, '启动游戏或初始化失败'],
  [/未选择任务/u, 'MAA 未选择任何任务'],
]

export function parseGuiCount(text: string) {
  const plain = text.replaceAll(',', '')
  const unit = /[kKmM]$/u.test(plain) ? (/[kK]$/u.test(plain) ? 1000 : 1_000_000) : 1
  const value = Math.round(Number.parseFloat(plain) * unit)
  return Number.isFinite(value) ? value : 0
}

export function isSixStarLine(line: string) {
  const text = stripVTControlCharacters(line)
  return /RecruitResult:\s*★{6}/u.test(text) || /(?:^|\D)6\s*★ Tags/u.test(text)
}

/** One failure reason per distinct known marker, in the order MAA reported them. */
export function maaFailureReason(lines: Iterable<string>) {
  const found: string[] = []
  const task = new Set<string>()
  for (const raw of lines) {
    const line = stripVTControlCharacters(raw)
    for (const [pattern, reason] of reasons) if (pattern.test(line) && !found.includes(reason)) found.push(reason)
    if (/任务出错\s*[:：]\s*(?:开始唤醒|StartUp)\s*$/u.test(line) || /StartUp Error\s*$/u.test(line)) task.add('PRTS 登录失败')
  }
  return [...found, ...task].join('；')
}

export function createMaaObserver(): LogObserver {
  const started = new Set<string>()
  const completed = new Set<string>()
  const failed = new Set<string>()
  const lines: string[] = []
  const drops = new Map<string, Drops>()
  const recruits = new Map<string, number>()
  let stage = ''
  let current: number | undefined
  let max: number | undefined
  let full: string | undefined
  let medicines = 0
  let expiring = 0
  let stoneCount = 0
  let missions = 0
  let allDone = false
  let pendingStar: string | undefined
  let guiStageName = ''
  let guiBlock: Drops | undefined
  let sixStar = false

  const add = (target: Drops, item: string, count: number) => target.set(item, (target.get(item) ?? 0) + count)
  const stageDrops = (name: string) => {
    let value = drops.get(name)
    if (!value) drops.set(name, value = new Map())
    return value
  }
  const flushGui = () => {
    if (guiStageName && guiBlock?.size) for (const [item, count] of guiBlock) add(stageDrops(guiStageName), item, count)
    guiStageName = ''
    guiBlock = undefined
  }
  const recruit = (star: string) => {
    if (star === '6★') sixStar = true
    pendingStar = star
  }

  return {
    line(raw) {
      const line = stripVTControlCharacters(raw).trim()
      if (!line) return
      if (lines.length < 2000) lines.push(line)
      const chain = taskChain.exec(line)
      if (chain) {
        flushGui()
        const [, task, action] = chain
        if (action === 'Start') started.add(task)
        else if (action === 'Completed') { completed.add(task); failed.delete(task) }
        else if (action === 'Error') failed.add(task)
        return
      }
      const gui = guiTask.exec(line)
      if (gui) {
        flushGui()
        const [, kind, name] = gui
        if (kind === '开始任务') started.add(name)
        else if (kind === '完成任务') { completed.add(name); failed.delete(name) }
        else failed.add(name)
        return
      }
      if (/AllTasksCompleted|任务已全部完成/u.test(line)) allDone = true
      const summary = failureSummary.exec(line)
      if (summary) for (const name of summary[1].split(/[,，]/u)) if (name.trim()) failed.add(name.trim())

      const san = sanity.exec(line)
      if (san) { current = Number(san[1]); max = Number(san[2]); return }
      const fullAt = sanityFull.exec(line)
      if (fullAt) { full = fullAt[1]; return }
      const mission = medicine.exec(line)
      if (mission) { if (mission[2]) expiring += Number(mission[1]); else medicines += Number(mission[1]); return }
      const stone = stones.exec(line)
      if (stone) { stoneCount += Number(stone[1]); return }
      if (/^(?:\[[^\]]*\]\s*)*Mission started/u.test(line)) { missions++; return }

      const combat = cliStage.exec(line)
      if (combat) { stage = combat[1]; return }
      const cli = cliDrops.exec(line)
      if (cli) {
        const target = stageDrops(stage || '未知关卡')
        for (const entry of cli[1].split(', ')) {
          const match = /^(.+?) × (\d+)$/u.exec(entry.trim())
          if (match) add(target, match[1], Number(match[2]))
        }
        return
      }
      const star = cliRecruit.exec(line)
      if (star) { recruit(`${star[1].length}★`); return }
      if (cliRecruitConfirm.test(line) || guiRecruitConfirm.test(line)) {
        if (pendingStar) add(recruits, pendingStar, 1)
        pendingStar = undefined
        return
      }
      const guiStar = guiRecruit.exec(line)
      if (guiStar) { recruit(`${guiStar[1]}★`); return }

      const block = guiStage.exec(line)
      if (block) { flushGui(); guiStageName = block[1]; guiBlock = new Map(); return }
      if (guiStageName) {
        const item = guiItem.exec(line)
        if (item && !guiNoise.has(item[1])) guiBlock!.set(item[1], parseGuiCount(item[2]))
      }
    },
    finish(outcome) {
      flushGui()
      const reason = maaFailureReason(lines)
      const unfinished = [...started].filter(task => !completed.has(task) && !failed.has(task))
      const failures = [...failed]
      const sections: NonNullable<RunResult['sections']> = []
      const tasks = [...started]
      if (tasks.length) {
        sections.push({ title: '任务', rows: tasks.slice(0, 200).map(task => ({
          label: task, value: completed.has(task) ? '完成' : failed.has(task) ? '出错' : outcome === 'cancelled' ? '已取消' : '未完成',
        })) })
      }
      if (current !== undefined || full || medicines || expiring || stoneCount || missions) {
        sections.push({ title: '理智', rows: [
          ...(current !== undefined ? [{ label: '剩余理智', value: max ? `${current}/${max}` : current }] : []),
          ...(full ? [{ label: '回满时间', value: full }] : []),
          ...(missions ? [{ label: '作战次数', value: missions }] : []),
          ...(medicines ? [{ label: '使用理智药', value: medicines }] : []),
          ...(expiring ? [{ label: '使用即将过期理智药', value: expiring }] : []),
          ...(stoneCount ? [{ label: '使用源石', value: stoneCount }] : []),
        ] })
      }
      if (recruits.size) {
        sections.push({ title: '公招统计', rows: [...recruits].sort(([a], [b]) => a.localeCompare(b)).map(([label, value]) => ({ label, value })) })
      }
      for (const [name, items] of [...drops].slice(0, 12)) {
        if (items.size) sections.push({ title: `掉落统计（${name}）`.slice(0, 100), rows: [...items].slice(0, 200).map(([label, value]) => ({ label: label.slice(0, 100), value })) })
      }
      if (!sections.length && !reason && outcome === 'success' && !allDone) return undefined
      const done = tasks.length - unfinished.length - failures.length
      const parts = [
        current !== undefined ? `剩余理智 ${current}${max ? `/${max}` : ''}` : '',
        recruits.size ? `公招 ${[...recruits.values()].reduce((sum, value) => sum + value, 0)} 次${sixStar ? '（出六星）' : ''}` : '',
        tasks.length ? `完成任务 ${done}/${tasks.length}` : '',
        failures.length ? `出错：${failures.slice(0, 5).join('、')}` : '',
        outcome === 'error' && reason ? `原因：${reason}` : '',
      ].filter(Boolean)
      const result: RunResult = {
        outcome: outcome === 'error' ? 'failed' : outcome === 'cancelled' || failures.length || unfinished.length ? 'incomplete' : 'completed',
        ...(parts.length ? { summary: parts.join('；').slice(0, 1000) } : {}),
        ...(sections.length ? { sections: sections.slice(0, 20) } : {}),
        fields: {
          ...(current !== undefined ? { sanity: current } : {}),
          ...(sixStar ? { sixStar: true } : {}),
          ...(failures.length ? { failedTasks: failures.length } : {}),
        },
      }
      return result
    },
  }
}
