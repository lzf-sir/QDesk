/**
 * 状态层接线（存算分离）。
 *
 * 设 QDESK_STATE_DB=<路径> → 用 SQLite 持久化（服务重启不丢任务，事件流可回放）；
 * 不设 → 用内存实现（测试与一次性演示）。
 *
 * 端侧执行守护进程的登记表（RunnerRegistry）与编排状态共用同一个库文件。
 * 内存模式下也建一份（`:memory:` 库）——不然内存模式就没有任务队列，
 * 「端侧执行」这条链路在开发期根本跑不起来。
 */
import { RunnerRegistry, SqliteOrchestratorStore, openDb } from '@qdesk/state';
import { InMemoryOrchestratorStore, type OrchestratorStore } from 'orchestrator';

export interface StateLayer {
  store: OrchestratorStore;
  /** 守护进程登记表（内存模式下也在，只是重启即失） */
  runner: RunnerRegistry;
  /** 是否持久化 */
  persistent: boolean;
  close(): void;
}

export function createStateLayer(env: NodeJS.ProcessEnv = process.env): StateLayer {
  const path = env.QDESK_STATE_DB?.trim();
  if (!path) {
    const db = openDb(':memory:');
    const store = new InMemoryOrchestratorStore();
    const runner = new RunnerRegistry({ db, tickets: store });
    let closed = false;
    return {
      store,
      runner,
      persistent: false,
      close: () => {
        if (closed) return;
        closed = true;
        db.close();
      },
    };
  }
  const db = openDb(path);
  const store = new SqliteOrchestratorStore(db);
  const runner = new RunnerRegistry({ db, tickets: store });
  let closed = false;
  return {
    store,
    runner,
    persistent: true,
    // 关闭是幂等的：调用方与服务都可能关一次
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}