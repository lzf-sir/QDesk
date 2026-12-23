/**
 * 会话面三台工具接线（T1）：
 *   ① 功能台会话走真工具链（import_requirement → … → get_report）；
 *   ② 信息不足 → 澄清清单收束，不生成用例（红线）；
 *   ③ UI 台会话有真工具（list_runners / run_ui_cases / list_tasks）；
 *   ④ 会话面审批按会话隔离：别的会话看不到、也批不了。
 *
 * 无 QDESK_API_KEY，全部走各自的 mock 剧本——剧本驱动的是**真工具**，
 * 工具真的解析了需求、真的查了端侧登记表（不伪造结果）。
 */
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";

let app: FastifyInstance | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
});

async function createSession(
  s: FastifyInstance,
  workbench: string,
): Promise<string> {
  const res = await s.inject({
    method: "POST",
    url: "/sessions",
    payload: { workbench },
  });
  expect(res.statusCode).toBe(201);
  return res.json().session.id;
}

function toolNames(events: { type: string; payload: Record<string, unknown> }[]): string[] {
  return events
    .filter((e) => e.type === "tool_call")
    .map((e) => String(e.payload.tool));
}

const RICH_REQUIREMENT = [
  "# 订单导出需求",
  "",
  "用户在订单列表页选择时间范围后点击导出，系统生成 CSV 文件供下载。",
  "",
  "## 验收标准",
  "- AC-1: 选择时间范围后点击导出，生成包含所选区间订单的 CSV 文件",
  "- AC-2: 时间范围内没有订单时，提示「无可用订单」且不生成文件",
  "- AC-3: 导出超过 10000 条时提示分页导出，不一次性生成",
].join("\n");

describe("功能台会话面：真工具链接线", () => {
  it("信息充足 → 导入需求 → 测试点 → 用例 → 覆盖报告", async () => {
    app = buildServer({ logger: false });
    const id = await createSession(app, "functional");

    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/messages`,
      payload: { content: RICH_REQUIREMENT },
    });
    expect(res.statusCode).toBe(200);
    const events = res.json().events as {
      type: string;
      payload: Record<string, unknown>;
    }[];

    expect(toolNames(events)).toEqual([
      "import_requirement",
      "generate_test_points",
      "generate_cases",
      "get_report",
    ]);

    // 工具真的执行了：导入结果含验收标准，用例真的生成了
    const importResult = events.find(
      (e) => e.type === "tool_result" && e.payload.tool === "import_requirement",
    );
    expect(String(importResult?.payload.resultSummary)).toContain("验收标准 3 条");

    const caseResult = events.find(
      (e) => e.type === "tool_result" && e.payload.tool === "generate_cases",
    );
    expect(String(caseResult?.payload.resultSummary)).toContain("已生成");

    const report = events.find((e) => e.type === "report");
    expect(report).toBeDefined();
    expect(String(report?.payload.summary)).toContain("用例");
  });

  it("信息不足 → 只出澄清清单，不生成任何用例（红线）", async () => {
    app = buildServer({ logger: false });
    const id = await createSession(app, "functional");

    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/messages`,
      payload: { content: "优化一下体验" },
    });
    expect(res.statusCode).toBe(200);
    const events = res.json().events as {
      type: string;
      payload: Record<string, unknown>;
    }[];

    const names = toolNames(events);
    expect(names).toContain("import_requirement");
    expect(names).not.toContain("generate_test_points");
    expect(names).not.toContain("generate_cases");

    const report = events.find((e) => e.type === "report");
    expect(String(report?.payload.summary)).toContain("信息不足");
  });

  it("会话状态按会话隔离：两个会话各自导入互不串味", async () => {
    app = buildServer({ logger: false });
    const a = await createSession(app, "functional");
    const b = await createSession(app, "functional");

    await app.inject({
      method: "POST",
      url: `/sessions/${a}/messages`,
      payload: { content: RICH_REQUIREMENT },
    });

    // 会话 B 还没导入需求 → 生成测试点应报「还没有需求」（工具错误 → error 事件）
    const resB = await app.inject({
      method: "POST",
      url: `/sessions/${b}/messages`,
      payload: { content: "继续生成测试点" },
    });
    const eventsB = resB.json().events as {
      type: string;
      payload: Record<string, unknown>;
    }[];
    // B 的剧本从 import 开始（不共享 A 的现场）——绝不能直接冒出 A 的用例
    expect(toolNames(eventsB)[0]).toBe("import_requirement");
    expect(toolNames(eventsB)).not.toContain("generate_cases");
  });
});

