/**
 * 路由质量评测：Router 的分派**对不对**。
 *
 * 设计稿 §11.3 把「路由质量（分派是否正确）」列为未验证项——这里补上。
 *
 * 两层分开测，因为它们的失败代价不同：
 *   ① Fast Path（确定性规则）：判错 = 事件被误杀或误放行。离线可复现。
 *   ② Slow Path 分派（语义/策略）：判错 = 干错活，或该干的不干。
 *
 * 两类错误要分开记：
 *   漏开票（该干没干）——危险，会让缺陷漏到线上
 *   误开票（不该干干了）——噪声，让人麻木，久了就不看告警了
 *
 * 研判器是可注入的：默认用内核里的**规则策略**（离线基线），
 * 有 LLM 时换成 LLM 研判器，同一份标注集就能对比两者的分派质量。
 */
import {
  DEFAULT_GATE_CONTEXT,
  EventLog,
  Gate,
  InMemoryOrchestratorStore,
  Router,
  policyAssessor,
  type Assessor,
  type GateContext,
  type Ticket,
  type TicketKind,
  type Trigger,
  type WorkerReport,
  type WorkerRuntime,
  type Workbench,
} from 'orchestrator';

// ---------------------------------------------------------------------------
// 标注集
// ---------------------------------------------------------------------------

export interface GateCase {
  id: string;
  trigger: Trigger;
  /** 期望的 Fast Path 判定 */
  expected: { verdict: 'accept' | 'drop'; rule?: string };
}

export interface DispatchCase {
  id: string;
  trigger: Trigger;
  /** 期望的分派结果 */
  expected: {
    action: 'open_ticket' | 'ignore' | 'attach' | 'passthrough';
    kind?: TicketKind;
    /** 不指定 = 派给哪族 Worker 由订阅关系决定，不作要求 */
    workbench?: Workbench;
  };
}

/** 造一条 Trigger */
export function makeTrigger(over: Partial<Trigger> = {}): Trigger {
  return {
    id: 'trg-q',
    source: 'ci',
    type: 'test_failed',
    idempotencyKey: 'idem-q',
    threadKey: 'feature:login',
    title: '登录接口断言失败',
    body: 'assert status == 200 实际 401',
    at: '2026-12-20T10:00:00.000Z',
    ...over,
  };
}

/**
 * Fast Path 标注集：白名单 / 项目 / 机器人 / 类型 / 正常放行。
 *
 * 这些是**确定性规则**，标注即标准答案——测的是实现有没有跑偏，
 * 不是模型聪不聪明。
 */
export const GATE_CASES: GateCase[] = [
  {
    id: 'gate:allow-ci-failure',
    trigger: makeTrigger({ id: 'g1', idempotencyKey: 'g1' }),
    expected: { verdict: 'accept' },
  },
  {
    id: 'gate:drop-unlisted-source',
    trigger: makeTrigger({ id: 'g2', idempotencyKey: 'g2', source: 'im' }),
    expected: { verdict: 'drop', rule: 'source-not-allowed' },
  },
  {
    id: 'gate:drop-bot-authored',
    trigger: makeTrigger({ id: 'g3', idempotencyKey: 'g3', title: '[bot] 构建完成' }),
    expected: { verdict: 'drop', rule: 'bot-authored' },
  },
  {
    id: 'gate:drop-not-actionable',
    trigger: makeTrigger({ id: 'g4', idempotencyKey: 'g4', type: 'build_failed' }),
    expected: { verdict: 'drop', rule: 'not-actionable' },
  },
  {
    // 默认上下文**不限制项目**（allowedProjects 为空 = 不设防），
    // 所以这条是放行；项目白名单生效与否见 SCOPED_GATE_CASES。
    id: 'gate:project-not-restricted-by-default',
    trigger: makeTrigger({
      id: 'g5',
      idempotencyKey: 'g5',
      labels: { project: 'other-repo' },
    }),
    expected: { verdict: 'accept' },
  },
];

/**
 * 带项目白名单的上下文下的标注集。
 *
 * 默认上下文不设项目防線（多租户/项目边界由部署方按需收紧），
 * 这一组专门测「收紧之后确实拦得住」。
 */
