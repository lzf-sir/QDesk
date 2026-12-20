import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ticket, Thread, Trigger } from 'orchestrator';
import { SqliteOrchestratorStore } from '../src/orchestratorStore.js';

function tmpDb(): { path: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'qdesk-state-'));
  return { path: join(dir, 'state.db'), dir };
}

const trigger: Trigger = {
  id: 'trg-1',
  source: 'ci',
  type: 'test_failed',
  idempotencyKey: 'ci-1',
  threadKey: 'feature:login',
  title: '登录断言失败',
  body: '401',
  at: '2026-12-20T10:00:00.000Z',
  labels: { project: 'qdesk' },
};

const thread: Thread = {
  id: 'thr-1',
  key: 'feature:login',
  title: '登录模块',
  status: 'open',
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
  triggerIds: ['trg-1'],
  ticketIds: ['tkt-1'],
  subscriberWorkerIds: [],
};

const ticket: Ticket = {
  id: 'tkt-1',
  threadId: 'thr-1',
  title: '断言用例执行',
  kind: 'execute',
  status: 'ended',
  mandateId: 'mdt-1',
  assignee: 'wk-a1',
  triggerId: 'trg-1',
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:01:00.000Z',
  outcome: 'failed',
  summary: '3 条断言失败',
  needsHuman: true,
  question: '产品缺陷还是环境问题？',
};

describe('SqliteOrchestratorStore', () => {
  it('读写 Trigger / Thread / Ticket / Mandate / Subscription', async () => {
    const { path, dir } = tmpDb();
    try {
      const store = SqliteOrchestratorStore.open(path);
      await store.saveTrigger(trigger);
      await store.saveThread(thread);
      await store.saveTicket(ticket);
      await store.saveMandate({
        id: 'mdt-1',
        scope: ['project:qdesk'],
        intensity: 'execute',
        policyVersion: 'v1',
      });
      await store.subscribe('thr-1', 'wk-a1');

      expect((await store.getTrigger('trg-1'))?.labels).toEqual({ project: 'qdesk' });
      expect((await store.getThreadByKey('feature:login'))?.id).toBe('thr-1');
      expect((await store.getTicket('tkt-1'))?.needsHuman).toBe(true);
      expect((await store.getTicket('tkt-1'))?.outcome).toBe('failed');
      expect((await store.getMandate('mdt-1'))?.scope).toEqual(['project:qdesk']);
      expect(await store.subscribers('thr-1')).toEqual(['wk-a1']);
      expect(await store.listTriggers('thr-1')).toHaveLength(1);
      expect(await store.listTickets('thr-1')).toHaveLength(1);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('幂等键持久化：重启后仍记得', async () => {
    const { path, dir } = tmpDb();
    try {
      const first = SqliteOrchestratorStore.open(path);
      await first.rememberIdempotencyKey('ci-1');
      expect(await first.hasIdempotencyKey('ci-1')).toBe(true);
      first.close();

      const second = SqliteOrchestratorStore.open(path);
      expect(await second.hasIdempotencyKey('ci-1')).toBe(true);
      expect(await second.hasIdempotencyKey('ci-2')).toBe(false);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('状态入库：重启后 Thread 与 Ticket 仍在（服务重启不丢任务）', async () => {
    const { path, dir } = tmpDb();
    try {
      const first = SqliteOrchestratorStore.open(path);
      await first.saveThread(thread);
      await first.saveTicket(ticket);
      first.close();

      const second = SqliteOrchestratorStore.open(path);
      const threads = await second.listThreads();
      expect(threads).toHaveLength(1);
      expect(threads[0].key).toBe('feature:login');
      expect(threads[0].ticketIds).toEqual(['tkt-1']);
      expect((await second.listTickets('thr-1'))[0].summary).toBe('3 条断言失败');
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('saveThread 是 upsert，不会插入重复行', async () => {
    const { path, dir } = tmpDb();
    try {
      const store = SqliteOrchestratorStore.open(path);
      await store.saveThread(thread);
      await store.saveThread({ ...thread, title: '改名后', ticketIds: ['tkt-1', 'tkt-2'] });
      const all = await store.listThreads();
      expect(all).toHaveLength(1);
      expect(all[0].title).toBe('改名后');
      expect(all[0].ticketIds).toEqual(['tkt-1', 'tkt-2']);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});