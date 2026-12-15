#!/usr/bin/env node
/**
 * 课表 PDF → JSON 转换工具（一次性离线脚本，不参与运行时）
 *
 * 为什么需要单独一步：
 *   教务系统导出的课表是**版面驱动的表格**，星期几这一信息只存在于坐标里。
 *   项目既有的 extractPdfText 会按 Td/T* 切行，把 7 个"星期"列的文字顺序拼在
 *   一起，导致"某门课属于星期几"彻底丢失（实测确认）。
 *   因此本工具改用带坐标的抽取（extractPdfItems），按 Tm 的 x 还原列、按
 *   文本里的"(N-M节)"还原行，再结合校历的周次表展开成**具体日期**。
 *
 * 运行时只读 JSON，不解析 PDF —— 换学期时重跑本脚本即可，
 * 换 PDF 排版也不会影响已生成的数据。
 *
 * 用法：
 *   node tools/pdf-to-schedule.js <课表.pdf> <校历.json> <输出.json>
 *   node tools/pdf-to-schedule.js --term 2026-2027第一学期 in.pdf cal.json out.json
 */
const fs = require('fs');
const path = require('path');
const { extractPdfItems } = require('../packages/kg-extract/src/pdf-text');

const WEEKDAY_NAMES = ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];

function die(msg) {
  console.error('[错误] ' + msg);
  process.exit(1);
}

/** 中文"星期"表头 -> 1..7（ISO：周一=1） */
function weekdayFromHeader(text) {
  const i = WEEKDAY_NAMES.indexOf(String(text).trim());
  return i === -1 ? null : i + 1;
}

/**
 * 从带坐标的文本项里还原 7 个日期列。
 *
 * 表头"星期一..日"是**居中**的，课程文字是**左对齐**的，两者相差一个恒定偏移
 * （本文件为 28.92）。这里不写死该常量：用所有正文 x 相对最近表头的残差取众数
 * 自标定，换字体/换字号也能算对。
 */
function detectColumns(items) {
  const headers = items
    .map((it) => ({ x: it.x, wd: weekdayFromHeader(it.text), y: it.y }))
    .filter((h) => h.wd !== null && h.x !== null);
  if (headers.length < 7) {
    die(`表头只找到 ${headers.length} 个星期列（应为 7 个），无法定位日期列`);
  }
  headers.sort((a, b) => a.x - b.x);
  const use = headers.slice(0, 7);

  // 正文项：排除左侧"时间段/节次"窄列
  const body = items.filter((it) => it.x !== null && it.x > 90);
  const residual = new Map();
  for (const it of body) {
    let best = null;
    let bestD = Infinity;
    for (const h of use) {
      const d = Math.abs(h.x - it.x);
      if (d < bestD) { bestD = d; best = h; }
    }
    if (best && bestD < 60) {
      const key = Math.round((best.x - it.x) * 100) / 100;
      residual.set(key, (residual.get(key) || 0) + 1);
    }
  }
  if (!residual.size) die('无法自标定表头与正文的偏移量');
  const offset = [...residual.entries()].sort((a, b) => b[1] - a[1])[0][0];

  const cols = use.map((h, i) => ({ weekday: h.wd, headerX: h.x, contentX: h.x - offset, index: i }));
  // 列带：相邻两列内容起点的中点作为分界
  for (let i = 0; i < cols.length; i++) {
    const left = i === 0 ? cols[0].contentX - 40 : (cols[i - 1].contentX + cols[i].contentX) / 2;
    const right = i === cols.length - 1 ? cols[i].contentX + 60 : (cols[i].contentX + cols[i + 1].contentX) / 2;
    cols[i].left = left;
    cols[i].right = right;
  }
  return { cols, offset };
}

/** 把某一列的文本项按"先第 0 页从上到下，再后续页从上到下"拼成一条流 */
function columnStream(pages, col) {
  const parts = [];
  pages.forEach((items) => {
    items
      // x > 90：左侧"时间段/节次/节号"三列很窄（x≈18~78），
      // 若不清掉会被并入第一列，表现为课程名前面多出"节次1"（实测踩过）
      .filter((it) => it.x !== null && it.x > 90 && it.x >= col.left && it.x < col.right)
      .filter((it) => !weekdayFromHeader(it.text)) // 去掉表头本身
      .sort((a, b) => b.y - a.y) // PDF 的 y 向上为正，降序即自上而下
      .forEach((it) => parts.push(it.text));
  });
  return parts.join('');
}

const KIND_BY_MARK = { '★': 'lecture', '○': 'lab', '●': 'practice' };
const KIND_LABEL = { lecture: '讲课', lab: '实验', practice: '实践' };

