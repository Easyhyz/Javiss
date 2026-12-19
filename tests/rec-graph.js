/**
 * 推荐课程在图谱上的体现 · 真实浏览器验证
 * 用法: node tests/rec-graph.js
 *
 * #21 需求："推荐先修课程体现到图谱中"
 * #22 需求："不要数字，根据推荐先修课程连接不同学期的课程"
 *
 * 这里验证推荐层确实被标到了图谱上，并且**不是**用序号：
 *   1. 推荐课程节点带 .rec-node 与金色虚线光环（.rec-halo）
 *   2. 不同学期的推荐课被一条金色路线（.rec-route）按学期先后串起来
 *   3. 图上没有推荐序号徽标，图例/详情/tooltip 里也没有"第 N 位"数字
 *   4. 图例里有「推荐路线」开关，点一下能整层关掉/打开
 *   5. 路线不压在非端点的节点圆、课程名标签上
 *   6. 切换学生（换一份推荐）时，路线跟着换；单学期全是推荐时没有跨学期线
 *   7. 面板里点推荐项 → 图谱滚动到该节点并高亮
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { requireBrowser } = require('./browser');
const { connectPage, findPageTarget } = require('./cdp');

const ROOT = path.resolve(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'apps/web/public/app.js'), 'utf-8');
const CSS = fs.readFileSync(path.join(ROOT, 'apps/web/public/styles.css'), 'utf-8');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ============ A. 静态：实现确实存在 ============
console.log('\n[A] 源码层：推荐路线已实现、序号已移除');
ok('有推荐节点标记（rec-node）', /rec-node/.test(APP) && /\.rec-node/.test(CSS));
ok('有金色光环（rec-halo）', /rec-halo/.test(APP) && /\.rec-halo\s*\{/.test(CSS));
ok('有推荐路线（rec-route）', /rec-route/.test(APP) && /\.rec-route\s*\{/.test(CSS));
ok('路线只连不同学期', /semester === b\.semester/.test(APP) || /a\.semester === b\.semester/.test(APP));
ok('推荐解锁边有专门样式（rec-unlock）', /rec-unlock/.test(APP) && /\.edge\.rec-unlock/.test(CSS));
ok('路线由前端按学生动态计算', /function computeRecRoutes/.test(APP));
ok('图例有推荐层开关', /rec-legend/.test(APP) && /推荐路线/.test(APP));
ok('推荐面板点击会滚动到节点', /scrollToNode\(node\)/.test(APP));
ok('推荐层可关闭（showOnGraph）', /showOnGraph/.test(APP));
ok('序号徽标已移除（无 rec-badge）', !/rec-badge/.test(APP) && !/\.rec-badge/.test(CSS));
ok('数字名次已移除（无"推荐第…位/名"）',
  !/推荐第\s*\$\{/.test(APP) && !/推荐第\s*[\d$]/.test(APP));
ok('金色不是状态色（#fbbf24 专属推荐）', /#fbbf24/.test(CSS) && !/STATE_COLORS[\s\S]{0,400}#fbbf24/.test(APP));

// ============ B. 浏览器 ============
(async () => {
  console.log('\n[B] 真实浏览器：推荐被画成跨学期路线');
  const PORT = 8797;
  const TMP = path.join(os.tmpdir(), `javiss-recgraph-${process.pid}`);
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });

  const server = spawn(process.execPath, [path.join(ROOT, 'apps/api/src/server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      JAVIS_USERS_DIR: path.join(TMP, 'users'),
      JAVIS_PLANS_PATH: path.join(TMP, 'plans.json'),
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let up = false;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) { up = true; break; } } catch {}
  }
  if (!up) { console.error('服务启动超时'); server.kill(); process.exit(1); }

  const browser = requireBrowser('rec-graph');
  const profile = path.join(TMP, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  const CDP_PORT = 9345;
  const chrome = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--window-size=1500,950',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    `http://127.0.0.1:${PORT}/`,
  ], { stdio: 'ignore' });

  try {
    const wsUrl = await findPageTarget(CDP_PORT, 25000);
    if (!wsUrl) { console.error('浏览器未就绪'); chrome.kill(); server.kill(); process.exit(1); }
    const page = await connectPage(wsUrl);
    await page.waitFor("document.querySelectorAll('.node-group').length>0", 25000);
    // 等推荐请求回来（推荐层依赖它；现在用光环判断，不再有徽标）
    await page.waitFor("document.querySelectorAll('.rec-halo').length>0", 15000);
    await sleep(800);

    const probe = JSON.parse((await page.evaluate(`JSON.stringify((function(){
      var routes = Array.prototype.map.call(document.querySelectorAll('.rec-route'), function(p){
        return {
          from: p.dataset.from,
          to: p.dataset.to,
          fromSem: p.dataset.fromSemester,
          toSem: p.dataset.toSemester
        };
      });
      var recNodes = Array.prototype.slice.call(document.querySelectorAll('.node-group.rec-node'));
      return {
        badgeCount: document.querySelectorAll('.rec-badge').length,
        badgeNumCount: document.querySelectorAll('.rec-badge-num').length,
        recNodeCount: recNodes.length,
        recNodeIds: recNodes.map(function(g){ return g.dataset.id; }),
        haloCount: document.querySelectorAll('.rec-halo').length,
        routeCount: routes.length,
        routes: routes,
        unlockEdges: document.querySelectorAll('.edge.rec-unlock').length,
        legendHasRec: !!document.querySelector('.legend-item.rec-legend'),
        legendRecText: (document.querySelector('.legend-item.rec-legend') || {}).textContent || '',
        legendRecOff: (document.querySelector('.legend-item.rec-legend') || {}).classList
          ? document.querySelector('.legend-item.rec-legend').classList.contains('off') : null,
        legendRecRouteGraphic: !!document.querySelector('.legend-item.rec-legend .legend-rec-route')
      };
    })())`)).value);

    ok('图谱上有推荐课程标记', probe.recNodeCount > 0, `count=${probe.recNodeCount}`);
    ok('推荐课有金色光环', probe.haloCount > 0, `halo=${probe.haloCount}`);
    eq('图上有推荐节点但没有序号徽标', probe.badgeCount, 0);
    eq('徽标数字层已移除', probe.badgeNumCount, 0);
    ok('推荐课解锁边仍被标成金色虚线', probe.unlockEdges > 0, `edges=${probe.unlockEdges}`);

    // 路线：必须跨学期、按学期升序、且首尾相接成链
    ok('默认学生（大三）有跨学期推荐路线', probe.routeCount > 0, `routes=${probe.routeCount}`);
    ok('每条路线都连接不同学期', probe.routes.every((r) => Number(r.fromSem) < Number(r.toSem)),
      JSON.stringify(probe.routes));
    const chain = probe.routes.every((r, i) => i === 0 || probe.routes[i - 1].to === r.from);
    ok('路线首尾相接成一条修读链', chain, JSON.stringify(probe.routes));
    ok('路线端点都在推荐课程里',
      probe.routes.every((r) => probe.recNodeIds.includes(r.from) && probe.recNodeIds.includes(r.to)),
      JSON.stringify(probe.routes));

    ok('图例里有"推荐路线"', probe.legendHasRec && probe.legendRecText.includes('推荐路线'),
      probe.legendRecText);
    ok('图例不再带数字', !/\d/.test(probe.legendRecText), probe.legendRecText);
    ok('图例图标是路线示意（线 + 环）', probe.legendRecRouteGraphic);
    ok('推荐层默认打开', probe.legendRecOff === false, String(probe.legendRecOff));

    // 路线避让：采样路径点，不应压在非端点的节点圆、课程名标签上
    const overlap = JSON.parse((await page.evaluate(`JSON.stringify((function(){
      function localPoint(path, len){
        var pt = path.getPointAtLength(len);
        var m = path.getScreenCTM();
        return { x: pt.x * m.a + pt.y * m.c + m.e, y: pt.x * m.b + pt.y * m.d + m.f };
      }
      var routes = Array.prototype.map.call(document.querySelectorAll('.rec-route'), function(p){
        var from = p.dataset.from, to = p.dataset.to;
        var ends = [from, to];
        var onNodes = [], onLabels = [];
        var total = p.getTotalLength();
        var nodeCircles = Array.prototype.map.call(document.querySelectorAll('.node-group'), function(g){
          var c = g.querySelector('.node-circle');
          if (!c) return null;
          var r = c.getBoundingClientRect();
          return { id: g.dataset.id, cx: r.x + r.width / 2, cy: r.y + r.height / 2, rr: r.width / 2 };
        }).filter(Boolean);
        var labels = Array.prototype.map.call(document.querySelectorAll('.node-label'), function(t){
          var r = t.getBoundingClientRect();
          return { text: t.textContent, x1: r.x, y1: r.y, x2: r.right, y2: r.bottom };
        });
        for (var i = 0; i <= 200; i++) {
          var pt = localPoint(p, total * i / 200);
          nodeCircles.forEach(function(c){
            if (ends.indexOf(c.id) !== -1) return;
            var d = Math.hypot(c.cx - pt.x, c.cy - pt.y);
            if (d < c.rr - 0.5) onNodes.push(ends.join('>') + ' x ' + c.id);
          });
          labels.forEach(function(l){
            if (pt.x > l.x1 + 1 && pt.x < l.x2 - 1 && pt.y > l.y1 + 1 && pt.y < l.y2 - 1) {
              onLabels.push(ends.join('>') + ' x ' + l.text);
            }
          });
        }
        return { onNodes: onNodes.slice(0, 4), onLabels: onLabels.slice(0, 4) };
      });
      function flat(k){ return routes.reduce(function(a, x){ return a.concat(x[k]); }, []); }
      return { onNodes: flat('onNodes'), onLabels: flat('onLabels') };
    })())`)).value);

    ok('推荐路线不穿过其它节点圆', overlap.onNodes.length === 0, JSON.stringify(overlap.onNodes));
    ok('推荐路线不压课程名标签', overlap.onLabels.length === 0, JSON.stringify(overlap.onLabels));

    // 推荐内容与接口一致
    const api = JSON.parse((await page.evaluate(
      "fetch('/api/students/demo-junior/recommendations',{cache:'no-store'}).then(r=>r.json()).then(j=>JSON.stringify({ids:j.items.map(x=>String(x.courseId)), sems:j.items.map(x=>x.semester)}))"
    )).value);
    eq('图谱上的推荐课程 = 接口返回的推荐课程', probe.recNodeIds.slice().sort(), api.ids.slice().sort());
    const distinctSems = [...new Set(api.sems)].sort((a, b) => a - b);
    eq('跨学期路线数 = 有推荐的学期数 - 1（每个学期一个锚点）',
      probe.routeCount, Math.max(0, distinctSems.length - 1));

    // 图例开关
    await page.evaluate("document.querySelector('.legend-item.rec-legend').click()");
    await sleep(500);
    const off = JSON.parse((await page.evaluate(`JSON.stringify({
      routes: document.querySelectorAll('.rec-route').length,
      recNodes: document.querySelectorAll('.node-group.rec-node').length,
      unlock: document.querySelectorAll('.edge.rec-unlock').length,
      legendOff: document.querySelector('.legend-item.rec-legend').classList.contains('off')
    })`)).value);
    eq('关掉推荐层后推荐路线消失', off.routes, 0);
    eq('关掉推荐层后金色解锁边消失', off.unlock, 0);
    eq('关掉推荐层后推荐节点标记消失', off.recNodes, 0);
    eq('图例项变为关闭态', off.legendOff, true);

    await page.evaluate("document.querySelector('.legend-item.rec-legend').click()");
    await sleep(500);
    const on = JSON.parse((await page.evaluate(`JSON.stringify({
      routes: document.querySelectorAll('.rec-route').length,
      recNodes: document.querySelectorAll('.node-group.rec-node').length
    })`)).value);
    ok('再点一下推荐层恢复', on.routes > 0 && on.recNodes > 0, JSON.stringify(on));

    // 切换学生 → 推荐与路线跟着换
    const before = probe.recNodeIds.slice().sort().join(',');
    await page.evaluate("window.__javis.loginDemo('demo_warning')");
    await page.waitFor("document.querySelectorAll('.rec-halo').length>0", 15000);
    await sleep(1200);
    const after = JSON.parse((await page.evaluate(`JSON.stringify((function(){
      var routes = Array.prototype.map.call(document.querySelectorAll('.rec-route'), function(p){
        return { from: p.dataset.from, to: p.dataset.to,
                 fromSem: p.dataset.fromSemester, toSem: p.dataset.toSemester };
      });
      return {
        ids: Array.prototype.map.call(document.querySelectorAll('.node-group.rec-node'), function(g){ return g.dataset.id; }),
        routes: routes,
        badges: document.querySelectorAll('.rec-badge').length,
        hasRankText: /推荐第/.test(document.body.textContent),
        legend: (document.querySelector('.legend-item.rec-legend') || {}).textContent || ''
      };
    })())`)).value);
    ok('换学生后图谱上的推荐跟着换', after.ids.slice().sort().join(',') !== before,
      `${before} → ${after.ids.slice().sort().join(',')}`);
    ok('换学生后路线也是跨学期的',
      after.routes.length > 0 && after.routes.every((r) => Number(r.fromSem) < Number(r.toSem)),
      JSON.stringify(after.routes));
    eq('换学生后仍没有序号徽标', after.badges, 0);
    ok('换学生后页面上没有"推荐第"字样', after.hasRankText === false);
    ok('图例文字没有数字', !/\d/.test(after.legend), after.legend);

    // 面板点推荐项 → 图谱滚到该节点 + 高亮
    await page.evaluate("document.getElementById('recToggle').click()");
    await sleep(900);
    const clickTarget = JSON.parse((await page.evaluate(`JSON.stringify((function(){
      var row = document.querySelector('#recList .rec-item');
      if (!row) return null;
      row.click();
      return { id: row.dataset.courseId };
    })())`)).value);
    await sleep(900);
    const focus = JSON.parse((await page.evaluate(`JSON.stringify((function(){
      var el = document.querySelector('.node-group[data-id="${clickTarget.id}"]');
      var sc = document.getElementById('canvasScroll');
      var n = el ? el.querySelector('.node-circle') : null;
      var r = n ? n.getBoundingClientRect() : null;
      var cr = sc.getBoundingClientRect();
      return {
        exists: !!el,
        hl: el ? el.classList.contains('hl') : null,
        detailOpen: !document.getElementById('detail').hidden,
        visibleInViewport: r ? (r.x + r.width > cr.x && r.x < cr.right && r.y + r.height > cr.y && r.y < cr.bottom) : null
      };
    })())`)).value);
    ok('点推荐项后该节点被高亮', focus.hl === true);
    ok('点推荐项后该节点滚入可视区', focus.visibleInViewport === true, JSON.stringify(focus));
    ok('点推荐项后打开了详情', focus.detailOpen === true);

    // 详情里只标"推荐课程"，不带数字
    const chip = (await page.evaluate("(document.querySelector('#detailMeta .rec-chip')||{}).textContent||''")).value;
    ok('详情面板里标出"推荐课程"', chip.includes('推荐课程'), chip);
    ok('详情推荐标签里没有数字', !/\d/.test(chip), chip);

    // 悬停推荐节点：tooltip 带推荐标记，但不带名次
    const tip = JSON.parse((await page.evaluate(`JSON.stringify((function(){
      var el = document.querySelector('.node-group.rec-node .node-circle');
      var r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, clientX: r.x + r.width/2, clientY: r.y + r.height/2 }));
      var t = document.getElementById('tooltip');
      return { text: t.textContent, shown: t.classList.contains('show') };
    })())`)).value);
    ok('悬停推荐课时 tooltip 标出"推荐课程"',
      tip.shown && tip.text.includes('推荐课程'), tip.text.slice(0, 120));
    ok('tooltip 里没有推荐名次', !/推荐第\s*\d+\s*位/.test(tip.text), tip.text.slice(0, 120));

    // 独生学期（大一全是第 2 学期推荐）：没有跨学期路线，但仍能看到推荐光环
    await page.evaluate("window.__javis.loginDemo('demo_freshman')");
    await page.waitFor("document.querySelectorAll('.rec-halo').length>0", 15000);
    await sleep(1200);
    const freshman = JSON.parse((await page.evaluate(`JSON.stringify({
      routes: document.querySelectorAll('.rec-route').length,
      recNodes: document.querySelectorAll('.node-group.rec-node').length,
      badges: document.querySelectorAll('.rec-badge').length
    })`)).value);
    ok('推荐全在同一学期时不画跨学期路线', freshman.routes === 0, JSON.stringify(freshman));
    ok('但仍标出推荐课程（光环）', freshman.recNodes > 0, JSON.stringify(freshman));
    eq('仍没有序号徽标', freshman.badges, 0);

    page.close();
  } catch (e) {
    fail++;
    failures.push('浏览器阶段异常：' + e.message);
    console.error(e);
  } finally {
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(300);
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  }

  console.log('\n' + '='.repeat(48));
  console.log(`通过 ${pass} / 失败 ${fail}`);
  if (fail) {
    console.log('\n失败项:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('全部通过 ✓');
  process.exit(0);
})();
