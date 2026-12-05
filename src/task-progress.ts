import { stripVTControlCharacters } from 'node:util'
import { managedMaaTaskLabel } from './shared/game-plugins/maa-managed-tasks.ts'

const otherTasks = new Map(Object.entries({
  CloseDown: '关闭游戏', Roguelike: '集成战略', Copilot: '自动战斗', SSSCopilot: '保全派驻',
  ParadoxCopilot: '悖论模拟', Depot: '仓库识别', OperBox: '干员识别', Reclamation: '生息演算',
  Custom: '自定义任务', SingleStep: '单步任务', VideoRecognition: '视频识别', SwitchTheme: '切换主题',
  OperProgress: '干员养成进度', StrongholdProtocol: '卫戍协议', Debug: '调试',
}))
const statuses = { Start: 'started', Completed: 'completed', Error: 'failed', Stopped: 'cancelled' } as const

// maa-cli prints task-chain callbacks as a whole line. Its final per-task summary
// and subtask messages are separate records and must not create more timeline rows.
// Numeric login selectors may already have been masked inside the timestamp.
const marker = /^(?:\[((?:[\d-]|\[已隐藏账号\])+ (?:[\d:]|\[已隐藏账号\])+)\s+(?:INFO|WARN|ERROR)\s*\]\s+)?([A-Za-z][A-Za-z0-9]*) (Start|Completed|Error|Stopped)$/u

export function parseMaaTaskLog(line: string) {
  const match = marker.exec(stripVTControlCharacters(line).trim())
  if (!match) return
  const [, timestamp, task, action] = match
  const label = managedMaaTaskLabel(task) ?? otherTasks.get(task)
  if (!label) return
  const time = timestamp && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/u.test(timestamp) ? Date.parse(timestamp.replace(' ', 'T')) : NaN
  return { label: `${label}（${task}）`, status: statuses[action as keyof typeof statuses],
    ...(Number.isFinite(time) ? { at: new Date(time).toISOString() } : {}) }
}
