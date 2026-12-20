/**
 * QDesk 端侧执行守护进程（参考实现）。
 *
 * 跑在**用户自己的机器**上：负责执行重环境任务（Playwright 回归、内网接口调用），
 * 把结论与证据回传服务端。服务端只管调度，不管环境——这就是「计算↔环境分离」。
 *
 * 用法：
 *   QDESK_RUNNER_ID=my-laptop \
 *   QDESK_RUNNER_CAPABILITIES=playwright,http \
 *   QDESK_RUNNER_WORKDIR=./apps/ui-automation \
 *   pnpm daemon
 *
 * 环境变量：
 *   QDESK_API_BASE            服务端地址，默认 http://127.0.0.1:3000
 *   QDESK_RUNNER_ID          本机标识，默认取 hostname
 *   QDESK_RUNNER_CAPABILITIES 能力列表，默认 playwright
 *   QDESK_RUNNER_WORKDIR     工作目录（跑测试的地方），默认当前目录
 *
 * 安全纪律：
 *   · 只执行**白名单内的任务类型**，不接受任意 shell 命令；
 *   · 凭据只在本机解析（env 里的 {{env.X}} 引用），**明文不回传**；
 *   · 执行失败如实上报，不伪装成通过。
 */
import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { RunnerDaemon, type RunnerTask, type RunnerTaskKind, type RunnerTaskResult } from '@qdesk/state';

const apiBase = process.env.QDESK_API_BASE ?? 'http://127.0.0.1:3000';
const runnerId = process.env.QDESK_RUNNER_ID ?? hostname();
const workdir = resolve(process.env.QDESK_RUNNER_WORKDIR ?? process.cwd());
const capabilities = (process.env.QDESK_RUNNER_CAPABILITIES ?? 'playwright')
  .split(',')
  .map((c) => c.trim())
  .filter((c): c is RunnerTaskKind => c === 'playwright' || c === 'http' || c === 'shell');

/** 把 {{env.X}} 引用换成本机的真实值——只在内存里，不回传 */
function resolveRefs(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const m = /^\{\{env\.([A-Za-z_][A-Za-z0-9_]*)\}\}$/.exec(value);
    out[key] = m ? (process.env[m[1]] ?? '') : value;
  }
  return out;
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

async function execute(task: RunnerTask): Promise<RunnerTaskResult> {
  if (task.kind === 'playwright') {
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
      summary:
        out.code === 0
          ? 'Playwright 执行通过'
          : `Playwright 执行失败（退出码 ${out.code}）\n${out.stdout.slice(-800)}`,
      artifacts,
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
        summary: `HTTP ${res.status} · ${body.slice(0, 400)}`,
        facts: [{ statement: `HTTP ${res.status}`, source: url }],
      };
    } catch (err) {
      return { status: 'error', summary: err instanceof Error ? err.message : String(err) };
    }
  }

  // shell 类型默认不执行：守护进程不接受任意命令
  return { status: 'error', summary: '该守护进程未启用 shell 类型任务（安全默认）' };
}

const daemon = new RunnerDaemon({
  apiBase,
  runnerId,
  capabilities,
  capacity: Number(process.env.QDESK_RUNNER_CAPACITY ?? 1),
  execute,
});

console.log(
  `[qdesk-runner] runnerId=${runnerId} capabilities=${capabilities.join(',')} ` +
    `api=${apiBase} workdir=${workdir}`,
);

daemon.start();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    daemon.stop();
    process.exit(0);
  });
}