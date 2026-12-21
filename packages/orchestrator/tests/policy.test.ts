/**
 * 路由策略：同一类事件按**事实**分派到不同工作台。
 *
 * 关键场景：CI 失败有两种——接口的、UI 的。
 * 浏览器里的问题在接口台上查不出来，硬塞给它只会得到误导性的结论。
 */
import { describe, expect, it } from 'vitest';
import { defaultRoutePolicy, isUiFailureTrigger, policyAssessor } from '../src/index.js';
import type { Trigger } from '../src/index.js';

function trigger(over: Partial<Trigger> = {}): Trigger {
  return {
    id: 'trg-1',
    source: 'ci',
    type: 'test_failed',
    idempotencyKey: 'idem-1',
    threadKey: 'feature:login',
    title: 'CI 失败',
    body: '{}',
    at: '2026-12-20T10:00:00.000Z',
    ...over,
  };
}

const ctx = { knownThreadKeys: [], knownFacts: [], seenIdempotencyKeys: [] };

describe('默认策略 · 按事实分派', () => {
  it('普通 CI 失败 → 接口测试台', async () => {
    const a = await policyAssessor().assess(trigger(), ctx);
    expect(a.action).toBe('open_ticket');
    expect(a.kind).toBe('execute');
    expect(a.workbench).toBe('api');
  });

  it('UI 失败（labels.target=ui）→ UI 自动化台', async () => {
    const a = await policyAssessor().assess(
      trigger({ labels: { target: 'ui' } }),
      ctx,
    );
    expect(a.workbench).toBe('ui-automation');
    expect(a.kind).toBe('execute');
  });

  it('labels.suite=e2e 也算 UI', async () => {
    const a = await policyAssessor().assess(
      trigger({ labels: { suite: 'e2e' } }),
      ctx,
    );
    expect(a.workbench).toBe('ui-automation');
  });

  it('没标注 → 保守走接口台（不猜）', async () => {
    const a = await policyAssessor().assess(trigger({ labels: { project: 'x' } }), ctx);
    expect(a.workbench).toBe('api');
  });
});

describe('策略 · 规则匹配', () => {
  it('多条规则：取第一条命中的', async () => {
    const assessor = policyAssessor({
      test_failed: [
        {
          action: 'open_ticket',
          kind: 'execute',
          workbench: 'ui-automation',
          reason: 'UI',
          match: (t) => t.labels?.target === 'ui',
        },
        { action: 'open_ticket', kind: 'execute', workbench: 'api', reason: '接口' },
      ],
    });
    expect((await assessor.assess(trigger({ labels: { target: 'ui' } }), ctx)).workbench).toBe(
      'ui-automation',
    );
    expect((await assessor.assess(trigger(), ctx)).workbench).toBe('api');
  });

  it('没有规则命中 → 保守 ignore', async () => {
    const assessor = policyAssessor({
      test_failed: [
        {
          action: 'open_ticket',
          kind: 'execute',
          workbench: 'ui-automation',
          reason: 'UI',
          match: (t) => t.labels?.target === 'ui',
        },
      ],
    });
    const a = await assessor.assess(trigger(), ctx);
    expect(a.action).toBe('ignore');
  });

  it('条件求值出错 → 当作没命中（不因一条坏规则开任务）', async () => {
    const assessor = policyAssessor({
      test_failed: {
        action: 'open_ticket',
        kind: 'execute',
        reason: '会炸的规则',
        match: () => {
          throw new Error('boom');
        },
      },
    });
    const a = await assessor.assess(trigger(), ctx);
    expect(a.action).toBe('ignore');
  });

  it('单条规则（老写法）照常工作', async () => {
    const assessor = policyAssessor({
      test_failed: { action: 'open_ticket', kind: 'attribute', workbench: 'api', reason: 'x' },
    });
    const a = await assessor.assess(trigger(), ctx);
    expect(a.action).toBe('open_ticket');
    expect(a.kind).toBe('attribute');
  });
});

describe('isUiFailureTrigger', () => {
  it('认 ui / ui-automation / e2e', () => {
    expect(isUiFailureTrigger(trigger({ labels: { target: 'ui' } }))).toBe(true);
    expect(isUiFailureTrigger(trigger({ labels: { target: 'UI-Automation' } }))).toBe(true);
    expect(isUiFailureTrigger(trigger({ labels: { suite: 'e2e' } }))).toBe(true);
  });
  it('不认 api / 空标签', () => {
    expect(isUiFailureTrigger(trigger({ labels: { target: 'api' } }))).toBe(false);
    expect(isUiFailureTrigger(trigger())).toBe(false);
  });
});

describe('默认策略的形状', () => {
  it('test_failed 配了多条规则（UI 优先，接口兜底）', () => {
    const policy = defaultRoutePolicy();
    const rules = policy.test_failed;
    expect(Array.isArray(rules)).toBe(true);
    if (Array.isArray(rules)) {
      expect(rules).toHaveLength(2);
      expect(rules[0].workbench).toBe('ui-automation');
      expect(rules[1].workbench).toBe('api');
    }
  });
});