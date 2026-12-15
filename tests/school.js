/**
 * 校历 + 课表 测试
 * 用法: node tests/school.js
 *
 * 覆盖三件事：
 *   ① 纯逻辑：课表展开、周次映射、假期/考试判定、路径可配置
 *   ② 数据正确性：直接用课程表核对**上课次数**（16/11/4 这类），防止解析静默丢行
 *   ③ 端到端：/api/day 与 /api/calendar 真的把课程和校历事件带出来
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const core = require(path.join(ROOT, 'packages/kg-core/src'));
const paths = require(path.join(ROOT, 'packages/providers/src/paths'));
const { getSchoolData, readDataFile } = require(path.join(ROOT, 'packages/providers/src/school-loader'));

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}
function eq(name, a, b) { ok(name, a === b, `期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log('\n=== 校历 + 课表 测试 ===');

  // ---------- [1] 路径可配置 ----------
  console.log('\n[1] 路径可配置（环境变量可覆盖）');
  const defCal = paths.calendarPath();
  const defSch = paths.schedulePath();
  ok('默认校历路径指向 infra/seed/school/calendar.json', /infra[\\/]seed[\\/]school[\\/]calendar\.json$/.test(defCal), defCal);
  ok('默认课表路径指向 infra/seed/school/schedule.json', /infra[\\/]seed[\\/]school[\\/]schedule\.json$/.test(defSch), defSch);

  process.env.JAVIS_CALENDAR_PATH = 'D:/tmp/x-cal.json';
  process.env.JAVIS_SCHEDULE_PATH = 'D:/tmp/x-sch.json';
  eq('JAVIS_CALENDAR_PATH 覆盖生效', paths.calendarPath(), 'D:/tmp/x-cal.json');
  eq('JAVIS_SCHEDULE_PATH 覆盖生效', paths.schedulePath(), 'D:/tmp/x-sch.json');
  eq('CALENDAR_PATH getter 与函数一致', paths.CALENDAR_PATH, 'D:/tmp/x-cal.json');
  eq('SCHEDULE_PATH getter 与函数一致', paths.SCHEDULE_PATH, 'D:/tmp/x-sch.json');
  // 指向不存在的文件应当降级而不是抛错
  const missing = getSchoolData({ force: true });
  ok('路径不存在时降级而不抛错', missing.degraded === true);
  ok('降级时仍返回可用的空结构', Array.isArray(missing.schedule.sessions) && missing.calendar.byDate instanceof Map);
  ok('降级信息里带上具体路径', !missing.sources.calendar.ok && /x-cal\.json/.test(missing.sources.calendar.error), missing.sources.calendar.error);
  delete process.env.JAVIS_CALENDAR_PATH;
  delete process.env.JAVIS_SCHEDULE_PATH;
  eq('取消环境变量后回到默认', paths.schedulePath(), defSch);

  // ---------- [2] 真实数据加载 ----------
  console.log('\n[2] 默认数据加载');
  const s = getSchoolData({ force: true });
  ok('校历与课表都读取成功', s.ok && !s.degraded, JSON.stringify(s.sources));
  ok('校历有 2 个学期', s.calendar.terms.length === 2, `实际 ${s.calendar.terms.length}`);
  eq('第一学期名', s.calendar.terms[0].name, '2026-2027第一学期');
  eq('第二学期名', s.calendar.terms[1].name, '2026-2027第二学期');
  ok('课表识别出 12 门课', s.schedule.courses.length === 12, `实际 ${s.schedule.courses.length}`);
  ok('课表展开出 158 次课', s.schedule.sessions.length === 158, `实际 ${s.schedule.sessions.length}`);
  eq('覆盖 64 个上课日', s.schedule.dateCount, 64);
  ok('所有 session 的日期都合法', s.schedule.sessions.every((x) => core.isValidDateKey(x.date)));

  // ---------- [3] 与课表原文核对次数（防静默丢行） ----------
  console.log('\n[3] 逐门课次数与课表原文核对');
  // 期望值来自课表 PDF 的"周次"字段：N 周即有 N 次（1-16周 → 16 次）
  const EXPECT = {
    '音视频信号处理': 16,
    '知识图谱与认知智能': 16,
    '软件工程与测试': 16,
    '口语与写作': 16,
    '排球(初级)': 16,
    '操作系统': 16,
    '数据信息安全': 16,
    '毛泽东思想和中国特色社会主义理论体系概论': 16,
    '中华民族共同体概论': 11, // 2-12周
    '幸福学之运用': 11,       // 2-12周
    '大学生就业指导': 4,      // 9-12周
    '身体素质课1': 4,         // 7-10周
  };
  const actual = {};
  for (const x of s.schedule.sessions) actual[x.name] = (actual[x.name] || 0) + 1;
  let mismatch = 0;
  for (const [name, n] of Object.entries(EXPECT)) {
    if (actual[name] !== n) {
      mismatch++;
      console.log(`      ${name}: 期望 ${n}，实际 ${actual[name]}`);
    }
  }
  ok('12 门课的上课次数全部与课表周次一致', mismatch === 0, `${mismatch} 门不符`);
  eq('总次数 = 各门之和', s.schedule.sessions.length, Object.values(EXPECT).reduce((a, b) => a + b, 0));

  // ---------- [4] 星期与节次 ----------
  console.log('\n[4] 星期与节次');
  const mon = core.sessionsOn(s.schedule, '2026-09-14');
  eq('2026-09-14（第 1 周周一）有 3 门课', mon.length, 3);
  ok('周一课程含音视频信号处理', mon.some((x) => x.name === '音视频信号处理'));
  ok('音视频信号处理是 3-4 节', mon.filter((x) => x.name === '音视频信号处理')[0].periodLabel === '3-4节');
  eq('2026-09-15（周二）有 2 门课', core.sessionsOn(s.schedule, '2026-09-15').length, 2);
  eq('2026-09-16（周三）无课', core.sessionsOn(s.schedule, '2026-09-16').length, 0);
  eq('2026-09-20（周日）无课', core.sessionsOn(s.schedule, '2026-09-20').length, 0);
  ok('同一天内课程按节次升序', (() => {
    for (const list of s.schedule.byDate.values()) {
      for (let i = 1; i < list.length; i++) {
        if (list[i - 1].startPeriod > list[i].startPeriod) return false;
      }
    }
    return true;
  })());
  eq('课程 weekday 与日期一致（周一）', core.calendarWeekday('2026-09-14'), 1);
  eq('课程 weekday 与日期一致（周日）', core.calendarWeekday('2026-09-20'), 7);

  // ---------- [5] 周次映射 ----------
  console.log('\n[5] 教学周映射');
  const w1 = core.weekInfoOf(s.calendar, '2026-09-14');
  eq('第 1 周周一的 weekNo', w1.weekNo, 1);
  ok('第 1 周是教学周', w1.isTeaching === true);
  const w14 = core.weekInfoOf(s.calendar, '2026-12-16');
  eq('2026-12-16 属于第 14 教学周', w14.weekNo, 14);
  const w17 = core.weekInfoOf(s.calendar, '2027-01-04');
  eq('2027-01-04 属于第 17 教学周', w17.weekNo, 17);
  // 第二学期有字符串周号 "pre"
  const pre = core.weekInfoOf(s.calendar, '2027-02-24');
  ok('第二学期报到准备周(week_no="pre")被保留', pre !== null && pre.weekNo === 'pre', JSON.stringify(pre));
  ok('pre 周不算教学周', pre.isTeaching === false);
  // 注意：第二学期把暑假也编成了周（18~27 周，remark="暑假"），
  // 这些周**有数字周号**，所以 weekInfoOf 不返回 null；判"是否教学周"要看 isTeaching。
  const summer = core.weekInfoOf(s.calendar, '2027-08-15');
  ok('暑假所在周仍有周号（校历确实这样编号）', summer !== null && summer.numeric === 24, JSON.stringify(summer));
  ok('但暑假的周不算教学周', summer.isTeaching === false);
  ok('完全不在周次表里的日期没有周次', core.weekInfoOf(s.calendar, '2030-01-01') === null);

  // ---------- [6] 假期 / 考试判定 ----------
  console.log('\n[6] 假期与考试判定');
  const vac = s.calendar.vacations;
  ok('推出寒假区间', vac.some((v) => v.name === '寒假'), JSON.stringify(vac));
  ok('推出暑假区间', vac.some((v) => v.name === '暑假'));
  const winter = vac.find((v) => v.name === '寒假');
  eq('寒假起于 2027-01-23', winter.start, '2027-01-23');
  ok('寒假止于第二学期开始前一天', winter.end === '2027-02-21', winter.end);

  eq('2026-10-01 国庆是 break', core.periodKindOf(s.calendar, '2026-10-01'), 'break');
  eq('2027-01-01 元旦是 break', core.periodKindOf(s.calendar, '2027-01-01'), 'break');
  eq('2027-07-05 暑假内是 break', core.periodKindOf(s.calendar, '2027-07-05'), 'break');
  eq('2027-01-04 复习考试是 exam', core.periodKindOf(s.calendar, '2027-01-04'), 'exam');
  eq('2026-09-14 普通教学周是 term', core.periodKindOf(s.calendar, '2026-09-14'), 'term');
  // 关键回归：第 16 周 remark="元旦"，但 12-28/12-31 照常上课，绝不能被染成假期
  eq('12-28 不是假期（周备注"元旦"不得外溢）', core.periodKindOf(s.calendar, '2026-12-28'), 'term');
  eq('12-31 不是假期（同上）', core.periodKindOf(s.calendar, '2026-12-31'), 'term');
  eq('2026-11-16 普通教学周是 term', core.periodKindOf(s.calendar, '2026-11-16'), 'term');

  // ---------- [7] 课表导入不受节假日影响 ----------
  console.log('\n[7] 课表导入不受节假日影响（需求明确）');
  // 需求原文：「课表导入不受节假日影响，但日历内可标出该日是节假日」
  // 即：假期那天课表排了课就照常返回，节假日只在校历一侧标出。
  ok('元旦当天课表照常有课（不做节假日过滤）', core.sessionsOn(s.schedule, '2027-01-01').length > 0,
    `${core.sessionsOn(s.schedule, '2027-01-01').length} 门`);
  ok('国庆当天课表照常有课', core.sessionsOn(s.schedule, '2026-10-01').length > 0);
  ok('中秋当天课表照常有课', core.sessionsOn(s.schedule, '2026-09-25').length > 0);
  ok('同一天在校历里仍被标为假期（日历可标出）', core.periodKindOf(s.calendar, '2027-01-01') === 'break');
  eq('国庆在校历里也是假期', core.periodKindOf(s.calendar, '2026-10-01'), 'break');
  // 曾经有个 holidayConflicts() 把这种"冲突"当异常报出来，
  // 既然课表导入本就不该受节假日影响，那是预期行为，接口已不再暴露该字段。
  ok('已移除"假期冲突"概念（不再当异常报出）', typeof core.holidayConflicts === 'undefined');
  const dayNy = await (async () => {
    const PORT7 = 8816;
    const srv7 = spawn(process.execPath, [path.join(ROOT, 'apps/api/src/server.js')], {
      cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: String(PORT7) },
    });
    try {
      let up = false;
      for (let i = 0; i < 30; i++) {
        await sleep(300);
        try { if ((await fetch(`http://127.0.0.1:${PORT7}/api/health`)).ok) { up = true; break; } } catch {}
      }
      if (!up) return null;
      return await (await fetch(`http://127.0.0.1:${PORT7}/api/day?date=2027-01-01`)).json();
    } finally { srv7.kill(); }
  })();
  ok('/api/day 仍返回元旦当天的课（不过滤）', dayNy && dayNy.sessions.length > 0, JSON.stringify(dayNy && dayNy.sessions.length));
  ok('/api/day 同时标出该日是假期', dayNy && dayNy.periodKind === 'break');
  ok('/api/day 不再返回 holidayConflict 字段', dayNy && !('holidayConflict' in dayNy));

  // ---------- [7.5] 校历格式宽容性（校历格式无法保证） ----------
  console.log('\n[7.5] 校历格式宽容性（校历格式无法保证，课表格式可以）');
  // 课表来自固定模板，所以不测别名；校历可能被手工维护，必须能吃多种写法。
  eq('接受 term_name', core.normalizeCalendar({ terms: [{ term_name: 'A', weeks: [] }] }).terms.length, 1);
  eq('接受 name 别名', core.normalizeCalendar({ terms: [{ name: 'A', weeks: [] }] }).terms.length, 1);
  eq('接受 events 别名', core.normalizeCalendar({ terms: [{ term_name: 'A', events: [{ date: '2026-01-01', content: 'x' }] }] }).byDate.size, 1);
  eq('接受 text 作为事件内容', core.normalizeCalendar({ terms: [{ term_name: 'A', events: [{ date: '2026-01-01', text: 'x' }] }] }).byDate.size, 1);
  eq('接受 week_list 别名', core.normalizeCalendar({ terms: [{ term_name: 'A', week_list: [{ week: 1, from: '2026-01-01', to: '2026-01-07' }] }] }).weeks.length, 1);
  eq('没有 terms 包裹时接受单个学期对象',
    core.normalizeCalendar({ term_name: 'A', weeks: [{ week_no: 1, start: '2026-01-01', end: '2026-01-07' }] }).terms.length, 1);
  // 日期写法
  eq('日期 2026/9/10', core.toDateKeyLoose('2026/9/10'), '2026-09-10');
  eq('日期 2026.9.10', core.toDateKeyLoose('2026.9.10'), '2026-09-10');
  eq('日期 2026年9月10日', core.toDateKeyLoose('2026年9月10日'), '2026-09-10');
  eq('日期 20260910', core.toDateKeyLoose('20260910'), '2026-09-10');
  eq('日期 2026-1-1（单位数）', core.toDateKeyLoose('2026-1-1'), '2026-01-01');
  // 坏日期必须挡住，一个好日期也不能误伤
  eq('挡住 2026-02-30（格式对但不存在）', core.toDateKeyLoose('2026-02-30'), null);
  eq('挡住 2026-13-01', core.toDateKeyLoose('2026-13-01'), null);
  eq('闰年 2028-02-29 有效', core.toDateKeyLoose('2028-02-29'), '2028-02-29');
  eq('乱码返回 null', core.toDateKeyLoose('乱码'), null);
  // 看不懂的记录必须 report 出来，不能静默丢
  const warnBadDate = core.normalizeCalendar({ terms: [{ term_name: 'X', general_events: [{ date: '不是日期', content: '活动' }] }] });
  ok('无法识别的日期进 warnings（不静默丢弃）', warnBadDate.warnings.length >= 1 && /无法识别/.test(warnBadDate.warnings[0]), JSON.stringify(warnBadDate.warnings));
  const warnEmpty = core.normalizeCalendar({ terms: [{ term_name: 'X', general_events: [{ date: '2026-05-01' }] }] });
  ok('空事件内容进 warnings', warnEmpty.warnings.some((w) => /内容为空/.test(w)), JSON.stringify(warnEmpty.warnings));
  const warnNoName = core.normalizeCalendar({ terms: [{ general_events: [] }] });
  ok('学期没有名称进 warnings', warnNoName.warnings.some((w) => /没有名称/.test(w)), JSON.stringify(warnNoName.warnings));
  ok('完全空的校历给出明确提示', core.normalizeCalendar({}).warnings.length > 0);
  ok('合法校历没有 warnings', s.calendar.warnings.length === 0, JSON.stringify(s.calendar.warnings));
  // 键名别名不改变既有解析结果
  eq('别名写法解析出的事件日期与标准写法一致',
    [...core.normalizeCalendar({ terms: [{ name: 'A', events: [{ date: '2026/9/14', text: '开学' }] }] }).byDate.keys()][0],
    '2026-09-14');

  // ---------- [8] 脏数据不拖垮 ----------
  console.log('\n[8] 脏数据降级');
  const badCal = core.normalizeCalendar({ terms: [null, { term_name: '' }, { term_name: 'X', general_events: [{ date: 'bad', content: 'y' }, { date: '2026-01-01' }], weeks: [{ week_no: 1 }] }] });
  ok('校历：丢弃无名学期与坏日期', badCal.terms.length === 1 && badCal.byDate.size === 0);
  ok('校历：坏数据都进了 warnings', badCal.warnings.length >= 2, JSON.stringify(badCal.warnings));
  const badSch = core.normalizeSchedule({ sessions: [null, {}, { date: '2026-02-30', name: 'x' }, { date: '2026-03-01' }, { date: '2026-03-02', name: 'ok' }] });
  eq('课表：只保留合法且有名课程', badSch.sessions.length, 1);
  eq('课表：坏数据不进 byDate', badSch.byDate.size, 1);
  ok('normalizeSchedule(null) 不抛错', core.normalizeSchedule(null).sessions.length === 0);
  ok('normalizeCalendar(null) 不抛错', core.normalizeCalendar(null).terms.length === 0);
  ok('sessionsOn(null) 返回空数组', Array.isArray(core.sessionsOn(null, '2026-01-01')) && core.sessionsOn(null, '2026-01-01').length === 0);
  ok('eventsOn(null) 返回空数组', core.eventsOn(null, '2026-01-01').length === 0);

  // 非 JSON 路径要给明确提示（而不是静默当空数据）
  const pdfPath = path.join(os.tmpdir(), 'javiss-fake-' + process.pid + '.pdf');
  fs.writeFileSync(pdfPath, '%PDF-1.4\n', 'utf-8');
  process.env.JAVIS_SCHEDULE_PATH = pdfPath;
  const withPdf = getSchoolData({ force: true });
  ok('指向 PDF 时提示"不是 JSON"并给出转换命令',
    /不是 JSON/.test(withPdf.sources.schedule.error) && /pdf-to-schedule/.test(withPdf.sources.schedule.error),
    withPdf.sources.schedule.error);
  delete process.env.JAVIS_SCHEDULE_PATH;
  try { fs.unlinkSync(pdfPath); } catch {}

  // ---------- [9] 周视图 / 未来课 ----------
  console.log('\n[9] 周视图与未来课');
  const wk = core.weekView(s.schedule, '2026-09-16'); // 周三 -> 应回到该周周一
  eq('周视图固定 7 天', wk.length, 7);
  eq('周视图第一天是周一', wk[0].date, '2026-09-14');
  eq('周视图最后一天是周日', wk[6].date, '2026-09-20');
  ok('周视图带上每天的课', wk[0].sessions.length === 3 && wk[2].sessions.length === 0);
  const up = core.upcoming(s.schedule, '2026-09-14', 7);
  ok('未来 7 天里只返回有课的日子', up.every((u) => u.sessions.length > 0));
  ok('未来课按日期升序', up.every((u, i) => i === 0 || up[i - 1].date < u.date));

  // ---------- [10] 端到端 ----------
  console.log('\n[10] 端到端 /api/day 与 /api/calendar');
  const PORT = 8812;
  const srv = spawn(process.execPath, [path.join(ROOT, 'apps/api/src/server.js')], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: String(PORT) },
  });
  try {
    let up = false;
    for (let i = 0; i < 30; i++) {
      await sleep(300);
      try {
        const r = await fetch(`http://127.0.0.1:${PORT}/api/health`);
        if (r.ok) { up = true; break; }
      } catch {}
    }
    ok('服务已启动', up);

    const j = async (u) => (await fetch(`http://127.0.0.1:${PORT}${u}`)).json();

    const d1 = await j('/api/day?date=2026-09-14');
    eq('/api/day 返回 3 门课', d1.sessions.length, 3);
    ok('/api/day 带校历事件', d1.events.length === 1 && /开始上课/.test(d1.events[0].content), JSON.stringify(d1.events));
    eq('/api/day 的 weekNo', d1.week.weekNo, 1);
    eq('/api/day 的 periodKind', d1.periodKind, 'term');
    eq('/api/day 的 weekday', d1.weekday, 1);

    const d2 = await j('/api/day?date=2027-01-01');
    eq('/api/day 元旦是 break', d2.periodKind, 'break');
    ok('/api/day 仍返回课程（课表导入不受节假日影响）', d2.sessions.length > 0);
    ok('/api/day 不再有"假期冲突"字段', !('holidayConflict' in d2));
    ok('/api/day 带出寒假区间（该日在假期外的应为 null）', d2.vacation === null);

    const d3 = await j('/api/day?date=2027-02-01');
    ok('/api/day 寒假内给出 vacation 区间', d3.vacation && d3.vacation.name === '寒假', JSON.stringify(d3.vacation));

    const bad = await fetch(`http://127.0.0.1:${PORT}/api/day?date=2026-02-30`);
    eq('/api/day 对非法日期返回 400', bad.status, 400);

    const c = await j('/api/calendar?year=2026&month=9');
    ok('/api/calendar 不再降级', c.school.degraded === false);
    ok('/api/calendar 报告有课日期数', c.school.courseDateCount > 0, String(c.school.courseDateCount));
    const hasCourseCells = c.grid.cells.filter((x) => x.hasCourse);
    ok('月视图格子带 hasCourse 标记', hasCourseCells.length > 0, `${hasCourseCells.length} 个`);
    eq('9-14 格子 hasCourse', c.grid.cells.find((x) => x.date === '2026-09-14').hasCourse, true);
    eq('9-14 格子 courseCount', c.grid.cells.find((x) => x.date === '2026-09-14').courseCount, 3);
    eq('9-16 格子 hasCourse（周三无课）', c.grid.cells.find((x) => x.date === '2026-09-16').hasCourse, false);
    // 2026-09-30 属第 3 周（第 0 周是 09-07~09-13；09-14 起为第 1 周）
    const cell930 = c.grid.cells.find((x) => x.date === '2026-09-30');
    ok('格子带教学周号', cell930.weekNo === 3, String(cell930 && cell930.weekNo));
    const cell1001 = (await j('/api/calendar?year=2026&month=10')).grid.cells.find((x) => x.date === '2026-10-01');
    eq('10-01 格子 periodKind=break', cell1001.periodKind, 'break');
    ok('10-01 格子带事件简述', typeof cell1001.eventBrief === 'string' && cell1001.eventBrief.length > 0, cell1001.eventBrief);

    const c12 = await j('/api/calendar?year=2026&month=12');
    ok('12 月视图里 12-28 不是假期（回归）',
      c12.grid.cells.find((x) => x.date === '2026-12-28').periodKind === 'term');

    // 关键一致性回归：/api/calendar 的格子与 /api/day 对"同一天"必须给出相同判定。
    // 曾经格子用 monthMarks（只收特殊日）取 kind，导致普通教学周在格子里是 null、
    // 而 /api/day 说是 'term'，两个端点各说一套。
    let disagree = 0;
    for (const d of ['2026-09-14', '2026-09-30', '2026-10-01', '2026-12-16', '2026-12-28', '2027-01-01']) {
      const [yy, mm] = d.split('-').map(Number);
      const cm = await j(`/api/calendar?year=${yy}&month=${mm}`);
      const cell = cm.grid.cells.find((x) => x.date === d);
      const dd = await j(`/api/day?date=${d}`);
      if (!cell || cell.periodKind !== dd.periodKind) {
        disagree++;
        console.log(`      ${d}: 格子=${cell && cell.periodKind} / day=${dd.periodKind}`);
      }
    }
    eq('/api/calendar 与 /api/day 对同一天的 periodKind 完全一致', disagree, 0);
  } finally {
    srv.kill();
  }

  // ---------- [11] 给管理员的检查工具 ----------
  console.log('\n[11] 校历检查工具 tools/check-calendar.js');
  const tool = path.join(ROOT, 'tools/check-calendar.js');
  ok('检查工具存在', fs.existsSync(tool));
  const runTool = (extraArgs = []) => {
    const r = require('child_process').spawnSync(process.execPath, [tool, ...extraArgs], { cwd: ROOT, encoding: 'utf-8' });
    return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };
  const good = runTool(['--json']);
  eq('对合法校历退出码为 0', good.status, 0);
  ok('输出是合法 JSON', (() => { try { JSON.parse(good.out); return true; } catch { return false; } })());
  const parsed = JSON.parse(good.out);
  ok('报告里列出学期', parsed.stats.termCount === 2, String(parsed.stats.termCount));
  ok('报告里列出假期区间', parsed.stats.vacations.length >= 2, JSON.stringify(parsed.stats.vacations));
  ok('报告里有抽查判定', parsed.stats.spotCheck.length > 0);
  ok('合法校历的 warnings 为空', parsed.warnings.length === 0, JSON.stringify(parsed.warnings));

  // 坏校历：退出码非 0，且把问题逐条说出来
  const badFile = path.join(os.tmpdir(), `javiss-badcal-${process.pid}.json`);
  fs.writeFileSync(badFile, JSON.stringify({
    terms: [{ term_name: '坏学期', general_events: [{ date: '不是日期', content: '活动' }], weeks: [{ week_no: 1, start: '2026-05-01' }] }],
  }), 'utf-8');
  const badRun = runTool([badFile, '--json']);
  eq('对坏校历退出码为 1（便于 CI/管理员判断）', badRun.status, 1);
  const badReport = JSON.parse(badRun.out);
  ok('坏校历的问题被逐条列出', badReport.warnings.length >= 2, JSON.stringify(badReport.warnings));
  ok('问题里指出了具体位置（含学期名）', badReport.warnings.some((w) => w.includes('坏学期')), JSON.stringify(badReport.warnings));
  try { fs.unlinkSync(badFile); } catch {}

  const missRun = runTool([path.join(os.tmpdir(), 'javiss-nope-' + process.pid + '.json'), '--json']);
  eq('文件不存在时退出码为 1', missRun.status, 1);
  ok('文件不存在时给出明确错误', /文件不存在/.test(JSON.parse(missRun.out).parseError));

  // 别名键名的校历也要能通过检查（管理员换写法不该报错）
  const aliasFile = path.join(os.tmpdir(), `javiss-alias-${process.pid}.json`);
  fs.writeFileSync(aliasFile, JSON.stringify({
    title: '别名校历',
    terms: [{
      name: '甲学期',
      events: [{ date: '2026/9/14', text: '开学' }],
      week_list: [{ week: 1, from: '2026-09-14', to: '2026-09-20', note: '第一周' }],
    }],
  }), 'utf-8');
  const aliasRun = runTool([aliasFile, '--json']);
  eq('别名写法的校历也能通过检查', aliasRun.status, 0);
  eq('别名写法解析出的学期名', JSON.parse(aliasRun.out).stats.terms[0].name, '甲学期');
  try { fs.unlinkSync(aliasFile); } catch {}

  console.log('\n' + '='.repeat(48));
  console.log(`通过 ${pass} / 失败 ${fail}`);
  if (fail) {
    console.log('\n失败项:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('全部通过 ✓');
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