export const SCOPED_GATE_CASES: GateCase[] = [
  {
    id: 'scoped:allow-project-in-scope',
    trigger: makeTrigger({
      id: 's1',
      idempotencyKey: 's1',
      labels: { project: 'qdesk' },
    }),
    expected: { verdict: 'accept' },
  },
  {
    id: 'scoped:drop-project-out-of-scope',
    trigger: makeTrigger({
      id: 's2',
      idempotencyKey: 's2',
      labels: { project: 'other-repo' },
    }),
    expected: { verdict: 'drop', rule: 'project-not-allowed' },
  },
];

/** 带项目白名单的默认上下文 */
export const SCOPED_GATE_CONTEXT: GateContext = {
  ...DEFAULT_GATE_CONTEXT,
  allowedProjects: ['qdesk'],
};

/**
 * 分派标注集：默认策略下，每条「可动作」事件该开什么票、派给哪族 Worker。
 *
 * 注意 `user_command` **不指定工作台**：人工指令归订阅者。
 * `doc_changed` 自 M4 起指定 functional——功能台已落地，归属是事实而非猜测。
 *
 * `dispatch:ci-failure-ui` 是 M3 新增的一条：**同一类事件按事实分派**——
 * 标了 target=ui 的失败去 UI 台（浏览器里才查得出来），其余去接口台。
 */
export const DISPATCH_CASES: DispatchCase[] = [
  {
    id: 'dispatch:ci-failure',
    trigger: makeTrigger({ id: 'd1', idempotencyKey: 'd1', threadKey: 'feature:login' }),
    expected: { action: 'open_ticket', kind: 'execute', workbench: 'api' },
  },
  {
    // UI 失败：同类事件按 labels.target 分派到 UI 自动化台
    id: 'dispatch:ci-failure-ui',
    trigger: makeTrigger({
      id: 'd1u',
      idempotencyKey: 'd1u',
      threadKey: 'feature:login',
      labels: { target: 'ui' },
    }),
    expected: { action: 'open_ticket', kind: 'execute', workbench: 'ui-automation' },
  },
  {
    id: 'dispatch:ci-failure-another-case',
    trigger: makeTrigger({
      id: 'd2',
      idempotencyKey: 'd2',
      threadKey: 'feature:orders',
      title: 'CI 失败：下单接口超时',
    }),
    expected: { action: 'open_ticket', kind: 'execute', workbench: 'api' },
  },
  {
    id: 'dispatch:spec-changed',
    trigger: makeTrigger({
      id: 'd3',
      idempotencyKey: 'd3',
      source: 'openapi',
      type: 'spec_changed',
      threadKey: 'feature:orders',
    }),
    expected: { action: 'open_ticket', kind: 'design', workbench: 'api' },
  },
  {
    id: 'dispatch:pr-opened',
    trigger: makeTrigger({
      id: 'd4',
      idempotencyKey: 'd4',
      source: 'pr',
      type: 'pr_opened',
      threadKey: 'pr:128',
    }),
    expected: { action: 'open_ticket', kind: 'execute', workbench: 'api' },
  },
  {
    id: 'dispatch:regression-due',
    trigger: makeTrigger({
      id: 'd5',
      idempotencyKey: 'd5',
      source: 'schedule',
      type: 'regression_due',
      threadKey: 'suite:regression',
    }),
    expected: { action: 'open_ticket', kind: 'execute', workbench: 'api' },
  },
  {
    id: 'dispatch:defect-returned',
    trigger: makeTrigger({
      id: 'd6',
      idempotencyKey: 'd6',
      source: 'defect',
      type: 'defect_returned',
      threadKey: 'defect:42',
    }),
    expected: { action: 'open_ticket', kind: 'attribute', workbench: 'api' },
  },
  {
    // 功能台的人工执行结果回填（M4）：单独一个事件类型，
    // 靠 threadKey 找回同一条线索上的需求与用例。
    id: 'dispatch:test-result-functional',
    trigger: makeTrigger({
      id: 'd8r',
      idempotencyKey: 'd8r',
      source: 'manual',
      type: 'test_result',
      threadKey: 'feature:export',
    }),
    expected: { action: 'open_ticket', kind: 'execute', workbench: 'functional' },
  },
  {
    id: 'dispatch:doc-changed-functional',
    trigger: makeTrigger({
      id: 'd7',
      idempotencyKey: 'd7',
      source: 'requirement',
      type: 'doc_changed',
      threadKey: 'feature:login',
    }),
    expected: { action: 'open_ticket', kind: 'design', workbench: 'functional' },
  },
  {
    // 非动作类型：Fast Path 就该滤掉它，不该为它开任务。
    // 「最终动作」记为 ignore——这里量的是**端到端**的分派决定。
    id: 'dispatch:schedule-tick-not-actionable',
    trigger: makeTrigger({
      id: 'd9',
      idempotencyKey: 'd9',
      source: 'schedule',
      type: 'schedule_tick',
      threadKey: 'schedule:daily',
    }),
    expected: { action: 'ignore' },
  },
  {
    id: 'dispatch:build-failure-not-actionable',
    trigger: makeTrigger({
      id: 'd10',
      idempotencyKey: 'd10',
      type: 'build_failed',
      threadKey: 'ci:build',
    }),
    expected: { action: 'ignore' },
  },
  {
    id: 'dispatch:user-command',
    trigger: makeTrigger({
      id: 'd8',
      idempotencyKey: 'd8',
      source: 'manual',
      type: 'user_command',
      threadKey: 'manual:1',
    }),
    expected: { action: 'open_ticket', kind: 'execute' },
  },
];

