/**
 * 日历网格 —— 纯函数
 *
 * 为什么放在服务端算：本项目的既有约定是「规则只有一份实现，前端只负责渲染」
 * （见 kg-core/index.js 与 state.js 的注释）。把月历网格放前端算，
 * 未来小程序端必然出现第二份实现，进而产生分歧。
 */

const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];

/**
 * 当月视图至少要能看到"今天 + 7 天"。
 * 需求原文：「点进去后显示该月日历，且需保证至少要显示到七天后」。
 * 光靠自然月份网格做不到——月末时网格常常就在当月最后一天结束，
 * 甚至 0 天后（如 2021-01-31、2022-01-31 恰好落在周日）。
 */
const MIN_FORWARD_DAYS = 7;
/**
 * 补齐后的格数上限。
 *
 * 不能设成 42：自然网格本身就可能已经有 6 周（42 格），此时若"今天"落在最后
 * 一周里，加满 42 格仍不够 7 天（如 2020-03-31 自然排到 4-5，只差 5 天）。
 * 所需格数 = firstWeekday(≤6) + 当月天数(≤31) + 7 = 最多 44 → 向上取到 7 的倍数即 49。
 * 实测 2020–2035 全部 5844 个日期，49 可达全覆盖。
 */
const MAX_CELLS = 49;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toDateKey(year, month, day) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** month 为 1~12。用 UTC 构造避免本地时区把日期改掉。 */
function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 严格校验 YYYY-MM-DD，且必须是真实存在的日期（挡住 2026-02-30 这类） */
function isValidDateKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key == null ? '' : key));
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1970 || y > 2100) return false;
  if (mo < 1 || mo > 12) return false;
  if (d < 1 || d > daysInMonth(y, mo)) return false;
  return true;
}

/**
 * 取指定时区的"今天"。
 * 不能用 new Date().toISOString()：那是 UTC，北京时间 08:00 前会差一天，
 * 表现为"日历高亮昨天"。
 */
function todayKey(timeZone = 'Asia/Shanghai') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** 月份加减，自动跨年 */
function addMonths(year, month, delta) {
  const idx = year * 12 + (month - 1) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

/** 日期加减天数，自动跨月跨年。用 UTC 构造避免时区把日期改掉。 */
function shiftDateKey(key, delta) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key == null ? '' : key));
  if (!m) return null;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + delta));
  return toDateKey(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** 两个日期相差的天数（b - a）。 */
function daysBetweenKeys(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

/**
 * 生成月历网格。以**周一**为一周起始（中文习惯）。
 *
 * 额外保证：当 `today` 落在本视图所在月份时，网格末格一定覆盖到
 * `today + MIN_FORWARD_DAYS`；不足则按周追加（补齐的格子 inMonth=false，前端置灰）。
 * 这样 12.31 打开日历时，即使自然网格只排到次年 1.3，也能看到 1.7。
 *
 * @param {number} year
 * @param {number} month 1~12
 * @param {object} opts { today }
 * @returns {{year,month,label,weekdayLabels,cells,weeks,forwardDays,extended}}
 */
function buildMonthGrid(year, month, opts = {}) {
  const today = opts.today || todayKey();
  const firstWeekday = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7; // 周一=0
  const total = daysInMonth(year, month);
  let cellCount = Math.ceil((firstWeekday + total) / 7) * 7;

  /** 第 i 格对应的 Date（offset 为负=上月，超出当月天数=下月，Date.UTC 会自动归一化） */
  const dateAt = (i) => new Date(Date.UTC(year, month - 1, 1 + (i - firstWeekday)));

  // —— 保证"至少显示到七天后" ——
  const parts = isValidDateKey(today) ? today.split('-').map(Number) : null;
  const todayInThisMonth = parts && parts[0] === year && parts[1] === month;
  let extended = false;
  if (todayInThisMonth) {
    const needEnd = shiftDateKey(today, MIN_FORWARD_DAYS);
    while (cellCount < MAX_CELLS) {
      const last = dateAt(cellCount - 1);
      const lastKey = toDateKey(last.getUTCFullYear(), last.getUTCMonth() + 1, last.getUTCDate());
      if (lastKey >= needEnd) break;
      cellCount += 7;
      extended = true;
    }
  }

  const cells = [];
  for (let i = 0; i < cellCount; i++) {
    const offset = i - firstWeekday; // 0 表示当月 1 号
    const dt = dateAt(i);
    const y = dt.getUTCFullYear();
    const mo = dt.getUTCMonth() + 1;
    const day = dt.getUTCDate();
    const key = toDateKey(y, mo, day);
    const weekday = (dt.getUTCDay() + 6) % 7;
    cells.push({
      date: key,
      day,
      inMonth: offset >= 0 && offset < total,
      isToday: key === today,
      weekday,
      weekdayLabel: WEEKDAY_LABELS[weekday],
    });
  }

  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  // 从"今天"到网格末格实际可见的天数（今天不在本视图时为 null）
  let forwardDays = null;
  if (todayInThisMonth) {
    const lastKey = cells[cells.length - 1].date;
    forwardDays = Math.round(
      (Date.parse(lastKey + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000
    );
  }

  return {
    year,
    month,
    label: `${year}年${month}月`,
    weekdayLabels: WEEKDAY_LABELS.slice(),
    cells,
    weeks,
    forwardDays,
    extended,
  };
}


module.exports = {
  WEEKDAY_LABELS,
  MIN_FORWARD_DAYS,
  MAX_CELLS,
  toDateKey,
  pad2,
  daysInMonth,
  isValidDateKey,
  todayKey,
  addMonths,
  shiftDateKey,
  daysBetweenKeys,
  buildMonthGrid,
};
