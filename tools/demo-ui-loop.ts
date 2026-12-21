/**
 * 演示：M3 的 UI 自动化闭环（一条 CI 失败，一路走到端侧执行与证据）。
 *
 *   pnpm demo:ui
 *
 * 干了什么：
 *   ① 起 QDesk 编排面（真 HTTP）
 *   ② 起一个**真的**端侧守护进程（真 HTTP 协议：心跳 → 领任务 → 执行 → 回报）
 *   ③ 投一条 UI 失败事件（labels.target=ui）
 *   ④ 打印整条链路：入站 → 路由到 UI 台 → 下发端侧任务 → 端侧执行 → 结论 + 证据引用
 *   ⑤ 演示生产环境红线（一个任务都不下发）与「端侧离线 → 任务挂起待续做」
 *
 * 关于驱动：本演示用**模拟驱动**（本机没有真实浏览器内核）。
 * 模拟执行的结果**不会**被算成通过——结论是 inconclusive，
 * 因为「模拟跑过」和「真跑过」不是一回事，这条不能含糊。
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunnerDaemon } from '@qdesk/state';
import { buildServer } from '../services/api/src/server.js';
import { createStateLayer, type StateLayer } from '../services/api/src/state.js';
import { createRunnerExecutor } from './runner-exec.js';

const line = (s = ''): void => console.log(s);
const section = (title: string): void => {
  line();
  line(`── ${title} ${'─'.repeat(Math.max(0, 60 - title.length))}`);
};

const BASE = 'http://app.test';

/** 端侧本地的页面模型（模拟驱动用；真实浏览器不需要它） */
const pageModel = [
  {
    url: `${BASE}/login`,
    text: '登录页 欢迎回来',
    elements: {
      '#user': { text: '' },
      '#pwd': { text: '' },
      '#submit': { text: '登录' },
    },
  },
];

const uiFailure = (over: Record<string, unknown> = {}) => ({
  runId: 'run-ui-1',
  caseName: '登录页文案校验失败',
  threadKey: 'feature:login',
  project: 'qdesk',
  env: 'dev',
  baseUrl: BASE,
  target: 'ui',
  cases: [
    {
      id: 'login-ok',
      title: '登录成功',
      steps: [
        { kind: 'goto', url: '/login' },
        { kind: 'fill', selector: '#user', text: 'alice' },
        { kind: 'fill', selector: '#pwd', text: 'secret' },
        { kind: 'click', selector: '#submit' },
        { kind: 'expectText', text: '欢迎回来' },
      ],
    },
  ],
  ...over,
});

/** 起一个编排面（真 HTTP） */
async function startServer(): Promise<{
  app: ReturnType<typeof buildServer>;
  state: StateLayer;
  apiBase: string;
}> {
  const state = createStateLayer();
  const app = buildServer({ logger: false, state });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { app, state, apiBase: `http://127.0.0.1:${port}` };
}

// —— 编排面 ——
let { app, state, apiBase } = await startServer();
line(`编排面已启动：${apiBase}`);

// —— 端侧守护进程（真 HTTP 协议）——
const workdir = await mkdtemp(join(tmpdir(), 'qdesk-ui-demo-'));
const evidenceDir = join(workdir, 'evidence');
const pagesFile = join(workdir, 'pages.json');
await writeFile(pagesFile, JSON.stringify(pageModel), 'utf8');

const execute = createRunnerExecutor({
  workdir,
  evidenceDir,
  driver: 'mock',
  mockPagesFile: pagesFile,
});

const daemon = new RunnerDaemon({
  apiBase,
  runnerId: 'demo-laptop',
  capabilities: ['playwright'],
  capacity: 1,
  execute,
  heartbeatMs: 300,
  pollMs: 120,
});
daemon.start();

// 等端侧登记完成
for (let i = 0; i < 50; i++) {
  const list = await app.inject({ method: 'GET', url: '/runner/list' });
  if (list.json().runners.length > 0) break;
  await new Promise((r) => setTimeout(r, 50));
}
const runners = await app.inject({ method: 'GET', url: '/runner/list' });
line(`端侧已登记：${runners.json().runners.map((r: { id: string }) => r.id).join(',')}`);

section('① UI 失败事件进入（没人敲键）');
const first = await app.inject({ method: 'POST', url: '/ci/failures', payload: uiFailure() });
const firstBody = first.json();
line(`幂等键           : ${firstBody.trigger.idempotencyKey}`);
line(`labels.target    : ${firstBody.trigger.labels.target}`);
line(`研判 verdict     : ${firstBody.outcome.verdict}`);
line(`派给             : ${firstBody.ticket.assignee}（ui-automation 工作台）`);
line(`票据 outcome     : ${firstBody.ticket.outcome}`);
line(`一句话结论       : ${firstBody.ticket.summary}`);

section('② 端侧任务与证据');
const tasks = await app.inject({ method: 'GET', url: '/runner/tasks' });
const task = tasks.json().tasks[0];
line(`任务 id          : ${task.id}`);
line(`任务类型         : ${task.kind}`);
line(`用例             : ${task.spec.cases.map((c: { id: string }) => c.id).join('、')}`);
line(`证据目录（端侧） : ${evidenceDir}`);
const artifacts = task.result?.artifacts ?? [];
line(`证据引用         : ${artifacts.length} 条`);
for (const a of artifacts) {
  line(`   · [${a.kind}] ${a.name} ${a.bytes ?? 0}B ${a.uri ?? '(未落盘)'}`);
}

section('③ 模拟执行不算通过');
line(`outcome          : ${firstBody.ticket.outcome}`);
line(`原因             : ${firstBody.ticket.summary}`);
line('（端侧用模拟驱动：本机没有真实浏览器内核。真实浏览器跑出来的结论才是 passed。）');

section('④ 生产环境红线：一个任务都不下发');
const before = (await app.inject({ method: 'GET', url: '/runner/tasks' })).json().tasks.length;
const prod = await app.inject({
  method: 'POST',
  url: '/ci/failures',
  payload: uiFailure({ runId: 'run-ui-prod', env: 'prod' }),
});
const after = (await app.inject({ method: 'GET', url: '/runner/tasks' })).json().tasks.length;
line(`票据 outcome     : ${prod.json().ticket.outcome}`);
line(`结论             : ${prod.json().ticket.summary}`);
line(`任务队列长度     : ${before} → ${after}（没新增）`);

section('⑤ 端侧离线 → 任务挂起，设备上线后自动续做');
daemon.stop();
await app.close();
state.close();
// 换一个**没有端侧登记**的编排面：这才真实地模拟「设备不在线」
({ app, state, apiBase } = await startServer());
line(`新的编排面（无端侧登记）：${apiBase}`);
const offline = await app.inject({
  method: 'POST',
  url: '/ci/failures',
  payload: uiFailure({ runId: 'run-ui-offline' }),
});
line(`票据 outcome     : ${offline.json().ticket.outcome}`);
line(`结论             : ${offline.json().ticket.summary}`);
const queued = (await app.inject({ method: 'GET', url: '/runner/tasks' })).json().tasks;
line(`任务队列         : ${queued.length} 条（等设备上线后自动续做）`);

await app.close();
state.close();
line();
line('演示结束。');