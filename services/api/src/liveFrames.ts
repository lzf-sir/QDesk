/**
 * 实时帧中枢（内存 ring）：端侧推帧 → 广播给「内置浏览器视窗」。
 *
 * 与证据链的边界（红线）：
 *   · 帧是**瞬时预览**，不是证据——不落盘、不进 SQLite、不进报告；
 *     服务重启即失，这正是它该有的寿命。
 *   · 证据（截图/trace）仍只存端侧引用（file://），两者永不混用。
 *
 * 容量纪律：
 *   · 每任务 ring 上限 30 帧（够看一段操作过程，又不至于吃内存）；
 *   · 全局最多跟踪 50 个任务，超出按插入序淘汰最老的；
 *   · 单帧 data 上限 1MB（base64）——超限直接拒，防止单帧打爆内存。
 */
import type { UiLiveFrame } from '@qdesk/ui-automation';

/** 广播出去的帧：带上任务归属 */
export interface LiveFrameEvent extends UiLiveFrame {
  taskId: string;
}

const MAX_FRAMES_PER_TASK = 30;
const MAX_TRACKED_TASKS = 50;
/** 单帧 base64 长度上限（约 750KB 二进制） */
const MAX_FRAME_DATA_CHARS = 1_000_000;

export type LiveFrameListener = (event: LiveFrameEvent) => void;

export class LiveFrameHub {
  private readonly rings = new Map<string, LiveFrameEvent[]>();
  private readonly listeners = new Set<LiveFrameListener>();

  /** 收一帧：入 ring + 广播。返回 false 表示帧本身不合法（超限/缺字段） */
  push(taskId: string, frame: UiLiveFrame): boolean {
    if (
      typeof taskId !== 'string' ||
      taskId.length === 0 ||
      typeof frame?.caseId !== 'string' ||
      typeof frame?.seq !== 'number' ||
      typeof frame?.data !== 'string' ||
      frame.data.length === 0 ||
      frame.data.length > MAX_FRAME_DATA_CHARS
    ) {
      return false;
    }

    let ring = this.rings.get(taskId);
    if (!ring) {
      ring = [];
      this.rings.set(taskId, ring);
      // 全局容量：按插入序淘汰最老的任务（Map 保持插入顺序）
      if (this.rings.size > MAX_TRACKED_TASKS) {
        const oldest = this.rings.keys().next().value;
        if (oldest !== undefined) this.rings.delete(oldest);
      }
    }
    const event: LiveFrameEvent = { ...frame, taskId };
    ring.push(event);
    if (ring.length > MAX_FRAMES_PER_TASK) {
      ring.splice(0, ring.length - MAX_FRAMES_PER_TASK);
    }

    for (const listen of this.listeners) {
      try {
        listen(event);
      } catch {
        /* 单个订阅者出错不影响其余订阅者与入队 */
      }
    }
    return true;
  }

  /** 某任务的最近帧（前端迟到接入时先拉快照） */
  recent(taskId: string): LiveFrameEvent[] {
    return [...(this.rings.get(taskId) ?? [])];
  }

  /** 每个任务的最新一帧（SSE 接入时的即时快照） */
  snapshot(): LiveFrameEvent[] {
    const out: LiveFrameEvent[] = [];
    for (const ring of this.rings.values()) {
      const last = ring[ring.length - 1];
      if (last) out.push(last);
    }
    return out;
  }

  /** 订阅直播；返回退订函数 */
  subscribe(listener: LiveFrameListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
