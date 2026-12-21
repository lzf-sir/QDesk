/**
 * 跑一次质量门禁：pnpm gate
 *
 * 与 baseline.json 逐条比对，任何一条回归 → 退出码 1（非零）。
 * CI 里只要有一步是 `pnpm gate`，架构的退步就绕不过去。
 */
import { loadBaseline, renderGateReport, runQualityGate } from './qualityGate.js';

const baseline = loadBaseline();
const report = await runQualityGate(baseline);

console.log('## 质量门禁');
console.log('');
if (baseline.note) console.log(`> ${baseline.note}`);
console.log('');
console.log(renderGateReport(report));
console.log('');

if (report.ok) {
  console.log('门禁通过：所有指标不低于基线。');
} else {
  console.error(`门禁未通过：${report.regressions.length} 项回归`);
  for (const r of report.regressions) console.error(`- ${r}`);
  process.exit(1);
}