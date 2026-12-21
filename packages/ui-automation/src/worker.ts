/**
 * UI 自动化工作台的 Worker：编排层的执行体。
 *
 * 职责边界（红线）：
 *   · **服务端不跑浏览器**。浏览器、内网、真实凭据都在端侧；
 *     服务端只做三件事——判断能不能跑、下发任务、等回报。
 *   · Worker 只向 Router 汇报（一句话结论 + 带来源的事实 + 证据引用），
 *     不直接对话用户。
 *   · **生产红线**：目标是无人工确认的生产环境时，**一个任务都不下发**
 *     （连请求都不发），只登记待确认。
 *   · **不发明结果**：模拟驱动的执行结果只能算 inconclusive，不能算通过。
 */
import { randomUUID } from 'node:crypto';
import type { Mandate, WorkerReport, WorkerRuntime } from 'orchestrator';
import { parseUiTaskInput, selectUiCases, validateUiCase, type UiEnvName } from './cases.js';
import type { UiApprovalRequester, UiRunnerGateway, UiRunnerResult } from './types.js';

export interface UiWorkerDeps {
  /** 端侧网关（由状态层的 RunnerRegistry 适配而来） */
  runner: UiRunnerGateway;
  id?: string;
  /** 等端侧回报的时限（毫秒） */
  waitTimeoutMs?: number;
  /** 下发给端侧的任务时限（毫秒） */
  taskTimeoutMs?: number;
  /** 人工确认通道（生产环境红线必需） */
  approval?: UiApprovalRequester;
  /** 缺省目标环境 */
  env?: UiEnvName;
  /** 凭据引用（引用 → 真值由端侧解析） */
  secrets?: Record<string, string>;
  /** ID 生成（测试可注入） */
  newId?: (prefix: string) => string;
  now?: () => string;
}

const DEFAULT_WAIT_TIMEOUT_MS = 120_000;
const DEFAULT_TASK_TIMEOUT_MS = 300_000;

/** 把端侧的 artifact 映射成编排层的证据引用 */
function toArtifactRefs(result: UiRunnerResult): WorkerReport['artifacts'] {
  const refs: NonNullable<WorkerReport['artifacts']> = [];
  for (const a of result.artifacts ?? []) {
    const kind = a.kind as NonNullable<WorkerReport['artifacts']>[number]['kind'];
    refs.push({
      kind,
      name: a.name,
      uri: a.uri,
      summary: a.summary,
    });
  }
  return refs;
}

/**
 * 端侧用了哪个驱动。
 *
 * 真实浏览器之外（模拟驱动）⇒ 结论只能算「模拟跑过」，不能算通过。
 * 这条不能靠自觉，必须由服务端强制。
 */
function driverOf(result: UiRunnerResult): string | undefined {
  const raw = result.meta?.driver;
  return typeof raw === 'string' ? raw : undefined;
}

