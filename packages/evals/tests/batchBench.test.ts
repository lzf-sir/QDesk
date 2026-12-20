import { describe, expect, it } from 'vitest';
import { DEFAULT_LATENCY, measureBatch, requestLatency, runBench } from '../src/index.js';

const fast = { baseMs: 20, perTriggerMs: 5, outputMs: 10 };

describe('批处理收益', () => {
  it('单次请求耗时的增长慢于批大小（prefill 并行）', () => {
    const one = requestLatency(1);
    const eight = requestLatency(8);
    // 批大小 ×8，但耗时应远小于 ×8
    expect(eight).toBeLessThan(one * 8);
    expect(eight / one).toBeLessThan(3);
  });

  it('单决定分摊推理时间随批大小下降', async () => {
    const points = await runBench([1, 4, 16], fast);
    expect(points[0].perDecisionMs).toBeGreaterThan(points[1].perDecisionMs);
    expect(points[1].perDecisionMs).toBeGreaterThan(points[2].perDecisionMs);
    expect(points[2].improvementVsSingle).toBeGreaterThan(0.5);
  });

  it('Router 对一批事件只研判一次（这是摊销的来源）', async () => {
    const point = await measureBatch(8, fast);
    // 8 条事件一次调用：总耗时 ≈ 单次调用耗时，而不是 8 倍
    expect(point.requestMs).toBeLessThan(requestLatency(8, fast) * 2);
    expect(point.perDecisionMs).toBeLessThan(point.requestMs);
  });

  it(
    '默认延迟模型下，batch=40 的单决定时间远低于 batch=1',
    async () => {
      const points = await runBench([1, 40], DEFAULT_LATENCY);
      expect(points[1].perDecisionMs).toBeLessThan(points[0].perDecisionMs * 0.3);
      expect(points[1].improvementVsSingle).toBeGreaterThan(0.7);
    },
    // 默认延迟模型下要真实等 6.8 秒，超出 vitest 默认 5s 超时
    30_000,
  );
});