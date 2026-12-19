/**
 * NoticeProvider —— 学校官网的「通知公告」与「重要活动」
 *
 * 数据源（浙江理工大学官网，用户指定的信息源）：
 *   通知公告  https://www.zstu.edu.cn/tzgg.htm      （学校主站，共约 881 条）
 *   活动预告  https://news.zstu.edu.cn/hdyg.htm     （新闻网"活动预告"栏目）
 *   理工要闻  https://news.zstu.edu.cn/lgyw.htm     （新闻网"理工要闻"栏目）
 *
 * 为什么自己解析 HTML 而不是找 RSS/接口：
 *   官网是"博达"建站系统，没有 RSS，列表数据直接渲染在服务端 HTML 里。
 *   因此用零依赖的正则提取即可，不需要 headless 浏览器。
 *
 * 设计要点（与 weather.js 保持同一套约束）：
 *   1. ★ 零依赖：只用 Node 内置 http/https/zlib，不引入任何 npm 包。
 *   2. ★ 失败必须优雅降级：官网不可达时返回 ok:false + degraded，
 *      由前端显示"暂时读不到"，**绝不抛异常打断主流程**。
 *   3. ★ 缓存：官网是外部站点，不能每次开页面都打它。
 *      列表 30 分钟、单条详情 6 小时（见 CACHE_TTL）。
 *      有陈旧缓存时优先返回陈旧数据并标 stale，而不是直接变空。
 *   4. ★ 不写文件、不入库：这是只读的公开信息，无需持久化。
 *   5. 三种栏目的 HTML 结构不同（年份/月日/日三种标签顺序），
 *      统一归一到 {title, url, date, source}，前端不用关心来源差异。
 *   6. 解析只用正则且**不引入完整 HTML 解析器**：官网结构固定，
 *      且解析结果有单测固化的样本兜底。
 */

const http = require('http');
const https = require('https');
const zlib = require('zlib');

/** 列表缓存 30 分钟：官网内容变化不频繁，没必要频繁抓 */
const LIST_TTL_MS = 30 * 60 * 1000;
/** 请求超时：官网在校内网很快，8 秒足够；超时就降级，不拖住页面 */
const REQUEST_TIMEOUT_MS = 8000;
/** 单个栏目最多返回多少条 */
const MAX_ITEMS = 12;

/**
 * 栏目定义。
 *   key      程序内部标识
 *   label    界面显示名
 *   url      列表页地址
 *   pattern  解析用的结构标记（正则片段），对应三种不同的建站模板
 */
const SECTIONS = [
  {
    key: 'notice',
    label: '通知公告',
    url: 'https://www.zstu.edu.cn/tzgg.htm',
    // 结构：<a href=".." title=".."> <time><em>28</em><span>2026-07</span></time> <div class="txt"><h3>标题</h3>
    container: 'list_notice',
    timeOrder: 'em-day,span-yearmonth',
  },
  {
    key: 'activity',
    label: '重要活动',
    url: 'https://news.zstu.edu.cn/hdyg.htm',
    // 结构：<li><a href=".." title=".."> <time><span>16</span><em>2026.09</em></time> <div class="txt"><h3>..</h3><p>摘要</p>
    container: 'n_list01',
    timeOrder: 'span-day,em-yearmonth',
  },
  {
    key: 'news',
    label: '理工要闻',
    url: 'https://news.zstu.edu.cn/lgyw.htm',
    // 结构：<li><a href=".." title=".."> ... <div class="txt"><time><i>17</i>/ 2026-12</time><h3>..</h3><p>..
    container: 'n_list03',
    timeOrder: 'i-day,text-yearmonth',
  },
];

/** 简单内存缓存：url -> { at, value } */
const cache = new Map();

/** 带 UA 的 GET；自动处理 gzip/deflate 与编码 */
function fetchText(url, timeout = REQUEST_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let mod;
    try {
      mod = url.startsWith('https') ? https : http;
    } catch (err) {
      return resolve({ ok: false, error: 'URL 不合法：' + err.message });
    }
    const req = mod.get(
      url,
      {
        headers: {
          // 不带 UA 会被部分站点拒绝（403）。这是浏览器的通用 UA，不含个人信息。
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Accept-Encoding': 'gzip, deflate',
        },
        timeout,
      },
      (res) => {
        // 3xx 跟随一次（官网偶有跳转，如 http → https）
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          return resolve(fetchText(next, timeout));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return resolve({ ok: false, error: `HTTP ${res.statusCode}` });
        }
        const chunks = [];
        let stream = res;
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
        else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
        stream.on('data', (c) => chunks.push(c));
        stream.on('end', () => {
          const buf = Buffer.concat(chunks);
          // 官网实测均为 UTF-8；仍按 meta 兜底，避免换站点后乱码
          resolve({ ok: true, text: decodeBody(buf, res.headers) });
        });
        stream.on('error', (err) => resolve({ ok: false, error: '解压失败：' + err.message }));
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: `请求超时（${timeout}ms）` });
    });
    req.on('error', (err) => resolve({ ok: false, error: err.message }));
  });
}