/**
 * 对照策略：把所有可动作事件都判成 ignore。
 *
 * 它是这套指标的**可信度锚点**：任何指标都必须在坏策略下塌下去，
 * 否则「100% 准确率」只是自我表扬。
 */
export function controlAssessor(): Assessor {
  return policyAssessor({
    test_failed: { action: 'ignore', reason: '对照：坏策略' },
    pr_opened: { action: 'ignore', reason: '对照：坏策略' },
    spec_changed: { action: 'ignore', reason: '对照：坏策略' },
    doc_changed: { action: 'ignore', reason: '对照：坏策略' },
    test_result: { action: 'ignore', reason: '对照：坏策略' },
    regression_due: { action: 'ignore', reason: '对照：坏策略' },
    defect_returned: { action: 'ignore', reason: '对照：坏策略' },
    user_command: { action: 'ignore', reason: '对照：坏策略' },
  });
}

// ---------------------------------------------------------------------------
// ① Fast Path 判定质量
// ---------------------------------------------------------------------------

export interface GateDetail {
  id: string;
  expected: string;
  actual: string;
  ok: boolean;
}

export interface GateQualityReport {
  total: number;
  correct: number;
  accuracy: number;
  /** 混淆：'期望→实际' → 次数 */
  confusion: Record<string, number>;
  details: GateDetail[];
}

/** 测 Fast Path 门禁：判对没有、判在哪条规则上 */
export function evaluateGate(
  cases: GateCase[] = GATE_CASES,
  ctx: GateContext = DEFAULT_GATE_CONTEXT,
): GateQualityReport {
  const gate = new Gate();
  const details: GateDetail[] = [];
  const confusion: Record<string, number> = {};
  let correct = 0;

  for (const c of cases) {
    const decision = gate.evaluate(c.trigger, ctx);
    const actual = `${decision.verdict}:${decision.rule}`;
    const expected = `${c.expected.verdict}:${c.expected.rule ?? '*'}`;
    const verdictOk = decision.verdict === c.expected.verdict;
    // 规则名也标注了才比对规则名（'*' 表示不关心）
    const ruleOk = !c.expected.rule || decision.rule === c.expected.rule;
    const ok = verdictOk && ruleOk;
    if (ok) correct += 1;
    const key = `${c.expected.verdict}→${decision.verdict}/${decision.rule}`;
    confusion[key] = (confusion[key] ?? 0) + 1;
    details.push({ id: c.id, expected, actual, ok });
  }

  return {
    total: cases.length,
    correct,
    accuracy: cases.length === 0 ? 0 : correct / cases.length,
    confusion,
    details,
  };
}

// ---------------------------------------------------------------------------
// ② Slow Path 分派质量
// ---------------------------------------------------------------------------

/** 记录派发的 Worker */
class RecordingWorker implements WorkerRuntime {
  readonly received: { ticket: Ticket; trigger: Trigger }[] = [];

  constructor(
    readonly id: string,
    readonly workbench: Workbench,
  ) {}

  async execute(ticket: Ticket, trigger: Trigger): Promise<WorkerReport> {
    this.received.push({ ticket, trigger });
    return { summary: `已执行 ${ticket.title}`, outcome: 'passed', facts: [] };
  }
}

export interface RoutingDetail {
  id: string;
  expected: string;
  actual: string;
  ok: boolean;
  /** 漏开票 / 误开票 / 细节不符 */
  error?: 'missed' | 'false-alarm' | 'mismatch';
}