/** 解析 "1-16周" / "第17周" / "2-12周" 这类周次描述 */
function parseWeeks(raw) {
  const s = String(raw || '').trim();
  let m = /第\s*(\d+)\s*周/.exec(s);
  if (m) return { from: Number(m[1]), to: Number(m[1]), raw: s };
  m = /(\d+)\s*[-–~]\s*(\d+)\s*周/.exec(s);
  if (m) return { from: Number(m[1]), to: Number(m[2]), raw: s };
  m = /^(\d+)\s*周/.exec(s);
  if (m) return { from: Number(m[1]), to: Number(m[1]), raw: s };
  return null;
}

/** 把 "A:x/B:y/C:z" 解析成对象（值里可含中文冒号与引号） */
function parseFields(block) {
  const out = {};
  for (const seg of String(block).split('/')) {
    const i = seg.indexOf(':');
    if (i > 0) {
      const k = seg.slice(0, i).trim();
      const v = seg.slice(i + 1).trim();
      if (!(k in out)) out[k] = v; // 同名键保留第一个（"校区"只应出现一次）
    }
  }
  return out;
}

/** 从一列的文字流里切出各门课，并解析字段 */
function parseColumn(stream, weekday) {
  const courses = [];
  // 每门课都以 "…学分:X.X" 结尾，据此切块；块首即"课程名(节次)周次/…"
  const chunks = stream.split(/学分:[\d.]+/).slice(0, -1); // 末段是空串
  for (const chunk of chunks) {
    const head = /^([^/]*?)([★○●])\s*\((\d+)-(\d+)节\)/.exec(chunk);
    if (!head) continue;
    // 周次紧跟在 "(N-M节)" 之后、第一个 "/" 之前：
    //   大学生就业指导★(1-2节)9-12周/校区:…      <- 9-12周 在这里
    // parseFields 只处理 "/" 之后的 A:B 片段，所以必须单独取一次，
    // 否则 weeks 恒为 null、展开出的上课次数为 0（实测踩过）。
    const afterPeriods = chunk.slice(head[0].length);
    const weeksText = afterPeriods.split('/')[0];
    const rest = afterPeriods;
    const f = parseFields(rest);
    const mark = head[2];
    const name = head[1].trim();
    if (!name) continue;
    courses.push({
      name,
      kind: KIND_BY_MARK[mark] || 'lecture',
      kindLabel: KIND_LABEL[KIND_BY_MARK[mark]] || '讲课',
      weekday,
      periods: [Number(head[3]), Number(head[4])],
      weeks: parseWeeks(weeksText),
      campus: f['校区'] || '',
      location: f['场地'] || '',
      teacher: f['教师'] || '',
      classId: f['教学班'] || '',
      credits: f['学分'] === undefined ? null : Number(f['学分']),
      hours: f['课程学时组成'] || '',
      raw: chunk,
    });
  }
  return courses;
}

/** 解析页脚的"实践课程/其他课程：名称 教师(共N周)/周次/地点;..." */
function parseIntensive(pages) {
  const items = [];
  pages.forEach((p) => p.forEach((it) => items.push(it)));
  const joined = items
    .filter((it) => it.x !== null && it.x < 90)
    .sort((a, b) => b.y - a.y)
    .map((it) => it.text)
    .join('');
  const seg = /实践课程：([\s\S]*?)(?:其他课程：|★:|$)/.exec(joined);
  if (!seg) return [];
  const out = [];
  for (const part of seg[1].split(';')) {
    const t = part.trim();
    if (!t) continue;
    const m = /^(.+?)([★○●])\s*(.*?)\(共(\d+)周\)\s*\/\s*([^/]*)\s*\/\s*(.*)$/.exec(t);
    if (!m) continue;
    out.push({
      name: m[1].trim(),
      kind: KIND_BY_MARK[m[2]] || 'practice',
      kindLabel: KIND_LABEL[KIND_BY_MARK[m[2]]] || '实践',
      teacher: m[3].trim(),
      weeksCount: Number(m[4]),
      weeks: parseWeeks(m[5]),
      location: m[6].trim(),
      note: '按周进行的实践/集中环节，无固定星期',
    });
  }
  return out;
}

function pad2(n) { return String(n).padStart(2, '0'); }

/**
 * 把"姓名(学期)课表.pdf"这类文件名脱敏成"课表(学期).pdf"。
 * 保留学期等有用信息，去掉开头的姓名。识别不出姓名时原样返回。
 */
