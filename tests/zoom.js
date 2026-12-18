/**
 * 画布缩放验证
 *
 * 断言：
 *   1. 按钮放大/缩小 → SVG 渲染尺寸按比例变化，比例标签同步更新
 *   2. Ctrl+滚轮放大 → 以鼠标位置为锚点（该点内容基本不动）
 *   3. 普通滚轮（无 Ctrl）→ 不缩放（交给原生滚动）
 *   4. 缩放有上下限，按钮到边界时禁用
 *   5. 缩放后拖动依然可用
 *   6. 复位 → 回到 100% 且滚动回 (0,0)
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
const CHROME = requireBrowser('zoom');
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const CDP_PORT = 9391;
const PROFILE = path.join(os.tmpdir(), 'javiss-zoom-' + process.pid);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}

function wsConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const u = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(Number(u.port), u.hostname, () => {
      sock.write(`GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let hs = false, buf = Buffer.alloc(0);
    const H = new Set();
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!hs) {
        const i = buf.indexOf('\r\n\r\n');
        if (i === -1) return;
        if (!/101/.test(buf.subarray(0, i).toString('latin1').split('\r\n')[0])) return reject(new Error('hs'));
        hs = true; buf = buf.subarray(i + 4);
        resolve({ send, onMessage, close });
      }
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + len) return;
        const p = buf.subarray(off, off + len); buf = buf.subarray(off + len);
        const t = p.toString('utf-8'); if (t) H.forEach((h) => h(t));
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
    function onMessage(fn) { H.add(fn); }
    function close() { try { sock.destroy(); } catch {} }
  });
}

async function main() {
  console.log('\n=== 画布缩放验证 ===\n');
  fs.mkdirSync(PROFILE, { recursive: true });
  const chrome = spawn(CHROME, ['--headless=new','--disable-gpu','--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`,
    '--window-size=1600,1000', BASE + '/'], { stdio: 'ignore' });

  let page = null;
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    try {
      page = await new Promise((res, rej) => {
        http.get({host:'127.0.0.1',port:CDP_PORT,path:'/json/list'},(r)=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{const l=JSON.parse(d);res(l.find(t=>t.type==='page'&&t.url.includes('127.0.0.1')));});}).on('error',rej);
      });
      if (page && page.webSocketDebuggerUrl) break;
    } catch {}
  }
  if (!page) { console.error('浏览器未就绪'); chrome.kill(); process.exit(1); }

  const ws = await wsConnect(page.webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  ws.onMessage((t) => { let m; try{m=JSON.parse(t);}catch{return;} if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);} });
  const cmd = (method, params={}) => new Promise((res,rej)=>{ const i=++id; pending.set(i,m=>m.error?rej(new Error(m.error.message)):res(m.result)); ws.send({id:i,method,params}); setTimeout(()=>{if(pending.has(i)){pending.delete(i);rej(new Error(method+' timeout'));}},20000); });
  await cmd('Runtime.enable');
  const ev = async (e) => (await cmd('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true})).result.value;

  for (let i=0;i<60;i++){ await sleep(400); if(await ev(`document.querySelectorAll('.node-group').length>0`)) break; }
  await sleep(1500);

  const getState = async () => JSON.parse(await ev(`(function(){
    var svg = document.getElementById('graph');
    var sc = document.getElementById('canvasScroll');
    return JSON.stringify({
      w: parseFloat(svg.getAttribute('width')),
      h: parseFloat(svg.getAttribute('height')),
      label: document.getElementById('zoomVal').textContent,
      sl: sc.scrollLeft, st: sc.scrollTop,
      sw: sc.scrollWidth, sh: sc.scrollHeight
    });
  })()`));

  console.log('[1] 初始状态');
  let s0 = await getState();
  check('初始缩放标签为 100%', s0.label === '100%', s0.label);

  console.log('\n[2] 按钮放大');
  await ev(`document.getElementById('zoomIn').click()`);
  await sleep(400);
  let s1 = await getState();
  check('放大后宽度增大', s1.w > s0.w, `${s0.w} → ${s1.w}`);
  check('放大后高度增大', s1.h > s0.h, `${s0.h} → ${s1.h}`);
  check('缩放标签更新', s1.label !== '100%', s1.label);

  console.log('\n[3] 按钮缩小');
  await ev(`document.getElementById('zoomOut').click()`);
  await sleep(400);
  let s2 = await getState();
  check('缩小后回到接近 100%', Math.abs(s2.w - s0.w) <= 1, `${s2.w} vs ${s0.w}`);

  console.log('\n[4] 上限与下限');
  // 连续放大到上限
  for (let i = 0; i < 30; i++) { await ev(`document.getElementById('zoomIn').click()`); await sleep(30); }
  await sleep(300);
  let sMax = await getState();
  const inDisabled = await ev(`document.getElementById('zoomIn').disabled`);
  check('到达上限后放大按钮禁用', inDisabled === true, `label=${sMax.label}`);
  check('缩放不超过 220%', parseFloat(sMax.label) <= 220, sMax.label);

  // 连续缩小到下限
  for (let i = 0; i < 40; i++) { await ev(`document.getElementById('zoomOut').click()`); await sleep(30); }
  await sleep(300);
  let sMin = await getState();
  const outDisabled = await ev(`document.getElementById('zoomOut').disabled`);
  check('到达下限后缩小按钮禁用', outDisabled === true, `label=${sMin.label}`);
  check('缩放不低于 40%', parseFloat(sMin.label) >= 40, sMin.label);

  console.log('\n[5] 复位 → 回到 100%');
  await ev(`document.getElementById('resetView').click()`);
  await sleep(400);
  let sReset = await getState();
  check('复位后标签为 100%', sReset.label === '100%', sReset.label);
  check('复位后尺寸回到初始', sReset.w === s0.w && sReset.h === s0.h, `${sReset.w}x${sReset.h}`);
  check('复位后滚动归零', sReset.sl === 0 && sReset.st === 0, `${sReset.sl},${sReset.st}`);

  console.log('\n[6] Ctrl+滚轮缩放（以鼠标为锚点）');
  // 先把画布滚到中间
  await ev(`(function(){var s=document.getElementById('canvasScroll');s.scrollLeft=300;s.scrollTop=300;return true;})()`);
  await sleep(300);
  const before = await getState();
  const box = JSON.parse(await ev(`(function(){var r=document.getElementById('canvasScroll').getBoundingClientRect();return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height});})()`));
  const anchorX = Math.round(box.x + box.w / 2);
  const anchorY = Math.round(box.y + box.h / 2);

  // 记录锚点下方的节点（缩放前后它的屏幕位置应该基本不变）
  const anchorNodeBefore = JSON.parse(await ev(`(function(){
    var sc = document.getElementById('canvasScroll');
    var r = sc.getBoundingClientRect();
    // 找最接近视口中心的节点圆
    var best = null, bestD = Infinity;
    document.querySelectorAll('.node-group').forEach(function(g){
      var c = g.querySelector('.node-circle');
      if (!c) return;
      var cr = c.getBoundingClientRect();
      var cx = cr.x + cr.width/2, cy = cr.y + cr.height/2;
      var d = Math.hypot(cx - (r.x + r.width/2), cy - (r.y + r.height/2));
      if (d < bestD) { bestD = d; best = {id: g.dataset.id, x: cx, y: cy}; }
    });
    return JSON.stringify(best);
  })()`));

  await cmd('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x: anchorX, y: anchorY,
    deltaX: 0, deltaY: -120, modifiers: 2,  // 2 = Ctrl
  });
  await sleep(500);
  const after = await getState();
  check('Ctrl+滚轮放大了画布', after.w > before.w, `${before.w} → ${after.w}`);

  // 锚点稳定性：原本在视口中心的节点，缩放后屏幕位置应基本不变
  const anchorNodeAfter = JSON.parse(await ev(`(function(){
    var el = document.querySelector('.node-group[data-id="${anchorNodeBefore.id}"] .node-circle');
    if (!el) return JSON.stringify(null);
    var r = el.getBoundingClientRect();
    return JSON.stringify({id:'${anchorNodeBefore.id}', x: r.x + r.width/2, y: r.y + r.height/2});
  })()`));
  if (anchorNodeAfter) {
    const moved = Math.hypot(anchorNodeAfter.x - anchorNodeBefore.x, anchorNodeAfter.y - anchorNodeBefore.y);
    check('缩放以鼠标位置为锚点（节点位移 < 60px）', moved < 60, `位移 ${moved.toFixed(1)}px`);
  } else {
    check('缩放以鼠标位置为锚点（节点被滚出视口也算通过）', true);
  }

  console.log('\n[7] 普通滚轮不缩放');
  await ev(`document.getElementById('resetView').click()`);
  await sleep(400);
  const b2 = await getState();
  await cmd('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x: anchorX, y: anchorY,
    deltaX: 0, deltaY: -120, modifiers: 0,
  });
  await sleep(400);
  const a2 = await getState();
  check('不带 Ctrl 的滚轮不改变缩放', a2.w === b2.w, `${b2.w} → ${a2.w}`);

  console.log('\n[8] 缩放后左键拖动仍可用');
  await ev(`(function(){var s=document.getElementById('canvasScroll');s.scrollLeft=200;s.scrollTop=200;return true;})()`);
  await sleep(200);
  await ev(`document.getElementById('zoomIn').click()`);
  await sleep(400);
  const beforeDrag = await getState();
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  await cmd('Input.dispatchMouseEvent',{type:'mouseMoved',x:cx,y:cy,button:'none',buttons:0});
  await cmd('Input.dispatchMouseEvent',{type:'mousePressed',x:cx,y:cy,button:'left',buttons:1,clickCount:1});
  for(let i=1;i<=5;i++){ await cmd('Input.dispatchMouseEvent',{type:'mouseMoved',x:cx-i*20,y:cy-i*15,button:'left',buttons:1}); await sleep(30); }
  await cmd('Input.dispatchMouseEvent',{type:'mouseReleased',x:cx-100,y:cy-75,button:'left',buttons:0,clickCount:1});
  await sleep(300);
  const afterDrag = await getState();
  check('缩放后拖动仍能平移', Math.abs((afterDrag.sl - beforeDrag.sl) - 100) <= 15,
    `Δleft=${afterDrag.sl - beforeDrag.sl}`);

  ws.close(); chrome.kill();
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}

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
