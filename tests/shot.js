/**
 * 布局可视化验证：截取完整画布区域，用于人工确认间距。
 * 用法: node tests/shot.js [baseUrl] [outFile]
 */
const { spawn } = require('child_process');
const net = require('net');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

// 浏览器路径改为公共探测（Chrome → Edge → Chromium），
// 否则只有 Edge 的机器上会「浏览器未就绪」而误判为代码失败。
const { requireBrowser } = require('./browser');
const CHROME = requireBrowser('shot');
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const OUT_FILE = process.argv[3] || path.join(__dirname, '..', 'docs', 'screenshot-graph.png');
const CDP_PORT = 9334;
const PROFILE = path.join(os.tmpdir(), 'javiss-shot-' + process.pid);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    let handshaked = false;
    let buf = Buffer.alloc(0);
    const handlers = new Set();
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!handshaked) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString('latin1');
        if (!/101/.test(head.split('\r\n')[0])) return reject(new Error('握手失败'));
        handshaked = true;
        buf = buf.subarray(idx + 4);
        resolve({ send, onMessage, close });
      }
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + len) return;
        const payload = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        const text = payload.toString('utf-8');
        if (text) handlers.forEach((h) => h(text));
      }
    });
    sock.on('error', reject);
    function send(obj) {
      const data = Buffer.from(JSON.stringify(obj), 'utf-8');
      const len = data.length;
      let header;
      if (len < 126) header = Buffer.from([0x81, 0x80 | len]);
      else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(len, 2); }
      else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(len), 2); }
      const mask = crypto.randomBytes(4);
      const masked = Buffer.alloc(len);
      for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i % 4];
      sock.write(Buffer.concat([header, mask, masked]));
    }
    function onMessage(fn) { handlers.add(fn); }
    function close() { try { sock.destroy(); } catch {} }
  });
}

async function main() {
  fs.mkdirSync(PROFILE, { recursive: true });
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--window-size=1700,1200',
    BASE + '/',
  ], { stdio: 'ignore' });

  let page = null;
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    try {
      page = await new Promise((res, rej) => {
        http.get({ host: '127.0.0.1', port: CDP_PORT, path: '/json/list' }, (r) => {
          let d = ''; r.on('data', (c) => (d += c));
          r.on('end', () => {
            const list = JSON.parse(d);
            res(list.find((t) => t.type === 'page' && t.url.includes('127.0.0.1')));
          });
        }).on('error', rej);
      });
      if (page && page.webSocketDebuggerUrl) break;
    } catch {}
  }
  if (!page) { console.error('浏览器未就绪'); chrome.kill(); process.exit(1); }

  const ws = await wsConnect(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.onMessage((t) => {
    let m; try { m = JSON.parse(t); } catch { return; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const cmd = (method, params = {}) =>
    new Promise((res, rej) => {
      const i = ++id;
      pending.set(i, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
      ws.send({ id: i, method, params });
      setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error(method + ' 超时')); } }, 20000);
    });

  await cmd('Runtime.enable');
  await cmd('Page.enable');

  // 等节点渲染完成
  for (let i = 0; i < 60; i++) {
    await sleep(400);
    const r = await cmd('Runtime.evaluate', {
      expression: `document.querySelectorAll('.node-group').length`,
      returnByValue: true,
    });
    if (r.result.value > 0) break;
  }
  await sleep(800);

  // 关掉可能打开的详情面板；仅在标签已关闭时才点开
  await cmd('Runtime.evaluate', {
    expression: `(function(){
      var d=document.getElementById('detail'); if(d) d.hidden=true;
      var g=document.getElementById('gapPanel'); if(g) g.hidden=true;
      var btn=document.getElementById('toggleLabels');
      if(btn && !btn.classList.contains('active')) btn.click();
      return true;
    })()`,
    returnByValue: true,
  });
  await sleep(600);

  // 关键：把视口调整为完整画布大小，截取整张图
  const dims = await cmd('Runtime.evaluate', {
    expression: `(function(){
      var svg=document.getElementById('graph');
      return { w: parseFloat(svg.getAttribute('width')), h: parseFloat(svg.getAttribute('height')) };
    })()`,
    returnByValue: true,
  });
  const { w, h } = dims.result.value;
  console.log(`画布尺寸: ${w} x ${h}`);

  await cmd('Emulation.setDeviceMetricsOverride', {
    width: Math.ceil(w) + 40,
    height: Math.ceil(h) + 300,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(700);

  // 优先截取 SVG 元素本身，保证完整
  let shot;
  try {
    const q = await cmd('Runtime.evaluate', {
      expression: `(function(){
        var el=document.getElementById('graph');
        var r=el.getBoundingClientRect();
        return {x:r.x, y:r.y, width:r.width, height:r.height};
      })()`,
      returnByValue: true,
    });
    const box = q.result.value;
    shot = await cmd('Page.captureScreenshot', {
      format: 'png',
      clip: { x: box.x, y: box.y, width: box.width, height: box.height, scale: 1 },
      captureBeyondViewport: true,
    });
  } catch {
    shot = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  }

  fs.writeFileSync(OUT_FILE, Buffer.from(shot.data, 'base64'));
  console.log(`已保存: ${OUT_FILE} (${fs.statSync(OUT_FILE).size} bytes)`);

  ws.close();
  chrome.kill();
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => {
    try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
  });