/** 按 Content-Type / meta charset 解码（用内置 TextDecoder，支持 gbk） */
function decodeBody(buf, headers) {
  const ct = String((headers && headers['content-type']) || '');
  let cs = (ct.match(/charset=([\w-]+)/i) || [])[1];
  if (!cs) {
    const head = buf.subarray(0, 2048).toString('latin1');
    cs = (head.match(/charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
  }
  const enc = /gb2312|gbk|gb18030/i.test(cs) ? 'gbk' : 'utf-8';
  try {
    return new TextDecoder(enc).decode(buf);
  } catch {
    return buf.toString('utf-8');
  }
}

/** HTML 实体与空白归一 */
function cleanText(s) {
  return String(s == null ? '' : s)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 从 <time> 块里解析出日期。
 * 三种模板的标签顺序不同，这里统一尝试两个来源：
 *   A) 日 + 年月（如 <em>28</em><span>2026-07</span>）→ 2026-07-28
 *   B) 年月里带日（如 <i>17</i>/ 2026-12）→ 2026-12-17
 * @returns {string|null} YYYY-MM-DD，解析不出返回 null（前端显示"日期未知"而不是瞎猜）
 */
function parseDateBlock(block, text) {
  const em = (block.match(/<em[^>]*>([\s\S]*?)<\/em>/i) || [])[1] || '';
  const sp = (block.match(/<span[^>]*>([\s\S]*?)<\/span>/i) || [])[1] || '';
  const iTag = (block.match(/<i[^>]*>([\s\S]*?)<\/i>/i) || [])[1] || '';

  const dayA = cleanText(em).replace(/\D/g, '');
  const ymA = cleanText(sp);
  const dayB = cleanText(sp).replace(/\D/g, '');
  const ymB = cleanText(em);
  const dayC = cleanText(iTag).replace(/\D/g, '');
  const ymC = cleanText(block.replace(/<i[^>]*>[\s\S]*?<\/i>/i, ''));

  const tryPair = (day, ym) => {
    const d = parseInt(day, 10);
    // 年月支持 2026-07 / 2026.07 / 2026年7月 / 2026-12
    const m = String(ym).match(/(\d{4})\s*[-.\/年]\s*(\d{1,2})/);
    if (!m || !Number.isInteger(d) || d < 1 || d > 31) return null;
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10);
    if (mo < 1 || mo > 12) return null;
    const pad = (n) => String(n).padStart(2, '0');
    const key = `${y}-${pad(mo)}-${pad(d)}`;
    // 用 Date 反查，避免 2026-02-30 这类不存在的日期
    const dt = new Date(`${key}T00:00:00Z`);
    if (Number.isNaN(dt.getTime())) return null;
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d) return null;
    return key;
  };

  return tryPair(dayA, ymA) || tryPair(dayB, ymB) || tryPair(dayC, ymC) || null;
}

/**
 * 截出某个 class 容器的**完整内部 HTML**（按标签深度平衡配对）。
 *
 * 为什么不能简单"截 60000 字符"：那样会把容器后面的导航/页脚也扫进来，
 * 于是"校园精神"这类导航链接被当成通知（测试抓到过）。
 * 这里做一次简单的深度计数：从容器起始标签起，遇到 <div 计数 +1，
 * 遇到 </div> 计数 -1，归零即为容器结束。
 *
 * @param {string} html
 * @param {string} className 形如 list_notice / n_list01 / n_list03
 * @returns {string} 容器内部 HTML；找不到返回 ''
 */
function sliceContainer(html, className) {
  // 找到 class 属性里包含该名的那个 div 的起始标签
  const re = new RegExp(`<div\\b[^>]*class="[^"]*\\b${className}\\b[^"]*"[^>]*>`, 'i');
  const m = re.exec(html);
  if (!m) return '';

  const start = m.index + m[0].length;
  // 从起始标签之后开始按 <div / </div> 计数
  let depth = 1;
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = start;
  let t;
  while ((t = tagRe.exec(html))) {
    if (t[0].startsWith('</')) depth--;
    else depth++;
    if (depth === 0) return html.slice(start, t.index);
  }
  // 没找到闭合（HTML 不完整）：退回"到文末"，至少不丢条目
  return html.slice(start);
}

/**
 * 解析某个栏目的列表页。
 * 只认该栏目容器内的条目，避免把导航/页脚链接也当成通知。
 * @param {string} html
 * @param {object} sec SECTIONS 里的定义
 * @returns {Array<{title,url,date,summary,source,sourceLabel}>}
 */
