/**
 * 校历 —— 纯函数（零 IO）
 *
 * 数据来自教务处的「学年校历」JSON（结构见 infra/seed/school/calendar.json）：
 *   { title, note, terms: [ { term_name, general_events: [{date,content}], weeks: [{week_no,start,end,remark}] } ] }
 *
 * ★ 与课表的关键区别：**课表格式可以确定，校历不能**。
 *   课表来自固定的教务导出模板（只会是样例那种排版），所以 tools/pdf-to-schedule.js
 *   可以贴着那一份格式来写，不必过度泛化。
 *   校历则可能被管理员手工维护、换学年、换学校、从 Excel 另存，
 *   字段名（term_name / name / 学期名）与日期写法（2026-09-10 / 2026/9/10 / 20260910）
 *   都可能变。
 *
 *   因此本模块对校历**刻意宽容**：接受多种键名别名与多种日期写法，
 *   并把"看不懂的东西"收集成 `warnings` 交给管理员 —— 而不是静默丢弃。
 *   静默丢弃是最坏的结果：日历上少一个假期，没人会发现。
 *   配套工具：`node tools/check-calendar.js <校历.json>` 逐条列出问题。
 *
 * 职责边界：只做「摊平成按日期可查的表」与「判断第几教学周」，不做文件读写
 * （IO 在 providers/school-loader.js）。
 */

/** 从对象里按多个候选键名取第一个存在的值（校历键名不统一，见文件头说明） */
function pick(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return undefined;
}

function pickArray(obj, keys) {
  const v = pick(obj, keys);
  return Array.isArray(v) ? v : [];
}

/**
 * 宽松解析日期为 YYYY-MM-DD。无法解析返回 null。
 * 支持：2026-09-10 / 2026/9/10 / 2026.9.10 / 20260910 / 2026年9月10日
 */
function toDateKeyLoose(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  // 已是标准写法也要**过一遍严格校验**：2026-02-30 这种"格式对但不存在"的日期
  // 曾从这里直接放行（早返回跳过了校验），成了校历里唯一能混进来的坏日期。
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return isValidDateKey(s) ? s : null;
  let m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(s);
  if (!m) m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1970 || y > 2100) return null;
  if (mo < 1 || mo > 12) return null;
  if (d < 1 || d > 31) return null;
  const key = `${y}-${pad2(mo)}-${pad2(d)}`;
  // 交给严格的校验挡住 2026-02-30 这类"格式对但不存在"的日期
  return isValidDateKey(key) ? key : null;
}

/** 校验 YYYY-MM-DD 是否为真实存在的日期。
 *  刻意复用 calendar.js 的实现而不是再写一份 —— 项目约定「规则只有一份实现」，
 *  两份 isValidDateKey 迟早会在边界（如闰年）上分歧。
 *  calendar.js 不依赖本模块，因此这里单向引用不会成环。 */
const { isValidDateKey } = require('./calendar');

/** 把 "2026-2027第一学期" 之类的学期名排在时间轴上 */
function termStart(term, events, weeks) {
  let min = null;
  for (const w of weeks) {
    if (w && w.start && (min === null || w.start < min)) min = w.start;
  }
  for (const e of events) {
    if (e && e.date && (min === null || e.date < min)) min = e.date;
  }
  return min;
}

/**
 * 规范化校历：摊平成 {date -> [{content, term}]}，并保留周次表用于"第几教学周"。
 *
 * ★ 宽容策略（因为校历格式无法保证，见文件头）：
 *   · 学期名接受 term_name / name / term / 学期 等别名
 *   · 事件数组接受 general_events / events / generalEvents
 *   · 周次数组接受 weeks / week_list / weekList
 *   · 日期接受 2026-09-10 / 2026/9/10 / 2026年9月10日 / 20260910
 *   · 事件内容接受 content / text / title / event / 内容
 *   · week_no 接受 week_no / week / no / 周次
 *   · 顶层接受 terms 数组，也接受"单个学期对象"（没有 terms 包裹）
 *
 * 看不懂的记录**不静默丢弃**，而是记进 warnings，由管理员处理。
 * 日历上少一个假期是没人会发现的那种错误，必须让它可见。
 */
