/**
 * Convert —— 把"格式不统一"的校历 / 课表转成程序能直接用的数据
 *
 * 需求背景：
 *   校历由学校发布，不同学年/不同学院的格式都不一样；课表也是教务系统导出，
 *   字段名各异。程序内部只认一种结构（见下面 TEMPLATES），
 *   所以需要一个"转换层"把外部输入映射进来。
 *
 * 为什么做成"内置 API + 模板"（而不是调用外部大模型 API）：
 *   1. ★ 运行环境不访问外网。教学周/学期这类结构有确定性规则，
 *      能算的就自己算，不依赖网络。
 *   2. 转换规则必须**可解释、可复现**：同一份输入每次结果一致，
 *      出错时管理员能看懂哪里没认出来（返回 warnings）。
 *   3. 模板让"换一种格式"只是改一份 JSON，而不是改代码。
 *
 * 设计要点：
 *   - 纯函数，不读写文件、不联网：便于单测，也便于被 HTTP 接口与 CLI 共用。
 *   - 绝不抛错：认不出的字段进 warnings，能转多少转多少（优雅降级）。
 *   - 复用 kg-core 里已经写好的宽容解析（别名、日期多写法），避免两套规则打架。
 */

const core = require('../../kg-core/src');

/** 校历模板：描述"程序需要什么"，同时作为用户可以照填的样例 */
const CALENDAR_TEMPLATE = {
  _comment: '校历模板：把学校发布的校历按这个结构填写，或直接把原始 JSON 交给 /api/convert/calendar',
  title: '2026-2027学年校历',
  note: '可选备注',
  terms: [
    {
      term_name: '2026-2027学年第一学期',
      start: '2026-09-14',
      end: '2027-01-22',
      general_events: [
        { date: '2026-09-14', content: '开始上课' },
        { date: '2026-10-01', content: '国庆节' },
        { date: '2027-01-01', content: '元旦' },
      ],
      weeks: [
        { week_no: 1, start: '2026-09-14', end: '2026-09-20', remark: '' },
        { week_no: 2, start: '2026-09-21', end: '2026-09-27', remark: '' },
      ],
    },
  ],
};

/** 课表模板 */
const SCHEDULE_TEMPLATE = {
  _comment: '课表模板：一次课 = 一条 sessions；同一天同一门课可有多条',
  title: '我的课表',
  term: '2026-2027学年第一学期',
  note: '',
  courses: [
    { courseId: '58001', name: '数据结构', teacher: '', room: '', classId: '' },
  ],
  sessions: [
    {
      courseId: '58001',
      name: '数据结构',
      date: '2026-09-14',
      weekday: 1,
      periods: [1, 2],
      room: 'A101',
      teacher: '',
      classId: '',
    },
  ],
  intensive: [],
};

/**
 * 校历允许的字段别名 —— 管理员换学校/换学年时，只要字段名在这些别名里就能自动认出来。
 * 这份表就是"模板"的可执行形式：加一个别名 = 支持一种新格式。
 */
const CALENDAR_ALIASES = {
  terms: ['terms', 'semesters', 'term_list', '学期', '学期列表'],
  term_name: ['term_name', 'name', 'title', 'termName', 'term', '学期', '学期名称'],
  general_events: ['general_events', 'events', 'generalEvents', 'eventList', '事件', '主要事件'],
  weeks: ['weeks', 'week_list', 'weekList', 'weeks_list', '周次', '教学周'],
  week_no: ['week_no', 'weekNo', 'no', 'week', 'index', '周次', '第几周'],
  date: ['date', 'day', 'start_date', 'startDate', '日期', '开始日期'],
  end: ['end', 'end_date', 'endDate', '结束日期'],
  remark: ['remark', 'note', 'memo', 'comment', '备注'],
  content: ['content', 'text', 'event', 'name', 'title', 'description', '内容', '事件'],
};

