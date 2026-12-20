/**
 * 手机窄屏 · 布局与交互验证
 * 用法: node tests/mobile.js
 *
 * 为什么需要它：
 *   用户用手机访问后反馈「缩放『＋』显示不全」「找不到登录入口」——
 *   这类问题在宽屏上完全看不出来，必须用**手机视口**真实测量：
 *   元素是否被裁掉、是否超出视口、是否可点。
 *
 * 覆盖：
 *   1. 顶栏所有控件（含缩放「＋」、登录按钮）在视口内且可点
 *   2. 学分栏（含"课程组要求"）可折叠/展开
 *   3. 登录/注册面板可打开、可切换、能真正注册
 *   4. 双指捏合缩放真的改变缩放值
 *   5. 会话重启不掉线
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { requireBrowser } = require('./browser');
const { connectPage, findPageTarget } = require('./cdp');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8794;
const CDP_PORT = 9334;
const TMP = path.join(os.tmpdir(), `javiss-mobile-${process.pid}`);

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`); }

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null;
let chrome = null;
let page = null;

function finish(code) {
  try { if (page) page.close(); } catch { /* ignore */ }
  try { if (chrome) chrome.kill(); } catch { /* ignore */ }
  try { if (server) server.kill(); } catch { /* ignore */ }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(code);
}
process.on('exit', () => {
  try { if (chrome) chrome.kill(); } catch { /* ignore */ }
  try { if (server) server.kill(); } catch { /* ignore */ }
});

async function startServer(usersDir) {
  const s = spawn(process.execPath, [path.join(ROOT, 'apps/api/src/server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), JAVIS_USERS_DIR: usersDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  s.stdout.on('data', (d) => { log += d; });
  s.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 60; i++) {
    await wait(250);
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) return { server: s, log: () => log }; } catch { /* retry */ }
  }
  console.error('服务启动超时\n' + log);
  s.kill();
  process.exit(1);
}

/** 在页面里测量一个元素是否完整落在视口内 */
const MEASURE_FN = `
function measure(id) {
  const el = document.getElementById(id);
  if (!el) return { missing: true };
  const r = el.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight;
  const style = getComputedStyle(el);
  return {
    id: id,
    left: Math.round(r.left), right: Math.round(r.right),
    top: Math.round(r.top), bottom: Math.round(r.bottom),
    w: Math.round(r.width), h: Math.round(r.height),
    vw: vw, vh: vh,
    // 左/右越界 = 被横向裁掉；上/下越界单独看（顶栏允许纵向滚动）
    overflowLeft: r.left < -0.5,
    overflowRight: r.right > vw + 0.5,
    tooSmall: r.width < 12 || r.height < 12,
    hidden: style.display === 'none' || style.visibility === 'hidden' || r.width === 0,
    text: (el.textContent || '').trim().slice(0, 20)
  };
}
true;
`;

