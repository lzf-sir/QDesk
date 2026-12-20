import { describe, expect, it } from 'vitest';
import { ContextAssembler } from '../src/index.js';

function item(id: string, bytes: number, at: string, refs?: string[]) {
  return { id, kind: 'fact' as const, text: 'x'.repeat(bytes), at, bytes, refs };
}

describe('ContextAssembler · Inline & Spill', () => {
  it('近期内容内联，窗口外内容 spill', () => {
    const ctx = new ContextAssembler({ budgetBytes: 1000, inlineWindow: 2 });
    ctx.add(item('a', 10, '2026-12-01T00:00:00Z'));
    ctx.add(item('b', 10, '2026-12-02T00:00:00Z'));
    ctx.add(item('c', 10, '2026-12-03T00:00:00Z'));

    const plan = ctx.build();
    expect(plan.inline.map((i) => i.id)).toEqual(['b', 'c']);
    expect(plan.spill.map((i) => i.id)).toEqual(['a']);
  });

  it('超预算时把更老的内联项挤出去', () => {
    const ctx = new ContextAssembler({ budgetBytes: 25, inlineWindow: 5 });
    ctx.add(item('a', 20, '2026-12-01T00:00:00Z'));
    ctx.add(item('b', 20, '2026-12-02T00:00:00Z'));
    const plan = ctx.build();
    expect(plan.inline).toHaveLength(1);
    expect(plan.inline[0].id).toBe('b');
    expect(plan.spill.map((i) => i.id)).toEqual(['a']);
  });

  it('spill 的内容仍可按 ID 续读', () => {
    const ctx = new ContextAssembler({ budgetBytes: 10, inlineWindow: 5 });
    ctx.add(item('a', 100, '2026-12-01T00:00:00Z'));
    ctx.build();
    expect(ctx.recall('a')?.id).toBe('a');
  });
});

describe('ContextAssembler · 链式召回', () => {
  it('从当前对象逐跳找回上游上下文', () => {
    const ctx = new ContextAssembler({ budgetBytes: 10_000, inlineWindow: 100 });
    ctx.add(item('assert-1', 10, '2026-12-03T00:00:00Z'));
    ctx.add(item('tkt-9f2', 10, '2026-12-02T00:00:00Z', ['assert-1']));
    ctx.add(item('thr-login', 10, '2026-12-01T00:00:00Z', ['tkt-9f2']));
    ctx.add(item('run-old', 10, '2025-09-14T00:00:00Z', ['thr-login']));

    const chain = ctx.chainOfRecall('assert-1');
    expect(chain.map((i) => i.id)).toEqual(['tkt-9f2', 'thr-login', 'run-old']);
  });

  it('无引用关系时返回空链', () => {
    const ctx = new ContextAssembler({ budgetBytes: 10_000, inlineWindow: 100 });
    ctx.add(item('x', 10, '2026-12-01T00:00:00Z'));
    expect(ctx.chainOfRecall('x')).toEqual([]);
  });
});