function normalizeCalendar(raw) {
  const warnings = [];
  const src = raw && typeof raw === 'object' ? raw : {};

  // 顶层：优先 terms 数组；若直接给了一个学期对象，也接受
  let terms = pickArray(src, ['terms', 'semesters', '学期']);
  if (!terms.length && (src.term_name || src.name || src.weeks)) terms = [src];
  if (!Array.isArray(terms)) terms = [];

  if (!terms.length) {
    warnings.push('校历里没有找到任何学期（期望顶层 "terms" 数组，或一个含 weeks 的学期对象）');
  }

  const byDate = new Map();
  const weekList = [];
  const normalizedTerms = [];

  terms.forEach((term, ti) => {
    if (!term || typeof term !== 'object') {
      warnings.push(`第 ${ti + 1} 个学期不是对象，已跳过`);
      return;
    }
    const name = String(pick(term, ['term_name', 'name', 'term', 'title', '学期', '学期名']) || '').trim();
    if (!name) {
      warnings.push(`第 ${ti + 1} 个学期没有名称（term_name/name 都为空），已跳过`);
      return;
    }

    // —— 事件 ——
    const rawEvents = pickArray(term, ['general_events', 'generalEvents', 'events', 'event_list', '事件']);
    const events = [];
    rawEvents.forEach((e, ei) => {
      if (!e || typeof e !== 'object') {
        warnings.push(`[${name}] 第 ${ei + 1} 条事件不是对象，已跳过`);
        return;
      }
      const rawDate = pick(e, ['date', 'day', '开始日期', '日期']);
      const date = toDateKeyLoose(rawDate);
      const content = String(pick(e, ['content', 'text', 'title', 'event', '内容', '事件']) || '').trim();
      if (!date) {
        warnings.push(`[${name}] 事件日期无法识别：${JSON.stringify(rawDate)}（内容：${content || '空'}）`);
        return;
      }
      if (!content) {
        warnings.push(`[${name}] ${date} 的事件内容为空，已跳过`);
        return;
      }
      const item = { date, content, term: name };
      events.push(item);
      if (!byDate.has(date)) byDate.set(date, []);
      byDate.get(date).push(item);
    });

    // —— 周次 ——
    const rawWeeks = pickArray(term, ['weeks', 'week_list', 'weekList', '周次', '周次表']);
    const weeks = [];
    rawWeeks.forEach((w, wi) => {
      if (!w || typeof w !== 'object') {
        warnings.push(`[${name}] 第 ${wi + 1} 个周次不是对象，已跳过`);
        return;
      }
      const start = toDateKeyLoose(pick(w, ['start', 'from', 'begin', '开始', '开始日期']));
      const end = toDateKeyLoose(pick(w, ['end', 'to', 'finish', '结束', '结束日期']));
      if (!start || !end) {
        warnings.push(`[${name}] 第 ${wi + 1} 个周次的起止日期无法识别（start=${JSON.stringify(pick(w, ['start', 'from', 'begin']))}, end=${JSON.stringify(pick(w, ['end', 'to', 'finish']))}）`);
        return;
      }
      const no = pick(w, ['week_no', 'weekNo', 'week', 'no', '周次', '周号']);
      const entry = {
        term: name,
        weekNo: no === undefined ? null : no,
        // 只有数字周号才参与"今天是第几周"的计算；"pre" 这类仅作展示
        numeric: typeof no === 'number' && Number.isInteger(no) ? no
          : (/^\d+$/.test(String(no)) ? Number(no) : null),
        start,
        end,
        remark: String(pick(w, ['remark', 'note', '备注', '说明']) || '').trim(),
      };
      weeks.push(entry);
      weekList.push(entry);
    });

    normalizedTerms.push({
      name,
      start: termStart(term, events, weeks),
      events,
      weeks,
      generalEvents: events,
    });
  });

  // 按开始时间排序，便于"当前学期"的判断
  normalizedTerms.sort((a, b) => String(a.start).localeCompare(String(b.start)));
  weekList.sort((a, b) => a.start.localeCompare(b.start));

  // 起止日期倒挂的周次：不阻断，但要说出来（管理员填错时最典型的症状）
  for (let i = 1; i < weekList.length; i++) {
    if (weekList[i].start < weekList[i - 1].start) {
      warnings.push(`周次顺序有交叉：${weekList[i].term} 第 ${weekList[i].weekNo} 周(${weekList[i].start}) 早于前一条(${weekList[i - 1].start})`);
    }
  }

  const vacations = buildVacations(normalizedTerms, warnings);

  return {
    title: String(pick(src, ['title', 'name', '标题']) || '校历'),
    note: String(pick(src, ['note', 'remark', '备注', '说明']) || ''),
    terms: normalizedTerms,
    byDate,
    weeks: weekList,
    vacations,
    warnings,
    // 便于界面/工具判断：解析过程中是否遇到过看不懂的东西
    ok: warnings.length === 0,
  };
}

