/**
 * 先修课程推荐 · 单元测试
 * 用法: node tests/recommend.js
 *
 * 覆盖：
 *   1. 三个演示画像的推荐差异（新生 / 大三 / 预警）
 *   2. 先修满足才推荐；先修未满足只进"被先修卡住"预览
 *   3. 已修完的课不再推荐；在当前计划里已选的不再推荐
 *   4. 挂科课程优先重修
 *   5. 每条推荐都有可读理由（可解释）
 *   6. 确定性：同样输入得到同样输出（规则引擎，无随机）
 *   7. 选修组缺口（evaluateGroupNeeds）口径
 *   8. 计划里选了课 → 推荐清单与 groupNeeds 同步变化
 */

const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const core = require(path.join(ROOT, 'packages/kg-core/src'));
const { MockProvider } = require(path.join(ROOT, 'packages/providers/src/mock/mock-provider'));
const plan = require(path.join(ROOT, 'infra/seed/plan/zstu-2024-0809/extracted.fixed.json'));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}
function eq(name, a, b) {
  ok(name, JSON.stringify(a) === JSON.stringify(b), `期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
}

const recFresh = MockProvider.getRecords('demo-freshman');
const recJunior = MockProvider.getRecords('demo-junior');
const recWarning = MockProvider.getRecords('demo-warning');

function truthy(name, cond) { ok(name, !!cond); }

// ============ 1. 三个演示画像都能产出推荐 ============
console.log('\n[1] 三个演示画像都能产出推荐');
const rF = core.recommendCourses(plan, recFresh, { limit: 10 });
const rJ = core.recommendCourses(plan, recJunior, { limit: 10 });
const rW = core.recommendCourses(plan, recWarning, { limit: 10 });

for (const [name, r] of [['新生', rF], ['大三', rJ], ['预警', rW]]) {
  ok(`${name}有推荐清单`, Array.isArray(r.items) && r.items.length > 0);
  ok(`${name}有汇总说明`, typeof r.summary === 'string' && r.summary.length > 0);
  eq(`${name}标注规则引擎`, r.meta.engine, 'rule-based');
  ok(`${name}每条推荐都有理由`,
    r.items.every((it) => Array.isArray(it.reasons) && it.reasons.length > 0),
    JSON.stringify(r.items.slice(0, 1)));
  ok(`${name}每条推荐都有分数`,
    r.items.every((it) => typeof it.score === 'number'));
}
eq('新生当前学期 = 1', rF.meta.currentSemester, 1);
eq('大三当前学期 = 5', rJ.meta.currentSemester, 5);
eq('预警当前学期 = 5', rW.meta.currentSemester, 5);

// ============ 2. 已修完的课不再推荐 ============
console.log('\n[2] 已通过 / 在修 / 已选的课不重复推荐');
const passedIds = Object.entries(recJunior)
  .filter(([, r]) => r.status === 'passed')
  .map(([id]) => id);
ok('大三确实有已通过课程', passedIds.length > 0);
ok('已通过的课不出现在推荐里',
  rJ.items.every((it) => !passedIds.includes(it.courseId)),
  JSON.stringify(rJ.items.map((it) => it.courseId)));

const statusOf = (id) => (recJunior[id] || {}).status;
ok('在修课程不应排在最前（被扣分）',
  !rJ.items.slice(0, 3).some((it) => statusOf(it.courseId) === 'ongoing'),
  JSON.stringify(rJ.items.slice(0, 5).map((it) => [it.courseId, it.score])));

// 计划里已选的课排除
const firstPick = rJ.items[0].courseId;
const rJPicked = core.recommendCourses(plan, recJunior, { pickedIds: [firstPick], limit: 10 });
ok('计划里已选的课不再推荐',
  rJPicked.items.every((it) => it.courseId !== firstPick),
  firstPick);
eq('已选计数写入 meta', rJPicked.meta.pickedCount, 1);

// ============ 3. 挂科课程优先重修 ============
console.log('\n[3] 挂科课程优先重修');
const failedInWarning = Object.entries(recWarning)
  .filter(([, r]) => r.status === 'failed')
  .map(([id]) => id);
ok('预警画像确实有挂科', failedInWarning.length > 0);
const warningFailedRecs = rW.items.filter((it) => it.failed);
ok('预警的推荐里有挂科重修项', warningFailedRecs.length > 0);
eq('挂科项排在推荐最前',
  rW.items.filter((it) => it.failed).map((it) => it.courseId),
  rW.items.slice(0, warningFailedRecs.length).map((it) => it.courseId));
ok('挂科项的理由说明"挂科待重修"',
  warningFailedRecs.every((it) => it.reasons.some((x) => x.includes('挂科'))));
ok('挂科项的分数高于同画像的普通推荐',
  warningFailedRecs.length > 0 &&
  warningFailedRecs[0].score > (rW.items.find((it) => !it.failed) || { score: 0 }).score);
ok('挂科项带 failed 标记', warningFailedRecs.every((it) => it.failed === true));
ok('汇总提示重修', rW.summary.includes('重修'), rW.summary);

// ============ 4. 先修约束 ============
console.log('\n[4] 先修：只有已通过才算满足');
const prereqEdge = plan.edges.find((e) => e.type === 'PREREQ');
ok('培养方案里存在先修边', !!prereqEdge);
const src = prereqEdge.from;
const dst = prereqEdge.to;

// 构造"只缺 src 的先修"：把 dst 的其他先修都视为已通过，把 src 标记为未通过
const closure = core.prereqClosure(dst, plan.edges);
const synthetic = {};
for (const p of closure) {
  if (p !== src) synthetic[p] = { status: 'passed', score: 85, gpa: 3.5 };
}
const rBlocked = core.recommendCourses(plan, synthetic, { limit: 50 });
ok('先修未满足的课不会进推荐清单',
  rBlocked.items.every((it) => it.courseId !== dst),
  dst);
ok('它会出现在"被先修卡住"预览里',
  rBlocked.blockedPreview.some((b) => b.courseId === dst));
const blockEntry = rBlocked.blockedPreview.find((b) => b.courseId === dst);
truthy('预览写明了缺哪门先修',
  blockEntry && blockEntry.unmetPrereqs.includes((plan.nodes.find((n) => n.id === src) || {}).name));

// 把 src 通过后，dst 变成可推荐（先修已满足）
synthetic[src] = { status: 'passed', score: 85, gpa: 3.5 };
const rAfter = core.recommendCourses(plan, synthetic, { limit: 50 });
ok('先修通过后目标课可被推荐',
  rAfter.items.some((it) => it.courseId === dst),
  dst);
const itAfter = rAfter.items.find((it) => it.courseId === dst);
ok('推荐理由写明"先修课程已通过"',
  itAfter && itAfter.reasons.some((x) => x.includes('先修')));

// 在修不算通过：把 src 改成 ongoing，dst 应重新被阻塞
synthetic[src] = { status: 'ongoing' };
const rOngoing = core.recommendCourses(plan, synthetic, { limit: 50 });
ok('先修是"在修"时目标课仍被阻塞（未出成绩不算通过）',
  !rOngoing.items.some((it) => it.courseId === dst) &&
  rOngoing.blockedPreview.some((b) => b.courseId === dst),
  dst);

// 挂科不算通过
synthetic[src] = { status: 'failed', score: 40 };
const rFailed = core.recommendCourses(plan, synthetic, { limit: 50 });
ok('先修挂科时目标课仍被阻塞',
  !rFailed.items.some((it) => it.courseId === dst), dst);

// ============ 5. 确定性 ============
console.log('\n[5] 确定性：同样输入 → 同样输出');
const rJ2 = core.recommendCourses(plan, recJunior, { limit: 10 });
eq('两次调用结果完全一致', JSON.stringify(rJ), JSON.stringify(rJ2));
ok('推荐各字段完备',
  ['courseId', 'name', 'credit', 'semester', 'nature', 'state', 'failed', 'ongoing',
    'prerequisiteIds', 'unmetPrereqs', 'unlocks', 'score', 'reasons']
    .every((k) => rJ.items.every((it) => k in it)),
  JSON.stringify(Object.keys(rJ.items[0])));

// limit 生效
eq('limit=3 只返回 3 条', core.recommendCourses(plan, recJunior, { limit: 3 }).items.length, 3);
eq('limit=1 只返回 1 条', core.recommendCourses(plan, recJunior, { limit: 1 }).items.length, 1);
ok('limit 非法值回落到默认 8 条',
  core.recommendCourses(plan, recJunior, { limit: 'abc' }).items.length <= 8);

// ============ 6. 学期匹配 ============
console.log('\n[6] 学期匹配：更早未修 / 下学期 优先于更远的学期');
const semOf = (it) => it.semester;
// 大三（第 5 学期）的推荐：挂科重修（第 2 学期）排最前，接着是第 6 学期（下学期）的必修，
// 再往后才是第 7/8 学期 —— 不能跳过"马上该修的"先去推很远的课。
const topSem = semOf(rJ.items[0]);
ok('第一门推荐来自当前或更早学期（挂科重修）', topSem <= rJ.meta.currentSemester, String(topSem));

// 非在修项的学期顺序应单调不减（同分时按学期排）
const nonOngoing = rJ.items.filter((it) => !it.ongoing).map(semOf);
ok('推荐顺序按学期推进（不跳过下学期先去推更远的）',
  nonOngoing.every((s, i) => i === 0 || s >= nonOngoing[i - 1]),
  JSON.stringify(nonOngoing));
ok('下学期（第 6 学期）的必修课优先于第 7/8 学期',
  Math.max(...rJ.items.slice(0, 6).filter((it) => !it.ongoing).map(semOf)) <= 6,
  JSON.stringify(rJ.items.slice(0, 6).map(semOf)));
ok('相邻学期的必修课被明确标注（有分数加成）',
  rJ.items.some((it) => it.reasons.some((x) => /下学期|尚未修完/.test(x))),
  JSON.stringify(rJ.items.slice(0, 5).map((it) => it.reasons)));

// 在修课程不应挤进推荐前列（它们已经在这个学期修了）
const firstOngoingAt = rJ.items.findIndex((it) => it.ongoing);
const lastNonOngoingAt = rJ.items.reduce((acc, it, i) => (it.ongoing ? acc : i), -1);
ok('在修课程排在所有可行动推荐之后',
  firstOngoingAt === -1 || firstOngoingAt > lastNonOngoingAt,
  `firstOngoingAt=${firstOngoingAt} lastNonOngoingAt=${lastNonOngoingAt}`);

// ============ 7. 选修组缺口 ============
console.log('\n[7] 选修组缺口（evaluateGroupNeeds）');
const needsEmpty = core.evaluateGroupNeeds(plan, {}, []);
ok('空记录时每个组都有缺口',
  Object.keys(needsEmpty).length === core.ALL_ELECTIVE_GROUPS.length);
ok('没有选修学分时，每组缺口 = 门槛',
  core.ALL_ELECTIVE_GROUPS.every((g) => needsEmpty[g.group] === g.minCredits),
  JSON.stringify(needsEmpty));
ok('缺口是数字且不为负',
  Object.values(needsEmpty).every((v) => typeof v === 'number' && v >= 0));

// 修完某组的一门课，该组缺口减少
const progGroup = core.MAJOR_ELECTIVE_GROUPS.find((g) => g.group === 'module1-programming');
const oneCourse = plan.nodes.find((n) => n.id === progGroup.courses[0]);
const needsPassed = core.evaluateGroupNeeds(plan, { [oneCourse.id]: { status: 'passed', score: 80, gpa: 3 } }, []);
ok('通过一门课后该组缺口减少',
  needsPassed[progGroup.group] <= needsEmpty[progGroup.group] &&
  (oneCourse.credit > 0 ? needsPassed[progGroup.group] < needsEmpty[progGroup.group] : true),
  `${progGroup.group}: ${needsEmpty[progGroup.group]} → ${needsPassed[progGroup.group]}`);

// 预选（未出成绩）也计入完成度
const needsPicked = core.evaluateGroupNeeds(plan, {}, [oneCourse.id]);
ok('预选也计入完成度（缺口同样减少）',
  needsPicked[progGroup.group] < needsEmpty[progGroup.group],
  `${needsEmpty[progGroup.group]} → ${needsPicked[progGroup.group]}`);

// 推荐里使用 groupNeeds：缺得越多，相关选修课越占优
const needsForJunior = core.evaluateGroupNeeds(plan, recJunior, []);
const recWithNeeds = core.recommendCourses(plan, recJunior, { limit: 20, groupNeeds: needsForJunior });
const recWithoutNeeds = core.recommendCourses(plan, recJunior, { limit: 20 });
ok('传入 groupNeeds 后，选修相关推荐带"还差学分"理由',
  recWithNeeds.items.some((it) => it.reasons.some((x) => x.includes('还差'))),
  JSON.stringify(recWithNeeds.items.slice(0, 3).map((it) => it.reasons)));
ok('groupNeeds 会影响分数',
  JSON.stringify(recWithNeeds.items.map((it) => it.score)) !==
  JSON.stringify(recWithoutNeeds.items.map((it) => it.score)));

// ============ 8. 大一出炉：计划里选了课，推荐变化 ============
console.log('\n[8] 计划已选课程会改变推荐');
const someCourse = rF.items[0].courseId;
const rFPicked = core.recommendCourses(plan, recFresh, { pickedIds: [someCourse], limit: 10 });
ok('选了第一门后它不再出现',
  rFPicked.items.every((it) => it.courseId !== someCourse));
eq('候选数减少 1', rFPicked.meta.candidates, rF.meta.candidates - 1);

// ============ 9. 异常输入不崩 ============
console.log('\n[9] 异常输入不崩');
ok('空方案不崩', core.recommendCourses({ nodes: [], edges: [] }, {}, {}).items.length === 0);
ok('空记录不崩', core.recommendCourses(plan, {}, {}).items.length > 0);
ok('null 记录不崩', core.recommendCourses(plan, null, {}).items.length > 0);
ok('未知课程不崩', core.recommendCourses(plan, { nope: { status: 'passed' } }, {}).items.length > 0);
const rLimit = core.recommendCourses(plan, recJunior, { limit: 9999 });
ok('超大 limit 被夹到 50 以内', rLimit.items.length <= 50);

// ============ 汇总 ============
console.log('\n' + '='.repeat(48));
console.log(`通过 ${pass} / 失败 ${fail}`);
if (fail) {
  console.log('\n失败项:');
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('全部通过 ✓');
