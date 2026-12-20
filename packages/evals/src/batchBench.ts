/**
 * 架构收益度量：Router 批处理的**单决定推理时间摊销**。
 *
 * 为什么要度量：Super-agent 的原文给了一组数（batch 1.0→2.8，单次请求
 * 2.5s→3.9s，单决定分摊推理时间 6.4s→1.6s ↓75%）。那是**合成负载**下的结论，
 * 不能直接当成我们的收益。设计稿里写明：「每期的验收标准：必须能指出
 * Super-agent 的哪个机制被验证了、收益是多少」——所以这里跑我们自己的实现，
 * 用我们自己的数。
 *
 * 延迟模型（对应真实 LLM 服务的形状）：
 *   Prefill：与输入长度成正比，但**并行**计算 → 单次请求耗时的增长慢于批大小
 *   Decode ：输出长度决定，与批大小无关
 */
import {
  EventLog,
  InMemoryOrchestratorStore,
  Router,
  type Assessor,
  type Assessment,
  type AssessmentContext,
  type Trigger,
} from 'orchestrator';

export interface LatencyModel {
  /** 每次调用的固定开销（毫秒） */
  baseMs: number;
  /** 每条事件带来的 prefill 增量（毫秒） */
  perTriggerMs: number;
  /** 输出成本（毫秒），与批大小无关 */
  outputMs: number;
}

export const DEFAULT_LATENCY: LatencyModel = {
  baseMs: 400,
  perTriggerMs: 120,
  outputMs: 600,
};

/** 单次研判调用的耗时 */
export function requestLatency(batchSize: number, model: LatencyModel = DEFAULT_LATENCY): number {
  return model.baseMs + model.perTriggerMs * batchSize + model.outputMs;
}

export interface BenchPoint {
  /** 积压事件数（批大小） */
  batch: number;
  /** 单次研判调用的耗时（毫秒） */
  requestMs: number;
  /** 摊到每个决定上的推理时间（毫秒） */
  perDecisionMs: number;
  /** 相对 batch=1 的改善比例 */
  improvementVsSingle: number;
}

/** 造一批测试事件（内容不同、幂等键不同） */
export function makeTriggers(count: number, prefix = 'bench'): Trigger[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `trg-${prefix}-${i}`,
    source: 'ci' as const,
    type: 'test_failed' as const,
    idempotencyKey: `${prefix}-${i}`,
    threadKey: `feature:mod-${i % 7}`,
    title: `第 ${i} 条 CI 失败`,
    body: 'assert status == 200 实际 401',
    at: new Date(1700000000000 + i).toISOString(),
    labels: { project: 'qdesk' },
  }));
}

/** 模拟一个「延迟由批大小决定」的语义研判器 */
export function makeLatencyAssessor(model: LatencyModel = DEFAULT_LATENCY): Assessor {
  const assess = async (): Promise<Assessment> => {
    await new Promise((r) => setTimeout(r, 0));
    return { action: 'open_ticket', reason: 'bench' };
  };
  return {
    assess,
    assessBatch: async (triggers: Trigger[], _ctx: AssessmentContext) => {
      await new Promise((r) => setTimeout(r, requestLatency(triggers.length, model)));
      return triggers.map(() => ({ action: 'open_ticket' as const, reason: 'bench' }));
    },
  };
}

/**
 * 实测：把 count 条事件投进 Router，测量一次 flush 的墙钟耗时，
 * 再折算成「单决定分摊推理时间」。
 */
export async function measureBatch(
  count: number,
  model: LatencyModel = DEFAULT_LATENCY,
): Promise<BenchPoint> {
  const store = new InMemoryOrchestratorStore();
  const router = new Router({
    store,
    workers: [],
    assessor: makeLatencyAssessor(model),
    sink: new EventLog(),
  });

  const triggers = makeTriggers(count);
  for (const t of triggers) {
    await router.ingest(t);
  }

  const started = Date.now();
  await router.flush();
  const elapsed = Date.now() - started;

  const perDecisionMs = elapsed / count;
  return {
    batch: count,
    requestMs: elapsed,
    perDecisionMs,
    improvementVsSingle: 0, // 由调用方按 batch=1 归一
  };
}

/** 跑一组批大小，返回归一化后的对比表 */
export async function runBench(
  batchSizes: number[] = [1, 8, 40],
  model: LatencyModel = DEFAULT_LATENCY,
): Promise<BenchPoint[]> {
  const points: BenchPoint[] = [];
  for (const size of batchSizes) {
    points.push(await measureBatch(size, model));
  }
  const base = points[0];
  for (const p of points) {
    p.improvementVsSingle = base.perDecisionMs > 0 ? 1 - p.perDecisionMs / base.perDecisionMs : 0;
  }
  return points;
}

/** 渲染成 markdown 表格 */
export function renderTable(points: BenchPoint[]): string {
  const rows = points.map(
    (p) =>
      `| ${p.batch} | ${p.requestMs.toFixed(0)} ms | ${p.perDecisionMs.toFixed(1)} ms | ${(p.improvementVsSingle * 100).toFixed(0)}% |`,
  );
  return [
    '| 批大小 | 单次研判耗时 | 单决定分摊推理时间 | 相对 batch=1 改善 |',
    '|---|---|---|---|',
    ...rows,
  ].join('\n');
}