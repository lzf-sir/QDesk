/**
 * @qdesk/evals —— QDesk 评测与质量门禁。
 *
 * 当前提供：Router 批处理收益度量（单决定分摊推理时间）。
 */
export {
  DEFAULT_LATENCY,
  makeLatencyAssessor,
  makeTriggers,
  measureBatch,
  renderTable,
  requestLatency,
  runBench,
  type BenchPoint,
  type LatencyModel,
} from './batchBench.js';