/**
 * UI 任务负载的解析与校验。
 *
 * 负载形状与接口台同构：事件正文里带**结构化用例**，Worker 不自己编用例。
 * 这样「CI 里失败的那条用例」与「本地要跑的用例」是同一份数据，
 * 复现才有意义（红线：用例生成是确定性的，不靠模型现场发挥）。
 */
import type { UiCase, UiStep, UiStepKind } from './types.js';

const STEP_KINDS: readonly UiStepKind[] = [
  'goto',
  'click',
  'fill',
  'expectText',
  'expectVisible',
  'screenshot',
  'waitFor',
];

const ENV_NAMES = ['dev', 'staging', 'prod'] as const;

export type UiEnvName = (typeof ENV_NAMES)[number];

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** 解析后的 UI 任务输入 */
export interface UiTaskInput {
  /** 目标站点 */
  baseUrl?: string;
  /** 目标环境（决定授权强度：prod 必须人工确认） */
  env?: UiEnvName;
  project?: string;
  /** 结构化用例 */
  cases: UiCase[];
  /** 只跑其中一条 */
  caseId?: string;
  /** 证据落盘目录（端侧本机） */
  evidenceDir?: string;
  viewport?: { width: number; height: number };
}

function parseStep(raw: unknown): UiStep | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const kind = str(o.kind);
  if (!kind || !STEP_KINDS.includes(kind as UiStepKind)) return undefined;
  const step: UiStep = { kind: kind as UiStepKind };
  const selector = str(o.selector);
  if (selector) step.selector = selector;
  const text = str(o.text);
  if (text !== undefined) step.text = text;
  const url = str(o.url);
  if (url) step.url = url;
  const name = str(o.name);
  if (name) step.name = name;
  const timeoutMs = num(o.timeoutMs);
  if (timeoutMs !== undefined) step.timeoutMs = timeoutMs;
  return step;
}

function parseCase(raw: unknown): UiCase | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const id = str(o.id);
  if (!id) return undefined;
  const rawSteps = Array.isArray(o.steps) ? o.steps : [];
  const steps = rawSteps
    .map(parseStep)
    .filter((s): s is UiStep => s !== undefined);
  const uiCase: UiCase = {
    id,
    title: str(o.title) ?? id,
    steps,
  };
  if (Array.isArray(o.tags)) {
    const tags = o.tags.filter((t): t is string => typeof t === 'string');
    if (tags.length > 0) uiCase.tags = tags;
  }
  return uiCase;
}

/** 解析触发事件正文里的 UI 任务负载 */
export function parseUiTaskInput(body: string): UiTaskInput {
  const text = (body ?? '').trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return { cases: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { cases: [] };
  }
  if (!parsed || typeof parsed !== 'object') return { cases: [] };
  const o = parsed as Record<string, unknown>;

  const rawCases = Array.isArray(o.cases) ? o.cases : o.case ? [o.case] : [];
  const cases = rawCases
    .map(parseCase)
    .filter((c): c is UiCase => c !== undefined);

  const envRaw = str(o.env)?.toLowerCase();
  const env = envRaw && ENV_NAMES.includes(envRaw as UiEnvName) ? (envRaw as UiEnvName) : undefined;

  const input: UiTaskInput = { cases };
  const baseUrl = str(o.baseUrl) ?? str(o.target);
  if (baseUrl) input.baseUrl = baseUrl;
  if (env) input.env = env;
  const project = str(o.project);
  if (project) input.project = project;
  const caseId = str(o.caseId);
  if (caseId) input.caseId = caseId;
  const evidenceDir = str(o.evidenceDir);
  if (evidenceDir) input.evidenceDir = evidenceDir;
  const width = num(o.viewportWidth);
  const height = num(o.viewportHeight);
  if (width && height) input.viewport = { width, height };
  return input;
}

export type UiCaseValidation = { ok: true } | { ok: false; error: string };

/** 校验一条用例是否可执行（在端侧跑之前先说清楚哪里不对） */
export function validateUiCase(uiCase: UiCase): UiCaseValidation {
  if (!uiCase.id) return { ok: false, error: '用例缺少 id' };
  if (!Array.isArray(uiCase.steps) || uiCase.steps.length === 0) {
    return { ok: false, error: `用例 ${uiCase.id} 没有任何步骤` };
  }
  for (let i = 0; i < uiCase.steps.length; i++) {
    const step = uiCase.steps[i];
    if (!STEP_KINDS.includes(step.kind)) {
      return { ok: false, error: `用例 ${uiCase.id} 第 ${i} 步类型非法：${String(step.kind)}` };
    }
    if ((step.kind === 'click' || step.kind === 'fill' || step.kind === 'expectVisible') && !step.selector) {
      return { ok: false, error: `用例 ${uiCase.id} 第 ${i} 步缺少 selector` };
    }
    if (step.kind === 'fill' && step.text === undefined) {
      return { ok: false, error: `用例 ${uiCase.id} 第 ${i} 步缺少 text` };
    }
    if (step.kind === 'expectText' && step.text === undefined) {
      return { ok: false, error: `用例 ${uiCase.id} 第 ${i} 步缺少期望文本` };
    }
  }
  return { ok: true };
}

/** 挑出要跑的用例（caseId 命中则只跑那一条） */
export function selectUiCases(cases: UiCase[], caseId?: string): UiCase[] {
  if (!caseId) return cases;
  const hit = cases.filter((c) => c.id === caseId);
  return hit.length > 0 ? hit : cases;
}