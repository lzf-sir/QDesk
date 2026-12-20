/**
 * 状态层接线（存算分离）。
 *
 * 设 QDESK_STATE_DB=<路径> → 用 SQLite 持久化（服务重启不丢任务，事件流可回放）；
 * 不设 → 用内存实现（测试与一次性演示）。
 *
 * 端侧执行守护进程的登记表（RunnerRegistry）与编排状态共用同一个库文件。
 */
import { RunnerRegistry, SqliteOrchestratorStore, openDb } from '@qdesk/state';
import { InMemoryOrchestratorStore, type OrchestratorStore } from 'orchestrator';

export interface StateLayer {
  store: OrchestratorStore;
  /** 守护进程登记表；内存模式下没有 */
  runner?: RunnerRegistry;
  /** 是否持久化 */
  persistent: boolean;
  close(): void;
}

export function createStateLayer(env: NodeJS.ProcessEnv = process.env): StateLayer {
  const path = env.QDESK_STATE_DB?.trim();
  if (!path) {
    return {
      store: new InMemoryOrchestratorStore(),
      persistent: false,
      close: () => {},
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