/** 课表允许的字段别名 */
const SCHEDULE_ALIASES = {
  courses: ['courses', 'course_list', 'courseList', '课程', '课程列表'],
  sessions: ['sessions', 'lessons', 'entries', 'schedule', '课', '课程安排', '节次'],
  courseId: ['courseId', 'course_id', 'id', 'code', 'courseCode', '课程号', '课程编号'],
  name: ['name', 'courseName', 'course_name', 'title', '课程名', '课程名称'],
  teacher: ['teacher', 'instructor', 'teacherName', '教师', '任课教师'],
  room: ['room', 'classroom', 'location', 'place', '教室', '上课地点'],
  classId: ['classId', 'class_id', 'className', '班级', '教学班'],
  date: ['date', 'day', 'classDate', '日期', '上课日期'],
  periods: ['periods', 'period', 'sections', 'time', '节次', '上课节次'],
  weekday: ['weekday', 'week', 'dayOfWeek', '星期'],
  intensive: ['intensive', 'practice', '集中实践', '实践环节'],
};

/** 按别名列表从对象里取值 */
function pickBy(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return undefined;
}

/** 按别名列表取数组 */
function pickArrayBy(obj, keys) {
  const v = pickBy(obj, keys);
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object') return [v];
  return [];
}

/** 日期归一：接受多种写法，非法返回 null */
function normDate(v) {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  // 已经是 ISO
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return core.isValidDateKey(s) ? s : null;
  const loose = core.toDateKeyLoose(s);
  return loose || null;
}

/** 节次归一：接受 [1,2] / "1-2" / "1,2" / 3 / "3" */
function normPeriods(v) {
  if (v === undefined || v === null || v === '') return [];
  if (Array.isArray(v)) {
    return v.map((x) => parseInt(x, 10)).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  }
  const s = String(v).trim();
  const out = new Set();
  // "1-2" 区间
  const range = s.match(/^(\d+)\s*[-~至]\s*(\d+)$/);
  if (range) {
    const a = parseInt(range[1], 10), b = parseInt(range[2], 10);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.add(i);
    return [...out].sort((x, y) => x - y);
  }
  for (const part of s.split(/[,，、\/\s]+/)) {
    const n = parseInt(part, 10);
    if (Number.isInteger(n) && n > 0) out.add(n);
  }
  return [...out].sort((x, y) => x - y);
}

/**
 * 转换校历：外部任意结构 → 程序内部结构
 * @param {any} raw
 * @returns {{ok:boolean, data:object, warnings:string[], detected:object}}
 */
