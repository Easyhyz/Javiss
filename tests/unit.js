/**
 * 单元测试：kg-core 纯函数 + 解析器
 * 用法: node tests/unit.js
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const core = require(path.join(ROOT, 'packages/kg-core/src'));
const {
  parseCourseRows,
  repairCredit,
  derivePrereqEdges,
  schoolYearTermToSemester,
} = require(path.join(ROOT, 'packages/kg-extract/src/parse-plan'));
const { extractPdfText } = require(path.join(ROOT, 'packages/kg-extract/src/pdf-text'));
const { scoreToGpa, makeRng, hashSeed } = require(path.join(ROOT, 'packages/providers/src/mock/mock-provider'));

let pass = 0, fail = 0;
const failures = [];
function eq(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(`${name}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`); console.log(`  ✗ ${name} — 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`); }
}
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}

// ============ 1. 学分修复（核心失效模式） ============
console.log('\n[1] 学分修复：课程名末尾序号不能被吞进学分');
eq('高等数学A1 / 15.0 → 5.0',
  (() => { const r = repairCredit({ code: '63522', name: '高等数学A', creditRaw: '15.0' }); return [r.name, r.credit]; })(),
  ['高等数学A1', 5]);
eq('英语2 / 23.0 → 3.0',
  (() => { const r = repairCredit({ code: '73567', name: '英语', creditRaw: '23.0' }); return [r.name, r.credit]; })(),
  ['英语2', 3]);
eq('身体素质课1 / 10.5 → 0.5',
  (() => { const r = repairCredit({ code: '03509', name: '身体素质课', creditRaw: '10.5' }); return [r.name, r.credit]; })(),
  ['身体素质课1', 0.5]);
eq('正常学分不受影响 3.0',
  (() => { const r = repairCredit({ code: '75005', name: '马克思主义基本原理', creditRaw: '3.0' }); return [r.name, r.credit]; })(),
  ['马克思主义基本原理', 3]);
eq('0.25 学分不被误改',
  (() => { const r = repairCredit({ code: '07506', name: '形势与政策', creditRaw: '0.25' }); return [r.name, r.credit]; })(),
  ['形势与政策', 0.25]);

// ============ 2. 学期换算 ============
console.log('\n[2] 学年学期 → 第几学期');
eq('2024-2025-1 → 第1学期', schoolYearTermToSemester('2024-2025', '1'), 1);
eq('2024-2025-2 → 第2学期', schoolYearTermToSemester('2024-2025', '2'), 2);
eq('2027-2028-2 → 第8学期', schoolYearTermToSemester('2027-2028', '2'), 8);

// ============ 3. 课程行解析 ============
console.log('\n[3] 课程行解析');
const sample = '75005马克思主义基本原理3.02024-20251笔试必修课通识课' +
               '04507大学生心理健康教育2.02024-20251必修课通识课';
const rows = parseCourseRows(sample);
eq('解析出 2 条', rows.length, 2);
eq('第一条课程号', rows[0].code, '75005');
eq('第一条名称', rows[0].name, '马克思主义基本原理');
eq('第一条考试方式', rows[0].examType, '笔试');
eq('第二条无考试方式', rows[1].examType, null);

// ============ 4. 先修推导 ============
console.log('\n[4] 先修边推导（理论课 → 其课程设计）');
const courses = [
  { code: '58142', name: '机器学习', credit: 4 },
  { code: '58100', name: '机器学习课程设计', credit: 1 },
  { code: '75005', name: '马克思主义基本原理', credit: 3 },
];
const edges = derivePrereqEdges(courses);
eq('推导出 1 条', edges.length, 1);
eq('方向正确：理论课 → 课程设计', [edges[0].from, edges[0].to], ['58142', '58100']);
eq('置信度 0.95', edges[0].confidence, 0.95);
ok('标记为推断边', edges[0].inferred === true);

// ============ 5. 状态判定与着色 ============
console.log('\n[5] 节点状态判定');
const course = { kind: 'course', credit: 3 };
eq('无记录 → 未修', core.nodeState(course, undefined), 'unlearned');
eq('在修 → ongoing', core.nodeState(course, { status: 'ongoing' }), 'ongoing');
eq('挂科 → failed', core.nodeState(course, { status: 'failed', score: 45 }), 'failed');
// 阈值按「分数」判定（60/75/90），GPA 只作回退。
// 换算规则：(score-50)/10，所以 90分=4.0、75分=2.5、60分=1.0
eq('90 分 → 优秀', core.nodeState(course, { status: 'passed', score: 90, gpa: 4.0 }), 'excellent');
eq('89 分 → 良好', core.nodeState(course, { status: 'passed', score: 89, gpa: 3.9 }), 'good');
eq('75 分 → 良好', core.nodeState(course, { status: 'passed', score: 75, gpa: 2.5 }), 'good');
eq('74 分 → 及格', core.nodeState(course, { status: 'passed', score: 74, gpa: 2.4 }), 'pass');
eq('60 分 → 及格', core.nodeState(course, { status: 'passed', score: 60, gpa: 1.0 }), 'pass');
// 只有 GPA 时按 GPA 回退（4.0/2.5/1.0 为对应阈值）
eq('GPA 4.0 → 优秀', core.nodeState(course, { status: 'passed', gpa: 4.0 }), 'excellent');
eq('GPA 3.8 → 良好', core.nodeState(course, { status: 'passed', gpa: 3.8 }), 'good');
eq('GPA 2.5 → 良好', core.nodeState(course, { status: 'passed', gpa: 2.5 }), 'good');
eq('GPA 1.5 → 及格', core.nodeState(course, { status: 'passed', gpa: 1.5 }), 'pass');
eq('GPA 0.9 → 挂科', core.nodeState(course, { status: 'passed', gpa: 0.9 }), 'failed');
eq('计划外 → extraplan', core.nodeState(course, { status: 'passed', gpa: 3 }, false), 'extraplan');

console.log('\n[6] 颜色配置完整性');
const STATES = ['unlearned', 'ongoing', 'excellent', 'good', 'pass', 'failed', 'extraplan'];
for (const s of STATES) {
  ok(`${s} 有配色`, !!core.STATE_COLORS[s] && !!core.STATE_COLORS[s].fill);
}
ok('颜色不是唯一编码（有 icon 或 label）',
  STATES.every((s) => core.STATE_COLORS[s].icon !== undefined && core.STATE_COLORS[s].label));

// ============ 7. GPA 换算 ============
console.log('\n[7] 分数 → 绩点');
// 换算规则：60→1.0，90→4.0，91→4.1，每分 +0.1，无上限
eq('60 → 1.0', scoreToGpa(60), 1.0);
eq('61 → 1.1', scoreToGpa(61), 1.1);
eq('75 → 2.5', scoreToGpa(75), 2.5);
eq('85 → 3.5', scoreToGpa(85), 3.5);
eq('89 → 3.9', scoreToGpa(89), 3.9);
eq('90 → 4.0', scoreToGpa(90), 4.0);
eq('91 → 4.1', scoreToGpa(91), 4.1);
eq('95 → 4.5', scoreToGpa(95), 4.5);
eq('100 → 5.0（无上限）', scoreToGpa(100), 5.0);
eq('59 → 0', scoreToGpa(59), 0);
eq('0 → 0', scoreToGpa(0), 0);
eq('非法输入 → 0', scoreToGpa(NaN), 0);
ok('换算连续：每分恰好 +0.1',
  [60, 61, 62, 70, 80, 90, 91, 99].every((s) => {
    const a = scoreToGpa(s);
    const b = scoreToGpa(s + 1);
    return Math.abs((b - a) - 0.1) < 1e-9;
  }));

// ============ 8. 确定性随机（Mock 可复现） ============
console.log('\n[8] Mock 数据可复现性');
const r1 = makeRng(hashSeed('demo-junior|2024****27'));
const r2 = makeRng(hashSeed('demo-junior|2024****27'));
const seq1 = [r1(), r1(), r1()];
const seq2 = [r2(), r2(), r2()];
eq('相同种子产生相同序列', seq1, seq2);
ok('数值在 [0,1)', seq1.every((x) => x >= 0 && x < 1));

// ============ 9. 布局 ============
console.log('\n[9] 分层布局');
const testNodes = [
  { id: 'a', kind: 'course', name: 'A', credit: 3, semester: 1, module: '通识课' },
  { id: 'b', kind: 'course', name: 'B', credit: 4, semester: 2, module: '通识课' },
  { id: 'c', kind: 'course', name: 'C', credit: 2, semester: 8, module: '专业课' },
  { id: 'r', kind: 'requirement', name: 'R', credit: 4, semester: null, module: '通识课' },
];
const lay = core.layout(testNodes);
eq('4 个节点都有坐标', lay.nodes.length, 4);
ok('x 随学期递增', lay.nodes.find((n) => n.id === 'a').x < lay.nodes.find((n) => n.id === 'b').x);
ok('第8学期在最右', lay.nodes.find((n) => n.id === 'c').x > lay.nodes.find((n) => n.id === 'b').x);
ok('所有坐标非负', lay.nodes.every((n) => n.x >= 0 && n.y >= 0));
ok('要求节点在弹性区', lay.nodes.find((n) => n.id === 'r').elastic === true);

// ============ 10. 图算法 ============
console.log('\n[10] 图算法');
const gNodes = [
  { id: 'c1', kind: 'course', name: '基础课', credit: 3, semester: 1, module: '专业课', nature: '必修课' },
  { id: 'c2', kind: 'course', name: '进阶课', credit: 3, semester: 2, module: '专业课', nature: '必修课' },
  { id: 'c3', kind: 'course', name: '高阶课', credit: 3, semester: 3, module: '专业课', nature: '必修课' },
];
const gEdges = [
  { from: 'c1', to: 'c2', type: 'PREREQ' },
  { from: 'c2', to: 'c3', type: 'PREREQ' },
];
eq('c3 的直接先修闭包含 c1,c2', core.prereqClosure('c3', gEdges).sort(), ['c1', 'c2']);
eq('c1 无先修', core.prereqClosure('c1', gEdges), []);
eq('c1 的后继含 c2,c3', core.dependents('c1', gEdges).sort(), ['c2', 'c3']);
eq('无环', core.findPrereqCycles(gEdges), []);

const cyclic = [...gEdges, { from: 'c3', to: 'c1', type: 'PREREQ' }];
ok('能检出先修环', core.findPrereqCycles(cyclic).length > 0);

const blocked = core.blockedByPrereq(gNodes, gEdges, { c2: { status: 'failed' } });
ok('c3 被未通过的 c2 阻塞', blocked.some((b) => b.courseId === 'c3'));

// ============ 11. 缺口计算 ============
console.log('\n[11] 缺口计算');
const plan = {
  totalCredits: 10,
  modules: [{ key: '专业课', declaredCredits: 9 }],
  nodes: gNodes,
};
const recs = { c1: { status: 'passed', score: 90, gpa: 4.0 } };
const gap = core.computeGap(plan, recs, []);
eq('已修 3 学分', gap.earnedTotal, 3);
eq('剩余 7 学分', gap.remainingTotal, 7);
eq('完成度 30%', gap.percent, 30);
eq('必修剩 2 门', gap.mandatoryLeft.length, 2);
ok('剩余清单按学期排序', gap.mandatoryLeft[0].id === 'c2');

// ============ 12. 真实数据回归 ============
console.log('\n[12] 真实 PDF 解析回归');
const PDF = path.join(ROOT, 'data/培养计划/2024智能科学与技术.pdf');
const planJson = require(path.join(ROOT, 'infra/seed/plan/zstu-2024-0809/extracted.fixed.json'));
eq('解析出 98 门课', planJson.stats.courseCount, 98);
eq('10 个课程组节点', planJson.stats.requirementCount, 10);
eq('总学分 166', planJson.totalCredits, 166);
eq('10 条先修边', planJson.edges.filter((e) => e.type === 'PREREQ').length, 10);
ok('学分守恒校验通过', planJson.validation.ok, JSON.stringify(planJson.validation.errors));
eq('四个模块全部守恒',
  planJson.validation.report.map((r) => r.ok), [true, true, true, true]);
eq('守恒的声明值', planJson.validation.report.map((r) => r.expected), [49, 27, 5, 24]);

// 阶段课程的主键必须是课程号
const xingshi = planJson.nodes.filter((n) => n.name === '形势与政策');
eq('「形势与政策」有 8 个不同课程号', xingshi.length, 8);
eq('课程号互不相同', new Set(xingshi.map((n) => n.id)).size, 8);
eq('每学期 0.25 学分', xingshi.every((n) => n.credit === 0.25), true);

// PDF 抽取本身可用
const extracted = extractPdfText(PDF);
ok('PDF 抽取到 9 页文本', extracted.pageCount === 9, `实际 ${extracted.pageCount}`);
ok('PDF 抽取到正文', extracted.lines.some((l) => l.includes('培养目标')));

// ============ 汇总 ============
console.log('\n' + '='.repeat(48));
console.log(`通过 ${pass} / 失败 ${fail}`);
if (fail) {
  console.log('\n失败项:');
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('全部通过 ✓');
