#!/usr/bin/env node
/**
 * 校历 JSON 检查工具（给管理员用）
 *
 * 背景：**课表格式可以确定，校历不能**。
 * 课表来自固定的教务导出模板，解析脚本贴着那一份写即可；
 * 校历却可能被手工维护、换学年、换学校、从 Excel 另存，
 * 字段名和日期写法都可能不一致。
 *
 * 所以校历这一侧的目标不是"猜到所有格式"，而是：
 *   ① 尽量宽容地接受常见变体（别名键名、多种日期写法）；
 *   ② 把**看不懂的东西逐条报出来**，让人一眼知道该改哪里。
 *
 * 用法：
 *   node tools/check-calendar.js                      # 检查默认校历
 *   node tools/check-calendar.js D:\my\校历.json       # 检查指定文件
 *   node tools/check-calendar.js --json out.json      # 只输出 JSON（给脚本用）
 *
 * 退出码：0 = 没有发现问题；1 = 有需要处理的问题。
 */
const fs = require('fs');
const path = require('path');
const core = require('../packages/kg-core/src');
const paths = require('../packages/providers/src/paths');

function readJson(file) {
  const text = fs.readFileSync(file, 'utf-8');
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return JSON.parse(clean);
}

function main() {
  const argv = process.argv.slice(2);
  let jsonOnly = false;
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') jsonOnly = true;
    else pos.push(argv[i]);
  }
  const file = pos[0] || paths.calendarPath();

  const report = { file, exists: false, parseError: null, warnings: [], stats: null };

  if (!fs.existsSync(file)) {
    report.parseError = `文件不存在：${file}`;
    emit(report, jsonOnly);
    process.exit(1);
  }
  report.exists = true;

  let raw;
  try {
    raw = readJson(file);
  } catch (e) {
    report.parseError = `JSON 解析失败：${e.message}`;
    emit(report, jsonOnly);
    process.exit(1);
  }

  const cal = core.normalizeCalendar(raw);
  report.warnings = cal.warnings;

  const dates = [...cal.byDate.keys()].sort();
  report.stats = {
    title: cal.title,
    termCount: cal.terms.length,
    terms: cal.terms.map((t) => ({
      name: t.name,
      start: t.start,
      eventCount: t.events.length,
      weekCount: t.weeks.length,
    })),
    eventDateCount: dates.length,
    weekCount: cal.weeks.length,
    vacations: cal.vacations,
    dateRange: dates.length ? `${dates[0]} → ${dates[dates.length - 1]}` : null,
    // 抽查几个关键判定，管理员能一眼看出是否解析正常
    spotCheck: ['2026-09-14', '2026-10-01', '2027-01-01', '2027-01-23', '2027-02-01'].map((d) => ({
      date: d,
      periodKind: core.periodKindOf(cal, d),
      weekNo: (core.weekInfoOf(cal, d) || {}).weekNo ?? null,
      events: core.eventsOn(cal, d).map((e) => e.content),
    })),
  };

  emit(report, jsonOnly);
  process.exit(cal.warnings.length ? 1 : 0);
}

function emit(r, jsonOnly) {
  if (jsonOnly) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  console.log('\n=== 校历检查 ===');
  console.log(`文件: ${r.file}`);
  if (!r.exists) { console.log(`✗ ${r.parseError}`); return; }
  if (r.parseError) { console.log(`✗ ${r.parseError}`); return; }

  const s = r.stats;
  console.log(`标题: ${s.title}`);
  console.log(`学期数: ${s.termCount}   周次数: ${s.weekCount}   有事件的日期: ${s.eventDateCount}`);
  console.log(`日期范围: ${s.dateRange || '（无）'}`);

  console.log('\n学期:');
  for (const t of s.terms) {
    console.log(`  ${t.name}  起 ${t.start || '?'}  事件 ${t.eventCount}  周次 ${t.weekCount}`);
  }

  console.log('\n推出的假期区间:');
  if (!s.vacations.length) console.log('  （无）—— 若校历里写了"寒假开始/暑假开始"，这里应有输出');
  for (const v of s.vacations) console.log(`  ${v.name}  ${v.start} → ${v.end}`);

  console.log('\n抽查判定:');
  for (const x of s.spotCheck) {
    const ev = x.events.length ? `  事件：${x.events.join('；')}` : '';
    console.log(`  ${x.date}  ${String(x.periodKind).padEnd(6)} 第 ${x.weekNo ?? '-'} 周${ev}`);
  }

  console.log('\n问题:');
  if (!r.warnings.length) {
    console.log('  ✓ 没有发现问题');
  } else {
    r.warnings.forEach((w, i) => console.log(`  ${i + 1}. ${w}`));
    console.log(`\n共 ${r.warnings.length} 条需要处理。`);
    console.log('提示：校历解析是宽容的（支持 term_name/name、2026-09-10 / 2026/9/10 / 2026年9月10日 等写法），');
    console.log('      上面每一条都指出了具体位置，按提示改字段名或日期格式即可。');
  }
}

if (require.main === module) main();
module.exports = { readJson };
