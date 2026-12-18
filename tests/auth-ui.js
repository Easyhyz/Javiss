/**
 * 前端登录界面 · 真实浏览器验证
 * 用法: node tests/auth-ui.js [http://127.0.0.1:8787]
 *
 * 为什么需要它：
 *   账户功能的后端有 tests/accounts.js 覆盖，但"界面是否真的能用"
 *   只能靠真实浏览器验证（DOM 断言，不靠肉眼）。
 *
 * 重点验证：
 *   1. 未登录：按钮显示「登录」，面板可开可关
 *   2. 登录失败给出**可读**提示（不能是 undefined / HTTP 500）
 *   3. 登录成功：显示账号+角色；账户页出现；游客看不到管理区
 *   4. 登录后灵动岛读的是**自己那份**数据（游客无课，管理员有课）
 *   5. 管理员能看到账号管理列表
 *   6. 退出登录回到未登录态
 *   7. 转换入口存在，坏 JSON 有提示
 *
 * 未提供 BASE 时自带独立服务与隔离的用户目录，不会碰真实 data/users。
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { requireBrowser } = require('./browser');
const { connectPage, findPageTarget } = require('./cdp');

const ROOT = path.resolve(__dirname, '..');
const ARG_BASE = process.argv[2] || '';
const OWN_SERVER = !ARG_BASE;
const PORT = 8793;
const CDP_PORT = 9333;

const TMP = path.join(os.tmpdir(), `javiss-authui-${process.pid}`);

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

/**
 * 收尾并**强制退出**。
 * 为什么必须显式 process.exit：CDP 的 socket 与浏览器子进程都是活跃句柄，
 * 事件循环不会自然结束 —— 只注册 process.on('exit') 是没用的（它永远不会触发），
 * 表现为测试跑完却一直挂着不返回（实际踩过）。
 */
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

