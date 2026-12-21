/**
 * 质量门禁：把「架构说自己是对的」变成「CI 会拦住退步」。
 *
 * 设计稿 §9 的 M5 验收标准是「架构不靠自觉维持，靠可执行的门禁」。
 * 这里就是那个门禁的实现：
 *
 *   ① 跑一遍全部离线评测（Fast Path / 分派三元组 / 批处理不变性 / 坏策略对照）
 *   ② 与 baseline.json 逐条比对
 *   ③ 任何一条不满足 → 非零退出
 *
 * 为什么要有「坏策略对照必须塌下去」这一条：
 * 没有对照的 100% 只是自我表扬。对照组把所有可动作事件一律忽略，
 * 指标必须显著塌下去——否则说明这套指标已经测不出好坏，
 * 那它守住的就不是质量，是一个幻觉。
 *
 * ⚠️ 门禁守住的是**我们自己写的标注集**上的符合度，
 * 不是真实事件流上的分派正确率（那需要真实样本 + 人工标注，见 §11.3）。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  controlAssessor,
  evaluateBatchInvariance,
  evaluateGate,
  evaluateRouting,
  DISPATCH_CASES,
} from './routingQuality.js';

// ---------------------------------------------------------------------------
// 基线格式
// ---------------------------------------------------------------------------

export type GateMetric =
  | 'fastPathAccuracy'
  | 'dispatchAccuracy'
  | 'actionAccuracy'
  | 'kindAccuracy'
  | 'workbenchAccuracy'
  | 'missedTickets'
  | 'falseAlarms'
  | 'batchStable'
  | 'controlAccuracy'
  | 'controlMissedTickets';

export type GateOp = '>=' | '<=' | '==';

export interface GateBaselineCheck {
  /** 人读的检查名 */
  name: string;
  metric: GateMetric;
  op: GateOp;
  value: number | boolean;
}

export interface GateBaseline {
  note?: string;
  checks: GateBaselineCheck[];
}

// ---------------------------------------------------------------------------
// 实测指标
// ---------------------------------------------------------------------------

export interface GateMetrics {
  fastPathAccuracy: number;
  dispatchAccuracy: number;
  actionAccuracy: number;
  kindAccuracy: number;
  workbenchAccuracy: number;
  missedTickets: number;
  falseAlarms: number;
  batchStable: boolean;
  /** 坏策略对照的准确率：必须塌下去 */
  controlAccuracy: number;
  /** 坏策略对照漏开票数：必须很多 */
  controlMissedTickets: number;
}

/** 跑一遍全部离线评测，得出可与基线比较的指标 */
export async function measureMetrics(): Promise<GateMetrics> {
  const gate = evaluateGate();
  const routing = await evaluateRouting();
  const batch = await evaluateBatchInvariance();
  const control = await evaluateRouting(DISPATCH_CASES, { assessor: controlAssessor() });

  return {
    fastPathAccuracy: gate.accuracy,
    dispatchAccuracy: routing.accuracy,
    actionAccuracy: routing.actionAccuracy,
    kindAccuracy: routing.kindAccuracy,
    workbenchAccuracy: routing.workbenchAccuracy,
    missedTickets: routing.missedTickets,
    falseAlarms: routing.falseAlarms,
    batchStable: batch.stable,
    controlAccuracy: control.accuracy,
    controlMissedTickets: control.missedTickets,
  };
}

// ---------------------------------------------------------------------------
// 比对
// ---------------------------------------------------------------------------

export interface GateCheckResult {
  name: string;
  metric: GateMetric;
  op: GateOp;
  expected: number | boolean;
  actual: number | boolean;
  ok: boolean;
}

export interface GateReport {
  ok: boolean;
  checks: GateCheckResult[];
  /** 回归项（不满足基线的检查） */
  regressions: string[];
  metrics: GateMetrics;
}

const EPS = 1e-9;

function compare(op: GateOp, actual: number | boolean, expected: number | boolean): boolean {
  if (op === '==') return actual === expected;
  if (typeof actual !== 'number' || typeof expected !== 'number') return false;
  if (op === '>=') return actual >= expected - EPS;
  return actual <= expected + EPS;
}

/** 把指标与基线逐条比对 */
export function checkAgainstBaseline(metrics: GateMetrics, baseline: GateBaseline): GateReport {
  const checks: GateCheckResult[] = baseline.checks.map((c) => {
    const actual = metrics[c.metric];
    return {
      name: c.name,
      metric: c.metric,
      op: c.op,
      expected: c.value,
      actual,
      ok: compare(c.op, actual, c.value),
    };
  });
  const regressions = checks.filter((c) => !c.ok).map((c) => `${c.name}：${c.op} ${String(c.expected)}，实测 ${String(c.actual)}`);
  return { ok: regressions.length === 0, checks, regressions, metrics };
}

/** 读基线文件（相对本模块，源码与构建产物都指向同一份） */
export function loadBaseline(): GateBaseline {
  const path = fileURLToPath(new URL('../baseline.json', import.meta.url));
  const raw = JSON.parse(readFileSync(path, 'utf8')) as GateBaseline;
  if (!raw || !Array.isArray(raw.checks) || raw.checks.length === 0) {
    throw new Error(`质量基线不可用：${path}`);
  }
  return raw;
}

/** 跑一次完整门禁 */
export async function runQualityGate(baseline?: GateBaseline): Promise<GateReport> {
  const metrics = await measureMetrics();
  return checkAgainstBaseline(metrics, baseline ?? loadBaseline());
}

/** 渲染成可读表格 */
export function renderGateReport(report: GateReport): string {
  const lines: string[] = [];
  lines.push('| 检查 | 关系 | 基线 | 实测 | 结果 |');
  lines.push('|---|---|---|---|---|');
  for (const c of report.checks) {
    lines.push(
      `| ${c.name} | ${c.op} | ${String(c.expected)} | ${String(c.actual)} | ${c.ok ? '通过' : '**回归**'} |`,
    );
  }
  return lines.join('\n');
}