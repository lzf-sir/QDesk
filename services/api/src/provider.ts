/**
 * Provider 选择与 mock 剧本。
 *
 * - 默认 MockProvider（@qdesk/providers）：无 key 也能跑通完整事件流（测试、demo）。
 * - 设 QDESK_API_KEY 时用 OpenAI 兼容真实 provider；配置只来自环境变量
 *   QDESK_API_BASE / QDESK_API_KEY / QDESK_MODEL，key 只在 provider 内部使用，
 *   不写入日志、错误信息或响应（缺失配置时构造抛错，消息只含变量名）。
 * - 每条消息新建一个 provider 实例（工厂）：MockProvider 是带脚本状态的，
 *   共享实例会在第二条消息时脚本耗尽。
 *
 * 依赖新 agent-core 运行时（createAgent）与 @qdesk/providers；旧 runAgent API
 * 已随 main 合并 PR #5 移除。
 */
import {
  MockProvider,
  OpenAICompatibleProvider,
  type ChatMessage,
  type Provider,
  type ProviderResponse,
} from "@qdesk/providers";

export type ProviderFactory = () => Provider;

/**
 * mock 剧本：一轮响应依次调用内置 plan → reflect → report，
 * 对应事件流 message(user) → plan → reflect → report（契约事件类型的最小闭环）。
 *
 * 三个工作台各有「驱动真工具链」的剧本（见下方 createMock*Flow），
 * 这个通用剧本只作为未知工作台的兜底。
 */
const MOCK_SCRIPT: ProviderResponse[] = [
  {
    toolCalls: [
      {
        name: "plan",
        args: {
          steps: [
            { id: "s1", title: "读取任务上下文", status: "done" },
            { id: "s2", title: "给出结论", status: "done" },
          ],
        },
      },
      {
        name: "reflect",
        args: { note: "（mock）未配置 QDESK_API_KEY，本轮走演示剧本。" },
      },
      {
        name: "report",
        args: {
          summary:
            "（mock）已收到任务。配置 QDESK_API_KEY 后将由真实模型驱动各工作台的完整工具链。",
          metrics: [{ name: "planSteps", value: 2 }],
          artifacts: [],
        },
      },
    ],
  },
];

/** 每次工厂调用返回独立脚本副本，避免跨消息共享消费状态。 */
function freshMock(): MockProvider {
  return new MockProvider(
    MOCK_SCRIPT.map((r) => ({
      ...r,
      toolCalls: r.toolCalls?.map((c) => ({ ...c })),
    })),
  );
}

/**
 * 接口测试台的 mock 剧本（**函数式**）：按对话进度依次调用真实工具，
 * 于是**没有 API key 也能完整跑一遍 M2 的链路**：
 *   import_openapi → generate_cases → run_cases → report
 *
 * 剧本从用户消息里取输入：OpenAPI 定义（spec / specText）与目标地址（baseUrl）。
 */
