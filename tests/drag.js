/**
 * 图谱左键拖动验证
 *
 * 用 CDP 的 Input.dispatchMouseEvent 发真实鼠标事件（比合成 PointerEvent 可信）：
 *   1. 按住左键拖动 → 画布 scrollLeft/scrollTop 按位移变化
 *   2. 拖动起点落在课程节点上 → 松手后不应误触发预选/详情
 *   3. 不拖动、直接点节点 → 仍然正常触发（确认拖动没把点击废掉）
 *   4. 只按右键拖动 → 不应平移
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
const CHROME = requireBrowser('drag');
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const CDP_PORT = 9381;
const PROFILE = path.join(os.tmpdir(), 'javiss-drag-' + process.pid);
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
  console.log('\n=== 图谱左键拖动验证 ===\n');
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

  // 画布坐标（相对视口）
  const box = JSON.parse(await ev(`(function(){
    var r = document.getElementById('canvasScroll').getBoundingClientRect();
    return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height});
  })()`));

  async function mouse(type, x, y, opts = {}) {
    const params = {
      type, x, y,
      button: opts.button || 'none',
      buttons: opts.buttons || 0,
      clickCount: opts.clickCount || 0,
    };
    if (opts.button && opts.button !== 'none') params.button = opts.button;
    await cmd('Input.dispatchMouseEvent', params);
  }

  async function scroll() {
    return JSON.parse(await ev(`(function(){
      var sc = document.getElementById('canvasScroll');
      return JSON.stringify({l:sc.scrollLeft, t:sc.scrollTop, w:sc.scrollWidth, h:sc.scrollHeight, cw:sc.clientWidth, ch:sc.clientHeight});
    })()`));
  }

  console.log('[1] 左键拖动平移');
  let s0 = await scroll();
  check('画布内容大于视口（确实可滚动）', s0.w > s0.cw && s0.h > s0.ch, JSON.stringify(s0));

  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  await mouse('mouseMoved', cx, cy);
  await mouse('mousePressed', cx, cy, { button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 5; i++) {
    await mouse('mouseMoved', cx - i * 24, cy - i * 18, { button: 'left', buttons: 1 });
    await sleep(40);
  }
  await mouse('mouseReleased', cx - 120, cy - 90, { button: 'left', buttons: 0, clickCount: 1 });
  await sleep(300);

  let s1 = await scroll();
  check('拖动后 scrollLeft 增加约 120px', Math.abs((s1.l - s0.l) - 120) <= 12, `Δleft=${s1.l - s0.l}`);
  check('拖动后 scrollTop 增加约 90px', Math.abs((s1.t - s0.t) - 90) <= 12, `Δtop=${s1.t - s0.t}`);

  console.log('\n[2] 不拖动、左键点节点仍可用');
  // 先把第一个可选节点滚到视口中央（初始视图是左上角，那里多是必修课）
  await ev(`(function(){
    var el = document.querySelector('.node-group.pickable:not(.picked) .node-circle');
    if (el) el.scrollIntoView({block:'center', inline:'center'});
    return true;
  })()`);
  await sleep(600);
  // 点节点圆本身，而不是 .node-group 的包围盒：
  // group 里还含右侧的课程名标签，包围盒中心会偏到标签上（那里点不中节点）。
  const node = JSON.parse(await ev(`(function(){
    var nodes = Array.prototype.filter.call(document.querySelectorAll('.node-group.pickable:not(.picked)'), function(el){
      var c = el.querySelector('.node-circle');
      if (!c) return false;
      var r = c.getBoundingClientRect();
      return r.width > 0 && r.left > 40 && r.right < window.innerWidth - 40 && r.top > 80 && r.bottom < window.innerHeight - 40;
    });
    if (!nodes.length) return JSON.stringify(null);
    var el = nodes[0];
    var c = el.querySelector('.node-circle');
    var r = c.getBoundingClientRect();
    return JSON.stringify({id: el.dataset.id, x: r.x + r.width/2, y: r.y + r.height/2});
  })()`));
  check('找到可选课程节点', !!node, JSON.stringify(node));
  if (node) {
    await mouse('mouseMoved', node.x, node.y);
    await mouse('mousePressed', node.x, node.y, { button: 'left', buttons: 1, clickCount: 1 });
    await mouse('mouseReleased', node.x, node.y, { button: 'left', buttons: 0, clickCount: 1 });
    await sleep(900);
    const picked = await ev(`(function(){
      var el=document.querySelector('.node-group[data-id="${node.id}"]');
      return el && el.classList.contains('picked');
    })()`);
    check('直接点击节点 → 预选生效', picked === true);
  }

  console.log('\n[3] 从节点上拖动 → 不应误触发预选');
  // 先取消已选，保证干净
  if (node) {
    await mouse('mousePressed', node.x, node.y, { button: 'left', buttons: 1, clickCount: 1 });
    await mouse('mouseReleased', node.x, node.y, { button: 'left', buttons: 0, clickCount: 1 });
    await sleep(800);
  }
  await ev(`(function(){
    var el = document.querySelector('.node-group.pickable:not(.picked) .node-circle');
    if (el) el.scrollIntoView({block:'center', inline:'center'});
    return true;
  })()`);
  await sleep(600);
  const node2 = JSON.parse(await ev(`(function(){
    var nodes = Array.prototype.filter.call(document.querySelectorAll('.node-group.pickable:not(.picked)'), function(el){
      var c = el.querySelector('.node-circle');
      if (!c) return false;
      var r = c.getBoundingClientRect();
      return r.width > 0 && r.left > 60 && r.right < window.innerWidth - 60 && r.top > 100 && r.bottom < window.innerHeight - 100;
    });
    if (!nodes.length) return JSON.stringify(null);
    var el = nodes[0];
    var c = el.querySelector('.node-circle');
    var r = c.getBoundingClientRect();
    return JSON.stringify({id: el.dataset.id, x: r.x + r.width/2, y: r.y + r.height/2});
  })()`));
  if (node2) {
    const p0 = await ev(`document.querySelector('.node-group[data-id="${node2.id}"]').classList.contains('picked')`);
    await mouse('mousePressed', node2.x, node2.y, { button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 4; i++) {
      await mouse('mouseMoved', node2.x + i * 15, node2.y + i * 10, { button: 'left', buttons: 1 });
      await sleep(40);
    }
    await mouse('mouseReleased', node2.x + 60, node2.y + 40, { button: 'left', buttons: 0, clickCount: 1 });
    await sleep(900);
    const p1 = await ev(`document.querySelector('.node-group[data-id="${node2.id}"]').classList.contains('picked')`);
    check('从节点起手拖动不会误触发预选', p1 === p0, `before=${p0} after=${p1}`);
  }

  console.log('\n[4] 右键拖动不平移');
  const before = await scroll();
  await mouse('mousePressed', cx, cy, { button: 'right', buttons: 2, clickCount: 1 });
  for (let i = 1; i <= 3; i++) {
    await mouse('mouseMoved', cx + i * 20, cy + i * 20, { button: 'right', buttons: 2 });
    await sleep(40);
  }
  await mouse('mouseReleased', cx + 60, cy + 60, { button: 'right', buttons: 0, clickCount: 1 });
  await sleep(400);
  const after = await scroll();
  check('右键拖动不改变滚动位置', after.l === before.l && after.t === before.t,
    `before=${before.l},${before.t} after=${after.l},${after.t}`);

  console.log('\n[5] 复位按钮仍可用');
  await cmd('Runtime.evaluate', { expression: `document.getElementById('resetView').click()` });
  await sleep(400);
  const reset = await scroll();
  check('复位后回到左上角', reset.l === 0 && reset.t === 0, `l=${reset.l} t=${reset.t}`);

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
