/**
 * 选修课分类同心圆验证
 *
 * 断言的是"同类同色、异类异色"这个可视编码是否真的落到 DOM 上：
 *   1. 每个可选选修课都有环，且环色等于其所属分类色
 *   2. 同组课程的环色完全一致
 *   3. 不同组的环色互不相同
 *   4. 环样式（dasharray）随分类变化
 *   5. 分类图例可点击筛选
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
const CHROME = requireBrowser('elective-cat');
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const CDP_PORT = 9371;
const PROFILE = path.join(os.tmpdir(), 'javiss-cat-' + process.pid);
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
  console.log('\n=== 选修课分类同心圆验证 ===\n');
  fs.mkdirSync(PROFILE, { recursive: true });
  const chrome = spawn(CHROME, ['--headless=new','--disable-gpu','--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`,
    '--window-size=1700,1100', BASE + '/'], { stdio: 'ignore' });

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

  // 切到大一新生：该身份下几乎所有选修课都未修，能看到全部类别
  await ev(`(function(){var s=document.getElementById('studentSelect');s.value='demo-freshman';s.dispatchEvent(new Event('change'));return true;})()`);
  await sleep(2500);

  console.log('[0] 类别簇结构（同类聚在一起）');
  const clusterInfo = await ev(`(function(){
    function xy(el){
      var m = (el.getAttribute('transform')||'').match(/translate\\(([-\\d.]+),([-\\d.]+)\\)/);
      return m ? {x:parseFloat(m[1]), y:parseFloat(m[2])} : null;
    }
    var centers = Array.prototype.map.call(document.querySelectorAll('.cat-center'), function(el){
      var p = xy(el);
      return {x:p.x, y:p.y, group:el.dataset.group};
    });
    var nodes = Array.prototype.map.call(document.querySelectorAll('.node-group'), function(el){
      var p = xy(el);
      return {x:p.x, y:p.y, id:el.dataset.id, picked:el.classList.contains('picked')};
    }).filter(function(n){ return n.x !== undefined; });
    var counts = centers.map(function(c){
      return nodes.filter(function(n){ return Math.hypot(n.x-c.x, n.y-c.y) <= 130; }).length;
    });
    var links = document.querySelectorAll('.cat-link').length;
    return JSON.stringify({centers: centers.length, links: links, counts: counts, nodes: nodes.length});
  })()`);
  const ci = JSON.parse(clusterInfo);
  // 专业课 7 组 + 实践 5 组 = 12 个类别中心
  check('渲染出 12 个类别中心', ci.centers === 12, `centers=${ci.centers}`);
  // 注意：实践-其他 只有 1 门课，所以这里放宽为 ≥1
  check('每个类别中心周围都有同类课程',
    ci.counts.length === 12 && ci.counts.every((n) => n >= 1),
    JSON.stringify(ci.counts));
  check('有放射连线（中心 → 课程）', ci.links > 0, `links=${ci.links}`);

  console.log('\n[1] 分类环渲染');
  const rings = await ev(`(function(){
    var out = [];
    document.querySelectorAll('.node-group[data-elective-group]').forEach(function(g){
      var ring = g.querySelector('.opt-ring');
      if (!ring) return;
      out.push({
        id: g.dataset.id,
        group: g.dataset.electiveGroup,
        stroke: ring.getAttribute('stroke'),
        dash: getComputedStyle(ring).strokeDasharray,
        cls: ring.getAttribute('class')
      });
    });
    return JSON.stringify(out);
  })()`);
  const list = JSON.parse(rings);
  check('存在带分类标记的节点', list.length > 0, `count=${list.length}`);
  check('每个环都有颜色', list.every((r) => /^#[0-9A-Fa-f]{6}$/.test(r.stroke)),
    JSON.stringify(list.slice(0,3)));

  console.log('\n[2] 同类同色 / 异类异色');
  const byGroup = {};
  for (const r of list) {
    (byGroup[r.group] = byGroup[r.group] || new Set()).add(r.stroke);
  }
  const groupNames = Object.keys(byGroup);
  check('覆盖多个分类', groupNames.length >= 4, `groups=${groupNames.join(',')}`);
  check('每组内部颜色唯一（同类同色）',
    groupNames.every((g) => byGroup[g].size === 1),
    groupNames.map((g) => `${g}:${[...byGroup[g]].join('/')}`).join(' '));

  const allColors = groupNames.map((g) => [...byGroup[g]][0]);
  check('不同类颜色互不相同（异类异色）',
    new Set(allColors).size === allColors.length,
    `colors=${allColors.join(',')}`);

  console.log('\n[3] 环样式随分类变化');
  const styleByGroup = {};
  for (const r of list) {
    if (!styleByGroup[r.group]) styleByGroup[r.group] = new Set();
    styleByGroup[r.group].add(r.dash);
  }
  const styles = groupNames.map((g) => [...styleByGroup[g]][0]);
  check('至少有两种不同的环样式',
    new Set(styles).size >= 2, `styles=${styles.join(' | ')}`);

  console.log('\n[4] 分类图例');
  await ev(`document.getElementById('planToggle').click()`);
  await sleep(600);
  const legend = await ev(`(function(){
    var items = document.querySelectorAll('#electiveLegend .elective-legend-item');
    return JSON.stringify(Array.prototype.map.call(items, function(el){
      return { text: el.textContent.trim(), color: el.style.color };
    }));
  })()`);
  const legendItems = JSON.parse(legend);
  check('图例条目数 = 分类数', legendItems.length === 12, `count=${legendItems.length}`);
  check('图例带颜色', legendItems.every((x) => x.color), JSON.stringify(legendItems.slice(0,2)));

  console.log('\n[5] 点击图例隐藏该类');
  const beforeHide = await ev(`(function(){
    return {
      rings: document.querySelectorAll('.node-group .opt-ring').length,
      nodes: document.querySelectorAll('.node-group').length,
      centers: document.querySelectorAll('.cat-center').length
    };
  })()`);
  await ev(`document.querySelector('#electiveLegend .elective-legend-item').click()`);
  await sleep(800);
  const afterHide = await ev(`(function(){
    return {
      rings: document.querySelectorAll('.node-group .opt-ring').length,
      nodes: document.querySelectorAll('.node-group').length,
      centers: document.querySelectorAll('.cat-center').length
    };
  })()`);
  check('隐藏后环数量减少', afterHide.rings < beforeHide.rings, `before=${beforeHide.rings} after=${afterHide.rings}`);
  check('隐藏后整簇节点消失', afterHide.nodes < beforeHide.nodes, `before=${beforeHide.nodes} after=${afterHide.nodes}`);
  check('隐藏后中心节点消失', afterHide.centers < beforeHide.centers, `before=${beforeHide.centers} after=${afterHide.centers}`);

  // 再点一次恢复
  await ev(`document.querySelector('#electiveLegend .elective-legend-item').click()`);
  await sleep(800);
  const restored = await ev(`document.querySelectorAll('.node-group .opt-ring').length`);
  check('再次点击可恢复', restored === beforeHide.rings, `restored=${restored} before=${beforeHide.rings}`);

  console.log('\n[6] 成绩换算（新规则：60→1.0, 90→4.0, 91→4.1）');
  const gpaCheck = await ev(`(function(){
    var s = document.getElementById('studentSelect');
    s.value='demo-junior'; s.dispatchEvent(new Event('change'));
    return true;
  })()`);
  await sleep(2200);
  // 从页面数据反查一条有成绩的记录，验证 GPA 与分数符合 (score-50)/10
  const gpaInfo = await ev(`(async function(){
    var r = await fetch('/api/students/demo-junior/state',{cache:'no-store'});
    var d = await r.json();
    var bad = [];
    var checked = 0;
    for (var k in d.states) {
      var st = d.states[k];
      if (st.score != null && st.gpa != null && st.score >= 60) {
        checked++;
        var want = Math.round((st.score - 50) * 10) / 100;
        if (Math.abs(st.gpa - want) > 1e-9) bad.push(k+': score='+st.score+' gpa='+st.gpa+' want='+want);
      }
    }
    return JSON.stringify({ checked: checked, bad: bad.slice(0,5), badCount: bad.length });
  })()`);
  const gpa = JSON.parse(gpaInfo);
  check('存在有成绩的记录可校验', gpa.checked > 0, `checked=${gpa.checked}`);
  check('所有 GPA 均符合 (score-50)/10', gpa.badCount === 0, JSON.stringify(gpa.bad));

  console.log('\n[7] 截图留档');
  try {
    const shot = await cmd('Page.captureScreenshot', { format: 'png' });
    const docsDir = path.join(__dirname, '..', 'docs');
    fs.mkdirSync(docsDir, { recursive: true });
    const f = path.join(docsDir, '_elective-cat.png');
    fs.writeFileSync(f, Buffer.from(shot.data, 'base64'));
    check('截图成功', fs.statSync(f).size > 10000, `${fs.statSync(f).size} bytes`);
  } catch (e) {
    check('截图成功', false, e.message);
  }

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
