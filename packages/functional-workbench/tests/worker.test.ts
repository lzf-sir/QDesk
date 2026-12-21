/**
 * 功能测试台 Worker：闭环单票、状态隔离、以及最重要的两条——
 * 「需求不清楚就问人」与「没人执行过就不许记通过」。
 */
import { describe, expect, it } from 'vitest';
import type { Ticket, Trigger } from 'orchestrator';
import { createFunctionalStateRegistry, createFunctionalWorker } from '../src/index.js';

const MD = `# 订单导出

商家可以把订单导出为 CSV 文件，单次最多导出 1000 条，导出文件保留 7 天后自动删除。

## 验收标准

- [ ] AC-1 商家可以导出自己店铺的订单 CSV
- [ ] AC-2 单次导出条数不超过 1000 条 (P0)
- [ ] AC-5 删除订单后导出文件应同步更新
`;

function ticket(over: Partial<Ticket> = {}): Ticket {
  return {
    id: 'tkt-fn-1',
    threadId: 'thr-fn-1',
    title: '订单导出需求变更',
    kind: 'execute',
    status: 'open',
    mandateId: 'mdt-1',
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ...over,
  };
}

function trigger(body: unknown, over: Partial<Trigger> = {}): Trigger {
  return {
    id: 'trg-fn-1',
    source: 'requirement',
    type: 'doc_changed',
    idempotencyKey: 'req:doc:1',
    threadKey: 'feature:export',
    title: '需求文档变更：订单导出',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    at: '2026-12-20T10:00:00.000Z',
    ...over,
  };
}

describe('闭环单票', () => {
  it('需求 → 测试点 → 用例，一次跑完', async () => {
    const registry = createFunctionalStateRegistry();
    const worker = createFunctionalWorker({ stateFor: (id) => registry.get(id) });

    const report = await worker.execute(ticket({ kind: 'design' }), trigger({ requirementText: MD }));

    expect(report.outcome).toBe('passed');
    const state = registry.get('thr-fn-1');
    expect(state.requirement?.criteria).toHaveLength(3);
    expect(state.points.length).toBeGreaterThan(0);
    expect(state.cases.length).toBeGreaterThan(0);
    const sources = (report.facts ?? []).map((f) => f.source);
    expect(sources).toContain('generate_test_points');
    expect(sources).toContain('generate_cases');
  });

  it('需求信息不足 → 出澄清问题，不生成用例', async () => {
    const registry = createFunctionalStateRegistry();
    const worker = createFunctionalWorker({ stateFor: (id) => registry.get(id) });

    const report = await worker.execute(ticket(), trigger({ requirementText: '# 标题\n\n短' }));

    expect(report.outcome).toBe('blocked');
    expect(report.needsHuman).toBe(true);
    expect(report.question).toContain('澄清');
    // 关键：一条用例都不许编
    expect(registry.get('thr-fn-1').cases).toHaveLength(0);
    expect(registry.get('thr-fn-1').points).toHaveLength(0);
  });

  it('没人执行过 → inconclusive，绝不记通过', async () => {
    const registry = createFunctionalStateRegistry();
    const worker = createFunctionalWorker({ stateFor: (id) => registry.get(id) });

    const report = await worker.execute(ticket(), trigger({ requirementText: MD }));

    expect(report.outcome).toBe('inconclusive');
    expect(report.outcome).not.toBe('passed');
    expect(report.summary).toContain('待人工执行');
    expect(report.needsHuman).toBe(true);
    // 没结果就没缺陷单
    expect(registry.get('thr-fn-1').defects).toHaveLength(0);
  });

  it('回填失败结果 → 归因 + 开缺陷草稿', async () => {
    const registry = createFunctionalStateRegistry();
    const worker = createFunctionalWorker({ stateFor: (id) => registry.get(id) });

    await worker.execute(ticket(), trigger({ requirementText: MD }));
    const state = registry.get('thr-fn-1');
    const target = state.cases[0];

    const report = await worker.execute(
      ticket({ id: 'tkt-fn-2' }),
      trigger({ requirementText: MD, results: [{ caseId: target.id, outcome: 'failed', actual: '实际结果与预期不符' }] }),
    );

    expect(report.outcome).toBe('failed');
    expect(state.defects).toHaveLength(1);
    expect(state.defects[0].status).toBe('draft');
    expect(state.defects[0].actual).toBe('实际结果与预期不符');
    const sources = (report.facts ?? []).map((f) => f.source);
    expect(sources).toContain('attribute');
  });

  it('回填全通过 → passed', async () => {
    const registry = createFunctionalStateRegistry();
    const worker = createFunctionalWorker({ stateFor: (id) => registry.get(id) });

    await worker.execute(ticket(), trigger({ requirementText: MD }));
    const state = registry.get('thr-fn-1');

    const report = await worker.execute(
      ticket({ id: 'tkt-fn-3' }),
      trigger({
        requirementText: MD,
        results: state.cases.map((c) => ({ caseId: c.id, outcome: 'passed' })),
      }),
    );

    expect(report.outcome).toBe('passed');
    expect(state.defects).toHaveLength(0);
  });
});

describe('状态隔离', () => {
  it('两条线索的用例集互不串味', async () => {
    const registry = createFunctionalStateRegistry();
    const worker = createFunctionalWorker({ stateFor: (id) => registry.get(id) });

    await worker.execute(ticket(), trigger({ requirementText: MD }));
    const reportB = await worker.execute(
      ticket({ threadId: 'thr-fn-2', id: 'tkt-fn-b' }),
      trigger({ requirementText: MD }, { id: 'trg-fn-b' }),
    );

    expect(registry.get('thr-fn-1').cases.length).toBeGreaterThan(0);
    expect(reportB.outcome).toBe('inconclusive');
  });
});

describe('报告与归因票', () => {
  it('没有需求就说没有，不编报告', async () => {
    const registry = createFunctionalStateRegistry();
    const worker = createFunctionalWorker({ stateFor: (id) => registry.get(id) });
    const report = await worker.execute(ticket({ kind: 'report' }), trigger({}));
    expect(report.outcome).toBe('blocked');
    expect(report.summary).toContain('还没有需求');
  });

  it('没有结果就不归因', async () => {
    const registry = createFunctionalStateRegistry();
    const worker = createFunctionalWorker({ stateFor: (id) => registry.get(id) });
    await worker.execute(ticket(), trigger({ requirementText: MD }));
    const report = await worker.execute(ticket({ kind: 'attribute', id: 'tkt-fn-4' }), trigger({ requirementText: MD }));
    expect(report.outcome).toBe('blocked');
    expect(report.summary).toContain('无法归因');
  });
});