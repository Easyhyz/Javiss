/**
 * 图谱渲染层
 *
 * 设计要点：
 *  1. 坐标与颜色全部来自服务端（kg-core），前端只负责画。
 *     这样小程序 / H5 / 未来的端着色完全一致，不会出现分歧。
 *  2. 布局是"学期驱动"的固定坐标，不做力导向 —— 位置稳定，
 *     学生能形成肌肉记忆，且学期顺序可读。
 *  3. 三层降级：SVG 默认 / 简化 / 表格（此处保证 SVG 足够轻，
 *     110 节点远未触及性能边界）。
 */
(function () {
  'use strict';

  // ---------- 状态 ----------
  const state = {
    graph: null,
    stateLayer: null,
    gap: null,
    students: [],
    currentStudent: null,
    showLabels: true,
    showInferred: true,
    hiddenStates: new Set(),
    selectedId: null,
    colors: {},
  };

  const $ = (id) => document.getElementById(id);

  // ---------- 工具 ----------
  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== null && v !== undefined) el.setAttribute(k, v);
    }
    return el;
  }

  async function api(path) {
    // cache: 'no-store' —— 图谱数据本身不大（约 100KB），
    // 但一旦被浏览器缓存成旧坐标，页面就会停在旧布局上，
    // 所以这里明确不走缓存，每次都向服务要最新数据。
    const res = await fetch(path, { cache: 'no-store' });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `HTTP ${res.status}`);
    }
    return res.json();
  }

  // 当前服务的构建号（由服务端注入 meta）。
  // 用途：给图谱接口 URL 加 ?v=，让缓存键随构建变化。
  // 背景：图谱接口带 max-age=86400，浏览器在有效期内不会重新校验，
  // 只改 ETag 没用；必须换 URL 才能强制拿到新数据。
  function buildId() {
    const m = document.querySelector('meta[name="build-id"]');
    return m ? m.content : '0';
  }

  function showLoading(on) {
    $('loading').classList.toggle('show', on);
  }

  // ---------- 初始化 ----------
  async function init() {
    showLoading(true);
    try {
      const [graph, studentsResp] = await Promise.all([
        api(`/api/plans/zstu-2024-0809/graph?v=${encodeURIComponent(buildId())}`),
        api('/api/students'),
      ]);
      state.graph = graph;
      state.students = studentsResp.students;

      // 自检：新版图谱数据每个节点都应带 label（由服务端算好的标签位置）。
      // 如果拿到的数据缺 label，说明命中了旧缓存或连到了旧服务，
      // 此时直接告知用户，避免继续对着错位的旧图排查代码。
      if (graph.nodes && graph.nodes.length && !graph.nodes[0].label) {
        const warn = document.createElement('div');
        warn.className = 'stale-warning';
        warn.innerHTML =
          '检测到旧缓存数据（缺少标签信息）。请按 <b>Ctrl+F5</b> 强制刷新；' +
          '若仍无效，说明服务未重启 —— 请关闭旧的 start.bat 窗口后重新运行。';
        const app = document.getElementById('app');
        if (app) app.insertBefore(warn, app.firstChild);
      }

      // 填充身份选择器
      const sel = $('studentSelect');
      sel.innerHTML = '';
      for (const s of state.students) {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = `${s.label}（${s.subtitle}）`;
        sel.appendChild(opt);
      }
      // 默认选"大三在读"，最典型的使用者画像
      const defaultId =
        (state.students.find((s) => s.id === 'demo-junior') || state.students[0]).id;
      sel.value = defaultId;

      sel.addEventListener('change', () => loadStudent(sel.value));
      $('toggleLabels').addEventListener('click', toggleLabels);
      $('toggleEdges').addEventListener('click', toggleInferred);
      $('resetView').addEventListener('click', resetView);
      $('detailClose').addEventListener('click', closeDetail);
      $('gapClose').addEventListener('click', () => ($('gapPanel').hidden = true));

      // 按钮的初始视觉状态必须与 state 一致，
      // 否则用户看到"未激活"的按钮却已经是开着的，第一次点击会关掉它。
      syncToggleButtons();

      await loadStudent(defaultId);
    } catch (err) {
      $('loading').textContent = '加载失败：' + err.message;
      console.error(err);
    } finally {
      showLoading(false);
    }
  }

  // ---------- 加载某个学生 ----------
  async function loadStudent(studentId) {
    state.currentStudent = studentId;
    showLoading(true);
    try {
      const [stateResp, gapResp] = await Promise.all([
        api(`/api/students/${encodeURIComponent(studentId)}/state`),
        api(`/api/students/${encodeURIComponent(studentId)}/gap`),
      ]);
      state.stateLayer = stateResp;
      state.gap = gapResp.gap;
      state.colors = stateResp.colors;

      renderSummary();
      renderLegend();
      render();
      renderGap();
    } catch (err) {
      console.error(err);
    } finally {
      showLoading(false);
    }
  }

  // ---------- 顶部缺口总览 ----------
  function renderSummary() {
    const g = state.gap;
    if (!g) return;

    $('summaryPercent').textContent = g.percent + '%';
    $('earnedCredits').textContent = g.earnedTotal;
    $('requiredCredits').textContent = g.requiredTotal;
    $('failedCount').textContent = g.atRisk.filter((x) => x.kind === 'failed').length;
    $('gpaValue').textContent =
      state.stateLayer && state.stateLayer.summary.gpa != null
        ? state.stateLayer.summary.gpa.toFixed(2)
        : '--';

    // 进度环：周长 2πr = 2π*52 ≈ 326.7
    const C = 2 * Math.PI * 52;
    const ring = $('ringFg');
    ring.style.strokeDasharray = C;
    ring.style.strokeDashoffset = C * (1 - Math.min(1, g.percent / 100));
    ring.style.stroke = g.percent >= 80 ? '#059669' : g.percent >= 50 ? '#4F46E5' : '#F59E0B';

    // 模块进度条（必修口径）
    const wrap = $('moduleBars');
    wrap.innerHTML = '';
    for (const m of g.byModule) {
      const mod = (state.graph.modules || []).find((x) => x.key === m.module);
      const color = mod ? mod.color : '#94A3B8';
      const div = document.createElement('div');
      div.className = 'mod-bar';
      div.title = `${m.module}\n必修 ${m.earned}/${m.required} 学分（${m.percent}%）\n共 ${m.courseCount} 门课`;
      div.innerHTML = `
        <div class="mod-bar-top">
          <span class="mod-name">${esc(m.module)}</span>
          <span>${m.earned} / ${m.required}</span>
        </div>
        <div class="bar-track">
          <div class="bar-fill" style="width:${Math.min(100, m.percent)}%;background:${color}"></div>
        </div>`;
      wrap.appendChild(div);
    }

    // 课程组学分说明：这部分没有具体课程清单，无法自动核算完成度
    if (g.requirementCredits > 0) {
      const note = document.createElement('div');
      note.className = 'mod-bar';
      note.title = '课程组（英语拓展/体育/通识选修等）没有具体课程清单，需人工确认';
      note.innerHTML = `
        <div class="mod-bar-top">
          <span class="mod-name">课程组要求</span>
          <span>约 ${g.requirementCredits} 学分</span>
        </div>
        <div class="bar-track"><div class="bar-fill" style="width:0%;background:#CBD5E1"></div></div>`;
      wrap.appendChild(note);
    }
  }

  // ---------- 图例（可点击过滤） ----------
  function renderLegend() {
    const order = ['excellent', 'good', 'pass', 'ongoing', 'failed', 'unlearned'];
    const legend = $('legend');
    legend.innerHTML = '';
    for (const key of order) {
      const c = state.colors[key];
      if (!c) continue;
      const item = document.createElement('div');
      item.className = 'legend-item' + (state.hiddenStates.has(key) ? ' off' : '');
      item.dataset.state = key;
      item.innerHTML = `<span class="legend-dot" style="background:${c.fill}"></span>${esc(c.label)}`;
      item.addEventListener('click', () => {
        if (state.hiddenStates.has(key)) state.hiddenStates.delete(key);
        else state.hiddenStates.add(key);
        renderLegend();
        render();
      });
      legend.appendChild(item);
    }
    // 附加操作
    const gapItem = document.createElement('div');
    gapItem.className = 'legend-item';
    gapItem.innerHTML = `<span class="legend-dot" style="background:#4F46E5"></span>查看缺口清单`;
    gapItem.addEventListener('click', () => ($('gapPanel').hidden = false));
    legend.appendChild(gapItem);
  }

  // ---------- 主体渲染 ----------
  function render() {
    const svg = $('graph');
    const g = state.graph;
    const sl = state.stateLayer;
    if (!g) return;

    const W = g.canvas.width;
    const H = g.canvas.height;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.innerHTML = '';

    // defs：箭头 + 阴影
    const defs = svgEl('defs');
    defs.innerHTML = `
      <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5"
              markerWidth="5" markerHeight="5" orient="auto-start-reverse">
        <path d="M 0 0 L 10 5 L 0 10 z" fill="#CBD5E1"/>
      </marker>`;
    svg.appendChild(defs);

    // 1. 模块分带背景
    const lanesG = svgEl('g', { class: 'lanes' });
    (g.lanes || []).forEach((lane, i) => {
      lanesG.appendChild(
        svgEl('rect', {
          x: 0, y: lane.y,
          width: W, height: lane.height,
          class: 'lane-bg' + (i % 2 ? ' alt' : ''),
        })
      );
      lanesG.appendChild(
        svgEl('text', { x: 8, y: lane.y + 16, class: 'lane-label' })
      ).textContent = `${lane.module} · ${lane.totalCredits}学分`;
    });
    svg.appendChild(lanesG);

    // 2. 学期分隔线与标签
    const semG = svgEl('g', { class: 'semesters' });
    for (const tick of g.semesterTicks || []) {
      semG.appendChild(
        svgEl('line', {
          x1: tick.x - 60, y1: 30, x2: tick.x - 60, y2: H - 10,
          class: 'sem-line',
        })
      );
      const t = svgEl('text', { x: tick.x - 40, y: 20, class: 'sem-label' });
      t.textContent = tick.label;
      semG.appendChild(t);
    }
    svg.appendChild(semG);

    // 3. 节点状态映射
    const nodeStateMap = new Map();
    for (const n of g.nodes) {
      const rec = sl && sl.states[n.id];
      let st = 'unlearned';
      if (n.kind === 'requirement') {
        st = 'unlearned';
      } else if (rec) {
        st = rec.state;
      }
      nodeStateMap.set(n.id, st);
    }

    // 4. 边（先画，压在节点下方）
    const edgesG = svgEl('g', { class: 'edges' });
    const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
    for (const e of g.edges) {
      if (e.type !== 'PREREQ') continue;
      if (e.inferred && !state.showInferred) continue;
      const a = nodeById.get(e.from);
      const b = nodeById.get(e.to);
      if (!a || !b) continue;
      // 贝塞尔曲线，控制点带一点弧度避免直线重叠
      const mx = (a.x + b.x) / 2;
      const d = `M ${a.x} ${a.y} C ${mx} ${a.y}, ${mx} ${b.y}, ${b.x} ${b.y}`;
      const path = svgEl('path', {
        d,
        class: 'edge' + (e.inferred ? ' inferred' : ''),
        'marker-end': 'url(#arrow)',
      });
      path.dataset.from = e.from;
      path.dataset.to = e.to;
      path.dataset.type = e.type;
      edgesG.appendChild(path);
    }
    svg.appendChild(edgesG);

    // 5. 节点
    const nodesG = svgEl('g', { class: 'nodes' });
    const labelLayer = [];
    for (const n of g.nodes) {
      const st = nodeStateMap.get(n.id);
      if (state.hiddenStates.has(st)) continue;

      const c = state.colors[st] || state.colors.unlearned;
      const rec = sl && sl.states[n.id];
      const grp = svgEl('g', {
        class: 'node-group',
        'data-id': n.id,
        transform: `translate(${n.x},${n.y})`,
      });
      grp.dataset.state = st;

      if (n.kind === 'requirement') {
        // 课程组节点：六边形，与具体课程区分
        const r = n.r || 12;
        const pts = [];
        for (let i = 0; i < 6; i++) {
          const ang = (Math.PI / 3) * i - Math.PI / 2;
          pts.push(`${(r * Math.cos(ang)).toFixed(1)},${(r * Math.sin(ang)).toFixed(1)}`);
        }
        grp.appendChild(
          svgEl('polygon', {
            points: pts.join(' '),
            fill: '#F8FAFC',
            stroke: n.moduleColor || '#94A3B8',
            'stroke-width': 1.6,
            class: 'req-shape',
          })
        );
      } else {
        grp.appendChild(
          svgEl('circle', {
            r: n.r,
            fill: c.fill,
            stroke: c.stroke,
            'stroke-width': 1.5,
            class: 'node-circle',
          })
        );
        // 状态图标（非颜色冗余编码，照顾色弱）
        if (c.icon) {
          const ic = svgEl('text', { y: 3.5, class: 'node-icon', fill: c.text });
          ic.textContent = c.icon;
          grp.appendChild(ic);
        }
      }

      // 课程名标签：位置由服务端算好（全局避让），这里只负责画。
      // 标签不再绑在节点 <g> 里，而是放进独立的图层：
      // 这样标签不会被节点的 opacity/transform 影响，也便于统一控制显示。
      //
      // 兜底：若拿到的响应里没有 label 字段（例如浏览器缓存了旧版响应），
      // 就地算一个"节点正下方"的简单位置，而不是让标签直接消失。
      // 标签不见比位置不完美更难排查，也比块更影响可用性。
      const label = n.label || {
        text: truncate(n.name, 9),
        x: n.x,
        y: n.y + (n.r || 8) + 12,
        anchor: 'middle',
        leader: false,
      };
      labelLayer.push({ node: n, label, state: st });

      grp.addEventListener('mouseenter', (ev) => showTooltip(ev, n, st, rec));
      grp.addEventListener('mousemove', moveTooltip);
      grp.addEventListener('mouseleave', hideTooltip);
      grp.addEventListener('click', () => onNodeClick(n));

      nodesG.appendChild(grp);
    }
    svg.appendChild(nodesG);

    // 6. 标签层（在节点之上，避免被节点遮挡）
    if (state.showLabels) {
      const labelsG = svgEl('g', { class: 'labels' });
      for (const item of labelLayer) {
        const { node, label } = item;

        // 偏离正下方时画引线，让人看清标签属于哪个节点
        if (label.leader && label.leaderEnd) {
          labelsG.appendChild(
            svgEl('line', {
              x1: node.x,
              y1: node.y,
              x2: node.x + label.leaderEnd.x,
              y2: node.y + label.leaderEnd.y,
              class: 'label-leader',
            })
          );
        }

        const t = svgEl('text', {
          x: label.x,
          y: label.y + 3.5, // 垂直居中对齐
          'text-anchor': label.anchor,
          class: 'node-label',
          'data-for': node.id,
        });
        t.textContent = label.text;
        labelsG.appendChild(t);
      }
      svg.appendChild(labelsG);
    }

    applyHighlight();
  }

  // ---------- 交互 ----------
  function onNodeClick(node) {
    if (state.selectedId === node.id) {
      // 再次点击取消选中
      state.selectedId = null;
      closeDetail();
      applyHighlight();
      return;
    }
    state.selectedId = node.id;
    applyHighlight();
    openDetail(node);
  }

  /** 选中课程时，高亮其先修链 + 后继；其余变暗 */
  function applyHighlight() {
    const svg = $('graph');
    const sel = state.selectedId;
    if (!sel) {
      svg.querySelectorAll('.node-group').forEach((el) => el.classList.remove('dim', 'hl'));
      svg.querySelectorAll('.edge').forEach((el) => el.classList.remove('hl', 'dim'));
      svg.querySelectorAll('.node-label').forEach((el) => el.classList.remove('dim', 'hl'));
      svg.querySelectorAll('.label-leader').forEach((el) => el.classList.remove('dim'));
      return;
    }

    // 收集相关节点：自身 + 直接先修 + 直接后继
    const related = new Set([sel]);
    svg.querySelectorAll('.edge').forEach((el) => {
      if (el.dataset.from === sel) related.add(el.dataset.to);
      if (el.dataset.to === sel) related.add(el.dataset.from);
    });

    svg.querySelectorAll('.node-group').forEach((el) => {
      const id = el.dataset.id;
      el.classList.toggle('dim', !related.has(id));
      el.classList.toggle('hl', id === sel);
    });
    svg.querySelectorAll('.edge').forEach((el) => {
      const on = el.dataset.from === sel || el.dataset.to === sel;
      el.classList.toggle('hl', on);
      el.classList.toggle('dim', !on);
    });
    // 标签与引线跟随节点一起变暗，否则会出现"节点暗了标签还亮着"
    svg.querySelectorAll('.node-label').forEach((el) => {
      const id = el.dataset.for;
      el.classList.toggle('dim', !related.has(id));
      el.classList.toggle('hl', id === sel);
    });
    svg.querySelectorAll('.label-leader').forEach((el) => el.classList.add('dim'));
  }

  // ---------- 详情面板 ----------
  async function openDetail(node) {
    const panel = $('detail');
    panel.hidden = false;
    $('detailTitle').textContent = node.name;

    const c = state.colors[state.stateNodeState || 'unlearned'];
    const rec = state.stateLayer && state.stateLayer.states[node.id];
    const stColor = rec ? state.colors[rec.state] : state.colors.unlearned;

    // meta 标签
    const meta = $('detailMeta');
    meta.innerHTML = '';
    const chips = [];
    if (node.kind === 'course') {
      chips.push(`${node.credit} 学分`);
      if (node.semester) chips.push(`第${node.semester}学期`);
      if (node.nature) chips.push(node.nature);
      if (node.examType) chips.push(node.examType);
    } else {
      chips.push('课程组');
      if (node.requiredCount) chips.push(`需修 ${node.requiredCount} 门`);
    }
    chips.push(node.module);
    for (const t of chips) {
      const s = document.createElement('span');
      s.className = 'chip';
      s.textContent = t;
      meta.appendChild(s);
    }
    // 状态标签
    if (stColor) {
      const s = document.createElement('span');
      s.className = 'chip';
      s.style.background = stColor.fill;
      s.style.color = stColor.text;
      s.textContent = stColor.label;
      meta.appendChild(s);
    }

    // body
    const body = $('detailBody');
    body.innerHTML = '';

    if (rec) {
      const rows = [];
      if (rec.score != null) rows.push(['成绩', rec.score]);
      if (rec.gpa != null) rows.push(['绩点', rec.gpa.toFixed(1)]);
      if (rec.retake) rows.push(['备注', '重修通过']);
      for (const [k, v] of rows) {
        const d = document.createElement('div');
        d.className = 'detail-row';
        d.innerHTML = `<span class="k">${esc(k)}</span><span class="v">${esc(String(v))}</span>`;
        body.appendChild(d);
      }
    }

    // 先修关系
    const g = state.graph;
    const prereqs = g.edges
      .filter((e) => e.type === 'PREREQ' && e.to === node.id)
      .map((e) => g.nodes.find((n) => n.id === e.from))
      .filter(Boolean);
    const nexts = g.edges
      .filter((e) => e.type === 'PREREQ' && e.from === node.id)
      .map((e) => g.nodes.find((n) => n.id === e.to))
      .filter(Boolean);

    if (prereqs.length) {
      body.insertAdjacentHTML(
        'beforeend',
        `<div style="margin-top:10px"><strong>先修课程</strong><ul class="prereq-list">${prereqs
          .map((p) => `<li>${esc(p.name)}（${p.credit} 学分）</li>`)
          .join('')}</ul></div>`
      );
    }
    if (nexts.length) {
      body.insertAdjacentHTML(
        'beforeend',
        `<div style="margin-top:10px"><strong>学完可修</strong><ul class="prereq-list">${nexts
          .map((p) => `<li>${esc(p.name)}（${p.credit} 学分）</li>`)
          .join('')}</ul></div>`
      );
    }

    // 说明先修关系的覆盖范围：培养方案原文并未给出先修关系，
    // 现有边全部由命名规则推导（理论课 → 其课程设计）。
    // 不解释清楚，用户会以为"点开没东西 = 功能坏了"。
    if (!prereqs.length && !nexts.length) {
      body.insertAdjacentHTML(
        'beforeend',
        `<div class="hint-box">
          该课程在培养方案中未标注先修关系。
          <br><span class="hint-sub">注：本方案的先修关系由课程命名规则推导（如「机器学习」→「机器学习课程设计」），仅覆盖 10 条高置信度关系。</span>
         </div>`
      );
    }
    if (!rec && node.kind === 'course') {
      body.insertAdjacentHTML(
        'beforeend',
        `<div style="margin-top:10px;color:#64748B;font-size:12px">尚未修读</div>`
      );
    }
  }

  function closeDetail() {
    $('detail').hidden = true;
  }

  // ---------- 缺口面板 ----------
  function renderGap() {
    const g = state.gap;
    if (!g) return;
    const wrap = $('gapContent');
    wrap.innerHTML = '';

    // 1. 必修未完成
    const s1 = document.createElement('div');
    s1.className = 'gap-section';
    s1.innerHTML = `<h4>必修未完成（${g.mandatoryLeft.length} 门 / ${g.mandatoryLeftCredits} 学分）</h4>`;
    if (g.mandatoryLeft.length === 0) {
      s1.insertAdjacentHTML('beforeend', `<div class="empty">必修课已全部完成 ✓</div>`);
    } else {
      for (const c of g.mandatoryLeft.slice(0, 20)) {
        const row = document.createElement('div');
        row.className = 'gap-item';
        row.innerHTML = `
          <span class="gi-name">
            ${esc(c.name)}
            ${c.blocked ? '<span class="tag-blocked">先修未满足</span>' : ''}
          </span>
          <span class="gi-credit">${c.credit} 学分 · 第${c.semester || '-'}学期</span>`;
        row.style.cursor = 'pointer';
        row.addEventListener('click', () => {
          const node = state.graph.nodes.find((n) => n.id === c.id);
          if (node) {
            $('gapPanel').hidden = true;
            onNodeClick(node);
            scrollToNode(node);
          }
        });
        s1.appendChild(row);
      }
      if (g.mandatoryLeft.length > 20) {
        s1.insertAdjacentHTML(
          'beforeend',
          `<div class="gi-credit" style="padding-top:6px">… 还有 ${g.mandatoryLeft.length - 20} 门</div>`
        );
      }
    }
    wrap.appendChild(s1);

    // 2. 挂科风险
    if (g.atRisk.length) {
      const s2 = document.createElement('div');
      s2.className = 'gap-section';
      s2.innerHTML = `<h4>挂科待重修（${g.atRisk.length} 门）</h4>`;
      for (const c of g.atRisk) {
        const row = document.createElement('div');
        row.className = 'gap-item';
        row.innerHTML = `
          <span class="gi-name">${esc(c.name)}<span class="tag-failed">${c.score} 分</span></span>
          <span class="gi-credit">${c.credit} 学分</span>`;
        s2.appendChild(row);
      }
      wrap.appendChild(s2);
    }

    // 3. 被先修阻塞
    if (g.blockedCourses.length) {
      const s3 = document.createElement('div');
      s3.className = 'gap-section';
      s3.innerHTML = `<h4>被先修阻塞（${g.blockedCourses.length} 门）</h4>`;
      for (const b of g.blockedCourses.slice(0, 10)) {
        const row = document.createElement('div');
        row.className = 'gap-item';
        row.innerHTML = `
          <span class="gi-name">${esc(b.name)}<span class="tag-blocked">卡住</span></span>
          <span class="gi-credit">缺 ${b.unmetPrereq.length} 门先修</span>`;
        s3.appendChild(row);
      }
      wrap.appendChild(s3);
    }
  }

  // ---------- 视图操作 ----------
  /** 让按钮的 active 类始终反映真实 state */
  function syncToggleButtons() {
    $('toggleLabels').classList.toggle('active', state.showLabels);
    $('toggleEdges').classList.toggle('active', state.showInferred);
  }

  function toggleLabels() {
    state.showLabels = !state.showLabels;
    syncToggleButtons();
    render();
  }

  function toggleInferred() {
    state.showInferred = !state.showInferred;
    syncToggleButtons();
    render();
  }

  function resetView() {
    state.selectedId = null;
    state.hiddenStates.clear();
    state.showLabels = true;
    state.showInferred = true;
    syncToggleButtons();
    closeDetail();
    renderLegend();
    render();
    const sc = $('canvasScroll');
    sc.scrollTop = 0;
    sc.scrollLeft = 0;
  }

  function scrollToNode(node) {
    const sc = $('canvasScroll');
    if (!sc) return;
    const scaleX = $('graph').getBoundingClientRect().width / state.graph.canvas.width;
    sc.scrollTo({
      left: Math.max(0, node.x * scaleX - sc.clientWidth / 2),
      top: Math.max(0, node.y * scaleX - sc.clientHeight / 2),
      behavior: 'smooth',
    });
  }

  // ---------- Tooltip ----------
  function showTooltip(ev, node, stKey, rec) {
    const tip = $('tooltip');
    const c = state.colors[stKey] || state.colors.unlearned;
    let sub = '';
    if (node.kind === 'course') {
      sub = `${node.credit} 学分 · 第${node.semester || '-'}学期 · ${c.label}`;
      if (rec && rec.score != null) sub += ` · ${rec.score}分`;
    } else {
      sub = `课程组 · ${c.label}`;
    }
    tip.innerHTML = `<div class="tt-title">${esc(node.name)}</div><div class="tt-sub">${esc(sub)}</div>`;
    tip.classList.add('show');
    moveTooltip(ev);
  }

  function moveTooltip(ev) {
    const tip = $('tooltip');
    const wrap = document.querySelector('.canvas-wrap').getBoundingClientRect();
    let x = ev.clientX - wrap.left + 14;
    let y = ev.clientY - wrap.top + 14;
    if (x + tip.offsetWidth > wrap.width - 8) x = ev.clientX - wrap.left - tip.offsetWidth - 14;
    if (y + tip.offsetHeight > wrap.height - 8) y = ev.clientY - wrap.top - tip.offsetHeight - 14;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  function hideTooltip() {
    $('tooltip').classList.remove('show');
  }

  // ---------- 杂项 ----------
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[m]));
  }

  function truncate(s, n) {
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  document.addEventListener('DOMContentLoaded', init);
})();
