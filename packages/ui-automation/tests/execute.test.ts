/**
 * 端侧执行器：结论与证据的行为。
 *
 * 这里用**模拟驱动**（确定性页面模型）跑——不是为了省事，
 * 而是为了让「步骤语义」在没有浏览器的环境里也可测、可回归。
 */
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMockDriver, executeUiCase, executeUiCases } from '../src/index.js';
import type { UiCase } from '../src/index.js';

const BASE = 'http://app.test';

const elements = {
  '#user': { text: '' },
  '#pwd': { text: '' },
  '#submit': { text: '登录' },
  '#hidden': { text: '藏起来了', visible: false },
};

const pages = [
  { url: `${BASE}/login`, text: '登录页 欢迎回来', elements },
  { url: `${BASE}/`, text: '首页 欢迎回来', elements },
];

const loginCase: UiCase = {
  id: 'login-ok',
  title: '登录成功',
  steps: [
    { kind: 'goto', url: '/login' },
    { kind: 'fill', selector: '#user', text: 'alice' },
    { kind: 'fill', selector: '#pwd', text: 'secret' },
    { kind: 'click', selector: '#submit' },
    { kind: 'expectText', text: '欢迎回来' },
  ],
};

describe('执行器 · 通过', () => {
  it('全部步骤成立 → passed，并留下步骤日志证据', async () => {
    const result = await executeUiCase({
      driver: createMockDriver(pages),
      uiCase: loginCase,
      baseUrl: BASE,
    });
    expect(result.outcome).toBe('passed');
    expect(result.steps).toBe(5);
    expect(result.failedStep).toBeUndefined();
    const trace = result.artifacts.find((a) => a.kind === 'trace');
    expect(trace?.name).toBe('login-ok-steps.json');
    expect(trace?.summary).toContain('5 步');
  });

  it('expectVisible 对不可见元素判失败（不是「看不见就算过」）', async () => {
    const result = await executeUiCase({
      driver: createMockDriver(pages),
      uiCase: {
        id: 'hidden',
        title: '隐藏元素',
        steps: [
          { kind: 'goto', url: '/' },
          { kind: 'expectVisible', selector: '#hidden' },
        ],
      },
      baseUrl: BASE,
    });
    expect(result.outcome).toBe('failed');
    expect(result.failedStep?.category).toBe('assertion');
  });
});

describe('执行器 · 失败分类', () => {
  it('断言不成立 → assertion（不是执行错误）', async () => {
    const result = await executeUiCase({
      driver: createMockDriver(pages),
      uiCase: {
        id: 'bad-text',
        title: '文案不符',
        steps: [
          { kind: 'goto', url: '/' },
          { kind: 'expectText', text: '再见' },
        ],
      },
      baseUrl: BASE,
    });
    expect(result.outcome).toBe('failed');
    expect(result.failedStep?.category).toBe('assertion');
    expect(result.failedStep?.stepIndex).toBe(1);
  });

  it('选择器找不到元素 → selector', async () => {
    const result = await executeUiCase({
      driver: createMockDriver(pages),
      uiCase: {
        id: 'no-el',
        title: '点不到',
        steps: [
          { kind: 'goto', url: '/' },
          { kind: 'click', selector: '#nope' },
        ],
      },
      baseUrl: BASE,
    });
    expect(result.outcome).toBe('failed');
    expect(result.failedStep?.category).toBe('selector');
  });

  it('页面打不开 → navigation', async () => {
    const result = await executeUiCase({
      driver: createMockDriver(pages),
      uiCase: {
        id: 'no-page',
        title: '页面不存在',
        steps: [{ kind: 'goto', url: '/nowhere' }],
      },
      baseUrl: BASE,
    });
    expect(result.outcome).toBe('failed');
    expect(result.failedStep?.category).toBe('navigation');
  });

  it('失败后不再执行后续步骤（未执行不记通过）', async () => {
    const result = await executeUiCase({
      driver: createMockDriver(pages),
      uiCase: {
        id: 'stop-early',
        title: '中途失败',
        steps: [
          { kind: 'goto', url: '/' },
          { kind: 'click', selector: '#nope' },
          { kind: 'expectText', text: '欢迎回来' },
        ],
      },
      baseUrl: BASE,
    });
    expect(result.outcome).toBe('failed');
    expect(result.steps).toBe(2); // 走到第 2 步就停了
    expect(result.failedStep?.stepIndex).toBe(1);
  });

  it('失败现场留下截图与 DOM 快照', async () => {
    const result = await executeUiCase({
      driver: createMockDriver(pages),
      uiCase: {
        id: 'evidence',
        title: '取证',
        steps: [
          { kind: 'goto', url: '/' },
          { kind: 'click', selector: '#nope' },
        ],
      },
      baseUrl: BASE,
    });
    expect(result.artifacts.some((a) => a.kind === 'screenshot')).toBe(true);
    expect(result.artifacts.some((a) => a.kind === 'dom')).toBe(true);
  });
});

describe('执行器 · 证据落端侧', () => {
  it('给了 evidenceDir → 证据落盘并返回 file:// 引用', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'qdesk-ui-'));
    const result = await executeUiCase({
      driver: createMockDriver(pages),
      uiCase: {
        id: 'on-disk',
        title: '落盘',
        steps: [
          { kind: 'goto', url: '/' },
          { kind: 'click', selector: '#nope' },
        ],
      },
      baseUrl: BASE,
      evidenceDir: dir,
    });
    const shot = result.artifacts.find((a) => a.kind === 'screenshot');
    expect(shot?.uri?.startsWith('file://')).toBe(true);
    expect(shot?.bytes).toBeGreaterThan(0);
    const path = join(dir, shot!.name);
    const info = await stat(path);
    expect(info.size).toBeGreaterThan(0);
  });

  it('不给 evidenceDir → 证据只留引用，不谎称已落盘', async () => {
    const result = await executeUiCase({
      driver: createMockDriver(pages),
      uiCase: loginCase,
      baseUrl: BASE,
    });
    expect(result.artifacts.every((a) => a.uri === undefined)).toBe(true);
  });
});

describe('执行器 · 批量', () => {
  it('一条失败不阻断其余用例', async () => {
    const results = await executeUiCases({
      driver: createMockDriver(pages),
      cases: [
        loginCase,
        {
          id: 'broken',
          title: '坏的',
          steps: [{ kind: 'goto', url: '/nowhere' }],
        },
      ],
      baseUrl: BASE,
    });
    expect(results).toHaveLength(2);
    expect(results[0].outcome).toBe('passed');
    expect(results[1].outcome).toBe('failed');
  });
});