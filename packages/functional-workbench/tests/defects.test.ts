/**
 * 缺陷草稿：**只有失败才开单**，而且只开草稿。
 *
 * 这里守的是功能台的生命线：缺陷单是给人添活的。
 * 把 flaky、需求歧义、环境抖动开成缺陷，用不了几轮，
 * 人就会对功能台的结论免疫——免疫之后，这台就白做了。
 */
import { describe, expect, it } from 'vitest';
import {
  attributeResults,
  buildCases,
  buildDefectDrafts,
  deriveSeverity,
  generateTestPoints,
  parseRequirement,
} from '../src/index.js';

const MD = `# 订单导出

商家可以把订单导出为 CSV 文件，单次最多导出 1000 条，导出文件保留 7 天后自动删除。

## 验收标准

- [ ] AC-1 商家可以导出自己店铺的订单 CSV (P2)
- [ ] AC-2 单次导出条数不超过 1000 条 (P0)
- [ ] AC-4 普通店员不能导出全店订单，只有管理员可以 (P0)
`;

function fixture() {
  const req = parseRequirement({ text: MD }).requirement!;
  const points = generateTestPoints(req);
  const cases = buildCases(req, points);
  return { req, points, cases };
}

describe('只有失败才开单', () => {
  it('passed / blocked / not_run 都不开单', () => {
    const { points, cases } = fixture();
    const built = buildDefectDrafts({
      cases,
      points,
      results: [
        { caseId: cases[0].id, outcome: 'passed' },
        { caseId: cases[1].id, outcome: 'blocked', note: '环境未启动' },
        { caseId: cases[2].id, outcome: 'not_run' },
      ],
    });
    expect(built.drafts).toHaveLength(0);
  });

  it('failed 才开单，且是草稿', () => {
    const { points, cases } = fixture();
    const built = buildDefectDrafts({
      cases,
      points,
      results: [{ caseId: cases[0].id, outcome: 'failed', actual: '导出条数为 0' }],
    });
    expect(built.drafts).toHaveLength(1);
    expect(built.drafts[0].status).toBe('draft');
    expect(built.drafts[0].actual).toBe('导出条数为 0');
    expect(built.drafts[0].sourceCaseId).toBe(cases[0].id);
    expect(built.drafts[0].steps.length).toBeGreaterThan(0);
  });
});

describe('归因决定开不开单', () => {
  it('归因为环境问题的失败不开单，但说清楚为什么', () => {
    const { points, cases } = fixture();
    const built = buildDefectDrafts({
      cases,
      points,
      results: [{ caseId: cases[0].id, outcome: 'failed', actual: '服务不可用' }],
      attributions: new Map([[cases[0].id, 'environment']]),
    });
    expect(built.drafts).toHaveLength(0);
    expect(built.skipped).toHaveLength(1);
    expect(built.skipped[0].reason).toContain('环境问题');
  });

  it('归因为需求歧义的失败不开单', () => {
    const { points, cases } = fixture();
    const built = buildDefectDrafts({
      cases,
      points,
      results: [{ caseId: cases[0].id, outcome: 'failed', actual: '验收标准不明确' }],
      attributions: new Map([[cases[0].id, 'requirement']]),
    });
    expect(built.drafts).toHaveLength(0);
    expect(built.skipped[0].reason).toContain('澄清');
  });

  it('归因为证据不足的失败照样开单，但严重级不乱加权', () => {
    const { points, cases } = fixture();
    const built = buildDefectDrafts({
      cases,
      points,
      results: [{ caseId: cases[0].id, outcome: 'failed' }],
      attributions: new Map([[cases[0].id, 'unknown']]),
    });
    expect(built.drafts).toHaveLength(1);
    expect(built.drafts[0].severityReason).toContain('需人工复核');
  });
});

describe('严重级推导可审计', () => {
  it('优先级打底、维度加权', () => {
    const { points } = fixture();
    const p0 = points.find((p) => p.priority === 'P0' && p.dimension === 'permission')!;
    const { severity, reason } = deriveSeverity(p0);
    expect(severity).toBe('blocker');
    expect(reason).toContain('P0');
    expect(reason).toContain('permission');
  });

  it('P2 的正向用例只到 major', () => {
    const { points } = fixture();
    const p = points.find((x) => x.priority === 'P2' && x.dimension === 'positive')!;
    expect(deriveSeverity(p).severity).toBe('major');
  });

  it('归因不明时不加权', () => {
    const { points } = fixture();
    const p = points.find((x) => x.priority === 'P0' && x.dimension === 'positive')!;
    const { reason } = deriveSeverity(p, 'unknown');
    expect(reason).toContain('未加权');
  });
});

describe('归因只用证据', () => {
  it('失败且没有环境迹象 → 产品实现问题', () => {
    const { cases } = fixture();
    const { attributions, counts } = attributeResults(
      [{ caseId: cases[0].id, outcome: 'failed', actual: '实际导出 0 条，预期 3 条' }],
      cases,
    );
    expect(counts.product).toBe(1);
    expect(attributions[0].kind).toBe('product');
  });

  it('blocked 一律算环境问题，不算缺陷', () => {
    const { cases } = fixture();
    const { counts } = attributeResults([{ caseId: cases[0].id, outcome: 'blocked' }], cases);
    expect(counts.environment).toBe(1);
    expect(counts.product).toBe(0);
  });

  it('passed 不产生归因', () => {
    const { cases } = fixture();
    const { attributions } = attributeResults([{ caseId: cases[0].id, outcome: 'passed' }], cases);
    expect(attributions).toHaveLength(0);
  });

  it('失败但没记实际结果 → 证据不足', () => {
    const { cases } = fixture();
    const { counts } = attributeResults([{ caseId: cases[0].id, outcome: 'failed' }], cases);
    expect(counts.unknown).toBe(1);
  });
});