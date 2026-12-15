/**
 * 日历 / 天气 / 备忘录 测试
 * 用法: node tests/calendar.js
 *
 * 覆盖三层：
 *   [A] 日历纯函数（跨月、闰年、时区、日期校验）
 *   [B] 备忘录存取（真实落盘，用临时文件，不碰用户数据）
 *   [C] 天气解析与降级（用假响应，不发真实网络请求）
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const cal = require(path.join(ROOT, 'packages/kg-core/src/calendar'));
const weather = require(path.join(ROOT, 'packages/providers/src/weather'));

let pass = 0;
let fail = 0;
const failures = [];
function eq(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    failures.push(`${name}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
    console.log(`  ✗ ${name} — 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}
function ok(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    failures.push(name + (detail ? ` — ${detail}` : ''));
    console.log(`  ✗ ${name} ${detail}`);
  }
}

// ============ [A] 日历纯函数 ============
console.log('\n[A] 日历网格');

// 月份天数
eq('2026-02 平年 28 天', cal.daysInMonth(2026, 2), 28);
eq('2028-02 闰年 29 天', cal.daysInMonth(2028, 2), 29);
eq('2100-02 百年不闰 28 天', cal.daysInMonth(2100, 2), 28);
eq('2000-02 四百年闰 29 天', cal.daysInMonth(2000, 2), 29);
eq('2026-04 30 天', cal.daysInMonth(2026, 4), 30);
eq('2026-12 31 天', cal.daysInMonth(2026, 12), 31);

// 日期合法性：必须挡住不存在的日期
eq('2026-02-30 非法', cal.isValidDateKey('2026-02-30'), false);
eq('2026-13-01 非法', cal.isValidDateKey('2026-13-01'), false);
eq('2026-12-32 非法', cal.isValidDateKey('2026-12-32'), false);
eq('2026-12-16 合法', cal.isValidDateKey('2026-12-16'), true);
eq('2028-02-29 合法（闰年）', cal.isValidDateKey('2028-02-29'), true);
eq('2026-02-29 非法（平年）', cal.isValidDateKey('2026-02-29'), false);
eq('空串非法', cal.isValidDateKey(''), false);
eq('乱格式非法', cal.isValidDateKey('2026/12/16'), false);
eq('非字符串非法', cal.isValidDateKey(null), false);

// 网格：任意月份都必须是 7 的整数倍，且当月天数完整
for (const [y, m, days] of [
  [2026, 12, 31],
  [2026, 2, 28],
  [2028, 2, 29],
  [2026, 8, 31],
  [2026, 11, 30],
]) {
  const g = cal.buildMonthGrid(y, m, { today: `${y}-${String(m).padStart(2, '0')}-01` });
  ok(`${y}-${m} 格子数为 7 的整数倍`, g.cells.length % 7 === 0, `实际 ${g.cells.length}`);
  ok(`${y}-${m} 当月天数完整 = ${days}`, g.cells.filter((c) => c.inMonth).length === days);
  ok(`${y}-${m} 周表列数与格子一致`, g.weeks.every((w) => w.length === 7));
}

// 以周一为一周起始（中文习惯）：2026-12-01 是周二
const dec = cal.buildMonthGrid(2026, 12, { today: '2026-12-16' });
eq('2026-12-01 是周二（周一=0 时为 1）', dec.cells.find((c) => c.date === '2026-12-01').weekday, 1);
ok('首格是周一对齐', dec.cells[0].weekday === 0, `实际 ${dec.cells[0].weekday}`);

// 今天必须被标记
ok('今天被正确标记', dec.cells.find((c) => c.date === '2026-12-16').isToday === true);
ok('非今天未被标记', dec.cells.find((c) => c.date === '2026-12-15').isToday === false);
eq('只有一格是今天', dec.cells.filter((c) => c.isToday).length, 1);

// 跨年/跨月的填充格子
const jan = cal.buildMonthGrid(2026, 1, { today: '2026-01-01' });
ok('1 月网格含上一年 12 月格子', jan.cells.some((c) => c.date.startsWith('2025-12')));
ok('1 月网格含下一年 1 月格子', jan.cells.some((c) => c.date.startsWith('2026-01')));
ok('非当月格子标记 inMonth=false', jan.cells.find((c) => c.date.startsWith('2025-12')).inMonth === false);
eq('2026-01-01 是周四', jan.cells.find((c) => c.date === '2026-01-01').weekday, 3);

// 加月份跨年
eq('2026-12 +1 → 2027-01', cal.addMonths(2026, 12, 1), { year: 2027, month: 1 });
eq('2026-01 -1 → 2025-12', cal.addMonths(2026, 1, -1), { year: 2025, month: 12 });
eq('2026-06 +6 → 2026-12', cal.addMonths(2026, 6, 6), { year: 2026, month: 12 });
eq('2026-06 -12 → 2025-06', cal.addMonths(2026, 6, -12), { year: 2025, month: 6 });

// ---------- 「至少显示到七天后」的硬性保证 ----------
console.log('\n[A2] 至少显示到七天后（含跨年）');

// 用户实际提的场景：今天是 12.31，能不能看到次年 1.7？
const dec31 = cal.buildMonthGrid(2026, 12, { today: '2026-12-31' });
ok('12-31 的 12 月视图含 2027-01-07', dec31.cells.some((c) => c.date === '2027-01-07'));
ok('12-31 的视图确实向前覆盖 ≥7 天', dec31.forwardDays >= 7, `实际 ${dec31.forwardDays} 天`);
ok('12-31 需要额外补齐（自然网格不够）', dec31.extended === true);
ok('补齐的跨年格子被标记为 inMonth=false（前端置灰）',
  dec31.cells.filter((c) => c.date.startsWith('2027')).every((c) => c.inMonth === false));
ok('补齐后仍是 7 的整数倍', dec31.cells.length % 7 === 0, `实际 ${dec31.cells.length}`);
ok('补齐后不超过上限', dec31.cells.length <= cal.MAX_CELLS, `实际 ${dec31.cells.length}`);
ok('跨年日期连续无断档（末期日历逐日递增）', (() => {
  for (let i = 1; i < dec31.cells.length; i++) {
    if (cal.daysBetweenKeys(dec31.cells[i - 1].date, dec31.cells[i].date) !== 1) return false;
  }
  return true;
})());

// 全量扫描：2020–2035 每一天作为"今天"，都必须能看到 ≥7 天后
// （这是需求的硬性条款，不能只在几个样本点上成立）
let scanMin = Infinity;
let scanWorst = null;
let scanBad = 0;
let scanCount = 0;
for (let y = 2020; y <= 2035; y++) {
  for (let m = 1; m <= 12; m++) {
    const dim = cal.daysInMonth(y, m);
    for (let d = 1; d <= dim; d++) {
      const t = cal.toDateKey(y, m, d);
      const g = cal.buildMonthGrid(y, m, { today: t });
      scanCount++;
      // 注意：最小值必须在每次迭代都记录。
      // 早先只在"不达标"分支里更新，导致没有失败时 scanMin 一直是 Infinity，
      // 下一条断言就必然假失败（这个错误被 run-all 抓到过）。
      if (g.forwardDays < scanMin) { scanMin = g.forwardDays; scanWorst = t; }
      if (g.forwardDays < cal.MIN_FORWARD_DAYS) scanBad++;
      const need = cal.shiftDateKey(t, cal.MIN_FORWARD_DAYS);
      if (!g.cells.some((c) => c.date === need)) scanBad++;
    }
  }
}
ok(`全量扫描 ${scanCount} 天，无一低于 7 天`, scanBad === 0, `不达标 ${scanBad} 例，最差 ${scanMin} 天 @ ${scanWorst}`);
ok('最小值恰好为 7（未过度补齐）', scanMin === cal.MIN_FORWARD_DAYS, `实际 ${scanMin}`);

// 历史上有代表性的月末（自然网格会排在当月最后一天甚至更早）
for (const t of ['2020-05-31', '2021-01-31', '2021-02-28', '2026-12-31', '2027-01-31', '2028-02-29']) {
  const [y, m] = t.split('-').map(Number);
  const g = cal.buildMonthGrid(y, m, { today: t });
  ok(`${t} 向前可见 ≥7 天`, g.forwardDays >= 7, `实际 ${g.forwardDays}`);
}

// 今天不在该视图月份时，不该白白补齐（否则翻月后每屏都变 6~7 行）
const otherMonth = cal.buildMonthGrid(2027, 1, { today: '2026-12-16' });
ok('今天不在视图内时不补齐', otherMonth.extended === false);
ok('今天不在视图内时 forwardDays 为 null', otherMonth.forwardDays === null);
eq('今天不在视图内时保持自然格数', otherMonth.cells.length, 35);

// 日期位移工具
eq('shiftDateKey 跨年 +1', cal.shiftDateKey('2026-12-31', 1), '2027-01-01');
eq('shiftDateKey 跨年 +7', cal.shiftDateKey('2026-12-31', 7), '2027-01-07');
eq('shiftDateKey 跨年 -1', cal.shiftDateKey('2027-01-01', -1), '2026-12-31');
eq('shiftDateKey 闰日 +1', cal.shiftDateKey('2028-02-28', 1), '2028-02-29');
eq('shiftDateKey 非法输入返回 null', cal.shiftDateKey('bad', 1), null);
eq('daysBetweenKeys 跨年', cal.daysBetweenKeys('2026-12-31', '2027-01-07'), 7);


// 时区：今天不能取 UTC（否则北京时间清早会差一天）
const tzToday = cal.todayKey('Asia/Shanghai');
ok('todayKey 是 YYYY-MM-DD 格式', /^\d{4}-\d{2}-\d{2}$/.test(tzToday), tzToday);
ok('todayKey 是真实日期', cal.isValidDateKey(tzToday));
const utcToday = new Date().toISOString().slice(0, 10);
ok(
  'todayKey 与 UTC 日期可比对（同一时刻最多差一天）',
  Math.abs(new Date(tzToday) - new Date(utcToday)) <= 86400000,
  `上海=${tzToday} UTC=${utcToday}`
);

// ============ [B] 备忘录 ============
console.log('\n[B] 备忘录存取（落盘到临时文件，不碰用户数据）');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'javiss-memo-test-'));
const tmpPath = path.join(tmpDir, 'memos.json');

// 通过 JAVIS_MEMOS_PATH 把备忘文件重定向到临时目录。
// ★ 这一点很重要：默认真实路径是 infra/seed/mock/memos.json，
//   如果测试直接写那里，就会污染用户自己录入的备忘（曾经真的发生过）。
const { spawnSync } = require('child_process');
const NODE = process.execPath;

function runMemoScript(body) {
  const r = spawnSync(NODE, ['-e', body], {
    cwd: ROOT,
    encoding: 'utf-8',
    env: { ...process.env, JAVIS_MEMOS_PATH: tmpPath },
  });
  if (r.status !== 0) throw new Error(`子进程失败: ${r.stderr || r.stdout}`);
  const lines = (r.stdout || '').trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

const memoScript = (body) => `
const memo = require('./packages/providers/src/memo-store');
${body}
`;

// B1. 空库
let out = runMemoScript(memoScript(`console.log(JSON.stringify({ count: memo.list().length, path: memo.filePath() }));`));
eq('初始为空库', out.count, 0);
ok('备忘文件确实指向临时目录（未污染真实数据）', out.path === tmpPath, out.path);

// B2. 新增
out = runMemoScript(
  memoScript(`
const r1 = memo.add({ date: '2026-12-16', text: '  买  牛奶  ' });
const r2 = memo.add({ date: '2026-12-18', text: '交实验报告' });
console.log(JSON.stringify({
  ok1: r1.ok, ok2: r2.ok,
  text1: r1.ok ? r1.memo.text : null,
  hasId: r1.ok ? (typeof r1.memo.id === 'string' && r1.memo.id.length > 0) : false,
  type: r1.ok ? r1.memo.type : null,
  total: r2.ok ? r2.total : null,
  count: memo.list().length,
}));`)
);
eq('新增成功', out.ok1, true);
eq('空白被归一化（多余空格压成一个）', out.text1, '买 牛奶');
eq('分配了 id', out.hasId, true);
eq('type 预留为 memo', out.type, 'memo');
eq('两条都成功', out.ok2, true);
eq('总数 = 2', out.count, 2);

// B3. 校验
out = runMemoScript(
  memoScript(`
const bad = [
  { date: '2026-02-30', text: 'x' },
  { date: '2026-13-01', text: 'x' },
  { date: '', text: 'x' },
  { date: '2026-12-16', text: '' },
  { date: '2026-12-16', text: '   ' },
  { date: '2026-12-16', text: 'a'.repeat(201) },
];
console.log(JSON.stringify({
  codes: bad.map((b) => memo.add(b).code),
  okAll: bad.every((b) => memo.add(b).ok === false),
  count: memo.list().length,
}));`)
);
eq('非法输入全部被拒', out.okAll, true);
ok('拒绝码为 INVALID_INPUT', out.codes.every((c) => c === 'INVALID_INPUT'), JSON.stringify(out.codes));
eq('非法输入未写入任何数据', out.count, 2);

// B4. 区间查询 + 删除
out = runMemoScript(
  memoScript(`
const before = memo.list().length;
const range = memo.list({ from: '2026-12-17', to: '2026-12-31' });
const target = memo.list({ from: '2026-12-16', to: '2026-12-16' })[0];
const del = memo.remove('2026-12-16', target.id);
const delWrongDate = memo.remove('2026-12-31', target.id);
const delMissing = memo.remove('2026-12-16', 'no-such-id');
const delBadDate = memo.remove('bad-date', target.id);
console.log(JSON.stringify({
  rangeCount: range.length,
  delOk: del.ok,
  delWrongDateCode: delWrongDate.code,
  delMissingCode: delMissing.code,
  delBadDateCode: delBadDate.code,
  after: memo.list().length,
}));`)
);
eq('区间查询只返回区间内', out.rangeCount, 1);
eq('删除成功', out.delOk, true);
eq('用错日期删不到（防止误删）', out.delWrongDateCode, 'NOT_FOUND');
eq('删不存在的 id → NOT_FOUND', out.delMissingCode, 'NOT_FOUND');
eq('非法日期 → INVALID_INPUT', out.delBadDateCode, 'INVALID_INPUT');
eq('删除后剩 1 条', out.after, 1);

// B5. 原子写：文件必须始终是合法 JSON（不能出现半截）
const rawTmp = fs.readFileSync(tmpPath, 'utf-8');
ok('落盘文件是合法 JSON', (() => { try { JSON.parse(rawTmp); return true; } catch { return false; } })());
ok('落盘文件无 .tmp 残留', !fs.readdirSync(tmpDir).some((f) => f.includes('.tmp-')));

// B6. 损坏文件不能让服务崩
fs.writeFileSync(tmpPath, '{ this is not json', 'utf-8');
out = runMemoScript(memoScript(`console.log(JSON.stringify({ count: memo.list().length }));`));
eq('损坏文件被当作空库处理（不抛异常）', out.count, 0);
ok('损坏文件被备份保留', fs.readdirSync(tmpDir).some((f) => f.includes('.corrupt-')));

fs.rmSync(tmpDir, { recursive: true, force: true });

// ============ [C] 天气 ============
console.log('\n[C] 天气解析与降级');

eq('WMO 0 → 晴', weather.describeWeather(0), { text: '晴', icon: '☀️' });
eq('WMO 3 → 阴', weather.describeWeather(3), { text: '阴', icon: '☁️' });
eq('WMO 61 → 小雨', weather.describeWeather(61), { text: '小雨', icon: '🌧️' });
ok('未知代码有占位（不返回 undefined）', weather.describeWeather(1234).text.includes('未知'));

const fakeRaw = {
  timezone: 'Asia/Shanghai',
  current: {
    time: '2026-12-16T17:30',
    temperature_2m: 4.8,
    apparent_temperature: 2.1,
    relative_humidity_2m: 62,
    wind_speed_10m: 8.4,
    is_day: 1,
    weather_code: 3,
  },
  daily: {
    time: ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'],
    weather_code: [3, 2, 61, 0, 1, 3, 63, 2, 0, 3],
    temperature_2m_max: [9, 10, 8, 11, 12, 9, 7, 8, 10, 11],
    temperature_2m_min: [3, 4, 2, 5, 6, 3, 1, 2, 4, 5],
    precipitation_probability_max: [10, 20, 80, 5, 5, 15, 90, 20, 5, 10],
  },
};

const norm = weather.normalize(fakeRaw, weather.DEFAULT_LOCATION, '2026-12-16T09:30:00.000Z');
ok('normalize 成功', norm.ok === true);
eq('当前天气文字 = 阴', norm.current.text, '阴');
eq('当前温度', norm.current.temperature, 4.8);
eq('标记为公开数据', norm.sensitivity, 'P0_PUBLIC');
eq('来源标注 open-meteo', norm.source, 'open-meteo');
ok('预报天数 >= 7（需求硬性要求）', norm.forecastDays >= 7, `实际 ${norm.forecastDays}`);
ok('预报天数 = 10', norm.daily.length === 10);
ok('每日都带图标与温度区间', norm.daily.every((d) => d.icon && d.tempMax != null && d.tempMin != null));
ok('预报日期是真实日期', norm.daily.every((d) => cal.isValidDateKey(d.date)));

// 夜间图标：半夜不能显示太阳
const nightRaw = JSON.parse(JSON.stringify(fakeRaw));
nightRaw.current.is_day = 0;
nightRaw.current.weather_code = 0;
const night = weather.normalize(nightRaw, weather.DEFAULT_LOCATION, 'x');
ok('夜间晴天用月亮图标', night.current.icon === '🌙', night.current.icon);

// 结构不符必须报错（而不是产出半个空对象）
let threw = false;
try {
  weather.normalize({ current: {} }, weather.DEFAULT_LOCATION, 'x');
} catch {
  threw = true;
}
ok('缺少 daily 时报错', threw);

// 降级：指向不可达地址，必须返回 ok:false 而不是抛异常
console.log('\n[D] 天气降级（不可达地址）');
(async () => {
  weather.clearCache();
  let crashed = false;
  let degraded = null;
  try {
    degraded = await weather.getWeather({
      force: true,
      baseUrl: 'http://127.0.0.1:9/v1/forecast', // 9 端口必然拒绝
      timeoutMs: 1500,
    });
  } catch {
    crashed = true;
  }
  ok('接口不可达时不抛异常（关键：不能拖垮主页面）', crashed === false);
  ok('返回 degraded=true', degraded && degraded.degraded === true, JSON.stringify(degraded));
  ok('返回 ok=false', degraded && degraded.ok === false);
  ok('仍有 current=null 结构（前端可判空渲染）', degraded && degraded.current === null);
  ok('daily 为空数组而非 undefined', Array.isArray(degraded.daily) && degraded.daily.length === 0);

  // 汇总
  console.log('\n' + '='.repeat(48));
  console.log(`通过 ${pass} / 失败 ${fail}`);
  if (fail) {
    console.log('\n失败项:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('全部通过 ✓');
})();
