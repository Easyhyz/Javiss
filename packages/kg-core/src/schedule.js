/**
 * 课表 —— 纯函数（零 IO）
 *
 * 数据来自 tools/pdf-to-schedule.js 生成的 JSON（结构见 infra/seed/school/schedule.json）：
 *   { title, term, courses: [...], sessions: [{date, week, periods, name, ...}], intensive: [...] }
 *
 * 关键设计：**sessions 是权威数据，courses 只是它的去重视图**。
 * 因为"某门课某天到底上不上"受周次、节假日影响，只有展开到具体日期才不会算错；
 * 反过来由 courses 现算日期，就必然要把周次逻辑再实现一遍（两份实现必然分歧）。
 *
 * 与项目既有约定的关系：课程号是主键（见 kg-core/index.js 的说明），
 * 但课表里同一门课可能按"教学班"分开，这里用 name + classId 作为稳定标识。
 *
 * ★ 格式确定性：课表只会来自固定的教务导出模板（见 tools/pdf-to-schedule.js），
 *   所以本模块的输入结构是**可控的**，不需要像校历那样做大量键名别名兼容。
 *   这里只做基本的防御（坏日期、缺课程名），不做"猜字段名"。
 */
const calendar = require('./calendar');

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 课程的稳定标识：同名不同教学班算不同课 */
function courseKey(c) {
  const name = String((c && c.name) || '').trim();
  const cls = String((c && c.classId) || '').trim();
  return cls ? `${name}#${cls}` : name;
}

/**
 * 规范化课表。脏数据一律跳过：课表是外部生成的，字段缺失不能拖垮日历。
 */
function normalizeSchedule(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const byDate = new Map();
  const courses = new Map();
  const sessionList = [];

  const rawSessions = Array.isArray(src.sessions) ? src.sessions : [];
  for (const s of rawSessions) {
    if (!s || !s.date) continue;
    const date = String(s.date).trim();
    // 必须是真实存在的日期，挡住 2026-02-30 这类
    if (!calendar.isValidDateKey(date)) continue;
    const name = String(s.name || '').trim();
    if (!name) continue;
    const periods = Array.isArray(s.periods) && s.periods.length >= 2
      ? [Number(s.periods[0]), Number(s.periods[1])]
      : null;
    const item = {
      date,
      name,
      periods,
      periodLabel: periods ? `${periods[0]}-${periods[1]}节` : '',
      startPeriod: periods ? periods[0] : null,
      endPeriod: periods ? periods[1] : null,
      week: typeof s.week === 'number' ? s.week : null,
      kind: s.kind || 'lecture',
      kindLabel: s.kindLabel || '讲课',
      teacher: s.teacher || '',
      location: s.location || '',
      campus: s.campus || '',
      credits: typeof s.credits === 'number' ? s.credits : null,
      classId: s.classId || '',
      weekday: calendarWeekday(date),
    };
    sessionList.push(item);
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(item);

    const k = courseKey(item);
    if (!courses.has(k)) {
      courses.set(k, {
        key: k,
        name,
        kind: item.kind,
        kindLabel: item.kindLabel,
        teacher: item.teacher,
        location: item.location,
        campus: item.campus,
        credits: item.credits,
        classId: item.classId,
        periods: item.periods,
        weekday: item.weekday,
        sessions: 0,
        dates: [],
      });
    }
    const c = courses.get(k);
    c.sessions += 1;
    c.dates.push(date);
  }

  // 同一天内按节次排序，前端不必再排
  for (const list of byDate.values()) {
    list.sort((a, b) => (a.startPeriod || 0) - (b.startPeriod || 0));
  }
  sessionList.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.startPeriod || 0) - (b.startPeriod || 0)));

  const courseList = [...courses.values()].sort((a, b) => {
    if (a.weekday !== b.weekday) return a.weekday - b.weekday;
    return (a.periods ? a.periods[0] : 0) - (b.periods ? b.periods[0] : 0);
  });

  // 实践/集中环节：不落在固定星期，单独保留
  const intensive = (Array.isArray(src.intensive) ? src.intensive : [])
    .filter((x) => x && x.name)
    .map((x) => ({
      name: String(x.name).trim(),
      kind: x.kind || 'practice',
      kindLabel: x.kindLabel || '实践',
      teacher: x.teacher || '',
      location: x.location || '',
      weeksCount: typeof x.weeksCount === 'number' ? x.weeksCount : null,
      weeks: x.weeks || null,
      note: x.note || '',
    }));

  return {
    title: src.title || '课表',
    term: src.term || '',
    note: src.note || '',
    byDate,
    sessions: sessionList,
    courses: courseList,
    intensive,
    dateCount: byDate.size,
  };
}

