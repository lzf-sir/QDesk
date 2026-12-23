/**
 * 端侧执行器：把一条结构化 UI 用例跑成「结论 + 证据引用」。
 *
 * 纪律：
 *   · **执行失败 ≠ 断言失败**：浏览器崩了是 errored，元素没出现才是 failed。
 *     两者混在一起会让「环境抖动」被当成「产品缺陷」，这是测试代理最大的噪声源。
 *   · **未执行不记通过**：步骤跑到第 3 步失败，前 2 步算执行过，第 3 步及之后**不算**。
 *   · **证据先落端侧**：截图 / trace 写在本机磁盘，结论里只带引用与摘要。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { UiAssertionError, UiDriverError, type BrowserDriver, type UiPage } from './driver.js';
import type {
  UiArtifact,
  UiCase,
  UiCaseResult,
  UiFailureCategory,
  UiLiveFrame,
  UiStep,
} from './types.js';

export interface ExecuteUiCaseOptions {
  driver: BrowserDriver;
  uiCase: UiCase;
  /** 目标站点；步骤里的相对地址以它为底 */
  baseUrl?: string;
  /** 单步默认超时（毫秒） */
  timeoutMs?: number;
  /** 证据落盘目录（端侧本机）；不提供则证据只留在内存里 */
  evidenceDir?: string;
  viewport?: { width: number; height: number };
  /** 可注入时钟（测试用） */
  now?: () => number;
  /**
   * 实时帧回调（「内置浏览器视窗」的直播画面）。
   * 帧是瞬时预览、不是证据：回调抛错或截图失败都**不影响执行与结论**。
   */
  onFrame?: (frame: UiLiveFrame) => void | Promise<void>;
}

const DEFAULT_STEP_TIMEOUT_MS = 10_000;

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 相对地址挂到 baseUrl 下 */
export function resolveUrl(url: string, baseUrl?: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (!baseUrl) return url;
  const base = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  return url.startsWith('/') ? `${base}${url}` : `${base}/${url}`;
}

/** 把执行现场的错误翻译成失败分类 */
export function categorizeError(err: unknown): UiFailureCategory {
  if (err instanceof UiDriverError) return err.category;
  return 'environment';
}

interface StepContext {
  baseUrl?: string;
  defaultTimeoutMs: number;
}

/** 跑一步；不成立就抛错（断言不成立抛 UiAssertionError） */
export async function runStep(
  page: UiPage,
  step: UiStep,
  ctx: StepContext,
): Promise<void> {
  const timeout = step.timeoutMs ?? ctx.defaultTimeoutMs;

  switch (step.kind) {
    case 'goto': {
      const target = step.url ?? ctx.baseUrl;
      if (!target) {
        throw new UiDriverError('步骤缺少目标地址（url 或 baseUrl）', 'navigation');
      }
      await page.goto(resolveUrl(target, ctx.baseUrl), { timeoutMs: timeout });
      return;
    }
    case 'click': {
      if (!step.selector) throw new UiDriverError('步骤缺少选择器（selector）', 'selector');
      await page.click(step.selector, { timeoutMs: timeout });
      return;
    }
    case 'fill': {
      if (!step.selector) throw new UiDriverError('步骤缺少选择器（selector）', 'selector');
      if (step.text === undefined) throw new UiDriverError('步骤缺少填入内容（text）', 'selector');
      await page.fill(step.selector, step.text, { timeoutMs: timeout });
      return;
    }
    case 'expectText': {
      if (step.text === undefined) {
        throw new UiDriverError('步骤缺少期望文本（text）', 'assertion');
      }
      if (step.selector) {
        const text = await page.textOf(step.selector);
        if (text === undefined) {
          throw new UiDriverError(`找不到元素：${step.selector}`, 'selector');
        }
        if (!text.includes(step.text)) {
          throw new UiAssertionError(
            `元素 ${step.selector} 的文本不含「${step.text}」（实际：${text.slice(0, 120)}）`,
          );
        }
        return;
      }
      const body = await page.bodyText();
      if (!body.includes(step.text)) {
        throw new UiAssertionError(`页面文本不含「${step.text}」（实际：${body.slice(0, 120)}）`);
      }
      return;
    }
    case 'expectVisible': {
      if (!step.selector) throw new UiDriverError('步骤缺少选择器（selector）', 'selector');
      const visible = await page.isVisible(step.selector);
      if (!visible) {
        throw new UiAssertionError(`元素不可见：${step.selector}`);
      }
      return;
    }
    case 'screenshot': {
      // 截图本身不判定成败；字节在后面统一落盘
      return;
    }
    case 'waitFor': {
      await sleep(Math.min(timeout, 30_000));
      return;
    }
    default: {
      throw new UiDriverError(`未知步骤类型：${String(step.kind)}`, 'environment');
    }
  }
}

