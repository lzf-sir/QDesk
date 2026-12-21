/**
 * M4 端到端：需求变更 → 功能测试台 → 用例清单 → 结论回看板。
 *
 * 以及 Super-agent §4.1 的**共享 Thread 聚合**：
 * 需求变更（功能台）与 CI 失败（接口台）说的是同一件事时，
 * 它们必须落在同一条线索上——看板才答得出「这个功能到底测得怎么样」。
 */
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildCases, generateTestPoints, parseRequirement } from "@qdesk/functional-workbench";
import { buildServer } from "../src/server.js";

let app: FastifyInstance | null = null;
let server: Server | null = null;
let requests: string[] = [];

const spec = readFileSync(
  fileURLToPath(new URL("../../../packages/test-core/fixtures/orders.openapi.json", import.meta.url)),
  "utf8",
);

const MD = `# 订单导出

商家可以把订单导出为 CSV 文件，单次最多导出 1000 条，导出文件保留 7 天后自动删除。

## 验收标准

- [ ] AC-1 商家可以导出自己店铺的订单 CSV
- [ ] AC-2 单次导出条数不超过 1000 条 (P0)
- [ ] AC-3 导出文件保留 7 天后自动删除
- [ ] AC-4 普通店员不能导出全店订单，只有管理员可以
`;

async function startMockApi(): Promise<string> {
  requests = [];
  server = createServer((req, res) => {
    requests.push(`${req.method ?? "GET"} ${req.url ?? ""}`);
    const url = req.url ?? "";
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.startsWith("/api/login")) return send(200, { token: "t-1", expiresIn: 3600 });
    if (url.startsWith("/api/orders/o-1")) return send(200, { id: "o-1", amount: 12.5 });
    if (url.startsWith("/api/orders") && req.method === "POST") return send(201, { id: "o-1" });
    return send(404, { error: "not found" });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  await app?.close();
  app = null;
  if (server) {
    // 工作台对被测服务发过真实请求：连接是 keep-alive 的，
    // 不主动掐掉的话 close() 会一直等下去。
    server.closeAllConnections?.();
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
  }
});

/** 从看板取这张线索上的票（/triggers 只回结论，票在 Thread 上） */
async function ticketsOf(app: FastifyInstance): Promise<{ id: string; tickets: any[] }> {
  const threads = await app.inject({ method: "GET", url: "/threads" });
  const thread = threads.json().threads[0];
  const detail = await app.inject({ method: "GET", url: `/threads/${thread.id}` });
  return { id: thread.id as string, tickets: detail.json().tickets };
}
function docChanged(requirementText: string, over: Record<string, unknown> = {}) {
  return {
    source: "requirement",
    type: "doc_changed",
    threadKey: "feature:export",
    title: "需求文档变更：订单导出",
    body: JSON.stringify({ requirementText }),
    ...over,
  };
}

describe("M4 功能测试台在闭环里的样子", () => {
  it("需求变更 → 功能台出用例 → 结论回看板", async () => {
    app = buildServer({ logger: false });

    const res = await app.inject({
      method: "POST",
      url: "/triggers?flush=true",
      payload: docChanged(MD),
    });
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.outcome.verdict).toBe("dispatched");

    // 看板能查到这条线索与这张票
    const threads = await app.inject({ method: "GET", url: "/threads" });
    expect(threads.json().threads).toHaveLength(1);
    const detail = await app.inject({
      method: "GET",
      url: `/threads/${threads.json().threads[0].id}`,
    });
    expect(detail.json().tickets).toHaveLength(1);

    const ticket = detail.json().tickets[0];
    expect(ticket.kind).toBe("design");
    expect(ticket.outcome).toBe("passed");
    expect(ticket.summary).toContain("测试点");
    expect(ticket.summary).toContain("用例");
    // 票归功能台
    const buckets = detail.json().workbenches;
    expect(buckets).toHaveLength(1);
    expect(buckets[0].workbench).toBe("functional");
    expect(buckets[0].tickets).toBe(1);
    expect(buckets[0].outcomes.passed).toBe(1);
  });

  it("需求说不清 → 出澄清问题，不编造用例", async () => {
    app = buildServer({ logger: false });

    const res = await app.inject({
      method: "POST",
      url: "/triggers?flush=true",
      payload: docChanged("# 标题\n\n短\n\n## 验收标准\n- [ ] 做某件事"),
    });

    expect(res.json().outcome.verdict).toBe("dispatched");

    const { tickets } = await ticketsOf(app!);
    expect(tickets).toHaveLength(1);
    expect(tickets[0].outcome).toBe("blocked");
    expect(tickets[0].needsHuman).toBe(true);
    expect(tickets[0].question).toContain("澄清");
  });

  it("幂等：同一条需求变更只处理一次", async () => {
    app = buildServer({ logger: false });

    const first = await app.inject({
      method: "POST",
      url: "/triggers?flush=true",
      payload: docChanged(MD),
    });
    expect(first.json().outcome.verdict).toBe("dispatched");

    const second = await app.inject({
      method: "POST",
      url: "/triggers?flush=true",
      payload: docChanged(MD),
    });
    expect(second.json().outcome.verdict).toBe("dropped");

    const threads = await app.inject({ method: "GET", url: "/threads" });
    expect(threads.json().threads).toHaveLength(1);
  });

  it("不同需求 → 不同线索，互不串味", async () => {
    app = buildServer({ logger: false });

    await app.inject({
      method: "POST",
      url: "/triggers?flush=true",
      payload: docChanged(MD),
    });
    await app.inject({
      method: "POST",
      url: "/triggers?flush=true",
      payload: docChanged(MD, { threadKey: "feature:refund", title: "需求变更：退款" }),
    });

    const threads = await app.inject({ method: "GET", url: "/threads" });
    expect(threads.json().threads).toHaveLength(2);
    for (const t of threads.json().threads) {
      expect(t.workbenches).toHaveLength(1);
      expect(t.workbenches[0].workbench).toBe("functional");
    }
  });
});

