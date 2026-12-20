import { describe, expect, it } from 'vitest';
import { createLlmAssessor, createRuleBasedAssessor, parseVerdicts } from '../src/index.js';
import { trigger } from './helpers.js';

const ctx = { knownThreadKeys: [], knownFacts: [], seenIdempotencyKeys: [] };

describe('LLM 研判器 · 批处理', () => {
  it('一批事件只调一次模型（批处理的核心收益）', async () => {
    let calls = 0;
    const assessor = createLlmAssessor({
      judge: async () => {
        calls += 1;
        return '[{"action":"open_ticket","reason":"a"},{"action":"ignore","reason":"b"},{"action":"open_ticket","reason":"c"}]';
      },
      fallback: createRuleBasedAssessor({}),
    });

    const out = await assessor.assessBatch?.(
      [trigger({ id: 'trg-1' }), trigger({ id: 'trg-2' }), trigger({ id: 'trg-3' })],
      ctx,
    );
    expect(calls).toBe(1);
    expect(out?.map((o) => o.action)).toEqual(['open_ticket', 'ignore', 'open_ticket']);
  });

  it('结论与事件一一对应', async () => {
    const assessor = createLlmAssessor({
      judge: async () => '[{"action":"open_ticket","reason":"x","kind":"attribute","workbench":"api"}]',
      fallback: createRuleBasedAssessor({}),
    });
    const [out] = (await assessor.assessBatch?.([trigger()], ctx)) ?? [];
    expect(out.action).toBe('open_ticket');
    expect(out.kind).toBe('attribute');
    expect(out.workbench).toBe('api');
  });
});

describe('LLM 研判器 · 保守默认', () => {
  it('模型输出不可解析 → 走兜底研判（不开任务）', async () => {
    let fallbackCalls = 0;
    const fallback = {
      assess: async () => {
        fallbackCalls += 1;
        return { action: 'ignore' as const, reason: '兜底' };
      },
    };
    const assessor = createLlmAssessor({
      judge: async () => '抱歉，我无法完成这个任务。',
      fallback,
    });

    const out = await assessor.assessBatch?.([trigger()], ctx);
    expect(fallbackCalls).toBe(1);
    expect(out?.[0].action).toBe('ignore');
  });

  it('模型调用抛错 → 走兜底研判', async () => {
    const fallback = {
      assess: async () => ({ action: 'ignore' as const, reason: '兜底' }),
    };
    const assessor = createLlmAssessor({
      judge: async () => {
        throw new Error('provider 超时');
      },
      fallback,
    });
    const out = await assessor.assessBatch?.([trigger()], ctx);
    expect(out?.[0].action).toBe('ignore');
  });

  it('模型给出未知动作 → 该条保守忽略', async () => {
    const assessor = createLlmAssessor({
      judge: async () => '[{"action":"delete_everything","reason":"?"}]',
      fallback: createRuleBasedAssessor({}),
    });
    const out = await assessor.assessBatch?.([trigger()], ctx);
    expect(out?.[0].action).toBe('ignore');
    expect(out?.[0].reason).toContain('未知动作');
  });

  it('结论条数不足 → 缺失的按 ignore 处理', async () => {
    const assessor = createLlmAssessor({
      judge: async () => '[{"action":"open_ticket","reason":"a"}]',
      fallback: createRuleBasedAssessor({}),
    });
    const out = await assessor.assessBatch?.(
      [trigger({ id: 'trg-1' }), trigger({ id: 'trg-2' })],
      ctx,
    );
    expect(out?.[0].action).toBe('open_ticket');
    expect(out?.[1].action).toBe('ignore');
  });
});

describe('JSON 提取', () => {
  it('容忍 ```json 包裹与前后废话', () => {
    const parsed = parseVerdicts('好的，结果如下：\n```json\n[{"action":"ignore"}]\n```\n以上。');
    expect(parsed).toEqual([{ action: 'ignore' }]);
  });

  it('没有数组时返回 null', () => {
    expect(parseVerdicts('没有 JSON')).toBeNull();
    expect(parseVerdicts('[{"action":}]')).toBeNull();
  });
});