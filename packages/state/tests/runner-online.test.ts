/**
 * 端侧在线探测与结果等待。
 *
 * 这两块是 UI 台闭环的地基：
 *   · 「端侧在不在」决定要不要等（离线是挂起，不是失败）
 *   · 「等没等到」必须和「通过」分开——没等到就返回 undefined
 */
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { RunnerRegistry } from '../src/runner.js';

function clock(startMs: number): { now: () => string; advance: (ms: number) => void } {
  let t = startMs;
  return {
    now: () => new Date(t).toISOString(),
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe('在线探测', () => {
  it('在线且具备该能力 → true', () => {
    const db = openDb(':memory:');
    const reg = new RunnerRegistry({ db, now: () => '2026-12-20T10:00:00.000Z' });
    reg.register({ id: 'r-1', capabilities: ['playwright', 'http'] });
    expect(reg.hasOnlineRunner('playwright')).toBe(true);
    expect(reg.hasOnlineRunner('shell')).toBe(false);
    db.close();
  });

  it('没有登记任何守护进程 → false', () => {
    const db = openDb(':memory:');
    const reg = new RunnerRegistry({ db });
    expect(reg.hasOnlineRunner('playwright')).toBe(false);
    db.close();
  });

  it('心跳超时（即便还没跑巡检）→ false', () => {
    const db = openDb(':memory:');
    const c = clock(Date.parse('2026-12-20T10:00:00.000Z'));
    const reg = new RunnerRegistry({ db, now: c.now, offlineMs: 60_000 });
    reg.register({ id: 'r-1', capabilities: ['playwright'] });
    expect(reg.hasOnlineRunner('playwright')).toBe(true);
    c.advance(90_000);
    expect(reg.hasOnlineRunner('playwright')).toBe(false);
    db.close();
  });
});

describe('等结果', () => {
  it('任务完成后能等到结果', async () => {
    const db = openDb(':memory:');
    const reg = new RunnerRegistry({ db });
    reg.register({ id: 'r-1', capabilities: ['playwright'] });
    reg.enqueue({ id: 't1', kind: 'playwright', spec: {} });
    reg.claimNext('r-1');
    setTimeout(() => {
      void reg.complete('t1', { status: 'ok', summary: '1 条 UI 用例通过', outcome: 'passed' });
    }, 30);
    const result = await reg.waitForResult('t1', 2000);
    expect(result?.status).toBe('ok');
    expect(result?.outcome).toBe('passed');
    expect(result?.summary).toContain('UI 用例通过');
    db.close();
  });

  it('超时没等到 → undefined（没等到 ≠ 通过）', async () => {
    const db = openDb(':memory:');
    const reg = new RunnerRegistry({ db });
    reg.register({ id: 'r-1', capabilities: ['playwright'] });
    reg.enqueue({ id: 't1', kind: 'playwright', spec: {} });
    reg.claimNext('r-1');
    const result = await reg.waitForResult('t1', 60);
    expect(result).toBeUndefined();
    db.close();
  });

  it('任务不存在 → undefined', async () => {
    const db = openDb(':memory:');
    const reg = new RunnerRegistry({ db });
    expect(await reg.waitForResult('nope', 60)).toBeUndefined();
    db.close();
  });

  it('设备离线导致任务被挂起 → 不算回报（等设备上线续做）', async () => {
    const db = openDb(':memory:');
    const c = clock(Date.parse('2026-12-20T10:00:00.000Z'));
    const reg = new RunnerRegistry({ db, now: c.now, offlineMs: 60_000, leaseMs: 120_000 });
    reg.register({ id: 'r-1', capabilities: ['playwright'] });
    reg.enqueue({ id: 't1', kind: 'playwright', spec: {} });
    reg.claimNext('r-1');
    c.advance(90_000);
    await reg.sweep();
    expect(reg.getTask('t1')?.state).toBe('suspended');
    expect(await reg.waitForResult('t1', 60)).toBeUndefined();
    db.close();
  });
});

describe('结果回写的结论', () => {
  it('outcome 明确时按 outcome 回写（不按 status 猜）', async () => {
    const db = openDb(':memory:');
    const reg = new RunnerRegistry({ db });
    reg.register({ id: 'r-1', capabilities: ['playwright'] });
    reg.enqueue({ id: 't1', kind: 'playwright', spec: {} });
    reg.claimNext('r-1');
    await reg.complete('t1', {
      status: 'ok',
      summary: '模拟执行通过',
      outcome: 'inconclusive',
      meta: { driver: 'mock' },
    });
    expect(reg.getTask('t1')?.result?.outcome).toBe('inconclusive');
    expect(reg.getTask('t1')?.result?.meta?.driver).toBe('mock');
    db.close();
  });
});