/**
 * 接口测试台的工具集（Agent 可调用的工具）。
 *
 * 工具是「能力」，提示词是「用法」——两者分开是这个仓库一贯的做法。
 * 每个工具的返回值都是**事实**（数字、清单、结论），不写推测。
 */
import {
  generateCases,
  parseOpenApi,
  runCases,
  summarizeReport,
  ENV_PRESETS,
  type ApiEndpoint,
  type TestEnvironment,
} from '@qdesk/test-core';
import type { ToolDef } from 'agent-core';
import { attributeReport, summarizeAttribution } from './attribute.js';
import { loadSpec, setCases, setReport, type ApiWorkbenchState } from './state.js';

/** 人工确认请求 */
export interface ApprovalInput {
  action: string;
  target: string;
  detail: string;
}

/**
 * 人工确认请求器：生产环境动作必须经它。
 *
 * 两种等待方式，对应两种现场：
 *   request  —— **等待**（会话面：人在线，模型等着；人点了才继续）
 *   register —— **只登记不等待**（编排面：队列不能挂在人的审批上，
 *               否则一条 CI 失败会把 webhook 挂住两分钟）
 */
export interface ApprovalRequester {
  request(input: ApprovalInput): Promise<'approved' | 'rejected'>;
  /** 只登记待确认并立刻返回 ID（不等待决策） */
  register?(input: ApprovalInput): { id: string };
  /** 查有没有针对该目标的**已批准**记录（编排面重跑时用） */
  approvedFor?(target: string): boolean;
  /**
   * 消费一次批准：批一次只放行一次执行。
   *
   * 没有它就等于「批一次、永久放行」——批准就不再是授权，
   * 而是一张长期通行证。
   */
  consume?(target: string): boolean;
}

/**
 * 人工批准的凭据：工作台内部构造，**模型伪造不了**。
 *
 * 为什么需要它：生产环境请求必须先有人批准。但批准这件事发生在
 * 「工作台内部」（比如编排面人工批了之后重跑），
 * 模型也会调用 run_cases——不能给它一个可以随手填的参数来绕过确认。
 * 所以凭据是品牌类实例，模型只能传普通对象，`instanceof` 一判就露馅。
 */
export class ApprovalGrant {
  constructor(
    readonly target: string,
    readonly grantedAt: string = new Date().toISOString(),
  ) {}

  static is(value: unknown): value is ApprovalGrant {
    return value instanceof ApprovalGrant;
  }
}

