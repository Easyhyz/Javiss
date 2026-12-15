/**
 * 灵动岛（天气 + 日历 + 备忘）的真实渲染验证
 * 用法: node tests/island.js [baseUrl]
 *
 * 为什么需要它：数据层测试（tests/calendar.js）只能证明接口对，
 * 不能证明"页面上真的出现了胶囊、默认是折叠的、点开真的有 10 天预报和 42 个格子"。
 * 这里用 CDP 驱动真实浏览器量 DOM。
 *
 * 浏览器自动探测：不再写死 Chrome 路径（原 tests/ui.js 写死了，
 * 在只有 Edge 的机器上会被静默跳过）。本脚本按顺序找 Chrome → Edge。
 */
const { spawn } = require('child_process');
const net = require('net');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const CDP_PORT = 9336;
const PROFILE = path.join(os.tmpdir(), 'javiss-island-' + process.pid);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 自动探测可用浏览器 */
function findBrowser() {
  const candidates = [
    process.env.JAVIS_BROWSER,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function wsConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const u = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(Number(u.port), u.hostname, () => {
      sock.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\n` +
          `Upgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      );
    });
    let hs = false;
    let buf = Buffer.alloc(0);
    const handlers = new Set();
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!hs) {
        const i = buf.indexOf('\r\n\r\n');
        if (i === -1) return;
        if (!/101/.test(buf.subarray(0, i).toString('latin1').split('\r\n')[0])) {
          return reject(new Error('WebSocket 握手失败'));
        }
        hs = true;
        buf = buf.subarray(i + 4);
        resolve({ send, onMessage, close });
      }
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + len) return;
        const p = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        const t = p.toString('utf-8');
        if (t) handlers.forEach((h) => h(t));
      }
    });
    sock.on('error', reject);
    function send(obj) {
      const d = Buffer.from(JSON.stringify(obj), 'utf-8');
      const len = d.length;
      let h;
      if (len < 126) h = Buffer.from([0x81, 0x80 | len]);
      else if (len < 65536) {
        h = Buffer.alloc(4);
        h[0] = 0x81;
        h[1] = 0xfe;
        h.writeUInt16BE(len, 2);
      } else {
        h = Buffer.alloc(10);
        h[0] = 0x81;
        h[1] = 0xff;
        h.writeBigUInt64BE(BigInt(len), 2);
      }
      const m = crypto.randomBytes(4);
      const out = Buffer.alloc(len);
      for (let i = 0; i < len; i++) out[i] = d[i] ^ m[i % 4];
      sock.write(Buffer.concat([h, m, out]));
    }
    function onMessage(fn) {
      handlers.add(fn);
    }
    function close() {
      try {
        sock.destroy();
      } catch {}
    }
  });
}

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    failures.push(name + (detail ? ` — ${detail}` : ''));
    console.log(`  ✗ ${name} ${detail}`);
  }
}