async function main() {
  const browser = requireBrowser('auth-ui');
  const BASE = ARG_BASE || `http://127.0.0.1:${PORT}`;
  console.log('='.repeat(60));
  console.log('Javis · 前端登录界面验证（真实浏览器）');
  console.log('='.repeat(60));
  console.log(`浏览器: ${browser}`);
  console.log(`地址:   ${BASE}\n`);

  let serverLog = '';
  if (OWN_SERVER) {
    fs.rmSync(TMP, { recursive: true, force: true });
    fs.mkdirSync(TMP, { recursive: true });
    server = spawn(process.execPath, [path.join(ROOT, 'apps/api/src/server.js')], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), JAVIS_USERS_DIR: path.join(TMP, 'users') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (d) => { serverLog += d; });
    server.stderr.on('data', (d) => { serverLog += d; });
    let up = false;
    for (let i = 0; i < 60; i++) {
      await wait(250);
      try { if ((await fetch(`${BASE}/api/health`)).ok) { up = true; break; } } catch { /* retry */ }
    }
    if (!up) { console.error('服务启动超时\n' + serverLog); process.exit(1); }
  }

  const profile = path.join(TMP, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  chrome = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--no-first-run', '--no-default-browser-check',
    '--window-size=1400,900',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    `${BASE}/`,
  ], { stdio: ['ignore', 'ignore', 'ignore'] });

  const wsUrl = await findPageTarget(CDP_PORT, 25000);
  if (!wsUrl) { console.error('浏览器未就绪'); process.exit(1); }
  page = await connectPage(wsUrl);

  // 收集页面里的未捕获异常（比让页面自己记 __errs 更可靠）
  const pageErrors = [];
  page.ws.onMessage((raw) => {
    try {
      const m = JSON.parse(raw);
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params && m.params.exceptionDetails;
        pageErrors.push((d && (d.text || d.exception && d.exception.description)) || 'unknown');
      }
    } catch { /* 忽略非 JSON 消息 */ }
  });

  // ---------- [1] 初始状态 ----------
  console.log('[1] 页面加载与初始状态（未登录）');
  const ready = await page.waitFor("!!document.getElementById('userBtn')", 25000);
  ok('页面已加载', !!ready);
  await wait(1500); // 等 init() 跑完（图谱 + 身份 + 灵动岛）

  eq('顶栏账号按钮显示「登录」', await (async () => (await page.evaluate("document.getElementById('userBtn').textContent")).value)(), '登录');
  eq('登录面板默认隐藏', (await page.evaluate("document.getElementById('authMask').hidden")).value, true);
  eq('账号按钮未标记已登录', (await page.evaluate("document.getElementById('userBtn').classList.contains('on')")).value, false);
  ok('图谱主体仍正常渲染（未登录不影响主功能）',
    (await page.evaluate("document.querySelectorAll('.node-group').length")).value > 0);

  // ---------- [2] 打开面板 ----------
  console.log('\n[2] 打开登录面板');
  await page.evaluate("document.getElementById('userBtn').click()");
  await wait(400);
  eq('面板已打开', (await page.evaluate("document.getElementById('authMask').hidden")).value, false);
  eq('登录表单可见', (await page.evaluate("document.getElementById('authLogin').hidden")).value, false);
  eq('账户页隐藏', (await page.evaluate("document.getElementById('authAccount').hidden")).value, true);
  ok('提示了字符规则',
    ((await page.evaluate("document.getElementById('authLogin').textContent")).value || '').includes('英文字母'));

  // ★ 界面上不得出现示例账号（内置账号名/密码）——
  //   需求明确要求"登录界面不要显示示例用的账号"。这里做回归防止又加回去。
  const loginText = (await page.evaluate("document.getElementById('authLogin').textContent")).value || '';
  ok('界面不显示 admin_huang 示例账号', !loginText.includes('admin_huang'), loginText.slice(0, 120));
  ok('界面不显示 admin_HyLin 示例账号', !loginText.includes('admin_HyLin'));
  ok('界面不显示 test 账号密码 1234', !/1234/.test(loginText));
  ok('界面没有「初始账号」字样', !loginText.includes('初始账号'));
  const userPlaceholder = (await page.evaluate("document.getElementById('authUser').placeholder")).value || '';
  ok('账号输入框占位符不含示例账号',
    !/admin_huang|admin_HyLin/.test(userPlaceholder), 'placeholder=' + userPlaceholder);

  // ---------- [3] 登录失败 ----------
  console.log('\n[3] 登录失败给出可读提示');
  await page.evaluate(
    "document.getElementById('authUser').value='admin_huang';" +
    "document.getElementById('authPass').value='wrongpw';" +
    "document.getElementById('authSubmit').click()"
  );
  await wait(1200);
  const failMsg = (await page.evaluate("document.getElementById('authMsg').textContent")).value || '';
  ok('显示了错误提示', failMsg.length > 0, 'msg=' + failMsg);
  ok('提示可读（非 undefined / 500）', !/undefined|HTTP 500/.test(failMsg), failMsg);
  eq('仍停留在登录表单', (await page.evaluate("document.getElementById('authLogin').hidden")).value, false);

  // ---------- [4] 游客登录 ----------
  console.log('\n[4] 游客（test / 1234）登录');
  await page.evaluate(
    "document.getElementById('authUser').value='test';" +
    "document.getElementById('authPass').value='1234';" +
    "document.getElementById('authSubmit').click()"
  );
  await wait(1800);
  const btnText = (await page.evaluate("document.getElementById('userBtn').textContent")).value || '';
  ok('顶栏显示账号与角色', btnText.includes('test') && btnText.includes('游客'), btnText);
  eq('账号按钮标记已登录', (await page.evaluate("document.getElementById('userBtn').classList.contains('on')")).value, true);
  eq('登录表单隐藏', (await page.evaluate("document.getElementById('authLogin').hidden")).value, true);
  eq('账户页显示', (await page.evaluate("document.getElementById('authAccount').hidden")).value, false);
  eq('游客看不到账号管理区', (await page.evaluate("document.getElementById('authAdminSec').hidden")).value, true);
  const guestData = (await page.evaluate("document.getElementById('authData').textContent")).value || '';
  ok('数据现状含「课表」', guestData.includes('课表'), guestData.slice(0, 100));
  ok('游客课表显示为未导入', /尚未导入|未导入/.test(guestData), guestData.slice(0, 160));

  // ---------- [5] 游客读自己的数据 ----------
  console.log('\n[5] 登录后读的是自己那份数据');
  eq('游客的 /api/me/calendar 可用', (await page.evaluate("fetch('/api/me/calendar',{cache:'no-store'}).then(r=>r.json()).then(j=>!!j.grid)")).value, true);
  eq('游客当天没有课', (await page.evaluate("fetch('/api/me/day?date=2026-09-14',{cache:'no-store'}).then(r=>r.json()).then(j=>j.sessions.length)")).value, 0);
  eq('游客的备忘录是空的（未继承管理员数据）',
    (await page.evaluate("fetch('/api/me/memos',{cache:'no-store'}).then(r=>r.json()).then(j=>j.count)")).value, 0);

  // ---------- [6] Esc 关闭 ----------
  console.log('\n[6] Esc 关闭面板');
  await page.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
  await wait(300);
  eq('Esc 关闭面板', (await page.evaluate("document.getElementById('authMask').hidden")).value, true);

  // ---------- [7] 登出 ----------
  console.log('\n[7] 退出登录');
  await page.evaluate("document.getElementById('userBtn').click()");
  await wait(400);
  await page.evaluate("document.getElementById('authLogout').click()");
  await wait(1500);
  eq('退出后按钮回到「登录」', (await page.evaluate("document.getElementById('userBtn').textContent")).value, '登录');
  eq('退出后面板已关闭', (await page.evaluate("document.getElementById('authMask').hidden")).value, true);

  // ---------- [8] 管理员登录 ----------
  console.log('\n[8] 管理员（admin_huang）登录可见账号管理');
  await page.evaluate("document.getElementById('userBtn').click()");
  await wait(300);
  await page.evaluate(
    "document.getElementById('authUser').value='admin_huang';" +
    "document.getElementById('authPass').value='admin_huang';" +
    "document.getElementById('authSubmit').click()"
  );
  await wait(2000);
  const adminBtn = (await page.evaluate("document.getElementById('userBtn').textContent")).value || '';
  ok('顶栏显示管理员', adminBtn.includes('admin_huang') && adminBtn.includes('管理员'), adminBtn);
  eq('管理员能看到账号管理区', (await page.evaluate("document.getElementById('authAdminSec').hidden")).value, false);
  await wait(1000);
  const rows = (await page.evaluate("document.querySelectorAll('.auth-user-row').length")).value || 0;
  ok('账号列表已渲染（≥3 行）', rows >= 3, 'rows=' + rows);
  const rowText = (await page.evaluate("document.getElementById('authUsers').textContent")).value || '';
  for (const u of ['admin_huang', 'admin_HyLin', 'test']) ok('列表含 ' + u, rowText.includes(u));

  // ---------- [9] 管理员有自己的课表 ----------
  console.log('\n[9] 管理员读到自己的课表');
  const adminData = (await page.evaluate("document.getElementById('authData').textContent")).value || '';
  ok('管理员课表显示为已导入', /已导入/.test(adminData), adminData.slice(0, 160));
  const adminSessions = (await page.evaluate("fetch('/api/me/day?date=2026-09-14',{cache:'no-store'}).then(r=>r.json()).then(j=>j.sessions.length)")).value;
  ok('管理员当天有课', (adminSessions || 0) > 0, 'sessions=' + adminSessions);

  // ---------- [10] 转换入口 ----------
  console.log('\n[10] 校历/课表转换入口');
  ok('有上传校历按钮', (await page.evaluate("!!document.getElementById('authChangeCal')")).value);
  ok('有上传课表按钮', (await page.evaluate("!!document.getElementById('authChangeSched')")).value);
  ok('有模板下载按钮', (await page.evaluate("!!document.getElementById('authTemplates')")).value);
  ok('有 JSON 输入框', (await page.evaluate("!!document.getElementById('authJson')")).value);

  await page.evaluate("document.getElementById('authJson').value='{bad json';document.getElementById('authChangeCal').click()");
  await wait(1200);
  const convMsg = (await page.evaluate("document.getElementById('authConvertMsg').textContent")).value || '';
  ok('坏 JSON 给出提示', convMsg.length > 0, convMsg);
  ok('提示可读（非 undefined）', !/undefined/.test(convMsg), convMsg);

  // 好 JSON 能真正写入（用模板数据）
  const tplOk = await page.evaluate(`
    (async () => {
      const t = await fetch('/api/convert/templates').then(r=>r.json());
      document.getElementById('authJson').value = JSON.stringify(t.templates.calendar);
      document.getElementById('authChangeCal').click();
      await new Promise(r=>setTimeout(r,1500));
      return document.getElementById('authConvertMsg').textContent;
    })()
  `);
  ok('合法模板能导入成功', /已导入|校历/.test(tplOk.value || ''), tplOk.value);

  // ---------- [11] 主功能未被账户改动破坏 ----------
  console.log('\n[11] 主功能未受影响');
  ok('图谱节点仍在', (await page.evaluate("document.querySelectorAll('.node-group').length")).value > 0);
  ok('灵动岛按钮仍在', (await page.evaluate("!!document.getElementById('islandBtn')")).value);
  ok('选课计划按钮仍在', (await page.evaluate("!!document.getElementById('planToggle')")).value);
  // 过滤掉与账户无关的已知噪音（如离线天气请求失败）；
  // 其余任何未捕获异常都算失败，避免界面悄悄坏掉却"测试通过"。
  const realErrors = pageErrors.filter((e) => !/weather|Failed to fetch|net::ERR/i.test(e));
  eq('页面无未捕获 JS 错误', realErrors.length, 0);
  if (realErrors.length) realErrors.slice(0, 5).forEach((e) => console.log('      ' + e.slice(0, 160)));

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
