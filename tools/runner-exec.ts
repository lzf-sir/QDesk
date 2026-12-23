/**
 * 端侧任务的执行实现（守护进程与演示脚本共用）。
 *
 * 单独抽出来是为了让「守护进程跑的东西」与「演示里跑的东西」是**同一份代码**——
 * 否则演示跑通的东西不等于线上跑通的东西。
 *
 * 三种任务类型：
 *   playwright → 结构化 UI 用例（真浏览器 / 模拟驱动）；只有 spec.suite 时退回 npx playwright test
 *   http       → 一次 GET，凭据只在本机解析
 *   shell      → 默认拒绝（守护进程不接受任意命令）
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { RunnerTask, RunnerTaskResult } from '@qdesk/state';
import {
  createMockDriver,
  createPlaywrightDriver,
  executeUiCases,
  type BrowserDriver,
  type MockPageSpec,
  type UiCase,
  type UiLiveFrame,
} from '@qdesk/ui-automation';

export interface RunnerExecOptions {
  /** 工作目录（跑 npx playwright test 的地方） */
  workdir: string;
  /** 证据落盘目录 */
  evidenceDir: string;
  /** 浏览器驱动：playwright（默认，真实浏览器）| mock（模拟，仅离线自测/演示） */
  driver?: 'playwright' | 'mock';
  /** 无头模式（默认无头；本机调试可关） */
  headless?: boolean;
  /**
   * 模拟驱动的页面模型文件（本地 JSON）。
   *
   * ⚠️ **必须来自端侧本地配置**，不能来自任务负载——
   * 否则一个 CI 负载就能把端侧的浏览器换成模拟器，伪造出「通过」。
   * 任务负载只能决定「跑什么」，不能决定「用什么跑」。
   */
  mockPagesFile?: string;
  /**
   * 实时帧回调（「内置浏览器视窗」的直播画面）。
   * 帧是瞬时预览不是证据：回调抛错不影响执行与结论。
   */
  onFrame?: (taskId: string, frame: UiLiveFrame) => void | Promise<void>;
}

/** 把 {{env.X}} 引用换成本机的真实值——只在内存里，不回传 */
export function resolveRefs(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const m = /^\{\{env\.([A-Za-z_][A-Za-z0-9_]*)\}\}$/.exec(value);
    out[key] = m ? (process.env[m[1]] ?? '') : value;
  }
  return out;
}

/**
 * 递归替换负载里的 {{env.X}} 引用。
 *
 * 为什么要递归：UI 用例的 fill 值、baseUrl 都可能是凭据引用，
 * 替换只发生在端侧内存里，明文不进任务库、不进回报。
 */
export function resolveEnvRefs<T>(value: T, env: Record<string, string>): T {
  if (typeof value === 'string') {
    return value.replace(/\{\{env\.([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (_, name: string) =>
      env[name] ?? process.env[name] ?? '',
    ) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((v) => resolveEnvRefs(v, env)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = resolveEnvRefs(v, env);
    }
    return out as unknown as T;
  }
  return value;
}

function runCommand(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd,
      shell: false,
      env: { ...process.env, CI: '1' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => {
      stdout += String(d);
    });
    child.stderr?.on('data', (d) => {
      stderr += String(d);
    });
    const timer = setTimeout(() => {
      child.kill();
      resolvePromise({ code: 124, stdout, stderr: `${stderr}\n[超时 ${timeoutMs}ms]` });
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ code: code ?? 0, stdout, stderr });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolvePromise({ code: 127, stdout, stderr: `${stderr}\n${err.message}` });
    });
  });
}

