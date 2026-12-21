/**
 * 用例生成：测试点 → 可执行清单（前置 / 步骤 / 预期）。
 *
 * 这里也**不用模型**：用例模板按维度固定，模板本身就是测试方法论，
 * 写死在代码里可评审、可复现。人要做的是执行它、勾掉它。
 *
 * 不可逆动作在用例里显式写进前置条件——
 * 让「要先授权」这件事出现在**人看得见的地方**，而不是藏在某个标志位里。
 */
import type { FunctionalCase, Requirement, TestPoint } from './types.js';

interface Template {
  preconditions: (p: TestPoint) => string[];
  steps: (p: TestPoint) => string[];
  expected: (p: TestPoint) => string;
}

const TEMPLATES: Record<TestPoint['dimension'], Template> = {
  positive: {
    preconditions: (p) => [
      `准备满足验收标准的输入：${p.evidence}`,
      '以合法身份进入被测功能',
    ],
    steps: (p) => [
      '进入功能入口',
      `执行核心操作：${p.evidence}`,
      '记录系统响应与最终数据状态',
    ],
    expected: (p) => `系统接受该操作，结果与验收标准一致：${p.evidence}`,
  },
  negative: {
    preconditions: (p) => [
      `准备不满足验收标准的输入：${p.evidence}`,
      '以合法身份进入被测功能',
    ],
    steps: (p) => [
      '进入功能入口',
      `提交不满足条件的输入：${p.evidence}`,
      '记录系统响应与数据变化',
    ],
    expected: () => '系统拒绝该操作并给出明确提示，且不产生部分写入或不可逆副作用',
  },
  boundary: {
    preconditions: (p) => [
      `准备临界值输入：${p.evidence}`,
      '准备越界输入（临界值 ± 1 个单位）',
    ],
    steps: () => [
      '在临界值上执行操作并记录结果',
      '在越界值上执行操作并记录结果',
      '对比两次的结果与提示信息',
    ],
    expected: () => '临界值内的输入被接受并符合预期；越界的输入被拒绝并说明具体限制',
  },
  permission: {
    preconditions: (p) => [
      `准备无权限身份（普通用户或未登录），目标为：${p.evidence}`,
      '准备有权限身份作为对照',
    ],
    steps: () => [
      '用无权限身份访问受控资源并记录响应',
      '用有权限身份访问同一资源并记录响应',
      '对比两侧可见内容与可执行操作',
    ],
    expected: () => '无权限身份被拒绝访问且不泄露受保护数据；有权限身份可正常访问',
  },
  concurrency: {
    preconditions: (p) => [
      `准备两个独立会话，目标为：${p.evidence}`,
      '准备可并发触发的操作入口',
    ],
    steps: () => [
      '在两个会话中几乎同时触发同一操作',
      '记录两边的响应与最终数据状态',
      '重复执行以确认稳定复现',
    ],
    expected: () => '只有一次操作实际生效（幂等或互斥），数据不重复、不丢失，两边都有明确响应',
  },
};

/** 不可逆动作的前置条件：执行前必须有人点头 */
const IRREVERSIBLE_PRECONDITION = '该操作不可逆，执行前必须取得人工授权并留下授权记录';

/**
 * 用例生成：测试点 → 功能用例。
 *
 * `requirement` 目前只用于标题回显与后续关联；用例正文完全由测试点决定，
 * 这样「用例从哪来」始终能一路回溯到验收标准的原文。
 */
export function buildCases(requirement: Requirement, points: TestPoint[]): FunctionalCase[] {
  const cases: FunctionalCase[] = [];
  let seq = 0;
  for (const p of points) {
    seq += 1;
    const template = TEMPLATES[p.dimension];
    const preconditions = [...template.preconditions(p)];

    // 不可逆动作：规则本身就是 ac-irreversible 时用专用步骤；
    // 否则在正向/反向用例的前置条件里加一条授权要求。
    let steps = [...template.steps(p)];
    let expected = template.expected(p);

    if (p.rule === 'ac-irreversible') {
      preconditions.unshift('确认该操作的影响范围与数据影响');
      preconditions.push(IRREVERSIBLE_PRECONDITION);
      steps = [
        '确认授权记录存在',
        `执行不可逆操作：${p.evidence}`,
        '记录操作前后的状态与外部可见影响',
      ];
      expected = '获得授权时操作按预期生效且状态一致；未获授权时操作不应发生且无任何副作用';
    } else if (p.irreversible) {
      preconditions.push(IRREVERSIBLE_PRECONDITION);
    }

    cases.push({
      id: `tc-${seq}`,
      pointId: p.id,
      criterionId: p.criterionId,
      title: `[${requirement.title}] ${p.title}`,
      preconditions,
      steps,
      expected,
      priority: p.priority,
      irreversible: p.irreversible,
    });
  }
  return cases;
}