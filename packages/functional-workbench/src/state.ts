/**
 * 功能测试台的状态：需求、测试点、用例、执行结果、缺陷草稿。
 *
 * 状态按 **Thread** 隔离（一条线索一份现场），与编排层的 Ticket 分开：
 * Thread 是「线索」，这里是「这条线索上的测试活动现场」。
 *
 * 为什么按 Thread 而不是按会话：功能测试台的用例集与报告
 * 要和接口台/UI 台的结果**汇到同一条线索上**（Super-agent §4.1 的共享 Thread 聚合），
 * 现场不隔离就会串味——把 A 需求的失败算到 B 需求头上。
 */
import type {
  CaseResult,
  ClarificationQuestion,
  DefectDraft,
  FunctionalCase,
  Requirement,
  TestPoint,
} from './types.js';

export interface FunctionalWorkbenchState {
  /** 需求 */
  requirement?: Requirement;
  /** 澄清问题清单（非空 = 信息不足，不能往下走） */
  questions: ClarificationQuestion[];
  /** 测试点 */
  points: TestPoint[];
  /** 用例 */
  cases: FunctionalCase[];
  /** 回填的执行结果 */
  results: CaseResult[];
  /** 缺陷单草稿 */
  defects: DefectDraft[];
  /** 需求来源说明 */
  source?: string;
}

export function createFunctionalWorkbenchState(): FunctionalWorkbenchState {
  return { questions: [], points: [], cases: [], results: [], defects: [] };
}

/** 导入需求（同时带上澄清问题） */
export function setRequirement(
  state: FunctionalWorkbenchState,
  requirement: Requirement | undefined,
  questions: ClarificationQuestion[] = [],
  source?: string,
): void {
  state.requirement = requirement;
  state.questions = questions;
  if (source) state.source = source;
  // 需求换了，用例与结果都作废——留着旧结果就是在撒谎
  state.points = [];
  state.cases = [];
  state.results = [];
  state.defects = [];
}

/** 设置测试点 */
export function setPoints(state: FunctionalWorkbenchState, points: TestPoint[]): void {
  state.points = points;
  state.cases = [];
  state.results = [];
  state.defects = [];
}

/** 设置用例 */
export function setCases(state: FunctionalWorkbenchState, cases: FunctionalCase[]): void {
  state.cases = cases;
  state.results = [];
  state.defects = [];
}

/** 回填执行结果（按用例 id 覆盖） */
export function setResults(state: FunctionalWorkbenchState, results: CaseResult[]): void {
  const byId = new Map(state.results.map((r) => [r.caseId, r]));
  for (const r of results) byId.set(r.caseId, r);
  state.results = [...byId.values()];
}

/** 设置缺陷草稿 */
export function setDefects(state: FunctionalWorkbenchState, defects: DefectDraft[]): void {
  state.defects = defects;
}

/**
 * 按 Thread 隔离的工作台现场登记表。
 *
 * 与编排面的 Thread/Ticket 是两回事：
 * 这里管的是「这条线索上的测试活动现场」，不放编排状态。
 */
export interface FunctionalStateRegistry {
  get(key: string): FunctionalWorkbenchState;
  keys(): string[];
}

export function createFunctionalStateRegistry(): FunctionalStateRegistry {
  const states = new Map<string, FunctionalWorkbenchState>();
  return {
    get(key: string): FunctionalWorkbenchState {
      let state = states.get(key);
      if (!state) {
        state = createFunctionalWorkbenchState();
        states.set(key, state);
      }
      return state;
    },
    keys(): string[] {
      return [...states.keys()];
    },
  };
}