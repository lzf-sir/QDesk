/**
 * Slow Path 的语义研判器（LLM 实现）。
 *
 * 程序层规则（Gate）只能滤噪；「这次失败值不值得开新任务」「这个 PR 影响哪些用例」
 * 这类判断需要语义——这才是「主动」的来源。
 *
 * 两点纪律：
 *   ① **批处理**：积压的 Trigger 合并成**一次**调用（Prefill 并行计算，
 *      单次请求耗时的增长远慢于批处理大小）；
 *   ② **保守默认**：模型没给出可解析的结论 → 走兜底（不开任务）。
 *      宁可漏开任务，也不要批量产出噪声报告。
 *
 * 本文件不依赖具体 LLM SDK：上层注入一个 judge 函数即可（保持内核零依赖）。
 */
import type { Assessor } from './filters.js';
import type { Assessment, AssessmentContext, Trigger } from './types.js';

export interface JudgePrompt {
  system: string;
  user: string;
}

export type JudgeFn = (prompt: JudgePrompt) => Promise<string>;

export interface LlmAssessorOptions {
  /** 语义研判的调用入口 */
  judge: JudgeFn;
  /** 研判失败时的兜底研判器（应为保守策略） */
  fallback: Assessor;
  /** 可选：注入到提示词里的领域说明 */
  domainHint?: string;
}

const ACTIONS = new Set<Assessment['action']>(['open_ticket', 'ignore', 'attach']);
const KINDS = new Set(['design', 'execute', 'attribute', 'report']);
const WORKBENCHES = new Set(['functional', 'api', 'ui-automation']);

const SYSTEM_PROMPT = [
  '你是测试 Agent 平台的**调度官**，只做「要不要为这条事件开一个测试任务」的判断。',
  '',
  '对每个事件给出且仅给出一个动作：',
  '- open_ticket：值得开一个新任务（需要人工或自动执行测试）',
  '- attach：挂到已有线索上，不开新任务',
  '- ignore：不值得行动（已知问题、已知 flaky、重复事件、环境抖动）',
  '',
  '严格输出 JSON 数组，长度与输入事件数一致，按顺序一一对应：',
  '[{"action":"open_ticket","reason":"...","kind":"execute","threadKey":"...","workbench":"api"}]',
  '',
  '字段说明：action 必填；reason 一句话；kind ∈ design|execute|attribute|report（仅 open_ticket 用）；',
  'threadKey 仅 attach 时给；workbench ∈ functional|api|ui-automation（不确定就别给）。',
  '不要输出 JSON 以外的任何内容。',
].join('\n');

/** 把事件清单与上下文渲染成提示词 */
export function buildPrompt(
  triggers: Trigger[],
  context: AssessmentContext,
  domainHint?: string,
): JudgePrompt {
  const lines: string[] = [];
  if (domainHint) lines.push(`领域背景：${domainHint}`, '');
  if (context.knownFacts.length > 0) {
    lines.push('已知事实：', ...context.knownFacts.map((f) => `- ${f}`), '');
  }
  if (context.knownThreadKeys.length > 0) {
    lines.push(`已知任务线索的键：${context.knownThreadKeys.join(', ')}`, '');
  }
  lines.push('待研判的事件：');
  triggers.forEach((t, i) => {
    lines.push(
      `#${i + 1} [${t.source}/${t.type}] 线索=${t.threadKey} 标题=${t.title}`,
      `   正文：${t.body.slice(0, 400)}`,
    );
  });
  lines.push('', `请输出 ${triggers.length} 个结论的 JSON 数组。`);
  return { system: SYSTEM_PROMPT, user: lines.join('\n') };
}

/** 从模型输出里抠出 JSON 数组（容忍 ```json 包裹与前后废话） */
export function parseVerdicts(raw: string): unknown[] | null {
  const text = raw.trim();
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as unknown;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 把一条模型结论规整成合法 Assessment；不合法则保守 ignore */
export function normalizeVerdict(raw: unknown): Assessment {
  if (typeof raw !== 'object' || raw === null) {
    return { action: 'ignore', reason: '研判项格式非法' };
  }
  const r = raw as Record<string, unknown>;
  const action = typeof r.action === 'string' ? (r.action as Assessment['action']) : 'ignore';
  if (!ACTIONS.has(action)) {
    return { action: 'ignore', reason: `未知动作 ${String(r.action)}，保守忽略` };
  }
  const out: Assessment = {
    action,
    reason: typeof r.reason === 'string' && r.reason.length > 0 ? r.reason : '（未给理由）',
  };
  if (typeof r.kind === 'string' && KINDS.has(r.kind)) out.kind = r.kind as Assessment['kind'];
  if (typeof r.threadKey === 'string' && r.threadKey.length > 0) out.threadKey = r.threadKey;
  if (typeof r.workbench === 'string' && WORKBENCHES.has(r.workbench)) {
    out.workbench = r.workbench as Assessment['workbench'];
  }
  return out;
}

/** LLM 研判器：一次调用研判整批事件 */
export function createLlmAssessor(opts: LlmAssessorOptions): Assessor {
  const assessBatch = async (
    triggers: Trigger[],
    context: AssessmentContext,
  ): Promise<Assessment[]> => {
    if (triggers.length === 0) return [];

    let raw: string;
    try {
      raw = await opts.judge(buildPrompt(triggers, context, opts.domainHint));
    } catch {
      // 模型不可用 → 走兜底（保守）
      return opts.fallback.assessBatch
        ? opts.fallback.assessBatch(triggers, context)
        : Promise.all(triggers.map((t) => opts.fallback.assess(t, context)));
    }

    const parsed = parseVerdicts(raw);
    if (!parsed) {
      // 无法解析 → 兜底
      return opts.fallback.assessBatch
        ? opts.fallback.assessBatch(triggers, context)
        : Promise.all(triggers.map((t) => opts.fallback.assess(t, context)));
    }

    return triggers.map((_t, i) => normalizeVerdict(parsed[i]));
  };

  return {
    assess: async (trigger, context) => {
      const [one] = await assessBatch([trigger], context);
      return one ?? { action: 'ignore', reason: '研判无结果' };
    },
    assessBatch,
  };
}