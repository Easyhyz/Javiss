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

    // 画布缩放：zoom 是相对原始大小的倍数（1 = 100%）
    // 实现方式：保持 SVG 的 viewBox 不变，只改 width/height，
    // 这样节点坐标（逻辑单位）完全不用动，缩放只影响渲染尺寸。
    zoom: {
      value: 1,
      min: 0.4,
      max: 2.2,
      step: 0.12,
    },

    // 灵动岛：折叠态显示天气，展开后是日历 + 当日课程/校历 + 备忘
    island: {
      open: false,
      weather: null,
      weatherError: null,
      calendar: null,
      selectedDate: null, // 选中的日期（Y-MM-DD），默认今天
      memos: [],         // 选中日期的备忘
      day: null,         // 选中日期的详情（课程 + 校历事件 + 教学周）
    },

    // 选课计划：最多 3 个预案，学生可在图谱上预选选修课
    plan: {
      open: false,
      plans: [],        // 该学生的全部计划
      activeId: null,   // 当前激活的计划 id
      maxPlans: 3,
      rules: null,      // 选修规则元数据（分组信息 + 分类色）
      busy: false,      // 正在提交，避免重复点击
      error: null,      // 最近一次操作失败的原因
      hiddenCategories: new Set(), // 被隐藏的选修分类（点击图例切换）
    },

    // 先修课程推荐（规则引擎，可解释）
    rec: {
      open: false,
      data: null,
      loading: false,
      error: null,
      // 是否在图谱上标出推荐（金色光环 + 跨学期路线 + 解锁连线）；图例里可切换
      showOnGraph: true,
    },

    // 校园通知：学校官网的通知公告 / 重要活动（公开信息，与账户无关）
    notices: {
      open: false,
      loading: false,
      data: null,        // /api/notices 的响应
      activeKey: null,   // 当前选中的栏目（notice / activity / news）
      error: null,
    },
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

  /** 带 body 的请求（备忘的新增/删除） */
  async function apiSend(path, method, body) {
    const res = await fetch(path, {
      method,
      cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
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

  // ---------- 账户 / 登录 ----------
  // 设计：多账户是**附加**能力，不改动图谱与灵动岛的既有数据流。
  //   未登录：一切照旧（演示身份）。
  //   已登录：灵动岛与日历改用 /api/me/*，看到的是自己那份校历/课表/备忘。
  // 这样"登录"只影响与自己数据相关的部分，图谱与其它功能不受影响。
  const auth = {
    user: null,
    isAdmin: false,
    ready: false, // 身份是否已经问过服务端
  };

  // ---------- 演示学生 ↔ 登录账号 ----------
  // #19：三个演示学生（新生 / 大三 / 预警）各自就是一个登录账号。
  // 顶栏的"演示身份"下拉被删掉，当前看谁的数据由**登录态**决定：
  //   已登录 → 自己的数据（/api/me/*）
  //   未登录 → 大三在读的演示数据（/api/students/demo-junior/*）
  // 这样"登录后看到自己的数据"和"没登录也能看演示"同时成立。
  const DEMO_STUDENTS = ['demo-freshman', 'demo-junior', 'demo-warning'];
  const DEFAULT_DEMO = 'demo-junior';

  function authMsg(el, text, kind) {
    const node = $(el);
    if (!node) return;
    node.textContent = text || '';
    node.className = 'auth-msg' + (kind ? ' ' + kind : '');
  }

  /** 账号的展示名：演示学生优先显示画像名（大三在读），普通账号回退到账号名 */
  function userLabel(u) {
    if (!u) return '';
    return u.displayName || u.username;
  }

  /** 顶栏按钮：未登录显示"登录"，登录后显示"身份（角色）" */
  function renderUserBtn() {
    const btn = $('userBtn');
    if (!btn) return;
    if (auth.user) {
      const role = auth.user.role === 'admin' ? '管理员' : '游客';
      btn.textContent = `${userLabel(auth.user)}（${role}）`;
      btn.className = 'btn user-btn on' + (auth.isAdmin ? ' admin' : '');
      btn.title = `账号 ${auth.user.username} · 账号与数据管理`;
    } else {
      btn.textContent = '登录';
      btn.className = 'btn user-btn';
      btn.title = '登录 / 切换账号';
    }
  }

  /** 打开面板：已登录显示账户页，未登录显示登录页 */
  function openAuth() {
    $('authMask').hidden = false;
    $('authLogin').hidden = !!auth.user;
    $('authAccount').hidden = !auth.user;
    authMsg('authMsg', '');
    authMsg('authConvertMsg', '');
    authMsg('authAdminMsg', '');
    if (auth.user) {
      renderAccount();
    } else {
      setTimeout(() => { const u = $('authUser'); if (u) u.focus(); }, 0);
    }
  }

  function closeAuth() {
    $('authMask').hidden = true;
  }

  /** 渲染"我的账号"页 */
  async function renderAccount() {
    if (!auth.user) return;
    $('authWho').innerHTML = '';
    const nameEl = document.createElement('strong');
    // 演示学生显示画像名（大三在读），普通账号显示账号名
    nameEl.textContent = userLabel(auth.user);
    if (auth.user.displayName) {
      const acctEl = document.createElement('span');
      acctEl.className = 'auth-acct';
      acctEl.textContent = auth.user.username;
      $('authWho').appendChild(nameEl);
      $('authWho').appendChild(acctEl);
    } else {
      $('authWho').appendChild(nameEl);
    }
    const roleEl = document.createElement('span');
    roleEl.className = 'auth-role' + (auth.isAdmin ? ' admin' : '');
    roleEl.textContent = auth.user.role === 'admin' ? '管理员' : '游客';
    $('authWho').appendChild(roleEl);

    // 数据现状：以服务端为准，避免前端自己猜
    try {
      const me = await api('/api/me');
      const rows = [
        ['课表', me.hasOwnSchedule ? '已导入' : '尚未导入（可通过下方转换导入）'],
        ['校历', me.hasOwnCalendar ? '已设置' : '使用学校默认校历'],
        ['备忘录', `${me.memoCount} 条`],
        ['选课计划', `${me.planCount} 套`],
        ['培养方案', me.plan.isBlank ? '未设置' : `${me.plan.majorName}（${me.plan.nodeCount} 个节点）`],
      ];
      const box = $('authData');
      box.innerHTML = '';
      for (const [k, v] of rows) {
        const kd = document.createElement('div');
        kd.className = 'k';
        kd.textContent = k;
        const vd = document.createElement('div');
        vd.className = 'v' + (/未|尚未/.test(v) ? ' no' : '');
        vd.textContent = v;
        box.appendChild(kd);
        box.appendChild(vd);
      }
    } catch (err) {
      authMsg('authConvertMsg', '读取账号数据失败：' + err.message, 'err');
    }

    // 管理员：账号管理区
    $('authAdminSec').hidden = !auth.isAdmin;
    if (auth.isAdmin) await renderUsers();
  }

  /** 管理员：账号列表 */
  async function renderUsers() {
    let data;
    try {
      data = await api('/api/users');
    } catch (err) {
      authMsg('authAdminMsg', '读取账号列表失败：' + err.message, 'err');
      return;
    }
    const box = $('authUsers');
    box.innerHTML = '';
    for (const u of data.users) {
      const row = document.createElement('div');
      row.className = 'auth-user-row' + (u.username === auth.user.username ? ' me' : '');

      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = u.username + (u.username === auth.user.username ? '（我）' : '');
      row.appendChild(name);

      const role = document.createElement('span');
      role.className = 'auth-role' + (u.role === 'admin' ? ' admin' : '');
      role.textContent = u.role === 'admin' ? '管理员' : '游客';
      row.appendChild(role);

      const spacer = document.createElement('span');
      spacer.className = 'spacer';
      row.appendChild(spacer);

      // 改角色
      const roleBtn = document.createElement('button');
      roleBtn.className = 'btn sm';
      roleBtn.textContent = u.role === 'admin' ? '降为游客' : '升为管理员';
      roleBtn.addEventListener('click', async () => {
        try {
          await apiSend(`/api/users/${encodeURIComponent(u.username)}/role`, 'POST', {
            role: u.role === 'admin' ? 'guest' : 'admin',
          });
          authMsg('authAdminMsg', `已修改 ${u.username} 的角色`, 'ok');
          // 若改的是自己，身份变了要刷新顶栏
          if (u.username === auth.user.username) await refreshMe();
          await renderUsers();
        } catch (err) { authMsg('authAdminMsg', err.message, 'err'); }
      });
      row.appendChild(roleBtn);

      // 重置密码
      const pwBtn = document.createElement('button');
      pwBtn.className = 'btn sm';
      pwBtn.textContent = '改密码';
      pwBtn.addEventListener('click', async () => {
        const np = prompt(`把 ${u.username} 的密码改成：\n（只能用字母、数字、下划线）`);
        if (np === null) return;
        try {
          await apiSend(`/api/users/${encodeURIComponent(u.username)}/password`, 'POST', { password: np });
          authMsg('authAdminMsg', `已重置 ${u.username} 的密码（其旧登录已失效）`, 'ok');
        } catch (err) { authMsg('authAdminMsg', err.message, 'err'); }
      });
      row.appendChild(pwBtn);

      // 删除（不能删自己）
      if (u.username !== auth.user.username) {
        const delBtn = document.createElement('button');
        delBtn.className = 'btn sm danger';
        delBtn.textContent = '删除';
        delBtn.addEventListener('click', async () => {
          if (!confirm(`确定删除账号 ${u.username}？\n其课表/校历/备忘录/计划都会被一并删除，且不可恢复。`)) return;
          try {
            await apiSend(`/api/users/${encodeURIComponent(u.username)}`, 'DELETE');
            authMsg('authAdminMsg', `已删除 ${u.username}`, 'ok');
            await renderUsers();
          } catch (err) { authMsg('authAdminMsg', err.message, 'err'); }
        });
        row.appendChild(delBtn);
      }

      box.appendChild(row);
    }
  }

  /** 重新问一次身份（改角色/登录后调用） */
  async function refreshMe() {
    try {
      const me = await api('/api/me');
      auth.user = me.user;
      auth.isAdmin = !!me.isAdmin;
      auth.ready = true;
    } catch {
      auth.user = null;
      auth.isAdmin = false;
    }
    renderUserBtn();
    // 登录态变化会改变"看哪份数据"，因此刷新日历与当天详情。
    // 不传 year/month：让服务端回到"今天所在月"，避免带着上一个账号的月份。
    await reclaimCalendar();
  }

  /**
   * 换了账号（或登出）后重新取日历。
   * 刻意清空 selectedDate 与缓存：否则会残留上一个账号选中的日期，
   * 表现为"登录后仍停在上一个人的那天"。
   */
  async function reclaimCalendar() {
    if (typeof loadCalendar !== 'function') return;
    state.island.selectedDate = null;
    state.island.memos = [];
    state.island.day = null;
    try { await loadCalendar(); } catch { /* 日历是附加信息，失败不影响主流程 */ }
  }

  /** 登录 / 注册两种模式共用一个面板 */
  let authMode = 'login'; // 'login' | 'register'

  function setAuthMode(mode) {
    authMode = mode === 'register' ? 'register' : 'login';
    const isReg = authMode === 'register';
    $('tabLogin').classList.toggle('active', !isReg);
    $('tabRegister').classList.toggle('active', isReg);
    $('authTitle').textContent = isReg ? '注册新账号' : '登录';
    $('authSubmit').textContent = isReg ? '注册并登录' : '登录';
    $('authPass2Field').hidden = !isReg;
    $('authPass').setAttribute('autocomplete', isReg ? 'new-password' : 'current-password');
    // 演示学生快捷登录只在登录模式显示；注册模式下一律不出现（避免误以为"注册成演示账号"）
    const demoBox = $('demoLogin');
    if (demoBox) demoBox.hidden = isReg;
    $('authFoot').innerHTML = isReg
      ? '新账号为<strong>游客</strong>：课表、备忘录、培养方案初始为空，' +
        '校历为学校默认校历，可自行上传转换。<br>' +
        '权限更高的账号需要管理员在「账号管理」里创建。'
      : '没有账号？点上面的「注册新账号」自己建一个（新账号为游客）。';
    authMsg('authMsg', '');
    // 切到注册时清掉确认框，避免残留上一次输入
    if (isReg) $('authPass2').value = '';
  }

  /** 真正提交登录（供表单与演示学生快捷登录共用） */
  async function loginAs(username, password) {
    authMsg('authMsg', '登录中…');
    try {
      await apiSend('/api/login', 'POST', { username, password });
      $('authPass').value = '';
      await refreshMe();
      authMsg('authMsg', '');
      $('authLogin').hidden = true;
      $('authAccount').hidden = false;
      await renderAccount();
      // 登录后看的是"这个学生自己的数据"，图谱着色 / 缺口 / 计划 / 推荐都要重取
      await reloadStudentData();
      return true;
    } catch (err) {
      authMsg('authMsg', err.message, 'err');
      return false;
    }
  }

  /** 登录 */
  async function doLogin() {
    const username = ($('authUser').value || '').trim();
    const password = $('authPass').value || '';
    if (!username || !password) {
      authMsg('authMsg', '账号和密码都不能为空', 'err');
      return;
    }
    await loginAs(username, password);
  }

  /** 注册（成功后自动登录） */
  async function doRegister() {
    const username = ($('authUser').value || '').trim();
    const password = $('authPass').value || '';
    const password2 = $('authPass2').value || '';
    if (!username || !password) {
      authMsg('authMsg', '账号和密码都不能为空', 'err');
      return;
    }
    if (password !== password2) {
      authMsg('authMsg', '两次输入的密码不一致', 'err');
      return;
    }
    authMsg('authMsg', '注册中…');
    try {
      await apiSend('/api/register', 'POST', { username, password });
      $('authPass').value = '';
      $('authPass2').value = '';
      await refreshMe();
      $('authLogin').hidden = true;
      $('authAccount').hidden = false;
      await renderAccount();
      authMsg('authConvertMsg', '注册成功，已自动登录。可在此上传自己的校历与课表。', 'ok');
      // 新账号是空白画像（无成绩/无计划），图谱与推荐要跟着换成"我自己"的
      await reloadStudentData();
    } catch (err) {
      authMsg('authMsg', err.message, 'err');
    }
  }

  /** 面板上的主按钮：按当前模式分发 */
  function submitAuth() {
    if (authMode === 'register') return doRegister();
    return doLogin();
  }

  /** 登出 */
  async function doLogout() {
    try {
      await apiSend('/api/logout', 'POST', {});
    } catch { /* 即便失败也继续清本地状态 */ }
    auth.user = null;
    auth.isAdmin = false;
    renderUserBtn();
    closeAuth();
    await reclaimCalendar();
    // 回到未登录 → 图谱回到演示学生（大三在读）那份数据
    await reloadStudentData();
  }

  /** 把校历/课表 JSON 交给转换 API 并写入自己 */
  async function convertAndSave(kind) {
    const who = auth.user.username;
    const raw = ($('authJson').value || '').trim();
    if (!raw) {
      authMsg('authConvertMsg', '请先把 JSON 粘贴到下面的文本框', 'err');
      return;
    }
    authMsg('authConvertMsg', '正在转换…');
    try {
      const res = await fetch(`/api/convert/${kind}/${encodeURIComponent(who)}`, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: raw,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 关键：转换失败时服务端**不会**写入，把原因如实告诉用户
        const detail = (data.warnings || []).slice(0, 5).join('；');
        authMsg('authConvertMsg', `转换未通过：${data.error || detail || 'HTTP ' + res.status}`, 'err');
        return;
      }
      const kindName = kind === 'calendar' ? '校历' : '课表';
      let extra = '';
      if (kind === 'calendar') extra = `（${data.detected.weekCount} 个教学周）`;
      else extra = `（${data.detected.courseCount} 门课 / ${data.detected.sessionCount} 次课）`;
      const warns = (data.warnings || []).length ? `，${data.warnings.length} 条提示` : '';
      authMsg('authConvertMsg', `${kindName}已导入 ${extra}${warns}`, 'ok');
      if ((data.warnings || []).length) console.warn('[convert] warnings:', data.warnings);
      await renderAccount();
      // 校历/课表变了，日历与当天详情要重新拉，否则界面还是旧数据
      await reclaimCalendar();
    } catch (err) {
      authMsg('authConvertMsg', '请求失败：' + err.message, 'err');
    }
  }

  /** 下载模板（存成 JSON 文件，管理员照着填或改） */
  async function downloadTemplates() {
    try {
      const t = await api('/api/convert/templates');
      const blob = new Blob([JSON.stringify(t.templates, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'javiss-templates.json';
      a.click();
      URL.revokeObjectURL(a.href);
      authMsg('authConvertMsg', '模板已下载：calendar（校历）与 schedule（课表）各一份', 'ok');
    } catch (err) {
      authMsg('authConvertMsg', '取模板失败：' + err.message, 'err');
    }
  }

  function initAuth() {
    $('userBtn').addEventListener('click', openAuth);
    $('authClose').addEventListener('click', closeAuth);
    // 点遮罩空白处关闭（点面板内部不关）
    $('authMask').addEventListener('click', (ev) => { if (ev.target === $('authMask')) closeAuth(); });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !$('authMask').hidden) closeAuth();
    });
    $('authSubmit').addEventListener('click', submitAuth);
    $('tabLogin').addEventListener('click', () => setAuthMode('login'));
    $('tabRegister').addEventListener('click', () => setAuthMode('register'));
    // 回车直接提交（注册模式下三格都支持）
    for (const id of ['authUser', 'authPass', 'authPass2']) {
      $(id).addEventListener('keydown', (ev) => { if (ev.key === 'Enter') submitAuth(); });
    }
    setAuthMode('login');
    // 演示学生快捷登录：点一下，账号=密码，直接进这个学生的数据
    const demoBox = $('demoLogin');
    if (demoBox) {
      for (const b of demoBox.querySelectorAll('.demo-login-btn')) {
        b.addEventListener('click', async () => {
          const acct = b.dataset.account;
          if (!acct) return;
          authMsg('authMsg', '登录中…');
          await loginAs(acct, acct);
        });
      }
    }
    $('authLogout').addEventListener('click', doLogout);
    $('authChangeCal').addEventListener('click', () => convertAndSave('calendar'));
    $('authChangeSched').addEventListener('click', () => convertAndSave('schedule'));
    $('authTemplates').addEventListener('click', downloadTemplates);
    $('newUserBtn').addEventListener('click', async () => {
      const username = ($('newUserName').value || '').trim();
      const password = $('newUserPass').value || '';
      const role = $('newUserRole').value;
      if (!username || !password) {
        authMsg('authAdminMsg', '新账号的账号和密码都不能为空', 'err');
        return;
      }
      try {
        await apiSend('/api/users', 'POST', { username, password, role });
        $('newUserName').value = '';
        $('newUserPass').value = '';
        authMsg('authAdminMsg', `已新建账号 ${username}`, 'ok');
        await renderUsers();
      } catch (err) { authMsg('authAdminMsg', err.message, 'err'); }
    });
  }
  // ---------- 初始化 ----------
  async function init() {
    showLoading(true);
    try {
      // 账户先就位：它决定后面日历/备忘读"自己那份"还是"演示数据"。
      // 失败也不阻断页面（未登录时接口本来就会返回 user:null）。
      initAuth();
      await refreshMe();

      const [graph, studentsResp] = await Promise.all([
        api(`/api/plans/zstu-2024-0809/graph?v=${encodeURIComponent(buildId())}`),
        // 演示身份列表仍然要取：未登录时页面展示的就是"大三在读"的演示数据，
        // 登录界面上的三个演示学生也是从同一份数据里来的（id 一致）。
        // 后端 /api/students 保持不变，方便旧脚本与截图工具继续使用。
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

      $('recToggle').addEventListener('click', toggleRecPanel);
      $('recClose').addEventListener('click', () => {
        state.rec.open = false;
        renderRecPanel();
      });
      $('toggleLabels').addEventListener('click', toggleLabels);
      $('toggleEdges').addEventListener('click', toggleInferred);
      $('resetView').addEventListener('click', resetView);
      $('detailClose').addEventListener('click', closeDetail);
      $('gapClose').addEventListener('click', () => ($('gapPanel').hidden = true));

      // 选课计划侧栏
      $('planToggle').addEventListener('click', togglePlanPanel);
      $('planClose').addEventListener('click', () => {
        state.plan.open = false;
        renderPlanPanel();
      });
      $('planNew').addEventListener('click', createPlan);
      $('planDup').addEventListener('click', duplicatePlan);
      $('planRename').addEventListener('click', renamePlan);
      $('planDel').addEventListener('click', deletePlan);
      $('planClear').addEventListener('click', clearPlan);

      // 按钮的初始视觉状态必须与 state 一致，
      // 否则用户看到"未激活"的按钮却已经是开着的，第一次点击会关掉它。
      syncToggleButtons();

      // 左键拖动平移画布（仅动画后绑一次，避免重复监听）
      initCanvasDrag();

      // 缩放：按钮 + Ctrl/⌘+滚轮 + 手机双指捏合
      initCanvasZoom();
      updateZoomLabel();

      // 学分栏折叠（手机上默认折叠，把首屏让给图谱）
      initSummaryCollapse();

      // 校园通知：只绑按钮，不主动拉官网数据（点开才拉，避免首屏多打一次官网）
      initNotices();

      // 选修规则与图谱并行加载：规则只影响同心圆与选课校验，
      // 单独失败也不该阻断图谱显示。
      await loadElectiveRules();

      // 灵动岛与图谱互不依赖：天气失败也不该影响图谱加载，
      // 所以这里并行发起、单独捕获，不放进上面的 Promise.all。
      initIsland();

      // #19：不再有"切换演示身份"下拉 —— 看谁的数据由登录态决定。
      //   未登录 → 大三在读（demo-junior）演示数据
      //   已登录 → 自己的数据（/api/me/*）
      await reloadStudentData();
    } catch (err) {
      $('loading').textContent = '加载失败：' + err.message;
      console.error(err);
    } finally {
      showLoading(false);
    }
  }

  /**
   * 当前用于取数/写计划的标识。
   *   已登录 → 账号名（数据来自 /api/me/*，服务端按会话识别"我"）
   *   未登录 → 演示身份 id（默认大三在读，数据来自 /api/students/<id>/*）
   * 两套响应字段结构一致，所以下游渲染代码不用分叉。
   */
  function currentStudentId() {
    return auth.user ? auth.user.username : DEFAULT_DEMO;
  }

  /** 按登录态重取：状态层 + 缺口 + 计划 + 推荐，并重绘 */
  async function reloadStudentData() {
    showLoading(true);
    try {
      const sid = currentStudentId();
      state.currentStudent = sid;

      const stateResp = auth.user
        ? await api('/api/me/state')
        : await api(`/api/students/${encodeURIComponent(sid)}/state`);
      const gapResp = auth.user
        ? await api('/api/me/gap')
        : await api(`/api/students/${encodeURIComponent(sid)}/gap`);

      state.stateLayer = stateResp;
      state.gap = gapResp.gap;
      state.colors = stateResp.colors;

      // 数据来源角标：
      //   未登录 / 演示学生账号 → 模拟数据，保留"演示数据"角标（诚实标注）
      //   自助注册的普通账号   → 是学生自己录的数据，不再打"演示"标签
      const badge = $('demoBadge');
      if (badge) {
        const isDemoData = !auth.user || !!auth.user.studentId;
        badge.hidden = !isDemoData;
        badge.textContent = '演示数据';
      }

      await loadPlans(sid);

      renderSummary();
      renderLegend();
      render();
      renderGap();
      await loadRecommendations();
    } catch (err) {
      console.error(err);
    } finally {
      showLoading(false);
    }
  }

  // ---------- 顶部缺口总览 ----------
  /** 折叠摘要条上的文字：折叠后仍能看到关键进度 */
  function updateSummaryBrief() {
    const el = $('summaryBrief');
    if (!el) return;
    const g = state.gap;
    if (!g) { el.textContent = '--'; return; }
    const failed = g.atRisk.filter((x) => x.kind === 'failed').length;
    el.textContent = `${g.percent}% · 已修 ${g.earnedTotal}/${g.requiredTotal} 学分` +
      (failed ? ` · 挂科 ${failed} 门` : '');
  }

  /**
   * 学分栏折叠/展开。
   * 为什么由 JS 控制而不是纯 CSS：折叠状态需要记住（localStorage），
   * 否则每次进页面都要重新收一次；窄屏用户主要在手机上看。
   */
  function setSummaryCollapsed(collapsed, opts = {}) {
    const sec = $('summary');
    if (!sec) return;
    sec.classList.toggle('summary-collapsed', !!collapsed);
    const head = $('summaryHead');
    if (head) head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    const btn = $('summaryToggle');
    if (btn) btn.textContent = collapsed ? '展开' : '收起';
    // 折叠改变可视高度；SVG 尺寸在 render() 里设置，故折叠后重画一次，
    // 让画布铺满新腾出来的空间（否则底部会留一块空白）。
    if (opts.remeasure !== false && state.graph) {
      requestAnimationFrame(() => { try { render(); } catch { /* 图谱未就绪 */ } });
    }
    try { localStorage.setItem('javiss.summaryCollapsed', collapsed ? '1' : '0'); } catch { /* 隐私模式忽略 */ }
  }

  function initSummaryCollapse() {
    // 恢复上次的选择；没有记录时，窄屏默认折叠（首屏让给图谱）
    let saved = null;
    try { saved = localStorage.getItem('javiss.summaryCollapsed'); } catch { /* ignore */ }
    const narrow = window.matchMedia('(max-width: 768px)').matches;
    const collapsed = saved === null ? narrow : saved === '1';
    setSummaryCollapsed(collapsed, { remeasure: false });

    const toggle = (ev) => {
      if (ev) ev.stopPropagation();
      setSummaryCollapsed(!$('summary').classList.contains('summary-collapsed'));
    };
    const head = $('summaryHead');
    if (head) {
      head.addEventListener('click', toggle);
      // 键盘可达（role=button 就要能用回车/空格触发）
      head.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(ev); }
      });
    }
  }

  /**
   * 数字滚动：把统计值从"上一次显示的值"平滑过渡到新值。
   *
   * 为什么要动：一次性跳变会让人看不出"数字变了"，滚动能把变化方向
   * （涨了/掉了）表达出来。用 rAF 而不是 setInterval，掉帧时也不漂移。
   *
   * 注意：最终值一定会在结束时写回，即使动画被打断/系统开启"减少动态效果"，
   * 也不会停在中间数字上（测试依赖最终文本）。
   */
  function animateNumber(el, to, opts = {}) {
    if (!el) return;
    const suffix = opts.suffix || '';
    const decimals = opts.decimals || 0;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = Number(el.dataset.numValue);
    const target = Number(to);

    if (!Number.isFinite(target) || reduce) {
      el.textContent = (Number.isFinite(target) ? target.toFixed(decimals) : String(to)) + suffix;
      el.dataset.numValue = Number.isFinite(target) ? String(target) : '';
      return;
    }

    // 首次渲染（还没有旧值）也从 0 滚上来 —— 用户要的"完成度动起来"
    const startFrom = Number.isFinite(from) ? from : 0;
    el.dataset.numValue = String(target);
    if (startFrom === target) {
      el.textContent = target.toFixed(decimals) + suffix;
      return;
    }
    bump(el);

    const start = performance.now();
    const dur = 480;
    const tick = (now) => {
      const t = Math.min(1, (now - start) / dur);
      // easeOutCubic：先快后慢，数字停下来时更"稳"
      const eased = 1 - Math.pow(1 - t, 3);
      const v = startFrom + (target - startFrom) * eased;
      el.textContent = v.toFixed(decimals) + suffix;
      if (t < 1) requestAnimationFrame(tick);
      else el.textContent = target.toFixed(decimals) + suffix;
    };
    requestAnimationFrame(tick);
  }

  /** 数字变化的轻微弹一下（不改变文本，只做视觉强调） */
  function bump(el) {
    if (!el || !el.classList) return;
    el.classList.remove('bump');
    // 强制重排后再加类，连续变化时动画才会重新触发
    void el.offsetWidth;
    el.classList.add('bump');
    setTimeout(() => el.classList.remove('bump'), 520);
  }

  function renderSummary() {
    const g = state.gap;
    if (!g) return;

    const showGpa = state.stateLayer && state.stateLayer.summary.gpa != null;
    animateNumber($('summaryPercent'), g.percent, { suffix: '%' });
    animateNumber($('earnedCredits'), g.earnedTotal, { decimals: Number.isInteger(g.earnedTotal) ? 0 : 2 });
    animateNumber($('requiredCredits'), g.requiredTotal, { decimals: Number.isInteger(g.requiredTotal) ? 0 : 2 });
    animateNumber($('failedCount'), g.atRisk.filter((x) => x.kind === 'failed').length);
    if (showGpa) {
      animateNumber($('gpaValue'), state.stateLayer.summary.gpa, { decimals: 2 });
    } else {
      $('gpaValue').textContent = '--';
      $('gpaValue').dataset.numValue = '';
    }

    // 完成度液面球：去掉圆环后仍保留液面，水位按完成度在球内升降。
    // 0% 时水面连同波峰沉到球底以下（看不见），100% 时升到球顶。
    // 水波本身由 CSS 循环，这里只写水位；减少动态效果时 transition 会被压成瞬时。
    const level = $('liquidLevel');
    if (level) {
      const pct = Math.max(0, Math.min(100, g.percent));
      level.style.transform = `translateY(${(120 - pct * 1.085).toFixed(2)}px)`;
    }

    // 模块进度条（必修口径）
    const wrap = $('moduleBars');
    wrap.innerHTML = '';
    for (const m of g.byModule) {
      const mod = (state.graph.modules || []).find((x) => x.key === m.module);
      const color = mod ? mod.color : '#94A3B8';
      const div = document.createElement('div');
      div.className = 'mod-bar';
      div.title = `${m.module}\n必修 ${m.earned}/${m.required} 学分（${m.percent}%）\n共 ${m.courseCount} 门课`;
      const pct = Math.min(100, m.percent);
      div.innerHTML = `
        <div class="mod-bar-top">
          <span class="mod-name">${esc(m.module)}</span>
          <span>${m.earned} / ${m.required}</span>
        </div>
        <div class="bar-track">
          <div class="bar-fill grow" style="--w:${pct}%;width:${pct}%;background:${color}"></div>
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
        <div class="bar-track"><div class="bar-fill" style="width:0%;background:#2b628e"></div></div>`;
      wrap.appendChild(note);
    }

    // 折叠条上的摘要也要跟着刷新，否则收起后显示的还是旧数字
    updateSummaryBrief();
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
    // #22：推荐层开关（默认开）。金色路线 = 按学期串联的推荐课程，与状态色不冲突。
    const recItem = document.createElement('div');
    recItem.className = 'legend-item rec-legend' + (state.rec.showOnGraph ? '' : ' off');
    recItem.dataset.legend = 'rec';
    recItem.title = '按学期串联推荐课程（金色路线）；关闭后隐藏推荐课程标记';
    recItem.innerHTML =
      `<span class="legend-rec-route"><span class="legend-rec-line"></span>` +
      `<span class="legend-rec-ring"></span></span>推荐路线`;
    recItem.addEventListener('click', () => {
      state.rec.showOnGraph = !state.rec.showOnGraph;
      renderLegend();
      render();
    });
    legend.appendChild(recItem);

    // 附加操作
    const gapItem = document.createElement('div');
    gapItem.className = 'legend-item';
    gapItem.innerHTML = `<span class="legend-dot" style="background:#0558A5"></span>查看缺口清单`;
    gapItem.addEventListener('click', () => ($('gapPanel').hidden = false));
    legend.appendChild(gapItem);
  }

  // ---------- 推荐课程在图谱上的标注 ----------
  // #22：按用户反馈去掉序号（原本右上角的金色"第 N 名"徽标、图例里的数字），
  // 改为把推荐课程按学期串成一条金色「修读路线」：
  //   · 只连接不同学期的推荐课，箭头指向更晚的学期；
  //   · 同一学期有多门推荐课时，取一门非选修课作为该学期的路线锚点
  //     （选修课在下方聚类区，连过去会横穿全图），其余推荐课仍用金色光环标记；
  //   · 路线是"推荐顺序 + 学期先后"的建议，不是教务层面的硬性先修关系。
  //
  // 路线由前端按当前学生动态计算：推荐是"按人变化"的，写不进服务端的静态图。
  // 避让策略与标签同思路 —— 生成若干候选弧线（横向、左右弓形、上下绕行、
  // 学期分隔线旁的竖向通道），按"碰撞采样点 → 曲线长度"选最干净的一条。
  let recRouteCache = { graph: null, ids: '', routes: [] };

  /** 当前推荐列表（未加载/被关掉时返回空数组） */
  function recommendationItems() {
    if (!state.rec.showOnGraph) return [];
    const data = state.rec.data;
    return data && Array.isArray(data.items) ? data.items : [];
  }

  /** 某门课的推荐条目，没有则返回 null（不再暴露名次） */
  function recommendationFor(courseId) {
    const data = state.rec.data;
    const items = data && Array.isArray(data.items) ? data.items : [];
    return items.find((it) => String(it.courseId) === String(courseId)) || null;
  }

  /** 每学期选一门推荐课作为路线锚点，返回按学期升序的节点数组 */
  function recRouteAnchors(g, recItems) {
    const byId = new Map((g.nodes || []).map((n) => [String(n.id), n]));
    const groups = new Map();
    recItems.forEach((it, idx) => {
      const n = byId.get(String(it.courseId));
      if (!n || n.kind !== 'course' || !n.semester) return;
      if (!groups.has(n.semester)) groups.set(n.semester, []);
      groups.get(n.semester).push({ n, idx });
    });
    const isElective = (n) =>
      n.nature === '选修课' || n.nature === '限选课' ||
      n.nature === '实践选修' || !!n.clusterId;
    return Array.from(groups.keys())
      .sort((a, b) => a - b)
      .map((sem) => {
        const list = groups.get(sem).slice().sort((a, b) => a.idx - b.idx);
        // 先找面板里靠前的非选修课；整学期都是选修课时退回第一门（不丢路线）
        return (list.find((e) => !isElective(e.n)) || list[0]).n;
      });
  }

  /** 把起点/终点从节点圆心收到圆周外一点，避免线压在节点圆上 */
  function trimRecRoute(a, b, c1, c2) {
    function dir(x, y) {
      const len = Math.hypot(x, y);
      return len < 0.001 ? { x: 0, y: -1 } : { x: x / len, y: y / len };
    }
    const d0 = dir(c1.x - a.x, c1.y - a.y);
    const d1 = dir(b.x - c2.x, b.y - c2.y);
    return {
      sx: a.x + d0.x * ((a.r || 8) + 4),
      sy: a.y + d0.y * ((a.r || 8) + 4),
      ex: b.x - d1.x * ((b.r || 8) + 4),
      ey: b.y - d1.y * ((b.r || 8) + 4),
    };
  }

  /** 候选路线控制点：横向、左右弓形、上下绕行、竖向通道、画布上下走廊 */
  function recRouteCandidates(a, b, width) {
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const out = [];
    const add = (name, c1x, c1y, c2x, c2y) =>
      out.push({ name, c1: { x: c1x, y: c1y }, c2: { x: c2x, y: c2y } });

    add('horizontal', mx, a.y, mx, b.y);
    for (const off of [18, 30, 45, 65, 90, 125, 170, 230, 310, 420]) {
      add('bow+' + off, mx + nx * off, my + ny * off, mx + nx * off, my + ny * off);
      add('bow-' + off, mx - nx * off, my - ny * off, mx - nx * off, my - ny * off);
    }
    const top = Math.min(a.y, b.y);
    const bot = Math.max(a.y, b.y);
    for (const d of [30, 50, 80, 115, 155, 200, 260, 340, 430]) {
      add('up' + d, a.x, top - d, b.x, top - d);
      add('dn' + d, a.x, bot + d, b.x, bot + d);
    }
    for (let x = 20; x <= width - 20; x += 20) {
      add('viaX' + x, x, a.y, x, b.y);
    }
    add('corridorTop', a.x, 32, b.x, 32);
    add('corridorBottom', a.x, 930, b.x, 930);
    return out;
  }

  /**
   * 计算推荐路线（只连不同学期）。返回 [{ from, to, d, ... }]。
   * 结果按 (图层实例, 推荐 id 序列) 缓存；推荐/学生/图谱不变时无需重算。
   */
  function computeRecRoutes(g, recItems) {
    if (!g || !recItems.length) return [];
    const ids = recItems.map((it) => String(it.courseId)).join(',');
    if (recRouteCache.graph === g && recRouteCache.ids === ids) {
      return recRouteCache.routes;
    }
    const anchors = recRouteAnchors(g, recItems);
    const routes = [];
    if (anchors.length >= 2) {
      const width = g.canvas.width;
      const height = g.canvas.height;
      const nodes = g.nodes || [];
      const circles = nodes.map((n) => ({
        id: String(n.id), x: n.x, y: n.y, r2: ((n.r || 8) + 2.5) ** 2,
      }));
      const labelBoxes = [];
      for (const n of nodes) {
        if (!n.label) continue;
        const l = n.label;
        const w = String(l.text || '').length * 9.6 + 4;
        const x1 = l.anchor === 'start' ? l.x : l.anchor === 'end' ? l.x - w : l.x - w / 2;
        labelBoxes.push({ x1: x1 - 2, y1: l.y - 8, x2: x1 + w + 2, y2: l.y + 8 });
      }
      const catBoxes = (g.categories || []).map((c) => {
        const short = c.short || c.name || c.group || '';
        const w = Math.max(56, short.length * 12 + 20);
        return { x1: c.x - w / 2 - 2, y1: c.y - 15, x2: c.x + w / 2 + 2, y2: c.y + 38 };
      });
      // skip 里是路线两端的课程：线本就从它们出发/抵达，不该被它们自己挡住
      const blocked = (x, y, skip) => {
        if (x < 6 || y < 6 || x > width - 6 || y > height - 6) return true;
        for (const n of circles) {
          if (skip.has(n.id)) continue;
          const dx = n.x - x;
          const dy = n.y - y;
          if (dx * dx + dy * dy < n.r2) return true;
        }
        for (const box of labelBoxes) {
          if (x > box.x1 && x < box.x2 && y > box.y1 && y < box.y2) return true;
        }
        for (const box of catBoxes) {
          if (x > box.x1 && x < box.x2 && y > box.y1 && y < box.y2) return true;
        }
        return false;
      };

      for (let i = 0; i < anchors.length - 1; i++) {
        const a = anchors[i];
        const b = anchors[i + 1];
        if (String(a.id) === String(b.id) || a.semester === b.semester) continue;
        const skip = new Set([String(a.id), String(b.id)]);
        let best = null;
        for (const c of recRouteCandidates(a, b, width)) {
          const t = trimRecRoute(a, b, c.c1, c.c2);
          const steps = Math.max(8, Math.ceil(Math.hypot(t.ex - t.sx, t.ey - t.sy) / 4));
          let hits = 0;
          for (let k = 1; k < steps; k++) {
            const u = k / steps;
            const v = 1 - u;
            const x = v * v * v * t.sx + 3 * v * v * u * c.c1.x +
              3 * v * u * u * c.c2.x + u * u * u * t.ex;
            const y = v * v * v * t.sy + 3 * v * v * u * c.c1.y +
              3 * v * u * u * c.c2.y + u * u * u * t.ey;
            if (blocked(x, y, skip)) hits++;
          }
          const length =
            Math.hypot(c.c1.x - t.sx, c.c1.y - t.sy) +
            Math.hypot(c.c2.x - c.c1.x, c.c2.y - c.c1.y) +
            Math.hypot(t.ex - c.c2.x, t.ey - c.c2.y);
          if (!best || hits < best.hits ||
            (hits === best.hits && length < best.length)) {
            best = { ...c, ...t, hits, length };
          }
        }
        if (!best) continue;
        routes.push({
          from: a,
          to: b,
          d: `M ${best.sx.toFixed(1)} ${best.sy.toFixed(1)} ` +
            `C ${best.c1.x.toFixed(1)} ${best.c1.y.toFixed(1)}, ` +
            `${best.c2.x.toFixed(1)} ${best.c2.y.toFixed(1)}, ` +
            `${best.ex.toFixed(1)} ${best.ey.toFixed(1)}`,
          hits: best.hits,
        });
      }
    }
    recRouteCache = { graph: g, ids, routes };
    return routes;
  }

  // ---------- 主体渲染 ----------
  function render() {
    const svg = $('graph');
    const g = state.graph;
    const sl = state.stateLayer;
    if (!g) return;

    const W = g.canvas.width;
    const H = g.canvas.height;
    // 推荐层：本帧要标哪些课（图例关闭时不画）
    const recItems = recommendationItems();
    const recSet = new Set(recItems.map((it) => String(it.courseId)));
    // #22：推荐课按学期串成金色路线（只连不同学期；不再画序号徽标）
    const recRoutes = computeRecRoutes(g, recItems);
    // viewBox 永远保持逻辑尺寸，只改 width/height 做缩放：
    // 节点坐标、标签位置、连线全都按逻辑单位写，缩放时无需重算。
    const z = state.zoom.value;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', Math.round(W * z));
    svg.setAttribute('height', Math.round(H * z));
    svg.innerHTML = '';

    // defs：箭头 + 阴影
    const defs = svgEl('defs');
    defs.innerHTML = `
      <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5"
              markerWidth="5" markerHeight="5" orient="auto-start-reverse">
        <path d="M 0 0 L 10 5 L 0 10 z" fill="#3a6d99"/>
      </marker>
      <marker id="arrowRec" viewBox="0 0 10 10" refX="9" refY="5"
              markerWidth="5" markerHeight="5" orient="auto-start-reverse">
        <path d="M 0 0 L 10 5 L 0 10 z" fill="#fbbf24"/>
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
    // 选修课分组区背景（同类选修课聚在这里形成放射状图）
    if (g.electiveZone) {
      lanesG.appendChild(
        svgEl('rect', {
          x: 0, y: g.electiveZone.y,
          width: W, height: g.electiveZone.height,
          class: 'elective-zone-bg',
        })
      );
      lanesG.appendChild(
        svgEl('text', { x: 12, y: g.electiveZone.y + 22, class: 'elective-zone-label' })
      ).textContent = '选修课分组 · 同类课程聚为一簇，中心为类别';
    }
    svg.appendChild(lanesG);

    // 2. 学期分隔线与标签（只画到学期网格底部，不穿过选修分组区）
    const semG = svgEl('g', { class: 'semesters' });
    const gridBottom = g.contentHeight ? g.contentHeight - 6 : H - 10;
    for (const tick of g.semesterTicks || []) {
      semG.appendChild(
        svgEl('line', {
          x1: tick.x - 60, y1: 30, x2: tick.x - 60, y2: gridBottom,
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

    // 3.5 选课状态映射：当前激活计划里选了哪些课
    const activePlan = getActivePlan();
    const pickedSet = new Set(activePlan ? activePlan.courseIds : []);
    const rules = state.plan.rules;

    // 判断某门课是否"可选"：是选修性质、且有可选课程清单。
    // 返回值里的 group 带该组的分类色与环样式，用于"同类同色"。
    function electivenessOf(n) {
      if (!n || n.kind !== 'course') return null;
      const selectable =
        n.nature === '选修课' || n.nature === '实践选修' || n.nature === '限选课';
      if (!selectable) return null;

      // 已通过的不再需要选（已修完）
      const st = nodeStateMap.get(n.id);
      if (st === 'excellent' || st === 'good' || st === 'pass') return null;

      return { group: groupOfCourseId(n.id) };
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
      // #21：推荐课程 → 它解锁的后续课，用金色虚线单独强调（复用已有先修边，不额外画重叠线）
      const unlockOfRec = recSet.has(String(e.from));
      const path = svgEl('path', {
        d,
        class: 'edge' + (e.inferred ? ' inferred' : '') + (unlockOfRec ? ' rec-unlock' : ''),
        'marker-end': unlockOfRec ? 'url(#arrowRec)' : 'url(#arrow)',
      });
      path.dataset.from = e.from;
      path.dataset.to = e.to;
      path.dataset.type = e.type;
      edgesG.appendChild(path);
    }
    svg.appendChild(edgesG);

    // 4.5 推荐路线（#22）：把不同学期的推荐课按学期先后串起来。
    // 单独一层，不混进先修边（`.edge`）里：它不是培养方案里的事实先修关系，
    // 而是"按推荐顺序 + 学期先后"给出的修读建议。
    if (recRoutes.length) {
      const routesG = svgEl('g', { class: 'rec-routes' });
      for (const r of recRoutes) {
        const path = svgEl('path', {
          d: r.d,
          class: 'rec-route',
          'marker-end': 'url(#arrowRec)',
        });
        path.dataset.from = r.from.id;
        path.dataset.to = r.to.id;
        path.dataset.fromSemester = String(r.from.semester || '');
        path.dataset.toSemester = String(r.to.semester || '');
        routesG.appendChild(path);
      }
      svg.appendChild(routesG);
    }

    // 5.5 选修类别簇的放射连线（中心 → 各门课）
    // 这是"同类课形成图结构"的关键：把散点连成以类别为中心的星形图。
    const catLinksG = svgEl('g', { class: 'cat-links' });
    for (const cat of g.categories || []) {
      const hiddenCat = state.plan.hiddenCategories.has(cat.group);
      if (hiddenCat) continue;
      for (const cid of cat.courses || []) {
        const n = nodeById.get(cid);
        if (!n) continue;
        const line = svgEl('line', {
          x1: cat.x,
          y1: cat.y,
          x2: n.x,
          y2: n.y,
          stroke: cat.color,
          class: 'cat-link' + (pickedSet.has(cid) ? ' picked' : ''),
        });
        line.dataset.group = cat.group;
        line.dataset.course = cid;
        catLinksG.appendChild(line);
      }
    }
    svg.appendChild(catLinksG);

    // 5. 节点
    const nodesG = svgEl('g', { class: 'nodes' });
    const labelLayer = [];
    for (const n of g.nodes) {
      const st = nodeStateMap.get(n.id);
      if (state.hiddenStates.has(st)) continue;
      // 被"分类图例"关掉的类别，整簇（节点+连线+中心）一起隐藏
      if (n.clusterId && state.plan.hiddenCategories.has(n.clusterId)) continue;

      const c = state.colors[st] || state.colors.unlearned;
      const rec = sl && sl.states[n.id];
      const grp = svgEl('g', {
        class: 'node-group',
        'data-id': n.id,
        transform: `translate(${n.x},${n.y})`,
      });
      grp.dataset.state = st;
      // 成绩 ≥ 90 的课程：额外加一圈金色流光 + 星点闪烁（仅装饰，不改变状态语义色）
      const scoreGold = n.kind === 'course' && rec && typeof rec.score === 'number' && rec.score >= 90;
      if (scoreGold) {
        grp.classList.add('score-gold');
        grp.dataset.score = String(rec.score);
      }
      // #22：被推荐的课程在图谱上要有明显标记（金色光环 + 光晕；不再有序号徽标）
      const recInfo = recSet.has(String(n.id)) ? recommendationFor(n.id) : null;
      if (recInfo) {
        grp.classList.add('rec-node');
      }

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
            fill: '#0c3a61',
            stroke: n.moduleColor || '#94A3B8',
            'stroke-width': 1.6,
            class: 'req-shape',
          })
        );
      } else {
        // 未选中的选修课画同心圆外环：提示"这门可以选，但你还没选"
        //
        // ★ 分类编码：同一选修组的课程用**同一个颜色 + 同一种环样式**，
        //   不同组用不同颜色。这样"同类选修课形成一个同心圆"在视觉上成立 ——
        //   学生扫一眼就能看出哪几门是同一组、组内选一个即可。
        //   颜色取自规则层的 group.color，避免和状态色（绿/红/蓝）混淆。
        const elect = electivenessOf(n);
        const isPicked = pickedSet.has(n.id);
        if (elect) {
          const grpInfo = elect.group || {};
          const ringColor = grpInfo.color || '#0558A5';
          const ringStyle = grpInfo.ringStyle || 'dashed';

          grp.classList.add('pickable');
          if (isPicked) grp.classList.add('picked');
          // 数据属性供 CSS 与测试使用
          grp.dataset.electiveGroup = grpInfo.group || '';
          grp.dataset.electiveColor = ringColor;

          const ring = svgEl('circle', {
            r: (n.r || 8) + 4,
            class: 'opt-ring',
            stroke: ringColor,
          });
          // 环样式通过 class 交给 CSS（实线/虚线/点线/点划线/双环/波纹）
          ring.classList.add('ring-' + ringStyle);
          grp.appendChild(ring);

          // "双环"与"波纹"样式用第二圈表达（SVG 的 dasharray 表达不了）
          if (ringStyle === 'double' || ringStyle === 'wavy') {
            const ring2 = svgEl('circle', {
              r: (n.r || 8) + 7,
              class: 'opt-ring opt-ring-outer',
              stroke: ringColor,
            });
            ring2.classList.add('ring-' + ringStyle);
            grp.appendChild(ring2);
          }
        }

        grp.appendChild(
          svgEl('circle', {
            r: n.r,
            fill: c.fill,
            stroke: c.stroke,
            'stroke-width': 1.5,
            class: 'node-circle',
          })
        );
        // 90 分以上：金色流光外环 + 星点，作为"优秀"的额外视觉奖励。
        // 动画只加在子元素上（.gold-ring / .gold-spark），绝不加在 .node-group 上，
        // 否则会覆盖 SVG 的 translate 坐标导致节点跳回原点。
        if (scoreGold) {
          grp.appendChild(
            svgEl('circle', {
              r: (n.r || 8) + 5.5,
              class: 'gold-ring',
              fill: 'none',
            })
          );
          // 星点的位置放在外层 <g> 的 transform 上，内层 <path> 只做 CSS 缩放动画 ——
          // 否则 CSS transform 会覆盖 SVG 的 transform 属性，星点会跳到节点中心。
          const sparkPos = svgEl('g', {
            transform: `translate(${(n.r || 8) + 6}, ${-((n.r || 8) + 6)})`,
          });
          sparkPos.appendChild(svgEl('path', {
            class: 'gold-spark',
            d: 'M 0 -4.2 L 1.1 -1.1 L 4.2 0 L 1.1 1.1 L 0 4.2 L -1.1 1.1 L -4.2 0 L -1.1 -1.1 Z',
          }));
          grp.appendChild(sparkPos);
        }
        // #22：推荐课外面套一圈金色光环（虚线），一眼能认出"这是推荐的"。
        // 可选修课（同心圆）已经有分类环了，再叠一圈金环会读不出来 ——
        // 这类课靠金色光晕 + 学期路线标记，不额外加环。
        if (recInfo && !elect) {
          grp.appendChild(
            svgEl('circle', {
              r: (n.r || 8) + 3.2,
              class: 'rec-halo',
            })
          );
        }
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

    // 5.6 选修类别中心节点（画在课程节点之上，作为每簇的"根"）
    const catCentersG = svgEl('g', { class: 'cat-centers' });
    for (const cat of g.categories || []) {
      if (state.plan.hiddenCategories.has(cat.group)) continue;

      const short = cat.short || cat.name || cat.group;
      // 中心标签是"类别简称"，比课程名短得多，用胶囊更易读
      const width = Math.max(56, short.length * 12 + 20);
      const heights = 26;

      // 已选学分（当前激活计划里属于本类的课程）
      const pickedCredits = (cat.courses || []).reduce((s, id) => {
        if (!pickedSet.has(id)) return s;
        const n = nodeById.get(id);
        return s + (n ? n.credit || 0 : 0);
      }, 0);

      const grp = svgEl('g', {
        class: 'cat-center' + (pickedCredits >= cat.minCredits ? ' satisfied' : ''),
        'data-group': cat.group,
        transform: `translate(${cat.x},${cat.y})`,
      });

      const title = svgEl('title');
      title.textContent =
        `${cat.name || short}\n门槛：≥${cat.minCredits} 学分\n` +
        `课程 ${cat.courseCount} 门，已选 ${Math.round(pickedCredits * 100) / 100} 学分\n` +
        (cat.choose === 'one-direction' ? '方向互斥：只能选一个方向\n' : '') +
        '点击隐藏/显示该类';
      grp.appendChild(title);

      grp.appendChild(
        svgEl('rect', {
          x: -width / 2,
          y: -heights / 2,
          width,
          height: heights,
          rx: heights / 2,
          fill: '#0e3d69',
          stroke: cat.color,
          'stroke-width': 2,
          class: 'cat-center-box',
        })
      );

      const txt = svgEl('text', {
        x: 0,
        y: 4,
        'text-anchor': 'middle',
        class: 'cat-center-text',
        fill: '#dcecfa',
      });
      txt.textContent = short;
      grp.appendChild(txt);

      // 进度：已选学分 / 门槛学分
      const progress = svgEl('text', {
        x: 0,
        y: heights / 2 + 14,
        'text-anchor': 'middle',
        class: 'cat-center-progress',
      });
      progress.textContent = `${Math.round(pickedCredits * 100) / 100}/${cat.minCredits} 学分`;
      grp.appendChild(progress);

      grp.addEventListener('click', () => {
        // 点中心等同于点图例：按类别显示/隐藏
        if (state.plan.hiddenCategories.has(cat.group)) {
          state.plan.hiddenCategories.delete(cat.group);
        } else {
          state.plan.hiddenCategories.add(cat.group);
        }
        renderElectiveLegend();
        render();
      });

      catCentersG.appendChild(grp);
    }
    svg.appendChild(catCentersG);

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

    // #22：序号徽标层已移除（用户要求"不要数字"）。推荐层现在由
    // 金色光环 + 学期路线表达，不再在节点旁画"第 N 名"。

    applyHighlight();
  }

  // ---------- 画布拖动（左键） ----------
  /**
   * 左键按住图谱拖动来平移（滚动画布）。
   *
   * 为什么自己实现而不是靠原生滚动条：图谱有 1930×1599，拖动比去拽滚动条
   * 更符合"平移一张图"的直觉；而且我们还需要区分"拖动"和"点击节点"。
   *
   * 关键点：
   *   · 只响应鼠标左键（pointerType === 'mouse' && button === 0），
   *     不接管触屏，避免破坏移动端原生滚动。
   *   · 拖动距离小于阈值时仍按点击处理，不影响节点选中/预选。
   *   · 真的拖动过之后，吞掉紧接着的那次 click，
   *     否则"拖完松手"会误触发预选。
   */
  function initCanvasDrag() {
    const sc = $('canvasScroll');
    if (!sc) return;

    const DRAG_THRESHOLD = 4; // px；小于它仍视为点击
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let startScrollLeft = 0;
    let startScrollTop = 0;
    let activePointer = null;
    let suppressNextClick = false;

    sc.addEventListener('pointerdown', (ev) => {
      // 只处理鼠标左键
      if (ev.pointerType !== 'mouse' || ev.button !== 0) return;

      // 点在滚动条上时不接管，否则拖滚动条会变成拖画布
      const rect = sc.getBoundingClientRect();
      if (
        ev.clientX - rect.left > sc.clientWidth ||
        ev.clientY - rect.top > sc.clientHeight
      ) {
        return;
      }

      dragging = true;
      moved = false;
      suppressNextClick = false;
      activePointer = ev.pointerId;
      startX = ev.clientX;
      startY = ev.clientY;
      startScrollLeft = sc.scrollLeft;
      startScrollTop = sc.scrollTop;

      // 注意：这里**不**调用 setPointerCapture。
      // 一旦在 pointerdown 就捕获，指针事件全部重定向到容器，
      // 浏览器会把随后 click 的目标也算成容器 —— 节点就再也收不到点击了
      // （实测事件序列：pointerdown:node-circle → pointerup:canvasScroll → click:canvasScroll）。
      // 只有确认"真的在拖动"之后才捕获。
    });

    sc.addEventListener('pointermove', (ev) => {
      if (!dragging || ev.pointerId !== activePointer) return;

      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;

      if (!moved) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        moved = true;
        sc.classList.add('grabbing');
        document.body.classList.add('canvas-dragging');
        hideTooltip();

        // 确认在拖动后才捕获指针：此时不再需要保留"点击节点"的能力，
        // 捕获能保证指针移出画布也继续跟随、松手能收到 pointerup。
        try {
          sc.setPointerCapture(ev.pointerId);
        } catch {
          /* 某些环境不支持，忽略 */
        }
      }

      // 用"起始滚动位置 + 位移"计算，避免逐帧累加产生漂移
      sc.scrollLeft = startScrollLeft - dx;
      sc.scrollTop = startScrollTop - dy;
      ev.preventDefault();
    });

    function endDrag(ev) {
      if (!dragging) return;
      if (ev && ev.pointerId !== activePointer) return;

      dragging = false;
      activePointer = null;
      sc.classList.remove('grabbing');
      document.body.classList.remove('canvas-dragging');

      if (ev) {
        try {
          sc.releasePointerCapture(ev.pointerId);
        } catch {
          /* 忽略 */
        }
      }

      // 拖完松手会紧跟一次 click；若这次是拖动产生的，就不该触发选课/详情
      if (moved) suppressNextClick = true;
    }

    sc.addEventListener('pointerup', endDrag);
    sc.addEventListener('pointercancel', endDrag);

    // 捕获阶段拦截 click，早于节点自己的 click 监听
    sc.addEventListener(
      'click',
      (ev) => {
        if (suppressNextClick) {
          ev.stopPropagation();
          ev.preventDefault();
          suppressNextClick = false;
        }
      },
      true
    );

    // 兜底：若这次拖动没产生 click（比如在画布外松手），
    // 不能让标志一直留着吞掉下一次正常点击
    sc.addEventListener('pointerdown', () => {
      suppressNextClick = false;
    });
  }

  // ---------- 画布缩放 ----------
  /**
   * 以某个"屏幕坐标"为锚点缩放。
   *
   * 为什么需要锚点：直接改缩放会让视角"跳"到左上角。
   * 用户按 Ctrl+滚轮时，期望的是**鼠标指向的位置保持在原处**，
   * 所以缩放后要同步调整滚动量来抵消位移。
   *
   * @param {number} factor 倍率（1.1 = 放大 10%）
   * @param {number} [anchorClientX] 屏幕坐标（不传则用视口中心）
   * @param {number} [anchorClientY]
   */
  function zoomBy(factor, anchorClientX, anchorClientY) {
    const sc = $('canvasScroll');
    const svg = $('graph');
    if (!sc || !svg || !state.graph) return;

    const old = state.zoom.value;
    const next = Math.min(state.zoom.max, Math.max(state.zoom.min, old * factor));
    if (next === old) return;

    // 锚点（相对滚动容器可视区）
    const rect = sc.getBoundingClientRect();
    const ax = anchorClientX == null ? rect.width / 2 : anchorClientX - rect.left;
    const ay = anchorClientY == null ? rect.height / 2 : anchorClientY - rect.top;

    // 缩放前：锚点在内容坐标系里的位置（滚动抵消后）
    const ratioOld = next / old;
    // 滚动量按"内容像素"换算：内容尺寸 = 逻辑尺寸 × zoom
    const newScrollLeft = (sc.scrollLeft + ax) * ratioOld - ax;
    const newScrollTop = (sc.scrollTop + ay) * ratioOld - ay;

    state.zoom.value = next;
    render();

    // render() 会重建 SVG，也改了尺寸；此时再设滚动量
    sc.scrollLeft = Math.max(0, newScrollLeft);
    sc.scrollTop = Math.max(0, newScrollTop);
    updateZoomLabel();
  }

  /** 更新顶栏缩放百分比显示 */
  function updateZoomLabel() {
    const el = $('zoomVal');
    if (el) el.textContent = Math.round(state.zoom.value * 100) + '%';
    const out = $('zoomOut');
    const inn = $('zoomIn');
    if (out) out.disabled = state.zoom.value <= state.zoom.min + 1e-6;
    if (inn) inn.disabled = state.zoom.value >= state.zoom.max - 1e-6;
  }

  function zoomIn() {
    zoomBy(1 + state.zoom.step);
    updateZoomLabel();
  }

  function zoomOut() {
    zoomBy(1 / (1 + state.zoom.step));
    updateZoomLabel();
  }

  /** 恢复 100% 并回到左上角 */
  function zoomReset() {
    state.zoom.value = 1;
    render();
    const sc = $('canvasScroll');
    if (sc) {
      sc.scrollLeft = 0;
      sc.scrollTop = 0;
    }
    updateZoomLabel();
  }

  /** 绑定缩放交互：按钮 + Ctrl/⌘+滚轮 + 手机双指捏合 */
  function initCanvasZoom() {
    $('zoomIn').addEventListener('click', zoomIn);
    $('zoomOut').addEventListener('click', zoomOut);
    $('zoomVal').addEventListener('click', zoomReset);
    $('zoomVal').title = '点击恢复 100%';

    const sc = $('canvasScroll');
    if (!sc) return;

    // 用 wheel 事件而不是 pointer：滚轮缩放是浏览器原生的 Ctrl+滚轮手势
    // （触控板捏合也会触发 wheel + ctrlKey）。
    // 必须 preventDefault，否则浏览器会缩放整个页面。
    sc.addEventListener(
      'wheel',
      (ev) => {
        if (!(ev.ctrlKey || ev.metaKey)) return;
        ev.preventDefault();
        // 向上滚（deltaY < 0）放大
        const factor = ev.deltaY < 0 ? 1 + state.zoom.step : 1 / (1 + state.zoom.step);
        zoomBy(factor, ev.clientX, ev.clientY);
        updateZoomLabel();
      },
      { passive: false }
    );

    initPinchZoom(sc);
  }

  /**
   * 手机双指捏合缩放。
   *
   * 为什么单独用 touch 事件而不是 pointer：
   *   iOS Safari 对多指手势只稳定地走 touchstart/touchmove（pointer 事件
   *   在部分版本上拿不到两指的完整坐标）。这里用 touch 最可靠。
   *
   * 关键点：
   *   · 只在**恰好两指**时生效；单指仍交给画布原生滚动，不抢手势。
   *   · 直接对比"当前两指距离 / 起始两指距离"来算倍率，
   *     而不是累乘每次 move 的增量 —— 后者会因浮点累积而漂移。
   *   · 锚点取两指中点，符合"捏哪里就放大哪里"的直觉。
   *   · 必须 preventDefault，否则会触发浏览器自身的页面缩放。
   */
  function initPinchZoom(sc) {
    let startDist = 0;
    let startZoom = 1;
    let active = false;

    const dist = (t1, t2) => Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
    const mid = (t1, t2) => ({
      x: (t1.clientX + t2.clientX) / 2,
      y: (t1.clientY + t2.clientY) / 2,
    });

    sc.addEventListener(
      'touchstart',
      (ev) => {
        if (ev.touches.length !== 2) return;
        active = true;
        startDist = dist(ev.touches[0], ev.touches[1]);
        startZoom = state.zoom.value;
      },
      { passive: true }
    );

    sc.addEventListener(
      'touchmove',
      (ev) => {
        if (!active || ev.touches.length !== 2) return;
        const d = dist(ev.touches[0], ev.touches[1]);
        if (!startDist || !d) return;

        // 页面缩放必须拦掉，否则图谱没缩放、整个页面先被放大了
        ev.preventDefault();

        const target = Math.min(state.zoom.max, Math.max(state.zoom.min, startZoom * (d / startDist)));
        if (Math.abs(target - state.zoom.value) < 0.001) return;

        const factor = target / state.zoom.value;
        const m = mid(ev.touches[0], ev.touches[1]);
        zoomBy(factor, m.x, m.y);
        updateZoomLabel();
      },
      { passive: false }
    );

    const end = (ev) => {
      // 剩下一指时结束手势，避免"一指拖动"被当成继续缩放
      if (ev.touches && ev.touches.length >= 2) return;
      active = false;
      startDist = 0;
    };
    sc.addEventListener('touchend', end, { passive: true });
    sc.addEventListener('touchcancel', end, { passive: true });

    // iOS Safari 专属：双指手势会触发 gesturestart 系列并缩放整页，
    // 必须拦掉，否则与我们的捏合缩放打架（表现为"整页变大、图画没变"）。
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      sc.addEventListener(type, (ev) => ev.preventDefault(), { passive: false });
    }

    // 双击复位（手机上比去点小按钮方便；滚轮/按钮仍照旧）
    let lastTap = 0;
    sc.addEventListener(
      'touchend',
      (ev) => {
        if (ev.touches.length !== 0) return;
        // 只在没移动过、单指轻点时算双击
        const now = Date.now();
        if (now - lastTap < 300) {
          zoomReset();
          lastTap = 0;
        } else {
          lastTap = now;
        }
      },
      { passive: true }
    );
  }


  // ---------- 交互 ----------
  /**
   * 点击节点的行为分两种：
   *   · 选修课（未修完）→ 切换"预选"状态，这是需求里的核心操作
   *   · 其它课程 / 课程组 → 打开详情面板
   *
   * 为什么不给选课加二次确认：预选是低风险操作（只是本地预案），
   * 且需要反复比较（"选这门还是那门"），加确认会打断比较节奏。
   * 误选可以再点一次取消，成本很低。
   */
  function onNodeClick(node) {
    const selectable = node.kind === 'course' &&
      (node.nature === '选修课' || node.nature === '实践选修' || node.nature === '限选课');

    // 已修完的选修课不再提供预选（没有意义）
    const st = state.stateLayer && state.stateLayer.states[node.id];
    const finished = st && (st.state === 'excellent' || st.state === 'good' || st.state === 'pass');

    if (selectable && !finished) {
      togglePick(node);
      return;
    }

    if (state.selectedId === node.id) {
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
      svg.querySelectorAll('.rec-route').forEach((el) => el.classList.remove('dim', 'hl'));
      return;
    }

    // 收集相关节点：自身 + 直接先修 + 直接后继 + 推荐路线两端
    const related = new Set([sel]);
    svg.querySelectorAll('.edge').forEach((el) => {
      if (el.dataset.from === sel) related.add(el.dataset.to);
      if (el.dataset.to === sel) related.add(el.dataset.from);
    });
    svg.querySelectorAll('.rec-route').forEach((el) => {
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
    svg.querySelectorAll('.rec-route').forEach((el) => {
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
    // #22：这门课在推荐清单里的话，详情里只标"推荐课程"，不显示名次
    const recInfo = recommendationFor(node.id);
    if (recInfo) {
      const s = document.createElement('span');
      s.className = 'chip rec-chip';
      s.textContent = '推荐课程';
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
        `<div style="margin-top:10px;color:#9dbfdd;font-size:12px">尚未修读</div>`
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

  // ==================== 选课计划 ====================
  // 三件事：
  //   1. 加载/切换最多 3 个计划
  //   2. 在图谱上点选/退选选修课（同心圆表示）
  //   3. 侧栏实时展示"修读要求还差什么"

  /** 取当前激活的计划对象 */
  function getActivePlan() {
    const list = state.plan.plans || [];
    return list.find((p) => p.id === state.plan.activeId) || list[0] || null;
  }

  /**
   * 选课计划接口前缀。
   * 已登录 → /api/me/plans（服务端按会话识别"我"，绝不接受 URL 里的用户名）
   * 未登录 → /api/students/<演示身份>/plans（保持原有演示行为）
   */
  function planApiBase(studentId) {
    if (auth.user) return '/api/me/plans';
    return `/api/students/${encodeURIComponent(studentId || state.currentStudent)}/plans`;
  }

  /** 加载计划列表（登录态变化时调用） */
  async function loadPlans(studentId) {
    try {
      const resp = await api(planApiBase(studentId));
      state.plan.plans = resp.plans || [];
      state.plan.maxPlans = resp.maxPlans || 3;
      state.plan.activeId = resp.activeId;
      renderPlanPanel();
    } catch (err) {
      console.error('[plan] 加载失败', err);
      state.plan.error = err.message;
    }
  }

  /** 单个计划的写接口 URL（登录/未登录两套前缀，后缀一致） */
  function planWriteUrl(planId, suffix) {
    const base = auth.user
      ? '/api/me/plans'
      : `/api/students/${encodeURIComponent(state.currentStudent)}/plans`;
    return `${base}/${encodeURIComponent(planId)}${suffix || ''}`;
  }

  /** 加载选修规则元数据（只加载一次） */
  async function loadElectiveRules() {
    if (state.plan.rules) return;
    try {
      state.plan.rules = await api('/api/plans/zstu-2024-0809/elective-rules');
    } catch (err) {
      console.warn('[plan] 规则加载失败', err);
    }
  }

  /** 查某门课属于哪个选修组（用规则元数据，不依赖图谱节点字段） */
  function groupOfCourseId(courseId) {
    const rules = state.plan.rules;
    if (!rules || !rules.groups) return null;
    for (const grp of rules.groups) {
      if (grp.courses && grp.courses.includes(String(courseId))) return grp;
    }
    return null;
  }

  /**
   * 本地预检"方向互斥"。
   *
   * 与后端 canPick 同规则，但放前端是为了**立即反馈**：
   * 让学生点下去的瞬间就知道"这条路和已选的方向冲突"，
   * 而不是等一个网络往返后看到节点闪一下又弹回去。
   * 后端仍会再校验一次（前端的检查只影响体验，不承担正确性）。
   *
   * @returns {null | {message:string, ids:string[]}}
   */
  function findDirectionConflict(pickedIds, candidateId) {
    const grp = groupOfCourseId(candidateId);
    if (!grp || !grp.exclusiveWith) return null;

    const other = (state.plan.rules.groups || []).find(
      (g) => g.group === grp.exclusiveWith
    );
    if (!other) return null;

    const conflicting = pickedIds.filter((id) => other.courses.includes(String(id)));
    if (!conflicting.length) return null;

    const names = conflicting
      .map((id) => {
        const n = state.graph && state.graph.nodes.find((x) => x.id === id);
        return n ? n.name : id;
      })
      .slice(0, 3);
    const more = conflicting.length > 3 ? ' 等' : '';

    return {
      message:
        `「${grp.name}」与已选的「${other.name}」互斥。` +
        `要换方向请先退掉：${names.join('、')}${more}`,
      ids: conflicting,
    };
  }

  /** 短暂高亮冲突的节点，帮学生定位该退哪门 */
  function flashConflict(ids) {
    const svg = $('graph');
    if (!svg) return;
    for (const id of ids) {
      const el = svg.querySelector(`.node-group[data-id="${id}"]`);
      if (!el) continue;
      el.classList.add('conflict-flash');
      setTimeout(() => el.classList.remove('conflict-flash'), 1400);
    }
  }

  /**
   * 切换某门选修课的预选状态。
   *
   * 策略分两种情况：
   *   · 普通选择/取消 → 乐观更新（先改本地立即重绘，再发请求）
   *     预选是高频操作，等网络往返会让界面显得迟钝。
   *   · 可能违反方向互斥 → 先做本地预检，直接拒绝并说明
   *     这类强约束不该让节点先"闪一下选中"再退回，
   *     那会让人误以为已经选上了。
   */
  async function togglePick(node) {
    // 请求进行中时再点，给个明确反馈而不是静默忽略。
    // 静默忽略会让用户以为"点了没反应"，进而反复点击。
    if (state.plan.busy) {
      toast('上一个操作还在提交，请稍候再点', 'warn');
      return;
    }
    const plan = getActivePlan();
    if (!plan) {
      toast('还没有选课计划', 'warn');
      return;
    }

    const picked = plan.courseIds.includes(node.id);

    // —— 本地预检：方向互斥 ——
    // 只在"选中"时检查；取消永远允许。
    if (!picked) {
      const conflict = findDirectionConflict(plan.courseIds, node.id);
      if (conflict) {
        toast(conflict.message, 'err');
        // 高亮冲突的另一门课，让学生知道该退哪一门
        flashConflict(conflict.ids);
        return;
      }
    }

    const nextIds = picked
      ? plan.courseIds.filter((id) => id !== node.id)
      : plan.courseIds.concat(node.id);

    // —— 乐观更新 ——
    const snapshot = plan.courseIds.slice();
    plan.courseIds = nextIds;
    render();

    state.plan.busy = true;
    try {
      const r = await apiSend(
        planWriteUrl(plan.id, '/courses'),
        'POST',
        { courseId: node.id, picked: !picked }
      );
      // 用服务端返回的权威结果替换本地推测
      plan.courseIds = r.plan.courseIds;
      plan.evaluation = r.evaluation;
      const p = state.plan.plans.find((x) => x.id === plan.id);
      if (p) p.evaluation = r.evaluation;

      render();
      renderPlanPanel();
      // 预选/退选会改变"还差哪些课"，推荐清单必须跟着重算
      loadRecommendations();
      toast(
        picked ? `已取消「${node.name}」` : `已加入「${node.name}」`,
        'ok'
      );
    } catch (err) {
      // —— 回滚 ——
      plan.courseIds = snapshot;
      render();
      renderPlanPanel();
      toast(err.message, 'err');
    } finally {
      state.plan.busy = false;
    }
  }

  /**
   * 渲染"选修分类"图例。
   *
   * 每一类显示：颜色圆环 + 简称 + 门槛（如"≥2学分"）。
   * 点击可切换该类别在图谱上的显示 —— 这是需求里"方便选择与分类"的落点：
   * 想专注比较某一组时，把其它组隐掉，画面上就只剩同类课程。
   */
  function renderElectiveLegend() {
    const box = $('electiveLegend');
    if (!box) return;
    box.innerHTML = '';

    const cats = (state.plan.rules && state.plan.rules.categories) || [];
    if (!cats.length) {
      box.innerHTML = '<span class="picked-empty">暂无分类数据</span>';
      return;
    }

    for (const cat of cats) {
      const item = document.createElement('div');
      const off = state.plan.hiddenCategories.has(cat.group);
      item.className = 'elective-legend-item' + (off ? ' off' : '');
      item.style.color = cat.color;
      item.title =
        `${cat.name}\n门槛：≥${cat.minCredits} 学分\n课程 ${cat.courseCount} 门` +
        (cat.exclusiveWith ? '\n（与另一方向互斥）' : '') +
        '\n点击可隐藏/显示该类';

      const ring = document.createElement('span');
      ring.className = 'elective-legend-ring';
      item.appendChild(ring);

      const label = document.createElement('span');
      // 专业与实践都有"程序语言/实用技术/两个方向"这类同名组，
      // 给实践的加「实践·」前缀，否则图例里两行同名会分不清。
      const kindPrefix = cat.kind === 'practice' ? '实践·' : '';
      label.textContent = `${kindPrefix}${cat.short} ≥${cat.minCredits}`;
      item.appendChild(label);

      item.addEventListener('click', () => {
        if (state.plan.hiddenCategories.has(cat.group)) {
          state.plan.hiddenCategories.delete(cat.group);
        } else {
          state.plan.hiddenCategories.add(cat.group);
        }
        renderPlanLegendOnly();
        render();
      });

      box.appendChild(item);
    }
  }

  /** 只重画图例本身（避免整栏重建导致滚动位置跳动） */
  function renderPlanLegendOnly() {
    renderElectiveLegend();
  }

  /** 渲染侧栏：计划标签 + 修读要求 + 已选清单 */
  function renderPlanPanel() {
    const panel = $('planPanel');
    if (panel) panel.hidden = !state.plan.open;
    const btn = $('planToggle');
    if (btn) btn.classList.toggle('active', state.plan.open);

    const plans = state.plan.plans || [];
    const active = getActivePlan();

    // ---- 计划标签 ----
    const tabs = $('planTabs');
    if (tabs) {
      tabs.innerHTML = '';
      if (!plans.length) {
        tabs.innerHTML = '<span class="picked-empty">暂无计划</span>';
      }
      for (const p of plans) {
        const t = document.createElement('button');
        t.className = 'plan-tab' + (active && p.id === active.id ? ' active' : '');
        const cnt = (p.courseIds || []).length;
        t.textContent = `${p.name}${cnt ? ` (${cnt})` : ''}`;
        t.title = `${p.name}｜已选 ${cnt} 门`;
        t.addEventListener('click', () => switchPlan(p.id));
        tabs.appendChild(t);
      }
    }

    // ---- 按钮可用性 ----
    const atLimit = plans.length >= state.plan.maxPlans;
    if ($('planNew')) {
      $('planNew').disabled = atLimit;
      $('planNew').title = atLimit
        ? `最多 ${state.plan.maxPlans} 个计划，请先删除一个`
        : '新建一个选课计划';
    }
    if ($('planDel')) {
      $('planDel').disabled = plans.length <= 1;
      $('planDel').title = plans.length <= 1 ? '至少保留一个计划' : '删除当前计划';
    }

    // ---- 选修分类图例 ----
    renderElectiveLegend();

    // ---- 修读要求 ----
    const reqList = $('reqList');
    const evalResult = active && active.evaluation;
    if (reqList) {
      reqList.innerHTML = '';
      if (!evalResult) {
        reqList.innerHTML = '<span class="picked-empty">暂无数据</span>';
      } else {
        for (const r of evalResult.requirements) {
          reqList.appendChild(buildReqItem(r));
        }
      }
    }
    if ($('planSummary')) {
      $('planSummary').textContent = evalResult ? evalResult.summary : '';
    }

    // ---- 已选课程 ----
    const pickedBox = $('pickedList');
    if (pickedBox) {
      pickedBox.innerHTML = '';
      const ids = active ? active.courseIds || [] : [];
      if (!ids.length) {
        pickedBox.innerHTML =
          '<div class="picked-empty">还没选课。在图上点击带彩色虚线圈的选修课即可预选。</div>';
      } else {
        // 按学期排序，和实际排课的节奏一致
        const nodes = ids
          .map((id) => (state.graph ? state.graph.nodes.find((n) => n.id === id) : null))
          .filter(Boolean)
          .sort((a, b) => (a.semester || 99) - (b.semester || 99));

        for (const n of nodes) {
          const row = document.createElement('div');
          row.className = 'picked-item';
          row.title = '点击退选';
          row.innerHTML = `
            <span class="pi-name">${esc(n.name)}</span>
            <span class="pi-meta">${n.credit} 学分 · 第${n.semester || '-'}学期</span>
            <span class="pi-x">✕</span>`;
          row.addEventListener('click', () => togglePick(n));
          pickedBox.appendChild(row);
        }
      }
    }
    if ($('pickedCount')) {
      const ids = active ? active.courseIds || [] : [];
      const credits = ids
        .map((id) => (state.graph ? state.graph.nodes.find((n) => n.id === id) : null))
        .filter(Boolean)
        .reduce((s, n) => s + (n.credit || 0), 0);
      $('pickedCount').textContent = ids.length
        ? `${ids.length} 门 · ${Math.round(credits * 100) / 100} 学分`
        : '';
    }
  }

  /** 构造一条"修读要求"的 DOM */
  function buildReqItem(r) {
    const div = document.createElement('div');
    let cls = 'req-item ';
    let mark = '○';
    if (r.conflict) {
      cls += 'conflict';
      mark = '!';
    } else if (r.needsManual) {
      cls += 'manual';
      mark = '?';
    } else if (r.ok) {
      cls += 'ok';
      mark = '✓';
    } else {
      cls += 'ng';
      mark = '○';
    }
    div.className = cls;
    div.title = r.message || '';

    // 进度条：有明确学分要求的才画
    let bar = '';
    if (!r.needsManual && r.minCredits > 0) {
      const pct = Math.min(100, Math.round(((r.credits || 0) / r.minCredits) * 100));
      bar = `<div class="req-bar"><i class="grow" style="--w:${pct}%;width:${pct}%"></i></div>`;
    }

    div.innerHTML = `
      <span class="req-mark">${mark}</span>
      <span class="req-body">
        <div class="req-title">${esc(r.title)}</div>
        <div class="req-msg">${esc(r.message || '')}</div>
        ${bar}
      </span>`;
    return div;
  }

  /** 切换激活计划 */
  async function switchPlan(planId) {
    if (planId === state.plan.activeId || state.plan.busy) return;
    state.plan.busy = true;
    try {
      await apiSend(planWriteUrl(planId), 'PATCH', { active: true });
      state.plan.activeId = planId;
      const p = state.plan.plans.find((x) => x.id === planId);
      if (p) p.active = true;
      for (const x of state.plan.plans) if (x.id !== planId) x.active = false;
      render();
      renderPlanPanel();
      loadRecommendations();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      state.plan.busy = false;
    }
  }

  async function createPlan() {
    if (state.plan.busy) return;
    // 让用户先起个名，避免三个"计划 A/B/C"分不清
    const name = prompt('给新计划起个名字（可留空自动命名）', '');
    if (name === null) return; // 取消
    state.plan.busy = true;
    try {
      const r = await apiSend(
        auth.user ? '/api/me/plans' : `/api/students/${encodeURIComponent(state.currentStudent)}/plans`,
        'POST',
        { name: name.trim(), active: true }
      );
      await loadPlans(state.currentStudent);
      state.plan.activeId = r.plan.id;
      await loadPlans(state.currentStudent);
      render();
      renderPlanPanel();
      toast(`已创建「${r.plan.name}」`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      state.plan.busy = false;
    }
  }

  async function duplicatePlan() {
    const active = getActivePlan();
    if (!active || state.plan.busy) return;
    state.plan.busy = true;
    try {
      const r = await apiSend(planWriteUrl(active.id, '/duplicate'), 'POST', {});
      await loadPlans(state.currentStudent);
      toast(`已复制为「${r.plan.name}」`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      state.plan.busy = false;
    }
  }

  async function renamePlan() {
    const active = getActivePlan();
    if (!active || state.plan.busy) return;
    const name = prompt('新的计划名称', active.name);
    if (name === null || !name.trim() || name.trim() === active.name) return;
    state.plan.busy = true;
    try {
      await apiSend(planWriteUrl(active.id), 'PATCH', { name: name.trim() });
      await loadPlans(state.currentStudent);
      renderPlanPanel();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      state.plan.busy = false;
    }
  }

  async function deletePlan() {
    const active = getActivePlan();
    if (!active || state.plan.busy) return;
    if (!confirm(`确定删除计划「${active.name}」？此操作不可撤销。`)) return;
    state.plan.busy = true;
    try {
      await apiSend(planWriteUrl(active.id), 'DELETE');
      await loadPlans(state.currentStudent);
      render();
      toast('已删除', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      state.plan.busy = false;
    }
  }

  async function clearPlan() {
    const active = getActivePlan();
    if (!active || !active.courseIds.length || state.plan.busy) return;
    if (!confirm('清空当前计划的所有已选课程？')) return;
    state.plan.busy = true;
    try {
      await apiSend(planWriteUrl(active.id), 'PATCH', { courseIds: [] });
      active.courseIds = [];
      active.evaluation = null;
      await loadPlans(state.currentStudent);
      render();
      toast('已清空', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      state.plan.busy = false;
    }
  }

  /** 轻量提示条（比 alert 不打断操作） */
  let toastTimer = null;
  function toast(msg, kind = 'ok') {
    let el = $('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.className = 'toast';
      document.querySelector('.canvas-wrap').appendChild(el);
    }
    el.textContent = msg;
    el.className = `toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  // ---------- 先修课程推荐 ----------
  /**
   * 加载推荐清单。
   *   已登录 → /api/me/recommendations（服务端按会话识别"我"）
   *   未登录 → /api/students/demo-junior/recommendations（演示数据）
   * 两套响应结构一致：{ items:[{...,reasons}], blockedPreview, summary, meta }。
   */
  async function loadRecommendations() {
    state.rec.loading = true;
    state.rec.error = null;
    try {
      const url = auth.user
        ? '/api/me/recommendations'
        : `/api/students/${encodeURIComponent(DEFAULT_DEMO)}/recommendations`;
      state.rec.data = await api(url);
    } catch (err) {
      state.rec.error = err.message;
      state.rec.data = null;
    } finally {
      state.rec.loading = false;
      renderRecPanel();
      // #21：推荐结果变了，图谱上的推荐层（光环/徽标/解锁连线）要跟着重画。
      // 注意只在图谱已加载时重画；首次加载时 reloadStudentData 自己会 render。
      if (state.graph) render();
      // 图例上的推荐数量也要更新（否则显示的还是上一轮的个数）
      renderLegend();
    }
  }

  /** 展开/收起推荐面板。与选课计划侧栏互斥：同一位置，同时开着会互相遮挡。 */
  function toggleRecPanel() {
    state.rec.open = !state.rec.open;
    if (state.rec.open && state.plan.open) {
      state.plan.open = false;
      renderPlanPanel();
    }
    renderRecPanel();
    if (state.rec.open && !state.rec.data && !state.rec.loading) {
      loadRecommendations();
    }
  }

  /** 渲染推荐面板 */
  function renderRecPanel() {
    const panel = $('recPanel');
    if (!panel) return;
    panel.hidden = !state.rec.open;
    const btn = $('recToggle');
    if (btn) btn.classList.toggle('active', state.rec.open);

    const list = $('recList');
    const summary = $('recSummary');
    const blocked = $('recBlocked');
    if (!list) return;
    list.innerHTML = '';
    if (blocked) blocked.innerHTML = '';
    if (summary) summary.innerHTML = '';

    if (state.rec.loading) {
      list.innerHTML = '<div class="rec-empty">正在计算推荐…</div>';
      return;
    }
    if (state.rec.error) {
      list.innerHTML = `<div class="rec-empty rec-err">推荐加载失败：${esc(state.rec.error)}</div>`;
      return;
    }
    const data = state.rec.data;
    if (!data) {
      list.innerHTML = '<div class="rec-empty">还没有推荐数据</div>';
      return;
    }

    if (summary) {
      const meta = data.meta || {};
      summary.innerHTML =
        `<span class="rec-engine" title="${esc(meta.note || '')}">规则引擎</span>` +
        `<span class="rec-engine-meta">当前第 ${meta.currentSemester || '-'} 学期 · 候选 ${meta.candidates || 0} 门</span>` +
        `<div class="rec-summary-text">${esc(data.summary || '')}</div>`;
    }

    const items = data.items || [];
    if (!items.length) {
      list.innerHTML = '<div class="rec-empty">暂时没有可推荐的课程（可能已修完或都已选入计划）</div>';
    }
    for (const it of items) {
      const row = document.createElement('div');
      row.className = 'rec-item';
      row.dataset.courseId = it.courseId;
      const flags = [];
      if (it.failed) flags.push('<span class="rec-flag failed">挂科待重修</span>');
      if (it.ongoing) flags.push('<span class="rec-flag ongoing">在修</span>');
      const reasons = (it.reasons || [])
        .map((r) => `<li>${esc(r)}</li>`)
        .join('');
      row.innerHTML = `
        <div class="rec-head">
          <span class="rec-name">${esc(it.name)}</span>
          <span class="rec-score" title="排序分：越高越优先">${it.score}</span>
        </div>
        <div class="rec-meta">
          <span>${it.credit} 学分</span>
          <span>第 ${it.semester || '-'} 学期</span>
          <span>${esc(it.nature || '')}</span>
          ${flags.join('')}
        </div>
        <ul class="rec-reasons">${reasons}</ul>`;
      row.addEventListener('click', () => {
        const node = state.graph && state.graph.nodes.find((n) => n.id === it.courseId);
        // #21：推荐项点击 → 图谱滚动到该节点并高亮（"推荐体现到图谱"的入口之一）
        if (node) scrollToNode(node);
        if (state.selectedId === it.courseId) return;
        state.selectedId = it.courseId;
        applyHighlight();
        if (node) openDetail(node);
      });
      list.appendChild(row);
    }

    if (blocked && (data.blockedPreview || []).length) {
      const rows = data.blockedPreview
        .map(
          (b) =>
            `<div class="rec-blocked-row"><span>${esc(b.name)}</span>` +
            `<span class="rec-blocked-why">缺 ${b.unmetPrereqs.map(esc).join('、')}</span></div>`
        )
        .join('');
      blocked.innerHTML =
        `<h4>还被先修卡住（${data.blockedPreview.length} 门）</h4>${rows}`;
    }
  }

  // ---------- 视图操作 ----------
  /** 展开/收起选课计划侧栏。与推荐面板互斥（同一位置）。 */
  function togglePlanPanel() {
    state.plan.open = !state.plan.open;
    if (state.plan.open && state.rec.open) {
      state.rec.open = false;
      renderRecPanel();
    }
    renderPlanPanel();
    if (state.plan.open) loadRecommendations();
  }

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
    // 复位 = 回到初始状态，缩放也一并还原（否则"复位"只回滚了平移，
    // 让人以为没修好）
    state.zoom.value = 1;
    syncToggleButtons();
    closeDetail();
    renderLegend();
    render();
    updateZoomLabel();
    const sc = $('canvasScroll');
    sc.scrollTop = 0;
    sc.scrollLeft = 0;
  }

  function scrollToNode(node) {
    const sc = $('canvasScroll');
    if (!sc) return;
    // 用实际渲染尺寸换算，缩放后依然准确（render 里 width = 逻辑宽 × zoom）
    const scaleX = $('graph').getBoundingClientRect().width / state.graph.canvas.width;
    const scaleY = $('graph').getBoundingClientRect().height / state.graph.canvas.height;
    sc.scrollTo({
      left: Math.max(0, node.x * scaleX - sc.clientWidth / 2),
      top: Math.max(0, node.y * scaleY - sc.clientHeight / 2),
      behavior: 'smooth',
    });
  }

  // ============================================================
  //  灵动岛：折叠态 = 天气胶囊；展开 = 天气 + 10 天预报 + 月历 + 备忘
  // ============================================================

  const WEEKDAY_CN = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

  function initIsland() {
    const btn = $('islandBtn');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleIsland();
    });

    // 点浮层内部不应收起
    $('islandPanel').addEventListener('click', (e) => e.stopPropagation());

    // 点外部 / Esc 收起 —— 灵动岛的常见交互预期
    document.addEventListener('click', () => {
      if (state.island.open) toggleIsland(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.island.open) toggleIsland(false);
    });

    $('calPrev').addEventListener('click', () => shiftMonth(-1));
    $('calNext').addEventListener('click', () => shiftMonth(1));
    $('calToday').addEventListener('click', () => {
      const t = state.island.calendar && state.island.calendar.today;
      if (t) selectDate(t);
      loadCalendar();
    });
    $('memoAdd').addEventListener('click', addMemo);
    $('memoInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') addMemo();
    });

    loadWeather();
    loadCalendar();
  }

  function toggleIsland(force) {
    const open = force === undefined ? !state.island.open : force;
    state.island.open = open;
    $('islandPanel').hidden = !open;
    // hidden 与 .open 不能同时切换：先移除 hidden 才能让过渡动画生效
    requestAnimationFrame(() => {
      $('islandPanel').classList.toggle('open', open);
    });
    $('islandBtn').classList.toggle('open', open);
    $('islandBtn').setAttribute('aria-expanded', String(open));
    if (open) loadCalendar();
  }

  // ---------- 天气 ----------
  async function loadWeather() {
    try {
      const w = await api('/api/weather');
      state.island.weather = w;
      state.island.weatherError = null;
    } catch (err) {
      // 天气是附加信息：失败只降级显示，绝不打断页面
      state.island.weather = null;
      state.island.weatherError = err.message;
    }
    renderIslandCapsule();
    renderIslandWeather();
  }

  /** 折叠态胶囊：天气图标 + 天气 + 温度 */
  function renderIslandCapsule() {
    const w = state.island.weather;
    const dot = $('islandDot');
    const text = $('islandText');
    const btn = $('islandBtn');

    if (w && w.ok && w.current) {
      dot.textContent = w.current.icon;
      const t = w.current.temperature;
      text.textContent = `${w.current.text} ${t == null ? '--' : Math.round(t) + '°C'}`;
      btn.classList.remove('island-degraded');
      btn.title = `${w.location.name} · 体感 ${w.current.apparentTemperature ?? '--'}°C · 更新于 ${formatTime(w.fetchedAt)}`;
    } else {
      dot.textContent = '🌐';
      text.textContent = '天气不可用';
      btn.classList.add('island-degraded');
      btn.title = state.island.weatherError || '天气数据获取失败';
    }
  }

  function renderIslandWeather() {
    const box = $('ipWeather');
    const w = state.island.weather;

    if (!w || !w.ok || !w.current) {
      box.innerHTML =
        `<div class="ip-degraded-note">天气数据暂时获取不到，不影响图谱使用。` +
        `<br>${esc(state.island.weatherError || w && w.error || '未知原因')}</div>`;
      $('ipDays').innerHTML = '';
      return;
    }

    const c = w.current;
    box.innerHTML = `
      <span class="ip-w-icon">${esc(c.icon)}</span>
      <div class="ip-w-main">
        <span class="ip-w-temp">${c.temperature == null ? '--' : Math.round(c.temperature) + '°C'}</span>
        <span class="ip-w-desc">${esc(c.text)} · 体感 ${c.apparentTemperature == null ? '--' : Math.round(c.apparentTemperature) + '°C'}</span>
      </div>
      <div class="ip-w-meta">
        ${esc(w.location.name)}<br>
        湿度 ${c.humidity == null ? '--' : c.humidity + '%'} · 风 ${c.windSpeed == null ? '--' : c.windSpeed + 'km/h'}<br>
        ${w.stale ? '⚠️ 缓存数据' : '更新于 ' + formatTime(w.fetchedAt)}
      </div>`;

    // 未来天气：服务端返回多少天就显示多少天（当前 10 天，满足"至少七天"）
    const days = $('ipDays');
    days.innerHTML = '';
    for (const d of w.daily) {
      const el = document.createElement('button');
      el.className = 'ip-day' + (d.date === w.daily[0].date ? ' today' : '');
      el.type = 'button';
      el.dataset.date = d.date;
      const wd = weekdayOf(d.date);
      el.innerHTML = `
        <div class="d-week">${wd}</div>
        <div class="d-icon">${esc(d.icon)}</div>
        <div class="d-temp">${d.tempMax == null ? '--' : Math.round(d.tempMax) + '°'}</div>
        <div class="d-min">${d.tempMin == null ? '--' : Math.round(d.tempMin) + '°'}</div>`;
      el.title = `${d.date} ${d.text}${d.precipProb == null ? '' : ` · 降水概率 ${d.precipProb}%`}`;
      // 点某天 → 直接跳到日历里那一天，省得用户手动翻找
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        selectDate(d.date);
      });
      days.appendChild(el);
    }
  }

  // ---------- 日历 ----------
  async function loadCalendar(year, month) {
    const q = year && month ? `?year=${year}&month=${month}` : '';
    try {
      // 已登录 → 读自己那份（/api/me/calendar）；未登录 → 演示视图。
      // 路径不同但响应结构完全一致，所以下游渲染代码无需区分。
      const c = await api((auth.user ? '/api/me/calendar' : '/api/calendar') + q);
      state.island.calendar = c;
      if (!state.island.selectedDate) state.island.selectedDate = c.today;
      renderCalendar();
      await loadMemos();
      await loadDay();
    } catch (err) {
      $('calLabel').textContent = '日历加载失败';
      console.error(err);
    }
  }

  function shiftMonth(delta) {
    const c = state.island.calendar;
    if (!c) return;
    // 边界（跨年）由服务端算好，前端不重复判断
    const target = delta < 0 ? c.prev : c.next;
    loadCalendar(target.year, target.month);
  }

  function renderCalendar() {
    const c = state.island.calendar;
    if (!c) return;
    const g = c.grid;

    $('calLabel').textContent = g.label;

    const wd = $('calWeekdays');
    wd.innerHTML = '';
    for (const label of g.weekdayLabels) {
      const s = document.createElement('span');
      s.textContent = label;
      wd.appendChild(s);
    }

    const memoDates = new Set(c.memoDates || []);
    const grid = $('calGrid');
    grid.innerHTML = '';
    for (const cell of g.cells) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className =
        'ip-cell' +
        (cell.inMonth ? '' : ' out') +
        (cell.isToday ? ' today' : '') +
        (cell.date === state.island.selectedDate ? ' selected' : '');
      el.dataset.date = cell.date;
      // 有校历事件/假期/考试的日子整体加个底色，靠颜色区分"这天特殊"
      if (cell.periodKind === 'break') el.classList.add('kind-break');
      else if (cell.periodKind === 'exam') el.classList.add('kind-exam');
      el.textContent = String(cell.day);
      el.setAttribute('aria-label', cell.date);
      if (cell.hasCourse) {
        // 有课：左侧一条竖线 + 课程数（多于 1 门时显示数字）
        const bar = document.createElement('span');
        bar.className = 'cell-course';
        el.appendChild(bar);
      }
      if (memoDates.has(cell.date)) {
        const dot = document.createElement('span');
        dot.className = 'cell-dot';
        el.appendChild(dot);
      }
      // 悬停提示：日期 + 教学周 + 课程数 + 校历事件首条
      const tips = [cell.date];
      if (cell.weekNo !== null && cell.weekNo !== undefined) tips.push(`第 ${cell.weekNo} 教学周`);
      if (cell.courseCount) tips.push(`${cell.courseCount} 门课`);
      if (cell.eventBrief) tips.push(cell.eventBrief);
      el.title = tips.join(' · ');
      el.addEventListener('click', () => selectDate(cell.date));
      grid.appendChild(el);
    }
  }

  function selectDate(date) {
    const c = state.island.calendar;
    state.island.selectedDate = date;

    // 目标日期不在当前网格里（典型来源：点了跨月的天气条，如 12 月视图里点 1.7），
    // 必须先把日历翻到该日期所在的月份。
    // 否则会出现"备忘面板已切到 2027-01-07、日历却仍停在 12 月且没有任何高亮"，
    // 用户会以为点击没生效 —— 这个不一致是实测复现过的。
    const inGrid = !!(c && c.grid && c.grid.cells.some((cell) => cell.date === date));
    if (!inGrid) {
      const [y, m] = date.split('-').map(Number);
      loadCalendar(y, m); // 内部会 renderCalendar + loadMemos + loadDay
      return;
    }

    renderCalendar();
    loadMemos();
    loadDay();
  }

  // ---------- 备忘录 ----------
  /** 备忘接口前缀：登录后用自己那份，未登录用演示数据 */
  function memoBase() {
    return auth.user ? '/api/me/memos' : '/api/memos';
  }

  async function loadMemos() {
    const date = state.island.selectedDate;
    if (!date) return;
    try {
      const r = await api(`${memoBase()}?from=${encodeURIComponent(date)}&to=${encodeURIComponent(date)}`);
      state.island.memos = r.memos || [];
    } catch (err) {
      state.island.memos = [];
      setMemoHint('备忘读取失败：' + err.message, 'error');
    }
    renderMemos();
  }

  // ---------- 当日课程 + 校历事件 ----------
  // 与月视图分开请求（见服务端 /api/day 的注释）：
  // 月视图只要"有没有课"，点开某天才需要完整列表。
  async function loadDay() {
    const date = state.island.selectedDate;
    if (!date) return;
    try {
      const d = await api(`${auth.user ? '/api/me/day' : '/api/day'}?date=${encodeURIComponent(date)}`);
      state.island.day = d;
    } catch (err) {
      // 课程/校历是附加信息，失败不能让备忘也用不了
      state.island.day = null;
      console.error(err);
    }
    renderDay();
  }

  function renderDay() {
    const d = state.island.day;
    const date = state.island.selectedDate;

    const list = $('dayCourseList');
    list.innerHTML = '';
    const sessions = (d && d.sessions) || [];

    if (!sessions.length) {
      list.innerHTML = '<div class="ip-empty">这一天没有课</div>';
    } else {
      for (const s of sessions) {
        const el = document.createElement('div');
        el.className = 'ip-course';
        const time = document.createElement('span');
        time.className = 'ic-time';
        time.textContent = s.periodLabel || '';
        const main = document.createElement('span');
        main.className = 'ic-main';
        const nm = document.createElement('span');
        nm.className = 'ic-name';
        nm.textContent = s.name; // textContent：课程名来自外部 JSON
        main.appendChild(nm);
        const meta = document.createElement('span');
        meta.className = 'ic-meta';
        const bits = [];
        if (s.location) bits.push(s.location);
        if (s.teacher) bits.push(s.teacher);
        meta.textContent = bits.join(' · ');
        main.appendChild(meta);
        el.appendChild(time);
        el.appendChild(main);
        if (s.kind && s.kind !== 'lecture') {
          const tag = document.createElement('span');
          tag.className = 'ic-tag ic-tag-' + s.kind;
          tag.textContent = s.kindLabel;
          el.appendChild(tag);
        }
        list.appendChild(el);
      }
    }

    // 标题带上教学周，便于确认"现在是第几周"
    const wk = d && d.week;
    $('dayCourseTitle').textContent =
      wk && wk.numeric !== null && wk.numeric !== undefined
        ? `当日课程 · 第 ${wk.numeric} 教学周`
        : '当日课程';

    const evList = $('dayEventList');
    evList.innerHTML = '';
    const events = (d && d.events) || [];
    if (!events.length) {
      evList.innerHTML = '<div class="ip-empty">这一天没有校历事件</div>';
    } else {
      for (const e of events) {
        const el = document.createElement('div');
        el.className = 'ip-event';
        const dot = document.createElement('span');
        dot.className = 'ie-dot' + (d && d.periodKind ? ' ie-' + d.periodKind : '');
        const t = document.createElement('span');
        t.className = 'ie-text';
        t.textContent = e.content;
        el.appendChild(dot);
        el.appendChild(t);
        evList.appendChild(el);
      }
    }

    $('dayEventSec').hidden = false;
    // 选中的日期本身也要出现在备忘标题里（既有行为，测试依赖）
    if (date) $('memoTitle').textContent = `${date} 的备忘`;
  }

  function renderMemos() {
    const date = state.island.selectedDate;
    $('memoTitle').textContent = date ? `${date} 的备忘` : '选择日期';

    const list = $('memoList');
    list.innerHTML = '';
    const memos = state.island.memos;

    if (!memos.length) {
      list.innerHTML = '<div class="ip-memo-empty">这一天还没有备忘</div>';
      return;
    }
    for (const m of memos) {
      const el = document.createElement('div');
      el.className = 'ip-memo-item';
      el.dataset.id = m.id;
      const t = document.createElement('span');
      t.className = 'mi-text';
      t.textContent = m.text; // textContent 而非 innerHTML：备忘是用户输入
      const del = document.createElement('button');
      del.className = 'mi-del';
      del.type = 'button';
      del.textContent = '×';
      del.title = '删除';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        removeMemo(m.id);
      });
      el.appendChild(t);
      el.appendChild(del);
      list.appendChild(el);
    }
  }

  async function addMemo() {
    const input = $('memoInput');
    const text = input.value.trim();
    const date = state.island.selectedDate;
    if (!date) return setMemoHint('请先选择日期', 'error');
    if (!text) return;

    $('memoAdd').disabled = true;
    try {
      await apiSend(memoBase(), 'POST', { date, text });
      input.value = '';
      setMemoHint('已添加', 'ok');
      await loadMemos();
      // 圆点状态变了，日历要跟着重画
      await refreshMemoDates();
    } catch (err) {
      setMemoHint('添加失败：' + err.message, 'error');
    } finally {
      $('memoAdd').disabled = false;
    }
  }

  async function removeMemo(id) {
    const date = state.island.selectedDate;
    try {
      await apiSend(`${memoBase()}/${encodeURIComponent(date)}/${encodeURIComponent(id)}`, 'DELETE');
      setMemoHint('已删除', 'ok');
      await loadMemos();
      await refreshMemoDates();
    } catch (err) {
      setMemoHint('删除失败：' + err.message, 'error');
    }
  }

  /** 只刷新"哪些日期有备忘"，不重算整月网格 */
  async function refreshMemoDates() {
    const c = state.island.calendar;
    if (!c) return;
    try {
      const r = await api(`${memoBase()}?from=${c.prefill.from}&to=${c.prefill.to}`);
      const dates = new Set(r.memos.map((m) => m.date));
      c.memoDates = Array.from(dates);
      c.memoCount = r.count;
      renderCalendar();
    } catch {
      /* 圆点刷新失败不影响主流程 */
    }
  }

  let _hintTimer = null;
  function setMemoHint(msg, kind) {
    const el = $('memoHint');
    el.textContent = msg;
    el.className = 'ip-memo-hint' + (kind ? ' ' + kind : '');
    if (_hintTimer) clearTimeout(_hintTimer);
    _hintTimer = setTimeout(() => {
      el.textContent = '备忘保存在本机服务端，换浏览器也还在。';
      el.className = 'ip-memo-hint';
    }, 2500);
  }

  // ---------- 日期小工具 ----------
  /** 'YYYY-MM-DD' → 中文星期。用 UTC 构造避免时区偏移。 */
  function weekdayOf(dateKey) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const idx = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
    return WEEKDAY_CN[idx];
  }

  function formatTime(iso) {
    if (!iso) return '--';
    const dt = new Date(iso);
    if (isNaN(dt.getTime())) return '--';
    return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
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
    // #22：悬停推荐课也能看到推荐标记（不再显示名次与排序分）
    const recInfo = recommendationFor(node.id);
    const recLine = recInfo ? '<div class="tt-rec">★ 推荐课程</div>' : '';
    tip.innerHTML =
      `<div class="tt-title">${esc(node.name)}</div>` +
      `<div class="tt-sub">${esc(sub)}</div>${recLine}`;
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

  // ---------- 校园通知（学校官网：通知公告 / 重要活动） ----------
  // 数据来自官网公开页面，由服务端 /api/notices 抓取并缓存。
  // 与账户无关：未登录也能看（属公开信息）。
  // 官网不可达时由服务端降级返回，这里只负责把"读不到"如实显示出来。

  /** 拉取通知（可选 force 绕过服务端缓存） */
  async function loadNotices(force) {
    state.notices.loading = true;
    if (force) state.notices.error = null;
    renderNotices();
    try {
      const data = await api('/api/notices' + (force ? '?force=1' : ''));
      state.notices.data = data;
      state.notices.error = null;
      // 默认选中第一个有内容的栏目
      if (!state.notices.activeKey) {
        const first = (data.sections || []).find((s) => s.items && s.items.length);
        state.notices.activeKey = first ? first.key : (data.sections || [])[0] && data.sections[0].key;
      }
    } catch (err) {
      state.notices.error = err.message || String(err);
      state.notices.data = state.notices.data || null;
    } finally {
      state.notices.loading = false;
      renderNotices();
    }
  }

  /** 打开/关闭通知侧栏。首次打开才去拉数据（避免无谓请求）。 */
  function toggleNoticePanel(force) {
    const next = force === undefined ? !state.notices.open : !!force;
    state.notices.open = next;
    const panel = $('noticePanel');
    if (panel) panel.hidden = !next;
    const btn = $('noticeToggle');
    if (btn) {
      // 与天气胶囊一致：打开时用 .open 变主色（.island.open 的样式），
      // 同时保留 .active 供旧测试/语义使用。
      btn.classList.toggle('open', next);
      btn.classList.toggle('active', next);
      btn.setAttribute('aria-expanded', String(next));
    }
    if (next && !state.notices.data && !state.notices.loading) loadNotices(false);
    else if (next) renderNotices();
  }

  /** 当前选中栏目 */
  function activeNoticeSection() {
    const d = state.notices.data;
    if (!d || !Array.isArray(d.sections)) return null;
    return d.sections.find((s) => s.key === state.notices.activeKey) || d.sections[0] || null;
  }

  /** 渲染：页签 + 条目列表 + 底部 */
  function renderNotices() {
    if (!state.notices.open) return;
    const d = state.notices.data;

    // 更新时间
    const upd = $('noticeUpdated');
    if (upd) {
      upd.textContent = d && d.fetchedAt
        ? '更新于 ' + new Date(d.fetchedAt).toLocaleString('zh-CN', { hour12: false })
        : '';
    }

    // 栏目标签
    const tabs = $('noticeTabs');
    if (tabs) {
      tabs.innerHTML = '';
      for (const s of (d && d.sections) || []) {
        const b = document.createElement('button');
        b.className = 'notice-tab' + (s.key === state.notices.activeKey ? ' active' : '');
        b.type = 'button';
        b.textContent = `${s.label}${s.count ? ` (${s.count})` : ''}`;
        b.addEventListener('click', () => {
          state.notices.activeKey = s.key;
          renderNotices();
        });
        tabs.appendChild(b);
      }
    }

    const body = $('noticeBody');
    if (!body) return;

    if (state.notices.loading && !d) {
      body.innerHTML = '<div class="notice-empty">正在读取学校官网…</div>';
      return;
    }
    if (state.notices.error && !d) {
      body.innerHTML = `<div class="notice-err">暂时读不到学校官网：${esc(state.notices.error)}<br>不影响其它功能；稍后可点「刷新」重试。</div>`;
      return;
    }
    if (!d) {
      body.innerHTML = '<div class="notice-empty">点「刷新」读取学校官网的通知。</div>';
      return;
    }

    const sec = activeNoticeSection();
    body.innerHTML = '';

    // 部分失败要显式说明（不能假装"没有通知"）
    if (d.degraded) {
      const warn = document.createElement('div');
      warn.className = 'notice-err';
      warn.textContent = (d.errors && d.errors.length ? d.errors.join('；') : '部分栏目暂时读不到') +
        '。下面显示的是能取到的内容。';
      body.appendChild(warn);
    }

    if (!sec) {
      body.innerHTML += '<div class="notice-empty">没有可显示的栏目。</div>';
      return;
    }
    if (sec.error) {
      const err = document.createElement('div');
      err.className = 'notice-err';
      err.textContent = `「${sec.label}」暂时读不到：${sec.error}`;
      body.appendChild(err);
    }
    if (sec.warning) {
      const warn = document.createElement('div');
      warn.className = 'notice-err';
      warn.textContent = sec.warning;
      body.appendChild(warn);
    }
    if (!sec.items || !sec.items.length) {
      const empty = document.createElement('div');
      empty.className = 'notice-empty';
      empty.textContent = sec.error ? '' : '该栏目暂时没有条目。';
      body.appendChild(empty);
      return;
    }

    for (const it of sec.items) {
      const a = document.createElement('a');
      a.className = 'notice-item';
      a.href = it.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';

      const title = document.createElement('div');
      title.className = 'ni-title';
      title.textContent = it.title;
      a.appendChild(title);

      const meta = document.createElement('div');
      meta.className = 'ni-meta';
      const dt = document.createElement('span');
      dt.className = 'ni-date';
      dt.textContent = it.date || '日期未知';
      meta.appendChild(dt);
      // 近 7 天的条目标 «新»，帮用户快速看到新东西
      if (it.date) {
        const days = (Date.now() - new Date(it.date + 'T00:00:00').getTime()) / 86400000;
        if (days >= 0 && days <= 7) {
          const nb = document.createElement('span');
          nb.className = 'ni-new';
          nb.textContent = '新';
          meta.appendChild(nb);
        }
      }
      a.appendChild(meta);

      if (it.summary) {
        const sum = document.createElement('div');
        sum.className = 'ni-sum';
        sum.textContent = it.summary;
        a.appendChild(sum);
      }
      body.appendChild(a);
    }

    // 官网"查看更多"链接随栏目变化
    const more = $('noticeMore');
    if (more) {
      more.href = sec.url || 'https://www.zstu.edu.cn/';
      more.textContent = `到「${sec.label}」栏目看更多 ›`;
    }
  }

  /** 绑定通知面板的交互 */
  function initNotices() {
    const btn = $('noticeToggle');
    if (btn) btn.addEventListener('click', () => toggleNoticePanel());
    const close = $('noticeClose');
    if (close) close.addEventListener('click', () => toggleNoticePanel(false));
    const refresh = $('noticeRefresh');
    if (refresh) {
      refresh.addEventListener('click', async () => {
        refresh.disabled = true;
        try { await loadNotices(true); } finally { refresh.disabled = false; }
      });
    }
    // Esc 关闭（与其它面板一致）
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && state.notices.open) toggleNoticePanel(false);
    });
  }

  document.addEventListener('DOMContentLoaded', init);

  /**
   * 自动化测试钩子。
   *
   * 只暴露"切换演示学生"与"按当前登录态重取数据"两件事 ——
   * 因为 #19 之后顶栏的"演示身份"下拉被删掉了，身份由登录态决定，
   * 回归脚本需要一种不依赖界面文案的方式来切换。
   *
   * 真实用户路径仍是：右上角「登录」→ 点三个演示学生之一。
   * 这里不绕过任何权限：loginDemo 走的还是同一个 /api/login。
   */
  window.__javis = {
    loginDemo: (account) => loginAs(account, account),
    logout: () => doLogout(),
    reload: () => reloadStudentData(),
    openAuth,
  };
})();