export function createUiWorker(deps: UiWorkerDeps): WorkerRuntime {
  const newId = deps.newId ?? ((prefix) => `${prefix}-${randomUUID().slice(0, 8)}`);

  return {
    id: deps.id ?? 'wk-ui-1',
    workbench: 'ui-automation',
    async execute(ticket, trigger, mandate): Promise<WorkerReport> {
      const facts: WorkerReport['facts'] = [];
      const input = parseUiTaskInput(trigger.body);
      const cases = selectUiCases(input.cases, input.caseId);
      const env: UiEnvName = input.env ?? deps.env ?? 'dev';
      const target = input.baseUrl ?? '';

      // ① 有没有可执行的用例
      if (cases.length === 0) {
        return {
          summary: '没有可执行的 UI 用例（事件负载里没有结构化用例）',
          outcome: 'blocked',
          facts,
          needsHuman: true,
          question: 'UI 失败事件里请带上 cases（结构化用例）再重跑。',
        };
      }
      for (const uiCase of cases) {
        const check = validateUiCase(uiCase);
        if (!check.ok) {
          return {
            summary: `用例不合法：${check.error}`,
            outcome: 'blocked',
            facts,
            needsHuman: true,
            question: '要修好用例结构后重跑吗？',
          };
        }
      }
      facts.push({
        statement: `待执行 UI 用例 ${cases.length} 条：${cases.map((c) => c.id).join('、')}`,
        source: `trigger:${trigger.id}`,
      });

      // ② 生产红线：没有人工确认 → 一次任务都不下发
      const needsApproval =
        env === 'prod' || mandate?.intensity === 'external';
      if (needsApproval) {
        const canCheck = typeof deps.approval?.approvedFor === 'function';
        const approved = canCheck ? deps.approval?.approvedFor?.(target) === true : false;
        if (!approved) {
          const pending = deps.approval?.register?.({
            action: '在生产环境执行 UI 自动化用例',
            target,
            detail: `生产环境 UI 执行可能产生真实副作用，必须人工确认（${cases.length} 条用例）`,
          });
          return {
            summary: `生产环境 UI 执行需要人工确认，已暂停（未下发任何执行任务）${
              pending ? `，待确认 ${pending.id}` : ''
            }`,
            outcome: 'blocked',
            facts,
            needsHuman: true,
            question: pending
              ? `请在看板批准 ${pending.id}，然后重跑这张票。`
              : '请人工确认生产环境 UI 执行后重跑。',
          };
        }
        // 批准是**一次性**的：批一次只放行一次执行。
        // 拿不到就说明这次批准已经被用掉了——停下来重新请人批。
        const consumed = deps.approval?.consume ? deps.approval.consume(target) : true;
        if (!consumed) {
          return {
            summary: '生产环境 UI 执行需要人工确认，已暂停（批准已被使用，需要重新确认）',
            outcome: 'blocked',
            facts,
            needsHuman: true,
            question: '请重新批准生产环境 UI 执行后重跑这张票。',
          };
        }
        facts.push({
          statement: `已获人工批准：${target}`,
          source: 'approval',
        });
      }

      // ③ 下发端侧任务（离线语义：先入队，设备上线后自动续做）
      const taskId = newId('runt');
      const spec: Record<string, unknown> = {
        cases,
        baseUrl: input.baseUrl,
        evidenceDir: input.evidenceDir,
        viewport: input.viewport,
      };
      const online = deps.runner.hasOnlineRunner('playwright');
      deps.runner.enqueue({
        id: taskId,
        kind: 'playwright',
        spec,
        env: deps.secrets ?? {},
        timeoutMs: deps.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
        ticketId: ticket.id,
        threadId: ticket.threadId,
      });
      facts.push({
        statement: `已下发端侧任务 ${taskId}（${cases.length} 条用例，证据落端侧本机）`,
        source: `runner-task:${taskId}`,
      });

      if (!online) {
        // 设备离线 → 任务**挂起**而不是失败：上线后自动续做（Super-agent §4.4）
        return {
          summary: '端侧执行器不在线：任务已入队，设备上线后自动续做（本次未执行）',
          outcome: 'blocked',
          facts,
          needsHuman: false,
        };
      }

      // ④ 等端侧回报
      const result = await deps.runner.waitForResult(
        taskId,
        deps.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS,
      );
      if (!result) {
        return {
          summary: `端侧未在时限内回报（任务 ${taskId} 仍在排队或执行中）`,
          outcome: 'blocked',
          facts,
          needsHuman: false,
        };
      }

      facts.push({ statement: result.summary, source: `runner-task:${taskId}` });
      for (const f of result.facts ?? []) {
        facts.push({ statement: f.statement, source: f.source });
      }

      // ⑤ 组装结论：模拟执行不算通过
      const driver = driverOf(result);
      const simulated = driver !== undefined && driver !== 'playwright';
      let outcome: WorkerReport['outcome'];
      if (simulated) {
        outcome = 'inconclusive';
      } else if (result.outcome) {
        outcome = result.outcome;
      } else {
        outcome = result.status === 'ok' ? 'passed' : 'failed';
      }
      if (simulated) {
        facts.push({
          statement: `端侧驱动为 ${driver}（非真实浏览器），结论只作参考，不计入通过`,
          source: `runner-task:${taskId}`,
        });
      }

      const failed = result.status === 'error';
      const needsHuman = failed || outcome === 'failed' || outcome === 'blocked';
      return {
        summary: simulated
          ? `${result.summary}（模拟执行，结论不可作为通过依据）`
          : result.summary,
        outcome,
        facts,
        artifacts: toArtifactRefs(result),
        needsHuman,
        question: needsHuman ? 'UI 用例未通过，是否要开缺陷单？' : undefined,
      };
    },
  };
}