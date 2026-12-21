/**
 * 需求解析：把一份需求（JSON 或 Markdown）变成「验收标准清单」。
 *
 * 这一层的立场很明确：**它只做提取，不做发明**。
 * 需求里写了什么就提取什么；写不清楚的地方提**澄清问题**，
 * 而不是替产品经理猜一个验收标准然后写出一堆用例。
 *
 * 「猜」在这里的代价是实的：猜出来的用例会让人以为测过了，
 * 而实际上真正的边界一个都没覆盖。这是典型的假信心，比不测更糟。
 */
import type {
  AcceptanceCriterion,
  ClarificationQuestion,
  CriterionPriority,
  Requirement,
} from './types.js';

/** 不可逆动作关键词：命中即标记（宁可多标，不可漏标） */
export const IRREVERSIBLE_MARKERS = [
  '删除', '移除', '清空', '销毁', '注销',
  '支付', '付款', '扣款', '退款', '转账', '提现', '购买', '下单',
  '不可逆', '不可撤销', '不可恢复', '最终确认',
  'delete', 'pay', 'refund', 'transfer', 'withdraw', 'purchase',
];

/** 判一句需求是否含不可逆动作 */
export function detectIrreversible(text: string): boolean {
  const lower = text.toLowerCase();
  return IRREVERSIBLE_MARKERS.some((m) => lower.includes(m.toLowerCase()));
}

/** 判一句需求是否含边界量词 */
export const BOUNDARY_MARKERS = [
  '数量', '个数', '长度', '字符', '条数', '页数', '张数', '次数', '时长',
  '上限', '下限', '最多', '最少', '不超过', '不低于', '超过', '大于', '小于',
  '范围', '额度', '金额', '余额', '价格', '大小', '体积',
  'limit', 'max', 'min', 'size', 'length',
];

/** 判一句需求是否与权限有关 */
export const PERMISSION_MARKERS = [
  '登录', '登陆', '权限', '角色', '越权', '鉴权', '授权', '管理员',
  '普通用户', '访客', '访问控制', '未授权', '可见性', '谁能', '允许访问',
  'login', 'permission', 'role', 'admin',
];

/** 判一句需求是否与并发/重复提交有关 */
export const CONCURRENCY_MARKERS = [
  '并发', '同时', '重复提交', '重复点击', '幂等', '竞态', '多人',
  'concurrent', 'idempotent', 'race',
];

function hasAny(text: string, markers: string[]): boolean {
  const lower = text.toLowerCase();
  return markers.some((m) => lower.includes(m.toLowerCase()));
}

/** 提取优先级标记（P0/P1/P2），没有则 undefined */
export function detectPriority(text: string): CriterionPriority | undefined {
  const m = /(?:^|[^A-Za-z0-9])P([0-2])(?![0-9])/.exec(text);
  if (!m) return undefined;
  return `P${m[1]}` as CriterionPriority;
}

/** 提取验收标准编号（AC-1 / AC1 / REQ-A-1 之类），没有则 undefined */
export function detectCriterionId(text: string): string | undefined {
  const m = /^\s*([A-Za-z][A-Za-z0-9]{0,5}[-_ ]?\d{1,4})\s*[:：.、)\]]?\s+/.exec(text);
  return m ? m[1].trim() : undefined;
}

export interface RequirementInput {
  /** 需求正文：JSON 文本或 Markdown 文本 */
  text: string;
  /** 来源说明（文件名 / URL / 内联） */
  source?: string;
  /** 需求 id（缺省由标题或来源推导） */
  id?: string;
  /** 需求标题（缺省从正文里取） */
  title?: string;
}

export interface RequirementParseResult {
  requirement?: Requirement;
  /** 信息不足时的澄清问题清单（**空数组 = 信息够用**） */
  questions: ClarificationQuestion[];
  /** 解析提示（例如 JSON 解析失败，按 Markdown 处理） */
  notes: string[];
}

