/**
 * 页面内自检脚本（由服务端在 ?selftest=1 时注入）
 *
 * 它让页面自己完成一轮交互，并把结果序列化进 #__selftest 节点。
 * 外部用 chrome --dump-dom 抓回来断言，从而验证"真实浏览器里
 * 渲染是否成功、切换身份是否真的改变颜色、点击是否打开详情"。
 *
 * #19 之后顶栏的"演示身份"下拉被删掉，看谁的数据由登录态决定，
 * 所以这里改用 __javis.loginDemo() 切换（走的是同一个 /api/login）。
 */
(async function () {
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  function snapshot(tag) {
    const nodes = Array.prototype.slice.call(document.querySelectorAll('.node-group'));
    const edges = Array.prototype.slice.call(document.querySelectorAll('.edge'));
    const colorCount = {};
    for (const g of nodes) {
      const c = g.querySelector('.node-circle');
      if (!c) continue;
      const fill = c.getAttribute('fill');
      colorCount[fill] = (colorCount[fill] || 0) + 1;
    }
    return {
      tag,
      nodeCount: nodes.length,
      edgeCount: edges.length,
      inferredEdges: edges.filter((e) => e.classList.contains('inferred')).length,
      colorCount,
      percent: document.getElementById('summaryPercent').textContent,
      earned: document.getElementById('earnedCredits').textContent,
      failed: document.getElementById('failedCount').textContent,
      gpa: document.getElementById('gpaValue').textContent,
      moduleBars: document.querySelectorAll('.mod-bar').length,
    };
  }

  try {
    // 等首屏
    for (let i = 0; i < 80; i++) {
      if (document.querySelectorAll('.node-group').length > 0) break;
      await sleep(150);
    }
    await sleep(700);

    // 记录一个有先修边的目标节点，供后续点击测试使用
    const edgeEl = document.querySelector('.edge');
    if (edgeEl) document.body.dataset.probeNode = edgeEl.dataset.to;

    const before = snapshot('junior');

    // 切到"大一新生"（#19：改用演示账号登录，不再有身份下拉）
    await window.__javis.loginDemo('demo_freshman');
    await sleep(2500);
    const afterFreshman = snapshot('freshman');

    // 切到"学业预警"
    await window.__javis.loginDemo('demo_warning');
    await sleep(2500);
    const afterWarning = snapshot('warning');

    // 点击一个「确实有先修边」的课程节点，验证高亮链路。
    // 注意不能随便取第一个节点：先修关系只覆盖 20/108 个节点，
    // 取到孤立节点会得到"无高亮"的假阴性。
    let detailOpened = false;
    let dimmedCount = 0;
    let highlightedEdges = 0;
    const targetId = document.body.dataset.probeNode || null;
    let clicked = null;
    if (targetId) {
      clicked = document.querySelector('.node-group[data-id="' + targetId + '"]');
    }
    if (!clicked) {
      // 回退：找一个在 .edge 里出现过的节点
      const edge = document.querySelector('.edge');
      if (edge) {
        clicked = document.querySelector('.node-group[data-id="' + edge.dataset.to + '"]');
      }
    }
    if (!clicked) clicked = document.querySelector('.node-group');

    if (clicked) {
      clicked.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await sleep(500);
      detailOpened = !document.getElementById('detail').hidden;
      dimmedCount = document.querySelectorAll('.node-group.dim').length;
      highlightedEdges = document.querySelectorAll('.edge.hl').length;
    }

    // 关闭详情
    document.getElementById('detailClose').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await sleep(200);
    const detailClosed = document.getElementById('detail').hidden;

    const result = {
      ok: true,
      before,
      afterFreshman,
      afterWarning,
      detailOpened,
      detailClosed,
      dimmedCount,
      highlightedEdges,
    };
    const el = document.createElement('div');
    el.id = '__selftest';
    el.textContent = JSON.stringify(result);
    document.body.appendChild(el);
    document.title = 'SELFTEST_READY';
  } catch (err) {
    const el = document.createElement('div');
    el.id = '__selftest';
    el.textContent = JSON.stringify({ ok: false, error: String(err && err.stack || err) });
    document.body.appendChild(el);
    document.title = 'SELFTEST_ERROR';
  }
})();
