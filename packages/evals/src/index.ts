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

export {
  DISPATCH_CASES,
  GATE_CASES,
  SCOPED_GATE_CASES,
  SCOPED_GATE_CONTEXT,
  controlAssessor,
  evaluateBatchInvariance,
  evaluateGate,
  evaluateRouting,
  makeTrigger,
  renderRoutingReport,
  type BatchInvarianceReport,
  type DispatchCase,
  type GateCase,
  type GateDetail,
  type GateQualityReport,
  type RoutingDetail,
  type RoutingQualityReport,
} from './routingQuality.js';

export {
  checkAgainstBaseline,
  loadBaseline,
  measureMetrics,
  renderGateReport,
  runQualityGate,
  type GateBaseline,
  type GateBaselineCheck,
  type GateCheckResult,
  type GateMetric,
  type GateMetrics,
  type GateOp,
  type GateReport,
} from './qualityGate.js';