/**
 * 前端渲染与交互验证（CDP 驱动）
 *
 * 为什么不用 --dump-dom：它在页面 load 后立即导出，
 * 而自检脚本要等 fetch 返回、切换身份后才产出结果。
 * 这里改用 Chrome DevTools Protocol 轮询 #__selftest，
 * 拿到结果后再断言，是真正"等它做完"的方式。
 *
 * 零依赖实现：手写最小 WebSocket 客户端（仅需文本帧收发）。
 */
const { spawn } = require('child_process');
const net = require('net');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');

// 浏览器路径改为公共探测（Chrome → Edge → Chromium），
// 否则只有 Edge 的机器上会「浏览器未就绪」而误判为代码失败。
const { requireBrowser } = require('./browser');
const CHROME = requireBrowser('ui');
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const OUT = 'D:/code/GitHub/project/Javiss/data';
const CDP_PORT = 9333;

// 浏览器 profile 必须放系统临时目录：
// 放仓库里会生成数百个文件污染工作区，且每次运行都残留。
const os = require('os');
const PROFILE_DIR = path.join(os.tmpdir(), 'javiss-cdp-' + process.pid);

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 极简 WebSocket 客户端 ----------
function wsConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const u = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(Number(u.port), u.hostname, () => {
      sock.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
        `Host: ${u.host}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`
      );
    });

    let handshaked = false;
    let buf = Buffer.alloc(0);
    const handlers = new Set();

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);

      if (!handshaked) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString('latin1');
        if (!/101/.test(head.split('\r\n')[0])) {
          return reject(new Error('WebSocket 握手失败: ' + head.split('\r\n')[0]));
        }
        handshaked = true;
        buf = buf.subarray(idx + 4);
        resolve({ send, onMessage, close });
      }

      // 解析帧（服务端 → 客户端为明文，可能分片）
      while (buf.length >= 2) {
        const b1 = buf[1];
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        if (buf.length < offset + len) return;
        const payload = buf.subarray(offset, offset + len);
        buf = buf.subarray(offset + len);
        const opcode = buf && 0; // 简化：忽略 opcode，按文本处理
        try {
          const text = payload.toString('utf-8');
          if (text) handlers.forEach((h) => h(text));
        } catch { /* 忽略二进制帧 */ }
      }
    });

    sock.on('error', reject);

    function send(obj) {
      const data = Buffer.from(JSON.stringify(obj), 'utf-8');
      const len = data.length;
      let header;
      if (len < 126) {
        header = Buffer.from([0x81, 0x80 | len]);
      } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(len, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x81; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(len), 2);
      }
      // 客户端必须掩码
      const mask = crypto.randomBytes(4);
      const masked = Buffer.alloc(len);
      for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i % 4];
      sock.write(Buffer.concat([header, mask, masked]));
    }

    function onMessage(fn) { handlers.add(fn); }
    function close() { try { sock.destroy(); } catch {} }
  });
}

// ---------- CDP 辅助 ----------
async function cdpTargets() {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: CDP_PORT, path: '/json/list' }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve(JSON.parse(d)));
    }).on('error', reject);
  });
}

