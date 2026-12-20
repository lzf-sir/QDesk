/**
 * 端侧执行守护进程的协议实现（可测试的部分）。
 *
 * 守护进程只做三件事：**登记/心跳 → 领任务 → 回报**。
 * 它不保存会话状态，也不做调度决策；调度决策在服务端（Router）。
 *
 * 纪律：
 *   · 执行失败必须**如实上报**（status=error），绝不伪装成通过；
 *   · 心跳失败不致命，但连续失败意味着服务端会判定本机离线 → 任务挂起。
 */
import type { RunnerTask, RunnerTaskKind, RunnerTaskResult } from './runner.js';

export interface DaemonOptions {
  /** 服务端地址，如 http://127.0.0.1:3000 */
  apiBase: string;
  runnerId: string;
  capabilities: RunnerTaskKind[];
  capacity?: number;
  /** 执行任务：返回结论与证据引用 */
  execute: (task: RunnerTask) => Promise<RunnerTaskResult>;
  /** 心跳间隔（毫秒） */
  heartbeatMs?: number;
  /** 轮询间隔（毫秒） */
  pollMs?: number;
  fetchImpl?: typeof fetch;
}

export class RunnerDaemon {
  private readonly opts: DaemonOptions;
  private readonly fetchImpl: typeof fetch;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(opts: DaemonOptions) {
    this.opts = opts;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /** 一次心跳 + 领一个任务 + 执行 + 回报 */
  async tick(): Promise<void> {
    await this.heartbeat();
    if (this.stopped) return;

    const task = await this.claim();
    if (!task) return;

    let result: RunnerTaskResult;
    try {
      result = await this.withTimeout(this.opts.execute(task), task.timeoutMs);
    } catch (err) {
      // 执行失败如实上报，不冒充通过
      result = {
        status: 'error',
        summary: err instanceof Error ? err.message : String(err),
      };
    }
    await this.report(task.id, result);
  }

  /** 启动循环（心跳 + 领任务） */
  start(): void {
    this.stopped = false;
    const loop = async (): Promise<void> => {
      if (this.stopped) return;
      try {
        await this.tick();
      } catch {
        // 网络抖动：下一轮继续
      }
      if (!this.stopped) {
        this.timer = setTimeout(() => void loop(), this.opts.pollMs ?? 2000);
        this.timer.unref?.();
      }
    };
    void loop();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private async heartbeat(): Promise<void> {
    try {
      await this.fetchImpl(`${this.opts.apiBase}/runner/heartbeat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: this.opts.runnerId,
          capabilities: this.opts.capabilities,
          capacity: this.opts.capacity ?? 1,
        }),
      });
    } catch {
      /* 心跳失败不致命 */
    }
  }

  private async claim(): Promise<RunnerTask | undefined> {
    const url = `${this.opts.apiBase}/runner/tasks/next?runnerId=${encodeURIComponent(this.opts.runnerId)}`;
    const res = await this.fetchImpl(url);
    if (res.status === 204) return undefined;
    if (!res.ok) throw new Error(`claim failed: ${res.status}`);
    const body = (await res.json()) as { task: RunnerTask };
    return body.task;
  }

  private async report(taskId: string, result: RunnerTaskResult): Promise<void> {
    await this.fetchImpl(`${this.opts.apiBase}/runner/tasks/${encodeURIComponent(taskId)}/result`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(result),
    });
  }

  private withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
    if (!timeoutMs || timeoutMs <= 0) return work;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`任务超时（${timeoutMs}ms）`)),
        timeoutMs,
      );
      timer.unref?.();
      work.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  }
}