/**
 * 从"寒假开始/暑假开始"这类事件推出**整段假期区间**。
 *
 * ★ 为什么不能只看周备注：实测发现校历的 remark 只是"本周值得记一笔的事"，
 *   并不表示整周的性质 —— 第一学期第 16 周 remark 是"元旦"，但那一周照常上课；
 *   而第 23 周 remark 是"元宵节"，实际整周都在寒假里。
 *   两种情形用同一个字段，无法靠关键词区分。
 *
 * 因此改为按事件语义推区间：假期从"寒假开始/暑假开始"当天起，
 * 到**下一个学期的第一周开始前一天**为止。这是校历里真正可靠的信息。
 *
 * 若某个学期写了"寒假开始"却没有下一个学期（校历未覆盖），
 * 就把这个情况记进 warnings —— 否则那段假期会被无声地截断在学期末。
 */
function buildVacations(terms, warnings = []) {
  const out = [];
  for (let i = 0; i < terms.length; i++) {
    const term = terms[i];
    const next = terms[i + 1];
    for (const e of term.events) {
      const m = /(寒假|暑假)/.exec(e.content);
      if (!m) continue;
      // 只认"开始"类事件，避免"寒假"重复出现时生成多段
      if (!/开始/.test(e.content)) continue;
      let end;
      if (next && next.start) {
        end = addDays(next.start, -1);
      } else {
        // 最后一段假期：用本学期的最后一周结束日兜底。
        // 这是**正常**情况（校历通常只编到假期结束，不会编到下个学期），
        // 所以不报 warning；只有连周次表也没有、退化成"假期只有一天"时才提醒。
        const weeks = term.weeks.filter((w) => w.end);
        end = weeks.length ? weeks[weeks.length - 1].end : e.date;
        if (end === e.date) {
          warnings.push(
            `${e.content}（${e.date}）之后既没有下一个学期、也没有可用的周次表，` +
            `假期区间退化为一天；请补全校历的 weeks`
          );
        }
      }
      if (end < e.date) end = e.date;
      out.push({ start: e.date, end, name: m[1], from: e.content });
    }
  }
  out.sort((a, b) => a.start.localeCompare(b.start));
  return out;
}