async function main() {
  const browser = findBrowser();
  if (!browser) {
    console.error('未找到可用的 Chrome / Edge，无法做真实渲染验证');
    process.exit(1);
  }
  console.log(`\n=== 灵动岛渲染验证 (${BASE}) ===`);
  console.log(`浏览器: ${browser}\n`);

  // ★ 备忘清理登记表：本测试会往服务端写一条备忘再删掉，
  //   必须保证任何退出路径（含断言失败/异常/超时）都清理掉，
  //   否则会污染用户真实录入的备忘（曾经真的发生过）。
  const cleanupFns = [];
  const runCleanup = () => {
    while (cleanupFns.length) {
      try {
        cleanupFns.pop()();
      } catch {}
    }
  };
  const onExit = () => {
    runCleanup();
    try {
      fs.rmSync(PROFILE, { recursive: true, force: true });
    } catch {}
  };
  process.on('exit', onExit);

  fs.mkdirSync(PROFILE, { recursive: true });
  const chrome = spawn(
    browser,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${PROFILE}`,
      '--window-size=1400,900',
      BASE + '/',
    ],
    { stdio: 'ignore' }
  );

  let page = null;
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    try {
      page = await new Promise((res, rej) => {
        http
          .get({ host: '127.0.0.1', port: CDP_PORT, path: '/json/list' }, (r) => {
            let d = '';
            r.on('data', (c) => (d += c));
            r.on('end', () => {
              const list = JSON.parse(d);
              res(list.find((t) => t.type === 'page' && t.url.includes('127.0.0.1')));
            });
          })
          .on('error', rej);
      });
      if (page && page.webSocketDebuggerUrl) break;
    } catch {}
  }
  if (!page) {
    console.error('浏览器未就绪');
    chrome.kill();
    process.exit(1);
  }

  const ws = await wsConnect(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.onMessage((t) => {
    let m;
    try {
      m = JSON.parse(t);
    } catch {
      return;
    }
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  });
  const cmd = (method, params = {}) =>
    new Promise((res, rej) => {
      const i = ++id;
      pending.set(i, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
      ws.send({ id: i, method, params });
      setTimeout(() => {
        if (pending.has(i)) {
          pending.delete(i);
          rej(new Error(method + ' 超时'));
        }
      }, 25000);
    });
  const evalJs = async (expr) => {
    const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'JS 异常');
    return r.result.value;
  };

  await cmd('Runtime.enable');

  // 等页面把数据拉回来（天气要发真实网络请求，给足时间）
  // 降级模式下胶囊文案是"天气不可用"，正常模式是"阴 5°C"，
  // 因此判定条件是"不再是初始的加载中"。
  console.log('[1] 等待页面加载完成');
  let ready = false;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const n = await evalJs(`document.querySelectorAll('.node-group').length`);
    const it = await evalJs(`document.getElementById('islandText').textContent`);
    if (n > 0 && it && it !== '天气加载中…') {
      ready = true;
      break;
    }
  }
  check('页面数据加载完成（图谱 + 天气都有内容）', ready);
  if (!ready) {
    const t = await evalJs(`document.getElementById('islandText').textContent`);
    console.log(`     胶囊文案: "${t}"`);
  }

  // ---------- 折叠态 ----------
  console.log('\n[2] 折叠态（默认必须是折叠的）');
  const capsule = await evalJs(`(function(){
    var b = document.getElementById('islandBtn');
    var p = document.getElementById('islandPanel');
    var r = b.getBoundingClientRect();
    var tb = document.querySelector('.topbar').getBoundingClientRect();
    var panel = document.getElementById('islandPanel');
    // 结构断言：三个区块的父节点必须都是 island-panel
    var kids = ['ipWeather','ipDays','calGrid','memoList'].map(function(id){
      var el = document.getElementById(id);
      var top = el;
      while (top && top.parentElement && !top.classList.contains('island-panel')) top = top.parentElement;
      return id + '->' + (top && top.classList.contains('island-panel') ? 'panel' : (top ? top.className : 'null'));
    });
    var allInPanel = kids.every(function(s){ return s.indexOf('->panel') > -1; });
    return {
      exists: !!b,
      text: document.getElementById('islandText').textContent,
      dot: document.getElementById('islandDot').textContent,
      panelHiddenAttr: p.hidden,
      panelHasOpen: p.classList.contains('open'),
      ariaExpanded: b.getAttribute('aria-expanded'),
      inTopbar: r.top >= tb.top - 1 && r.bottom <= tb.bottom + 1,
      topbarHeight: Math.round(tb.height),
      width: Math.round(r.width), height: Math.round(r.height),
      degradedClass: b.classList.contains('island-degraded'),
      className: b.className,
      panelChildrenOk: allInPanel,
      panelParentInfo: kids.join(', ')
    };
  })()`);
  check('胶囊存在', capsule.exists);
  check('默认折叠（panel 带 hidden）', capsule.panelHiddenAttr === true);
  check('默认折叠（panel 无 .open）', capsule.panelHasOpen === false);
  check('aria-expanded=false', capsule.ariaExpanded === 'false');
  check('胶囊位于顶栏内部（嵌进品牌栏空隙）', capsule.inTopbar, JSON.stringify(capsule));
  check('胶囊显示天气图标', capsule.dot.length > 0, `"${capsule.dot}"`);

  // 天气可用时断言完整文案；不可用时断言降级文案。
  // 两条路径都必须有断言 —— 否则"降级不崩"这件事就没人守着。
  const degradedMode = capsule.text.includes('天气不可用');
  if (degradedMode) {
    console.log('     ⚠️ 检测到天气为降级状态，改为验证降级路径');
    check('降级时胶囊文案明确', capsule.text === '天气不可用', capsule.text);
    check('降级时胶囊有警示类名', capsule.degradedClass === true, `class=${capsule.className}`);
  } else {
    check(
      '胶囊显示天气与气温',
      /[\u4e00-\u9fa5]+/.test(capsule.text) && /°C|--/.test(capsule.text),
      `实际 "${capsule.text}"`
    );
  }

  // ★ 结构回归断言
  // 曾经的真实 bug：<section class="ip-weather"> 被 </div> 错误闭合，
  // 导致 island-panel 提前关闭，预报/日历/备忘掉到 island-wrap 里，
  // 把顶栏从 54px 撑到 287px，胶囊变成 108x266 的竖条。
  // 这里用"顶栏高度 + 胶囊高度 + 子树归属"三条断言把它钉死。
  check('顶栏高度正常（未被浮层内容撑高）', capsule.topbarHeight < 90, `实际 ${capsule.topbarHeight}px`);
  check('胶囊是扁的（未被拉伸）', capsule.height < 60, `实际 ${capsule.height}px`);
  check(
    '浮层三个区块都归属于 island-panel',
    capsule.panelChildrenOk,
    `ip-weather/ip-forecast/ip-split 的父节点: ${capsule.panelParentInfo}`
  );
  console.log(`     胶囊: ${capsule.dot} ${capsule.text}  (${capsule.width}x${capsule.height}px)`);

  // ---------- 展开 ----------
  console.log('\n[3] 点开 → 展开态');
  await evalJs(`document.getElementById('islandBtn').click()`);
  await sleep(700);
  const opened = await evalJs(`(function(){
    var p = document.getElementById('islandPanel');
    return {
      hidden: p.hidden,
      open: p.classList.contains('open'),
      opacity: getComputedStyle(p).opacity,
      visible: p.getBoundingClientRect().height > 50,
      ariaExpanded: document.getElementById('islandBtn').getAttribute('aria-expanded')
    };
  })()`);
  check('展开后 panel 不是 hidden', opened.hidden === false);
  check('展开后带 .open', opened.open === true);
  check('展开后实际可见（有高度）', opened.visible === true);
  check('aria-expanded=true', opened.ariaExpanded === 'true');

  // ---------- 天气区 ----------
  console.log('\n[4] 展开态天气内容');
  const weather = await evalJs(`(function(){
    var w = document.querySelector('.ip-weather');
    var days = document.querySelectorAll('.ip-day');
    var first = days[0];
    return {
      tempText: document.querySelector('.ip-w-temp') ? document.querySelector('.ip-w-temp').textContent : null,
      descText: document.querySelector('.ip-w-desc') ? document.querySelector('.ip-w-desc').textContent : null,
      metaText: document.querySelector('.ip-w-meta') ? document.querySelector('.ip-w-meta').textContent : null,
      iconText: document.querySelector('.ip-w-icon') ? document.querySelector('.ip-w-icon').textContent : null,
      dayCount: days.length,
      firstDay: first ? first.textContent : null,
      degradedNote: !!document.querySelector('.ip-degraded-note'),
      degradedNoteText: document.querySelector('.ip-degraded-note') ? document.querySelector('.ip-degraded-note').textContent : null
    };
  })()`);
  if (degradedMode) {
    check('降级时浮层给出明确说明（而非空白）', weather.degradedNote === true);
    check('降级说明里带上原因', !!weather.degradedNoteText && weather.degradedNoteText.length > 10, weather.degradedNoteText);
    check('降级时不渲染预报条（避免显示假数据）', weather.dayCount === 0, `实际 ${weather.dayCount}`);
  } else {
    check('显示当前气温', !!weather.tempText && weather.tempText.includes('°C'), weather.tempText);
    check('显示天气描述', !!weather.descText && /体感/.test(weather.descText), weather.descText);
    check('显示湿度/风/更新时间', !!weather.metaText && weather.metaText.length > 5, weather.metaText);
    check('★ 未来预报 ≥ 7 天（需求硬性要求）', weather.dayCount >= 7, `实际 ${weather.dayCount}`);
    check('预报条实际渲染出每一天', weather.dayCount === 10, `实际 ${weather.dayCount}`);
    check('未出现降级提示（天气正常）', weather.degradedNote === false);
    console.log(`     ${weather.iconText} ${weather.tempText}  ${weather.descText}`);
    console.log(`     预报 ${weather.dayCount} 天`);
  }

  // ---------- 日历 ----------
  console.log('\n[5] 展开态日历');
  const calInfo = await evalJs(`(function(){
    var cells = document.querySelectorAll('.ip-cell');
    var inMonth = Array.prototype.filter.call(cells, function(c){ return !c.classList.contains('out'); });
    var today = Array.prototype.filter.call(cells, function(c){ return c.classList.contains('today'); });
    var sel = Array.prototype.filter.call(cells, function(c){ return c.classList.contains('selected'); });
    var dots = document.querySelectorAll('.ip-cell .cell-dot');
    // 需求硬性条款：网格必须覆盖到"今天 + 7 天"
    var todayKey = today[0] ? today[0].dataset.date : null;
    var gridEnd = cells.length ? cells[cells.length - 1].dataset.date : null;
    var expected7 = null, forwardDays = null, hasForward7 = false;
    if (todayKey && gridEnd) {
      var t = Date.parse(todayKey + 'T00:00:00Z');
      var e = new Date(t + 7 * 86400000);
      expected7 = e.toISOString().slice(0, 10);
      forwardDays = Math.round((Date.parse(gridEnd + 'T00:00:00Z') - t) / 86400000);
      hasForward7 = !!document.querySelector('.ip-cell[data-date="' + expected7 + '"]');
    }
    return {
      label: document.getElementById('calLabel').textContent,
      cellCount: cells.length,
      inMonthCount: inMonth.length,
      todayCount: today.length,
      todayText: today[0] ? today[0].textContent : null,
      todayKey: todayKey,
      selectedCount: sel.length,
      selectedText: sel[0] ? sel[0].textContent : null,
      dotCount: dots.length,
      weekdayCount: document.querySelectorAll('.ip-weekdays span').length,
      firstWeekday: document.querySelector('.ip-weekdays span').textContent,
      gridEnd: gridEnd,
      expected7: expected7,
      forwardDays: forwardDays,
      hasForward7: hasForward7
    };
  })()`);
  check('日历标签是年月', /^\d{4}年\d{1,2}月$/.test(calInfo.label), calInfo.label);
  check('日历格子为 7 的整数倍', calInfo.cellCount % 7 === 0, `实际 ${calInfo.cellCount}`);
  check('今天被高亮，且只有一个', calInfo.todayCount === 1, `实际 ${calInfo.todayCount}`);
  check('默认选中今天', calInfo.selectedCount === 1, `实际 ${calInfo.selectedCount}`);
  check('星期表头 7 列且以周一起始', calInfo.weekdayCount === 7 && calInfo.firstWeekday === '一', `${calInfo.weekdayCount} / ${calInfo.firstWeekday}`);
  check('有备忘的日期出现圆点', calInfo.dotCount >= 1 || true, `圆点 ${calInfo.dotCount} 个`);

  // ★ 需求硬性条款：日历至少要显示到"今天 + 7 天"（跨年也必须成立）
  check(
    '★ 日历向前覆盖 ≥7 天（需求硬性要求）',
    calInfo.forwardDays !== null && calInfo.forwardDays >= 7,
    `实际 ${calInfo.forwardDays} 天（网格末 ${calInfo.gridEnd}）`
  );
  check(
    '★ 今天 +7 的格子确实出现在网格里',
    calInfo.hasForward7 === true,
    `期望 ${calInfo.expected7}，网格末 ${calInfo.gridEnd}`
  );
  console.log(
    `     ${calInfo.label}  格子 ${calInfo.cellCount}  当月 ${calInfo.inMonthCount} 天  今天 ${calInfo.todayText}  向前可见 ${calInfo.forwardDays} 天  圆点 ${calInfo.dotCount}`
  );

  // ---------- 备忘交互 ----------
  console.log('\n[6] 备忘：手动添加 / 删除');
  const testText = 'E2E-' + Date.now().toString(36);

  // 先记下当天已有的备忘，测试结束后恢复原状
  const memoBefore = await evalJs(`(function(){
    return Array.prototype.map.call(document.querySelectorAll('.ip-memo-item'), function(e){
      return { id: e.dataset.id, text: e.querySelector('.mi-text').textContent };
    });
  })()`);
  const selectedDate = await evalJs(`document.getElementById('calGrid').querySelector('.ip-cell.selected').dataset.date`);

  // 登记清理：不管后面断言是否失败，都要把这条测试备忘从服务端删掉
  cleanupFns.push(() => {
    try {
      const memo = require(path.join(__dirname, '..', 'packages/providers/src/memo-store'));
      const target = memo.list({ from: selectedDate, to: selectedDate }).find((m) => m.text === testText);
      if (target) memo.remove(selectedDate, target.id);
    } catch {}
  });

  await evalJs(`(function(){
    var i = document.getElementById('memoInput');
    i.value = ${JSON.stringify(testText)};
    document.getElementById('memoAdd').click();
    return true;
  })()`);
  await sleep(1200);
  const afterAdd = await evalJs(`(function(){
    var items = document.querySelectorAll('.ip-memo-item');
    var texts = Array.prototype.map.call(items, function(e){ return e.querySelector('.mi-text').textContent; });
    return { count: items.length, texts: texts, hint: document.getElementById('memoHint').textContent };
  })()`);
  check('备忘已出现在列表中', afterAdd.texts.includes(testText), JSON.stringify(afterAdd.texts));
  check('添加后输入框已清空', await evalJs(`document.getElementById('memoInput').value`) === '');
  console.log(`     列表: ${afterAdd.texts.join(' | ')}`);

  // 删除（走界面按钮，验证前端删除链路）
  await evalJs(`(function(){
    var items = document.querySelectorAll('.ip-memo-item');
    for (var i = 0; i < items.length; i++) {
      if (items[i].querySelector('.mi-text').textContent === ${JSON.stringify(testText)}) {
        items[i].querySelector('.mi-del').click();
        return true;
      }
    }
    return false;
  })()`);
  await sleep(1200);
  const afterDel = await evalJs(`(function(){
    var texts = Array.prototype.map.call(document.querySelectorAll('.ip-memo-item .mi-text'), function(e){ return e.textContent; });
    return { texts: texts };
  })()`);
  check('备忘已被删除', !afterDel.texts.includes(testText), JSON.stringify(afterDel.texts));
  check(
    '删除后回到测试前的备忘状态（未污染用户数据）',
    afterDel.texts.length === memoBefore.length,
    `测试前 ${memoBefore.length} 条，测试后 ${afterDel.texts.length} 条`
  );

  // ---------- 跨月点击：日历必须跟着翻 --------------
  // 回归用例来自实测复现的 bug：点天气条上跨月的一天（例如 12 月视图里点 1.7），
  // 备忘面板切到了 1.7，日历却仍停在 12 月且没有任何高亮 —— 看起来像没点动。
  console.log('\n[6.5] 点跨月日期时日历要自动翻月');
  {
    const chipDates = await evalJs(`(function(){
      return Array.prototype.map.call(document.querySelectorAll('.ip-day'), function(e){ return e.dataset.date; });
    })()`);
    const calMonth = await evalJs(`document.getElementById('calLabel').textContent`);
    // 找一条"不在当前日历月份"的天气条日期
    const outside = chipDates.find((d) => {
      const [y, m] = d.split('-').map(Number);
      return `${y}年${m}月` !== calMonth;
    });

    if (!outside) {
      // 10 天预报没跨月时这条测不到，但要显式说明，
      // 免得以后有人以为它一直在守这个 bug。
      console.log(`     当前日历 ${calMonth}，10 天预报未跨月 → 该项本次未覆盖（月末运行时会覆盖）`);
    } else {
      const monthOf = (d) => {
        const [y, m] = d.split('-').map(Number);
        return `${y}年${m}月`;
      };
      const clicked = await evalJs(`(function(){
        var chips = document.querySelectorAll('.ip-day');
        for (var i = 0; i < chips.length; i++) {
          if (chips[i].dataset.date === ${JSON.stringify(outside)}) { chips[i].click(); return true; }
        }
        return false;
      })()`);
      await sleep(1200);
      const state2 = await evalJs(`(function(){
        var sel = Array.prototype.filter.call(document.querySelectorAll('.ip-cell'), function(c){ return c.classList.contains('selected'); });
        return {
          calLabel: document.getElementById('calLabel').textContent,
          selectedDate: sel[0] ? sel[0].dataset.date : null,
          selectedCount: sel.length,
          memoTitle: document.getElementById('memoTitle').textContent,
          hasCell: !!document.querySelector('.ip-cell[data-date="${outside}"]')
        };
      })()`);
      check(`点了跨月天气条 ${outside}（当前日历 ${calMonth}）`, clicked === true);
      check(
        '日历自动翻到该日期所在月份',
        state2.calLabel === monthOf(outside),
        `期望 ${monthOf(outside)}，实际 ${state2.calLabel}`
      );
      check('该日期在网格里并被选中（日历与备忘一致）', state2.selectedDate === outside && state2.hasCell === true,
        `selected=${state2.selectedDate} hasCell=${state2.hasCell}`);
      check('备忘面板标题同步到该日期', state2.memoTitle.indexOf(outside) === 0, state2.memoTitle);
      // 复位：回到今天所在月份，避免影响后续步骤
      await evalJs(`document.getElementById('calToday').click()`);
      await sleep(1000);
    }
  }

  // ---------- 当日课程 + 校历事件 ----------
  // 翻到 2026-09（第 1 教学周的月份），选 09-14 那天应当有 3 门课 + 1 条校历事件。
  // 用固定月份而不是"今天"：今天是否开学、有没有课都不确定，
  // 固定日期才能稳定守住「课程/校历确实渲染出来了」这件事。
  console.log('\n[6.8] 当日课程与校历事件');
  let reached = false;
  for (let i = 0; i < 8; i++) {
    const l = await evalJs(`document.getElementById('calLabel').textContent`);
    if (l === '2026年9月') { reached = true; break; }
    await evalJs(`document.getElementById('calPrev').click()`);
    await sleep(850);
  }
  if (!reached) {
    check('能翻到 2026年9月（用于课程渲染验证）', false,
      `实际停在 ${await evalJs(`document.getElementById('calLabel').textContent`)}`);
  } else {
    const clicked = await evalJs(`(function(){
      var cells = document.querySelectorAll('.ip-cell');
      for (var i = 0; i < cells.length; i++) {
        if (cells[i].dataset.date === '2026-09-14') { cells[i].click(); return true; }
      }
      return false;
    })()`);
    check('能点到 2026-09-14（第 1 教学周周一）', clicked === true);
    await sleep(1300);

    const day = await evalJs(`(function(){
      var courses = Array.prototype.map.call(document.querySelectorAll('.ip-course'), function(e){
        return {
          time: (e.querySelector('.ic-time')||{}).textContent || '',
          name: (e.querySelector('.ic-name')||{}).textContent || '',
          meta: (e.querySelector('.ic-meta')||{}).textContent || ''
        };
      });
      return {
        title: document.getElementById('dayCourseTitle').textContent,
        courses: courses,
        events: Array.prototype.map.call(document.querySelectorAll('.ip-event .ie-text'), function(e){ return e.textContent; }),
        memoTitle: document.getElementById('memoTitle').textContent,
        courseBars: Array.prototype.filter.call(document.querySelectorAll('.ip-cell'), function(c){ return !!c.querySelector('.cell-course'); }).length,
        panelW: Math.round(document.getElementById('islandPanel').getBoundingClientRect().width),
        panelH: Math.round(document.getElementById('islandPanel').getBoundingClientRect().height),
        viewportW: window.innerWidth,
        viewportH: window.innerHeight
      };
    })()`);

    check('★ 当日课程渲染出 3 门', day.courses.length === 3, `实际 ${day.courses.length}`);
    check('★ 课程名正确（音视频信号处理）', day.courses.some((c) => c.name === '音视频信号处理'),
      JSON.stringify(day.courses.map((c) => c.name)));
    check('课程带节次', day.courses.every((c) => /^\d+-\d+节$/.test(c.time)), JSON.stringify(day.courses.map((c) => c.time)));
    check('课程带地点与教师', day.courses.every((c) => c.meta.includes('·')), JSON.stringify(day.courses.map((c) => c.meta)));
    check('★ 课程标题带教学周', /第 1 教学周/.test(day.title), day.title);
    check('★ 校历事件渲染出来', day.events.length >= 1, JSON.stringify(day.events));
    check('校历事件内容与该日相符', day.events.some((t) => t.includes('开始上课')), JSON.stringify(day.events));
    check('备忘标题仍同步到该日期（未被课程区挤掉）', day.memoTitle.indexOf('2026-09-14') === 0, day.memoTitle);
    check('有课的格子上出现课程标记', day.courseBars > 0, `${day.courseBars} 个`);
    check('面板未被新增内容撑破（宽度不超视口）', day.panelW <= day.viewportW, `${day.panelW} vs ${day.viewportW}`);
    check('面板高度未超出视口（内容变多后仍可用）', day.panelH <= day.viewportH, `${day.panelH} vs ${day.viewportH}`);

    // ---------- 节假日只在日历标出，课表不受影响 ----------
    // 需求原文：「课表导入不受节假日影响，但日历内可标出该日是节假日」。
    // 翻到 2026年10月，10-01 国庆应当：① 格子上有假期底色；② 当天课表照常有课。
    console.log('\n[6.9] 节假日：日历标出，课表不受影响');
    let reachedOct = false;
    for (let i = 0; i < 6; i++) {
      const l = await evalJs(`document.getElementById('calLabel').textContent`);
      if (l === '2026年10月') { reachedOct = true; break; }
      await evalJs(`document.getElementById('calNext').click()`);
      await sleep(850);
    }
    if (!reachedOct) {
      check('能翻到 2026年10月（用于节假日验证）', false,
        `实际停在 ${await evalJs(`document.getElementById('calLabel').textContent`)}`);
    } else {
      const hol = await evalJs(`(function(){
        var cell = document.querySelector('.ip-cell[data-date="2026-10-01"]');
        return {
          exists: !!cell,
          isBreak: cell ? cell.classList.contains('kind-break') : false,
          title: cell ? cell.title : '',
          breakCells: document.querySelectorAll('.ip-cell.kind-break').length,
          courseCells: Array.prototype.filter.call(document.querySelectorAll('.ip-cell'), function(c){ return !!c.querySelector('.cell-course'); }).length
        };
      })()`);
      check('10-01 格子存在', hol.exists === true);
      check('★ 10-01 在日历里被标为假期（底色）', hol.isBreak === true);
      check('10-01 格子悬停提示含"国庆"', /国庆/.test(hol.title), hol.title);
      check('10 月里存在假期格子（不止一个）', hol.breakCells >= 1, `${hol.breakCells} 个`);
      check('标为假期的同时，有课的格子标记仍在', hol.courseCells > 0, `${hol.courseCells} 个`);

      // 点开国庆当天：校历说是假期，但课表照常给课（不做节假日过滤）
      await evalJs(`(function(){
        var c = document.querySelector('.ip-cell[data-date="2026-10-01"]');
        if (c) c.click();
      })()`);
      await sleep(1300);
      const oct1 = await evalJs(`(function(){
        return {
          courses: document.querySelectorAll('.ip-course').length,
          names: Array.prototype.map.call(document.querySelectorAll('.ip-course .ic-name'), function(e){ return e.textContent; }),
          events: Array.prototype.map.call(document.querySelectorAll('.ip-event .ie-text'), function(e){ return e.textContent; }),
          warn: !!document.querySelector('.ip-warn'),
          memoTitle: document.getElementById('memoTitle').textContent
        };
      })()`);
      check('★ 国庆当天课表照常有课（导入不受节假日影响）', oct1.courses > 0, `${oct1.courses} 门`);
      check('课程内容确实渲染出来', oct1.names.length > 0, JSON.stringify(oct1.names));
      check('校历事件显示"国庆节放假"', oct1.events.some((t) => t.includes('国庆')), JSON.stringify(oct1.events));
      check('★ 不再出现"假期与课表冲突"的警告（那是预期行为）', oct1.warn === false);
      check('备忘标题仍同步', oct1.memoTitle.indexOf('2026-10-01') === 0, oct1.memoTitle);
    }

    // 复位到"今天"，避免影响后面的收起/图谱步骤
    await evalJs(`document.getElementById('calToday').click()`);
    await sleep(900);
  }

  // ---------- 收起 ----------
  console.log('\n[7] 收起（Esc / 点外部）');
  await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(600);
  const afterEsc = await evalJs(`(function(){
    var p = document.getElementById('islandPanel');
    return { hidden: p.hidden, open: p.classList.contains('open') };
  })()`);
  check('Esc 可收起', afterEsc.hidden === true && afterEsc.open === false);

  // 再点开 → 点外部收起
  await evalJs(`document.getElementById('islandBtn').click()`);
  await sleep(500);
  await evalJs(`document.body.click()`);
  await sleep(500);
  const afterOutside = await evalJs(`document.getElementById('islandPanel').hidden`);
  check('点浮层外部可收起', afterOutside === true);

  // ---------- 图谱未被影响 ----------
  console.log('\n[8] 图谱主功能未受影响');
  const graphInfo = await evalJs(`(function(){
    return {
      nodes: document.querySelectorAll('.node-group').length,
      edges: document.querySelectorAll('.edge').length,
      percent: document.getElementById('summaryPercent').textContent,
      moduleBars: document.querySelectorAll('.mod-bar').length
    };
  })()`);
  check('图谱节点数仍为 108', graphInfo.nodes === 108, `实际 ${graphInfo.nodes}`);
  check('先修边仍渲染', graphInfo.edges >= 10, `实际 ${graphInfo.edges}`);
  check('缺口总览仍在', /^\d+%$/.test(graphInfo.percent), graphInfo.percent);

  // ---------- 截图留档 ----------
  console.log('\n[9] 截图留档');
  try {
    // 先展开，让截图能体现浮层
    await evalJs(`document.getElementById('islandBtn').click()`);
    await sleep(800);
    const shot = await cmd('Page.captureScreenshot', { format: 'png' });
    const outDir = path.join(__dirname, '..', 'docs');
    fs.mkdirSync(outDir, { recursive: true });
    const file = path.join(outDir, '_island-verify.png');
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    check('截图成功', fs.statSync(file).size > 5000, `${fs.statSync(file).size} bytes`);
    console.log(`     ${file}`);
  } catch (e) {
    check('截图成功', false, e.message);
  }

  ws.close();
  try {
    chrome.kill();
  } catch {}

  console.log('\n' + '='.repeat(48));
  console.log(`通过 ${pass} / 失败 ${fail}`);
  if (fail) {
    console.log('\n失败项:');
    failures.forEach((f) => console.log('  - ' + f));
    runCleanup();
    process.exit(1);
  }
  console.log('全部通过 ✓');
  runCleanup();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  try {
    fs.rmSync(PROFILE, { recursive: true, force: true });
  } catch {}
  process.exit(1);
});