async function main() {
  console.log('\n=== 前端渲染与交互验证 ===\n');
  console.log('[1] 启动无头浏览器');

  const profile = PROFILE_DIR;
  fs.mkdirSync(profile, { recursive: true });
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--window-size=1600,1000',
    BASE + '/?selftest=1',
  ], { stdio: 'ignore', detached: false });

  let targets = null;
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    try {
      targets = await cdpTargets();
      const page = targets.find((t) => t.type === 'page' && t.url.includes('127.0.0.1'));
      if (page && page.webSocketDebuggerUrl) { targets = page; break; }
    } catch { /* 还没起来 */ }
  }
  if (!targets || !targets.webSocketDebuggerUrl) {
    console.error('  ✗ Chrome 未就绪');
    chrome.kill();
    process.exit(1);
  }
  check('浏览器已启动', true);

  const ws = await wsConnect(targets.webSocketDebuggerUrl);
  let msgId = 0;
  const pending = new Map();
  ws.onMessage((text) => {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  function cmd(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++msgId;
      pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      ws.send({ id, method, params });
      setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(method + ' 超时')); } }, 15000);
    });
  }

  await cmd('Runtime.enable');

  // 轮询等待自检完成
  console.log('\n[2] 等待页面自检完成');
  let result = null;
  for (let i = 0; i < 80; i++) {
    await sleep(400);
    try {
      const r = await cmd('Runtime.evaluate', {
        expression: `(function(){var e=document.getElementById('__selftest');return e?e.textContent:null;})()`,
        returnByValue: true,
      });
      if (r.result && r.result.value) {
        result = JSON.parse(r.result.value);
        break;
      }
    } catch { /* 页面还在导航 */ }
  }

  if (!result) {
    const title = await cmd('Runtime.evaluate', { expression: 'document.title', returnByValue: true });
    console.error('  ✗ 自检未完成，页面标题:', title.result.value);
    ws.close(); chrome.kill();
    process.exit(1);
  }
  if (!result.ok) {
    console.error('  ✗ 自检脚本报错:', result.error);
    ws.close(); chrome.kill();
    process.exit(1);
  }
  check('自检脚本执行完成', true);

  const b = result.before, f = result.afterFreshman, w = result.afterWarning;

  console.log('\n[3] 首屏渲染（大三在读）');
  check('渲染出 108 个节点', b.nodeCount === 108, `实际 ${b.nodeCount}`);
  check('渲染出先修边', b.edgeCount >= 10, `实际 ${b.edgeCount}`);
  check('推导边带虚线标记', b.inferredEdges >= 10, `实际 ${b.inferredEdges}`);
  check('完成度已填充', /^\d+%$/.test(b.percent), b.percent);
  check('已修学分已填充', Number(b.earned) > 0, b.earned);
  check('渲染模块进度条', b.moduleBars === 5, `实际 ${b.moduleBars}`);
  check('存在多种状态颜色', Object.keys(b.colorCount).length >= 3, JSON.stringify(b.colorCount));
  check(
    '存在绿色（已通过）',
    Object.keys(b.colorCount).some((c) => /^#(059669|10B981|84CC16)$/i.test(c)),
    JSON.stringify(b.colorCount)
  );

  console.log('\n[4] 切换身份 → 大一新生');
  check('节点数不变', f.nodeCount === 108);
  check('完成度归零', f.percent === '0%', f.percent);
  check('已修学分归零', Number(f.earned) === 0, f.earned);
  check(
    '不再有绿色节点',
    !Object.keys(f.colorCount).some((c) => /^#(059669|10B981|84CC16)$/i.test(c)),
    JSON.stringify(f.colorCount)
  );
  check('颜色分布确实变化', JSON.stringify(f.colorCount) !== JSON.stringify(b.colorCount));

  console.log('\n[5] 切换身份 → 学业预警');
  check('出现红色挂科节点', Object.keys(w.colorCount).some((c) => /^#EF4444$/i.test(c)),
    JSON.stringify(w.colorCount));
  check('挂科门数 > 0', Number(w.failed) > 0, w.failed);
  check(
    '红色节点数 >= 大三身份',
    (w.colorCount['#EF4444'] || 0) >= (b.colorCount['#EF4444'] || 0)
  );

  console.log('\n[6] 节点点击交互');
  check('点击打开详情面板', result.detailOpened === true);
  check('其余节点变暗（聚焦）', result.dimmedCount > 0, `dimmed=${result.dimmedCount}`);
  check('相关边被高亮', result.highlightedEdges > 0, `hl=${result.highlightedEdges}`);
  check('关闭按钮可收起', result.detailClosed === true);

  // 截图留档
  console.log('\n[7] 截图留档');
  try {
    const shot = await cmd('Page.captureScreenshot', { format: 'png' });
    const docsDir = path.join(OUT, '..', 'docs');
    fs.mkdirSync(docsDir, { recursive: true });
    const file = path.join(docsDir, 'screenshot-ui.png');
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    check('截图成功', fs.statSync(file).size > 10000, `${fs.statSync(file).size} bytes`);
  } catch (e) {
    check('截图成功', false, e.message);
  }

  ws.close();
  chrome.kill();

  console.log('\n' + '='.repeat(48));
  console.log(`通过 ${pass} / 失败 ${fail}`);
  if (fail) {
    console.log('\n失败项:');
    failures.forEach((x) => console.log('  - ' + x));
    process.exit(1);
  }
  console.log('全部通过 ✓');
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });

/** 清理临时浏览器 profile */
function cleanupProfile() {
  try {
    fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
  } catch { /* 浏览器可能仍占用，忽略 */ }
}
process.on('exit', cleanupProfile);
