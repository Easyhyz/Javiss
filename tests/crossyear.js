/**
 * 跨年 / 跨月回归测试
 * 用法: node tests/crossyear.js
 *
 * 为什么单独有这个文件：
 * 日历「至少显示到七天后」是需求的硬性条款，而它最容易在**月末与年末**失效。
 *
 * 真实系统日期无法被伪造成 12.31，所以这里用两种手段还原现场：
 *   1. 一个本地 stub 冒充 Open-Meteo，返回 2026-12-31 → 2027-01-09 的 10 天预报，
 *      从而出现「日历还在 12 月，天气条已指向次年 1 月」的局面；
 *   2. 一个**仅测试用**的 Date 预载垫片（`--require` 注入给 API 进程，不改动任何生产代码），
 *      让服务端认为"今天"就是 2026-12-31，精确复现用户所问的场景。
 *
 * 它守的是两个曾经真实出现的问题：
 *   ① 12.31 打开日历时，网格原本只排到次年 1.3，看不到 1.7；
 *   ② 点跨月的天气条（如 1.7）时，备忘面板切过去了，日历却仍停在 12 月、
 *      没有任何高亮 —— 用户会以为点击没生效。
 */
const { spawn } = require('child_process');
const net = require('net');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const STUB_PORT = 8796;
const APP_PORT_A = 8797; // 真实时钟：验证"跨月点击自动翻月"
const APP_PORT_B = 8798; // 伪造时钟为 2026-12-31：验证用户所问的场景

function findBrowser() {
  const candidates = [
    process.env.JAVIS_BROWSER,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}

/** 冒充 Open-Meteo，固定返回跨年的 10 天（2026-12-31 → 2027-01-09） */
function startStub() {
  const days = [];
  const start = Date.parse('2026-12-31T00:00:00Z');
  for (let i = 0; i < 10; i++) days.push(new Date(start + i * 86400000).toISOString().slice(0, 10));
  const srv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      timezone: 'Asia/Shanghai',
      current: {
        time: '2026-12-31T12:00', temperature_2m: 4.8, apparent_temperature: 2.1,
        relative_humidity_2m: 62, is_day: 1, weather_code: 3, wind_speed_10m: 9.4,
      },
      daily: {
        time: days,
        weather_code: days.map(() => 3),
        temperature_2m_max: days.map((_, i) => 8 + i),
        temperature_2m_min: days.map((_, i) => 1 + i),
        precipitation_probability_max: days.map(() => 20),
      },
    }));
  });
  return new Promise((r) => srv.listen(STUB_PORT, '127.0.0.1', () => r(srv)));
}

/**
 * 仅测试用的 Date 垫片：让进程认为"现在"是 2026-12-31 12:00 (Asia/Shanghai)。
 * 通过 `node --require <此文件>` 注入，**不修改任何生产代码**。
 */
function writeDateShim() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'javiss-shim-'));
  const file = path.join(dir, 'fake-date.js');
  fs.writeFileSync(file, `
const RealDate = Date;
const FIXED = RealDate.parse('2026-12-31T04:00:00.000Z'); // 北京时间 12:00
class FakeDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FIXED);
    else super(...args);
  }
  static now() { return FIXED; }
}
globalThis.Date = FakeDate;
`, 'utf-8');
  return { file, dir };
}

function wsConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const u = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(Number(u.port), u.hostname, () => {
      sock.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\n` +
          `Connection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      );
    });
    let hs = false, buf = Buffer.alloc(0);
    const handlers = new Set();
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!hs) {
        const i = buf.indexOf('\r\n\r\n');
        if (i === -1) return;
        if (!/101/.test(buf.subarray(0, i).toString('latin1').split('\r\n')[0])) return reject(new Error('握手失败'));
        hs = true; buf = buf.subarray(i + 4);
        resolve({ send, onMessage, close });
      }
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + len) return;
        const p = buf.subarray(off, off + len); buf = buf.subarray(off + len);
        const t = p.toString('utf-8'); if (t) handlers.forEach((h) => h(t));
      }
    });
    sock.on('error', reject);
    function send(obj) {
      const d = Buffer.from(JSON.stringify(obj), 'utf-8'), len = d.length;
      let h;
      if (len < 126) h = Buffer.from([0x81, 0x80 | len]);
      else if (len < 65536) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 0xfe; h.writeUInt16BE(len, 2); }
      else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 0xff; h.writeBigUInt64BE(BigInt(len), 2); }
      const m = crypto.randomBytes(4), out = Buffer.alloc(len);
      for (let i = 0; i < len; i++) out[i] = d[i] ^ m[i % 4];
      sock.write(Buffer.concat([h, m, out]));
    }
    function onMessage(fn) { handlers.add(fn); }
    function close() { try { sock.destroy(); } catch {} }
  });
}

