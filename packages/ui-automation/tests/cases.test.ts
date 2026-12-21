/**
 * UI 任务负载：解析与校验。
 *
 * 负载是**不可信输入**（来自 CI webhook），所以解析要挑得干净、
 * 校验要在端侧跑之前把问题说清楚。
 */
import { describe, expect, it } from 'vitest';
import { parseUiTaskInput, selectUiCases, validateUiCase } from '../src/index.js';

describe('解析', () => {
  it('读出结构化用例', () => {
    const input = parseUiTaskInput(
      JSON.stringify({
        baseUrl: 'http://app.test',
        env: 'dev',
        cases: [
          {
            id: 'login-ok',
            title: '登录成功',
            steps: [
              { kind: 'goto', url: '/login' },
              { kind: 'fill', selector: '#u', text: 'alice' },
            ],
          },
        ],
      }),
    );
    expect(input.cases).toHaveLength(1);
    expect(input.cases[0].id).toBe('login-ok');
    expect(input.cases[0].steps[1].text).toBe('alice');
    expect(input.baseUrl).toBe('http://app.test');
    expect(input.env).toBe('dev');
  });

  it('非 JSON / 非法 JSON → 空用例（不猜）', () => {
    expect(parseUiTaskInput('hello').cases).toEqual([]);
    expect(parseUiTaskInput('{oops').cases).toEqual([]);
    expect(parseUiTaskInput('[]').cases).toEqual([]);
  });

  it('丢掉没 id 的用例与非法步骤，保留其余', () => {
    const input = parseUiTaskInput(
      JSON.stringify({
        cases: [
          { id: 'ok', steps: [{ kind: 'goto', url: '/' }] },
          { title: '没 id' },
          { id: 'bad-step', steps: [{ kind: '飞行' }] },
        ],
      }),
    );
    // 「没 id」的用例直接丢掉；步骤非法的用例保留下来，
    // 让校验环节报出「用例 bad-step 没有任何步骤」——比笼统说「没用例」有用。
    expect(input.cases.map((c) => c.id)).toEqual(['ok', 'bad-step']);
    expect(validateUiCase(input.cases[1]).ok).toBe(false);
  });

  it('env 只认 dev/staging/prod', () => {
    expect(parseUiTaskInput(JSON.stringify({ env: 'production' })).env).toBeUndefined();
    expect(parseUiTaskInput(JSON.stringify({ env: 'prod' })).env).toBe('prod');
  });
});

describe('校验', () => {
  it('空步骤 → 不合法', () => {
    expect(validateUiCase({ id: 'x', title: 'x', steps: [] }).ok).toBe(false);
  });

  it('click 缺选择器 → 不合法', () => {
    const r = validateUiCase({ id: 'x', title: 'x', steps: [{ kind: 'click' }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('selector');
  });

  it('fill 缺内容 → 不合法', () => {
    const r = validateUiCase({
      id: 'x',
      title: 'x',
      steps: [{ kind: 'fill', selector: '#a' }],
    });
    expect(r.ok).toBe(false);
  });

  it('正常用例 → 合法', () => {
    expect(
      validateUiCase({
        id: 'x',
        title: 'x',
        steps: [
          { kind: 'goto', url: '/' },
          { kind: 'expectText', text: 'ok' },
        ],
      }).ok,
    ).toBe(true);
  });
});

describe('挑选用例', () => {
  const cases = [
    { id: 'a', title: 'a', steps: [] },
    { id: 'b', title: 'b', steps: [] },
  ];
  it('不指定 → 全跑', () => {
    expect(selectUiCases(cases)).toHaveLength(2);
  });
  it('指定 → 只跑那一条', () => {
    expect(selectUiCases(cases, 'b').map((c) => c.id)).toEqual(['b']);
  });
  it('指定了不存在的 → 退回全部（不静默跑 0 条）', () => {
    expect(selectUiCases(cases, 'zzz')).toHaveLength(2);
  });
});