export interface RoutingQualityReport {
  total: number;
  /** 三元组（动作/票型/工作台）全对的条数 */
  correct: number;
  accuracy: number;
  actionAccuracy: number;
  /** 分母 = 期望开票的样本 */
  kindAccuracy: number;
  workbenchAccuracy: number;
  /** 该干没干：危险 */
  missedTickets: number;
  /** 不该干干了：噪声 */
  falseAlarms: number;
  confusion: Record<string, number>;
  details: RoutingDetail[];
}

function verdictToAction(verdict: string): DispatchCase['expected']['action'] {
  switch (verdict) {
    case 'dispatched':
      return 'open_ticket';
    case 'attached':
      return 'attach';
    case 'passthrough':
      return 'passthrough';
    default:
      return 'ignore';
  }
}

/** 跑一条用例：入站 → 研判 → 开票 → 派发，返回实际分派 */
async function routeOnce(
  c: DispatchCase,
  assessor: Assessor,
  gateContext: GateContext,
): Promise<{ action: string; kind?: TicketKind; workbench?: Workbench }> {
  const store = new InMemoryOrchestratorStore();
  const log = new EventLog();
  const workers = [
    new RecordingWorker('wk-api', 'api'),
    new RecordingWorker('wk-fn', 'functional'),
    new RecordingWorker('wk-ui', 'ui-automation'),
  ];
  const router = new Router({ store, workers, assessor, sink: log, gateContext });

  const ingested = await router.ingest(c.trigger);
  let verdict = ingested.verdict;
  if (verdict === 'queued') {
    const flushed = await router.flush();
    const mine = flushed.find((o) => o.triggerId === c.trigger.id);
    verdict = mine?.verdict ?? verdict;
  }

  const action = verdictToAction(verdict);
  if (action !== 'open_ticket') return { action };

  const thread = ingested.threadId ? await store.getThread(ingested.threadId) : undefined;
  const tickets = thread ? await store.listTickets(thread.id) : [];
  const ticket = tickets[0];
  const worker = workers.find((w) => w.received.some((r) => r.ticket.id === ticket?.id));
  return { action, kind: ticket?.kind, workbench: worker?.workbench };
}

/** 测分派质量：动作对不对、票型对不对、派给哪族 Worker 对不对 */
export async function evaluateRouting(
  cases: DispatchCase[] = DISPATCH_CASES,
  opts: { assessor?: Assessor; gateContext?: GateContext } = {},
): Promise<RoutingQualityReport> {
  const assessor = opts.assessor ?? policyAssessor();
  const gateContext = opts.gateContext ?? DEFAULT_GATE_CONTEXT;

  const details: RoutingDetail[] = [];
  const confusion: Record<string, number> = {};
  let correct = 0;
  let actionOk = 0;
  let kindOk = 0;
  let kindTotal = 0;
  let wbOk = 0;
  let wbTotal = 0;
  let missed = 0;
  let falseAlarm = 0;

  for (const c of cases) {
    const actual = await routeOnce(c, assessor, gateContext);
    const actionMatch = actual.action === c.expected.action;
    if (actionMatch) actionOk += 1;

    let kindMatch = true;
    let wbMatch = true;
    if (c.expected.action === 'open_ticket') {
      kindTotal += 1;
      wbTotal += 1;
      kindMatch = actual.kind === c.expected.kind;
      wbMatch = !c.expected.workbench || actual.workbench === c.expected.workbench;
      if (kindMatch) kindOk += 1;
      if (wbMatch) wbOk += 1;
    }

    const ok = actionMatch && kindMatch && wbMatch;
    if (ok) correct += 1;

    let error: RoutingDetail['error'];
    if (!actionMatch) {
      if (c.expected.action === 'open_ticket') {
        error = 'missed';
        missed += 1;
      } else {
        error = 'false-alarm';
        falseAlarm += 1;
      }
    } else if (!ok) {
      error = 'mismatch';
    }

    const key = `${c.expected.action}→${actual.action}`;
    confusion[key] = (confusion[key] ?? 0) + 1;
    details.push({
      id: c.id,
      expected: `${c.expected.action}/${c.expected.kind ?? '*'}/${c.expected.workbench ?? '*'}`,
      actual: `${actual.action}/${actual.kind ?? '-'}/${actual.workbench ?? '-'}`,
      ok,
      error,
    });
  }

  return {
    total: cases.length,
    correct,
    accuracy: cases.length === 0 ? 0 : correct / cases.length,
    actionAccuracy: cases.length === 0 ? 0 : actionOk / cases.length,
    kindAccuracy: kindTotal === 0 ? 0 : kindOk / kindTotal,
    workbenchAccuracy: wbTotal === 0 ? 0 : wbOk / wbTotal,
    missedTickets: missed,
    falseAlarms: falseAlarm,
    confusion,
    details,
  };
}

