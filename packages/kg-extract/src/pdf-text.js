/**
 * PDF 文本抽取（零依赖）
 *
 * 目标文件为「培养计划」类 PDF：中文以 UTF-16BE 直接编码进 Tj 字符串，
 * 不使用 CID 字体映射，因此可以绕过字体表直接解码。
 *
 * 若遇到真正的 CMap 型 PDF，本模块会抛出明确错误，而不是静默产出空文本。
 */
const fs = require('fs');
const zlib = require('zlib');

/** 解析 PDF 字面量字符串中的转义序列 */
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

/** 在 buffer 中查找所有 stream...endstream 并 inflate */
function extractStreams(buf) {
  const streams = [];
  const marker = Buffer.from('stream');
  // 用 Buffer.indexOf 逐块查找，避免对整份文件做正则回溯
  let pos = 0;
  while (true) {
    const idx = buf.indexOf(marker, pos);
    if (idx === -1) break;
    // 'stream' 关键字后面紧跟 CR/LF；而 'endstream' 里的 stream 前面是 'end'
    const afterKw = buf.subarray(idx + marker.length, idx + marker.length + 2).toString('latin1');
    if (!afterKw.startsWith('\r') && !afterKw.startsWith('\n')) {
      pos = idx + marker.length;
      continue;
    }
    if (idx >= 3 && buf.subarray(idx - 3, idx).toString('latin1') === 'end') {
      pos = idx + marker.length;
      continue;
    }
    let dataStart = idx + marker.length;
    // 跳过 \r\n / \n
    if (buf[dataStart] === 0x0d) dataStart++;
    if (buf[dataStart] === 0x0a) dataStart++;
    const end = buf.indexOf(Buffer.from('endstream'), dataStart);
    if (end === -1) break;
    let raw = buf.subarray(dataStart, end);
    // 去掉尾部换行
    while (raw.length && (raw[raw.length - 1] === 0x0a || raw[raw.length - 1] === 0x0d)) {
      raw = raw.subarray(0, raw.length - 1);
    }
    try {
      streams.push(zlib.inflateSync(raw));
    } catch {
      // 未压缩的流（少见），原样保留
      streams.push(raw);
    }
    pos = end + 9;
  }
  return streams;
}

/** 从内容流中按出现顺序抽取 Tj 字符串，并按文本定位操作符切行 */
function textFromContent(contentBuf) {
  // 关键：内容流是二进制。必须按 latin1 转成字符串，
  // 保证每个字节与一个字符一一对应；若直接让正则作用于 Buffer，
  // Node 会用 UTF-8 解码，中文将不可逆地损坏。
  const content = Buffer.isBuffer(contentBuf) ? contentBuf.toString('latin1') : contentBuf;
  if (content.indexOf('BT') === -1) return [];
  const lines = [];
  let cur = [];
  // 匹配 (...)...Tj 或定位操作符
  const re = /(\((?:\\.|[^\\()])*\))\s*Tj|(Td|TD|T\*)/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    if (m[1] !== undefined) {
      const lit = m[1].slice(1, -1);
      const bytes = unescapePdfString(Buffer.from(lit, 'latin1'));
      const s = decodeUtf16Be(bytes).replace(/\u0000/g, '');
      if (s.trim()) cur.push(s);
    } else if (cur.length) {
      lines.push(cur.join(''));
      cur = [];
    }
  }
  if (cur.length) lines.push(cur.join(''));
  return lines;
}

/**
 * 从内容流中抽取「带坐标的文本项」。
 *
 * 为什么需要它：textFromContent 只按 Td/TD/T* 切行，丢弃了 Tm 里的坐标，
 * 于是**表格类 PDF 的行列结构会丢失**——课表就是典型：7 个"星期"列的文字
 * 被顺序拼在一起，无法判断某门课属于星期几。Tm 的 e、f 两个分量就是
 * 该文本块的 (x, y)，据此可以还原列（星期）与行（节次）。
 *
 * 返回的 x/y 为 null 表示该 Tj 前面没有 Tm（极少数用 Td 定位的情况）。
 */
function itemsFromContent(contentBuf) {
  const content = Buffer.isBuffer(contentBuf) ? contentBuf.toString('latin1') : contentBuf;
  if (content.indexOf('BT') === -1) return [];
  const items = [];
  // 同时匹配 Tm（含 6 个数字）与 Tj，按出现顺序成对取出
  const re =
    /([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+Tm|\(((?:\\.|[^\\()])*)\)\s*Tj/g;
  let m;
  let cur = null;
  while ((m = re.exec(content)) !== null) {
    if (m[1] !== undefined) {
      cur = { x: Number(m[5]), y: Number(m[6]) };
      continue;
    }
    const bytes = unescapePdfString(Buffer.from(m[7], 'latin1'));
    const text = decodeUtf16Be(bytes).replace(/\u0000/g, '');
    if (cur) {
      items.push({ x: cur.x, y: cur.y, text });
      cur = null;
    } else {
      items.push({ x: null, y: null, text });
    }
  }
  return items;
}

/** 按页抽取带坐标的文本项（页序与 extractPdfText 一致） */
function extractPdfItems(pdfPath) {
  const buf = fs.readFileSync(pdfPath);
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error(`不是有效的 PDF 文件: ${pdfPath}`);
  }
  const streams = extractStreams(buf);
  const pages = streams.map((s) => itemsFromContent(s));
  return { pages, pageCount: pages.filter((p) => p.length).length };
}

/** 显式按大端解码 UTF-16，避免 Node 内置换算的字节序陷阱 */
function decodeUtf16Be(bytes) {
  const len = bytes.length - (bytes.length % 2);
  const chars = [];
  for (let i = 0; i < len; i += 2) {
    chars.push(String.fromCharCode((bytes[i] << 8) | bytes[i + 1]));
  }
  if (bytes.length % 2 === 1) {
    chars.push(String.fromCharCode(bytes[bytes.length - 1]));
  }
  return chars.join('');
}

/**
 * 抽取整份 PDF 的文本行。
 * @param {string} pdfPath
 * @returns {{lines: string[], pageCount: number}}
 */
function extractPdfText(pdfPath) {
  const buf = fs.readFileSync(pdfPath);
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error(`不是有效的 PDF 文件: ${pdfPath}`);
  }
  const streams = extractStreams(buf);
  const allLines = [];
  let pageCount = 0;
  for (const s of streams) {
    const lines = textFromContent(s);
    if (lines.length) {
      pageCount++;
      allLines.push(...lines);
    }
  }
  if (allLines.length === 0) {
    throw new Error('未能从 PDF 抽取到任何文本：可能是扫描件或使用了 CMap 字体映射');
  }
  return { lines: allLines, pageCount };
}

module.exports = {
  extractPdfText,
  extractPdfItems,
  extractStreams,
  textFromContent,
  itemsFromContent,
  decodeUtf16Be,
};

if (require.main === module) {
  const target = process.argv[2];
  if (!target) {
    console.error('用法: node pdf-text.js <file.pdf>');
    process.exit(1);
  }
  const { lines, pageCount } = extractPdfText(target);
  console.log(`页数(含文本): ${pageCount}`);
  console.log(`文本行数: ${lines.length}`);
  console.log('---');
  lines.forEach((l) => console.log(l));
}