function parseSection(html, sec) {
  if (!html || typeof html !== 'string') return [];

  // ★ 只解析该栏目的容器内部：否则会把导航链接也当成条目（已实测踩过）。
  const scope = sliceContainer(html, sec.container) || html;

  const out = [];
  const seen = new Set();

  // 兼容两种条目写法：
  //   <a href="..." title="标题"> ... <h3>标题</h3> ...
  //   <li> <a href="..."> ... <h3>标题</h3> ...
  const re = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]{0,1600}?)<\/a>/gi;
  let m;
  while ((m = re.exec(scope))) {
    const href = m[1];
    const inner = m[2];

    // 只收本站文章详情链接（info/N/NNNN.htm），排除 javascript: 与站外导航
    if (!/info\/\d+\/\d+\.htm/i.test(href)) continue;

    const titleAttr = (m[0].match(/\btitle="([^"]*)"/i) || [])[1] || '';
    const h3 = (inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i) || [])[1] || '';
    const title = cleanText(h3) || cleanText(titleAttr);
    if (!title || title.length < 4) continue;

    // URL 归一为绝对地址；详情页统一走 https（实测 http 会 302）
    let url;
    try {
      url = new URL(href, sec.url).toString().replace(/^http:/, 'https:');
    } catch {
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);

    const timeBlock = (inner.match(/<time[^>]*>([\s\S]*?)<\/time>/i) || [])[0] || '';
    const date = parseDateBlock(timeBlock, inner);

    // 摘要：活动预告/要闻里有 <p>，通知公告没有
    const pTag = (inner.match(/<p[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || '';
    const summary = cleanText(pTag).slice(0, 120);

    out.push({
      title: title.slice(0, 120),
      url,
      date,
      summary,
      source: sec.key,
      sourceLabel: sec.label,
    });
    if (out.length >= MAX_ITEMS) break;
  }

  // 按日期倒序（无日期的排最后，保持原始顺序的相对稳定）
  out.sort((a, b) => {
    if (a.date && b.date) return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
    if (a.date && !b.date) return -1;
    if (!a.date && b.date) return 1;
    return 0;
  });

  return out;
}

/** 抓取单个栏目（带缓存与降级） */
async function loadSection(sec, opts = {}) {
  const hit = cache.get(sec.url);
  const now = Date.now();
  if (!opts.force && hit && now - hit.at < LIST_TTL_MS) {
    return { ...hit.value, cached: true, stale: false };
  }

  const r = await fetchText(sec.url);
  if (!r.ok) {
    // 失败时有陈旧缓存就先用着（标注 stale），否则如实报告失败
    if (hit) {
      return { ...hit.value, cached: true, stale: true, error: r.error };
    }
    return {
      ok: false,
      key: sec.key,
      label: sec.label,
      url: sec.url,
      items: [],
      error: r.error,
    };
  }

  const items = parseSection(r.text, sec);
  const value = {
    ok: true,
    key: sec.key,
    label: sec.label,
    url: sec.url,
    items,
    // 解析出 0 条通常是官网改版了 —— 要显式记下来，不能装作"没有通知"
    warning: items.length ? null : '未能从页面解析出条目（官网结构可能已变化）',
  };
  cache.set(sec.url, { at: now, value });
  return { ...value, cached: false, stale: false };
}

/**
 * 取全部栏目。
 * @param {object} [opts]
 * @param {boolean} [opts.force] 忽略缓存
 * @param {string[]} [opts.keys] 只取指定栏目
 * @param {number} [opts.limit] 每个栏目最多几条
 * @returns {Promise<{ok:boolean, degraded:boolean, sections:Array, fetchedAt:string, errors:string[]}>}
 */
async function getNotices(opts = {}) {
  const wanted = opts.keys && opts.keys.length
    ? SECTIONS.filter((s) => opts.keys.includes(s.key))
    : SECTIONS;

  const results = await Promise.all(wanted.map((s) => loadSection(s, opts)));

  const errors = [];
  const sections = results.map((r) => {
    if (!r.ok && r.error) errors.push(`${r.label}：${r.error}`);
    else if (r.warning) errors.push(`${r.label}：${r.warning}`);
    const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : r.items.length;
    return {
      key: r.key,
      label: r.label,
      url: r.url,
      ok: !!r.ok,
      stale: !!r.stale,
      warning: r.warning || null,
      error: r.error || null,
      count: r.items.length,
      items: (r.items || []).slice(0, limit),
    };
  });

  // 只要有任一栏目成功，整体就算可用（部分失败不拖垮全部）
  const anyOk = sections.some((s) => s.ok && s.items.length);
  return {
    ok: anyOk,
    degraded: !sections.every((s) => s.ok && !s.stale),
    sections,
    fetchedAt: new Date().toISOString(),
    errors,
    source: '浙江理工大学官网',
  };
}

/** 清缓存（测试与"手动刷新"用） */
function clearCache() {
  cache.clear();
}

/** 供测试与文档使用：栏目定义 */
function listSections() {
  return SECTIONS.map((s) => ({ key: s.key, label: s.label, url: s.url }));
}

module.exports = {
  getNotices,
  parseSection,
  parseDateBlock,
  sliceContainer,
  cleanText,
  fetchText,
  decodeBody,
  clearCache,
  listSections,
  SECTIONS,
  LIST_TTL_MS,
  MAX_ITEMS,
};
