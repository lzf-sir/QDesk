/**
 * 离线验证 eventsToTimeline 映射（不依赖后端与浏览器）：
 *  1. fixture 事件流的输出口径不因抽取而变（契约演示不能悄悄改样）
 *  2. 新增事件类型（approval_request / error / task_*）按契约渲染
 *
 * 运行：npx tsx apps/web/scripts/verify-events-to-timeline.ts
 */
import assert from 'node:assert/strict'
import { buildSessionFromFixture } from '../src/data/fixtureSession'
import {
  buildSessionFromEvents,
  foldEvents,
  normalizeApprovalStatus,
  type ContractEvent,
} from '../src/data/eventsToTimeline'

/* ---- 1. fixture 口径不变 ---- */
const fx = buildSessionFromFixture()
assert.equal(fx.id, 's-001')
assert.equal(fx.workbenchId, 'api')
assert.equal(fx.status, 'done')
assert.equal(
  fx.updatedAt,
  new Date('2026-12-18T11:00:00+08:00').toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
  }),
)
assert.deepEqual(
  fx.timeline.map((it) => it.kind),
  ['user', 'plan', 'tool', 'plan', 'tool', 'tool', 'reflection', 'plan', 'report'],
  'fixture 时间线卡片序列应与抽取前一致',
)
assert.equal(fx.plan.length, 4)
assert.equal(fx.plan.every((s) => s.status === 'done'), true)
assert.equal(fx.artifacts.length, 2)
const lastCard = fx.timeline[fx.timeline.length - 1]
assert.equal(lastCard.kind, 'report')
assert.equal(
  fx.preview,
  lastCard.kind === 'report' ? lastCard.title : '',
  'fixture 预览 = 最后一张报告的标题',
)

/* ---- 2. 新事件类型 ---- */
const ev = (seq: number, type: string, payload: Record<string, any>): ContractEvent => ({
  sessionId: 's-x',
  seq,
  ts: '2026-12-18T10:00:00+08:00',
  type,
  payload,
})

const events: ContractEvent[] = [
  ev(1, 'message', { role: 'user', text: '跑一遍结算回归' }),
  ev(2, 'approval_request', { approvalId: 'a1', action: 'http_request', risk: 'high', status: 'pending' }),
  ev(3, 'error', { code: 'PROVIDER_ERROR', message: '上游 502' }),
  ev(4, 'task_started', { callId: 't1', tool: 'playwright_run', handle: 'h-1' }),
  ev(5, 'task_result', { callId: 't1', tool: 'playwright_run', status: 'ok', resultSummary: '6/6 断言通过' }),
  ev(6, 'task_started', { callId: 't2', tool: 'slow_probe', handle: 'h-2' }),
  ev(7, 'task_stopped', { callId: 't2', tool: 'slow_probe', reason: '超过预算' }),
  ev(8, 'message', { role: 'assistant', text: '回归完成' }),
]

const fold = foldEvents(events)
assert.equal(fold.hasError, true, 'error 事件要标出 hasError')
// 卡片数：user + approval + error + 两张任务卡（call/result、start/stop 各自合并）+ assistant
assert.equal(fold.items.length, 6)

const approval = fold.items[1]
assert.equal(approval.kind, 'approval')
if (approval.kind === 'approval') {
  assert.equal(approval.title, 'http_request')
  assert.equal(approval.status, 'pending')
  assert.equal(approval.risk, 'high')
  // 事件里的审批没有登记簿条目：approvalId 缺省，决策只走本地展示
  assert.equal(approval.approvalId, undefined)
}

const errCard = fold.items[2]
assert.equal(errCard.kind, 'reflection')
if (errCard.kind === 'reflection') {
  assert.match(errCard.text, /PROVIDER_ERROR.*上游 502/)
}

const task1 = fold.items[3]
assert.equal(task1.kind, 'tool')
if (task1.kind === 'tool') {
  assert.equal(task1.name, 'playwright_run')
  assert.equal(task1.status, 'success')
  assert.equal(task1.result, '6/6 断言通过')
}

const task2 = fold.items[4]
assert.equal(task2.kind, 'tool')
if (task2.kind === 'tool') {
  assert.equal(task2.status, 'warning')
  assert.match(task2.summary, /超过预算/)
}

const assistantCard = fold.items[5]
assert.equal(assistantCard.kind, 'reflection')
if (assistantCard.kind === 'reflection') {
  assert.equal(assistantCard.text, '回归完成')
}

const session = buildSessionFromEvents(
  { id: 's-x', workbench: 'ui-automation', title: '回归', createdAt: '2026-12-18T10:00:00+08:00' },
  events,
)
assert.equal(session.workbenchId, 'ui-auto', 'ui-automation 映射到界面 ui-auto')
assert.equal(session.status, 'attention', '含 error 事件 → attention')
assert.equal(session.preview, '跑一遍结算回归', '无报告时预览取最后一条用户消息')

assert.equal(normalizeApprovalStatus('consumed'), 'approved')
assert.equal(normalizeApprovalStatus('timeout'), 'rejected')
assert.equal(normalizeApprovalStatus('pending'), 'pending')

console.log('eventsToTimeline 验证全部通过 ✓')
