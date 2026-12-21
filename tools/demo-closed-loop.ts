/**
 * 演示：M2.5 的事件驱动闭环（一条请求走完，没人敲键）。
 *
 *   pnpm demo:loop
 *
 * 干了什么：
 *   ① 起一个**真的**被测 HTTP 服务（订单接口）
 *   ② 起 QDesk 的编排面（Fastify）
 *   ③ 投一条 CI 失败事件（通用契约）
 *   ④ 打印整条链路：入站 → 过滤 → 研判 → 开票 → 真实执行 → 结论
 *   ⑤ 再投一次同样的事件（看幂等），并演示生产环境的红线与「批准后重跑」
 *
 * 这个脚本不 mock 任何一层：请求真的发出去了，断言真的判了。
 */
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { buildServer } from '../services/api/src/server.js';

const spec = readFileSync(
  fileURLToPath(new URL('../packages/test-core/fixtures/orders.openapi.json', import.meta.url)),
  'utf8',
);

// —— 被测服务（真的 HTTP）——
let requests: string[] = [];
const target: Server = createServer((req, res) => {
  requests.push(`${req.method} ${req.url}`);
  const url = req.url ?? '';
  const send = (status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (url.startsWith('/api/login')) return send(200, { token: 't-1', expiresIn: 3600 });
  if (url.startsWith('/api/orders/o-1')) return send(200, { id: 'o-1', amount: 12.5 });
  if (url.startsWith('/api/orders') && req.method === 'POST') return send(201, { id: 'o-1' });
  return send(404, { error: 'not found' });
});
await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;

// —— QDesk 编排面 ——
const app = buildServer({ logger: false });

const line = (s = ''): void => console.log(s);
const section = (title: string): void => {
  line();
  line(`── ${title} ${'─'.repeat(Math.max(0, 60 - title.length))}`);
};

const ciEvent = (over: Record<string, unknown> = {}) => ({
  runId: 'run-1',
  caseName: 'POST /api/login 断言失败',
  threadKey: 'feature:login',
  project: 'qdesk',
  env: 'dev',
  baseUrl,
  specText: spec,
  ...over,
});

section('① CI 失败事件进入（没人敲键）');
requests = [];
const first = await app.inject({ method: 'POST', url: '/ci/failures', payload: ciEvent() });
const firstBody = first.json();
line(`Trigger.idempotencyKey : ${firstBody.trigger.idempotencyKey}`);
line(`研判结论 verdict       : ${firstBody.outcome.verdict}`);
line(`开票 kind              : ${firstBody.ticket.kind}`);
line(`票据 outcome           : ${firstBody.ticket.outcome}`);
line(`一句话结论             : ${firstBody.ticket.summary}`);
line(`被测服务收到的请求数   : ${requests.length}`);
for (const r of requests.slice(0, 5)) line(`   · ${r}`);
if (requests.length > 5) line(`   · …还有 ${requests.length - 5} 条`);

section('② 看板（Thread × Ticket）');
const threads = await app.inject({ method: 'GET', url: '/threads' });
const threadId = threads.json().threads[0].id;
const detail = await app.inject({ method: 'GET', url: `/threads/${threadId}` });
for (const t of detail.json().tickets) {
  line(`[${t.kind}] ${t.title}`);
  line(`   outcome=${t.outcome} status=${t.status} needsHuman=${t.needsHuman}`);
}

section('③ 幂等：同一次 CI 运行再投一次');
const dup = await app.inject({ method: 'POST', url: '/ci/failures', payload: ciEvent() });
line(`verdict : ${dup.json().outcome.verdict}`);
line(`原因    : ${dup.json().outcome.reason}`);

section('④ 生产环境红线：一次请求都不发');
requests = [];
const prod = await app.inject({
  method: 'POST',
  url: '/ci/failures',
  payload: ciEvent({ runId: 'run-prod', env: 'prod' }),
});
const prodBody = prod.json();
line(`票据 outcome : ${prodBody.ticket.outcome}`);
line(`结论         : ${prodBody.ticket.summary}`);
line(`发出的请求数 : ${requests.length}`);

section('⑤ 人工批准 → 重跑那张票 → 这时才发请求');
const approvals = await app.inject({ method: 'GET', url: '/approvals' });
const approvalId = approvals.json().approvals[0].id as string;
await app.inject({
  method: 'POST',
  url: `/approvals/${approvalId}`,
  payload: { decision: 'approved' },
});
line(`已批准 ${approvalId}`);
const retried = await app.inject({
  method: 'POST',
  url: `/tickets/${prodBody.ticket.id}/retry`,
});
line(`重跑后 outcome : ${retried.json().ticket.outcome}`);
line(`发出的请求数   : ${requests.length}`);


await app.close();
await new Promise<void>((r) => target.close(() => r()));
line();
line('演示结束。');