interface RawCriterion {
  id?: string;
  text: string;
  priority?: string;
  irreversible?: boolean;
}

const PRIORITY_VALUES: CriterionPriority[] = ['P0', 'P1', 'P2'];

function normalizePriority(value: unknown): CriterionPriority | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim().toUpperCase();
  if (!v) return undefined;
  if (PRIORITY_VALUES.includes(v as CriterionPriority)) return v as CriterionPriority;
  if (v === '0') return 'P0';
  if (v === '1') return 'P1';
  if (v === '2') return 'P2';
  if (v === 'HIGH' || v === 'CRITICAL') return 'P0';
  if (v === 'MEDIUM' || v === 'NORMAL') return 'P1';
  if (v === 'LOW') return 'P2';
  return undefined;
}

/** Markdown 里算「验收标准」的段落标题 */
const CRITERIA_SECTION = /(验收|标准|条件|准则|acceptance|criteri|ac\b)/i;
/** Markdown 里算「需求正文」的段落标题（不参与验收标准提取） */
const CONTEXT_SECTION = /(目标|背景|说明|概述|范围|描述|context|background|overview)/i;

interface MarkdownSection {
  heading: string;
  lines: string[];
}

function splitSections(lines: string[]): { title?: string; sections: MarkdownSection[] } {
  const sections: MarkdownSection[] = [];
  let title: string | undefined;
  let current: MarkdownSection = { heading: '', lines: [] };
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      current.lines.push(line);
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (heading && !inFence) {
      if (current.heading || current.lines.length > 0) sections.push(current);
      const h = heading[1].trim();
      if (!title && h) title = h;
      current = { heading: h, lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  if (current.heading || current.lines.length > 0) sections.push(current);
  return { title, sections };
}

/** 从一段文字里抽出列表项 */
function listItems(lines: string[]): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s*)?(.+?)\s*$/.exec(line);
    if (m && m[1].trim()) out.push(m[1].trim());
  }
  return out;
}

/**
 * 解析需求。
 *
 * 返回 `questions` 非空 = **信息不足**，调用方必须先问人，
 * 不许拿半截需求去生成用例（红线：不编造用例）。
 */