export function createMockApiFlow(baseUrl = "http://localhost:9/mock"): MockProvider {
  const script = async (req: { messages: ChatMessage[] }): Promise<ProviderResponse> => {
    const messages = req.messages ?? [];
    const userText = messages
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join("\n");
    // 工具调用是严格顺序的，用「已完成几步」推进剧本（比匹配输出文本稳）
    const done = messages.filter((m) => m.role === "tool").length;

    // 从用户消息里抠出 spec / baseUrl
    let specText: string | undefined;
    let baseUrlFound: string | undefined;
    const specMatch = /```(?:json)?\s*([\s\S]*?)```/.exec(userText);
    if (specMatch) specText = specMatch[1];
    const urlMatch = /https?:\/\/[^\s"']+/.exec(userText);
    if (urlMatch) baseUrlFound = urlMatch[0];

    switch (done) {
      case 0: {
        // 没有接口定义 → 退回 M1 的最小剧本（plan → reflect → report）
        if (!specText) {
          return {
            toolCalls: [
              {
                name: "plan",
                args: {
                  steps: [
                    { id: "s1", title: "读取接口定义与历史用例", status: "done" },
                    { id: "s2", title: "设计断言与异常用例", status: "done" },
                  ],
                },
              },
              {
                name: "reflect",
                args: { note: "（mock）未收到接口定义，先给出最小计划与结论。" },
              },
              {
                name: "report",
                args: {
                  summary: "（mock）未收到接口定义，未执行任何用例。",
                  metrics: [{ name: "planSteps", value: 2 }],
                  artifacts: [],
                },
              },
            ],
          };
        }
        return {
          toolCalls: [
            { id: "m1", name: "import_openapi", args: { specText } },
          ],
        };
      }
      case 1:
        return { toolCalls: [{ id: "m2", name: "generate_cases", args: {} }] };
      case 2:
        return {
          toolCalls: [
            {
              id: "m3",
              name: "run_cases",
              args: { baseUrl: baseUrlFound ?? baseUrl, env: "dev" },
            },
          ],
        };
      case 3:
        return { toolCalls: [{ id: "m4", name: "get_report", args: {} }] };
      default:
        return {
          toolCalls: [
            {
              id: "m5",
              name: "report",
              args: {
                summary: "（mock）已按 接口定义 → 用例生成 → 执行断言 → 报告 走完一轮。",
                metrics: [{ name: "steps", value: 4 }],
                artifacts: [],
              },
            },
          ],
        };
    }
  };
  return new MockProvider(script);
}

/**
 * 依据环境变量选择 provider：有 QDESK_API_KEY 走真实 OpenAI 兼容接口，否则 mock。
 * 只读取 key 的存在性用于选路，绝不打印/返回 key 内容。
 */
export function createProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Provider {
  const key = env.QDESK_API_KEY?.trim();
  if (key) {
    return new OpenAICompatibleProvider({
      baseUrl: env.QDESK_API_BASE,
      apiKey: key,
      model: env.QDESK_MODEL,
    });
  }
  return freshMock();
}

/**
 * 功能测试台的 mock 剧本（**函数式**）：驱动真实功能台工具链，
 * 无 key 也能完整跑一遍 M4 的链路：
 *   import_requirement →（信息充足时）generate_test_points → generate_cases
 *   → get_report → report；信息不足则直接以澄清清单收束（不编造用例）。
 *
 * 用「已完成几步」推进剧本；每步读上一条工具结果决定走向——
 * 需求解析是确定性的，同一份输入两次走的路径一致。
 */
export function createMockFunctionalFlow(): MockProvider {
  const script = async (req: { messages: ChatMessage[] }): Promise<ProviderResponse> => {
    const messages = req.messages ?? [];
    const userText = messages
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join("\n");
    const toolMsgs = messages.filter((m) => m.role === "tool");
    const done = toolMsgs.length;
    const lastTool = toolMsgs[toolMsgs.length - 1]?.content ?? "";

    switch (done) {
      case 0:
        return {
          toolCalls: [
            { id: "f1", name: "import_requirement", args: { text: userText, source: "会话输入" } },
          ],
        };
      case 1:
        // 需求信息不足 → 以澄清清单收束（红线：不编造用例）
        if (lastTool.includes("信息不足")) {
          return {
            toolCalls: [
              {
                id: "f2",
                name: "report",
                args: {
                  summary: `（mock）需求信息不足，未生成任何用例。澄清清单：\n${lastTool}`,
                  metrics: [{ name: "clarifications", value: 1 }],
                  artifacts: [],
                },
              },
            ],
          };
        }
        return { toolCalls: [{ id: "f2", name: "generate_test_points", args: {} }] };
      case 2:
        return { toolCalls: [{ id: "f3", name: "generate_cases", args: {} }] };
      case 3:
        return { toolCalls: [{ id: "f4", name: "get_report", args: {} }] };
      default:
        return {
          toolCalls: [
            {
              id: "f5",
              name: "report",
              args: {
                summary: `（mock）已按 需求导入 → 测试点 → 用例 → 覆盖报告 走完一轮：\n${lastTool}`,
                metrics: [{ name: "steps", value: 4 }],
                artifacts: [],
              },
            },
          ],
        };
    }
  };
  return new MockProvider(script);
}

/**
 * UI 自动化台的 mock 剧本（**函数式**）：无 key 也能跑通会话面工具链。
 *   用户消息里带结构化用例（JSON）→ run_ui_cases（真下发端侧，离线则如实入队）；
 *   没带用例 → list_runners（如实报端侧状态）→ report，不臆造执行结果。
 */
export function createMockUiFlow(): MockProvider {
  const script = async (req: { messages: ChatMessage[] }): Promise<ProviderResponse> => {
    const messages = req.messages ?? [];
    const userText = messages
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join("\n");
    const toolMsgs = messages.filter((m) => m.role === "tool");
    const done = toolMsgs.length;
    const lastTool = toolMsgs[toolMsgs.length - 1]?.content ?? "";

    // 从用户消息里抠结构化用例（围栏 JSON 或整段 JSON）
    let payload: Record<string, unknown> | undefined;
    const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(userText);
    const raw = fence?.[1] ?? (userText.trim().startsWith("{") ? userText.trim() : undefined);
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && Array.isArray((parsed as { cases?: unknown }).cases)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        /* 不是合法 JSON → 当作没带用例 */
      }
    }

    if (done === 0) {
      if (payload) return { toolCalls: [{ id: "u1", name: "run_ui_cases", args: payload }] };
      return { toolCalls: [{ id: "u1", name: "list_runners", args: {} }] };
    }
    const note = payload ? "" : "\n（未提供结构化用例，本轮未执行任何 UI 用例）";
    return {
      toolCalls: [
        {
          id: "u2",
          name: "report",
          args: {
            summary: `（mock）${lastTool}${note}`,
            metrics: [{ name: "steps", value: done }],
            artifacts: [],
          },
        },
      ],
    };
  };
  return new MockProvider(script);
}

/** 默认工厂：每条消息新建 provider。 */
export const envProviderFactory: ProviderFactory = () => createProviderFromEnv();