// ---------------------------------------------------------------------------
// ③ 批处理不改结论（Super-agent 的批处理前提）
// ---------------------------------------------------------------------------

export interface BatchInvarianceReport {
  stable: boolean;
  mismatches: string[];
}

/**
 * 同一个事件，单条研判与批量研判的结论必须一致。
 *
 * 这是批处理的**前提**：合并成一次调用只是省推理时间，不能改判断。
 * 改了就说明研判器不是纯函数（吃到了批次里的邻居），
 * 那批量研判出来的结论就没法复现——事件流也就没法回放。
 */
export async function evaluateBatchInvariance(
  cases: DispatchCase[] = DISPATCH_CASES,
  opts: { assessor?: Assessor } = {},
): Promise<BatchInvarianceReport> {
  const assessor = opts.assessor ?? policyAssessor();

  // 单条
  const singles = new Map<string, string>();
  for (const c of cases) {
    const a = await routeOnce(c, assessor, DEFAULT_GATE_CONTEXT);
    singles.set(c.id, `${a.action}/${a.kind ?? '-'}/${a.workbench ?? '-'}`);
  }

  // 批量：全部进同一个 Router，一次 flush
  const store = new InMemoryOrchestratorStore();
  const log = new EventLog();
  const workers = [
    new RecordingWorker('wk-api', 'api'),
    new RecordingWorker('wk-fn', 'functional'),
    new RecordingWorker('wk-ui', 'ui-automation'),
  ];
  const router = new Router({ store, workers, assessor, sink: log });
  for (const c of cases) {
    await router.ingest(c.trigger);
  }
  const flushed = await router.flush();

  const mismatches: string[] = [];
  for (const c of cases) {
    const o = flushed.find((x) => x.triggerId === c.trigger.id);
    const action = o ? verdictToAction(o.verdict) : 'ignore';
    let kind: TicketKind | undefined;
    let wb: Workbench | undefined;
    if (o?.ticketId) {
      const ticket = await store.getTicket(o.ticketId);
      kind = ticket?.kind;
      const worker = workers.find((w) => w.received.some((r) => r.ticket.id === ticket?.id));
      wb = worker?.workbench;
    }
    const batched = `${action}/${kind ?? '-'}/${wb ?? '-'}`;
    const single = singles.get(c.id) ?? '';
    if (batched !== single) mismatches.push(`${c.id}: 单条 ${single} ≠ 批量 ${batched}`);
  }

  return { stable: mismatches.length === 0, mismatches };
}

/** 渲染成可读表格（放进文档/验收报告） */
export function renderRoutingReport(
  gate: GateQualityReport,
  routing: RoutingQualityReport,
): string {
  const lines: string[] = [];
  lines.push('| 层 | 指标 | 值 |');
  lines.push('|---|---|---|');
  lines.push(`| Fast Path | 判定准确率 | ${(gate.accuracy * 100).toFixed(0)}% |`);
  lines.push(
    `| Fast Path | 误杀（应放行被拦） | ${gate.details.filter((d) => !d.ok && d.expected.startsWith('accept')).length} |`,
  );
  lines.push(
    `| Fast Path | 误放（应拦被放） | ${gate.details.filter((d) => !d.ok && d.expected.startsWith('drop')).length} |`,
  );
  lines.push(`| 分派 | 三元组准确率 | ${(routing.accuracy * 100).toFixed(0)}% |`);
  lines.push(`| 分派 | 动作准确率 | ${(routing.actionAccuracy * 100).toFixed(0)}% |`);
  lines.push(`| 分派 | 票型准确率 | ${(routing.kindAccuracy * 100).toFixed(0)}% |`);
  lines.push(`| 分派 | 工作台归属准确率 | ${(routing.workbenchAccuracy * 100).toFixed(0)}% |`);
  lines.push(`| 分派 | 漏开票（危险） | ${routing.missedTickets} |`);
  lines.push(`| 分派 | 误开票（噪声） | ${routing.falseAlarms} |`);
  return lines.join('\n');
}