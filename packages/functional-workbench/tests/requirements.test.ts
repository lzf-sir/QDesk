/**
 * 需求解析：提取验收标准，以及**信息不足时问人**。
 *
 * 这一组测试守的是功能台最容易犯的错：
 * 需求写得含糊时，Agent 自己脑补一套验收标准，然后写出一堆看着很像样的用例。
 * 那不是测试，那是自我安慰——所以含糊就必须变成澄清问题。
 */
import { describe, expect, it } from 'vitest';
import { detectIrreversible, detectPriority, parseRequirement } from '../src/index.js';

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

describe('Markdown 需求', () => {
  it('提取标题、验收标准与来源', () => {
    const { requirement, questions } = parseRequirement({ text: MD, source: 'prd.md' });
    expect(questions).toHaveLength(0);
    expect(requirement?.title).toBe('订单导出');
    expect(requirement?.criteria).toHaveLength(6);
    expect(requirement?.criteria[0].id).toBe('AC-1');
    expect(requirement?.source).toBe('prd.md');
  });

  it('验收标准的编号与正文分开', () => {
    const { requirement } = parseRequirement({ text: MD });
    expect(requirement?.criteria[0].text).toBe('商家可以导出自己店铺的订单 CSV');
  });

  it('识别优先级标记', () => {
    const { requirement } = parseRequirement({ text: MD });
    const byId = new Map(requirement?.criteria.map((c) => [c.id, c]));
    expect(byId.get('AC-2')?.priority).toBe('P0');
    expect(byId.get('AC-6')?.priority).toBe('P1');
    // 没有标记的按 P1（中间值，不替人决定轻重）
    expect(byId.get('AC-1')?.priority).toBe('P1');
  });

  it('识别不可逆动作', () => {
    const { requirement } = parseRequirement({ text: MD });
    const byId = new Map(requirement?.criteria.map((c) => [c.id, c]));
    expect(byId.get('AC-3')?.irreversible).toBe(true);
    expect(byId.get('AC-5')?.irreversible).toBe(true);
    expect(byId.get('AC-1')?.irreversible).toBe(false);
  });

  it('没有验收标准 → 出澄清问题，不给半截需求', () => {
    const { requirement, questions } = parseRequirement({
      text: '# 一个标题\n\n随便写点什么。',
    });
    expect(requirement?.criteria).toHaveLength(0);
    expect(questions.length).toBeGreaterThan(0);
    expect(questions.map((q) => q.id)).toContain('req-missing-criteria');
  });

  it('正文太短 → 也要问清楚', () => {
    const { questions } = parseRequirement({ text: '# 标题\n\n短\n\n## 验收标准\n- [ ] 做某件事' });
    expect(questions.map((q) => q.id)).toContain('req-thin-context');
  });

  it('空输入 → 只问问题，不报错', () => {
    const { requirement, questions } = parseRequirement({ text: '   ' });
    expect(requirement).toBeUndefined();
    expect(questions.map((q) => q.id)).toContain('req-missing-text');
  });
});

describe('JSON 需求', () => {
  it('解析结构化验收标准', () => {
    const { requirement, questions } = parseRequirement({
      text: JSON.stringify({
        id: 'REQ-9',
        title: '退款',
        body: '用户可以在订单完成后发起退款申请，退款金额不超过订单金额。',
        criteria: [
          { id: 'AC-1', text: '用户可以发起退款', priority: 'P0' },
          { id: 'AC-2', text: '退款金额不超过订单金额', priority: 'P2' },
        ],
      }),
    });
    expect(questions).toHaveLength(0);
    expect(requirement?.id).toBe('REQ-9');
    expect(requirement?.title).toBe('退款');
    expect(requirement?.criteria).toHaveLength(2);
    expect(requirement?.criteria[0].priority).toBe('P0');
    expect(requirement?.criteria[1].priority).toBe('P2');
  });

  it('JSON 里的字符串验收标准也能吃', () => {
    const { requirement } = parseRequirement({
      text: JSON.stringify({
        title: '标题',
        body: '这是一段足够长的需求说明，用来避免触发上下文过短的澄清问题。',
        criteria: ['用户可以导出订单', '导出条数不超过 1000 条'],
      }),
    });
    expect(requirement?.criteria).toHaveLength(2);
    expect(requirement?.criteria[1].id).toBe('AC-2');
  });

  it('非法 JSON 当 Markdown 处理并留下提示', () => {
    const { notes } = parseRequirement({ text: '{ 这不是 JSON' });
    expect(notes.some((n) => n.includes('JSON 解析失败'))).toBe(true);
  });
});

describe('关键词判定', () => {
  it('不可逆关键词', () => {
    expect(detectIrreversible('支付成功后不可撤销')).toBe(true);
    expect(detectIrreversible('删除订单')).toBe(true);
    expect(detectIrreversible('查看订单列表')).toBe(false);
  });

  it('优先级标记不误伤普通单词', () => {
    expect(detectPriority('(P0)')).toBe('P0');
    expect(detectPriority('优先级 P2')).toBe('P2');
    expect(detectPriority('TOP1 排行榜')).toBeUndefined();
  });
});