/**
 * 真实渲染重叠检测（在浏览器里量 DOM，而不是量数据）
 *
 * 为什么需要它：布局函数算出的坐标"看起来"没问题，
 * 但浏览器里的实际渲染还受字号、字体度量、SVG 缩放影响。
 * 只有量 getBoundingClientRect 才能确认真实是否重叠。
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
const CHROME = requireBrowser('overlap-check');
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const CDP_PORT = 9335;
const PROFILE = path.join(os.tmpdir(), 'javiss-dom-' + process.pid);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
        if (!/101/.test(buf.subarray(0, i).toString('latin1').split('\r\n')[0]))
          return reject(new Error('握手失败'));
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

const MEASURE = `(function(){
  function rect(el){
    var r = el.getBoundingClientRect();
    return {x:r.x, y:r.y, w:r.width, h:r.height};
  }
  function overlap(a,b){
    var ox = Math.min(a.x+a.w, b.x+b.w) - Math.max(a.x, b.x);
    var oy = Math.min(a.y+a.h, b.y+b.h) - Math.max(a.y, b.y);
    return (ox > 0 && oy > 0) ? {ox:ox, oy:oy} : null;
  }

  var labels = Array.prototype.map.call(
    document.querySelectorAll('.node-label'),
    function(el){ return {el:el, text:el.textContent, r:rect(el)}; }
  );
  var circles = Array.prototype.map.call(
    document.querySelectorAll('.node-circle'),
    function(el){ return {el:el, r:rect(el)}; }
  );

  // 1) 标签 vs 标签
  var labelPairs = [];
  for (var i=0;i<labels.length;i++){
    for (var j=i+1;j<labels.length;j++){
      var o = overlap(labels[i].r, labels[j].r);
      if (o) labelPairs.push({a:labels[i].text, b:labels[j].text, ox:Math.round(o.ox), oy:Math.round(o.oy)});
    }
  }

  // 2) 标签 vs 别的节点圆
  var labelOnCircle = [];
  for (var k=0;k<labels.length;k++){
    for (var m=0;m<circles.length;m++){
      if (labels[k].el.contains(circles[m].el) || circles[m].el.contains(labels[k].el)) continue;
      var o2 = overlap(labels[k].r, circles[m].r);
      if (o2 && o2.ox > 1 && o2.oy > 1) {
        labelOnCircle.push({label:labels[k].text, ox:Math.round(o2.ox), oy:Math.round(o2.oy)});
        break;
      }
    }
  }

  // 3) 节点圆两两重叠
  var circlePairs = [];
  for (var p=0;p<circles.length;p++){
    for (var q=p+1;q<circles.length;q++){
      var o3 = overlap(circles[p].r, circles[q].r);
      if (o3 && o3.ox > 0.5 && o3.oy > 0.5) circlePairs.push({ox:Math.round(o3.ox), oy:Math.round(o3.oy)});
    }
  }

  // 4) 最近的两个节点圆心距
  var minDist = Infinity, minNames = null;
  for (var s=0;s<circles.length;s++){
    for (var t=s+1;t<circles.length;t++){
      var ax=circles[s].r.x+circles[s].r.w/2, ay=circles[s].r.y+circles[s].r.h/2;
      var bx=circles[t].r.x+circles[t].r.w/2, by=circles[t].r.y+circles[t].r.h/2;
      var dx=ax-bx, dy=ay-by;
      var d=Math.sqrt(dx*dx+dy*dy);
      var clearance = d - (circles[s].r.w/2 + circles[t].r.w/2);
      if (clearance < minDist) { minDist = clearance; minNames = {s:s,t:t,d:Math.round(d)}; }
    }
  }

  return {
    labelCount: labels.length,
    circleCount: circles.length,
    labelPairs: labelPairs.length,
    labelPairSamples: labelPairs.slice(0,6),
    labelOnCircle: labelOnCircle.length,
    labelOnCircleSamples: labelOnCircle.slice(0,6),
    circlePairs: circlePairs.length,
    minCircleClearance: isFinite(minDist) ? Math.round(minDist*10)/10 : null
  };
})()`;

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
  for (let i = 0; i < 60; i++) {
    await sleep(400);
    const r = await cmd('Runtime.evaluate', {
      expression: `document.querySelectorAll('.node-group').length`, returnByValue: true,
    });
    if (r.result.value > 0) break;
  }
  await sleep(1000);

  // 只在标签确实关闭时才点开，避免把已开启的状态又关掉
  await cmd('Runtime.evaluate', {
    expression: `(function(){
      var b=document.getElementById('toggleLabels');
      if(b && !b.classList.contains('active')) b.click();
      return b ? b.classList.contains('active') : null;
    })()`,
    returnByValue: true,
  });
  await sleep(700);

  const res = await cmd('Runtime.evaluate', { expression: MEASURE, returnByValue: true });
  const v = res.result.value;

  console.log('\n=== 真实 DOM 渲染测量 ===\n');
  console.log(`标签数: ${v.labelCount}`);
  console.log(`节点圆数: ${v.circleCount}`);
  console.log('');
  console.log(`节点圆相互重叠: ${v.circlePairs} 对`);
  console.log(`节点圆最小间隙: ${v.minCircleClearance} px`);
  console.log('');
  console.log(`标签相互重叠: ${v.labelPairs} 对`);
  v.labelPairSamples.forEach((s) => console.log(`   "${s.a}" <-> "${s.b}"  ${s.ox}x${s.oy}px`));
  console.log('');
  console.log(`标签压住其它节点: ${v.labelOnCircle} 处`);
  v.labelOnCircleSamples.forEach((s) => console.log(`   "${s.label}"  ${s.ox}x${s.oy}px`));

  const okAll = v.circlePairs === 0 && v.labelPairs === 0 && v.labelOnCircle === 0;
  console.log('\n' + (okAll ? '✓ 无任何重叠' : '✗ 存在重叠，需要继续调整'));

  ws.close();
  chrome.kill();
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
  process.exit(okAll ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
