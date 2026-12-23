/**
 * QDesk 端侧执行守护进程（参考实现）。
 *
 * 跑在**用户自己的机器**上：负责执行重环境任务（Playwright 回归、内网接口调用），
 * 把结论与证据回传服务端。服务端只管调度，不管环境——这就是「计算↔环境分离」。
 *
 * 用法：
 *   QDESK_RUNNER_ID=my-laptop \
 *   QDESK_RUNNER_CAPABILITIES=playwright,http \
 *   pnpm daemon
 *
 * 环境变量：
 *   QDESK_API_BASE              服务端地址，默认 http://127.0.0.1:3000
 *   QDESK_RUNNER_ID             本机标识，默认取 hostname
 *   QDESK_RUNNER_CAPABILITIES   能力列表，默认 playwright
 *   QDESK_RUNNER_WORKDIR        工作目录（跑测试的地方），默认当前目录
 *   QDESK_RUNNER_DRIVER         浏览器驱动：playwright（默认，真实浏览器）| mock（模拟，仅离线自测）
 *   QDESK_RUNNER_EVIDENCE_DIR   证据落盘目录（截图/trace），默认 <workdir>/.qdesk-evidence
 *   QDESK_RUNNER_MOCK_PAGES     模拟驱动的页面模型文件（仅 driver=mock 时用，本地文件）
 *
 * 安全纪律：
 *   · 只执行**白名单内的任务类型**，不接受任意 shell 命令；
 *   · 凭据只在本机解析（env 里的 {{env.X}} 引用），**明文不回传**；
 *   · 执行失败如实上报，不伪装成通过；
 *   · 模拟驱动（mock）的结果**不能**当通过结论——它在 meta.driver 里标出来，
 *     服务端据此把结论降级成 inconclusive。
 */
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { RunnerDaemon, type RunnerTaskKind } from '@qdesk/state';
import { createRunnerExecutor } from './runner-exec.js';

const apiBase = process.env.QDESK_API_BASE ?? 'http://127.0.0.1:3000';
const runnerId = process.env.QDESK_RUNNER_ID ?? hostname();
const workdir = resolve(process.env.QDESK_RUNNER_WORKDIR ?? process.cwd());
const evidenceDir = resolve(
  process.env.QDESK_RUNNER_EVIDENCE_DIR ?? resolve(workdir, '.qdesk-evidence'),
);
const driver = (process.env.QDESK_RUNNER_DRIVER ?? 'playwright').toLowerCase() === 'mock'
  ? 'mock'
  : 'playwright';
const capabilities = (process.env.QDESK_RUNNER_CAPABILITIES ?? 'playwright')
  .split(',')
  .map((c) => c.trim())
  .filter((c): c is RunnerTaskKind => c === 'playwright' || c === 'http' || c === 'shell');

const execute = createRunnerExecutor({
  workdir,
  evidenceDir,
  driver,
  headless: process.env.QDESK_RUNNER_HEADFUL !== '1',
  // 模拟驱动的页面模型来自端侧本地文件（任务负载无权指定）
  mockPagesFile: process.env.QDESK_RUNNER_MOCK_PAGES,
  // 实时帧：推给服务端的内存 ring（「内置浏览器视窗」的直播画面）。
  // fire-and-forget——帧是预览不是证据，推失败不影响执行与回报。
  onFrame: (taskId, frame) => {
    void fetch(`${apiBase}/runner/tasks/${encodeURIComponent(taskId)}/frames`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(frame),
    }).catch(() => {
      /* 帧推送失败静默：直播断了不等于执行断了 */
    });
  },
});

const daemon = new RunnerDaemon({
  apiBase,
  runnerId,
  capabilities,
  capacity: Number(process.env.QDESK_RUNNER_CAPACITY ?? 1),
  execute,
});

console.log(
  `[qdesk-runner] runnerId=${runnerId} capabilities=${capabilities.join(',')} ` +
    `driver=${driver} api=${apiBase} workdir=${workdir} evidence=${evidenceDir}`,
);

daemon.start();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    daemon.stop();
    process.exit(0);
  });
}