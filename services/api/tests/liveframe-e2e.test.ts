/**
 * 实时帧全链路（端到端）：
 *   端侧执行（模拟驱动）→ onFrame 回调 → POST /runner/tasks/:id/frames
 *   → LiveFrameHub ring → GET 快照 + SSE /runner/live 直播。
 *
 * 走的是真 HTTP（app.listen），不是 inject——SSE 与推帧都要真连接。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { RunnerDaemon } from '@qdesk/state';
import type { UiLiveFrame } from '@qdesk/ui-automation';
import { buildServer } from '../src/server.js';
import { createStateLayer, type StateLayer } from '../src/state.js';
import { createRunnerExecutor } from '../../../tools/runner-exec.js';

let app: FastifyInstance | null = null;
let state: StateLayer | null = null;
let daemon: RunnerDaemon | null = null;

afterEach(async () => {
  daemon?.stop();
  daemon = null;
  await app?.close();
  app = null;
  state?.close();
  state = null;
});

const PAGE_MODEL = [
  {
    url: 'http://app.test/login',
    text: '登录页 欢迎回来',
    elements: { '#user': { text: '' }, '#submit': { text: '登录' } },
  },
];

async function startApp(): Promise<{ app: FastifyInstance; apiBase: string }> {
  state = createStateLayer();
  app = buildServer({ logger: false, state });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { app, apiBase: `http://127.0.0.1:${port}` };
}

describe('实时帧全链路（真 HTTP）', () => {
  it('端侧推帧 → ring → 快照 + SSE 直播', async () => {
    const { app: server, apiBase } = await startApp();

    // ① 直接推一帧（模拟守护进程的 POST）→ 202
    const frame: UiLiveFrame = {
      caseId: 'c1',
      seq: 1,
      stepIndex: 0,
      stepKind: 'goto',
      phase: 'done',
      ts: Date.now(),
      url: 'http://app.test/login',
      contentType: 'image/svg+xml',
      data: Buffer.from('<svg/>').toString('base64'),
    };
    const push = await fetch(`${apiBase}/runner/tasks/runt-x/frames`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(frame),
    });
    expect(push.status).toBe(202);

    // ② 非法帧 → 400
    const bad = await fetch(`${apiBase}/runner/tasks/runt-x/frames`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ caseId: 'c1' }),
    });
    expect(bad.status).toBe(400);

    // ③ 快照端点：先造一个任务（直接 enqueue），再拉帧
    const enqueue = await fetch(`${apiBase}/runner/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'runt-x', kind: 'playwright', spec: { cases: [] } }),
    });
    expect(enqueue.status).toBe(201);
    const snap = (await (await fetch(`${apiBase}/runner/tasks/runt-x/frames`)).json()) as {
      frames: UiLiveFrame[];
    };
    expect(snap.frames).toHaveLength(1);
    expect(snap.frames[0].seq).toBe(1);

    // ④ 未知任务 → 404
    const missing = await fetch(`${apiBase}/runner/tasks/nope/frames`);
    expect(missing.status).toBe(404);

    // ⑤ SSE：连上先收 snapshot，再推一帧收到增量
    const controller = new AbortController();
    const res = await fetch(`${apiBase}/runner/live`, {
      signal: controller.signal,
      headers: { accept: 'text/event-stream' },
    });
    expect(res.ok).toBe(true);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const readEvents = async (count: number): Promise<Record<string, unknown>[]> => {
      const out: Record<string, unknown>[] = [];
      while (out.length < count) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n\n')) >= 0 && out.length < count) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          for (const line of chunk.split('\n')) {
            if (line.startsWith('data: ')) out.push(JSON.parse(line.slice(6)));
          }
        }
      }
      return out;
    };

    const first = await readEvents(1);
    expect(first[0].type).toBe('snapshot');
    expect((first[0].frames as unknown[]).length).toBeGreaterThanOrEqual(1);

    const push2 = await fetch(`${apiBase}/runner/tasks/runt-x/frames`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...frame, seq: 2, phase: 'running' }),
    });
    expect(push2.status).toBe(202);

    const second = await readEvents(1);
    expect(second[0].type).toBe('frame');
    expect((second[0].frame as { seq: number }).seq).toBe(2);
    controller.abort();
    server.close();
  }, 15000);

  it('守护进程执行 UI 任务：onFrame 全程推帧，执行结论不受帧影响', async () => {
    const { app: server, apiBase } = await startApp();

    // 端侧本地页面模型
    const dir = await mkdtemp(join(tmpdir(), 'qdesk-frame-e2e-'));
    const pagesFile = join(dir, 'pages.json');
    await writeFile(pagesFile, JSON.stringify(PAGE_MODEL), 'utf8');

    // 帧推送函数：与 runner-daemon.ts 的 onFrame 同构（fire-and-forget）
    const pushed: number[] = [];
    const execute = createRunnerExecutor({
      workdir: dir,
      evidenceDir: join(dir, 'evidence'),
      driver: 'mock',
      mockPagesFile: pagesFile,
      onFrame: (taskId, f) => {
        pushed.push(f.seq);
        void fetch(`${apiBase}/runner/tasks/${encodeURIComponent(taskId)}/frames`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(f),
        }).catch(() => undefined);
      },
    });

    daemon = new RunnerDaemon({
      apiBase,
      runnerId: 'frame-e2e-runner',
      capabilities: ['playwright'],
      capacity: 1,
      execute,
      heartbeatMs: 100,
      pollMs: 80,
    });
    daemon.start();

    // 投一条 UI 失败事件 → 开票 → 端侧领取执行
    const ciRes = await fetch(`${apiBase}/ci/failures`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runId: 'run-frame-1',
        caseName: '登录用例',
        threadKey: 'feature:login',
        project: 'qdesk',
        env: 'dev',
        baseUrl: 'http://app.test',
        target: 'ui',
        cases: [
          {
            id: 'login-ok',
            title: '登录成功',
            steps: [
              { kind: 'goto', url: '/login' },
              { kind: 'fill', selector: '#user', text: 'alice' },
              { kind: 'click', selector: '#submit' },
              { kind: 'expectText', text: '欢迎回来' },
            ],
          },
        ],
      }),
    });
    expect(ciRes.status).toBe(200);

    // 等任务收束（结论必须如实：模拟驱动 → inconclusive）
    let task: { state: string; result?: { outcome?: string } } | undefined;
    for (let i = 0; i < 100; i++) {
      const list = (await (await fetch(`${apiBase}/runner/tasks`)).json()) as {
        tasks: typeof task[];
      };
      task = list.tasks[0];
      if (task?.state === 'done' || task?.state === 'error') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(task?.state).toBe('done');
    expect(task?.result?.outcome).toBe('inconclusive'); // 模拟执行不算通过

    // 帧已推送（init + 每步 running/done，至少 4 步 × 2 + init ≥ 5）
    expect(pushed.length).toBeGreaterThanOrEqual(4);
    expect(pushed[0]).toBe(1); // seq 从 1 递增

    // ring 里有帧（POST 是 fire-and-forget，给一点落地时间）
    let frames: { seq: number; phase: string }[] = [];
    const list = (await (await fetch(`${apiBase}/runner/tasks`)).json()) as {
      tasks: { id: string }[];
    };
    const taskId = list.tasks[0]?.id;
    expect(taskId).toBeTruthy();
    for (let i = 0; i < 40; i++) {
      const fr = (await (
        await fetch(`${apiBase}/runner/tasks/${encodeURIComponent(taskId!)}/frames`)
      ).json()) as { frames: typeof frames };
      frames = fr.frames;
      if (frames.length >= 4) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(frames.length).toBeGreaterThanOrEqual(4);
    expect(frames.some((f) => f.phase === 'init')).toBe(true);
    expect(frames.some((f) => f.phase === 'failed' || f.phase === 'done')).toBe(true);

    daemon.stop();
    daemon = null;
    server.close();
  }, 30000);
});