function redactName(base) {
  // 形如 "姓名(2026-2027-1)课表.pdf" / "姓名课表.pdf"
  const m = /^[^\s()（）]{1,12}?([（(].*|[^()（）]*课表.*)$/.exec(base);
  if (!m) return base;
  return m[1] ? m[1].replace(/^[（(]/, '(') : base;
}

/** 校历周次表 -> {周号: {start, end}} */
function weekMap(term) {
  const map = new Map();
  for (const w of term.weeks || []) {
    const no = typeof w.week_no === 'number' ? w.week_no : Number(w.week_no);
    if (Number.isInteger(no)) map.set(no, { start: w.start, end: w.end, remark: w.remark || '' });
  }
  return map;
}

function addDays(key, n) {
  const t = Date.parse(key + 'T00:00:00Z') + n * 86400000;
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** 把"第 f~t 周 + 星期 N"展开成具体日期 */
function expandSessions(course, wmap) {
  const sessions = [];
  if (!course.weeks) return sessions;
  for (let w = course.weeks.from; w <= course.weeks.to; w++) {
    const wk = wmap.get(w);
    if (!wk) continue;
    sessions.push({
      date: addDays(wk.start, course.weekday - 1),
      week: w,
      weekday: course.weekday,
      periods: course.periods.slice(),
    });
  }
  return sessions;
}

function main() {
  const argv = process.argv.slice(2);
  let termName = null;
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--term') termName = argv[++i];
    else pos.push(argv[i]);
  }
  if (pos.length < 3) {
    die('用法: node tools/pdf-to-schedule.js [--term 学期名] <课表.pdf> <校历.json> <输出.json>');
  }
  const [pdfPath, calPath, outPath] = pos;

  const cal = JSON.parse(fs.readFileSync(calPath, 'utf-8'));
  const terms = cal.terms || [];
  if (!terms.length) die('校历 JSON 里没有 terms');
  const term = termName ? terms.find((t) => t.term_name === termName) : terms[0];
  if (!term) die(`校历里找不到学期「${termName}」，可选：${terms.map((t) => t.term_name).join('、')}`);

  const wmap = weekMap(term);
  const { pages } = extractPdfItems(pdfPath);
  const all = pages.flat();

  const headerItem = all.find((it) => /^\d{4}-\d{4}学年/.test(String(it.text)));
  const meta = {};
  for (const it of all) {
    const t = String(it.text);
    const m = /学号[:：]\s*(\S+)/.exec(t);
    if (m) meta.studentId = m[1];
    const n = /^(.*?)课表$/.exec(t.trim());
    if (n && n[1] && !/学年第/.test(n[1])) meta.studentName = n[1];
  }
  const title = headerItem ? headerItem.text.trim() : '课表';

  const { cols, offset } = detectColumns(all);
  const courses = [];
  for (const col of cols) {
    const stream = columnStream(pages, col);
    if (!stream) continue;
    for (const c of parseColumn(stream, col.weekday)) courses.push(c);
  }

  // 展开为具体上课日期
  const sessions = [];
  for (const c of courses) {
    for (const s of expandSessions(c, wmap)) {
      sessions.push({
        date: s.date,
        week: s.week,
        periods: s.periods,
        name: c.name,
        kind: c.kind,
        kindLabel: c.kindLabel,
        teacher: c.teacher,
        location: c.location,
        campus: c.campus,
        credits: c.credits,
        classId: c.classId,
      });
    }
  }
  sessions.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.periods[0] - b.periods[0]));

  const out = {
    title,
    term: term.term_name,
    note: '由 tools/pdf-to-schedule.js 从教务课表 PDF 生成；换课表请重跑该脚本。',
    // 刻意不写入姓名与学号：课表数据要能进仓库，个人身份信息不入库。
    // 注意 source.pdf 也不能用原文件名——教务导出的文件名往往就是"姓名(学期)课表.pdf"，
    // 直接落盘会把姓名带进仓库（实测漏过一次）。
    anonymized: true,
    source: { pdf: redactName(path.basename(pdfPath)), calendar: path.basename(calPath) },
    detected: {
      weekdayHeaders: cols.length,
      headerOffset: offset,
      courseCount: courses.length,
      sessionCount: sessions.length,
      pageCount: pages.filter((p) => p.length).length,
    },
    courses,
    sessions,
    intensive: parseIntensive(pages),
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n', 'utf-8');

  console.log(`✓ 已写出 ${outPath}`);
  console.log(`  学期: ${out.term}`);
  console.log(`  识别星期列: ${cols.length}  表头偏移: ${offset}`);
  console.log(`  课程门数: ${courses.length}  展开后上课次数: ${sessions.length}`);
  console.log(`  实践/集中环节: ${out.intensive.length}`);
  console.log('\n  逐门课:');
  for (const c of courses) {
    console.log(
      `    ${WEEKDAY_NAMES[c.weekday - 1]} ${c.periods[0]}-${c.periods[1]}节 ` +
        `${String(c.name).padEnd(22, '　')} ${c.weeks ? c.weeks.raw : '?'} ` +
        `${c.location || '-'} ${c.teacher || '-'}`
    );
  }
  const real = new Set(sessions.map((s) => s.date));
  console.log(`\n  覆盖日期数: ${real.size}`);
  if (real.size) {
    const dates = [...real].sort();
    console.log(`  日期范围: ${dates[0]} → ${dates[dates.length - 1]}`);
  }
  if (meta.studentId) console.log('\n  提示：已从 PDF 读取到姓名/学号，但**未写入输出**（anonymized=true）。');
}

if (require.main === module) main();

module.exports = { detectColumns, columnStream, parseColumn, parseWeeks, expandSessions, parseIntensive };
