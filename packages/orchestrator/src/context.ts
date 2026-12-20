/**
 * 上下文组织：Inline & Spill + 链式召回。
 *
 * 把上下文窗口当 Cache 管理：
 *   Inline —— 近期很可能用到的信息直接内联，省去工具往返
 *   Spill  —— 超预算或低频的完整信息留在窗外，窗内只保留引用或摘要
 * 局部性 —— 从最少信息开始 → 逐步 Inline 关联对象 → 超上限则 Spill 并保留续读入口
 *
 * 链式召回：Trigger / Thread / Ticket / Worker 都有唯一 ID 构成引用图，
 * 模型可从当前对象出发顺着 ID 逐跳找回更早的上下文。
 */

export type ContextItemKind = 'trigger' | 'ticket' | 'fact' | 'result' | 'asset';

export interface ContextItem {
  /** 引用 ID（链式召回的锚点） */
  id: string;
  kind: ContextItemKind;
  /** 完整正文（spill 后留在窗外） */
  text: string;
  /** 摘要（窗内替身） */
  summary?: string;
  at: string;
  /** 关联的对象 ID（构成引用图） */
  refs?: string[];
  /** 估算字节数 */
  bytes: number;
}

export interface ContextPlan {
  inline: ContextItem[];
  spill: ContextItem[];
  inlineBytes: number;
  spillBytes: number;
}

export interface ContextAssemblerOptions {
  /** 窗内预算（字节） */
  budgetBytes: number;
  /** 最近多少条无条件内联 */
  inlineWindow: number;
}

export class ContextAssembler {
  private readonly items: ContextItem[] = [];
  private readonly budgetBytes: number;
  private readonly inlineWindow: number;

  constructor(options: ContextAssemblerOptions) {
    this.budgetBytes = options.budgetBytes;
    this.inlineWindow = options.inlineWindow;
  }

  /** 加入一条上下文对象 */
  add(item: ContextItem): void {
    this.items.push(item);
  }

  /**
   * 计算 Inline / Spill 划分。
   * 先按时间倒序保留 inlineWindow 条；再按预算把更老的内联项挤出去（Spill）。
   */
  build(): ContextPlan {
    const ordered = [...this.items].sort((a, b) => a.at.localeCompare(b.at));

    const inline: ContextItem[] = [];
    const spill: ContextItem[] = [];
    let inlineBytes = 0;

    // 候选：最近 inlineWindow 条
    const candidates = new Set<ContextItem>(ordered.slice(-this.inlineWindow));
    // 从最新往回准入预算：近期内容优先留在窗内，更老的被挤出去（Spill）
    const admitted = new Set<ContextItem>();
    for (const item of [...ordered].reverse()) {
      if (!candidates.has(item)) continue;
      if (inlineBytes + item.bytes <= this.budgetBytes) {
        admitted.add(item);
        inlineBytes += item.bytes;
      }
    }
    for (const item of ordered) {
      if (admitted.has(item)) inline.push(item);
      else spill.push(item);
    }

    return {
      inline,
      spill,
      inlineBytes,
      spillBytes: spill.reduce((sum, i) => sum + i.bytes, 0),
    };
  }

  /** 按 ID 取回（窗外内容的续读入口） */
  recall(id: string): ContextItem | undefined {
    return this.items.find((i) => i.id === id);
  }

  /**
   * 链式召回：从起点出发沿引用图逐跳找回更早的上下文。
   * 方向是「谁引用了我」的逆边——从当前失败对象回溯到产生它的上游。
   */
  chainOfRecall(startId: string, maxHops = 8): ContextItem[] {
    const visited = new Set<string>([startId]);
    const chain: ContextItem[] = [];
    let frontier = [startId];

    for (let hop = 0; hop < maxHops && frontier.length > 0; hop++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const item of this.items) {
          if (item.refs?.includes(id) && !visited.has(item.id)) {
            visited.add(item.id);
            chain.push(item);
            next.push(item.id);
          }
        }
      }
      frontier = next;
    }
    return chain;
  }
}
