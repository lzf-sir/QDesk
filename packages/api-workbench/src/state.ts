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