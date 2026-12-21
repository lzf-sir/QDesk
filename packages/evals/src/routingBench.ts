/**
 * 跑一次路由质量基准：pnpm --filter @qdesk/evals routing
 *
 * 输出三层信息：
 *   ① Fast Path 判定准确率（确定性规则，离线可复现）
 *   ② 分派三元组准确率（动作/票型/工作台归属）
 *   ③ **对照**：故意用一份坏策略跑同一套指标——它必须塌下去。
 *
 * ③ 是这张表的可信度锚点：没有对照的 100% 只是自我表扬。
 *
 * 注意标注集是**我们自己写的期望**，衡量的是策略与实现的符合度；
 * 真实事件流上的分派正确率还需要真实样本 + 人工标注。
 */
import {
  DISPATCH_CASES,
  evaluateBatchInvariance,
  evaluateGate,
  evaluateRouting,
  renderRoutingReport,
} from './routingQuality.js';
import { policyAssessor } from 'orchestrator';

const gate = evaluateGate();
const routing = await evaluateRouting();
const batch = await evaluateBatchInvariance();

// 对照：把所有可动作事件都判成 ignore —— 指标必须塌下去
const broken = policyAssessor({
  test_failed: { action: 'ignore', reason: '对照：坏策略' },
  spec_changed: { action: 'ignore', reason: '对照：坏策略' },
  pr_opened: { action: 'ignore', reason: '对照：坏策略' },
  regression_due: { action: 'ignore', reason: '对照：坏策略' },
  defect_returned: { action: 'ignore', reason: '对照：坏策略' },
  doc_changed: { action: 'ignore', reason: '对照：坏策略' },
  user_command: { action: 'ignore', reason: '对照：坏策略' },
});
const control = await evaluateRouting(DISPATCH_CASES, { assessor: broken });

console.log('## 路由质量');
console.log('');
console.log(renderRoutingReport(gate, routing));
console.log('');
console.log(`Fast Path 混淆：${JSON.stringify(gate.confusion)}`);
console.log(`分派混淆：${JSON.stringify(routing.confusion)}`);
console.log('');
console.log(
  `对照（故意用坏策略：可动作事件一律忽略）：三元组准确率 ` +
    `${(control.accuracy * 100).toFixed(0)}%，漏开票 ${control.missedTickets} 条` +
    `（指标必须塌下来，否则这个表没有意义）`,
);
console.log('');
console.log(
  `批处理不改结论：${batch.stable ? '成立（单条与批量研判结论一致）' : '不成立'}`,
);
if (!batch.stable) {
  console.log('');
  for (const m of batch.mismatches) console.log(`- ${m}`);
}
console.log('');
console.log('说明：标注集是自建的期望值，衡量的是策略与实现的符合度；');
console.log('真实事件流上的分派正确率仍需真实样本 + 人工标注（§11.3 未验证项）。');