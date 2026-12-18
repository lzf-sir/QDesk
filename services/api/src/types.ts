/** 服务层共享类型：工作台标识（对应 docs/workbenches.md 三大工作台）。 */

/** 三大工作台，每台一个独立 Agent、独立会话列表。 */
export const WORKBENCH_IDS = ["functional", "api", "ui-automation"] as const;

export type WorkbenchId = (typeof WORKBENCH_IDS)[number];

export function isWorkbenchId(v: unknown): v is WorkbenchId {
  return typeof v === "string" && (WORKBENCH_IDS as readonly string[]).includes(v);
}

/** 各工作台的系统提示（配置差异而非复制运行时，见 docs/architecture.md §2）。 */
export const SYSTEM_PROMPTS: Record<WorkbenchId, string> = {
  functional:
    "你是 QDesk 功能测试工作台的 Agent。从需求出发分析测试点、设计用例；" +
    "信息不足时输出澄清问题清单，不编造用例与测试结果。",
  api:
    "你是 QDesk 接口测试工作台的 Agent。围绕接口定义设计断言与用例；" +
    "区分断言失败与执行失败，不编造未执行的结果。",
  "ui-automation":
    "你是 QDesk UI 自动化工作台的 Agent。把自然语言描述的页面流转化为可执行的自动化步骤；" +
    "无法验证的部分明确标注，不臆造执行结果。",
};
