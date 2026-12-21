/**
 * UI 失败归因：只认证据，不猜。
 *
 * 特别盯住两类最容易搞错的：
 *   · 选择器过期 → 脚本问题（改脚本），不是产品缺陷（开缺陷单）
 *   · 浏览器崩了 → 环境问题（不计入缺陷率）
 */
import { describe, expect, it } from 'vitest';
import { attributeUiFailure, attributeUiResults, summarizeUiAttribution } from '../src/index.js';
import type { UiCaseResult } from '../src/index.js';

function result(over: Partial<UiCaseResult> = {}): UiCaseResult {
  return {
    caseId: 'c1',
    title: '用例',
    outcome: 'failed',
    steps: 2,
    durationMs: 10,
    artifacts: [],
    ...over,
  };
}

describe('归因 · 分类到结论', () => {
  it('通过 → 不归因', () => {
    expect(attributeUiFailure(result({ outcome: 'passed' }))).toBeUndefined();
  });

  it('断言不成立 → 疑似产品缺陷', () => {
    const a = attributeUiFailure(
      result({
        failedStep: {
          stepIndex: 1,
          kind: 'expectText',
          message: '页面文本不含「再见」',
          category: 'assertion',
        },
      }),
    );
    expect(a?.kind).toBe('product');
  });

  it('选择器找不到 → 脚本问题（不是产品缺陷）', () => {
    const a = attributeUiFailure(
      result({
        failedStep: {
          stepIndex: 2,
          kind: 'click',
          selector: '#submit',
          message: '找不到元素：#submit',
          category: 'selector',
        },
      }),
    );
    expect(a?.kind).toBe('script');
    expect(a?.confidence).toBe('high');
  });

  it('页面 404 → 脚本问题（地址与定义不一致）', () => {
    const a = attributeUiFailure(
      result({
        failedStep: {
          stepIndex: 0,
          kind: 'goto',
          message: '打开页面失败：404 Not Found',
          category: 'navigation',
        },
      }),
    );
    expect(a?.kind).toBe('script');
  });

  it('页面打不开（非 404）→ 环境问题', () => {
    const a = attributeUiFailure(
      result({
        failedStep: {
          stepIndex: 0,
          kind: 'goto',
          message: '打开页面失败：net::ERR_CONNECTION_REFUSED',
          category: 'navigation',
        },
      }),
    );
    expect(a?.kind).toBe('environment');
  });

  it('超时 → 环境问题', () => {
    const a = attributeUiFailure(
      result({
        failedStep: {
          stepIndex: 1,
          kind: 'click',
          message: '超时 10000ms',
          category: 'timeout',
        },
      }),
    );
    expect(a?.kind).toBe('environment');
  });

  it('执行中断 → 环境问题（连红在哪都不知道，不能下产品结论）', () => {
    const a = attributeUiFailure(
      result({ outcome: 'errored', error: '浏览器启动失败' }),
    );
    expect(a?.kind).toBe('environment');
    expect(a?.confidence).toBe('high');
  });
});

describe('归因 · 汇总', () => {
  it('按类型计数并给摘要', () => {
    const { attributions, counts } = attributeUiResults([
      result({ caseId: 'a', outcome: 'passed' }),
      result({
        caseId: 'b',
        failedStep: { stepIndex: 0, kind: 'click', message: 'x', category: 'selector' },
      }),
      result({
        caseId: 'c',
        failedStep: { stepIndex: 0, kind: 'expectText', message: 'x', category: 'assertion' },
      }),
    ]);
    expect(attributions).toHaveLength(2);
    expect(counts.script).toBe(1);
    expect(counts.product).toBe(1);
    expect(summarizeUiAttribution(counts)).toContain('1 条脚本/用例问题');
  });
});