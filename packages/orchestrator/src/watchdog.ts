/**
 * Watchdog：系统之外的控制回路。
 *
 * Agent 系统的异常往往不是进程崩溃，而是**模型陷入无效循环或跑偏**——
 * 传统存活探测与监控脚本发现不了。因此 Watchdog 是一个具备完整工具能力的
 * Agent 会话，由定时消息驱动：发现异常及时介入修复，偶发故障持续复查。
 *
 * 它同时是审计者：Fast Path 规则与技能提示词是运行时可改的配置，
 * Watchdog 看得见改了什么。
 */

import type { OrchestratorEvent } from './types.js';

export interface WorkerHealth {
  workerId: string;
  ticketId?: string;
  startedAt: string;
  /** 最近一次有实质进展的时间 */
  lastProgressAt: string;
  /** 最近工具调用指纹（用于识别原地打转） */
  recentCalls?: string[];
}

export interface WatchdogContext {
  now: string;
  /** 正在执行的 Worker */
  workers: WorkerHealth[];
  /** 最近的事件流 */
  events?: OrchestratorEvent[];
  /** Trigger 到达速率（每分钟） */
  triggerRatePerMinute?: number;
  /** 已知的正常基线速率，超过则判为风暴 */
  baselineTriggerRate?: number;
}

export type WatchdogSeverity = 'info' | 'warn' | 'critical';

export interface WatchdogFinding {
  check: string;
  severity: WatchdogSeverity;
  verdict: string;
  /** 建议的介入动作 */
  action?: string;
}

export interface WatchdogCheck {
  name: string;
  run(ctx: WatchdogContext): WatchdogFinding[];
}

export interface WatchdogThresholds {
  /** 多久没有进展算卡住（毫秒） */
  stallMs: number;
  /** 同一调用指纹重复多少次算原地打转 */
  repeatCalls: number;
  /** 事件风暴倍数（相对基线） */
  stormFactor: number;
}

export const DEFAULT_THRESHOLDS: WatchdogThresholds = {
  stallMs: 120_000,
  repeatCalls: 3,
  stormFactor: 5,
};

/** 无进展检查：模型可能在空转 */
export function noProgressCheck(t: WatchdogThresholds = DEFAULT_THRESHOLDS): WatchdogCheck {
  return {
    name: 'no-progress',
    run: (ctx) => {
      const findings: WatchdogFinding[] = [];
      for (const w of ctx.workers) {
        const stalled = Date.parse(ctx.now) - Date.parse(w.lastProgressAt);
        if (stalled >= t.stallMs) {
          findings.push({
            check: 'no-progress',
            severity: 'warn',
            verdict: `Worker ${w.workerId} 已 ${Math.round(stalled / 1000)}s 无实质进展`,
            action: '重置上下文并注入反思提示；若仍无进展则挂起任务待人工',
          });
        }
      }
      return findings;
    },
  };
}

/** 原地打转检查：反复用同样参数调同样工具 */
export function repetitiveCallsCheck(t: WatchdogThresholds = DEFAULT_THRESHOLDS): WatchdogCheck {
  return {
    name: 'repetitive-calls',
    run: (ctx) => {
      const findings: WatchdogFinding[] = [];
      for (const w of ctx.workers) {
        const counts = new Map<string, number>();
        for (const call of w.recentCalls ?? []) {
          counts.set(call, (counts.get(call) ?? 0) + 1);
        }
        for (const [call, n] of counts) {
          if (n >= t.repeatCalls) {
            findings.push({
              check: 'repetitive-calls',
              severity: 'warn',
              verdict: `Worker ${w.workerId} 重复调用同一工具 ${n} 次（${call}）`,
              action: '换策略或换工具；若确认无效则中止该步并记录失败事实',
            });
          }
        }
      }
      return findings;
    },
  };
}

/** 事件风暴检查：Trigger 到达速率异常 */
export function eventStormCheck(t: WatchdogThresholds = DEFAULT_THRESHOLDS): WatchdogCheck {
  return {
    name: 'event-storm',
    run: (ctx) => {
      const rate = ctx.triggerRatePerMinute ?? 0;
      const baseline = ctx.baselineTriggerRate ?? 0;
      if (baseline > 0 && rate > baseline * t.stormFactor) {
        return [
          {
            check: 'event-storm',
            severity: 'warn',
            verdict: `Trigger 速率 ${rate}/min 超过基线 ${baseline}/min 的 ${t.stormFactor} 倍`,
            action: '收紧 Fast Path 规则（来源/类型白名单），暂停 Slow Path 批量研判',
          },
        ];
      }
      return [];
    },
  };
}

/** 基础设施故障检查：事件流里的错误 */
export function infraErrorCheck(): WatchdogCheck {
  return {
    name: 'infra-error',
    run: (ctx) => {
      const errors = (ctx.events ?? []).filter((e) => {
        const code = String(e.payload?.code ?? '');
        return e.type === 'watchdog' && code.startsWith('INFRA');
      });
      if (errors.length === 0) return [];
      return [
        {
          check: 'infra-error',
          severity: 'critical',
          verdict: `检测到 ${errors.length} 条基础设施错误`,
          action: '切换备用 provider；持续失败则挂起相关任务并通知维护者',
        },
      ];
    },
  };
}

export function defaultWatchdogChecks(): WatchdogCheck[] {
  return [noProgressCheck(), repetitiveCallsCheck(), eventStormCheck(), infraErrorCheck()];
}

/** Watchdog：定时驱动的一组检查 */
export class Watchdog {
  constructor(private readonly checks: WatchdogCheck[] = defaultWatchdogChecks()) {}

  async sweep(ctx: WatchdogContext): Promise<WatchdogFinding[]> {
    const findings: WatchdogFinding[] = [];
    for (const check of this.checks) {
      findings.push(...check.run(ctx));
    }
    return findings;
  }
}