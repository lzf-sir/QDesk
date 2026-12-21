/**
 * Thread 聚合：一条线索下**各工作台**各自干了什么。
 *
 * 这是 Super-agent §4.1「共享 Thread 聚合」在 QDesk 里的落点。
 * 需求变更（功能台）、CI 失败（接口台）、浏览器失败（UI 台）
 * 说的是同一件事时，它们必须落在**同一条线索**上——
 * 否则看板就退化成三个互不相干的工单列表，
 * 「这个功能到底测得怎么样」没人答得上来。
 *
 * 聚合只做**汇总**，不做判断：不合并结论、不改写票的状态。
 */
import type { OrchestratorStore, WorkerRuntime, Workbench } from "orchestrator";

/** 一族 Worker 在某条线索上的汇总 */
export interface WorkbenchBucket {
  workbench: Workbench;
  /** 承接这些票的 Worker id */
  workerIds: string[];
  /** 票数 */
  tickets: number;
  /** 还没收束的票数 */
  open: number;
  /** 需要人决策的票数 */
  needsHuman: number;
  /** 结论分布（pending = 还没出结论） */
  outcomes: Record<string, number>;
}

/** Worker id → 工作台族 */
export function buildWorkerIndex(workers: readonly WorkerRuntime[]): Map<string, Workbench> {
  const index = new Map<string, Workbench>();
  for (const w of workers) index.set(w.id, w.workbench);
  return index;
}

/** 汇总一条线索下的工作台分布 */
export async function summarizeThreadWorkbenches(
  store: OrchestratorStore,
  workerIndex: Map<string, Workbench>,
  threadId: string,
): Promise<WorkbenchBucket[]> {
  const tickets = await store.listTickets(threadId);
  const buckets = new Map<Workbench, WorkbenchBucket>();
  for (const t of tickets) {
    if (!t.assignee) continue;
    const wb = workerIndex.get(t.assignee);
    if (!wb) continue;
    let bucket = buckets.get(wb);
    if (!bucket) {
      bucket = {
        workbench: wb,
        workerIds: [],
        tickets: 0,
        open: 0,
        needsHuman: 0,
        outcomes: {},
      };
      buckets.set(wb, bucket);
    }
    if (!bucket.workerIds.includes(t.assignee)) bucket.workerIds.push(t.assignee);
    bucket.tickets += 1;
    if (t.status === "open") bucket.open += 1;
    if (t.needsHuman) bucket.needsHuman += 1;
    const key = t.outcome ?? "pending";
    bucket.outcomes[key] = (bucket.outcomes[key] ?? 0) + 1;
  }
  return [...buckets.values()];
}

/** 汇总多条线索（看板列表用） */
export async function summarizeThreads(
  store: OrchestratorStore,
  workerIndex: Map<string, Workbench>,
  threadIds: readonly string[],
): Promise<Map<string, WorkbenchBucket[]>> {
  const out = new Map<string, WorkbenchBucket[]>();
  for (const id of threadIds) {
    out.set(id, await summarizeThreadWorkbenches(store, workerIndex, id));
  }
  return out;
}