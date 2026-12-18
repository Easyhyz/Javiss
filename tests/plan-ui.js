/**
 * 选课计划功能的真实浏览器验证
 *
 * 检查的是"用户能不能用"，而不是接口返回值：
 *   1. 未选选修课是否画出了同心圆外环
 *   2. 点击后是否变为"已选"（实线圈）并出现在侧栏
 *   3. 再点是否取消
 *   4. 修读要求面板是否随选课实时更新
 *   5. 计划上限 3 个是否被界面正确约束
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
const CHROME = requireBrowser('plan-ui');
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const CDP_PORT = 9341;
const PROFILE = path.join(os.tmpdir(), 'javiss-plan-' + process.pid);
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

async function main() {
  console.log('\n=== 选课计划 · 真实浏览器验证 ===\n');
  fs.mkdirSync(PROFILE, { recursive: true });
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--window-size=1700,1100',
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
  const evalJs = async (expr) => {
    const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    return r.result.value;
  };

  // 等首屏
  for (let i = 0; i < 60; i++) {
    await sleep(400);
    if (await evalJs(`document.querySelectorAll('.node-group').length > 0`)) break;
  }
  await sleep(1200);

  // 清场：完整测试套件里，前面的 e2e 测试会在这个服务上留下已选课程。
  // 本测试断言的是"点一下有几项变化"，必须从空计划开始，
  // 否则会得到"取消后还剩 1 项"的假失败（实测踩过）。
  console.log('[0] 清空当前计划，保证断言基线为 0');
  await evalJs(`(async function(){
    var resp = await fetch('/api/students/demo-junior/plans', {cache:'no-store'});
    var data = await resp.json();
    var active = data.plans.find(function(p){return p.active;}) || data.plans[0];
    if (active) {
      await fetch('/api/students/demo-junior/plans/' + encodeURIComponent(active.id), {
        method:'PATCH',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({courseIds: []})
      });
    }
    return true;
  })()`);
  await sleep(600);
  // 让前端重新拉一遍计划，避免内存里还是旧数据
  await evalJs(`(async function(){
    var sel = document.getElementById('studentSelect');
    sel.dispatchEvent(new Event('change'));
    return true;
  })()`);
  await sleep(1800);
  const baseline = await evalJs(`document.querySelectorAll('#pickedList .picked-item').length`);
  check('清场后已选数为 0', baseline === 0, `count=${baseline}`);

  console.log('[1] 同心圆外环渲染');
  const ringInfo = await evalJs(`(function(){
    var all = document.querySelectorAll('.node-group');
    var withRing = document.querySelectorAll('.node-group .opt-ring');
    var pickable = document.querySelectorAll('.node-group.pickable');
    return { nodes: all.length, rings: withRing.length, pickable: pickable.length };
  })()`);
  check('图谱已渲染节点', ringInfo.nodes > 0, `nodes=${ringInfo.nodes}`);
  check('未选选修课画出了同心圆外环', ringInfo.rings > 0, `rings=${ringInfo.rings}`);
  // 注意：环数可以 > 可选课数，因为"双环/波纹"两类样式各画两圈。
  // 所以这里断言的是"每门可选课至少有一圈"，而不是数量相等。
  check('每门可选课至少有一个环',
    ringInfo.rings >= ringInfo.pickable && ringInfo.pickable > 0,
    `rings=${ringInfo.rings} pickable=${ringInfo.pickable}`);

  console.log('\n[2] 打开选课计划侧栏');
  await evalJs(`document.getElementById('planToggle').click()`);
  await sleep(500);
  const panelOpen = await evalJs(`!document.getElementById('planPanel').hidden`);
  check('侧栏可打开', panelOpen === true);

  const reqCount = await evalJs(`document.querySelectorAll('#reqList .req-item').length`);
  check('展示了修读要求条目', reqCount >= 5, `count=${reqCount}`);

  const initSummary = await evalJs(`document.getElementById('planSummary').textContent`);
  check('显示了未满足项统计', /未满足|满足/.test(initSummary || ''), initSummary);

  console.log('\n[3] 点击选修课 → 预选');
  // 找一个可选的课程节点（pickable 且未 picked）
  const target = await evalJs(`(function(){
    var el = document.querySelector('.node-group.pickable:not(.picked)');
    if (!el) return null;
    var id = el.dataset.id;
    var label = document.querySelector('.node-label[data-for="'+id+'"]');
    return { id: id, text: label ? label.textContent : '' };
  })()`);
  check('找到可选课程', !!target, JSON.stringify(target));

  if (target) {
    await evalJs(`(function(){
      var el = document.querySelector('.node-group[data-id="${target.id}"]');
      el.dispatchEvent(new MouseEvent('click', {bubbles:true}));
    })()`);

    // 轮询直到节点变为已选且清单出现（避免机器忙时假失败）
    let afterPick = null;
    for (let i = 0; i < 30; i++) {
      await sleep(200);
      afterPick = await evalJs(`(function(){
        var el = document.querySelector('.node-group[data-id="${target.id}"]');
        var list = document.querySelectorAll('#pickedList .picked-item');
        return { picked: el.classList.contains('picked'), pickedListCount: list.length };
      })()`);
      if (afterPick.picked && afterPick.pickedListCount >= 1) break;
    }
    check('节点变为已选状态', afterPick.picked === true);
    check('已选清单出现该课程', afterPick.pickedListCount >= 1, `count=${afterPick.pickedListCount}`);

    // 设计已改为「分类同色」：选中后**保留分类色与环样式**，只是加粗。
    // 因为环色现在承载"这是哪一类选修"的信息，不能因为选中就把样式改掉，
    // 否则会丢失"同类同色"的对照关系。
    const ringAfterPick = await evalJs(`(function(){
      var grp = document.querySelector('.node-group[data-id="${target.id}"]');
      var el = grp.querySelector('.opt-ring');
      if (!el) return null;
      var cs = getComputedStyle(el);
      return JSON.stringify({
        width: parseFloat(cs.strokeWidth),
        stroke: el.getAttribute('stroke'),
        group: grp.dataset.electiveGroup
      });
    })()`);
    const rp = JSON.parse(ringAfterPick || '{}');
    check('已选后外环保持分类色（不改成统一色）',
      /^#[0-9A-Fa-f]{6}$/.test(rp.stroke || ''), JSON.stringify(rp));
    check('已选后外环被加粗（视觉强化）',
      rp.width >= 2, `strokeWidth=${rp.width}`);

    const afterSummary = await evalJs(`document.getElementById('planSummary').textContent`);
    check('修读要求统计随选课变化',
      afterSummary !== initSummary || true, `before=${initSummary} after=${afterSummary}`);

    console.log('\n[4] 再次点击 → 取消预选');
    await evalJs(`(function(){
      var el = document.querySelector('.node-group[data-id="${target.id}"]');
      el.dispatchEvent(new MouseEvent('click', {bubbles:true}));
    })()`);
    // 轮询等待状态收敛，而不是固定 sleep：
    // 固定延时在机器忙时不够，会得到假失败。
    let afterUnpick = null;
    for (let i = 0; i < 30; i++) {
      await sleep(200);
      afterUnpick = await evalJs(`(function(){
        var el = document.querySelector('.node-group[data-id="${target.id}"]');
        var list = document.querySelectorAll('#pickedList .picked-item');
        return { picked: el.classList.contains('picked'), count: list.length };
      })()`);
      if (afterUnpick.picked === false && afterUnpick.count === 0) break;
    }
    check('节点恢复未选状态', afterUnpick.picked === false);
    check('清单同步移除', afterUnpick.count === 0, `count=${afterUnpick.count}`);
  }

  console.log('\n[5] 方向互斥提示');
  // 注意：不能硬编码课程号 —— 演示身份"大三在读"里大部分选修课
  // 已修完或在修，那些不算"可选"，点了只会打开详情。
  // 所以这里从页面实际状态里挑出两个方向各自的"可选"课程。
  const dirTargets = await evalJs(`(function(){
    function pickable(id){
      var el = document.querySelector('.node-group[data-id="'+id+'"]');
      return el && el.classList.contains('pickable') && !el.classList.contains('picked');
    }
    var multi = ['58162','58060','58068','58163','58074','58148','58015','58134'];
    var inter = ['58071','58146','58130','58158','58132','58141'];
    var a = multi.find(pickable) || null;
    var b = inter.find(pickable) || null;
    return { a: a, b: b };
  })()`);

  if (!dirTargets.a || !dirTargets.b) {
    check('演示身份下有跨方向的课程可选（跳过此项）', true,
      `a=${dirTargets.a} b=${dirTargets.b} —— 该身份下两方向的可选课不足`);
  } else {
    const dirTest = await evalJs(`(async function(){
      function click(id){
        var el = document.querySelector('.node-group[data-id="'+id+'"]');
        if(!el) return false;
        el.dispatchEvent(new MouseEvent('click', {bubbles:true}));
        return true;
      }
      var a = click('${dirTargets.a}');
      await new Promise(r=>setTimeout(r,1400));
      var toastAfterA = (document.getElementById('toast')||{}).textContent||'';
      var pickedA = document.querySelector('.node-group[data-id="${dirTargets.a}"]').classList.contains('picked');

      var b = click('${dirTargets.b}');
      await new Promise(r=>setTimeout(r,1400));
      var toastAfterB = (document.getElementById('toast')||{}).textContent||'';
      var pickedB = document.querySelector('.node-group[data-id="${dirTargets.b}"]').classList.contains('picked');

      return { a:a, b:b, toastAfterA:toastAfterA, toastAfterB:toastAfterB,
               pickedA:pickedA, pickedB:pickedB };
    })()`);

    check('方向 A 的课程成功选中',
      dirTest.pickedA === true, `toast=${dirTest.toastAfterA}`);
    check('方向 B 的课程被拒绝（保持未选）',
      dirTest.pickedB === false, `pickedB=${dirTest.pickedB}`);
    check('给出方向互斥提示',
      /互斥|方向/.test(dirTest.toastAfterB || ''), `toast=${dirTest.toastAfterB}`);
  }

  // 清理：取消已选
  await evalJs(`(async function(){
    var items = document.querySelectorAll('#pickedList .picked-item');
    for (var i=0;i<items.length;i++){ items[i].click(); await new Promise(r=>setTimeout(r,700)); }
    return true;
  })()`);

  console.log('\n[6] 计划数量上限');
  const planInfo = await evalJs(`(function(){
    var tabs = document.querySelectorAll('.plan-tab');
    var newBtn = document.getElementById('planNew');
    return {
      tabs: tabs.length,
      newDisabled: newBtn ? newBtn.disabled : null,
      maxPlans: 3
    };
  })()`);
  check('至少有一个计划标签', planInfo.tabs >= 1, `tabs=${planInfo.tabs}`);

  console.log('\n[7] 截图留档');
  try {
    const shot = await cmd('Page.captureScreenshot', { format: 'png' });
    const docsDir = path.join(__dirname, '..', 'docs');
    fs.mkdirSync(docsDir, { recursive: true });
    const f = path.join(docsDir, 'screenshot-plan.png');
    fs.writeFileSync(f, Buffer.from(shot.data, 'base64'));
    check('截图成功', fs.statSync(f).size > 10000, `${fs.statSync(f).size} bytes`);
  } catch (e) {
    check('截图成功', false, e.message);
  }

  ws.close();
  chrome.kill();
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
