/**
 * 培养计划「选修模块层级」提取工具
 *
 * 为什么需要它：
 *   之前 elective-rules.js 里的模块归属是**人工归类**的，结果归错了 3 门：
 *     · 58015 脑与认知基础   —— 实际在「3) 其他」，被放进了多媒体方向
 *     · 58134 多模态数据挖掘 —— 实际在「3) 其他」，被放进了多媒体方向
 *     · 58059 计算方法       —— 实际在「3) 其他」，被放进了实用技术
 *   根因不是"PDF 里没有层级"，而是**纯文本抽取把版面拍平了**：
 *   PDF 用 Td 相对定位，行序 ≠ 阅读序，于是 "A) 程序语言" 和它下面的课程行
 *   在文本流里被拆散了，肉眼/正则都容易接错。
 *
 * 正确做法：用带坐标的抽取还原版面（按 y 分行、按 x 排序），
 * 再沿 y 轴自上而下走一遍，遇到 "A) 程序语言" 之类的标题就切换当前分组，
 * 遇到课程行就归入当前分组。本工具把这套逻辑固化成可重复运行的脚本，
 * 并可与 elective-rules.js 对比，防止再出现人工归类错误。
 *
 * 用法：
 *   node tools/plan-hierarchy.js              # 打印从 PDF 提取的层级
 *   node tools/plan-hierarchy.js --check      # 与 elective-rules.js 对比，不一致则退出码 1
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { extractStreams } = require('../packages/kg-extract/src/pdf-text');
const rules = require('../packages/kg-core/src/elective-rules');

const PDF = path.join(__dirname, '..', 'data', '培养计划', '2024智能科学与技术.pdf');

/** 解 PDF 字符串转义 */
function unescapePdfString(raw) {
  const out = [];
  const simple = { 0x6e: 10, 0x72: 13, 0x74: 9, 0x62: 8, 0x66: 12 };
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === 0x5c && i + 1 < raw.length) {
      const nx = raw[i + 1];
      if (Object.prototype.hasOwnProperty.call(simple, nx)) {
        out.push(simple[nx]);
        i += 1;
      } else if (nx >= 0x30 && nx <= 0x37) {
        let oct = '';
        let j = i + 1;
        while (j < raw.length && oct.length < 3 && raw[j] >= 0x30 && raw[j] <= 0x37) {
          oct += String.fromCharCode(raw[j]);
          j++;
        }
        out.push(parseInt(oct, 8) & 0xff);
        i = j - 1;
      } else if (nx === 0x0a || nx === 0x0d) {
        i += 1;
      } else {
        out.push(nx);
        i += 1;
      }
    } else {
      out.push(c);
    }
  }
  return Buffer.from(out);
}

function decodeUtf16Be(bytes) {
  const len = bytes.length - (bytes.length % 2);
  let s = '';
  for (let i = 0; i < len; i += 2) {
    s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  }
  if (bytes.length % 2 === 1) {
    s += String.fromCharCode(bytes[bytes.length - 1]);
  }
  return s;
}

/**
 * 从内容流抽带坐标文本项，并跟踪文本矩阵（Td 是相对定位，必须累加）。
 * 这份 PDF 用 Td 而非 Tm，所以不能直接用 extractPdfItems（它只认 Tm）。
 */
function itemsWithCoords(contentBuf) {
  const content = Buffer.isBuffer(contentBuf) ? contentBuf.toString('latin1') : contentBuf;
  if (content.indexOf('BT') === -1) return [];
  const items = [];
  let tx = 0;
  let ty = 0;
  let leading = 0;

  const re = /\((?:\\.|[^\\()])*\)\s*Tj|([-\d.]+(?:\s+[-\d.]+)*)\s+(Tm|Td|TD|TL|T\*)/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    if (m[0].endsWith('Tj')) {
      const lit = m[0].slice(1, m[0].lastIndexOf(')'));
      const bytes = unescapePdfString(Buffer.from(lit, 'latin1'));
      const text = decodeUtf16Be(bytes).replace(/\u0000/g, '');
      items.push({ x: Math.round(tx * 10) / 10, y: Math.round(ty * 10) / 10, text });
      continue;
    }
    const op = m[2];
    const nums = (m[1] || '').trim().split(/\s+/).filter(Boolean).map(Number);
    if (op === 'Tm' && nums.length === 6) {
      tx = nums[4];
      ty = nums[5];
    } else if (op === 'Td' && nums.length === 2) {
      tx += nums[0];
      ty += nums[1];
    } else if (op === 'TD' && nums.length === 2) {
      tx += nums[0];
      ty += nums[1];
      leading = -nums[1];
    } else if (op === 'TL' && nums.length === 1) {
      leading = nums[0];
    } else if (op === 'T*') {
      ty -= leading;
    }
  }
  return items;
}

/** 按 y 分行（容差 2），行内按 x 排序 */
function rowsOf(items) {
  const sorted = items.slice().sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const it of sorted) {
    let row = rows.find((r) => Math.abs(r.y - it.y) <= 2);
    if (!row) {
      row = { y: it.y, items: [] };
      rows.push(row);
    }
    row.items.push(it);
  }
  rows.forEach((r) => r.items.sort((a, b) => a.x - b.x));
  rows.sort((a, b) => b.y - a.y);
  return rows;
}

/**
 * 从版面还原「选修模块 → 课程」层级。
 *
 * 行走规则（沿 y 自上而下）：
 *   · 遇到「(2) 选修课」/「(2) 实践选修」→ 切换大节
 *   · 遇到「1) 模块课1」/「2) 模块课2」/「3) 其他」→ 切换模块
 *   · 遇到「A) 程序语言」等 → 切换子模块
 *   · 遇到课程行（x≈72 的 4~5 位课程号）→ 归入当前分组
 *   · 遇到「4. 实践教学环节」等大标题 → 离开选修区
 */