export interface ApiWorkbenchDeps {
  state: ApiWorkbenchState;
  /** 默认环境 */
  env?: TestEnvironment;
  /** 本机凭据（引用 → 真值） */
  secrets?: Record<string, string>;
  /** 人工确认通道；缺省时生产环境动作一律拒绝 */
  approval?: ApprovalRequester;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function endpointsPreview(endpoints: ApiEndpoint[]): string {
  return endpoints
    .slice(0, 20)
    .map((e) => `${e.id}${e.secured ? '（需鉴权）' : ''}${e.summary ? ` · ${e.summary}` : ''}`)
    .join('\n');
}

export function createApiTools(deps: ApiWorkbenchDeps): ToolDef[] {
  const { state } = deps;

  const importOpenapi: ToolDef = {
    name: 'import_openapi',
    description:
      '导入接口定义（OpenAPI 3.x / Swagger 2.0 的 JSON），解析成接口清单。参数：spec（JSON 对象或字符串）或 url。',
    parameters: {
      type: 'object',
      properties: {
        spec: { type: 'object', description: 'OpenAPI 文档对象' },
        specText: { type: 'string', description: 'OpenAPI 文档的 JSON 文本' },
        url: { type: 'string', description: 'OpenAPI 文档地址' },
      },
    },
    risk: 'low',
    handler: async (args) => {
      const a = args as { spec?: unknown; specText?: unknown; url?: unknown };
      let doc: unknown = a.spec;
      if (typeof a.specText === 'string') {
        try {
          doc = JSON.parse(a.specText);
        } catch (err) {
          throw new Error(`接口定义不是合法 JSON：${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (doc === undefined && typeof a.url === 'string') {
        const res = await (deps.fetchImpl ?? fetch)(a.url);
        if (!res.ok) throw new Error(`拉取接口定义失败：HTTP ${res.status}`);
        doc = await res.json();
      }
      if (doc === undefined) throw new Error('需要提供 spec / specText / url 之一');

      const endpoints = parseOpenApi(doc);
      if (endpoints.length === 0) throw new Error('接口定义里没有解析出任何接口');
      loadSpec(state, endpoints, typeof a.url === 'string' ? a.url : '内联定义');
      return [
        `已导入 ${endpoints.length} 个接口（来源：${state.specSource}）`,
        `需鉴权的接口：${endpoints.filter((e) => e.secured).length} 个`,
        '',
        endpointsPreview(endpoints),
      ].join('\n');
    },
  };

  const listEndpoints: ToolDef = {
    name: 'list_endpoints',
    description: '列出已导入的接口清单。',
    parameters: { type: 'object', properties: {} },
    risk: 'low',
    handler: async () => {
      if (state.endpoints.length === 0) return '还没有导入接口定义（先调用 import_openapi）';
      return endpointsPreview(state.endpoints);
    },
  };

  const generateCasesTool: ToolDef = {
    name: 'generate_cases',
    description:
      '从接口定义生成用例（正常 / 边界 / 错误 / 鉴权失败 / 幂等重放五类）。参数：endpointId（可选，只生成某个接口的用例）。',
    parameters: {
      type: 'object',
      properties: { endpointId: { type: 'string' } },
    },
    risk: 'low',
    handler: async (args) => {
      const { endpointId } = args as { endpointId?: string };
      if (state.endpoints.length === 0) throw new Error('还没有接口定义，先调用 import_openapi');
      const targets = endpointId
        ? state.endpoints.filter((e) => e.id === endpointId)
        : state.endpoints;
      if (targets.length === 0) throw new Error(`没有找到接口 ${String(endpointId)}`);
      const cases = generateCases(targets);
      setCases(state, cases);
      const byCategory = new Map<string, number>();
      for (const c of cases) byCategory.set(c.category, (byCategory.get(c.category) ?? 0) + 1);
      const breakdown = [...byCategory.entries()].map(([k, v]) => `${k} ${v}`).join('，');
      const preview = cases
        .slice(0, 5)
        .map((c) => `- [${c.category}] ${c.title}`)
        .join('\n');
      return [`已生成 ${cases.length} 条用例（${breakdown}）`, '', preview].join('\n');
    },
  };

  const runCasesTool: ToolDef = {
    name: 'run_cases',
    description:
      '执行用例并按断言判定，产出报告。参数：baseUrl（必填）、env（dev/staging/prod，默认 dev）、caseIds（可选，只跑指定用例）。',
    parameters: {
      type: 'object',
      properties: {
        baseUrl: { type: 'string' },
        env: { type: 'string', enum: ['dev', 'staging', 'prod'] },
        caseIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['baseUrl'],
    },
    risk: 'low',
    handler: async (args) => {
      const a = args as {
        baseUrl?: string;
        env?: string;
        caseIds?: string[];
        /** 工作台内部的人工批准凭据（模型不传，见 ApprovalGrant） */
        approvalGrant?: unknown;
      };
      if (!a.baseUrl) throw new Error('需要 baseUrl');
      if (state.cases.length === 0) throw new Error('还没有用例，先调用 generate_cases');

      const envName = (a.env ?? state.targetEnv ?? 'dev') as 'dev' | 'staging' | 'prod';
      const preset = ENV_PRESETS[envName];
      if (!preset) throw new Error(`未知环境 ${envName}`);

      // 红线：生产环境的请求必须经人工确认，没有自动通道。
      // approvalGrant 是工作台内部（人工批准后重跑）带来的凭据，
      // **故意不写进 parameters**——模型不该知道它的存在。
      if (preset.requiresApproval) {
        if (!ApprovalGrant.is(a.approvalGrant)) {
          if (!deps.approval) {
            throw new Error(
              `目标环境 ${envName} 需要人工确认后才能发请求，但当前没有确认通道；已拒绝执行`,
            );
          }
          const decision = await deps.approval.request({
            action: '向生产环境发送测试请求',
            // target 与编排面**完全一致**：同一个目标就是同一个字符串，
            // 否则人批了 A、机器去查 B，永远对不上。
            target: a.baseUrl,
            detail: `生产环境请求可能产生真实副作用，必须人工确认（${state.cases.length} 条用例）`,
          });
          if (decision !== 'approved') {
            throw new Error('生产环境请求未获批准，已拒绝执行');
          }
        }
      }

      const cases = a.caseIds?.length
        ? state.cases.filter((c) => (a.caseIds ?? []).includes(c.id))
        : state.cases;
      if (cases.length === 0) throw new Error('没有匹配的用例');

      const env: TestEnvironment = {
        name: envName,
        baseUrl: a.baseUrl,
        headers: deps.env?.headers ?? {},
        requiresApproval: preset.requiresApproval,
      };

      const report = await runCases(cases, {
        baseUrl: a.baseUrl,
        env,
        secrets: deps.secrets ?? {},
        fetchImpl: deps.fetchImpl,
        timeoutMs: deps.timeoutMs,
        approved: true,
      });
      setReport(state, report);
      state.baseUrl = a.baseUrl;
      state.targetEnv = envName;

      const { counts } = attributeReport(report);
      return [
        `执行完成：${summarizeReport(report)}`,
        `耗时 ${report.durationMs}ms，覆盖 ${report.endpointCount} 个接口`,
        `归因：${summarizeAttribution(counts)}`,
        '',
        ...report.results
          .filter((r) => r.outcome !== 'passed')
          .slice(0, 10)
          .map((r) => `- ${r.outcome === 'errored' ? '执行失败' : '断言失败'} ${r.title} · ${r.responseSummary}`),
      ].join('\n');
    },
  };

  const reportTool: ToolDef = {
    name: 'get_report',
    description: '查看最近一次执行的报告（通过率、失败明细、归因）。',
    parameters: { type: 'object', properties: {} },
    risk: 'low',
    handler: async () => {
      if (!state.report) return '还没有执行过用例（先调用 run_cases）';
      const report = state.report;
      const { attributions, counts } = attributeReport(report);
      return [
        `报告 ${report.runId}：${summarizeReport(report)}`,
        `归因：${summarizeAttribution(counts)}`,
        '',
        ...attributions
          .slice(0, 10)
          .map((a) => `- [${a.kind}/${a.confidence}] ${a.title} · ${a.reason}`),
      ].join('\n');
    },
  };

  return [importOpenapi, listEndpoints, generateCasesTool, runCasesTool, reportTool];
}