function addDays(key, n) {
  const t = Date.parse(key + 'T00:00:00Z');
  if (!Number.isFinite(t)) return key;
  const d = new Date(t + n * 86400000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 某天是否落在某段假期内 */
function vacationOn(cal, date) {
  if (!cal || !cal.vacations || !date) return null;
  for (const v of cal.vacations) {
    if (date >= v.start && date <= v.end) return v;
  }
  return null;
}

/** 取某天的全部校历事件（无则空数组，绝不返回 undefined） */
function eventsOn(cal, date) {
  if (!cal || !cal.byDate || !date) return [];
  return cal.byDate.get(date) || [];
}

/**
 * 判断日期所在的区间类型，用于日历上色：
 *   'term' 教学周 / 'exam' 复习考试 / 'break' 假期 / null 未知
 *
 * ★ 关于"周的备注"该不该给整周上色 —— 这里踩过一次真实的错：
 *   第一学期第 16 周（2026-12-28 ~ 2027-01-03）的 remark 是"元旦"，
 *   若拿它给整周打上假期底色，就会把 12-28、12-29、12-31 这些**有课**的日子
 *   显示成绿色假期，与实际课表直接矛盾。
 *   原因：周备注里的节假日名只是"本周含该节日"，不等于整周放假。
 *   因此定下规则：
 *     · 假期（break）只认**当天**的校历事件，绝不从周备注推断；
 *     · 考试（exam）可以从周备注推断，因为备注写"复习考试"时整周确实不上课
 *       （如第 17 周"老生复习考试"，而课程只排到第 16 周）。
 */
const DAY_BREAK_WORDS = [
  '寒假', '暑假', '放假', '节假日', '春节', '元宵', '元旦',
  '中秋', '国庆', '清明', '劳动节', '端午', '青年节',
];
const DAY_EXAM_WORDS = ['复习考试', '考试', '考核'];
/** 只用于"周备注 → 整周考试"的推断；不含任何节假日名（见上面的说明） */
const WEEK_EXAM_WORDS = ['复习考试', '考试'];

function matchKind(words, text) {
  for (const w of words) {
    if (text.includes(w)) return true;
  }
  return false;
}

function periodKindOf(cal, date) {
  if (!cal || !date) return null;
  const events = eventsOn(cal, date);
  for (const e of events) {
    if (matchKind(DAY_BREAK_WORDS, e.content)) return 'break';
  }
  // 整段假期（由"寒假开始/暑假开始"推出）：即使当天没有事件也要算假期，
  // 否则 2027-02-01 会因为没有事件而被当成普通教学周（实测出现过）。
  if (vacationOn(cal, date)) return 'break';
  for (const e of events) {
    if (matchKind(DAY_EXAM_WORDS, e.content)) return 'exam';
  }
  // 当天没有事件，再看所在周的备注：只允许推出"考试"
  const wk = weekOf(cal, date);
  if (wk && wk.remark && matchKind(WEEK_EXAM_WORDS, wk.remark)) return 'exam';
  return wk ? 'term' : null;
}

/** 找某天所属的周次条目（含 start<=date<=end） */
function weekOf(cal, date) {
  if (!cal || !cal.weeks || !date) return null;
  for (const w of cal.weeks) {
    if (date >= w.start && date <= w.end) return w;
  }
  return null;
}

/** 该日期的教学周信息：{ weekNo, remark, term, isTeaching } */
function weekInfoOf(cal, date) {
  const w = weekOf(cal, date);
  if (!w) return null;
  return {
    weekNo: w.weekNo,
    numeric: w.numeric,
    remark: w.remark,
    term: w.term,
    // "教学周"要求两个条件：有数字周号，且不在假期里。
    // 只看周号是不够的 —— 第二学期把暑假也编成了 18~27 周（remark="暑假"），
    // 那些周有数字周号但显然不是教学周。
    isTeaching: w.numeric !== null && w.numeric >= 1 && !vacationOn(cal, date),
  };
}

/** 该日期是否处于某个学期的周次表覆盖范围内（即"在学期中"） */
function isInTerm(cal, date) {
  return weekOf(cal, date) !== null;
}

/**
 * 给定月份的网格，返回 {date -> 简短标记}，供前端在格子上打点。
 * 只输出"有事件"或"非教学周"的日子，避免把整月都塞满。
 */
function monthMarks(cal, from, to) {
  const marks = new Map();
  if (!cal || !from || !to) return marks;
  const start = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  if (!Number.isFinite(start) || !Number.isFinite(end)) return marks;
  for (let t = start; t <= end; t += 86400000) {
    const d = new Date(t).toISOString().slice(0, 10);
    const evs = eventsOn(cal, d);
    const kind = periodKindOf(cal, d);
    if (evs.length || kind === 'break' || kind === 'exam') {
      marks.set(d, {
        hasEvent: evs.length > 0,
        kind,
        count: evs.length,
      });
    }
  }
  return marks;
}

/** 取"当前学期"：按今天所在周命中；否则取最近的一个 */
function currentTerm(cal, today) {
  if (!cal || !cal.terms.length) return null;
  const w = weekOf(cal, today);
  if (w) return cal.terms.find((t) => t.name === w.term) || cal.terms[0];
  // 今天在学期之间（假期）：取开始时间不晚于今天的最后一个
  let best = null;
  for (const t of cal.terms) {
    if (t.start && t.start <= today) best = t;
  }
  return best || cal.terms[0];
}

module.exports = {
  normalizeCalendar,
  eventsOn,
  weekOf,
  weekInfoOf,
  isInTerm,
  periodKindOf,
  monthMarks,
  currentTerm,
  vacationOn,
  toDateKeyLoose,
  isValidDateKey,
  pick,
  DAY_BREAK_WORDS,
  DAY_EXAM_WORDS,
  WEEK_EXAM_WORDS,
};
