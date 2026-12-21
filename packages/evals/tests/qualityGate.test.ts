/**
 * 质量门禁的测试。
 *
 * 门禁本身也要被测：否则「门禁一直通过」可能只是它**什么都没查**。
 */
import { describe, expect, it } from 'vitest';
import {
  checkAgainstBaseline,
  loadBaseline,
  measureMetrics,
  runQualityGate,
  type GateBaseline,
} from '../src/index.js';

describe('质量门禁', () => {
  it('当前实现下门禁全绿', async () => {
    const report = await runQualityGate();
    expect(report.regressions).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('基线文件可读，且不是空壳', () => {
    const baseline = loadBaseline();
    expect(baseline.checks.length).toBeGreaterThan(0);
    expect(baseline.checks.map((c) => c.metric)).toContain('dispatchAccuracy');
  });

  it('指标抬高基线 → 门禁拦下（这才是门禁存在的意义）', async () => {
    const metrics = await measureMetrics();
    const strict: GateBaseline = {
      checks: [
        { name: '不可能达到的准确率', metric: 'dispatchAccuracy', op: '>=', value: 1.5 },
      ],
    };
    const report = checkAgainstBaseline(metrics, strict);
    expect(report.ok).toBe(false);
    expect(report.regressions).toHaveLength(1);
  });

  it('漏开票/误开票的基线是「上限」而不是「下限」', async () => {
    const metrics = await measureMetrics();
    const strict: GateBaseline = {
      checks: [{ name: '漏开票必须为 0', metric: 'missedTickets', op: '<=', value: 0 }],
    };
    expect(checkAgainstBaseline(metrics, strict).ok).toBe(true);
  });

  it('坏策略对照必须塌下去（否则这套指标测不出好坏）', async () => {
    const metrics = await measureMetrics();
    expect(metrics.controlAccuracy).toBeLessThanOrEqual(0.5);
    expect(metrics.controlMissedTickets).toBeGreaterThan(0);
    // 真实策略必须明显好于坏策略
    expect(metrics.dispatchAccuracy).toBeGreaterThan(metrics.controlAccuracy);
  });
});