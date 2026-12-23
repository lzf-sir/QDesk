/**
 * 浏览器驱动：一层薄抽象，让「执行语义」与「浏览器实现」分开。
 *
 * 两个实现：
 *   · Playwright 驱动 —— 真实浏览器（端侧需要装了 playwright 与浏览器内核）
 *   · 模拟驱动       —— 确定性页面模型（离线自测 / 演示用）
 *
 * 为什么要有这一层：Playwright 只装在**端侧**（服务端不跑浏览器），
 * 但「步骤语义」（goto → click → fill → expectText）必须只有一份实现，
 * 否则真实执行与离线自测会各走各的，最后「测试通过」只是自测通过。
 *
 * 诚实约束：模拟驱动的 `real=false`。它的结果**不能**当通过结论——
 * 这一点由 UI Worker 强制（见 worker.ts），不是靠调用方自觉。
 */
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UiFailureCategory } from './types.js';

/** 驱动抛出的错误：自带失败分类，归因只看它，不猜 */
export class UiDriverError extends Error {
  constructor(
    message: string,
    readonly category: UiFailureCategory,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'UiDriverError';
  }
}

/** 断言不成立（与「执行出错」是两回事） */
export class UiAssertionError extends UiDriverError {
  constructor(message: string) {
    super(message, 'assertion');
    this.name = 'UiAssertionError';
  }
}

/** 页面句柄：一次用例一个页面 */
export interface UiPage {
  goto(url: string, opts?: { timeoutMs?: number }): Promise<void>;
  click(selector: string, opts?: { timeoutMs?: number }): Promise<void>;
  fill(selector: string, value: string, opts?: { timeoutMs?: number }): Promise<void>;
  /** 元素可见文本；元素不存在返回 undefined */
  textOf(selector: string): Promise<string | undefined>;
  /** 元素是否可见；元素不存在视为 false */
  isVisible(selector: string): Promise<boolean>;
  /** 整页可见文本 */
  bodyText(): Promise<string>;
  /** 截图 */
  screenshot(opts?: { fullPage?: boolean }): Promise<{ bytes: Uint8Array; contentType: string }>;
  /** 当前页面 HTML（DOM 证据） */
  content(): Promise<string>;
  /** 当前页面地址（实时视窗的地址栏用；拿不到返回 undefined） */
  url?(): string | undefined;
  /**
   * 实时帧（「内置浏览器视窗」的直播画面）。
   * 与 screenshot 分开：证据截图要全保真，实时帧要小而快（JPEG 低质量 / SVG 占位）。
   * 不实现则执行器退回用 screenshot。
   */
  liveFrame?(): Promise<{ bytes: Uint8Array; contentType: string }>;
  /** 结束录制并吐出 trace 证据（可选实现） */
  trace?(): Promise<{ bytes: Uint8Array; name: string } | undefined>;
  close(): Promise<void>;
}

