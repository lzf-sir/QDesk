/**
 * 接口测试台的状态：接口清单、用例、最近一次报告。
 *
 * 状态按会话隔离（一个会话 = 一次测试活动），与编排层的 Thread/Ticket 分开：
 * Thread 是「线索」，这里是「这次活动的工作台现场」。
 */
import type { ApiEndpoint, RunReport, TestCase } from '@qdesk/test-core';

export interface ApiWorkbenchState {
  /** 接口清单 */
  endpoints: ApiEndpoint[];
  /** 用例集 */
  cases: TestCase[];
  /** 最近一次报告 */
  report?: RunReport;
  /** 接口定义的来源说明 */
  specSource?: string;
  /** 目标环境（dev/staging/prod） */
  targetEnv?: 'dev' | 'staging' | 'prod';
  /** 目标地址 */
  baseUrl?: string;
}

export function createApiWorkbenchState(): ApiWorkbenchState {
  return { endpoints: [], cases: [] };
}

/** 导入接口定义 */
export function loadSpec(state: ApiWorkbenchState, endpoints: ApiEndpoint[], source: string): void {
  state.endpoints = endpoints;
  state.specSource = source;
  state.cases = [];
  state.report = undefined;
}

/** 生成用例 */
export function setCases(state: ApiWorkbenchState, cases: TestCase[]): void {
  state.cases = cases;
  state.report = undefined;
}

/** 记录报告 */
export function setReport(state: ApiWorkbenchState, report: RunReport): void {
  state.report = report;
}

/**
 * 按 key 隔离的工作台现场登记表。
 *
 * 会话面按会话隔离、编排面按 Thread 隔离——两边的需求一样：
 * 「这次活动的工作台现场」不能与别的活动串味（用例集、报告都是状态）。
 */
export interface ApiStateRegistry {
  get(key: string): ApiWorkbenchState;
  keys(): string[];
}

export function createApiStateRegistry(): ApiStateRegistry {
  const states = new Map<string, ApiWorkbenchState>();
  return {
    get(key: string): ApiWorkbenchState {
      let state = states.get(key);
      if (!state) {
        state = createApiWorkbenchState();
        states.set(key, state);
      }
      return state;
    },
    keys(): string[] {
      return [...states.keys()];
    },
  };
}