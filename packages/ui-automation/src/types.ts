/**
 * UI 自动化领域模型：结构化用例、执行结论、证据引用。
 *
 * 三条纪律贯穿本文件：
 *   ① **证据只存引用**：截图 / trace 落在端侧本机，报告里只带 uri + 摘要 + 字节数；
 *   ② **不发明结果**：没执行的步骤不记通过，执行失败 ≠ 断言失败；
 *   ③ **确定性**：用例是结构化数据，不靠模型现场编造（生成与执行分离）。
 */

/** 一条 UI 步骤 */
export type UiStepKind =
  | 'goto'
  | 'click'
  | 'fill'
  | 'expectText'
  | 'expectVisible'
  | 'screenshot'
  | 'waitFor';

export interface UiStep {
  kind: UiStepKind;
  /** click / fill / expectVisible 的目标选择器 */
  selector?: string;
  /** fill 的填入值；expectText 的期望文本 */
  text?: string;
  /** goto 的目标地址（可相对 baseUrl） */
  url?: string;
  /** screenshot 的文件名（缺省按步骤序号生成） */
  name?: string;
  /** 该步骤的等待上限（毫秒） */
  timeoutMs?: number;
}

/** 一条 UI 用例（一组有序步骤） */
export interface UiCase {
  id: string;
  title: string;
  steps: UiStep[];
  /** 标签（如 'login'、'checkout'），用于筛选 */
  tags?: string[];
}

/**
 * 失败分类：决定归因方向。
 *
 * 分类必须来自**执行现场**（驱动抛出的错误形状），不能靠事后猜测：
 *   selector   —— 选择器找不到元素（多半是脚本与界面脱节）
 *   assertion  —— 断言不成立（界面呈现与预期不符）
 *   navigation —— 页面打不开（地址不对或网络不通）
 *   timeout    —— 超时
 *   environment—— 浏览器崩了 / 环境异常（连判定都没做完）
 */
export type UiFailureCategory =
  | 'selector'
  | 'assertion'
  | 'navigation'
  | 'timeout'
  | 'environment';

/** 用例结论 */
export type UiOutcome = 'passed' | 'failed' | 'errored';

export interface UiStepFailure {
  /** 第几步（从 0 开始） */
  stepIndex: number;
  kind: UiStepKind;
  selector?: string;
  message: string;
  category: UiFailureCategory;
}

/**
 * 证据引用。
 *
 * ⚠️ 只存**引用与摘要**，不存内容本身：trace 动辄几十 MB，
 * 塞进状态库既慢又占地方。内容留在端侧，报告只说「在哪、有多大、长什么样」。
 */
export interface UiArtifact {
  kind: 'trace' | 'screenshot' | 'video' | 'dom';
  name: string;
  /** 引用（本地路径 / URL / ID），不是内容本身 */
  uri?: string;
  bytes?: number;
  summary?: string;
}

/** 单条用例的执行结论 */
export interface UiCaseResult {
  caseId: string;
  title: string;
  outcome: UiOutcome;
  /** 实际走过的步骤数 */
  steps: number;
  failedStep?: UiStepFailure;
  durationMs: number;
  artifacts: UiArtifact[];
  /** 执行层面的错误（区别于断言失败） */
  error?: string;
}

/** 端侧任务负载（kind = playwright） */
export interface UiTaskSpec {
  /** 结构化用例 */
  cases: UiCase[];
  /** 目标站点 */
  baseUrl?: string;
  /** 证据落盘目录（端侧本机） */
  evidenceDir?: string;
  viewport?: { width: number; height: number };
  /** 仅供模拟驱动的页面模型（真实浏览器忽略） */
  mockPages?: unknown;
}

/**
 * 实时帧：给「内置浏览器视窗」看的瞬时画面（不是证据）。
 *
 * 与 UiArtifact 的边界：证据（截图/trace）落端侧磁盘、只存引用、永久可复核；
 * 实时帧走内存 ring buffer + SSE，服务重启即失、不进报告——
 * 它是「看操作过程」的直播，不是「事后定责」的证据。两者不可混用。
 */
export interface UiLiveFrame {
  caseId: string;
  /** 用例内帧序号（从 1 开始，按产生顺序递增） */
  seq: number;
  /** 步骤下标（-1 = 用例开始、尚未进入任何步骤） */
  stepIndex: number;
  stepKind: string;
  /** init = 页面刚建；running = 步骤执行中；done/failed = 步骤收束 */
  phase: 'init' | 'running' | 'done' | 'failed';
  /** 捕获时刻（epoch 毫秒） */
  ts: number;
  /** 当前页面地址（视窗地址栏用） */
  url?: string;
  /** image/jpeg | image/png | image/svg+xml */
  contentType: string;
  /** 帧内容（base64，不含 data: 前缀） */
  data: string;
}

// ---------------------------------------------------------------------------
// 端侧执行器网关：UI Worker 只通过它跟端侧说话
// ---------------------------------------------------------------------------

/** 端侧任务类型（与状态层白名单一致） */
export type UiRunnerTaskKind = 'playwright' | 'http' | 'shell';

/**
 * 端侧回报的结果。
 *
 * `outcome` 比 `status` 更细：`status=ok` 只说明「命令跑完了」，
 * `outcome` 才是结论（通过了？失败了？结论不可信？）。
 */
export interface UiRunnerResult {
  status: 'ok' | 'error';
  summary: string;
  artifacts?: { kind: string; name: string; uri?: string; bytes?: number; summary?: string }[];
  facts?: { statement: string; source: string }[];
  /** 更细的结论；缺省按 status 推导 */
  outcome?: 'passed' | 'failed' | 'blocked' | 'inconclusive';
  /** 结构化元信息（驱动名、用例数…） */
  meta?: Record<string, unknown>;
}

/**
 * UI Worker 看到的「端侧」。
 *
 * 抽象成接口，是为了让 UI 包的测试不依赖 SQLite、不依赖进程：
 * 服务端**不跑浏览器**，它只下任务、等回报。
 */
export interface UiRunnerGateway {
  /** 有没有在线且具备该能力的端侧 */
  hasOnlineRunner(kind: UiRunnerTaskKind): boolean;
  /** 下发任务 */
  enqueue(task: {
    id: string;
    kind: UiRunnerTaskKind;
    spec: Record<string, unknown>;
    env?: Record<string, string>;
    timeoutMs?: number;
    ticketId?: string;
    threadId?: string;
  }): { id: string };
  /** 等端侧回报；超时或任务被挂起时返回 undefined */
  waitForResult(taskId: string, timeoutMs: number): Promise<UiRunnerResult | undefined>;
}

/** 人工确认通道（生产环境红线用） */
export interface UiApprovalRequester {
  request(input: { action: string; target: string; detail: string }): Promise<'approved' | 'rejected'>;
  /** 只登记待确认并立刻返回 ID（不等待决策） */
  register?(input: { action: string; target: string; detail: string }): { id: string };
  /** 查有没有针对该目标的**已批准**记录 */
  approvedFor?(target: string): boolean;
  /** 消费一次批准：批一次只放行一次执行 */
  consume?(target: string): boolean;
}