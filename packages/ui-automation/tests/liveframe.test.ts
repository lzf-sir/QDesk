/**
 * 实时帧（「内置浏览器视窗」的直播画面）：
 *   ① 执行器按 init/running/done/failed 推帧，seq 递增、带 url；
 *   ② 帧失败（回调抛错）绝不影响执行与结论——帧是直播不是证据；
 *   ③ LiveFrameHub：入 ring、容量上限、广播、非法帧拒收。
 */
import { describe, expect, it } from 'vitest';
import { createMockDriver, executeUiCase, type UiLiveFrame } from '../src/index.js';

const PAGES = [
  {
    url: 'http://app.test/login',
    text: 'Login page 欢迎回来',
    elements: { '#user': { text: 'user field' }, '#go': { text: 'Go' } },
  },
];

const CASE = {
  id: 'c1',
  title: '登录',
  steps: [
    { kind: 'goto' as const, url: 'http://app.test/login' },
    { kind: 'click' as const, selector: '#go' },
    { kind: 'expectText' as const, text: '欢迎回来' },
  ],
};

describe('实时帧捕获', () => {
  it('按 init → running → done 推帧，seq 递增、带当前 url', async () => {
    const frames: UiLiveFrame[] = [];
    await executeUiCase({
      driver: createMockDriver(PAGES),
      uiCase: CASE,
      onFrame: (f) => {
        frames.push(f);
      },
    });

    expect(frames.length).toBeGreaterThanOrEqual(4); // init + 每步至少一帧
    expect(frames[0].phase).toBe('init');
    expect(frames[0].seq).toBe(1);
    expect(frames[0].stepIndex).toBe(-1);

    // seq 单调递增
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i].seq).toBe(frames[i - 1].seq + 1);
    }

    // 至少有一帧带 goto 后的 url（init 帧在导航前，url 可能为空）
    expect(frames.some((f) => f.url === 'http://app.test/login')).toBe(true);

    // 有 running 也有 done（步骤收束）
    expect(frames.some((f) => f.phase === 'running')).toBe(true);
    expect(frames.some((f) => f.phase === 'done')).toBe(true);

    // 帧是 base64（mock 驱动出 SVG）
    const withData = frames.find((f) => f.data.length > 0)!;
    expect(withData.contentType).toBe('image/svg+xml');
    expect(() => Buffer.from(withData.data, 'base64')).not.toThrow();
  });

  it('失败步骤推 failed 帧，且执行结论不受帧影响', async () => {
    const frames: UiLiveFrame[] = [];
    const result = await executeUiCase({
      driver: createMockDriver(PAGES),
      uiCase: {
        id: 'c2',
        title: '失败用例',
        steps: [
          { kind: 'goto', url: 'http://app.test/login' },
          { kind: 'click', selector: '#does-not-exist' },
        ],
      },
      onFrame: (f) => {
        frames.push(f);
      },
    });

    expect(result.outcome).toBe('failed');
    expect(result.failedStep?.category).toBe('selector');
    expect(frames.some((f) => f.phase === 'failed')).toBe(true);
  });

  it('onFrame 抛错不影响执行与结论（帧是直播不是证据）', async () => {
    const result = await executeUiCase({
      driver: createMockDriver(PAGES),
      uiCase: CASE,
      onFrame: () => {
        throw new Error('subscriber exploded');
      },
    });
    expect(result.outcome).toBe('passed');
  });
});
