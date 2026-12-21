/**
 * 事件源适配器：把外部系统的负载规整成 Trigger。
 *
 * 为什么放在编排层：入站契约（幂等键怎么算、Thread 键怎么取、正文装什么）
 * 必须在**一处**定义。否则同一个 CI 失败从 webhook 进、从定时器进，
 * 会被当成两个事件，Router 就开两张票、跑两轮用例。
 *
 * 适配器只做**形状归一**，不做判断：值不值得开任务由 Router 的两级过滤决定。
 * 这是 Super-agent 里 Source 的职责边界——上报，不决策。
 */

import type { Trigger } from './types.js';

export type CiSystem = 'github' | 'gitlab' | 'generic';

export type TestEnvName = 'dev' | 'staging' | 'prod';

/** 规整后的 CI 失败事件 */
export interface CiFailure {
  system: CiSystem;
  /** 运行/流水线标识（幂等键的一部分） */
  runId: string;
  /** 失败的用例名 */
  caseName?: string;
  /** 失败摘要（日志片段，不可信内容） */
  message?: string;
  /** 归属 Thread 的业务键 */
  threadKey: string;
  project?: string;
  env?: TestEnvName;
  /** 被测环境地址 */
  baseUrl?: string;
  /** 内联接口定义（OpenAPI 对象） */
  spec?: unknown;
  /** 内联接口定义（JSON 文本） */
  specText?: string;
  /** 接口定义地址（Worker 去拉） */
  specUrl?: string;
  /**
   * 失败属于哪一族测试（'ui' / 'api' / …）。
   * 事件源给的**事实**：用来决定派给哪族 Worker，不靠猜标题。
   */
  target?: string;
  /** 内联的结构化 UI 用例（UI 台需要它复现） */
  cases?: unknown;
}

/**
 * Trigger 正文携带的任务负载。
 *
 * Worker 从这里拿到「干什么、对谁干」；Trigger 的其余字段回答「为什么干」。
 * 用 JSON 文本承载，好处是 Worker 侧与**会话流**共用同一个解析函数
 * （parseTaskInput），于是「人敲键」和「事件驱动」跑的是同一条工具链。
 */
export interface CiTaskPayload {
  spec?: unknown;
  specText?: string;
  specUrl?: string;
  baseUrl?: string;
  env?: TestEnvName;
  caseName?: string;
  runId?: string;
  project?: string;
  /** 失败属于哪一族测试（'ui' / 'api' / …） */
  target?: string;
  /** 内联的结构化 UI 用例 */
  cases?: unknown;
}

const ENV_NAMES: readonly string[] = ['dev', 'staging', 'prod'];

/** CI 判定为失败的结论词 */
const FAILED_STATUS = new Set([
  'failure',
  'failed',
  'error',
  'errored',
  'timed_out',
  'timeout',
  'cancelled',
  'canceled',
]);

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

/** 标识：数字也认（GitHub/GitLab 的 id 是数字） */
function idOf(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return str(v);
}

function envOf(v: unknown): TestEnvName | undefined {
  const s = str(v)?.toLowerCase();
  return s && ENV_NAMES.includes(s) ? (s as TestEnvName) : undefined;
}

/** 生成安全的标识片段（保留中文，压缩符号） */
export function slugify(input: string, max = 60): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, max) || 'x'
  );
}

interface GenericFields {
  runId?: string;
  caseName?: string;
  message?: string;
  threadKey?: string;
  project?: string;
  env?: TestEnvName;
  baseUrl?: string;
  spec?: unknown;
  specText?: string;
  specUrl?: string;
  target?: string;
  cases?: unknown;
}

/** 读 QDesk 通用 CI 负载的字段（顶层字段优先） */
function readGeneric(body: Record<string, unknown>): GenericFields {
  const specText = str(body.specText);
  const specUrl = str(body.specUrl) ?? str(body.spec_url);
  const spec = body.spec;
  return {
    runId: idOf(body.runId) ?? idOf(body.run_id),
    caseName: str(body.caseName) ?? str(body.case_name) ?? str(body.testName),
    message: str(body.message) ?? str(body.summary),
    threadKey: str(body.threadKey) ?? str(body.thread_key),
    project: str(body.project) ?? str(body.repo),
    env: envOf(body.env),
    baseUrl: str(body.baseUrl) ?? str(body.base_url),
    spec: typeof spec === 'object' && spec !== null ? spec : undefined,
    specText,
    specUrl,
    target: str(body.target) ?? str(body.suite) ?? str(body.targetType),
    cases: Array.isArray(body.cases) ? body.cases : undefined,
  };
}

