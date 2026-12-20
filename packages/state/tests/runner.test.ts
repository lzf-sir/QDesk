import { describe, expect, it } from 'vitest';
import { InMemoryOrchestratorStore, type Ticket } from 'orchestrator';
import { openDb } from '../src/db.js';
import { RunnerRegistry } from '../src/runner.js';

/** 可控时钟：让「心跳超时」「租约过期」可测 */
function clock(startMs: number): { now: () => string; advance: (ms: number) => void } {
  let t = startMs;
  return {
    now: () => new Date(t).toISOString(),
    advance: (ms: number) => {
      t += ms;
    },
  };
}

function ticket(id: string): Ticket {
  return {
    id,
    threadId: 'thr-1',
    title: `任务 ${id}`,
    kind: 'execute',
    status: 'open',
    mandateId: 'mdt-1',
    assignee: 'wk-ui-1',
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
  };
}

describe('RunnerRegistry · 任务队列', () => {
  it('按能力领任务：能力不匹配的不给领', async () => {
    const db = openDb(':memory:');
    const reg = new RunnerRegistry({ db, now: () => '2026-12-20T10:00:00.000Z' });
    reg.register({ id: 'r-http', capabilities: ['http'] });
    reg.enqueue({ id: 'task-ui', kind: 'playwright', spec: { suite: 'login.spec.ts' } });

    expect(reg.claimNext('r-http')).toBeUndefined();

    reg.register({ id: 'r-ui', capabilities: ['playwright'] });
    const claimed = reg.claimNext('r-ui');
    expect(claimed?.id).toBe('task-ui');
    expect(claimed?.state).toBe('leased');
    expect(claimed?.runnerId).toBe('r-ui');
    db.close();
  });

  it('并发槽位：capacity=1 时只领一个', async () => {
    const db = openDb(':memory:');
    const reg = new RunnerRegistry({ db, now: () => '2026-12-20T10:00:00.000Z' });
    reg.register({ id: 'r-1', capabilities: ['shell'], capacity: 1 });
    reg.enqueue({ id: 't1', kind: 'shell', spec: {} });
    reg.enqueue({ id: 't2', kind: 'shell', spec: {} });

    expect(reg.claimNext('r-1')?.id).toBe('t1');
    expect(reg.claimNext('r-1')).toBeUndefined();
    db.close();
  });

  it('凭据只以引用下发（明文不落库）', async () => {
    const db = openDb(':memory:');
    const reg = new RunnerRegistry({ db, now: () => '2026-12-20T10:00:00.000Z' });
    reg.register({ id: 'r-1', capabilities: ['http'] });
    reg.enqueue({
      id: 't1',
      kind: 'http',
      spec: { url: 'http://staging/api/login' },
      env: { LOGIN_TOKEN: '{{env.LOGIN_TOKEN}}' },
    });
    const task = reg.getTask('t1');
    expect(task?.env.LOGIN_TOKEN).toBe('{{env.LOGIN_TOKEN}}');
    expect(JSON.stringify(task)).not.toContain('sk-real');
    db.close();
  });
});

describe('RunnerRegistry · 离线挂起与上线续做', () => {
  it('设备离线 → 任务挂起；重新上线 → 自动续做', async () => {
    const db = openDb(':memory:');
    const tickets = new InMemoryOrchestratorStore();
    const tk = ticket('tkt-1');
    await tickets.saveTicket(tk);

    const c = clock(Date.parse('2026-12-20T10:00:00.000Z'));
    const reg = new RunnerRegistry({
      db,
      tickets,
      now: c.now,
      offlineMs: 60_000,
      leaseMs: 120_000,
    });

    reg.register({ id: 'r-1', capabilities: ['playwright'] });
    reg.enqueue({ id: 't1', kind: 'playwright', spec: {}, ticketId: 'tkt-1' });
    reg.claimNext('r-1');
    expect(reg.getTask('t1')?.state).toBe('leased');

    // 设备离线（心跳超时）
    c.advance(90_000);
    const swept = await reg.sweep();
    expect(swept.suspended).toBe(1);
    expect(reg.getTask('t1')?.state).toBe('suspended');
    expect((await tickets.getTicket('tkt-1'))?.status).toBe('suspended');
    expect(reg.get('r-1')?.online).toBe(false);

    // 设备重新上线 → 自动续做
    reg.heartbeat('r-1', {});
    expect(reg.getTask('t1')?.state).toBe('queued');
    expect((await tickets.getTicket('tkt-1'))?.status).toBe('open');
    expect(reg.claimNext('r-1')?.id).toBe('t1');
    db.close();
  });

  it('租约过期但设备在线 → 重新入队（不挂起）', async () => {
    const db = openDb(':memory:');
    const c = clock(Date.parse('2026-12-20T10:00:00.000Z'));
    const reg = new RunnerRegistry({ db, now: c.now, offlineMs: 600_000, leaseMs: 10_000 });
    reg.register({ id: 'r-1', capabilities: ['shell'] });
    reg.enqueue({ id: 't1', kind: 'shell', spec: {} });
    reg.claimNext('r-1');

    c.advance(20_000);
    const swept = await reg.sweep();
    expect(swept.requeued).toBe(1);
    expect(swept.suspended).toBe(0);
    expect(reg.getTask('t1')?.state).toBe('queued');
    db.close();
  });
});

describe('RunnerRegistry · 结果回写', () => {
  it('任务完成 → Ticket 记为 passed；失败 → blocked（不冒充通过）', async () => {
    const db = openDb(':memory:');
    const tickets = new InMemoryOrchestratorStore();
    await tickets.saveTicket(ticket('tkt-ok'));
    await tickets.saveTicket(ticket('tkt-bad'));

    const reg = new RunnerRegistry({ db, tickets, now: () => '2026-12-20T10:00:00.000Z' });
    reg.register({ id: 'r-1', capabilities: ['playwright'] });
    reg.enqueue({ id: 't1', kind: 'playwright', spec: {}, ticketId: 'tkt-ok' });
    reg.enqueue({ id: 't2', kind: 'playwright', spec: {}, ticketId: 'tkt-bad' });
    reg.claimNext('r-1');
    reg.claimNext('r-1');

    await reg.complete('t1', { status: 'ok', summary: '12 条用例全部通过' });
    await reg.fail('t2', '浏览器崩溃');

    expect((await tickets.getTicket('tkt-ok'))?.status).toBe('ended');
    expect((await tickets.getTicket('tkt-ok'))?.outcome).toBe('passed');
    expect((await tickets.getTicket('tkt-bad'))?.outcome).toBe('blocked');
    expect((await tickets.getTicket('tkt-bad'))?.summary).toBe('浏览器崩溃');
    db.close();
  });

  it('任务结果带证据引用（trace/截图只存引用与摘要）', async () => {
    const db = openDb(':memory:');
    const reg = new RunnerRegistry({ db, now: () => '2026-12-20T10:00:00.000Z' });
    reg.register({ id: 'r-1', capabilities: ['playwright'] });
    reg.enqueue({ id: 't1', kind: 'playwright', spec: {} });
    reg.claimNext('r-1');

    await reg.complete('t1', {
      status: 'error',
      summary: '2 条用例失败',
      artifacts: [{ kind: 'trace', name: 'trace.zip', uri: 'file:///evidence/trace.zip', bytes: 1024 }],
    });
    const task = reg.getTask('t1');
    expect(task?.state).toBe('done');
    expect(task?.result?.artifacts?.[0].kind).toBe('trace');
    expect(task?.result?.artifacts?.[0].uri).toContain('evidence');
    db.close();
  });
});