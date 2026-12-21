/**
 * 测试点生成：**确定性规则**，不调用模型。
 *
 * 为什么不用模型：测试点是「从验收标准推出该测哪些维度」的机械过程。
 * 用模型生成会带来三个坏处——同一条需求两次跑出不同结果（没法评审）、
 * 悄悄把没写的东西当成需求（编造）、出错时说不清是哪条规则出的问题。
 *
 * 规则用**数据**表达，每条测试点都记下自己是按哪条规则生成的（rule），
 * 于是「这些测试点是怎么来的」永远可以被追问、被复现。
 */
import {
  BOUNDARY_MARKERS,
  CONCURRENCY_MARKERS,
  PERMISSION_MARKERS,
} from './requirements.js';
import type { Requirement, TestPoint } from './types.js';

/** 生成规则名（可追溯） */
export const POINT_RULES = [
  'ac-positive',     // 每条验收标准都有正向
  'ac-negative',     // 每条验收标准都有反向
  'ac-boundary',     // 命中数量/长度/金额/上限类词汇
  'ac-permission',   // 命中登录/权限/角色/越权类词汇
  'ac-concurrency',  // 命中并发/同时/重复提交类词汇
  'ac-irreversible', // 命中不可逆动作词汇
] as const;

export type PointRule = (typeof POINT_RULES)[number];

function hasAny(text: string, markers: string[]): boolean {
  const lower = text.toLowerCase();
  return markers.some((m) => lower.includes(m.toLowerCase()));
}

/**
 * 生成测试点。
 *
 * 规则：
 *   ac-positive     每条标准一条（满足条件时应该做对）
 *   ac-negative     每条标准一条（不满足条件时应该拒绝）
 *   ac-boundary     标准里提到数量/长度/金额/上限时才有
 *   ac-permission   标准里提到登录/权限/角色/越权时才有
 *   ac-concurrency  标准里提到并发/同时/重复提交时才有
 *   ac-irreversible 标准里含不可逆动作时才有
 */
export function generateTestPoints(requirement: Requirement): TestPoint[] {
  const points: TestPoint[] = [];
  let seq = 0;
  const nextId = (): string => {
    seq += 1;
    return `tp-${seq}`;
  };

  for (const c of requirement.criteria) {
    const text = c.text.trim();
    const evidence = text;

    points.push({
      id: nextId(),
      criterionId: c.id,
      dimension: 'positive',
      rule: 'ac-positive',
      title: `满足「${text}」时，系统行为符合预期`,
      priority: c.priority,
      evidence,
      irreversible: c.irreversible,
    });

    points.push({
      id: nextId(),
      criterionId: c.id,
      dimension: 'negative',
      rule: 'ac-negative',
      title: `不满足「${text}」时，系统应拒绝并给出明确提示`,
      priority: c.priority,
      evidence,
      irreversible: c.irreversible,
    });

    if (hasAny(text, BOUNDARY_MARKERS)) {
      points.push({
        id: nextId(),
        criterionId: c.id,
        dimension: 'boundary',
        rule: 'ac-boundary',
        title: `「${text}」的边界取值（临界值与越界值都要试）`,
        priority: c.priority,
        evidence,
        irreversible: c.irreversible,
      });
    }

    if (hasAny(text, PERMISSION_MARKERS)) {
      points.push({
        id: nextId(),
        criterionId: c.id,
        dimension: 'permission',
        rule: 'ac-permission',
        title: `「${text}」的权限控制（越权访问应被拒绝）`,
        priority: c.priority,
        evidence,
        irreversible: c.irreversible,
      });
    }

    if (hasAny(text, CONCURRENCY_MARKERS)) {
      points.push({
        id: nextId(),
        criterionId: c.id,
        dimension: 'concurrency',
        rule: 'ac-concurrency',
        title: `「${text}」在并发/重复提交下的表现`,
        priority: c.priority,
        evidence,
        irreversible: c.irreversible,
      });
    }

    if (c.irreversible) {
      // 维度取 negative：这里测的是「未获授权时**不应**生效」——
      // 不可逆动作的本质是「不该发生时就不发生」，所以它是反向测试。
      points.push({
        id: nextId(),
        criterionId: c.id,
        dimension: 'negative',
        rule: 'ac-irreversible',
        title: `「${text}」是不可逆动作，未获人工授权时不应生效`,
        priority: c.priority,
        evidence,
        irreversible: true,
      });
    }
  }

  return points;
}