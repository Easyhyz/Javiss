/**
 * 选课计划功能截图：打开侧栏、选中几门课，截完整页面
 * 用法: node tests/shot-plan.js [baseUrl] [outFile]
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
const CHROME = requireBrowser('shot-plan');
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const OUT = process.argv[3] || path.join(__dirname, '..', 'docs', 'screenshot-plan.png');
const CDP_PORT = 9361;
const PROFILE = path.join(os.tmpdir(), 'javiss-shotplan-' + process.pid);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  fs.mkdirSync(PROFILE, { recursive: true });
  const chrome = spawn(CHROME, ['--headless=new','--disable-gpu','--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`,
    '--window-size=1760,1150', BASE + '/'], { stdio: 'ignore' });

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
  const cmd = (method, params={}) => new Promise((res,rej)=>{ const i=++id; pending.set(i,m=>m.error?rej(new Error(m.error.message)):res(m.result)); ws.send({id:i,method,params}); setTimeout(()=>{if(pending.has(i)){pending.delete(i);rej(new Error(method+' timeout'));}},25000); });
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  const ev = async (e) => (await cmd('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true})).result.value;

  for (let i=0;i<60;i++){ await sleep(400); if(await ev(`document.querySelectorAll('.node-group').length>0`)) break; }
  await sleep(1500);

  // 切到"大一新生"身份：该身份下选修课几乎都没修过，
  // 更容易展示同心圆与"已选变实线"的对比效果。
  await ev(`(function(){
    var sel=document.getElementById('studentSelect');
    sel.value='demo-freshman';
    sel.dispatchEvent(new Event('change'));
    return true;
  })()`);
  await sleep(2500);

  // 清空计划，保证截图内容干净
  await ev(`(async function(){
    var r = await fetch('/api/students/demo-freshman/plans',{cache:'no-store'});
    var d = await r.json();
    var a = d.plans.find(function(p){return p.active;}) || d.plans[0];
    if(a) await fetch('/api/students/demo-freshman/plans/'+encodeURIComponent(a.id),{
      method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({courseIds:[]})});
    return true;
  })()`);
  await sleep(500);
  await ev(`(function(){document.getElementById('studentSelect').dispatchEvent(new Event('change'));return true;})()`);
  await sleep(2000);

  // 打开侧栏
  await ev(`document.getElementById('planToggle').click()`);
  await sleep(600);

  // 选几门代表性的课（覆盖不同模块组）
  const picks = await ev(`(function(){
    var ids = ['58058','58144','58156','58072','58101','58162','58060'];
    var out = [];
    for (var i=0;i<ids.length;i++){
      var el = document.querySelector('.node-group[data-id="'+ids[i]+'"]');
      if (el && el.classList.contains('pickable') && !el.classList.contains('picked')) out.push(ids[i]);
    }
    return out.slice(0,5);
  })()`);
  console.log('将选中的课程:', JSON.stringify(picks));

  for (const cid of picks) {
    await ev(`(function(){
      var el=document.querySelector('.node-group[data-id="${cid}"]');
      if(el) el.dispatchEvent(new MouseEvent('click',{bubbles:true}));
      return true;
    })()`);
    await sleep(900);
  }
  await sleep(1200);

  const state = await ev(`(function(){
    return JSON.stringify({
      picked: document.querySelectorAll('.node-group.picked').length,
      rings: document.querySelectorAll('.opt-ring').length,
      listItems: document.querySelectorAll('#pickedList .picked-item').length,
      reqItems: document.querySelectorAll('#reqList .req-item').length,
      summary: document.getElementById('planSummary').textContent
    });
  })()`);
  console.log('页面状态:', state);

  // 截取整页（侧栏在图右侧，需要完整宽度）
  const dims = await ev(`(function(){
    return JSON.stringify({w: window.innerWidth, h: window.innerHeight});
  })()`);
  console.log('视口:', dims);

  let shot;
  try {
    const box = await ev(`(function(){
      var el = document.getElementById('app');
      var r = el.getBoundingClientRect();
      return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height});
    })()`);
    const b = JSON.parse(box);
    shot = await cmd('Page.captureScreenshot', {
      format: 'png',
      clip: { x: b.x, y: b.y, width: b.w, height: b.h, scale: 1 },
      captureBeyondViewport: true,
    });
  } catch {
    shot = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log(`已保存: ${OUT} (${fs.statSync(OUT).size} bytes)`);

  ws.close(); chrome.kill();
  try{fs.rmSync(PROFILE,{recursive:true,force:true});}catch{}
  process.exit(0);
}
main().catch(e=>{console.error(e);process.exit(1);});