function extractHierarchy() {
  const buf = fs.readFileSync(PDF);
  const streams = extractStreams(buf);
  const pages = streams.map((s) => itemsWithCoords(s)).filter((p) => p.length);

  const blocks = []; // [{ key, label, groups: [{ key, label, courses: [] }] }]
  let block = null;
  let moduleName = null;
  let group = null;

  for (const items of pages) {
    for (const row of rowsOf(items)) {
      const text = row.items.map((i) => i.text).join('').replace(/\s+/g, ' ').trim();
      if (!text) continue;

      // 大节标题：(2) 选修课 / (2) 实践选修
      let m = text.match(/^\((\d+)\)\s*(选修课|实践选修|必修课)(?=\s|$)/);
      if (m) {
        if (m[2] === '选修课') {
          block = { key: 'major', label: '专业课选修', groups: [] };
          blocks.push(block);
        } else if (m[2] === '实践选修') {
          block = { key: 'practice', label: '实践教学选修', groups: [] };
          blocks.push(block);
        } else {
          block = null;
        }
        moduleName = null;
        group = null;
        continue;
      }

      // 离开选修区的大标题（4. 实践教学环节 等）
      if (/^4\.\s*实践教学环节/.test(text)) {
        block = null;
        moduleName = null;
        group = null;
        continue;
      }

      if (!block) continue;

      // 模块：1) 模块课1 / 2) 模块课2 / 3) 其他
      m = text.match(/^(\d+)\)\s*(模块课\d|其他)(?=\s|$)/);
      if (m) {
        moduleName = m[2];
        group = null;
        continue;
      }

      // 子模块：A) 程序语言 / B) 智能交互应用开发 ...
      m = text.match(/^([A-D])\)\s*([^\d]{2,20}?)(?:\s*\d+(?:\.\d+)?\s*学分)?$/);
      if (m) {
        const label = m[2].trim();
        group = { key: `${block.key}|${moduleName || '?'}|${label}`, label, module: moduleName, courses: [] };
        block.groups.push(group);
        continue;
      }

      // 课程行：x≈72 的 4~5 位课程号
      const codeItem = row.items.find((it) => /^\d{4,5}$/.test(it.text) && it.x < 100);
      if (codeItem) {
        if (group) {
          group.courses.push(codeItem.text);
        } else if (moduleName === '其他') {
          // "3) 其他" 没有 A)/B) 子模块，直接归到"其他"
          if (!block.groups.some((g) => g.label === '其他')) {
            block.groups.push({ key: `${block.key}|其他`, label: '其他', module: '其他', courses: [] });
          }
          block.groups.find((g) => g.label === '其他').courses.push(codeItem.text);
        }
      }
    }
  }

  return blocks.filter((b) => b.groups.some((g) => g.courses.length));
}

/** 把 elective-rules.js 的组映射成同构结构，便于对比 */
function rulesToHierarchy() {
  const out = [];
  for (const g of rules.ALL_ELECTIVE_GROUPS) {
    out.push({ key: g.group, kind: g.kind || 'major', courses: g.courses.slice() });
  }
  return out;
}

function main() {
  const check = process.argv.includes('--check');
  const blocks = extractHierarchy();

  console.log('=== 从 PDF 版面还原的选修模块层级 ===\n');
  for (const b of blocks) {
    console.log(`【${b.label}】`);
    for (const g of b.groups) {
      console.log(`  ${g.label}（${g.courses.length} 门）: ${g.courses.join(', ')}`);
    }
    console.log('');
  }

  // 汇总每门课的归属，便于核对
  const pdfMap = new Map();
  for (const b of blocks) {
    for (const g of b.groups) {
      for (const c of g.courses) {
        pdfMap.set(c, `${b.key}|${g.module || ''}|${g.label}`);
      }
    }
  }

  if (check) {
    console.log('=== 与 elective-rules.js 对比 ===\n');
    const ruleMap = new Map();
    for (const g of rules.ALL_ELECTIVE_GROUPS) {
      for (const c of g.courses) {
        ruleMap.set(c, g.group);
      }
    }
    const all = new Set([...pdfMap.keys(), ...ruleMap.keys()]);
    let mismatch = 0;
    for (const c of all) {
      const p = pdfMap.get(c);
      const r = ruleMap.get(c);
      // 规则文件里的 group key 与 PDF 的 key 结构不同，这里只比较"是否同一组"
      // 需要把 PDF 的 label 映射到规则组，见下
    }

    // 用课程集合做对比：每个 PDF 分组应能在规则里找到对应组（课程集合相同）
    for (const b of blocks) {
      for (const g of b.groups) {
        const match = rules.ALL_ELECTIVE_GROUPS.find(
          (x) => JSON.stringify(x.courses.slice().sort()) === JSON.stringify(g.courses.slice().sort())
        );
        if (!match) {
          mismatch++;
          console.log(`✗ ${b.label} / ${g.label}（${g.courses.length} 门）在规则里找不到对应组`);
          console.log(`    课程: ${g.courses.join(', ')}`);
        } else {
          console.log(`✓ ${b.label} / ${g.label} → ${match.group}`);
        }
      }
    }
    console.log('');
    if (mismatch) {
      console.log(`有 ${mismatch} 个分组在规则里没有对应，规则可能过时或归类有误。`);
      process.exit(1);
    }
    console.log('规则与 PDF 版面完全一致 ✓');
  }
}

// 作为模块被 require 时只导出函数，不执行 CLI 逻辑
// （tests/plan-unit.js 会 require 它来做一致性断言）
if (require.main === module) {
  main();
}

module.exports = { extractHierarchy, itemsWithCoords, rowsOf };
