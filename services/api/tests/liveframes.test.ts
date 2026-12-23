/**
 * LiveFrameHub（实时帧中枢）：入 ring、按任务隔离、广播、容量与拒收。
 * 帧是瞬时预览不是证据——这里验的是内存行为，不涉及落盘。
 */
import { describe, expect, it } from 'vitest';
import type { UiLiveFrame } from '@qdesk/ui-automation';
import { LiveFrameHub } from '../src/liveFrames.js';

const frame = (seq: number): UiLiveFrame => ({
  caseId: 'c1',
  seq,
  stepIndex: 0,
  stepKind: 'goto',
  phase: 'done',
  ts: Date.now(),
  url: 'http://x',
  contentType: 'image/jpeg',
  data: Buffer.from('fake').toString('base64'),
});

describe('LiveFrameHub', () => {
  it('入 ring、按任务隔离、广播给订阅者', () => {
    const hub = new LiveFrameHub();
    const got: string[] = [];
    const off = hub.subscribe((e) => got.push(`${e.taskId}#${e.seq}`));

    expect(hub.push('t1', frame(1))).toBe(true);
    expect(hub.push('t1', frame(2))).toBe(true);
    expect(hub.push('t2', frame(1))).toBe(true);

    expect(got).toEqual(['t1#1', 't1#2', 't2#1']);
    expect(hub.recent('t1')).toHaveLength(2);
    expect(hub.recent('t2')).toHaveLength(1);
    expect(hub.recent('nope')).toHaveLength(0);

    off();
    hub.push('t1', frame(3));
    expect(got).toHaveLength(3);
  });

  it('每任务 ring 上限 30 帧（淘汰最老）', () => {
    const hub = new LiveFrameHub();
    for (let i = 1; i <= 40; i++) hub.push('t1', frame(i));
    const ring = hub.recent('t1');
    expect(ring).toHaveLength(30);
    expect(ring[0].seq).toBe(11);
    expect(ring[29].seq).toBe(40);
  });

  it('非法帧拒收（缺字段 / data 超限）', () => {
    const hub = new LiveFrameHub();
    expect(hub.push('', frame(1))).toBe(false);
    expect(hub.push('t1', { ...frame(1), data: '' })).toBe(false);
    expect(hub.push('t1', { ...frame(1), data: 'x'.repeat(1_000_001) })).toBe(false);
    expect(hub.recent('t1')).toHaveLength(0);
  });

  it('snapshot 返回每个任务的最新一帧', () => {
    const hub = new LiveFrameHub();
    hub.push('t1', frame(1));
    hub.push('t1', frame(2));
    hub.push('t2', frame(1));
    const snap = hub.snapshot();
    expect(snap).toHaveLength(2);
    expect(snap.find((f) => f.taskId === 't1')?.seq).toBe(2);
  });
});