/** 按模式准备浏览器驱动；不可用就如实报错，不悄悄降级 */
async function createDriver(
  mode: 'playwright' | 'mock',
  headless: boolean,
  mockPagesFile?: string,
): Promise<BrowserDriver> {
  if (mode === 'mock') {
    if (!mockPagesFile) {
      throw new Error(
        '模拟驱动需要本地的页面模型文件（QDESK_RUNNER_MOCK_PAGES）——' +
          '页面模型只能来自端侧本地配置，不能来自任务负载',
      );
    }
    let raw: string;
    try {
      raw = await readFile(mockPagesFile, 'utf8');
    } catch (err) {
      throw new Error(
        `读不到页面模型文件 ${mockPagesFile}：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    let pages: MockPageSpec[];
    try {
      pages = JSON.parse(raw) as MockPageSpec[];
    } catch (err) {
      throw new Error(
        `页面模型不是合法 JSON：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!Array.isArray(pages) || pages.length === 0) {
      throw new Error('页面模型为空：没有页面就没法模拟');
    }
    return createMockDriver(pages);
  }
  return createPlaywrightDriver({ headless });
}

/** 结构化 UI 用例的执行（真实浏览器 / 模拟驱动） */
export async function executeUiTask(
  task: RunnerTask,
  opts: RunnerExecOptions,
): Promise<RunnerTaskResult> {
  const mode = opts.driver ?? 'playwright';
  const env = resolveRefs(task.env ?? {});
  const spec = resolveEnvRefs(task.spec, env) as Record<string, unknown>;
  const cases = Array.isArray(spec.cases) ? (spec.cases as UiCase[]) : [];

  if (cases.length === 0) {
    return { status: 'error', summary: '任务没有结构化 UI 用例（cases 为空）' };
  }

  let driver: BrowserDriver;
  try {
    driver = await createDriver(mode, opts.headless ?? true, opts.mockPagesFile);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      status: 'error',
      summary: `浏览器驱动不可用：${message}`,
      meta: { driver: mode, real: false, available: false },
    };
  }

  try {
    const results = await executeUiCases({
      driver,
      cases,
      baseUrl: typeof spec.baseUrl === 'string' ? spec.baseUrl : undefined,
      evidenceDir: typeof spec.evidenceDir === 'string' ? spec.evidenceDir : opts.evidenceDir,
      viewport: (spec.viewport as { width: number; height: number }) ?? undefined,
      timeoutMs: task.timeoutMs || 300_000,
      onFrame: opts.onFrame
        ? (frame) => opts.onFrame!(task.id, frame)
        : undefined,
    });

    const failed = results.filter((r) => r.outcome !== 'passed');
    const artifacts = results.flatMap((r) => r.artifacts);
    const facts = results.map((r) => ({
      statement:
        `用例 ${r.caseId}：${r.outcome}` +
        (r.failedStep
          ? `（第 ${r.failedStep.stepIndex} 步 ${r.failedStep.category}：${r.failedStep.message}）`
          : ''),
      source: `ui-case:${r.caseId}`,
    }));
    const real = driver.real;
    const summary =
      failed.length === 0
        ? `${results.length} 条 UI 用例全部通过`
        : `${results.length - failed.length}/${results.length} 条 UI 用例通过：` +
          failed.map((r) => `${r.caseId}(${r.failedStep?.category ?? r.outcome})`).join('、');

    return {
      status: failed.length === 0 ? 'ok' : 'error',
      // 模拟执行不算通过：结论降级成 inconclusive，由服务端如实呈现
      outcome: failed.length === 0 ? (real ? 'passed' : 'inconclusive') : 'failed',
      summary: real ? summary : `（模拟执行）${summary}`,
      artifacts,
      facts,
      meta: { driver: driver.name, real, cases: results.length },
    };
  } catch (err) {
    return {
      status: 'error',
      summary: `UI 执行异常：${err instanceof Error ? err.message : String(err)}`,
      meta: { driver: driver.name, real: driver.real },
    };
  } finally {
    await driver.close();
  }
}

/** 造一个任务执行器（守护进程与演示脚本共用） */
export function createRunnerExecutor(opts: RunnerExecOptions): (
  task: RunnerTask,
) => Promise<RunnerTaskResult> {
  const workdir = resolve(opts.workdir);

  return async function execute(task: RunnerTask): Promise<RunnerTaskResult> {
    if (task.kind === 'playwright') {
      // 结构化用例走 UI 自动化执行器；只有 spec.suite 时才退回 npx playwright test
      const hasCases = Array.isArray(task.spec.cases) && task.spec.cases.length > 0;
      if (hasCases) return executeUiTask(task, opts);

      const spec = typeof task.spec.spec === 'string' ? task.spec.spec : undefined;
      const args = ['playwright', 'test', '--reporter=line'];
      if (spec) args.push(spec);
      const out = await runCommand('npx', args, workdir, task.timeoutMs || 600_000);
      const artifacts = [
        ...(out.stdout.match(/trace\.zip|trace\.path\S*/g) ?? []),
        ...(out.stdout.match(/[\w./-]+\.(png|webm|zip)/g) ?? []),
      ].map((raw) => ({ kind: raw.endsWith('.zip') ? 'trace' : 'artifact', name: raw }));
      return {
        status: out.code === 0 ? 'ok' : 'error',
        outcome: out.code === 0 ? 'passed' : 'failed',
        summary:
          out.code === 0
            ? 'Playwright 执行通过'
            : `Playwright 执行失败（退出码 ${out.code}）\n${out.stdout.slice(-800)}`,
        artifacts,
        meta: { driver: 'playwright-cli', real: true },
      };
    }

    if (task.kind === 'http') {
      const url = typeof task.spec.url === 'string' ? task.spec.url : '';
      if (!url) return { status: 'error', summary: '任务缺少 url' };
      const env = resolveRefs(task.env ?? {});
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(env)) headers[key] = value;
      try {
        const res = await fetch(url, { headers, method: 'GET' });
        const body = await res.text();
        return {
          status: res.ok ? 'ok' : 'error',
          outcome: res.ok ? 'passed' : 'failed',
          summary: `HTTP ${res.status} · ${body.slice(0, 400)}`,
          facts: [{ statement: `HTTP ${res.status}`, source: url }],
        };
      } catch (err) {
        return { status: 'error', summary: err instanceof Error ? err.message : String(err) };
      }
    }

    // shell 类型默认不执行：守护进程不接受任意命令
    return { status: 'error', summary: '该守护进程未启用 shell 类型任务（安全默认）' };
  };
}