async function main() {
  const browser = requireBrowser('mobile');
  console.log('='.repeat(60));
  console.log('Javis · 手机窄屏布局与交互验证');
  console.log('='.repeat(60));
  console.log('浏览器: ' + browser);

  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  const usersDir = path.join(TMP, 'users');
  const s = await startServer(usersDir);
  server = s.server;

  const profile = path.join(TMP, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  chrome = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--no-first-run', '--no-default-browser-check',
    // ★ 关键：用真实手机视口，而不是桌面窗口
    '--window-size=390,844',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    `http://127.0.0.1:${PORT}/`,
  ], { stdio: ['ignore', 'ignore', 'ignore'] });

  const wsUrl = await findPageTarget(CDP_PORT, 25000);
  if (!wsUrl) { console.error('浏览器未就绪'); finish(1); }
  page = await connectPage(wsUrl);

  // 强制手机视口 + 触屏模拟（CDP 允许在无头模式下伪装）
  await page.ws.call('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });
  await page.ws.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await page.evaluate(MEASURE_FN);

  const ready = await page.waitFor("!!document.getElementById('userBtn')", 25000);
  ok('页面已加载', !!ready);
  await wait(2000);
  await page.evaluate(MEASURE_FN);

  const vw = (await page.evaluate('window.innerWidth')).value;
  console.log(`视口: ${vw}px 宽（模拟手机）\n`);

  // ---------- [1] 顶栏控件不被裁 ----------
  console.log('[1] 顶栏控件完整性（用户反馈「＋」显示不全）');
  const ids = ['zoomOut', 'zoomVal', 'zoomIn', 'userBtn', 'planToggle', 'toggleEdges', 'toggleLabels', 'resetView'];
  for (const id of ids) {
    const m = (await page.evaluate(`JSON.stringify(measure(${JSON.stringify(id)}))`)).value;
    const r = JSON.parse(m);
    ok(`${id} 存在且可见`, !r.missing && !r.hidden, JSON.stringify(r).slice(0, 90));
    ok(`${id} 未超出右边界`, !r.overflowRight, `right=${r.right} vw=${r.vw}`);
    ok(`${id} 未超出左边界`, !r.overflowLeft, `left=${r.left}`);
    ok(`${id} 尺寸可点（≥12px）`, !r.tooSmall, `${r.w}×${r.h}`);
  }

  // ── 校园通知按钮：现在与天气胶囊同属灵动岛区（手机端在天气下边）──
  console.log('\n[1.5] 校园通知按钮位置与外观（手机端必须在天气下边）');
  const posM = JSON.parse((await page.evaluate(`JSON.stringify((() => {
    const w = document.getElementById('islandBtn').getBoundingClientRect();
    const n = document.getElementById('noticeToggle').getBoundingClientRect();
    const cs = getComputedStyle(document.getElementById('noticeToggle'));
    const cw = getComputedStyle(document.getElementById('islandBtn'));
    return {
      weather: { l: Math.round(w.left), r: Math.round(w.right), t: Math.round(w.top), b: Math.round(w.bottom), h: Math.round(w.height) },
      notice: { l: Math.round(n.left), r: Math.round(n.right), t: Math.round(n.top), b: Math.round(n.bottom), h: Math.round(n.height) },
      vw: innerWidth,
      noticeVisible: n.width > 0 && n.height > 0,
      sameStyle: cs.backgroundColor === cw.backgroundColor && cs.color === cw.color &&
                 cs.borderTopLeftRadius === cw.borderTopLeftRadius && cs.fontSize === cw.fontSize &&
                 cs.padding === cw.padding
    };
  })())`)).value);
  ok('通知按钮存在且可见', posM.noticeVisible, JSON.stringify(posM.notice));
  ok('★ 手机端：通知在天气下边', posM.notice.t >= posM.weather.b - 1,
    `weather.b=${posM.weather.b} notice.t=${posM.notice.t}`);
  ok('通知按钮宽度不出视口', posM.notice.r <= posM.vw, `r=${posM.notice.r} vw=${posM.vw}`);
  ok('通知按钮与天气按钮同宽（同列对齐）', Math.abs(posM.notice.l - posM.weather.l) <= 2 && Math.abs(posM.notice.r - posM.weather.r) <= 2,
    `w=${posM.weather.l}-${posM.weather.r} n=${posM.notice.l}-${posM.notice.r}`);
  ok('通知按钮与天气按钮同高', posM.notice.h === posM.weather.h, `${posM.notice.h} vs ${posM.weather.h}`);
  ok('通知按钮样式与天气一致（底色/字色/圆角/字号/内边距）', posM.sameStyle);
  ok('通知按钮不再是顶栏操作区里的普通按钮（不在 .top-actions 内）',
    (await page.evaluate("!document.querySelector('.top-actions #noticeToggle')")).value);
  ok('通知按钮在灵动岛容器内',
    (await page.evaluate("!!document.querySelector('.island-bar #noticeToggle')")).value);

  // 「＋」按钮必须真的看得见文字
  const plus = JSON.parse((await page.evaluate(`JSON.stringify(measure('zoomIn'))`)).value);
  ok('缩放「＋」有可见尺寸', plus.w >= 20 && plus.h >= 20, `${plus.w}×${plus.h}`);
  const plusText = (await page.evaluate("document.getElementById('zoomIn').textContent")).value;
  ok('缩放「＋」文字正确', plusText === '＋', 'got=' + plusText);

  // ---------- [2] 视口无横向溢出 ----------
  console.log('\n[2] 整页无横向溢出');
  const overflow = (await page.evaluate(
    'JSON.stringify({scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth})'
  )).value;
  const ov = JSON.parse(overflow);
  ok('页面无横向滚动条（内容不超出视口）', ov.scrollW <= ov.clientW + 1, JSON.stringify(ov));

  // ---------- [3] 登录入口可见（用户反馈"找不到"）----------
  console.log('\n[3] 登录 / 注册入口可发现');
  const ub = JSON.parse((await page.evaluate(`JSON.stringify(measure('userBtn'))`)).value);
  ok('登录按钮在首屏可见区（top < vh）', ub.top < ub.vh, `top=${ub.top} vh=${ub.vh}`);
  ok('登录按钮文字为「登录」', ub.text === '登录', 'text=' + ub.text);
  // 真的能点开
  await page.evaluate("document.getElementById('userBtn').click()");
  await wait(500);
  eq('点开后登录面板出现', (await page.evaluate("document.getElementById('authMask').hidden")).value, false);
  const box = JSON.parse((await page.evaluate(`JSON.stringify(measure('authLogin'))`)).value);
  ok('登录表单在视口内', !box.overflowRight && box.top < 844, JSON.stringify(box).slice(0, 100));

  // ---------- [4] 注册标签 ----------
  console.log('\n[4] 注册功能');
  ok('有「注册新账号」标签', (await page.evaluate("!!document.getElementById('tabRegister')")).value);
  await page.evaluate("document.getElementById('tabRegister').click()");
  await wait(400);
  eq('切到注册模式', (await page.evaluate("document.getElementById('authTitle').textContent")).value, '注册新账号');
  eq('出现确认密码框', (await page.evaluate("document.getElementById('authPass2Field').hidden")).value, false);
  eq('主按钮变为注册', (await page.evaluate("document.getElementById('authSubmit').textContent")).value, '注册并登录');

  // 注册模式不得出现旧的通用账号（#19 已把它们删掉），也不显示演示学生快捷入口
  const regText = (await page.evaluate("document.getElementById('authLogin').textContent")).value || '';
  ok('注册模式不显示旧示例账号', !/admin_huang|admin_HyLin|初始账号|1234/.test(regText), regText.slice(0, 120));
  eq('注册模式隐藏演示学生快捷入口', (await page.evaluate("document.getElementById('demoLogin').hidden")).value, true);

  // 两次密码不一致要被拦住
  await page.evaluate(
    "document.getElementById('authUser').value='m_tester';" +
    "document.getElementById('authPass').value='pw1';" +
    "document.getElementById('authPass2').value='pw2';" +
    "document.getElementById('authSubmit').click()"
  );
  await wait(800);
  ok('密码不一致给出提示',
    ((await page.evaluate("document.getElementById('authMsg').textContent")).value || '').includes('不一致'));

  // 真正注册
  await page.evaluate("document.getElementById('authPass2').value='pw1';document.getElementById('authSubmit').click()");
  await wait(2000);
  const btnAfterReg = (await page.evaluate("document.getElementById('userBtn').textContent")).value || '';
  ok('注册后自动登录（顶栏显示账号）', btnAfterReg.includes('m_tester'), btnAfterReg);
  ok('新账号为游客', btnAfterReg.includes('游客'), btnAfterReg);
  // 新账号确实空白（除校历）
  const regMe = JSON.parse((await page.evaluate(
    "fetch('/api/me',{cache:'no-store'}).then(r=>r.json()).then(j=>JSON.stringify({hasSched:j.hasOwnSchedule,blank:j.plan.isBlank,hasCal:j.hasOwnCalendar}))"
  )).value);
  eq('新账号无课表', regMe.hasSched, false);
  eq('新账号培养方案空白', regMe.blank, true);
  eq('新账号有校历', regMe.hasCal, true);

  // ---------- [5] 注册接口不能被用来提权 ----------
  console.log('\n[5] 注册接口不能提权（安全）');
  const escalate = JSON.parse((await page.evaluate(`
    (async () => {
      const r = await fetch('/api/register', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({username:'want_admin', password:'pw', role:'admin'})
      });
      const j = await r.json();
      return JSON.stringify({status:r.status, role:j.user && j.user.role});
    })()
  `)).value);
  eq('即使请求里写 role:admin，也只能是游客', escalate.role, 'guest');

  // ---------- [6] 学分栏折叠 ----------
  console.log('\n[6] 学分栏（含"课程组要求"）可折叠');
  // 退出登录回到演示视图，才能看到 108 节点与完整学分栏
  await page.evaluate("fetch('/api/logout',{method:'POST'});");
  await wait(600);
  await page.evaluate("document.getElementById('authMask').hidden = true;");
  // 重新载入页面以便拿到完整图谱
  await page.ws.call('Page.reload');
  await wait(3500);
  await page.evaluate(MEASURE_FN);

  ok('学分栏存在', (await page.evaluate("!!document.getElementById('summary')")).value);
  const hasHead = (await page.evaluate("!!document.getElementById('summaryHead')")).value;
  ok('有折叠条', hasHead);
  const headVisible = (await page.evaluate(
    "getComputedStyle(document.getElementById('summaryHead')).display !== 'none'"
  )).value;
  ok('窄屏下折叠条可见', headVisible);

  // 展开状态下应能看到模块条（含"课程组要求"）
  await page.evaluate("if(document.getElementById('summary').classList.contains('summary-collapsed')) document.getElementById('summaryToggle').click();");
  await wait(500);
  const modCount = (await page.evaluate("document.querySelectorAll('#moduleBars .mod-bar').length")).value;
  ok('展开后能看到模块条（含课程组要求）', modCount >= 4, 'mod-bar 数=' + modCount);
  const modText = (await page.evaluate("document.getElementById('moduleBars').textContent")).value || '';
  ok('含「通识课」', modText.includes('通识课'), modText.slice(0, 80));
  ok('含「课程组要求」', modText.includes('课程组要求'), modText.slice(0, 200));

  // 折叠
  await page.evaluate("document.getElementById('summaryToggle').click()");
  await wait(600);
  eq('点收起后加了 collapsed 类', (await page.evaluate("document.getElementById('summary').classList.contains('summary-collapsed')")).value, true);
  const collapsedVisible = (await page.evaluate(
    "JSON.stringify({body: getComputedStyle(document.getElementById('summaryBody')).display, brief: document.getElementById('summaryBrief').textContent})"
  )).value;
  const cv = JSON.parse(collapsedVisible);
  eq('折叠后内容主体隐藏', cv.body, 'none');
  ok('折叠后摘要仍有进度信息', /%/.test(cv.brief), 'brief=' + cv.brief);
  eq('按钮文字变为「展开」', (await page.evaluate("document.getElementById('summaryToggle').textContent")).value, '展开');

  // 折叠后画布变高（空间让给了图谱）
  const heightAfter = (await page.evaluate("document.getElementById('summary').getBoundingClientRect().height")).value;
  await page.evaluate("document.getElementById('summaryToggle').click()");
  await wait(500);
  const heightBefore = (await page.evaluate("document.getElementById('summary').getBoundingClientRect().height")).value;
  ok('折叠确实变矮了', heightAfter < heightBefore, `折叠=${heightAfter} 展开=${heightBefore}`);

  // ---------- [7] 双指捏合缩放 ----------
  console.log('\n[7] 双指捏合缩放');
  await page.evaluate("if(document.getElementById('summary').classList.contains('summary-collapsed')===false) document.getElementById('summaryToggle').click();");
  await wait(400);

  const zoomOf = async () => (await page.evaluate("document.getElementById('zoomVal').textContent")).value;
  const z0 = await zoomOf();
  ok('初始缩放显示百分比', /%$/.test(z0), z0);

  // 用 CDP 触摸事件模拟双指从合到开（放大）
  const rect = JSON.parse((await page.evaluate(
    "JSON.stringify(document.getElementById('canvasScroll').getBoundingClientRect())"
  )).value);
  const cx = Math.round((rect.left + rect.right) / 2);
  const cy = Math.round((rect.top + rect.bottom) / 2);

  const touch = (type, pts) => page.ws.call('Input.dispatchTouchEvent', {
    type,
    touchPoints: pts.map((p, i) => ({ x: p[0], y: p[1], id: i })),
  });

  // 两指初始相距 60px，拉开到 200px（≈3.3 倍，会被 max 夹住）
  await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]]);
  await wait(120);
  for (const d of [50, 80, 110, 140, 170]) {
    await touch('touchMove', [[cx - d, cy], [cx + d, cy]]);
    await wait(90);
  }
  await touch('touchEnd', []);
  await wait(500);
  const z1 = await zoomOf();
  ok('双指拉开后放大', parseInt(z1, 10) > parseInt(z0, 10), `${z0} → ${z1}`);

  // 捏合（缩小）
  await touch('touchStart', [[cx - 150, cy], [cx + 150, cy]]);
  await wait(120);
  for (const d of [130, 110, 90, 70, 50]) {
    await touch('touchMove', [[cx - d, cy], [cx + d, cy]]);
    await wait(90);
  }
  await touch('touchEnd', []);
  await wait(500);
  const z2 = await zoomOf();
  ok('双指捏合后缩小', parseInt(z2, 10) < parseInt(z1, 10), `${z1} → ${z2}`);

  // 单指触摸不应改变缩放（否则会和画布滚动打架）
  await touch('touchStart', [[cx, cy]]);
  await touch('touchMove', [[cx + 60, cy + 60]]);
  await touch('touchEnd', []);
  await wait(400);
  const z3 = await zoomOf();
  eq('单指拖动不改变缩放', z3, z2);

  // ---------- [8] 重启不掉线 ----------
  console.log('\n[8] 会话重启后仍有效（用户要求）');
  // 先登录一个演示学生账号（#19：旧的 test/1234 已不存在）
  const loginRes = JSON.parse((await page.evaluate(`
    (async () => {
      const r = await fetch('/api/login', {method:'POST',headers:{'Content-Type':'application/json'},
        body: JSON.stringify({username:'demo_junior',password:'demo_junior'})});
      const j = await r.json();
      return JSON.stringify({status:r.status, user:j.user && j.user.username});
    })()
  `)).value);
  eq('登录 demo_junior 成功', loginRes.status, 200);
  const beforeRestart = (await page.evaluate("fetch('/api/me',{cache:'no-store'}).then(r=>r.json()).then(j=>j.user && j.user.username)")).value;
  eq('重启前已登录', beforeRestart, 'demo_junior');

  // 重启服务（会话文件在 data/users/sessions.json）
  server.kill();
  await wait(1200);
  ok('会话文件已落盘', fs.existsSync(path.join(usersDir, 'sessions.json')));
  const s2 = await startServer(usersDir);
  server = s2.server;

  await wait(500);
  const afterRestart = (await page.evaluate("fetch('/api/me',{cache:'no-store'}).then(r=>r.json()).then(j=>j.user && j.user.username)")).value;
  eq('★ 重启服务后仍保持登录', afterRestart, 'demo_junior');

  console.log('\n' + '='.repeat(60));
  if (fail) {
    console.log(`通过 ${pass} / 失败 ${fail}`);
    failures.forEach((f) => console.log('  - ' + f));
    finish(1);
  }
  console.log(`通过 ${pass} / 失败 0`);
  console.log('全部通过 ✓');
  console.log('='.repeat(60));
  finish(0);
}

main().catch((e) => { console.error(e); finish(1); });