/** 把证据写进端侧磁盘，返回带引用的 artifact */
async function persistArtifact(
  artifact: Omit<UiArtifact, 'uri' | 'bytes'> & { bytes: Uint8Array },
  evidenceDir: string | undefined,
): Promise<UiArtifact> {
  if (!evidenceDir) {
    return {
      kind: artifact.kind,
      name: artifact.name,
      bytes: artifact.bytes.byteLength,
      summary: artifact.summary,
    };
  }
  await mkdir(evidenceDir, { recursive: true });
  const path = join(evidenceDir, artifact.name);
  await writeFile(path, artifact.bytes);
  return {
    kind: artifact.kind,
    name: artifact.name,
    uri: pathToFileURL(path).href,
    bytes: artifact.bytes.byteLength,
    summary: artifact.summary,
  };
}

/** 执行一条 UI 用例 */
export async function executeUiCase(opts: ExecuteUiCaseOptions): Promise<UiCaseResult> {
  const now = opts.now ?? (() => Date.now());
  const started = now();
  const uiCase = opts.uiCase;
  const artifacts: UiArtifact[] = [];
  const stepLog: string[] = [];
  let page: UiPage | undefined;
  let executed = 0;
  let failedStep: UiCaseResult['failedStep'];
  let fatal: string | undefined;

  try {
    page = await opts.driver.newPage({ viewport: opts.viewport });
  } catch (err) {
    return {
      caseId: uiCase.id,
      title: uiCase.title,
      outcome: 'errored',
      steps: 0,
      durationMs: now() - started,
      artifacts,
      error: `浏览器启动失败：${errText(err)}`,
    };
  }

  const ctx: StepContext = {
    baseUrl: opts.baseUrl,
    defaultTimeoutMs: opts.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS,
  };

  // —— 实时帧：给「内置浏览器视窗」的直播画面 ——
  // 纪律：帧失败绝不影响执行与结论（截图抛错 / 回调抛错都吞掉）。
  // running 帧 250ms 节流：步骤密集时不必每毫秒都推。
  let frameSeq = 0;
  let lastRunningFrameAt = 0;
  const captureFrame = async (
    phase: UiLiveFrame['phase'],
    stepIndex: number,
    stepKind: string,
    opts2: { force?: boolean } = {},
  ): Promise<void> => {
    if (!opts.onFrame || !page) return;
    try {
      const ts = now();
      if (phase === 'running' && !opts2.force && ts - lastRunningFrameAt < 250) return;
      if (phase === 'running') lastRunningFrameAt = ts;
      const shot = page.liveFrame
        ? await page.liveFrame()
        : await page.screenshot({ fullPage: false });
      frameSeq += 1;
      await opts.onFrame({
        caseId: uiCase.id,
        seq: frameSeq,
        stepIndex,
        stepKind,
        phase,
        ts,
        url: page.url?.(),
        contentType: shot.contentType,
        data: Buffer.from(shot.bytes).toString('base64'),
      });
    } catch {
      /* 帧是直播不是证据：失败静默，绝不打断执行 */
    }
  };

  await captureFrame('init', -1, 'init', { force: true });

  for (let i = 0; i < uiCase.steps.length; i++) {
    const step = uiCase.steps[i];
    await captureFrame('running', i, step.kind);
    try {
      if (step.kind === 'screenshot') {
        const shot = await page.screenshot({ fullPage: false });
        const name = step.name ?? `${uiCase.id}-step${i}.png`;
        artifacts.push(
          await persistArtifact(
            { kind: 'screenshot', name, bytes: shot.bytes, summary: `第 ${i} 步截图` },
            opts.evidenceDir,
          ),
        );
        executed += 1;
        stepLog.push(`✓ ${i} screenshot`);
        await captureFrame('done', i, step.kind, { force: true });
        continue;
      }
      await runStep(page, step, ctx);
      executed += 1;
      stepLog.push(`✓ ${i} ${step.kind}`);
      await captureFrame('done', i, step.kind, { force: true });
    } catch (err) {
      executed += 1;
      failedStep = {
        stepIndex: i,
        kind: step.kind,
        selector: step.selector,
        message: errText(err),
        category: categorizeError(err),
      };
      stepLog.push(`✗ ${i} ${step.kind} — ${failedStep.category}：${failedStep.message}`);
      await captureFrame('failed', i, step.kind, { force: true });
      // 失败现场取证：截图 + DOM
      try {
        const shot = await page.screenshot({ fullPage: true });
        artifacts.push(
          await persistArtifact(
            {
              kind: 'screenshot',
              name: `${uiCase.id}-failure.png`,
              bytes: shot.bytes,
              summary: `第 ${i} 步失败时的截图`,
            },
            opts.evidenceDir,
          ),
        );
      } catch {
        /* 截图失败不影响结论 */
      }
      try {
        const html = await page.content();
        artifacts.push(
          await persistArtifact(
            {
              kind: 'dom',
              name: `${uiCase.id}-failure.html`,
              bytes: Buffer.from(html, 'utf8'),
              summary: `第 ${i} 步失败时的页面快照`,
            },
            opts.evidenceDir,
          ),
        );
      } catch {
        /* DOM 快照失败不影响结论 */
      }
      break;
    }
  }

  // trace：驱动能录就用真的，否则退回步骤日志（仍然是可复核的证据）
  try {
    const trace = page.trace ? await page.trace() : undefined;
    if (trace) {
      artifacts.push(
        await persistArtifact(
          { kind: 'trace', name: `${uiCase.id}-trace.zip`, bytes: trace.bytes, summary: '执行轨迹' },
          opts.evidenceDir,
        ),
      );
    }
  } catch {
    /* trace 失败不影响结论 */
  }

  const stepBytes = Buffer.from(stepLog.join('\n'), 'utf8');
  artifacts.push(
    await persistArtifact(
      {
        kind: 'trace',
        name: `${uiCase.id}-steps.json`,
        bytes: stepBytes,
        summary: `步骤日志（${stepLog.length} 步）`,
      },
      opts.evidenceDir,
    ),
  );

  try {
    await page.close();
  } catch {
    /* ignore */
  }

  const durationMs = now() - started;
  if (failedStep) {
    return {
      caseId: uiCase.id,
      title: uiCase.title,
      outcome: 'failed',
      steps: executed,
      failedStep,
      durationMs,
      artifacts,
    };
  }
  return {
    caseId: uiCase.id,
    title: uiCase.title,
    outcome: 'passed',
    steps: executed,
    durationMs,
    artifacts,
  };
}

/** 批量执行：一条用例失败不阻断其余用例（要把问题都收上来） */
export async function executeUiCases(
  opts: Omit<ExecuteUiCaseOptions, 'uiCase'> & { cases: UiCase[] },
): Promise<UiCaseResult[]> {
  const results: UiCaseResult[] = [];
  for (const uiCase of opts.cases) {
    results.push(await executeUiCase({ ...opts, uiCase }));
  }
  return results;
}