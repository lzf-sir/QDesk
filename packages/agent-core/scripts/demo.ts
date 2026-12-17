/**
 * demo：无 API key、用 mock provider 完整跑一次 Plan → Act → Observe → Reflect 循环。
 *
 * 运行：pnpm --filter @qdesk/agent-core demo
 */
import {
  MockProvider,
  OpenAIChatProvider,
  ToolRegistry,
  runAgent,
  type RunReport,
  type TraceStep,
} from "../src/index.js";

function printTrace(s: TraceStep): void {
  const dur = `${s.durationMs}ms`;
  const bits: string[] = [`step ${s.step}`, s.type.padEnd(7), dur.padStart(7)];
  if (s.toolName) bits.push(`tool=${s.toolName}`);
  if (s.resultSummary) bits.push(`→ ${s.resultSummary.replace(/\s+/g, " ").slice(0, 120)}`);
  if (s.error) bits.push(`error=${s.error}`);
  if (s.tokens) bits.push(`tokens=${s.tokens.totalTokens}`);
  console.log(`  [${String(s.seq).padStart(2)}] ${bits.join(" | ")}`);
}

async function main(): Promise<void> {
  console.log("=== QDesk agent-core demo（mock provider，无需 API key）===\n");

  // API key 只从环境变量读；这里只报告有没有，绝不打印 key 内容
  try {
    new OpenAIChatProvider();
    console.log("检测到 OPENAI_API_KEY（本 demo 不使用它，仅演示可构造）\n");
  } catch {
    console.log("未设置 OPENAI_API_KEY：本 demo 全程使用 mock provider\n");
  }

  // 工具注册：name / description / JSON Schema 参数 / 权限级别
  const tools = new ToolRegistry();
  tools.register({
    name: "calc_add",
    description: "两数相加，返回和",
    parameters: {
      type: "object",
      properties: {
        a: { type: "number" },
        b: { type: "number" },
      },
      required: ["a", "b"],
      additionalProperties: false,
    },
    permission: "low",
    handler: (args) => String((args.a as number) + (args.b as number)),
  });
  tools.register({
    name: "echo",
    description: "原样回显一段文本",
    parameters: {
      type: "object",
      properties: { message: { type: "string", minLength: 1 } },
      required: ["message"],
      additionalProperties: false,
    },
    handler: (args) => String(args.message),
  });
  tools.register({
    name: "submit_defect",
    description: "向外部缺陷系统提交缺陷单（需审批）",
    parameters: {
      type: "object",
      properties: { title: { type: "string" } },
      required: ["title"],
    },
    permission: "approval",
    handler: (args) => `defect created: ${args.title}`,
  });

  // 脚本化 mock：先调工具，再反思收尾
  const provider = new MockProvider([
    {
      content: "先计算 2+3",
      toolCalls: [{ id: "call_1", name: "calc_add", arguments: { a: 2, b: 3 } }],
    },
    {
      content: "",
      toolCalls: [{ id: "call_2", name: "echo", arguments: { message: "2+3=5" } }],
    },
    { content: "任务完成：2+3=5，已回显结果。所有工具调用均成功。" },
  ]);

  console.log("运行中……\n");
  const report: RunReport = await runAgent({
    task: "计算 2+3 并回显结果",
    provider,
    tools,
    systemPrompt: "你是演示 Agent，按脚本调用工具并给出最终结论。",
    limits: { maxSteps: 5, stepTimeoutMs: 5_000 },
    onTrace: printTrace,
  });

  console.log("\n--- 最终报告 ---");
  console.log(
    JSON.stringify(
      {
        status: report.status,
        stopReason: report.stopReason,
        steps: report.steps,
        usage: report.usage,
        elapsedMs: report.elapsedMs,
        reason: report.reason,
        breakers: report.breakers,
        finalText: report.finalText,
        traceLength: report.trace.length,
      },
      null,
      2,
    ),
  );

  const ok =
    report.status === "completed" &&
    report.stopReason === "completed" &&
    report.finalText.includes("2+3=5");
  console.log(`\ndemo ${ok ? "通过：完整循环跑通" : "失败"}`);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error("demo crashed:", e);
  process.exit(1);
});
