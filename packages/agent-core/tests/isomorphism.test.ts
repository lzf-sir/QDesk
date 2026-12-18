import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runDemo } from '../scripts/demo.js';

const fixturePath = fileURLToPath(
  new URL('../../../docs/contracts/fixtures/m1-demo-events.json', import.meta.url),
);

/**
 * 读取契约 fixture。
 *
 * ⚠️ 已知契约缺陷（已回报，按约束不自行修改 docs/contracts/）：
 * `m1-demo-events.json` 末尾 seq12(report) 事件对象缺少一个右括号 `}`
 * （payload 的 `    }` 之后直接是事件数组的 `  ]`），原始文件不是合法 JSON，
 * 原生 JSON.parse 报 "Expected ',' or '}' after property value ... line 48"。
 * 这里仅在测试内存中做**最小且唯一位置**的补括号后继续比对，契约文件保持原样；
 * 上游补齐括号后，本函数自动走原生解析路径（repaired=false）。
 */
function loadFixture(): { doc: DemoOutput; repaired: boolean } {
  const raw = readFileSync(fixturePath, 'utf8');
  try {
    return { doc: JSON.parse(raw) as DemoOutput, repaired: false };
  } catch (first) {
    // 唯一匹配：payload 收尾 `    }` 紧跟事件数组收尾 `  ]` 之处，补上事件对象的 `    }`
    const attempt = raw.replace(/(\r?\n    \})(\r?\n  \])/, '$1\n    }$2');
    try {
      const doc = JSON.parse(attempt) as DemoOutput;
      console.warn(
        '⚠️ 契约 fixture m1-demo-events.json 原始 JSON 非法（缺 seq12 事件对象的 `}`），' +
          '本次比对使用测试内存中的最小修复；契约文件未改动，请上游修复后此告警消失。',
      );
      return { doc, repaired: true };
    } catch {
      throw first; // 不是已知缺陷形态：原样抛出原始解析错误
    }
  }
}

/** fixture 中的完整会话事件类型序列（demo 必须与之同构） */
const EXPECTED_TYPE_SEQUENCE = [
  'message',
  'plan',
  'tool_call',
  'tool_result',
  'plan',
  'tool_call',
  'tool_result',
  'tool_call',
  'tool_result',
  'reflect',
  'plan',
  'report',
] as const;

/** 契约：各 type 的 payload 键集合（排序后比较） */
const PAYLOAD_KEYS: Record<string, string> = {
  message: 'role,text',
  plan: 'steps',
  tool_call: 'args,callId,status,tool',
  tool_result: 'callId,resultSummary,status,tool',
  reflect: 'note',
  report: 'artifacts,metrics,summary',
  approval_request: 'action,approvalId,risk,status',
  error: 'code,message,retryable',
};

const WORKBENCHES = ['functional', 'api', 'ui-automation'];
const STATUSES = ['idle', 'running', 'awaiting_approval', 'done', 'error'];

function kind(v: unknown): string {
  if (Array.isArray(v)) return 'array';
  if (v === null) return 'null';
  return typeof v;
}

interface DemoOutput {
  session: Record<string, unknown>;
  events: Array<{
    sessionId: string;
    seq: number;
    ts: string;
    type: string;
    payload: Record<string, unknown>;
  }>;
}

