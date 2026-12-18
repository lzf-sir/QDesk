/**
 * Provider 选择。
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
  type Provider,
  type ProviderResponse,
} from "@qdesk/providers";

export type ProviderFactory = () => Provider;

/**
 * mock 脚本：一轮响应依次调用内置 plan → reflect → report，
 * 对应事件流 message(user) → plan → reflect → report（契约事件类型的最小闭环）。
 */
const MOCK_SCRIPT: ProviderResponse[] = [
  {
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
        args: { note: "（mock）M1 未接入各工作台工具集，先给出最小计划与结论。" },
      },
      {
        name: "report",
        args: {
          summary:
            "（mock）已收到任务。M1 未注册工具集，这里直接给出结论：任务描述已记录，待接入各工作台工具后执行。",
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

/** 默认工厂：每条消息新建 provider。 */
export const envProviderFactory: ProviderFactory = () => createProviderFromEnv();
