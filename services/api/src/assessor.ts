/**
 * 语义层研判器的接线：把 LLM 适配到 orchestrator 的 Assessor 接口。
 *
 * 三种模式（QDESK_JUDGE）：
 *   auto（默认）：有 QDESK_API_KEY → 用 LLM；否则用规则研判器（离线可跑）
 *   llm          ：强制用 LLM
 *   rules        ：强制用规则
 *
 * LLM 研判失败（超时 / 输出无法解析）时**回落到规则研判器**，
 * 而规则研判器本身是保守的：不确定就不开任务。
 */
import { createLlmAssessor, createRuleBasedAssessor, type Assessor, type JudgeFn } from 'orchestrator';
import type { Provider } from '@qdesk/providers';
import { defaultAssessor } from './orchestrator.js';

export type JudgeMode = 'auto' | 'llm' | 'rules';

export function resolveJudgeMode(env: NodeJS.ProcessEnv = process.env): JudgeMode {
  const raw = env.QDESK_JUDGE?.trim().toLowerCase();
  if (raw === 'llm' || raw === 'rules' || raw === 'auto') return raw;
  return 'auto';
}

export interface AssessorOptions {
  /** 提供 LLM 调用的工厂（每批研判新建一个实例） */
  providerFactory: () => Provider;
  /** 兜底研判器（保守） */
  fallback?: Assessor;
  mode?: JudgeMode;
  env?: NodeJS.ProcessEnv;
}

export function createAssessor(opts: AssessorOptions): Assessor {
  const env = opts.env ?? process.env;
  const mode = opts.mode ?? resolveJudgeMode(env);
  const fallback = opts.fallback ?? defaultAssessor();

  const useLlm =
    mode === 'llm' || (mode === 'auto' && Boolean(env.QDESK_API_KEY?.trim()));

  if (!useLlm) return fallback;

  const judge: JudgeFn = async (prompt) => {
    const provider = opts.providerFactory();
    const res = await provider.complete({
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      tools: [],
    });
    return res.text ?? '';
  };

  return createLlmAssessor({ judge, fallback });
}