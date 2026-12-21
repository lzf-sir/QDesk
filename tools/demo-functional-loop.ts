/**
 * 演示：M4 的功能测试台闭环（需求变更 → 用例清单 → 回填 → 归因 → 缺陷草稿）。
 *
 *   pnpm demo:functional
 *
 * 干了什么：
 *   ① 起 QDesk 编排面（真 HTTP）
 *   ② 投一条需求变更事件 → 功能台解析需求 → 生成测试点与用例 → 结论回看板
 *   ③ 打印**给人执行的用例清单**
 *   ④ 同一条线索上再投一条 CI 失败 → 接口台也开一票（共享 Thread 聚合）
 *   ⑤ 需求说不清 → 澄清问题清单（一条用例都不编）
 *   ⑥ 人执行完回填结果（test_result 事件）→ 归因 → **只有失败开缺陷单**
 *
 * 关于第 ⑥ 步的用例号：真实部署里清单会推给看板/IM，人照着执行完再回填。
 * 这个脚本为了自包含，直接从工作台包算出同一份需求的用例号——
 * 与第 ② 步生成的是同一批（确定性生成：同需求必得同结果）。
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildCases,
  generateTestPoints,
  parseRequirement,
  renderChecklist,
} from '@qdesk/functional-workbench';
import { buildServer } from '../services/api/src/server.js';
import { createStateLayer, type StateLayer } from '../services/api/src/state.js';

const line = (s = ''): void => console.log(s);
const section = (title: string): void => {
  line();
  line(`── ${title} ${'─'.repeat(Math.max(0, 60 - title.length))}`);
};

const spec = readFileSync(
  fileURLToPath(new URL('../packages/test-core/fixtures/orders.openapi.json', import.meta.url)),
  'utf8',
);

const REQUIREMENT = `# 订单导出

商家可以把订单导出为 CSV 文件，单次最多导出 1000 条，导出文件保留 7 天后自动删除。

## 验收标准

- [ ] AC-1 商家可以导出自己店铺的订单 CSV
- [ ] AC-2 单次导出条数不超过 1000 条 (P0)
- [ ] AC-3 导出文件保留 7 天后自动删除
- [ ] AC-4 普通店员不能导出全店订单，只有管理员可以
`;

/** 一个真的被测服务（接口台会真的发请求过去） */
async function startMockApi(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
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
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

const mockApi = await startMockApi();
const state: StateLayer = createStateLayer();
const app = buildServer({ logger: false, state });
await app.listen({ port: 0, host: '127.0.0.1' });
const apiBase = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
line(`编排面已启动：${apiBase}`);

const docChanged = (requirementText: string, over: Record<string, unknown> = {}) => ({
  source: 'requirement',
  type: 'doc_changed',
  threadKey: 'feature:export',
  title: '需求文档变更：订单导出',
  body: JSON.stringify({ requirementText }),
  ...over,
});

section('① 需求变更事件进入（没人敲键）');
const first = await app.inject({
  method: 'POST',
  url: '/triggers?flush=true',
  payload: docChanged(REQUIREMENT),
});
const firstBody = first.json();
const threadId = firstBody.outcome.threadId as string;
line(`研判 verdict     : ${firstBody.outcome.verdict}`);
line(`线索 id          : ${threadId}`);

const detailOf = async (id: string): Promise<any> =>
  (await app.inject({ method: 'GET', url: `/threads/${id}` })).json();

let detail = await detailOf(threadId);
const ticket = detail.tickets[0];
line(`票据 kind        : ${ticket.kind}`);
line(`票据 outcome     : ${ticket.outcome}`);
line(`一句话结论       : ${ticket.summary}`);
line(`工作台归属       : ${detail.workbenches.map((b: { workbench: string }) => b.workbench).join('、')}`);

section('② 给人执行的用例清单');
const parsed = parseRequirement({ text: REQUIREMENT });
const points = generateTestPoints(parsed.requirement!);
const cases = buildCases(parsed.requirement!, points);
line(`验收标准 ${parsed.requirement!.criteria.length} 条 → 测试点 ${points.length} 个 → 用例 ${cases.length} 条`);
line();
line(renderChecklist(cases));
line();
line('（测试点是确定性生成的：同一条需求再跑一次，一模一样。）');

section('③ 共享 Thread 聚合：同一线索上，接口台也开一票');
const ci = await app.inject({
  method: 'POST',
  url: '/ci/failures',
  payload: {
    runId: 'run-fn-1',
    caseName: 'POST /api/login 断言失败',
    threadKey: 'feature:export',
    project: 'qdesk',
    env: 'dev',
    baseUrl: mockApi.baseUrl,
    specText: spec,
  },
});
line(`CI 失败 verdict   : ${ci.json().outcome.verdict}`);
const threads = (await app.inject({ method: 'GET', url: '/threads' })).json().threads;
line(`线索数量         : ${threads.length}（需求与 CI 失败在同一条线索上）`);
detail = await detailOf(threadId);
line(`票数             : ${detail.tickets.length}`);
for (const b of detail.workbenches) {
  line(`   · ${b.workbench.padEnd(11)} ${b.tickets} 张票  结论 ${JSON.stringify(b.outcomes)}`);
}

section('④ 需求说不清 → 澄清问题清单（一条用例都不编）');
const vague = await app.inject({
  method: 'POST',
  url: '/triggers?flush=true',
  payload: docChanged('# 标题\n\n短\n\n## 验收标准\n- [ ] 做某件事', {
    threadKey: 'feature:vague',
    title: '需求文档变更：说不清的需求',
  }),
});
const vagueDetail = await detailOf(vague.json().outcome.threadId as string);
const vagueTicket = vagueDetail.tickets[0];
line(`票据 outcome     : ${vagueTicket.outcome}`);
line(`需要人决策       : ${vagueTicket.needsHuman}`);
line('澄清问题：');
for (const l of String(vagueTicket.question).split('\n')) line(`   ${l}`);

section('⑤ 人执行完回填结果 → 归因 → 只有失败开缺陷单');
const results = [
  { caseId: cases[0].id, outcome: 'passed' },
  { caseId: cases[1].id, outcome: 'failed', actual: '导出条数为 0，预期 3 条' },
  { caseId: cases[2].id, outcome: 'blocked', note: '测试环境未启动' },
];
const back = await app.inject({
  method: 'POST',
  url: '/triggers?flush=true',
  payload: {
    source: 'manual',
    type: 'test_result',
    threadKey: 'feature:export',
    title: '订单导出用例执行结果',
    body: JSON.stringify({ results }),
  },
});
line(`研判 verdict     : ${back.json().outcome.verdict}`);
detail = await detailOf(threadId);
const backTicket = detail.tickets[detail.tickets.length - 1];
line(`票据 outcome     : ${backTicket.outcome}`);
line(`一句话结论       : ${backTicket.summary}`);
line();
line('注意：');
line('   · 通过的用例不开单');
line('   · 失败的用例开**草稿**（不写任何外部系统）');
line('   · 阻塞的用例是环境问题，**不开单**（否则 flaky 会变成缺陷）');
line('   · 没人执行过的用例不算通过');
line();
line('   · 用例 1「满足条件时」      → 通过');
line('   · 用例 2「不满足条件时」    → 失败（实际结果与验收标准不符）');
line('   · 用例 3「导出文件自动删除」→ 阻塞（环境未启动，不开单）');

await app.close();
state.close();
await mockApi.close();
line();
line('演示结束。');