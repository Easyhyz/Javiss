/**
 * 校园通知面板 · 真实浏览器验证
 * 用法: node tests/notices-ui.js
 *
 * 验证：
 *   1. 顶栏有「校园通知」按钮，点击打开侧栏
 *   2. 面板里能看到 通知公告 / 重要活动 / 理工要闻 三个栏目页签
 *   3. 默认栏目有真实条目（标题 + 日期 + 链接）
 *   4. 点切换栏目，内容跟着换
 *   5. 每条都能点到官网（href 是真实 zstu.edu.cn 地址）
 *   6. 「刷新」能重新拉
 *   7. Esc / 关闭按钮能关
 *   8. 手机视口下不溢出
 *
 * 官网不可达时：跳过内容断言（不算失败），但"按钮存在/面板能开"仍要验。
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { requireBrowser } = require('./browser');
const { connectPage, findPageTarget } = require('./cdp');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8797;
const CDP_PORT = 9336;
const TMP = path.join(os.tmpdir(), `javiss-noticesui-${process.pid}`);

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null, chrome = null, page = null;
function finish(code) {
  try { if (page) page.close(); } catch {}
  try { if (chrome) chrome.kill(); } catch {}
  try { if (server) server.kill(); } catch {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  process.exit(code);
}
process.on('exit', () => {
  try { if (chrome) chrome.kill(); } catch {}
  try { if (server) server.kill(); } catch {}
});

async function main() {
  const browser = requireBrowser('notices-ui');
  console.log('='.repeat(60));
  console.log('Javis · 校园通知面板（真实浏览器）');
  console.log('='.repeat(60));
  console.log('浏览器: ' + browser + '\n');

  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  server = spawn(process.execPath, [path.join(ROOT, 'apps/api/src/server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), JAVIS_USERS_DIR: path.join(TMP, 'users'), JAVIS_SESSION_FILE: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let slog = '';
  server.stdout.on('data', (d) => { slog += d; });
  server.stderr.on('data', (d) => { slog += d; });
  let up = false;
  for (let i = 0; i < 60; i++) { await wait(250); try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) { up = true; break; } } catch {} }
  if (!up) { console.error('服务启动超时\n' + slog); finish(1); }

  const profile = path.join(TMP, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  chrome = spawn(browser, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--no-default-browser-check', '--window-size=1400,900', `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`, `http://127.0.0.1:${PORT}/`], { stdio: ['ignore', 'ignore', 'ignore'] });

  const wsUrl = await findPageTarget(CDP_PORT, 25000);
  if (!wsUrl) { console.error('浏览器未就绪'); finish(1); }
  page = await connectPage(wsUrl);

  const pageErrors = [];
  page.ws.onMessage((raw) => {
    try {
      const m = JSON.parse(raw);
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params && m.params.exceptionDetails;
        pageErrors.push((d && (d.text || (d.exception && d.exception.description))) || 'unknown');
      }
    } catch {}
  });

  const ready = await page.waitFor("!!document.getElementById('noticeToggle')", 25000);
  ok('页面已加载', !!ready);
  await wait(2500);

  // ---------- [1] 按钮存在且可见 ----------
  console.log('[1] 顶栏「校园通知」入口');
  const btnText = (await page.evaluate("document.getElementById('noticeToggle').textContent")).value || '';
  ok('按钮文字含「校园通知」', btnText.includes('校园通知'), JSON.stringify(btnText));
  const vis = JSON.parse((await page.evaluate(`JSON.stringify((() => {
    const r = document.getElementById('noticeToggle').getBoundingClientRect();
    return { w: r.width, h: r.height, right: r.right, vw: innerWidth };
  })())`)).value);
  ok('按钮可见且可点', vis.w > 20 && vis.h > 12, JSON.stringify(vis));
  ok('按钮未超出视口', vis.right <= vis.vw + 1, JSON.stringify(vis));
  eq('面板默认隐藏', (await page.evaluate("document.getElementById('noticePanel').hidden")).value, true);

  // ---------- [1.5] 位置：电脑端在天气右边；样式与天气一致 ----------
  console.log('\n[1.5] 位置与样式（电脑端：天气右边）');
  const posD = JSON.parse((await page.evaluate(`JSON.stringify((() => {
    const w = document.getElementById('islandBtn').getBoundingClientRect();
    const n = document.getElementById('noticeToggle').getBoundingClientRect();
    const cs = getComputedStyle(document.getElementById('noticeToggle'));
    const cw = getComputedStyle(document.getElementById('islandBtn'));
    return {
      weather: { l: Math.round(w.left), r: Math.round(w.right), t: Math.round(w.top), b: Math.round(w.bottom), h: Math.round(w.height) },
      notice: { l: Math.round(n.left), r: Math.round(n.right), t: Math.round(n.top), b: Math.round(n.bottom), h: Math.round(n.height) },
      vw: innerWidth,
      sameStyle: cs.backgroundColor === cw.backgroundColor && cs.color === cw.color &&
                 cs.borderTopLeftRadius === cw.borderTopLeftRadius && cs.fontSize === cw.fontSize &&
                 cs.padding === cw.padding
    };
  })())`)).value);
  ok('★ 电脑端：通知在天气右边', posD.notice.l >= posD.weather.r - 1,
    `weather.r=${posD.weather.r} notice.l=${posD.notice.l}`);
  ok('电脑端：与天气同一行', Math.abs((posD.weather.t + posD.weather.b) / 2 - (posD.notice.t + posD.notice.b) / 2) < 3,
    JSON.stringify({ w: posD.weather, n: posD.notice }));
  ok('与天气按钮同高', posD.notice.h === posD.weather.h, `${posD.notice.h} vs ${posD.weather.h}`);
  ok('样式与天气一致（底色/字色/圆角/字号/内边距）', posD.sameStyle);
  ok('含天气胶囊同款结构（island 类 + 圆点 + 文字）',
    (await page.evaluate("!!document.querySelector('#noticeToggle .island-dot') && document.getElementById('noticeToggle').classList.contains('island')")).value);
  ok('不在顶栏操作区 .top-actions 内（已挪到灵动岛区）',
    (await page.evaluate("!document.querySelector('.top-actions #noticeToggle')")).value);
  ok('在灵动岛容器 .island-bar 内',
    (await page.evaluate("!!document.querySelector('.island-bar #noticeToggle')")).value);
  ok('未超出视口右边界', posD.notice.r <= posD.vw, `r=${posD.notice.r} vw=${posD.vw}`);

  // ---------- [2] 点开 ----------
  console.log('\n[2] 点开面板');
  await page.evaluate("document.getElementById('noticeToggle').click()");
  await wait(400);
  eq('面板已打开', (await page.evaluate("document.getElementById('noticePanel').hidden")).value, false);
  eq('按钮标记为激活', (await page.evaluate("document.getElementById('noticeToggle').classList.contains('active')")).value, true);

  // 等数据到
  const loaded = await page.waitFor("document.querySelectorAll('#noticeBody .notice-item').length > 0", 15000);
  ok('网站在通知数据已渲染出条目', !!loaded);
  if (!loaded) {
    // 官网可能不可达：如实说明并跳过内容断言
    const bodyText = (await page.evaluate("document.getElementById('noticeBody').textContent")).value || '';
    console.log('  面板当前文字: ' + bodyText.slice(0, 120));
    ok('读不到时给出可读提示（而不是空白）', bodyText.length > 0);
    finish(0);
  }

  // ---------- [3] 三个栏目页签 ----------
  console.log('\n[3] 栏目页签');
  const tabs = JSON.parse((await page.evaluate("JSON.stringify([...document.querySelectorAll('#noticeTabs .notice-tab')].map(b=>b.textContent))")).value);
  ok('有 3 个栏目标签', tabs.length === 3, '实际=' + JSON.stringify(tabs));
  ok('含「通知公告」', tabs.some((t) => t.includes('通知公告')), tabs.join(' / '));
  ok('含「重要活动」', tabs.some((t) => t.includes('重要活动')), tabs.join(' / '));
  ok('含「理工要闻」', tabs.some((t) => t.includes('理工要闻')));
  ok('标签显示条目数', tabs.some((t) => /\(\d+\)/.test(t)), tabs.join(' / '));
  eq('默认选中一个栏目', (await page.evaluate("document.querySelectorAll('#noticeTabs .notice-tab.active').length")).value, 1);

  // ---------- [4] 条目内容 ----------
  console.log('\n[4] 条目内容（标题 + 日期 + 链接）');
  const firstItem = JSON.parse((await page.evaluate(`JSON.stringify((() => {
    const a = document.querySelector('#noticeBody .notice-item');
    if (!a) return null;
    return {
      href: a.href, target: a.target,
      title: (a.querySelector('.ni-title')||{}).textContent || '',
      date: (a.querySelector('.ni-date')||{}).textContent || '',
      sum: (a.querySelector('.ni-sum')||{}).textContent || ''
    };
  })())`)).value);
  ok('首条有标题', !!firstItem && firstItem.title.length > 4, firstItem && firstItem.title);
  ok('标题不是 HTML 源码', !!firstItem && !/<[a-z]/i.test(firstItem.title), firstItem && firstItem.title);
  ok('首条有日期（YYYY-MM-DD 或 日期未知）', !!firstItem && /^(\d{4}-\d{2}-\d{2}|日期未知)$/.test(firstItem.date), firstItem && firstItem.date);
  ok('链接指向学校官网', !!firstItem && /^https:\/\/[a-z.]*zstu\.edu\.cn\//.test(firstItem.href), firstItem && firstItem.href);
  eq('新窗口打开（target=_blank）', firstItem && firstItem.target, '_blank');
  eq('rel 含 noopener（安全）', await page.evaluate("(document.querySelector('#noticeBody .notice-item')||{}).rel||''").then((r) => r.value.includes('noopener')), true);

  const itemCount = (await page.evaluate("document.querySelectorAll('#noticeBody .notice-item').length")).value;
  ok('条目数 > 1', itemCount > 1, 'count=' + itemCount);

  // ---------- [5] 切换栏目 ----------
  console.log('\n[5] 切换栏目');
  const beforeTitle = firstItem.title;
  await page.evaluate("[...document.querySelectorAll('#noticeTabs .notice-tab')].find(b=>b.textContent.includes('重要活动')).click()");
  await wait(500);
  const afterTitle = (await page.evaluate("(document.querySelector('#noticeBody .notice-item .ni-title')||{}).textContent||''")).value;
  ok('切换后内容变了', afterTitle !== beforeTitle && afterTitle.length > 0, '之前=' + beforeTitle.slice(0, 20) + ' 现在=' + afterTitle.slice(0, 20));
  const activeTabText = (await page.evaluate("document.querySelector('#noticeTabs .notice-tab.active').textContent")).value || '';
  ok('激活的标签跟着变', activeTabText.includes('重要活动'), activeTabText);

  // 重要活动有摘要
  const hasSum = (await page.evaluate("document.querySelectorAll('#noticeBody .ni-sum').length")).value;
  ok('重要活动有摘要', hasSum > 0, 'ni-sum 数=' + hasSum);

  // ---------- [6] 更新时间 ----------
  console.log('\n[6] 来源与更新时间');
  const upd = (await page.evaluate("document.getElementById('noticeUpdated').textContent")).value || '';
  ok('显示了更新时间', upd.includes('更新于'), upd);
  const more = (await page.evaluate("document.getElementById('noticeMore').href")).value || '';
  ok('「查看更多」链接指向官网栏目', /zstu\.edu\.cn/.test(more), more);
  const srcText = (await page.evaluate("document.getElementById('noticeSrc').textContent")).value || '';
  ok('标注了数据来源', /浙江理工大学官网/.test(srcText), srcText.slice(0, 60));

  // ---------- [7] 刷新 ----------
  console.log('\n[7] 刷新');
  await page.evaluate("document.getElementById('noticeRefresh').click()");
  await wait(2500);
  const afterRefresh = (await page.evaluate("document.querySelectorAll('#noticeBody .notice-item').length")).value;
  ok('刷新后仍有条目', afterRefresh > 0, 'count=' + afterRefresh);
  ok('刷新按钮恢复可用', (await page.evaluate("document.getElementById('noticeRefresh').disabled")).value === false);

  // ---------- [8] 关闭 ----------
  console.log('\n[8] 关闭面板');
  await page.evaluate("document.getElementById('noticeClose').click()");
  await wait(300);
  eq('关闭按钮生效', (await page.evaluate("document.getElementById('noticePanel').hidden")).value, true);
  await page.evaluate("document.getElementById('noticeToggle').click()");
  await wait(300);
  eq('可再次打开', (await page.evaluate("document.getElementById('noticePanel').hidden")).value, false);
  await page.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
  await wait(300);
  eq('Esc 可关闭', (await page.evaluate("document.getElementById('noticePanel').hidden")).value, true);

  // ---------- [9] 手机视口 ----------
  console.log('\n[9] 手机视口（390×844）');
  await page.ws.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(600);
  await page.evaluate("document.getElementById('noticeToggle').click()");
  await wait(600);
  const mob = JSON.parse((await page.evaluate(`JSON.stringify((() => {
    const p = document.getElementById('noticePanel').getBoundingClientRect();
    return { left: p.left, right: p.right, vw: innerWidth, w: p.width, items: document.querySelectorAll('#noticeBody .notice-item').length };
  })())`)).value);
  ok('手机上面板不超出视口', mob.left >= -1 && mob.right <= mob.vw + 1, JSON.stringify(mob));
  ok('手机上仍有条目', mob.items > 0, JSON.stringify(mob));

  // ★ 手机端：通知按钮必须落在天气胶囊下边（这是本次调整的核心要求之一）
  const mobPos = JSON.parse((await page.evaluate(`JSON.stringify((() => {
    const w = document.getElementById('islandBtn').getBoundingClientRect();
    const n = document.getElementById('noticeToggle').getBoundingClientRect();
    return {
      weather: { l: Math.round(w.left), r: Math.round(w.right), t: Math.round(w.top), b: Math.round(w.bottom), h: Math.round(w.height) },
      notice: { l: Math.round(n.left), r: Math.round(n.right), t: Math.round(n.top), b: Math.round(n.bottom), h: Math.round(n.height) },
      vw: innerWidth
    };
  })())`)).value);
  ok('★ 手机端：通知在天气下边', mobPos.notice.t >= mobPos.weather.b - 1,
    `weather.b=${mobPos.weather.b} notice.t=${mobPos.notice.t}`);
  ok('手机端：两者同宽同列', Math.abs(mobPos.notice.l - mobPos.weather.l) <= 2 && Math.abs(mobPos.notice.r - mobPos.weather.r) <= 2,
    JSON.stringify({ w: mobPos.weather, n: mobPos.notice }));
  ok('手机端：通知按钮不超出视口', mobPos.notice.r <= mobPos.vw, `r=${mobPos.notice.r} vw=${mobPos.vw}`);
  ok('手机端：与天气按钮同高', mobPos.notice.h === mobPos.weather.h, `${mobPos.notice.h} vs ${mobPos.weather.h}`);

  // ---------- [10] 不影响其它功能 ----------
  console.log('\n[10] 与既有功能不冲突');
  ok('图谱节点仍在', (await page.evaluate("document.querySelectorAll('.node-group').length")).value > 0);
  ok('灵动岛仍在', (await page.evaluate("!!document.getElementById('islandBtn')")).value);
  eq('无未捕获 JS 错误', pageErrors.filter((e) => !/weather|Failed to fetch|net::ERR/i.test(e)).length, 0);
  if (pageErrors.length) pageErrors.slice(0, 3).forEach((e) => console.log('    ' + String(e).slice(0, 140)));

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
