/**
 * 选课计划 · 单元测试
 * 用法: node tests/plan-unit.js
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const core = require(path.join(ROOT, 'packages/kg-core/src'));
const plan = require(path.join(ROOT, 'infra/seed/plan/zstu-2024-0809/extracted.fixed.json'));

// 存储层写到临时文件，避免污染真实数据
process.env.JAVIS_PLANS_PATH = path.join(os.tmpdir(), `javiss-plans-unit-${process.pid}.json`);
const PlanStore = require(path.join(ROOT, 'packages/providers/src/plan-store'));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`); }

const SID = 'demo-junior';

// ============ 1. 选修规则数据 ============
console.log('\n[1] 选修规则数据完整性');
const G = core.MAJOR_ELECTIVE_GROUPS;
const PG = core.PRACTICE_ELECTIVE_GROUPS;
ok('专业课选修 7 个组（4 子模块 + 2 方向 + 其他）', G.length === 7, `实际 ${G.length}`);
ok('模块课1 有 4 个子组', G.filter((g) => g.group.startsWith('module1-')).length === 4);
ok('模块课2 有 2 个方向', G.filter((g) => g.group.startsWith('module2-')).length === 2);
ok('专业课有「其他」组', G.some((g) => g.group === 'major-other'));
ok('实践选修 5 个组', PG.length === 5, `实际 ${PG.length}`);
ok('每个组都绑定了课程', [...G, ...PG].every((g) => Array.isArray(g.courses) && g.courses.length > 0));

// 组内课程必须真实存在于培养方案
const allIds = new Set(plan.nodes.map((n) => n.id));
let missing = [];
for (const g of [...G, ...PG]) {
  for (const c of g.courses) if (!allIds.has(c)) missing.push(c);
}
ok('规则里的课程号都能在方案中找到', missing.length === 0, `缺失 ${missing.join(',')}`);

// 两个方向必须互相排斥
const m2 = G.filter((g) => g.group.startsWith('module2-'));
ok('两个方向互相声明了 exclusiveWith',
  m2.every((g) => g.exclusiveWith && m2.some((x) => x.group === g.exclusiveWith)));
ok('方向课程不重叠',
  m2[0].courses.every((c) => !m2[1].courses.includes(c)));

// ★ 与 PDF 版面还原结果逐课比对（防止再出现人工归类错误）
// 这里用 tools/plan-hierarchy.js 的同一套提取逻辑，见 tests/plan-hierarchy-check.js
const { extractHierarchy } = require(path.join(ROOT, 'tools/plan-hierarchy.js'));
const pdfBlocks = extractHierarchy();
const pdfGroups = [];
for (const b of pdfBlocks) {
  for (const g of b.groups) {
    if (g.courses.length) pdfGroups.push({ block: b.key, label: g.label, courses: g.courses.slice().sort() });
  }
}
ok('PDF 版面还原出 12 个选修分组', pdfGroups.length === 12, `实际 ${pdfGroups.length}`);
let mismatch = [];
for (const pg of pdfGroups) {
  const hit = [...G, ...PG].find(
    (x) => JSON.stringify(x.courses.slice().sort()) === JSON.stringify(pg.courses)
  );
  if (!hit) mismatch.push(`${pg.block}/${pg.label}`);
}
ok('规则与 PDF 版面逐课一致', mismatch.length === 0, mismatch.join('; '));

// ============ 2. 组反查 ============
console.log('\n[2] 课程 → 组 反查');
eq('58162 属于多媒体方向', core.groupOfCourse('58162').group, 'module2-multimedia');
eq('58071 属于交互方向', core.groupOfCourse('58071').group, 'module2-interaction');
eq('不存在的课程返回 null', core.groupOfCourse('99999'), null);
eq('必修课不在任何选修组', core.groupOfCourse('75005'), null);

// ★ 之前归错的三门课，现在必须在「其他」组
eq('58015 脑与认知基础属于其他', core.groupOfCourse('58015').group, 'major-other');
eq('58134 多模态数据挖掘属于其他', core.groupOfCourse('58134').group, 'major-other');
eq('58059 计算方法属于其他', core.groupOfCourse('58059').group, 'major-other');
ok('脑与认知基础不再属于多媒体方向',
  !G.find((g) => g.group === 'module2-multimedia').courses.includes('58015'));
ok('多模态数据挖掘不再属于多媒体方向',
  !G.find((g) => g.group === 'module2-multimedia').courses.includes('58134'));
ok('计算方法不再属于实用技术',
  !G.find((g) => g.group === 'module1-practice').courses.includes('58059'));
// 实践选修也有分类
eq('58145 属于实践-程序语言', core.groupOfCourse('58145').group, 'practice-module1-programming');
eq('58160 属于实践-其他', core.groupOfCourse('58160').group, 'practice-other');

// ============ 3. 空计划校验 ============
console.log('\n[3] 空计划');
let r = core.evaluateSelection(plan, []);
ok('空计划判定为不满足', r.ok === false);
ok('有阻塞项', r.blockingCount > 0, `blocking=${r.blockingCount}`);
ok('有需人工确认项（通识）', r.manualCount > 0, `manual=${r.manualCount}`);
eq('已选 0 门', r.pickedCount, 0);
eq('专业选修 0 学分', r.totals.majorCredits, 0);

// ============ 4. 学分累计 ============
console.log('\n[4] 学分累计');
// 58058 Python(2) + 58144 面向对象(2)
r = core.evaluateSelection(plan, ['58058', '58144']);
eq('专业选修合计 4 学分', r.totals.majorCredits, 4);
const progGroup = r.requirements.find((x) => x.id === 'module1-programming');
ok('程序语言组已满足（≥2）', progGroup.ok === true, progGroup.message);
eq('程序语言组学分', progGroup.credits, 4);

// ============ 5. 方向互斥 ============
console.log('\n[5] 方向互斥');
r = core.evaluateSelection(plan, ['58162']);
const d1 = r.requirements.find((x) => x.id === 'module2-direction');
ok('只选一个方向不报冲突', d1.conflict === null);

r = core.evaluateSelection(plan, ['58162', '58071']);
const d2 = r.requirements.find((x) => x.id === 'module2-direction');
ok('两个方向都选 -> 冲突', d2.conflict !== null);
ok('冲突时整体不通过', r.ok === false);
ok('冲突提示里包含"方向"', /方向/.test(d2.conflict.message));

// ============ 6. canPick ============
console.log('\n[6] canPick 校验');
eq('已选则拒绝', core.canPick(plan, ['58058'], '58058').code, 'ALREADY_PICKED');
eq('必修课拒绝', core.canPick(plan, [], '75005').code, 'NOT_ELECTIVE');
eq('不存在的课拒绝', core.canPick(plan, [], '99999').code, 'NOT_FOUND');
eq('课程组节点拒绝', core.canPick(plan, [], 'req-pe').code, 'NOT_A_COURSE');
ok('正常选修课允许', core.canPick(plan, [], '58058').ok === true);

const conflict = core.canPick(plan, ['58162'], '58071');
eq('跨方向选课被拒', conflict.code, 'DIRECTION_CONFLICT');
ok('拒绝时给出冲突课程列表', Array.isArray(conflict.conflicting) && conflict.conflicting.length > 0);

// 反向也要拦
eq('反向跨方向同样被拒', core.canPick(plan, ['58071'], '58162').code, 'DIRECTION_CONFLICT');

// ============ 7. 学期学分上限 ============
console.log('\n[7] 单学期学分上限');
// 第 3 学期课程：58072(2) 58101(2) 58006(2) 58112(2) 58059(2) 58162(3) 58060(2) 58068(2)
// 累加到超过 30 应被拒
const sem3 = ['58072', '58101', '58006', '58112', '58059', '58162', '58060', '58068'];
const over = core.canPick(plan, sem3, '58015'); // 58015 在第 5 学期，不影响
ok('不同学期不触发上限', over.ok === true, over.reason);

// ============ 8. 实践选修 ============
console.log('\n[8] 实践选修');
r = core.evaluateSelection(plan, ['58145', '58085', '58119', '58086', '58117']);
const prac = r.requirements.find((x) => x.id === 'practice-total');
eq('实践选修累计 5 学分', prac.credits, 5);
ok('未达 10 学分要求', prac.ok === false);

// ============ 9. 存储层：3 个上限 ============
console.log('\n[9] 计划存储：数量上限');
try { fs.unlinkSync(process.env.JAVIS_PLANS_PATH); } catch {}
let list = PlanStore.ensureDefault(SID);
eq('首次自动创建 1 个', list.length, 1);
ok('自动创建的计划是激活状态', list[0].active === true);

const c1 = PlanStore.create(SID, { name: 'B' });
const c2 = PlanStore.create(SID, { name: 'C' });
ok('可以创建到 3 个', c1.ok && c2.ok);
const c3 = PlanStore.create(SID, { name: 'D' });
ok('第 4 个被拒绝', c3.ok === false);
eq('拒绝码正确', c3.code, 'LIMIT_PLANS');

// ============ 10. 存储层：重名与校验 ============
console.log('\n[10] 计划存储：名称校验');
const dup = PlanStore.create(SID, { name: 'B' });
eq('重名被拒', dup.code, 'LIMIT_PLANS'); // 已满，先命中的是上限
// 删一个再测重名
PlanStore.remove(SID, c2.plan.id);
const dup2 = PlanStore.create(SID, { name: 'B' });
eq('重名被拒（同名）', dup2.code, 'DUPLICATE_NAME');

const longName = PlanStore.create(SID, { name: 'x'.repeat(50) });
ok('超长名称被拒', longName.ok === false);

// ============ 11. 存储层：课程操作 ============
console.log('\n[11] 计划存储：课程增删');
const activePlan = PlanStore.listFor(SID).find((p) => p.active);
let setRes = PlanStore.setCourses(SID, activePlan.id, ['58058', '58144']);
ok('设置课程成功', setRes.ok === true);
eq('课程已写入', PlanStore.getById(SID, activePlan.id).courseIds, ['58058', '58144']);

// 去重
PlanStore.setCourses(SID, activePlan.id, ['58058', '58058', '58144']);
eq('重复课程号自动去重', PlanStore.getById(SID, activePlan.id).courseIds.length, 2);

// 单门增删
PlanStore.toggleCourse(SID, activePlan.id, '58162', true);
ok('单门添加成功', PlanStore.getById(SID, activePlan.id).courseIds.includes('58162'));
PlanStore.toggleCourse(SID, activePlan.id, '58162', false);
ok('单门移除成功', !PlanStore.getById(SID, activePlan.id).courseIds.includes('58162'));

// 清空
PlanStore.clear(SID, activePlan.id);
eq('清空后为空', PlanStore.getById(SID, activePlan.id).courseIds, []);

// ============ 12. 存储层：激活切换 ============
console.log('\n[12] 计划存储：激活切换');
const all = PlanStore.listFor(SID);
eq('当前 2 个计划', all.length, 2);
const target = all.find((p) => !p.active);
PlanStore.activate(SID, target.id);
const after = PlanStore.listFor(SID);
eq('激活已切换', after.find((p) => p.active).id, target.id);
eq('同时只有一个激活', after.filter((p) => p.active).length, 1);

// ============ 13. 存储层：删除保护 ============
console.log('\n[13] 计划存储：删除保护');
const cur = PlanStore.listFor(SID);
PlanStore.remove(SID, cur.find((p) => !p.active).id);
const one = PlanStore.listFor(SID);
eq('删到只剩 1 个', one.length, 1);
const lastDel = PlanStore.remove(SID, one[0].id);
ok('拒绝删除最后一个', lastDel.ok === false);
eq('拒绝码正确', lastDel.code, 'LAST_PLAN');

// ============ 14. 复制计划 ============
console.log('\n[14] 复制计划');
const base = PlanStore.listFor(SID)[0];
PlanStore.setCourses(SID, base.id, ['58058']);
const dupRes = PlanStore.duplicate(SID, base.id);
ok('复制成功', dupRes.ok === true);
eq('副本课程与原计划一致', dupRes.plan.courseIds, ['58058']);
ok('副本名称不同于原计划', dupRes.plan.name !== base.name);

// ============ 15. 持久化 ============
console.log('\n[15] 持久化');
ok('数据文件已落盘', fs.existsSync(process.env.JAVIS_PLANS_PATH));
const raw = JSON.parse(fs.readFileSync(process.env.JAVIS_PLANS_PATH, 'utf-8'));
ok('文件结构合法', Array.isArray(raw.plans) && typeof raw.version === 'number');

// 清理
try { fs.unlinkSync(process.env.JAVIS_PLANS_PATH); } catch {}

console.log('\n' + '='.repeat(48));
console.log(`通过 ${pass} / 失败 ${fail}`);
if (fail) {
  console.log('\n失败项:');
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('全部通过 ✓');