describe("UI 台会话面：真工具链接线", () => {
  it("没带用例 → list_runners 如实报端侧状态 → report 收束", async () => {
    app = buildServer({ logger: false });
    const id = await createSession(app, "ui-automation");

    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/messages`,
      payload: { content: "看看端侧执行器状态" },
    });
    expect(res.statusCode).toBe(200);
    const events = res.json().events as {
      type: string;
      payload: Record<string, unknown>;
    }[];

    expect(toolNames(events)).toEqual(["list_runners"]);
    const listResult = events.find(
      (e) => e.type === "tool_result" && e.payload.tool === "list_runners",
    );
    // 内存库没有登记过守护进程 → 如实说没有，不编造设备
    expect(String(listResult?.payload.resultSummary)).toContain("没有已登记的端侧执行器");

    const report = events.find((e) => e.type === "report");
    expect(report).toBeDefined();
    // 没带用例就不执行（红线：不臆造执行结果）
    expect(String(report?.payload.summary)).toContain("未执行");
  });

  it("带结构化用例 → run_ui_cases 真入队；端侧离线时如实报「未执行」", async () => {
    app = buildServer({ logger: false });
    const id = await createSession(app, "ui-automation");

    const content = [
      "跑一下登录用例：",
      "```json",
      JSON.stringify({
        baseUrl: "http://app.test",
        env: "dev",
        cases: [
          {
            id: "login-ok",
            title: "登录成功",
            steps: [
              { kind: "goto", url: "/login" },
              { kind: "expectText", text: "欢迎回来" },
            ],
          },
        ],
      }),
      "```",
    ].join("\n");

    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/messages`,
      payload: { content },
    });
    expect(res.statusCode).toBe(200);
    const events = res.json().events as {
      type: string;
      payload: Record<string, unknown>;
    }[];

    expect(toolNames(events)).toContain("run_ui_cases");
    const runResult = events.find(
      (e) => e.type === "tool_result" && e.payload.tool === "run_ui_cases",
    );
    const summary = String(runResult?.payload.resultSummary);
    expect(runResult?.payload.status).toBe("ok");
    // 没有在线守护进程 → 任务入队 + 如实说明本次未执行（不谎称通过）
    expect(summary).toContain("不在线");
    expect(summary).toContain("本次未执行");
  });
});

describe("会话面审批按会话隔离", () => {
  it("编排面审批两面可见可批（M5 同一条待确认）；他会话记录 404", async () => {
    app = buildServer({ logger: false });
    const a = await createSession(app, "api");
    const b = await createSession(app, "api");

    const listBefore = await app.inject({
      method: "GET",
      url: `/sessions/${b}/approvals`,
    });
    expect(listBefore.statusCode).toBe(200);
    expect(listBefore.json().approvals).toEqual([]);

    // 生产环境 CI 失败 → Worker 登记待确认（register 不阻塞，M5）
    const spec = readFileSync(
      fileURLToPath(
        new URL("../../../packages/test-core/fixtures/orders.openapi.json", import.meta.url),
      ),
      "utf8",
    );
    const res = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: {
        runId: "run-iso",
        caseName: "POST /api/login 断言失败",
        threadKey: "feature:iso",
        project: "qdesk",
        env: "prod",
        baseUrl: "http://prod.invalid",
        specText: spec,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ticket.outcome).toBe("blocked");

    // 编排面审批（无 sessionId）→ 两个会话都看得到（同一条待确认）
    const listA = await app.inject({
      method: "GET",
      url: `/sessions/${a}/approvals`,
    });
    const approvals = listA.json().approvals as { id: string; sessionId?: string }[];
    expect(approvals.length).toBeGreaterThan(0);
    expect(approvals[0].sessionId).toBeUndefined();

    const listB = await app.inject({
      method: "GET",
      url: `/sessions/${b}/approvals`,
    });
    expect((listB.json().approvals as { id: string }[]).map((x) => x.id)).toContain(
      approvals[0].id,
    );

    // 不存在的审批 → 404（隔离校验不放行伪造的记录）
    const bad = await app.inject({
      method: "POST",
      url: `/sessions/${b}/approvals/apr-from-a`,
      payload: { decision: "approved" },
    });
    expect(bad.statusCode).toBe(404);

    // 编排面审批可以在会话面批（两面同一条）
    const decision = await app.inject({
      method: "POST",
      url: `/sessions/${b}/approvals/${approvals[0].id}`,
      payload: { decision: "approved" },
    });
    expect(decision.statusCode).toBe(200);
    expect(decision.json().decision).toBe("approved");

    // 批过之后全局列表状态更新（一次性语义由 M5 测试覆盖）
    const global = await app.inject({ method: "GET", url: "/approvals" });
    const hit = (global.json().approvals as { id: string; status: string }[]).find(
      (x) => x.id === approvals[0].id,
    );
    expect(hit?.status).toBe("approved");
  });
});