describe("共享 Thread 聚合（Super-agent §4.1）", () => {
  it("一条线索上，功能台与接口台各自开票", async () => {
    const baseUrl = await startMockApi();
    app = buildServer({ logger: false });

    // 需求变更 → 功能台
    const doc = await app.inject({
      method: "POST",
      url: "/triggers?flush=true",
      payload: docChanged(MD),
    });
    expect(doc.json().outcome.verdict).toBe("dispatched");

    // CI 失败 → 接口台，同一条线索
    const ci = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: {
        runId: "run-9",
        caseName: "POST /api/login 断言失败",
        threadKey: "feature:export",
        project: "qdesk",
        env: "dev",
        baseUrl,
        specText: spec,
      },
    });
    expect(ci.json().outcome.verdict).toBe("dispatched");
    expect(requests.length).toBeGreaterThan(0);

    // 一个 Thread
    const threads = await app.inject({ method: "GET", url: "/threads" });
    expect(threads.json().threads).toHaveLength(1);
    const threadId = threads.json().threads[0].id as string;

    // 两族 Worker 的票
    const detail = await app.inject({ method: "GET", url: `/threads/${threadId}` });
    expect(detail.json().tickets).toHaveLength(2);

    const buckets = detail.json().workbenches;
    expect(buckets).toHaveLength(2);
    const names = buckets.map((b: { workbench: string }) => b.workbench).sort();
    expect(names).toEqual(["api", "functional"]);
    for (const b of buckets) {
      expect(b.tickets).toBe(1);
      expect(b.workerIds.length).toBeGreaterThan(0);
    }
  });
});
describe("人工执行结果回填（test_result）", () => {
  it("回填失败结果 → 归因 → 只有失败开缺陷草稿", async () => {
    app = buildServer({ logger: false });

    // 先有需求与用例（design 票）
    const doc = await app.inject({
      method: "POST",
      url: "/triggers?flush=true",
      payload: docChanged(MD),
    });
    expect(doc.json().outcome.verdict).toBe("dispatched");
    const threadId = doc.json().outcome.threadId as string;

    // 同一份需求 → 同一批用例（确定性生成）
    const parsed = parseRequirement({ text: MD });
    const cases = buildCases(parsed.requirement!, generateTestPoints(parsed.requirement!));

    // 人执行完回填结果
    const back = await app.inject({
      method: "POST",
      url: "/triggers?flush=true",
      payload: {
        source: "manual",
        type: "test_result",
        threadKey: "feature:export",
        title: "订单导出用例执行结果",
        body: JSON.stringify({
          results: [
            { caseId: cases[0].id, outcome: "passed" },
            { caseId: cases[1].id, outcome: "failed", actual: "导出条数为 0，预期 3 条" },
            { caseId: cases[2].id, outcome: "blocked", note: "测试环境未启动" },
          ],
        }),
      },
    });
    expect(back.json().outcome.verdict).toBe("dispatched");

    // 同一条线索上多了一张 execute 票
    const detail = await app.inject({ method: "GET", url: `/threads/${threadId}` });
    expect(detail.json().tickets).toHaveLength(2);
    const ticket = detail.json().tickets[1];
    expect(ticket.kind).toBe("execute");
    expect(ticket.outcome).toBe("failed");
    // 只有失败开单（阻塞的不开）
    expect(ticket.summary).toContain("1 条");
  });

  it("没有需求就没法归因，如实说清楚", async () => {
    app = buildServer({ logger: false });

    const res = await app.inject({
      method: "POST",
      url: "/triggers?flush=true",
      payload: {
        source: "manual",
        type: "test_result",
        threadKey: "feature:lonely",
        title: "没有需求的执行结果",
        body: JSON.stringify({ results: [{ caseId: "tc-1", outcome: "failed", actual: "挂了" }] }),
      },
    });
    expect(res.json().outcome.verdict).toBe("dispatched");
    const detail = await app.inject({
      method: "GET",
      url: `/threads/${res.json().outcome.threadId}`,
    });
    const ticket = detail.json().tickets[0];
    expect(ticket.outcome).toBe("blocked");
    expect(ticket.summary).toContain("未执行");
  });
});
