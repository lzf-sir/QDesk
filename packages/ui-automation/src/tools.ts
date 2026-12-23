/**
 * UI 自动化台的会话面工具集（Agent 可调用的工具）。
 *
 * 与 Worker 的分工：Worker 是编排面执行体（Ticket → 汇报给 Router），
 * 这里是会话面——用户在对话里直接问「端侧什么状态」「跑一下这条用例」。
 *
 * 三条红线与 Worker 完全一致，不在会话面打折：
 *   ① 服务端不跑浏览器：只下发端侧任务、等回报（计算↔环境分离）；
 *   ② 生产环境先批后跑：没有人工确认，一个任务都不下发；
 *   ③ 模拟驱动不算通过：非 playwright 驱动的结论只能算参考。
 */
import type { ToolDef } from 'agent-core';
import { parseUiTaskInput, selectUiCases, validateUiCase } from './cases.js';
import type { UiApprovalRequester, UiRunnerGateway, UiRunnerResult } from './types.js';

/** 端侧执行器概览（结构上兼容状态层 RunnerRegistry.list() 的返回） */
export interface UiRunnerDevice {
  id: string;
  capabilities: string[];
  online: boolean;
  lastSeenAt: string;
  capacity: number;
  labels: Record<string, string>;
}

/** 端侧任务概览（结构上兼容 RunnerRegistry.listTasks() 的返回） */
export interface UiRunnerTaskView {
  id: string;
  kind: string;
  state: string;
  createdAt: string;
  runnerId?: string;
  result?: {
    status: string;
    summary: string;
    outcome?: string;
    artifacts?: { kind: string; name: string; uri?: string; summary?: string }[];
  };
}

export interface UiSessionToolDeps {
  /** 端侧网关 + 登记表（状态层的 RunnerRegistry 直接满足） */
  runner: UiRunnerGateway & {
    list(): UiRunnerDevice[];
    listTasks(): UiRunnerTaskView[];
  };
  /** 人工确认通道（生产环境红线必需） */
  approval?: UiApprovalRequester;
  /** 凭据引用（引用 → 真值由端侧解析，明文不进上下文） */
  secrets?: Record<string, string>;
  /** 等端侧回报的时限（毫秒）；须小于 agent 单步预算 */
  waitTimeoutMs?: number;
  /** 下发给端侧的任务时限（毫秒） */
  taskTimeoutMs?: number;
}

const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const DEFAULT_TASK_TIMEOUT_MS = 300_000;

function fmtArtifacts(result: UiRunnerResult): string[] {
  return (result.artifacts ?? []).map(
    (a) => `证据：${a.kind} ${a.name}${a.uri ? ` → ${a.uri}` : ''}`,
  );
}

