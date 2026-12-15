/**
 * 抽取流水线入口：
 *   PDF → 文本 → 解析 → 校验 → 产出 JSON
 *
 * 产出物（对应架构文档 4.2 的归档形态）：
 *   infra/seed/plan/<plan>/extracted.fixed.json
 *   infra/seed/plan/<plan>/validation.report.json
 */
const fs = require('fs');
const path = require('path');
const { extractPdfText } = require('./pdf-text');
const { parsePlan } = require('./parse-plan');

function run(pdfPath, outDir, meta = {}) {
  const { lines, pageCount } = extractPdfText(pdfPath);
  const plan = parsePlan(lines, meta);

  fs.mkdirSync(outDir, { recursive: true });

  const planFile = path.join(outDir, 'extracted.fixed.json');
  fs.writeFileSync(planFile, JSON.stringify(plan, null, 2), 'utf-8');

  const reportFile = path.join(outDir, 'validation.report.json');
  const report = {
    source: path.basename(pdfPath),
    pageCount,
    generatedAt: new Date().toISOString(),
    ok: plan.validation.ok,
    report: plan.validation.report,
    errors: plan.validation.errors,
    warnings: plan.validation.warnings,
  };
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), 'utf-8');

  return { plan, report, planFile, reportFile };
}

module.exports = { run };

if (require.main === module) {
  const ROOT = path.resolve(__dirname, '../../..');
  const pdf = process.argv[2] || path.join(ROOT, 'data/培养计划/2024智能科学与技术.pdf');
  const out = path.join(ROOT, 'infra/seed/plan/zstu-2024-0809');

  console.log(`[extract] ${pdf}`);
  const { plan, report } = run(pdf, out, {
    planId: 'zstu-2024-0809',
    majorName: '智能科学与技术',
    grade: 2024,
    version: '2024.1',
  });

  console.log(`\n课程数: ${plan.stats.courseCount}`);
  console.log(`要求节点: ${plan.stats.requirementCount}`);
  console.log(`节点总数: ${plan.stats.nodeCount}`);
  console.log(`边总数: ${plan.stats.edgeCount}`);
  console.log(`最低毕业学分: ${plan.totalCredits}`);
  console.log(`学期分布: ${JSON.stringify(plan.stats.semesters)}`);

  console.log('\n=== 学分守恒校验 ===');
  for (const r of report.report) {
    console.log(`  ${r.ok ? '✓' : '✗'} ${r.module}: ${r.actual} / ${r.expected}`);
  }
  console.log(`\n判定: ${report.ok ? '✓ 通过' : '✗ 失败'}`);
  if (report.errors.length) {
    report.errors.forEach((e) => console.log(`  ERROR: ${e}`));
  }
  if (report.warnings.length) {
    report.warnings.forEach((w) => console.log(`  WARN: ${w}`));
  }

  console.log(`\n产出: ${out}`);
  process.exit(report.ok ? 0 : 1);
}