/** GitHub：workflow_run / check_run / workflow_job */
function readGithub(body: Record<string, unknown>): GenericFields & { system: CiSystem } | null {
  const run = (body.workflow_run ?? body.check_run ?? body.workflow_job) as
    | Record<string, unknown>
    | undefined;
  if (!run || typeof run !== 'object') return null;
  const conclusion = (str(run.conclusion) ?? str(run.status) ?? '').toLowerCase();
  // 只有失败才值得开任务；成功/跳过一律不构成失败事件
  if (conclusion && !FAILED_STATUS.has(conclusion)) return null;

  const repo = run.repository as Record<string, unknown> | undefined;
  const branch = str(run.head_branch);
  const runId = idOf(run.id) ?? idOf(run.run_number) ?? idOf(run.run_id);
  const project = repo && typeof repo === 'object' ? str(repo.full_name) : undefined;
  const nested = run.check_run as Record<string, unknown> | undefined;
  const caseName = str(run.name) ?? (nested ? str(nested.name) : undefined);

  return {
    system: 'github',
    runId,
    caseName,
    message: str(body.message),
    // 分支即线索：同一分支的多次失败聚到一个 Thread
    threadKey: branch ? `branch:${slugify(branch)}` : undefined,
    project,
  };
}

/** GitLab：object_kind = 'pipeline' */
function readGitlab(body: Record<string, unknown>): GenericFields & { system: CiSystem } | null {
  if (str(body.object_kind) !== 'pipeline') return null;
  const attrs = body.object_attributes as Record<string, unknown> | undefined;
  if (!attrs || typeof attrs !== 'object') return null;
  const status = (str(attrs.status) ?? '').toLowerCase();
  if (status && !FAILED_STATUS.has(status)) return null;

  const project = attrs.project as Record<string, unknown> | undefined;
  const ref = str(attrs.ref);
  return {
    system: 'gitlab',
    runId: idOf(attrs.id) ?? idOf(attrs.iid),
    message: str(attrs.detailed_status),
    threadKey: ref ? `branch:${slugify(ref)}` : undefined,
    project: project && typeof project === 'object' ? str(project.path_with_namespace) : undefined,
  };
}

/**
 * 解析 CI 失败负载 → 规整后的失败事件。
 *
 * 支持三种形状：GitHub / GitLab / QDesk 通用。
 * 顶层通用字段优先级最高——中继（relay）可以在系统负载上补齐 spec、baseUrl 等。
 * 无法识别时返回 null（调用方回 400，不猜）。
 */
export function parseCiFailure(payload: unknown): CiFailure | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const body = payload as Record<string, unknown>;

  const generic = readGeneric(body);
  const gh = readGithub(body);
  const gl = readGitlab(body);
  const sys = gh ?? gl;

  // 既不是已知系统形状，也没有通用字段 → 不认
  if (!sys && !generic.runId) return null;

  const runId = generic.runId ?? sys?.runId ?? 'unknown';
  const threadKey =
    generic.threadKey ?? sys?.threadKey ?? `ci:${sys?.system ?? 'generic'}:${runId}`;

  return {
    system: sys?.system ?? 'generic',
    runId,
    caseName: generic.caseName ?? sys?.caseName,
    message: generic.message ?? sys?.message,
    threadKey,
    project: generic.project ?? sys?.project,
    env: generic.env,
    baseUrl: generic.baseUrl,
    spec: generic.spec,
    specText: generic.specText,
    specUrl: generic.specUrl,
    target: generic.target,
    cases: generic.cases,
  };
}

export interface CiTriggerOptions {
  now?: () => string;
  /** 缺省 baseUrl（例如从环境变量兜底） */
  baseUrl?: string;
}

/**
 * 规整后的失败事件 → Trigger。
 *
 * 幂等键按**运行**聚合（`ci:<system>:<runId>`）：一次 CI 运行只闭环一次。
 * 否则同一轮流水线里每个失败用例各开一张票、跑一整轮用例——那是重复劳动。
 * 想区分多个失败，用 labels.caseName 看，不靠幂等键。
 */
export function ciFailureToTrigger(
  failure: CiFailure,
  opts: CiTriggerOptions = {},
): Trigger {
  const now = opts.now ?? (() => new Date().toISOString());
  const baseUrl = failure.baseUrl ?? opts.baseUrl;
  const payload: CiTaskPayload = {
    baseUrl,
    env: failure.env,
    caseName: failure.caseName,
    runId: failure.runId,
    project: failure.project,
  };
  if (failure.spec !== undefined) payload.spec = failure.spec;
  if (failure.specText !== undefined) payload.specText = failure.specText;
  if (failure.specUrl !== undefined) payload.specUrl = failure.specUrl;
  if (failure.target !== undefined) payload.target = failure.target;
  if (failure.cases !== undefined) payload.cases = failure.cases;

  const title = failure.caseName
    ? `CI 失败：${failure.caseName}`
    : `CI 失败：${failure.runId}`;

  const labels: Record<string, string> = {
    system: failure.system,
    runId: failure.runId,
  };
  if (failure.project) labels.project = failure.project;
  if (failure.env) labels.env = failure.env;
  if (failure.caseName) labels.caseName = failure.caseName;
  // target 是**归属事实**：Router 据此把 UI 失败派给 UI 台、接口失败派给接口台
  if (failure.target) labels.target = failure.target;

  return {
    id: `trg-ci-${failure.system}-${slugify(failure.runId)}-${slugify(failure.caseName ?? 'all')}`,
    source: 'ci',
    type: 'test_failed',
    idempotencyKey: `ci:${failure.system}:${failure.runId}`,
    threadKey: failure.threadKey,
    title,
    body: JSON.stringify(payload),
    at: now(),
    labels,
  };
}