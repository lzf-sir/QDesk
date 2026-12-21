/**
 * 路由质量评测：分派对不对。
 *
 * 这组测试不只验「跑得通」，还要验**评测器本身可信**：
 * 故意喂一条错的策略，指标必须掉下来——否则 100% 的准确率只是自我表扬。
 */
import { describe, expect, it } from 'vitest';
import {
  DISPATCH_CASES,
  GATE_CASES,
  SCOPED_GATE_CASES,
  SCOPED_GATE_CONTEXT,
  evaluateBatchInvariance,
  evaluateGate,
  evaluateRouting,
  makeTrigger,
  type DispatchCase,
} from '../src/index.js';
import { policyAssessor } from 'orchestrator';

describe('Fast Path 判定质量', () => {
  it('标注集全对', () => {
    const report = evaluateGate();
    const wrong = report.details.filter((d) => !d.ok);
    expect(wrong.map((w) => `${w.id}: 期望 ${w.expected}，实际 ${w.actual}`)).toEqual([]);
    expect(report.accuracy).toBe(1);
    expect(report.total).toBe(GATE_CASES.length);
  });

  it('默认上下文不设项目防线（allowedProjects 为空 = 不限制）', () => {
    const report = evaluateGate();
    const scoped = report.details.find((d) => d.id === 'gate:project-not-restricted-by-default');
    expect(scoped?.actual).toBe('accept:accept');
  });

  it('收紧项目白名单后确实拦得住越界项目', () => {
    const report = evaluateGate(SCOPED_GATE_CASES, SCOPED_GATE_CONTEXT);
    const wrong = report.details.filter((d) => !d.ok);
    expect(wrong.map((w) => `${w.id}: ${w.expected} ≠ ${w.actual}`)).toEqual([]);
    expect(report.accuracy).toBe(1);
  });
});

describe('分派质量', () => {
  it('默认策略：三元组全对，且无漏开票/误开票', async () => {
    const report = await evaluateRouting();
    const wrong = report.details
      .filter((d) => !d.ok)
      .map((d) => `${d.id}: 期望 ${d.expected}，实际 ${d.actual}`);
    expect(wrong).toEqual([]);
    expect(report.accuracy).toBe(1);
    expect(report.missedTickets).toBe(0);
    expect(report.falseAlarms).toBe(0);
  });

  it('评测器可信：策略错判时指标必须掉下来', async () => {
    // 把所有可动作事件都判成 ignore → 应当全部漏开票
    const broken = policyAssessor({
      test_failed: { action: 'ignore', reason: '坏策略' },
      spec_changed: { action: 'ignore', reason: '坏策略' },
      pr_opened: { action: 'ignore', reason: '坏策略' },
      regression_due: { action: 'ignore', reason: '坏策略' },
      defect_returned: { action: 'ignore', reason: '坏策略' },
      doc_changed: { action: 'ignore', reason: '坏策略' },
      user_command: { action: 'ignore', reason: '坏策略' },
    });
    const report = await evaluateRouting(DISPATCH_CASES, { assessor: broken });
    // 期望开票的样本全部漏掉（期望忽略的那几条本来就该忽略）
    const expectedOpen = DISPATCH_CASES.filter((c) => c.expected.action === 'open_ticket').length;
    expect(report.missedTickets).toBe(expectedOpen);
    expect(report.accuracy).toBeLessThan(0.5);
  });

  it('票型判错时，动作对但三元组仍算错', async () => {
    const wrongKind = policyAssessor({
      test_failed: { action: 'open_ticket', kind: 'design', workbench: 'api', reason: 'x' },
    });
    const cases: DispatchCase[] = [
      {
        id: 'c1',
        trigger: makeTrigger({ id: 'c1', idempotencyKey: 'c1' }),
        expected: { action: 'open_ticket', kind: 'execute', workbench: 'api' },
      },
    ];
    const report = await evaluateRouting(cases, { assessor: wrongKind });
    expect(report.actionAccuracy).toBe(1);
    expect(report.kindAccuracy).toBe(0);
    expect(report.accuracy).toBe(0);
    expect(report.details[0].error).toBe('mismatch');
  });

  it('工作台归属判错要单独暴露出来', async () => {
    const wrongWb = policyAssessor({
      test_failed: { action: 'open_ticket', kind: 'execute', workbench: 'functional', reason: 'x' },
    });
    const cases: DispatchCase[] = [
      {
        id: 'c1',
        trigger: makeTrigger({ id: 'c1', idempotencyKey: 'c1' }),
        expected: { action: 'open_ticket', kind: 'execute', workbench: 'api' },
      },
    ];
    const report = await evaluateRouting(cases, { assessor: wrongWb });
    expect(report.kindAccuracy).toBe(1);
    expect(report.workbenchAccuracy).toBe(0);
  });

  it('误开票（该忽略却开票）单独计数', async () => {
    const noisy = policyAssessor({
      test_failed: { action: 'open_ticket', kind: 'execute', workbench: 'api', reason: 'x' },
    });
    const cases: DispatchCase[] = [
      {
        id: 'c1',
        trigger: makeTrigger({ id: 'c1', idempotencyKey: 'c1' }),
        expected: { action: 'ignore' },
      },
    ];
    const report = await evaluateRouting(cases, { assessor: noisy });
    expect(report.falseAlarms).toBe(1);
    expect(report.missedTickets).toBe(0);
  });
});

describe('批处理不改结论', () => {
  it('单条研判与批量研判结论一致', async () => {
    const report = await evaluateBatchInvariance();
    expect(report.mismatches).toEqual([]);
    expect(report.stable).toBe(true);
  });
});