/** 按契约逐项校验 { session, events }，把差异收集进 diffs（不抛错，便于一次看全） */
function checkContractShape(doc: { session: object; events: DemoOutput['events'] }, label: string, diffs: string[]): void {
  const top = Object.keys(doc).sort().join();
  if (top !== 'events,session') diffs.push(`${label}: 顶层键应为 events,session，实际 ${top}`);

  // session
  const s = doc.session as Record<string, unknown>;
  const sKeys = Object.keys(s).sort().join();
  if (sKeys !== 'createdAt,id,status,title,workbench') {
    diffs.push(`${label}: session 键应为 createdAt,id,status,title,workbench，实际 ${sKeys}`);
  }
  for (const k of Object.keys(s)) {
    if (kind(s[k]) !== 'string') diffs.push(`${label}: session.${k} 应为 string，实际 ${kind(s[k])}`);
  }
  if (typeof s.workbench === 'string' && !WORKBENCHES.includes(s.workbench)) {
    diffs.push(`${label}: session.workbench 非法：${s.workbench}`);
  }
  if (typeof s.status === 'string' && !STATUSES.includes(s.status)) {
    diffs.push(`${label}: session.status 非法：${s.status}`);
  }
  if (typeof s.createdAt === 'string' && Number.isNaN(Date.parse(s.createdAt))) {
    diffs.push(`${label}: session.createdAt 非 ISO 8601：${s.createdAt}`);
  }

  // events
  if (!Array.isArray(doc.events)) {
    diffs.push(`${label}: events 应为数组`);
    return;
  }
  doc.events.forEach((e, i) => {
    const n = i + 1;
    const eKeys = Object.keys(e).sort().join();
    if (eKeys !== 'payload,seq,sessionId,ts,type') {
      diffs.push(`${label}: event#${n} 信封键应为 payload,seq,sessionId,ts,type，实际 ${eKeys}`);
    }
    if (e.seq !== n) diffs.push(`${label}: event#${n} seq 应为 ${n}，实际 ${e.seq}`);
    if (kind(e.sessionId) !== 'string' || e.sessionId.length === 0) {
      diffs.push(`${label}: event#${n} sessionId 非法`);
    }
    if (Number.isNaN(Date.parse(e.ts))) diffs.push(`${label}: event#${n} ts 非 ISO 8601：${e.ts}`);
    const expectedKeys = PAYLOAD_KEYS[e.type];
    if (expectedKeys === undefined) {
      diffs.push(`${label}: event#${n} type 非法：${e.type}`);
      return;
    }
    const pKeys = Object.keys(e.payload ?? {}).sort().join();
    if (pKeys !== expectedKeys) {
      diffs.push(`${label}: event#${n}(${e.type}) payload 键应为 ${expectedKeys}，实际 ${pKeys}`);
    }
  });
}

describe('demo 输出与 fixture 同构', () => {
  it('fixture 内容符合契约且类型序列如预期', () => {
    const { doc: fixture } = loadFixture();
    const diffs: string[] = [];
    checkContractShape(fixture, 'fixture', diffs);
    expect(diffs).toEqual([]);
    expect(fixture.events.map((e) => e.type)).toEqual([...EXPECTED_TYPE_SEQUENCE]);
  });

  it('demo 的 {session, events} 与 fixture 同构', async () => {
    const demo = await runDemo();
    const { doc: fixture } = loadFixture();

    const diffs: string[] = [];
    checkContractShape(demo, 'demo', diffs);

    // 事件类型序列与 fixture 完全一致
    expect(demo.events.map((e) => e.type)).toEqual([...EXPECTED_TYPE_SEQUENCE]);

    // 逐事件成对比较：payload 键集合与浅层值类型一致
    expect(demo.events.length).toBe(fixture.events.length);
    demo.events.forEach((de, i) => {
      const fe = fixture.events[i];
      if (de.type !== fe.type) {
        diffs.push(`event#${i + 1}: demo=${de.type} fixture=${fe.type}`);
        return;
      }
      const dk = Object.keys(de.payload).sort().join();
      const fk = Object.keys(fe.payload).sort().join();
      if (dk !== fk) diffs.push(`event#${i + 1}(${de.type}): demo payload 键 ${dk} ≠ fixture ${fk}`);
      for (const k of Object.keys(de.payload)) {
        const a = kind(de.payload[k]);
        const b = kind(fe.payload[k]);
        if (a !== b) diffs.push(`event#${i + 1}(${de.type}).${k}: demo=${a} fixture=${b}`);
      }
    });

    // session 键与值类型一致（值本身允许不同：id/时间戳为运行期生成）
    const dsk = Object.keys(demo.session).sort().join();
    const fsk = Object.keys(fixture.session).sort().join();
    if (dsk !== fsk) diffs.push(`session 键：demo=${dsk} fixture=${fsk}`);

    expect(diffs).toEqual([]);
    expect(demo.session.status).toBe('done');
    expect(demo.session.workbench).toBe('api');
  });
});