function convertCalendar(raw) {
  const warnings = [];
  const detected = {};

  if (raw === undefined || raw === null) {
    return { ok: false, data: null, warnings: ['输入为空'], detected };
  }
  let src = raw;
  if (typeof raw === 'string') {
    try { src = JSON.parse(raw); }
    catch (e) { return { ok: false, data: null, warnings: [`不是合法 JSON：${e.message}`], detected }; }
  }
  if (typeof src !== 'object') {
    return { ok: false, data: null, warnings: ['输入既不是对象也不是合法 JSON'], detected };
  }

  // 顶层可能被包了一层，如 { data: {...} } / { calendar: {...} }
  for (const wrap of ['data', 'calendar', 'result', '校历']) {
    if (src[wrap] && typeof src[wrap] === 'object' && !Array.isArray(src[wrap])) {
      // 只有当外层看起来没有 terms 时才下钻，避免误剥
      if (!pickArrayBy(src, CALENDAR_ALIASES.terms).length) { src = src[wrap]; detected.unwrapped = wrap; }
    }
  }

  let terms = pickArrayBy(src, CALENDAR_ALIASES.terms);
  if (!terms.length) {
    const looksLikeTerm = pickBy(src, CALENDAR_ALIASES.weeks) || pickBy(src, CALENDAR_ALIASES.term_name);
    if (looksLikeTerm) terms = [src];
  }
  detected.termCount = terms.length;
  if (!terms.length) {
    warnings.push('没找到学期：期望顶层 terms 数组，或一个含 weeks 的学期对象');
  }

  const outTerms = terms.map((t, ti) => {
    const term_name = String(pickBy(t, CALENDAR_ALIASES.term_name) || `第 ${ti + 1} 学期`);
    const rawWeeks = pickArrayBy(t, CALENDAR_ALIASES.weeks);

    const weeks = rawWeeks.map((w, wi) => {
      const week_no = pickBy(w, CALENDAR_ALIASES.week_no);
      let start = normDate(pickBy(w, CALENDAR_ALIASES.date));
      let end = normDate(pickBy(w, CALENDAR_ALIASES.end));
      if (week_no === undefined) warnings.push(`学期「${term_name}」第 ${wi + 1} 周缺 week_no，已按顺序编号`);
      if (!start && !end) warnings.push(`学期「${term_name}」第 ${wi + 1} 周没有可识别的起止日期`);
      if (!end && start) end = start;
      if (!start && end) start = end;
      return {
        week_no: week_no === undefined ? wi + 1 : parseInt(week_no, 10),
        start,
        end,
        remark: String(pickBy(w, CALENDAR_ALIASES.remark) || ''),
      };
    });

    const rawEvents = pickArrayBy(t, CALENDAR_ALIASES.general_events);
    const general_events = rawEvents.map((e, ei) => {
      const date = normDate(pickBy(e, CALENDAR_ALIASES.date));
      const content = String(pickBy(e, CALENDAR_ALIASES.content) || '');
      if (!date) warnings.push(`学期「${term_name}」第 ${ei + 1} 个事件的日期无法识别，已跳过`);
      if (!content) warnings.push(`学期「${term_name}」第 ${ei + 1} 个事件没有内容`);
      return date ? { date, content } : null;
    }).filter(Boolean);

    const start = normDate(pickBy(t, CALENDAR_ALIASES.date)) || (weeks[0] && weeks[0].start) || null;
    const end = normDate(pickBy(t, CALENDAR_ALIASES.end)) ||
      (weeks.length ? weeks[weeks.length - 1].end : null) || null;

    return {
      term_name,
      ...(start ? { start } : {}),
      ...(end ? { end } : {}),
      general_events,
      weeks,
    };
  });

  const data = {
    title: String(pickBy(src, ['title', 'name', '名称', '标题']) || '校历'),
    note: String(pickBy(src, ['note', 'remark', '备注']) || ''),
    terms: outTerms,
  };

  // 用内部归一器再跑一遍，确保产物真的能被程序使用（自校验）
  const normalized = core.normalizeCalendar(data);
  detected.weekCount = outTerms.reduce((n, t) => n + t.weeks.length, 0);
  detected.eventCount = outTerms.reduce((n, t) => n + t.general_events.length, 0);
  if (normalized && Array.isArray(normalized.warnings)) {
    for (const w of normalized.warnings) if (!warnings.includes(w)) warnings.push(w);
  }

  const ok = outTerms.length > 0 && detected.weekCount > 0;
  if (!ok) warnings.push('转换结果不含任何教学周，程序无法据此判断教学周与假期');
  return { ok, data, warnings, detected };
}

/**
 * 转换课表：外部任意结构 → 程序内部结构
 * @param {any} raw
 * @returns {{ok:boolean, data:object, warnings:string[], detected:object}}
 */