/**
 * 起一套「伪造/真实时钟的 API + 浏览器」，返回可用的 DOM 求值句柄。
 * @param {object} o { appPort, cdpPort, fakeDateShim }
 */
async function openScenario(o) {
  const args = [];
  if (o.fakeDateShim) args.push('--require', o.fakeDateShim);
  args.push(path.join(ROOT, 'apps/api/src/server.js'));
  const app = spawn(process.execPath, args, {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(o.appPort), JAVIS_WEATHER_BASE: `http://127.0.0.1:${STUB_PORT}/v1/forecast` },
  });
  await sleep(2600);

  const profile = path.join(os.tmpdir(), `javiss-xy-${o.cdpPort}-${process.pid}`);
  fs.mkdirSync(profile, { recursive: true });
  const br = spawn(o.browser, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    `--remote-debugging-port=${o.cdpPort}`, `--user-data-dir=${profile}`,
    '--window-size=1400,900', `http://127.0.0.1:${o.appPort}/`,
  ], { stdio: 'ignore' });

  const cleanup = () => {
    try { ws && ws.close(); } catch {}
    try { br.kill(); } catch {}
    try { app.kill(); } catch {}
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  };
  let ws = null;

  let page = null;
  for (let i = 0; i < 70; i++) {
    await sleep(300);
    try {
      page = await new Promise((res, rej) => {
        http.get({ host: '127.0.0.1', port: o.cdpPort, path: '/json/list' }, (r) => {
          let d = ''; r.on('data', (c) => (d += c));
          r.on('end', () => { const l = JSON.parse(d); res(l.find((t) => t.type === 'page' && t.url.includes('127.0.0.1'))); });
        }).on('error', rej);
      });
      if (page && page.webSocketDebuggerUrl) break;
    } catch {}
  }
  if (!page) { cleanup(); throw new Error('浏览器未就绪'); }

  ws = await wsConnect(page.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  ws.onMessage((t) => { let m; try { m = JSON.parse(t); } catch { return; } if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const cmd = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; pend.set(i, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
    ws.send({ id: i, method, params });
    setTimeout(() => { if (pend.has(i)) { pend.delete(i); rej(new Error(method + ' 超时')); } }, 25000);
  });
  const ev = async (e) => {
    const r = await cmd('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'JS 异常');
    return r.result.value;
  };
  await cmd('Runtime.enable');

  // 等页面把图谱与天气都拉回来
  for (let i = 0; i < 60; i++) {
    await sleep(400);
    const n = await ev(`document.querySelectorAll('.ip-day').length`);
    if (n >= 10) break;
  }
  return { ev, cmd, cleanup };
}

(async () => {
  const browser = findBrowser();
  if (!browser) {
    console.error('未找到 Chrome / Edge，无法运行跨年渲染测试');
    process.exit(1);
  }
  console.log('\n=== 跨年 / 跨月回归测试 ===');
  console.log(`浏览器: ${browser}\n`);

  // ================= [A] 纯函数层 =================
  console.log('[A] 纯函数：12.31 的网格必须覆盖到次年 1.7');
  const cal = require(path.join(ROOT, 'packages/kg-core/src/calendar'));
  const dec31 = cal.buildMonthGrid(2026, 12, { today: '2026-12-31' });
  check('12-31 的 12 月视图含 2027-01-07', dec31.cells.some((c) => c.date === '2027-01-07'));
  check('向前可见 ≥7 天', dec31.forwardDays >= 7, `实际 ${dec31.forwardDays}`);
  check('格数为 7 的倍数', dec31.cells.length % 7 === 0, `实际 ${dec31.cells.length}`);
  check('不超上限', dec31.cells.length <= cal.MAX_CELLS, `实际 ${dec31.cells.length}`);
  check('跨年补齐格子标记为非当月（前端置灰）',
    dec31.cells.filter((c) => c.date.startsWith('2027')).every((c) => c.inMonth === false));
  check('日期逐日连续无断档', (() => {
    for (let i = 1; i < dec31.cells.length; i++) {
      if (cal.daysBetweenKeys(dec31.cells[i - 1].date, dec31.cells[i].date) !== 1) return false;
    }
    return true;
  })());
  check('shiftDateKey 跨年 +7 = 2027-01-07', cal.shiftDateKey('2026-12-31', 7) === '2027-01-07');

  // 全量扫描：硬性条款不能只在样本点上成立
  let bad = 0, min = Infinity, scanned = 0;
  for (let y = 2020; y <= 2035; y++) {
    for (let m = 1; m <= 12; m++) {
      const dim = cal.daysInMonth(y, m);
      for (let d = 1; d <= dim; d++) {
        const t = cal.toDateKey(y, m, d);
        const g = cal.buildMonthGrid(y, m, { today: t });
        scanned++;
        if (g.forwardDays < cal.MIN_FORWARD_DAYS) bad++;
        if (!g.cells.some((c) => c.date === cal.shiftDateKey(t, cal.MIN_FORWARD_DAYS))) bad++;
        if (g.forwardDays < min) min = g.forwardDays;
      }
    }
  }
  check(`2020–2035 共 ${scanned} 天全部 ≥7 天（含跨年/闰年/月末）`, bad === 0, `不达标 ${bad} 例`);
  check('最小值恰为 7（未过度补齐）', min === cal.MIN_FORWARD_DAYS, `实际 ${min}`);

  const stub = await startStub();
  const shim = writeDateShim();

  try {
    // ============ [B~E] 真实时钟：守"点跨月日期要自动翻月" ============
    console.log('\n[B] 渲染层（真实时钟）：预报条跨到次年 1 月');
    const A = await openScenario({ browser, appPort: APP_PORT_A, cdpPort: 9339 });
    try {
      await A.ev(`document.getElementById('islandBtn').click()`);
      await sleep(900);
      const chips = await A.ev(`Array.prototype.map.call(document.querySelectorAll('.ip-day'), function(e){ return e.dataset.date; })`);
      // 注意：stub 固定返回 2026-12-31 起的 10 天（与真实系统日期无关），
      // 所以这里断言的是"首日 = stub 首日"，而不是"首日 = 今天"。
      check('预报条首日为 stub 首日 2026-12-31', chips[0] === '2026-12-31', chips[0]);
      check('预报条含 2027-01-07', chips.includes('2027-01-07'));
      check('预报条确实跨年（存在 2027 年日期）', chips.some((d) => d.startsWith('2027')));
      check('预报条共 10 天', chips.length === 10, `实际 ${chips.length}`);

      const before = await A.ev(`(function(){
        var cells = document.querySelectorAll('.ip-cell');
        var today = Array.prototype.filter.call(cells, function(c){ return c.classList.contains('today'); })[0];
        var gridEnd = cells[cells.length - 1].dataset.date;
        var t = today ? Date.parse(today.dataset.date + 'T00:00:00Z') : null;
        var need7 = t ? new Date(t + 7 * 86400000).toISOString().slice(0, 10) : null;
        return {
          label: document.getElementById('calLabel').textContent,
          gridEnd: gridEnd,
          todayKey: today ? today.dataset.date : null,
          need7: need7,
          forwardDays: t ? Math.round((Date.parse(gridEnd + 'T00:00:00Z') - t) / 86400000) : null,
          hasNeed7: need7 ? !!document.querySelector('.ip-cell[data-date="' + need7 + '"]') : false
        };
      })()`);
      check('日历向前覆盖 ≥7 天', before.forwardDays >= 7, `实际 ${before.forwardDays} 天（末 ${before.gridEnd}）`);
      check('网格里确实有"今天 +7"那一格', before.hasNeed7 === true, `期望 ${before.need7}，末 ${before.gridEnd}`);

      console.log('\n[C] 点跨月天气条 → 日历须自动翻月');
      const clicked = await A.ev(`(function(){
        var c = document.querySelectorAll('.ip-day');
        for (var i = 0; i < c.length; i++) { if (c[i].dataset.date === '2027-01-07') { c[i].click(); return true; } }
        return false;
      })()`);
      check('找到并点击了 2027-01-07 天气条', clicked === true);
      await sleep(1300);
      const after = await A.ev(`(function(){
        var sel = Array.prototype.filter.call(document.querySelectorAll('.ip-cell'), function(c){ return c.classList.contains('selected'); });
        return {
          label: document.getElementById('calLabel').textContent,
          selected: sel[0] ? sel[0].dataset.date : null,
          selectedCount: sel.length,
          hasCell: !!document.querySelector('.ip-cell[data-date="2027-01-07"]'),
          memoTitle: document.getElementById('memoTitle').textContent
        };
      })()`);
      check('日历自动翻到 2027年1月', after.label === '2027年1月', `实际 ${after.label}`);
      check('2027-01-07 被唯一选中', after.selectedCount === 1 && after.selected === '2027-01-07',
        `selected=${after.selected} count=${after.selectedCount}`);
      check('日历里存在该格子（有高亮可看）', after.hasCell === true);
      check('备忘面板标题同步（日历与备忘不打架）', after.memoTitle.indexOf('2027-01-07') === 0, after.memoTitle);

      console.log('\n[D] "今天"按钮在跨年后仍正确');
      await A.ev(`document.getElementById('calToday').click()`);
      await sleep(1300);
      const back = await A.ev(`(function(){
        var sel = Array.prototype.filter.call(document.querySelectorAll('.ip-cell'), function(c){ return c.classList.contains('selected'); });
        var today = Array.prototype.filter.call(document.querySelectorAll('.ip-cell'), function(c){ return c.classList.contains('today'); });
        return {
          label: document.getElementById('calLabel').textContent,
          selected: sel[0] ? sel[0].dataset.date : null,
          todayKey: today[0] ? today[0].dataset.date : null
        };
      })()`);
      check('回到今天所在月份', back.label === '2026年12月', `实际 ${back.label}`);
      check('回到今天后选中今天', back.selected === back.todayKey, `selected=${back.selected} today=${back.todayKey}`);
    } finally {
      A.cleanup();
    }

    // ============ [E] 伪造时钟 = 2026-12-31：用户所问的原场景 ============
    console.log('\n[E] 服务端"今天"=2026-12-31（Date 垫片注入，不改生产代码）');
    const B = await openScenario({ browser, appPort: APP_PORT_B, cdpPort: 9340, fakeDateShim: shim.file });
    try {
      const apiToday = await B.ev(`fetch('/api/calendar').then(function(r){return r.json();}).then(function(j){return j.today;})`);
      check('服务端认为今天是 2026-12-31', apiToday === '2026-12-31', `实际 ${apiToday}`);

      await B.ev(`document.getElementById('islandBtn').click()`);
      await sleep(900);
      const q = await B.ev(`(function(){
        var cells = document.querySelectorAll('.ip-cell');
        var today = Array.prototype.filter.call(cells, function(c){ return c.classList.contains('today'); })[0];
        var gridEnd = cells[cells.length - 1].dataset.date;
        var t = today ? Date.parse(today.dataset.date + 'T00:00:00Z') : null;
        return {
          label: document.getElementById('calLabel').textContent,
          cellCount: cells.length,
          todayKey: today ? today.dataset.date : null,
          gridEnd: gridEnd,
          forwardDays: t ? Math.round((Date.parse(gridEnd + 'T00:00:00Z') - t) / 86400000) : null,
          has0107: !!document.querySelector('.ip-cell[data-date="2027-01-07"]')
        };
      })()`);
      check('日历默认停在 2026年12月', q.label === '2026年12月', `实际 ${q.label}`);
      check('今天被标为 2026-12-31', q.todayKey === '2026-12-31', `实际 ${q.todayKey}`);
      check('★ 12 月视图里能看到 2027-01-07（用户所问的答案）', q.has0107 === true, `网格末 ${q.gridEnd}`);
      check('★ 向前覆盖 ≥7 天', q.forwardDays >= 7, `实际 ${q.forwardDays} 天`);
      check('格数为 7 的倍数且不超上限', q.cellCount % 7 === 0 && q.cellCount <= cal.MAX_CELLS, `实际 ${q.cellCount}`);
      check('网格末覆盖到 2027-01-10（含 7 天后的余量）', q.gridEnd === '2027-01-10', `实际 ${q.gridEnd}`);

      // 6 周（42 格）比常规 5 周多一行，要确认浮层没被撑破/不可用。
      // ★ 必须在"仍停在 12 月（6 行）"时测量，所以放在翻月之前。
      const layout = await B.ev(`(function(){
        var p = document.getElementById('islandPanel');
        var grid = document.getElementById('calGrid');
        var cell = grid.firstElementChild;
        var r = p.getBoundingClientRect();
        var cs = getComputedStyle(p);
        return {
          panelH: Math.round(r.height),
          panelW: Math.round(r.width),
          viewportH: window.innerHeight,
          viewportW: window.innerWidth,
          overflowY: cs.overflowY,
          scrollable: p.scrollHeight > p.clientHeight + 1,
          cellW: Math.round(cell.getBoundingClientRect().width),
          cellH: Math.round(cell.getBoundingClientRect().height),
          cellRows: Math.round(grid.getBoundingClientRect().height / cell.getBoundingClientRect().height)
        };
      })()`);
      check('浮层宽度未超出视口', layout.panelW <= layout.viewportW, `${layout.panelW} vs ${layout.viewportW}`);
      check('浮层高度在视口内或可滚动', layout.panelH <= layout.viewportH || layout.scrollable === true,
        `高 ${layout.panelH} / 视口 ${layout.viewportH}，可滚动=${layout.scrollable}`);
      check('日历实际渲染为 6 行（12.31 补齐的效果）', layout.cellRows === 6, `实际 ${layout.cellRows} 行`);
      check('补齐后格子尺寸仍正常（未被压扁）', layout.cellW >= 20 && layout.cellH >= 20,
        `${layout.cellW}×${layout.cellH}px`);
      console.log(`     浮层 ${layout.panelW}×${layout.panelH}px  视口 ${layout.viewportW}×${layout.viewportH}  日历 ${layout.cellRows} 行  格子 ${layout.cellW}×${layout.cellH}px`);

      // 截图留档：先拍"12.31 打开日历"这一画面（用户所问的正题）
      try {
        const shot = await B.cmd('Page.captureScreenshot', { format: 'png' });
        const outDir = path.join(ROOT, 'docs');
        fs.mkdirSync(outDir, { recursive: true });
        const f = path.join(outDir, '_crossyear-verify.png');
        fs.writeFileSync(f, Buffer.from(shot.data, 'base64'));
        check('跨年场景截图留档', fs.statSync(f).size > 5000, `${fs.statSync(f).size} bytes`);
        console.log(`     ${f}`);
      } catch (e) {
        check('跨年场景截图留档', false, e.message);
      }

      // 翻到次年 1 月，1.1~1.7 完整可见
      const nextBtn = await B.ev(`(function(){
        var b = document.querySelectorAll('.ip-nav');
        // 两个 ip-nav 依次是"上一月""下一月"，用后者往后翻
        if (b.length >= 2) { b[1].click(); return b.length; }
        return 0;
      })()`);
      await sleep(1300);
      const janView = await B.ev(`(function(){
        var cells = document.querySelectorAll('.ip-cell');
        var week = ['01','02','03','04','05','06','07'];
        return {
          label: document.getElementById('calLabel').textContent,
          allSeven: week.every(function(d){ return !!document.querySelector('.ip-cell[data-date="2027-01-' + d + '"]'); })
        };
      })()`);
      check('可翻到 2027年1月', janView.label === '2027年1月', `实际 ${janView.label}（按钮数 ${nextBtn}）`);
      check('1.1～1.7 七格全部可见', janView.allSeven === true);
    } finally {
      B.cleanup();
    }
  } finally {
    try { stub.close(); } catch {}
    try { fs.rmSync(shim.dir, { recursive: true, force: true }); } catch {}
  }

  console.log('\n' + '='.repeat(48));
  console.log(`通过 ${pass} / 失败 ${fail}`);
  if (fail) {
    console.log('\n失败项:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('全部通过 ✓');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
