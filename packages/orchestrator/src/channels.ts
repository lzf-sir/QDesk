/**
 * 多信道带宽匹配（docs/superagent-design.md §3.3.2）。
 *
 * 不同信道的信息密度与使用习惯不同：看板要全量，IM 要低打扰高信号。
 * IM 单次回复 ≤ 100 词是**代码级约束**，不靠提示词自觉。
 */

import { IM_WORD_LIMIT, type Channel } from './types.js';

/**
 * 词数统计：CJK 字符按 1 词计，拉丁词按空白切分。
 * 目的是让中文 IM 通知同样受 100 词上限约束。
 */
export function countWords(text: string): number {
  const cjk = text.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0;
  const latin = text
    .replace(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .split(/\s+/)
    .filter((w) => /[A-Za-z0-9]/.test(w)).length;
  return cjk + latin;
}

/** 按信道裁剪正文；IM 超限则截断并标注 */
export function trimForChannel(text: string, channel: Channel): string {
  if (channel !== 'im') return text;
  const limit = IM_WORD_LIMIT;
  if (countWords(text) <= limit) return text;

  const out: string[] = [];
  let count = 0;
  for (const ch of text) {
    const isCjk = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(ch);
    const next = count + (isCjk ? 1 : 0);
    if (next > limit) break;
    out.push(ch);
    count = next;
  }
  let trimmed = out.join('').trimEnd();
  // 去掉被截断处的半个拉丁词
  trimmed = trimmed.replace(/[A-Za-z0-9]*$/, '');
  return `${trimmed}…`;
}

export interface Notification {
  channel: Channel;
  text: string;
  wordCount: number;
  threadId?: string;
  ticketId?: string;
}

/** 生成一条符合信道规则的通知 */
export function notification(
  text: string,
  channel: Channel,
  extra: { threadId?: string; ticketId?: string } = {},
): Notification {
  const trimmed = trimForChannel(text, channel);
  return { channel, text: trimmed, wordCount: countWords(trimmed), ...extra };
}