/** 由日期键推星期几（ISO：周一=1 … 周日=7） */
function calendarWeekday(dateKey) {
  const t = Date.parse(dateKey + 'T00:00:00Z');
  if (!Number.isFinite(t)) return null;
  return ((new Date(t).getUTCDay() + 6) % 7) + 1;
}

/** 某天的课程（无则空数组） */
function sessionsOn(sched, date) {
  if (!sched || !sched.byDate || !date) return [];
  return sched.byDate.get(date) || [];
}

/**
 * 某个月的"有课日期"集合，供日历打点。
 * 只回日期，不回课程内容 —— 月视图只需要知道"这天有课"。
 */
function datesWithSessions(sched, from, to) {
  const out = new Set();
  if (!sched || !sched.byDate || !from || !to) return out;
  const start = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  if (!Number.isFinite(start) || !Number.isFinite(end)) return out;
  for (let t = start; t <= end; t += 86400000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (sched.byDate.has(d)) out.add(d);
  }
  return out;
}

/**
 * 从指定日期起，取未来 n 天的课程（含当天）。
 * 用于"这周还有什么课"这类展示；找不到就返回实际找到的那些，不补空。
 */
function upcoming(sched, fromDate, days = 7) {
  const out = [];
  if (!sched || !fromDate) return out;
  for (let i = 0; i < days; i++) {
    const d = calendar.shiftDateKey(fromDate, i);
    if (!d) continue;
    const list = sessionsOn(sched, d);
    if (list.length) out.push({ date: d, sessions: list });
  }
  return out;
}

/** 某周的课表（周一起 7 天），返回 7 个格子，空的日子也在 */
function weekView(sched, anyDateInWeek) {
  if (!sched || !calendar.isValidDateKey(anyDateInWeek)) return [];
  const wd = calendarWeekday(anyDateInWeek); // 1..7
  const monday = calendar.shiftDateKey(anyDateInWeek, -(wd - 1));
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = calendar.shiftDateKey(monday, i);
    days.push({ date: d, weekday: i + 1, sessions: sessionsOn(sched, d) });
  }
  return days;
}

/**
 * ★ 课表与节假日的关系（按需求明确）：**课表导入不受节假日影响**。
 *
 * 课表按周次机械展开 —— "1-16 周的周一第 3-4 节"就是 16 次，
 * 教务课表本身也是这么排的（调休、补课由教务另行通知，不体现在课表里）。
 * 所以本模块**不做任何节假日过滤**，假期那天有课就照常返回。
 *
 * 节假日信息只在校历一侧体现：日历上把该日标成假期底色（见 school-calendar.js
 * 的 periodKindOf），课表数据本身不受影响。
 *
 * 早先版本这里有个 `holidayConflicts()` 会把"假期却有课"当异常报出来，
 * 但既然课表导入本就不该受节假日影响，那种"冲突"是**预期行为**而非缺陷，
 * 报出来只会误导使用者，因此已移除。
 */

module.exports = {
  normalizeSchedule,
  courseKey,
  sessionsOn,
  datesWithSessions,
  upcoming,
  weekView,
  calendarWeekday,
  pad2,
};