export function parseRequirement(input: RequirementInput): RequirementParseResult {
  const notes: string[] = [];
  const questions: ClarificationQuestion[] = [];
  const raw = input.text ?? '';
  const trimmed = raw.trim();

  if (!trimmed) {
    questions.push({
      id: 'req-missing-text',
      question: '需求正文是什么？',
      reason: '没有正文就没有验收标准，无法生成任何用例',
    });
    return { questions, notes };
  }

  let criteria: RawCriterion[] = [];
  let title = input.title;
  let body = trimmed;
  let id = input.id;

  if (trimmed.startsWith('{')) {
    try {
      const doc = JSON.parse(trimmed) as Record<string, unknown>;
      const rawCriteria =
        doc.criteria ?? doc.acceptanceCriteria ?? doc.acceptance_criteria ?? doc.acceptance;
      if (Array.isArray(rawCriteria)) {
        criteria = rawCriteria.map((c) => {
          if (typeof c === 'string') return { text: c };
          const o = (c ?? {}) as Record<string, unknown>;
          return {
            id: typeof o.id === 'string' ? o.id : undefined,
            text: typeof o.text === 'string' ? o.text : typeof o.description === 'string' ? o.description : '',
            priority: typeof o.priority === 'string' ? o.priority : undefined,
            irreversible: typeof o.irreversible === 'boolean' ? o.irreversible : undefined,
          };
        });
      }
      if (typeof doc.title === 'string' && doc.title.trim()) title = title ?? doc.title.trim();
      if (typeof doc.id === 'string' && doc.id.trim()) id = id ?? doc.id.trim();
      body =
        typeof doc.body === 'string' && doc.body.trim()
          ? doc.body.trim()
          : typeof doc.description === 'string' && doc.description.trim()
            ? doc.description.trim()
            : trimmed;
      if (criteria.length === 0) {
        notes.push('JSON 里没有 criteria 字段，改为从正文的 Markdown 列表里找验收标准');
      }
    } catch (err) {
      notes.push(`JSON 解析失败（${err instanceof Error ? err.message : String(err)}），按 Markdown 处理`);
    }
  }

  if (criteria.length === 0) {
    const lines = trimmed.split('\n');
    const { title: mdTitle, sections } = splitSections(lines);
    title = title ?? mdTitle;

    const criteriaSections = sections.filter((s) => CRITERIA_SECTION.test(s.heading));
    const pool = criteriaSections.length > 0 ? criteriaSections : sections.filter((s) => !CONTEXT_SECTION.test(s.heading));
    const items = pool.flatMap((s) => listItems(s.lines));

    criteria = items.map((t) => ({
      id: detectCriterionId(t),
      text: t,
      priority: detectPriority(t),
    }));

    // 正文 = 去掉被当成验收标准的列表项，剩下的上下文
    const bodyLines: string[] = [];
    const itemSet = new Set(items);
    for (const line of lines) {
      const m = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s*)?(.+?)\s*$/.exec(line);
      if (m && itemSet.has(m[1].trim())) continue;
      bodyLines.push(line);
    }
    body = bodyLines.join('\n').trim() || trimmed;
  }

  // 归一化成验收标准
  const usedIds = new Set<string>();
  const normalized: AcceptanceCriterion[] = [];
  let autoIndex = 0;
  for (const c of criteria) {
    const rawText = (c.text ?? '').trim();
    if (!rawText) continue;
    autoIndex += 1;

    // 编号要么来自结构化字段，要么从正文开头认出来
    const detected = detectCriterionId(rawText);
    let cid = c.id?.trim() ?? detected;
    if (!cid) cid = `AC-${autoIndex}`;

    // 编号单独抽出后，正文里去掉它（正文才是可判定的内容）
    const text = detected ? rawText.replace(detected, '').replace(/^[\s:：.、)\]]+/, '').trim() || rawText : rawText;

    let finalId = cid;
    let suffix = 2;
    while (usedIds.has(finalId)) {
      finalId = `${cid}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(finalId);
    normalized.push({
      id: finalId,
      text,
      priority: normalizePriority(c.priority) ?? detectPriority(text) ?? 'P1',
      irreversible: c.irreversible ?? detectIrreversible(text),
    });
  }

  const requirement: Requirement = {
    id: id ?? `REQ-${autoIndex || 1}`,
    title: title?.trim() || '未命名需求',
    body,
    criteria: normalized,
    ...(input.source ? { source: input.source } : {}),
  };

  // —— 信息不足检测：问人，不编造 ——
  if (normalized.length === 0) {
    questions.push({
      id: 'req-missing-criteria',
      question: '这份需求的验收标准有哪些？',
      reason: '没有验收标准就无从判断「做对了没有」，只能靠编造用例制造假信心',
    });
  }
  // 正文长度只看正文：标题行不算信息量
  const contextText = body
    .split('\n')
    .filter((l) => !/^\s{0,3}#{1,6}\s/.test(l))
    .join(' ');
  const contextLength = contextText.replace(/\s+/g, '').length;
  if (contextLength < 10) {
    questions.push({
      id: 'req-thin-context',
      question: '需求的目标与主要流程是什么？',
      reason: '正文太短，用例只能复述验收标准本身，测不出流程里的问题',
    });
  }
  for (const c of normalized) {
    if (c.text.replace(/\s+/g, '').length < 6) {
      questions.push({
        id: `req-vague-${c.id}`,
        criterionId: c.id,
        question: `验收标准「${c.text}」的具体判定条件是什么？`,
        reason: '这条标准太短，无法写出可判定的预期结果',
      });
    }
  }

  return { requirement, questions, notes };
}