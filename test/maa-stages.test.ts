import assert from 'node:assert/strict'
import test from 'node:test'
import { stageOpen } from '../src/shared/game-plugins/maa-stages.ts'

const open = (...codes: string[]) => new Map(codes.map(code => [code, true]))
/** The codes 活动倒一, 倒二 and 倒三 resolve to on a Monday, or the reason the first one cannot be fought. */
function latest(activities?: ReadonlyMap<string, boolean>) {
  const resolved = ['活动倒一', '活动倒二', '活动倒三'].map(stage => stageOpen(stage, 1, activities))
  return resolved.map(result => result.open ? result.stage : result.reason)
}

test('活动倒一 to 倒三 count down the numbers of one activity and skip stages from 10 on', () => {
  assert.deepEqual(latest(open('TD-1', 'TD-2', 'TD-3', 'TD-4', 'TD-5', 'TD-6', 'TD-7', 'TD-8', 'TD-9', 'TD-10')), ['TD-9', 'TD-8', 'TD-7'])
})

test('the catalog order of an activity does not matter, as on the traditional Chinese server', () => {
  assert.deepEqual(latest(open('TD-6', 'TD-7', 'TD-8')), ['TD-8', 'TD-7', 'TD-6'])
  assert.deepEqual(latest(open('TD-8', 'TD-6', 'TD-7')), ['TD-8', 'TD-7', 'TD-6'])
})

test('only codes of letters and one digit count: SSReopen, EX and S stages are left out', () => {
  assert.deepEqual(latest(open('SSReopen-TD-9', 'TD-EX-8', 'TD-S-5', 'TD-ST-1', 'TD-4', 'TD-5', 'TD-6')), ['TD-6', 'TD-5', 'TD-4'])
})

test('closed stages are left out and several open activities keep the catalog order', () => {
  const activities = new Map([['AB-1', true], ['AB-2', true], ['AB-3', false], ['CD-7', true], ['CD-8', true]])
  assert.deepEqual(latest(activities), ['AB-2', 'AB-1', 'CD-8'])
})

test('without enough activity stages the run explains why instead of guessing', () => {
  assert.deepEqual(latest(open('TD-7', 'TD-8')), ['TD-8', 'TD-7', '当前活动只有 2 个可选关卡'])
  assert.deepEqual(latest(open('TD-10', 'TD-EX-1')), ['当前没有可选的活动关卡', '当前没有可选的活动关卡', '当前没有可选的活动关卡'])
  assert.deepEqual(latest(undefined), Array(3).fill('无法读取活动关卡，不能确定是哪一关'))
})
