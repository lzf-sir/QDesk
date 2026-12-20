import { describe, expect, it } from 'vitest';
import { Gate, createRuleBasedAssessor, defaultGateRules } from '../src/index.js';
import { trigger } from './helpers.js';

describe('Gate · Fast Path', () => {
  const gate = new Gate(defaultGateRules());

  it('默认规则集按顺序命中', () => {
    expect(gate.evaluate(trigger()).verdict).toBe('accept');
    // IM 默认不在白名单内，需显式开启（见 docs/superagent-design.md §3.2.2）
    expect(gate.evaluate(trigger({ source: 'im' })).rule).toBe('source-not-allowed');
  });

  it('信源白名单生效', () => {
    const g = new Gate([
      { name: 'src', match: (t) => t.source === 'ci', verdict: 'drop', reason: 'CI 源已关' },
      { name: 'ok', match: () => true, verdict: 'accept' },
    ]);
    expect(g.evaluate(trigger()).verdict).toBe('drop');
  });

  it('项目白名单生效', () => {
    const g = new Gate(defaultGateRules());
    const decision = g.evaluate(
      trigger({ labels: { project: 'other' } }),
      {
        allowedSources: ['ci'],
        allowedProjects: ['qdesk'],
        actionableTypes: ['test_failed'],
        botPrefixes: [],
      },
    );
    expect(decision.verdict).toBe('drop');
    expect(decision.rule).toBe('project-not-allowed');
  });
});

describe('Slow Path · 规则研判器', () => {
  it('命中规则时给出指定动作', async () => {
    const assessor = createRuleBasedAssessor({
      test_failed: { action: 'open_ticket', reason: '失败需要复现', kind: 'attribute' },
    });
    const result = await assessor.assess(trigger(), {
      knownThreadKeys: [],
      knownFacts: [],
      seenIdempotencyKeys: [],
    });
    expect(result.action).toBe('open_ticket');
    expect(result.kind).toBe('attribute');
  });

  it('无匹配规则时保守默认 ignore', async () => {
    const assessor = createRuleBasedAssessor({});
    const result = await assessor.assess(trigger(), {
      knownThreadKeys: [],
      knownFacts: [],
      seenIdempotencyKeys: [],
    });
    expect(result.action).toBe('ignore');
  });

  it('批量研判一次返回多条结论', async () => {
    const assessor = createRuleBasedAssessor({
      test_failed: { action: 'open_ticket', reason: 'x' },
    });
    const out = await assessor.assessBatch?.([trigger(), trigger()], {
      knownThreadKeys: [],
      knownFacts: [],
      seenIdempotencyKeys: [],
    });
    expect(out).toHaveLength(2);
  });
});