function convertSchedule(raw) {
  const warnings = [];
  const detected = {};

  if (raw === undefined || raw === null) return { ok: false, data: null, warnings: ['输入为空'], detected };
  let src = raw;
  if (typeof raw === 'string') {
    try { src = JSON.parse(raw); }
    catch (e) { return { ok: false, data: null, warnings: [`不是合法 JSON：${e.message}`], detected }; }
  }
  if (typeof src !== 'object') return { ok: false, data: null, warnings: ['输入既不是对象也不是合法 JSON'], detected };

  for (const wrap of ['data', 'schedule', 'timetable', 'result', '课表']) {
    if (src[wrap] && typeof src[wrap] === 'object' && !Array.isArray(src[wrap])) {
      if (!pickArrayBy(src, SCHEDULE_ALIASES.sessions).length) { src = src[wrap]; detected.unwrapped = wrap; }
    }
  }

  let rawSessions = pickArrayBy(src, SCHEDULE_ALIASES.sessions);
  // 也允许顶层直接是数组（一条条课）
  if (!rawSessions.length && Array.isArray(src)) rawSessions = src;
  detected.rawSessionCount = rawSessions.length;
  if (!rawSessions.length) {
    warnings.push('没找到课程安排：期望 sessions 数组，或顶层直接是课程数组');
  }

  const sessions = [];
  const courseMap = new Map();

  rawSessions.forEach((s, i) => {
    if (!s || typeof s !== 'object') { warnings.push(`第 ${i + 1} 条不是对象，已跳过`); return; }
    const date = normDate(pickBy(s, SCHEDULE_ALIASES.date));
    if (!date) { warnings.push(`第 ${i + 1} 条没有可识别的日期，已跳过`); return; }

    const name = String(pickBy(s, SCHEDULE_ALIASES.name) || '');
    const courseId = String(pickBy(s, SCHEDULE_ALIASES.courseId) || '');
    if (!name && !courseId) { warnings.push(`第 ${i + 1} 条既没有课程名也没有课程号，已跳过`); return; }

    const periods = normPeriods(pickBy(s, SCHEDULE_ALIASES.periods));
    if (!periods.length) warnings.push(`第 ${i + 1} 条（${name || courseId}）没有可识别的节次`);

    const classId = String(pickBy(s, SCHEDULE_ALIASES.classId) || '');
    const teacher = String(pickBy(s, SCHEDULE_ALIASES.teacher) || '');
    const room = String(pickBy(s, SCHEDULE_ALIASES.room) || '');
    const weekdayRaw = pickBy(s, SCHEDULE_ALIASES.weekday);
    const weekday = weekdayRaw === undefined ? core.calendarWeekday(date) : parseInt(weekdayRaw, 10);

    const session = {
      courseId,
      name,
      date,
      weekday: Number.isInteger(weekday) && weekday >= 1 && weekday <= 7 ? weekday : core.calendarWeekday(date),
      periods,
      room,
      teacher,
      classId,
    };
    sessions.push(session);

    // 汇总课程表（按 课程号 或 课程名+班级 去重，与内部主键规则一致）
    const key = core.courseKey({ courseId, name, classId });
    if (!courseMap.has(key)) {
      courseMap.set(key, { courseId, name, teacher, room, classId });
    } else {
      const c = courseMap.get(key);
      if (!c.teacher && teacher) c.teacher = teacher;
      if (!c.room && room) c.room = room;
    }
  });

  const courses = [...courseMap.values()];

  // 集中实践：允许输入提供，也允许没有
  const intensive = pickArrayBy(src, SCHEDULE_ALIASES.intensive).map((x) => {
    if (typeof x === 'string') return { name: x };
    if (x && typeof x === 'object') {
      return {
        name: String(pickBy(x, SCHEDULE_ALIASES.name) || ''),
        start: normDate(pickBy(x, CALENDAR_ALIASES.date)),
        end: normDate(pickBy(x, CALENDAR_ALIASES.end)),
        note: String(pickBy(x, CALENDAR_ALIASES.remark) || ''),
      };
    }
    return null;
  }).filter(Boolean);

  const data = {
    title: String(pickBy(src, ['title', 'name', '名称', '标题']) || '我的课表'),
    term: String(pickBy(src, ['term', 'termName', 'semester', '学期']) || ''),
    note: String(pickBy(src, ['note', 'remark', '备注']) || ''),
    anonymized: true,
    source: { type: 'converted', at: new Date().toISOString() },
    courses,
    sessions,
    intensive,
  };

  // 自校验：用内部归一器确认产物可用
  const normalized = core.normalizeSchedule(data);
  detected.sessionCount = sessions.length;
  detected.courseCount = courses.length;
  detected.dateCount = new Set(sessions.map((s) => s.date)).size;
  if (normalized && Array.isArray(normalized.warnings)) {
    for (const w of normalized.warnings) if (!warnings.includes(w)) warnings.push(w);
  }

  const ok = sessions.length > 0;
  if (!ok) warnings.push('转换结果不含任何一次课，课表功能将没有数据可显示');
  return { ok, data, warnings, detected };
}

/** 返回两种模板（给前端/管理员照着填） */
function templates() {
  return { calendar: CALENDAR_TEMPLATE, schedule: SCHEDULE_TEMPLATE };
}

/** 按类型分发 */
function convert(kind, raw) {
  if (kind === 'calendar' || kind === '校历') return convertCalendar(raw);
  if (kind === 'schedule' || kind === '课表') return convertSchedule(raw);
  return { ok: false, data: null, warnings: [`未知的转换类型：${kind}（应为 calendar 或 schedule）`], detected: {} };
}

module.exports = {
  convert,
  convertCalendar,
  convertSchedule,
  templates,
  CALENDAR_TEMPLATE,
  SCHEDULE_TEMPLATE,
  CALENDAR_ALIASES,
  SCHEDULE_ALIASES,
  normDate,
  normPeriods,
};
