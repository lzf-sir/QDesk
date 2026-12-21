/**
 * 测试点生成：**确定性**是这里唯一的要求。
 *
 * 同一个需求跑两次必须得到一模一样的测试点——
 * 否则评审无从下手，复现无从谈起，
 * 「上次为什么没有这条」会变成永远答不上来的问题。
 */
import { describe, expect, it } from 'vitest';
import { generateTestPoints, parseRequirement, POINT_RULES } from '../src/index.js';

const MD = `# 订单导出

商家可以把订单导出为 CSV 文件，单次最多导出 1000 条，导出文件保留 7 天后自动删除。

## 验收标准

- [ ] AC-1 商家可以导出自己店铺的订单 CSV
- [ ] AC-2 单次导出条数不超过 1000 条 (P0)
- [ ] AC-3 导出文件保留 7 天后自动删除
- [ ] AC-4 普通店员不能导出全店订单，只有管理员可以
- [ ] AC-5 删除订单后导出文件应同步更新
- [ ] AC-6 两人同时导出同一批订单时只生成一个文件 (P1)
`;

function points() {
  const { requirement } = parseRequirement({ text: MD });
  return generateTestPoints(requirement!);
}

describe('测试点生成', () => {
  it('同样的需求，两次生成完全一致', () => {
    expect(points()).toEqual(points());
  });

  it('每条验收标准至少覆盖正向与反向', () => {
    const req = parseRequirement({ text: MD }).requirement!;
    const ps = generateTestPoints(req);
    for (const c of req.criteria) {
      const rules = ps.filter((p) => p.criterionId === c.id).map((p) => p.rule);
      expect(rules).toContain('ac-positive');
      expect(rules).toContain('ac-negative');
    }
  });

  it('提到上限的验收标准长出边界测试点', () => {
    const ps = points();
    const boundary = ps.find((p) => p.criterionId === 'AC-2' && p.rule === 'ac-boundary');
    expect(boundary).toBeDefined();
    expect(boundary?.dimension).toBe('boundary');
  });

  it('提到角色的验收标准长出权限测试点', () => {
    const ps = points();
    const perm = ps.find((p) => p.criterionId === 'AC-4' && p.rule === 'ac-permission');
    expect(perm).toBeDefined();
    expect(perm?.dimension).toBe('permission');
  });

  it('提到同时的验收标准长出并发测试点', () => {
    const ps = points();
    const conc = ps.find((p) => p.criterionId === 'AC-6' && p.rule === 'ac-concurrency');
    expect(conc).toBeDefined();
    expect(conc?.dimension).toBe('concurrency');
  });

  it('不可逆动作长出专门的测试点，并打上标记', () => {
    const ps = points();
    const irr = ps.filter((p) => p.rule === 'ac-irreversible');
    expect(irr.length).toBeGreaterThan(0);
    expect(irr.every((p) => p.irreversible)).toBe(true);
    // 不可逆测试点必然落在有删除动作的验收标准上
    expect(irr.every((p) => ['AC-3', 'AC-5'].includes(p.criterionId))).toBe(true);
  });

  it('每条测试点都记着生成规则与依据原文', () => {
    for (const p of points()) {
      expect(POINT_RULES).toContain(p.rule);
      expect(p.evidence.length).toBeGreaterThan(0);
      expect(p.title.length).toBeGreaterThan(0);
    }
  });

  it('没有验收标准就没有测试点（不编造）', () => {
    const req = parseRequirement({ text: '# 标题' }).requirement!;
    expect(generateTestPoints(req)).toHaveLength(0);
  });
});