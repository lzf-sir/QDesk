/**
 * 任务看板示例数据（mock）——v2 形态：Thread（测试线索）+ Ticket + 事件流。
 *
 * 与会话 mock 的区别：这里描述的是「系统在忙什么、哪些事需要人拍板」，
 * 而不是某一个 Agent 会话内部的对话。真实数据来自 /threads 与 /events（SSE）。
 */
import type { BoardEvent, BoardThread, BoardTicket } from '@qdesk/ui'

export const MOCK_THREADS: BoardThread[] = [
  {
    id: 'thr-login',
    key: 'feature:login',
    title: '登录模块端到端验证',
    status: 'open',
    updatedAt: '刚刚',
    subscriberCount: 3,
    ticketCount: 3,
  },
  {
    id: 'thr-pr-128',
    key: 'pr:128',
    title: 'PR #128 结算页改版回归',
    status: 'open',
    updatedAt: '12 分钟前',
    subscriberCount: 1,
    ticketCount: 1,
  },
  {
    id: 'thr-regression',
    key: 'suite:regression',
    title: '夜间回归集',
    status: 'open',
    updatedAt: '1 小时前',
    subscriberCount: 2,
    ticketCount: 1,
  },
]

export const MOCK_TICKETS: BoardTicket[] = [
  {
    id: 'tkt-1',
    threadId: 'thr-login',
    title: '登录需求 → 测试点与功能用例',
    kind: 'design',
    status: 'ended',
    workbench: 'wk-functional-1',
    outcome: 'passed',
    summary: '产出 18 条用例，覆盖率 92%',
  },
  {
    id: 'tkt-2',
    threadId: 'thr-login',
    title: '登录接口断言用例生成与执行',
    kind: 'execute',
    status: 'ended',
    workbench: 'wk-api-1',
    outcome: 'failed',
    summary: '58 条用例 3 条失败（401 断言）',
  },
  {
    id: 'tkt-3',
    threadId: 'thr-login',
    title: '登录页面 Playwright 回归',
    kind: 'execute',
    status: 'ended',
    workbench: 'wk-ui-1',
    outcome: 'failed',
    summary: '矩阵回归 2/12 失败，已生成 trace',
    needsHuman: true,
    question: '失败是选择器失效还是登录接口真的挂了？',
  },
  {
    id: 'tkt-4',
    threadId: 'thr-pr-128',
    title: '结算页受影响用例回归',
    kind: 'execute',
    status: 'ended',
    workbench: 'wk-ui-1',
    outcome: 'passed',
    summary: '7 条用例全部通过',
  },
  {
    id: 'tkt-5',
    threadId: 'thr-regression',
    title: 'CI 失败归因：断言还是脚本',
    kind: 'attribute',
    status: 'ended',
    workbench: 'wk-api-1',
    outcome: 'inconclusive',
    summary: '日志信息不足，已回退为人工步骤清单',
    needsHuman: true,
    question: '需要补一段 CI 日志才能归因，可以补吗？',
  },
]

export const MOCK_EVENTS: BoardEvent[] = [
  {
    id: 'e-1',
    ts: '22:41:03',
    type: 'trigger_received',
    text: 'CI 失败触发进入 · verdict=queued',
    // payload 对应隐藏功能「原始事件载荷」：mock 阶段也带真实形状的原始载荷
    payload: {
      source: 'ci',
      pipeline: 'nightly-regression',
      runId: 'run-2841',
      verdict: 'queued',
    },
  },
  {
    id: 'e-2',
    ts: '22:41:03',
    type: 'ticket_opened',
    text: '开票：登录接口断言用例生成与执行',
    payload: {
      ticketId: 'tkt-772',
      kind: 'execute',
      workbench: 'api',
      threadId: 'thr-login',
    },
  },
  {
    id: 'e-3',
    ts: '22:41:09',
    type: 'dispatched',
    text: '分派给 wk-api-1 · 授权 mdt-7c1(execute)',
    payload: {
      workerId: 'wk-api-1',
      mandate: 'mdt-7c1',
      scope: ['read:orders', 'write:reports'],
      ttlSec: 1800,
    },
  },
  {
    id: 'e-4',
    ts: '22:41:52',
    type: 'ticket_closed',
    text: '收束：failed · 58 条用例 3 条失败',
    payload: {
      outcome: 'failed',
      cases: 58,
      failed: 3,
      durationMs: 43210,
    },
  },
  {
    id: 'e-5',
    ts: '22:42:10',
    type: 'notify',
    text: 'IM 通知：接口回归 3/58 失败，1 个新缺陷待确认',
    payload: {
      channel: 'im',
      targets: 2,
      defectId: 'BUG-1192',
    },
  },
]