export function createUiTools(deps: UiSessionToolDeps): ToolDef[] {
  const { runner } = deps;

  const listRunners: ToolDef = {
    name: 'list_runners',
    description:
      '列出端侧执行守护进程（Runner）：在线状态、能力、最近心跳，以及任务队列概况。' +
      '端侧不在线不是失败，只是暂时跑不了——任务会挂起，设备上线后自动续做。',
    parameters: { type: 'object', properties: {} },
    risk: 'low',
    handler: async () => {
      const devices = runner.list();
      const tasks = runner.listTasks();
      const lines: string[] = [];
      if (devices.length === 0) {
        lines.push('没有已登记的端侧执行器。启动方式：QDESK_RUNNER_ID=<id> pnpm daemon');
      } else {
        lines.push(`端侧执行器 ${devices.length} 台：`);
        for (const d of devices) {
          lines.push(
            `  ${d.id}：${d.online ? '在线' : '离线'}，能力 [${d.capabilities.join(', ') || '无'}]，` +
              `容量 ${d.capacity}，最近心跳 ${d.lastSeenAt}`,
          );
        }
      }
      const byState = new Map<string, number>();
      for (const t of tasks) byState.set(t.state, (byState.get(t.state) ?? 0) + 1);
      if (tasks.length > 0) {
        lines.push(
          `任务队列 ${tasks.length} 个：${[...byState].map(([s, n]) => `${s} ${n}`).join('，')}`,
        );
      }
      return lines.join('\n');
    },
  };

  const runUiCases: ToolDef = {
    name: 'run_ui_cases',
    description:
      '把结构化 UI 用例下发到端侧执行器并等待回报。参数：cases（结构化用例数组，' +
      '每条含 id/steps，步骤类型 goto/click/fill/expectText/expectVisible/screenshot/waitFor）、' +
      'baseUrl（目标站点）、env（dev/staging/prod，默认 dev）、caseId（可选，只跑一条）、' +
      'evidenceDir（可选，证据落盘目录，端侧本机）。红线：env=prod 必须人工确认；' +
      '证据（截图/DOM/trace）落在端侧本机，这里只返回引用与摘要。',
    parameters: {
      type: 'object',
      properties: {
        cases: { type: 'array', description: '结构化用例数组' },
        baseUrl: { type: 'string', description: '目标站点根地址' },
        env: { type: 'string', enum: ['dev', 'staging', 'prod'], description: '目标环境' },
        caseId: { type: 'string', description: '只跑其中一条（可选）' },
        evidenceDir: { type: 'string', description: '证据目录（可选，端侧本机路径）' },
      },
    },
    risk: 'low',
    handler: async (args) => {
      // 复用 Worker 同款解析/校验：会话面与编排面对同一份负载必须给出同样的解释
      const input = parseUiTaskInput(JSON.stringify(args ?? {}));
      const cases = selectUiCases(input.cases, input.caseId);
      if (cases.length === 0) {
        throw new Error('没有可执行的 UI 用例（cases 为空，或 caseId 没有匹配到用例）');
      }
      for (const uiCase of cases) {
        const check = validateUiCase(uiCase);
        if (!check.ok) throw new Error(`用例不合法：${check.error}`);
      }

      const env = input.env ?? 'dev';
      const target = input.baseUrl ?? '';
      // 生产红线：会话面是「等待式」审批（人在场，模型等着），批了才下发
      if (env === 'prod') {
        if (!deps.approval) {
          throw new Error('生产环境执行需要人工确认，但当前没有确认通道；已拒绝执行');
        }
        const decision = await deps.approval.request({
          action: '在生产环境执行 UI 自动化用例',
          target,
          detail: `生产环境执行可能产生真实副作用，必须人工确认（${cases.length} 条用例）`,
        });
        if (decision !== 'approved') {
          throw new Error('生产环境 UI 执行未获批准，已拒绝执行（未下发任何任务）');
        }
      }

      const taskId = `runt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const online = runner.hasOnlineRunner('playwright');
      runner.enqueue({
        id: taskId,
        kind: 'playwright',
        spec: {
          cases,
          baseUrl: input.baseUrl,
          evidenceDir: input.evidenceDir,
          viewport: input.viewport,
        },
        env: deps.secrets ?? {},
        timeoutMs: deps.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
      });

      if (!online) {
        // 离线不是失败：任务照入队，设备上线自动续做——但本次没有执行过
        return (
          `已下发端侧任务 ${taskId}（${cases.length} 条用例），但端侧执行器不在线：` +
          '任务已入队，设备上线后自动续做。本次未执行，无结论。'
        );
      }

      const result = await runner.waitForResult(
        taskId,
        deps.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS,
      );
      if (!result) {
        // 没等到 ≠ 通过：任务可能还在排队或执行中
        return (
          `端侧未在时限内回报（任务 ${taskId} 仍在排队或执行中）。` +
          '未等到结果不等于通过，可用 list_tasks 跟进。'
        );
      }

      const driver = typeof result.meta?.driver === 'string' ? result.meta.driver : undefined;
      const simulated = driver !== undefined && driver !== 'playwright';
      const lines = [`任务 ${taskId} 回报：${result.summary}`];
      if (simulated) {
        lines.push(
          `（端侧驱动为 ${driver}，非真实浏览器，结论仅供参考——模拟执行不算通过）`,
        );
      }
      lines.push(...fmtArtifacts(result));
      for (const f of result.facts ?? []) lines.push(`事实：${f.statement}`);
      return lines.join('\n');
    },
  };

  const listTasks: ToolDef = {
    name: 'list_tasks',
    description:
      '列出端侧执行任务及其状态与结果摘要（最近的排在后面）。用于跟进已下发任务、' +
      '查看证据引用。状态含义：queued 排队中 / leased 已被设备领取 / done 已完成 / ' +
      'error 失败 / suspended 设备离线被挂起（上线自动续做）。',
    parameters: {
      type: 'object',
      properties: {
        state: {
          type: 'string',
          enum: ['queued', 'leased', 'done', 'error', 'suspended'],
          description: '只看某种状态（可选）',
        },
      },
    },
    risk: 'low',
    handler: async (args) => {
      const filter = (args as { state?: unknown }).state;
      let tasks = runner.listTasks();
      if (typeof filter === 'string' && filter) {
        tasks = tasks.filter((t) => t.state === filter);
      }
      if (tasks.length === 0) return '没有匹配的端侧任务。';
      const lines = [`端侧任务 ${tasks.length} 个：`];
      for (const t of tasks) {
        lines.push(
          `  ${t.id} [${t.kind}/${t.state}] 创建于 ${t.createdAt}` +
            (t.runnerId ? `，执行者 ${t.runnerId}` : '') +
            (t.result ? `：${t.result.summary}` : ''),
        );
        for (const a of t.result?.artifacts ?? []) {
          lines.push(`    证据：${a.kind} ${a.name}${a.uri ? ` → ${a.uri}` : ''}`);
        }
      }
      return lines.join('\n');
    },
  };

  return [listRunners, runUiCases, listTasks];
}