export interface BrowserDriver {
  /** 驱动名：'playwright' / 'mock' / … */
  readonly name: string;
  /** 是否真实浏览器。false ⇒ 结论只能算「模拟」 */
  readonly real: boolean;
  newPage(opts?: { viewport?: { width: number; height: number } }): Promise<UiPage>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Playwright 驱动（真实浏览器）
// ---------------------------------------------------------------------------

/** Playwright 的最小可用面：只声明我们真正用到的方法 */
interface PwLocator {
  first(): PwLocator;
  textContent(opts?: unknown): Promise<string | null>;
  innerText(): Promise<string>;
  isVisible(): Promise<boolean>;
  fill(value: string, opts?: unknown): Promise<void>;
  click(opts?: unknown): Promise<void>;
}
interface PwPage {
  /** 当前地址（Playwright 的 page.url 只读属性） */
  readonly url: string;
  goto(url: string, opts?: unknown): Promise<unknown>;
  locator(selector: string): PwLocator;
  content(): Promise<string>;
  screenshot(opts?: unknown): Promise<Buffer>;
}
interface PwContext {
  newPage(): Promise<PwPage>;
  tracing?: { start(opts: unknown): Promise<void>; stop(opts: unknown): Promise<void> };
  close(): Promise<void>;
}
interface PwBrowser {
  newContext(opts: unknown): Promise<PwContext>;
  close(): Promise<void>;
}
interface PwModule {
  chromium?: { launch(opts: unknown): Promise<PwBrowser> };
  firefox?: { launch(opts: unknown): Promise<PwBrowser> };
  webkit?: { launch(opts: unknown): Promise<PwBrowser> };
}

/**
 * 动态 import 的小工具。
 *
 * 为什么不用 `import('playwright')`：那会让 playwright 变成**硬依赖**——
 * 服务端装不上、类型编译不过、CI 失败。而 QDesk 的浏览器只在端侧跑，
 * 服务端只需要「知道怎么下任务」。于是这里用运行时动态加载：
 * 端侧装了就能用，没装就**如实报错**（提示怎么装），绝不静默假装跑过。
 */
const dynamicImport = new Function('specifier', 'return import(specifier);') as (
  specifier: string,
) => Promise<unknown>;

export interface PlaywrightDriverOptions {
  /** 浏览器类型 */
  browser?: 'chromium' | 'firefox' | 'webkit';
  /** 是否无头（默认无头；本机调试可关） */
  headless?: boolean;
  /** 录制 trace（用于取证） */
  recordTrace?: boolean;
}

function errText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 把 Playwright 的错误形状翻译成我们的失败分类 */
export function classifyPlaywrightError(err: unknown): UiFailureCategory {
  const text = errText(err).toLowerCase();
  if (text.includes('timeout') || text.includes('exceeded')) return 'timeout';
  if (text.includes('waiting for locator') || text.includes('no element matches')) {
    return 'selector';
  }
  if (text.includes('net::err_')) return 'environment';
  if (
    text.includes('has been closed') ||
    text.includes('crashed') ||
    text.includes('target closed')
  ) {
    return 'environment';
  }
  // 兜底归环境：认不出来时**不**去猜「产品缺陷」——
  // 把环境问题误报成缺陷，比报不出原因更糟。
  return 'environment';
}

/** 创建 Playwright 驱动（真实浏览器） */
export async function createPlaywrightDriver(
  opts: PlaywrightDriverOptions = {},
): Promise<BrowserDriver> {
  let mod: unknown;
  try {
    mod = await dynamicImport('playwright');
  } catch (err) {
    throw new Error(
      '端侧未安装 Playwright，无法执行真实浏览器用例。' +
        '请在端侧执行：npm i -D playwright && npx playwright install chromium' +
        `（原始错误：${errText(err)}）`,
    );
  }
  const pw = mod as PwModule;
  const type = opts.browser ?? 'chromium';
  const launcher = pw[type];
  if (!launcher) throw new Error(`Playwright 不支持浏览器类型 ${type}`);

  let browser: PwBrowser;
  try {
    browser = await launcher.launch({ headless: opts.headless ?? true });
  } catch (err) {
    throw new Error(
      `启动 ${type} 失败：${errText(err)}。` +
        '若提示缺少浏览器内核，请执行：npx playwright install ' + type,
    );
  }

  const recordTrace = opts.recordTrace ?? true;

  return {
    name: 'playwright',
    real: true,
    async newPage(pageOpts) {
      const context = await browser.newContext({
        viewport: pageOpts?.viewport ?? { width: 1280, height: 800 },
      });
      if (recordTrace && context.tracing) {
        try {
          await context.tracing.start({ screenshots: true, snapshots: true });
        } catch {
          /* 录制失败不影响执行 */
        }
      }
      const page = await context.newPage();

      const wrap = (fn: () => Promise<void>): Promise<void> =>
        fn().catch((err) => {
          throw new UiDriverError(errText(err), classifyPlaywrightError(err), err);
        });

      const uiPage: UiPage = {
        async goto(url, o) {
          try {
            await page.goto(url, { timeout: o?.timeoutMs ?? 30_000, waitUntil: 'domcontentloaded' });
          } catch (err) {
            // 页面打不开：地址不通 / 域名解析失败 —— 归到 navigation
            throw new UiDriverError(
              `打开页面失败：${url}（${errText(err)}）`,
              'navigation',
              err,
            );
          }
        },
        async click(selector, o) {
          await wrap(async () => {
            await page.locator(selector).first().click({ timeout: o?.timeoutMs ?? 10_000 });
          });
        },
        async fill(selector, value, o) {
          await wrap(async () => {
            await page.locator(selector).first().fill(value, { timeout: o?.timeoutMs ?? 10_000 });
          });
        },
        async textOf(selector) {
          try {
            const text = await page.locator(selector).first().textContent({ timeout: 5_000 });
            return text ?? undefined;
          } catch {
            return undefined;
          }
        },
        async isVisible(selector) {
          try {
            return await page.locator(selector).first().isVisible();
          } catch {
            return false;
          }
        },
        async bodyText() {
          try {
            return await page.locator('body').first().innerText();
          } catch {
            return '';
          }
        },
        async screenshot(o) {
          const bytes = await page.screenshot({ fullPage: o?.fullPage ?? false });
          return { bytes, contentType: 'image/png' };
        },
        url() {
          return page.url;
        },
        async liveFrame() {
          // 实时帧用低质量 JPEG：比 PNG 小一个量级，帧流才扛得住
          const bytes = await page.screenshot({ type: 'jpeg', quality: 60 });
          return { bytes, contentType: 'image/jpeg' };
        },
        async content() {
          return page.content();
        },
        async trace() {
          if (!context.tracing) return undefined;
          const path = join(tmpdir(), `qdesk-trace-${Date.now()}-${Math.floor(Math.random() * 1e6)}.zip`);
          try {
            // Playwright 的 tracing.stop 落盘后我们再读回字节：
            // 证据最终要交给执行器统一落盘并生成引用。
            await context.tracing.stop({ path });
            const bytes = await readFile(path);
            return { bytes, name: 'trace.zip' };
          } catch {
            return undefined;
          } finally {
            await rm(path, { force: true }).catch(() => undefined);
          }
        },
        async close() {
          try {
            await context.close();
          } catch {
            /* 关闭失败不影响结论 */
          }
        },
      };
      return uiPage;
    },
    async close() {
      try {
        await browser.close();
      } catch {
        /* ignore */
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 模拟驱动（确定性页面模型）
// ---------------------------------------------------------------------------

/** 模拟页面的元素 */
export interface MockElement {
  /** 可见文本 */
  text?: string;
  /** 是否可见（缺省 true） */
  visible?: boolean;
}

/** 模拟页面的定义 */
export interface MockPageSpec {
  /**
   * 页面地址。默认**精确匹配**（忽略末尾斜杠）——
   * 前缀匹配会把「根页面」变成「整个站点」，那样就没法模拟 404 了。
   * 需要前缀匹配时显式打开 `prefix`。
   */
  url: string;
  /** 整页文本 */
  text?: string;
  /** 选择器 → 元素 */
  elements?: Record<string, MockElement>;
  /** 用前缀匹配（默认精确） */
  prefix?: boolean;
}

/** 1×1 透明 PNG：占位截图，证明「取证动作发生过」，但不是真实界面 */
const BLANK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * 模拟驱动：按「地址 → 页面模型」执行，行为完全确定。
 *
 * 用途：离线自测与演示（CI 里没有浏览器）。它**不能**用来下「通过」的结论——
 * `real=false` 会被 UI Worker 识别并降级成 inconclusive。
 */
export function createMockDriver(pages: MockPageSpec[]): BrowserDriver {
  const normalize = (u: string): string => {
    const trimmed = u.replace(/\/+$/, '');
    return trimmed.length > 0 ? trimmed : u;
  };
  const match = (url: string): MockPageSpec | undefined => {
    const target = normalize(url);
    return pages.find((p) => {
      const base = normalize(p.url);
      return p.prefix ? target === base || target.startsWith(`${base}/`) : target === base;
    });
  };

  return {
    name: 'mock',
    real: false,
    async newPage() {
      let current: MockPageSpec | undefined;
      const element = (selector: string): MockElement | undefined =>
        current?.elements?.[selector];

      const page: UiPage = {
        async goto(url) {
          const hit = match(url);
          if (!hit) {
            throw new UiDriverError(`打开页面失败：${url}（模拟环境无此页面）`, 'navigation');
          }
          current = hit;
        },
        async click(selector) {
          const el = element(selector);
          if (!el) {
            throw new UiDriverError(`找不到元素：${selector}`, 'selector');
          }
          if (el.visible === false) {
            throw new UiDriverError(`元素不可见：${selector}`, 'selector');
          }
        },
        async fill(selector) {
          const el = element(selector);
          if (!el) {
            throw new UiDriverError(`找不到元素：${selector}`, 'selector');
          }
        },
        async textOf(selector) {
          return element(selector)?.text;
        },
        async isVisible(selector) {
          const el = element(selector);
          return el !== undefined && el.visible !== false;
        },
        async bodyText() {
          return current?.text ?? '';
        },
        async screenshot() {
          return { bytes: BLANK_PNG, contentType: 'image/png' };
        },
        url() {
          return current?.url;
        },
        async liveFrame() {
          // 模拟驱动没有真画面：出一张 SVG 占位帧（地址 + 页面文本摘要），
          // 让「内置浏览器视窗」在离线演示里也能看到画面随步骤变化。
          const esc = (s: string): string =>
            s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const url = current?.url ?? 'about:blank';
          const text = (current?.text ?? '').slice(0, 400);
          const svg =
            `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400">` +
            `<rect width="640" height="400" fill="#1e1e24"/>` +
            `<rect x="8" y="8" width="624" height="28" rx="6" fill="#2d2d36"/>` +
            `<text x="18" y="27" fill="#9aa0ae" font-size="13" font-family="monospace">${esc(url)}</text>` +
            `<text x="20" y="70" fill="#e6e6ea" font-size="15" font-family="sans-serif">${esc(
              text.split('\n')[0] ?? '(模拟页面)',
            )}</text>` +
            `<text x="20" y="96" fill="#6d7180" font-size="12" font-family="sans-serif">模拟驱动 · 占位帧（非真实浏览器画面）</text>` +
            `</svg>`;
          return { bytes: Buffer.from(svg, 'utf8'), contentType: 'image/svg+xml' };
        },
        async content() {
          return current ? `<html><body>${current.text ?? ''}</body></html>` : '<html></html>';
        },
        async close() {
          current = undefined;
        },
      };
      return page;
    },
    async close() {
      /* 无资源可释放 */
    },
  };
}