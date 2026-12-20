/**
 * 跑一次架构收益基准：pnpm --filter @qdesk/evals bench
 *
 * 输出：Router 批处理在不同积压量下的「单决定分摊推理时间」。
 * 这是 Super-agent §5.2 那个实验在**我们自己的实现**上的复现。
 */
import { renderTable, runBench } from './batchBench.js';

const sizes = (process.env.QDESK_BATCH_SIZES ?? '1,4,8,16,40')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0);

const points = await runBench(sizes);

console.log('## Router 批处理：单决定分摊推理时间');
console.log('');
console.log(renderTable(points));
console.log('');
console.log(
  `批大小从 ${points[0].batch} 增到 ${points[points.length - 1].batch}，` +
    `单决定分摊推理时间下降 ` +
    `${(points[0].improvementVsSingle * 100).toFixed(0)}% → ` +
    `${((points[points.length - 1].improvementVsSingle) * 100).toFixed(0)}%`,
);
console.log('');
console.log(
  '说明：延迟模型为合成负载（prefill 随批大小线性增长但并行，decode 与批大小无关），',
);
console.log(
  '衡量的是**调度与批处理能力**，不是模型质量；真实数值需用真实 provider 重测。',
);