/**
 * 当前账户自己的数据路由（/api/me/*）
 *
 * 为什么用 /api/me/* 而不是改造原有端点：
 *   原有 /api/calendar、/api/day、/api/students/:id/* 是"演示身份"视图，
 *   由 MockProvider 提供数据，已被大量测试与截图脚本依赖。
 *   多账户是**新增能力**，沿用项目一贯的"附加功能不影响原有功能"原则：
 *   新增一组按登录账号取数的端点，前端登录后用这组；
 *   未登录时仍走原有端点（演示数据）。这样既不破坏既有行为，
 *   也不会出现"登录后看到别人数据"的混乱。
 *
 * 身份来自服务端会话（req.user），**绝不接受 URL/body 里的用户名**，
 * 否则任何人都能读别人的备忘录。
 *
 * 路由清单（全部要求登录）：
 *   GET    /api/me                        我的概要
 *   GET    /api/me/calendar?year&month    我的月历（含我的课表/校历/**我的**备忘）
 *   GET    /api/me/day?date=              我的某天详情
 *   GET    /api/me/memos?from&to          我的备忘录
 *   POST   /api/me/memos                  新增备忘
 *   DELETE /api/me/memos/:date/:id        删除备忘
 *   GET    /api/me/schedule               我的课表（原始 JSON）
 *   GET    /api/me/calendar/raw           我的校历（原始 JSON）
 *   GET    /api/me/plan                   我的培养方案图谱
 *   GET    /api/me/state                  我的修读状态层（图谱着色用）
 *   GET    /api/me/gap                    我的毕业缺口
 *   GET    /api/me/recommendations        我的先修课程推荐（规则引擎，可解释）
 *   GET    /api/me/plans                  我的选课计划
 *   POST   /api/me/plans                  新建选课计划
 *   GET    /api/me/plans/:planId          单个计划
 *   DELETE /api/me/plans/:planId          删除计划
 *   POST   /api/me/plans/:planId/activate 激活计划
 *   POST   /api/me/plans/:planId/name     重命名
 *   POST   /api/me/plans/:planId/courses  增删课程
 *   POST   /api/me/plans/:planId/duplicate 复制
 */

const fs = require('fs');

const core = require('../../../packages/kg-core/src');
const usersStore = require('../../../packages/providers/src/users-store');
const uctx = require('../../../packages/providers/src/user-context');
const Auth = require('./auth');
const { sendJson, sendError, readJsonBody } = require('./http-util');

/** 取当前账户上下文（未登录时由调用方先拦下） */
function ctxOf(req) {
  return uctx.forUser(req.user.username);
}

/** 我的概要 */
function meSummary(req) {
  const ctx = ctxOf(req);
  const plan = ctx.plan();
  return {
    user: req.user,
    loggedIn: true,
    isAdmin: Auth.isAdmin(req),
    roles: usersStore.ROLES,
    dataDir: ctx.username,
    hasOwnCalendar: fs.existsSync(ctx.calendarPath),
    hasOwnSchedule: ctx.hasSchedule(),
    plan: {
      planId: plan.planId,
      majorName: plan.majorName,
      nodeCount: (plan.nodes || []).length,
      isBlank: plan.version === 'blank',
    },
    memoCount: ctx.memos.list().length,
    planCount: ctx.plans.listFor(req.user.username).length,
  };
}

/** 我的修读状态层（与 /api/students/:id/state 同构，但数据来自我自己的 records.json） */
function meState(req) {
  const ctx = ctxOf(req);
  const plan = ctx.plan();
  const records = ctx.records();

  const states = {};
  for (const [cid, rec] of Object.entries(records)) {
    const node = (plan.nodes || []).find((n) => n.id === cid);
    if (!node) continue;
    states[cid] = {
      status: rec.status,
      state: core.nodeState(node, rec),
      score: rec.score ?? null,
      gpa: rec.gpa ?? null,
      semester: rec.semester ?? null,
      retake: !!rec.retake,
    };
  }

  return {
    student: req.user,
    planId: plan.planId,
    asOf: new Date().toISOString(),
    states,
    summary: core.summarize(plan.nodes || [], records),
    colors: core.STATE_COLORS,
  };
}

/** 我的毕业缺口（与 /api/students/:id/gap 同构） */
function meGap(req) {
  const ctx = ctxOf(req);
  const plan = ctx.plan();
  const records = ctx.records();
  const blocked = core.blockedByPrereq(plan.nodes || [], plan.edges || [], records);
  return {
    student: req.user,
    planId: plan.planId,
    gap: core.computeGap(plan, records, blocked),
  };
}

/**
 * 我的先修推荐。
 *
 * 输入：培养方案 + 我的修读记录 + 当前激活选课计划里已选的课 + 各选修组还差多少学分。
 * 输出：可解释的推荐清单（每条带 reasons），不调用任何外部模型或接口。
 */
function meRecommendations(req, query) {
  const ctx = ctxOf(req);
  const plan = ctx.plan();
  const records = ctx.records();
  const uid = req.user.username;

  const plans = ctx.plans.ensureDefault(uid);
  const active = plans.find((p) => p.active) || plans[0] || { courseIds: [] };
  const pickedIds = Array.isArray(active.courseIds) ? active.courseIds : [];

  // 每个选修组"还差多少学分"：口径统一由 kg-core 提供，避免前端/服务端各算一套
  const groupNeeds = core.evaluateGroupNeeds(plan, records, pickedIds);

  const limit = parseInt(query.get('limit'), 10);
  return {
    student: req.user,
    planId: plan.planId,
    ...core.recommendCourses(plan, records, {
      pickedIds,
      groupNeeds,
      limit: Number.isFinite(limit) ? limit : 8,
    }),
    disclaimer: '基于培养方案先修关系与修读记录的确定性规则推荐，非教务系统正式结论',
  };
}

/** 我的月历（网格 + 我的课/校历/备忘） */
function meCalendar(req, query) {
  const ctx = ctxOf(req);
  const today = core.todayKey();
  const [ty, tm] = today.split('-').map(Number);
  let year = parseInt(query.get('year'), 10);
  let month = parseInt(query.get('month'), 10);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    year = ty;
    month = tm;
  }

  const grid = core.buildMonthGrid(year, month, { today });
  const from = grid.cells[0].date;
  const to = grid.cells[grid.cells.length - 1].date;

  const school = ctx.school();
  const withMemos = ctx.memos.datesWithMemos(from, to);
  const courseDates = core.datesWithSessions(school.schedule, from, to);
  const marks = core.monthMarks(school.calendar, from, to);

  for (const cell of grid.cells) {
    const evs = core.eventsOn(school.calendar, cell.date);
    const wk = core.weekInfoOf(school.calendar, cell.date);
    cell.events = evs.map((e) => e.content);
    cell.weekNo = wk ? wk.weekNo : null;
    cell.periodKind = core.periodKindOf(school.calendar, cell.date);
    cell.hasCourse = courseDates.has(cell.date);
    cell.courseCount = cell.hasCourse ? core.sessionsOn(school.schedule, cell.date).length : 0;
    cell.eventBrief = evs.length ? evs[0].content : '';
    void marks;
  }

  return {
    today,
    grid,
    prefill: { from, to },
    memoDates: Array.from(withMemos),
    memoCount: ctx.memos.list({ from, to }).length,
    prev: core.addMonths(year, month, -1),
    next: core.addMonths(year, month, 1),
    school: {
      degraded: school.degraded,
      calendarTitle: school.calendar.title,
      calendarTerm: school.calendar.terms.length ? school.calendar.terms[0].name : '',
      scheduleTitle: school.schedule.title,
      scheduleTerm: school.schedule.term,
      sources: school.sources,
      courseDateCount: courseDates.size,
      scheduleMissing: !!school.scheduleMissing,
    },
    sensitivity: 'P1_USER',
    generatedAt: new Date().toISOString(),
  };
}

/** 我的某天详情 */
function meDay(req, query) {
  const ctx = ctxOf(req);
  const date = query.get('date') || core.todayKey();
  if (!core.isValidDateKey(date)) return { error: `参数 date 不是合法日期: ${date}` };

  const school = ctx.school();
  const sessions = core.sessionsOn(school.schedule, date);
  const events = core.eventsOn(school.calendar, date);
  const week = core.weekInfoOf(school.calendar, date);
  const term = core.currentTerm(school.calendar, date);
  const memos = ctx.memos.list({ from: date, to: date });

  return {
    date,
    weekday: core.calendarWeekday(date),
    sessions,
    events,
    week,
    periodKind: core.periodKindOf(school.calendar, date),
    vacation: core.vacationOn(school.calendar, date),
    term: term ? term.name : '',
    memos,
    school: {
      degraded: school.degraded,
      sources: school.sources,
      calendarWarnings: school.calendar.warnings || [],
      scheduleMissing: !!school.scheduleMissing,
    },
    sensitivity: 'P1_USER',
  };
}

/**
 * 处理 /api/me/* 路由。
 * @returns {boolean|Promise<boolean>} true = 已处理
 */
async function handle(req, res, pathname, query, method) {
  // ★ 边界必须按"路径段"判断，不能用 startsWith('/api/me')：
  //   '/api/memos'.startsWith('/api/me') === true，
  //   会把既有的备忘录端点数吞掉并一律回 401（实测踩过这个坑）。
  if (pathname !== '/api/me' && pathname !== '/api/me/' && !pathname.startsWith('/api/me/')) {
    return false;
  }

  // ---------- 概要 ----------
  // 这一个端点**不要求登录**：页面加载时必须先问"我是谁"，
  // 未登录时返回 200 + user:null 而不是 401。
  // 若返回 401，浏览器控制台会对每次页面加载都记一条红色错误，
  // 看起来像故障，其实只是"还没登录"这种正常状态。
  if (pathname === '/api/me' || pathname === '/api/me/') {
    if (!req.user) {
      return sendJson(res, 200, {
        user: null,
        loggedIn: false,
        isAdmin: false,
        roles: usersStore.ROLES,
      }, { 'Cache-Control': 'no-store' }), true;
    }
    return sendJson(res, 200, meSummary(req), { 'Cache-Control': 'no-store' }), true;
  }

  // 其余 /api/me/* 都涉及私有数据，必须登录
  if (!Auth.requireLogin(req, res, sendError)) return true;

  // ---------- 月历 ----------
  if (pathname === '/api/me/calendar' && method === 'GET') {
    return sendJson(res, 200, meCalendar(req, query), { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 校历原始 JSON ----------
  if (pathname === '/api/me/calendar/raw' && method === 'GET') {
    const ctx = ctxOf(req);
    const school = ctx.school();
    return sendJson(res, 200, {
      calendar: school.calendar,
      warnings: school.calendar.warnings || [],
    }, { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 某天 ----------
  if (pathname === '/api/me/day' && method === 'GET') {
    const out = meDay(req, query);
    if (out.error) return sendError(res, 400, out.error), true;
    return sendJson(res, 200, out, { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 课表原始 JSON ----------
  if (pathname === '/api/me/schedule' && method === 'GET') {
    const ctx = ctxOf(req);
    const school = ctx.school();
    return sendJson(res, 200, {
      schedule: school.schedule,
      scheduleMissing: !!school.scheduleMissing,
    }, { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 培养方案图谱 ----------
  if (pathname === '/api/me/plan' && method === 'GET') {
    const ctx = ctxOf(req);
    return sendJson(res, 200, { plan: ctx.plan() }, { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 我的修读状态层 ----------
  if (pathname === '/api/me/state' && method === 'GET') {
    return sendJson(res, 200, meState(req), { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 我的毕业缺口 ----------
  if (pathname === '/api/me/gap' && method === 'GET') {
    return sendJson(res, 200, meGap(req), { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 我的先修课程推荐 ----------
  if (pathname === '/api/me/recommendations' && method === 'GET') {
    return sendJson(res, 200, meRecommendations(req, query), { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 备忘录 ----------
  if (pathname === '/api/me/memos') {
    const ctx = ctxOf(req);
    if (method === 'GET') {
      const from = query.get('from') || undefined;
      const to = query.get('to') || undefined;
      for (const [k, v] of [['from', from], ['to', to]]) {
        if (v !== undefined && !core.isValidDateKey(v)) {
          return sendError(res, 400, `参数 ${k} 不是合法日期: ${v}`), true;
        }
      }
      const memos = ctx.memos.list({ from, to });
      return sendJson(res, 200, { memos, count: memos.length, version: 1 }, {
        'Cache-Control': 'no-store',
      }), true;
    }
    if (method === 'POST') {
      let body;
      try { body = await readJsonBody(req); }
      catch (e) { return sendError(res, 400, e.message), true; }
      const r = ctx.memos.add(body);
      if (!r.ok) return sendError(res, 400, r.error, { code: r.code }), true;
      return sendJson(res, 201, { ok: true, memo: r.memo, total: r.total }, {
        'Cache-Control': 'no-store',
      }), true;
    }
  }

  let m = pathname.match(/^\/api\/me\/memos\/(\d{4}-\d{2}-\d{2})\/([^/]+)$/);
  if (m && method === 'DELETE') {
    const ctx = ctxOf(req);
    const r = ctx.memos.remove(m[1], decodeURIComponent(m[2]));
    if (!r.ok) {
      return sendError(res, r.code === 'NOT_FOUND' ? 404 : 400, r.error, { code: r.code }), true;
    }
    return sendJson(res, 200, { ok: true, removed: r.removed, total: r.total }, {
      'Cache-Control': 'no-store',
    }), true;
  }

  // ---------- 选课计划 ----------
  const uid = req.user.username;

  if (pathname === '/api/me/plans') {
    const ctx = ctxOf(req);
    if (method === 'GET') {
      const list = ctx.plans.ensureDefault(uid);
      const plan = ctx.plan();
      const enriched = list.map((p) => ({
        ...p,
        evaluation: core.evaluateSelection(plan, p.courseIds),
      }));
      return sendJson(res, 200, {
        studentId: uid,
        plans: enriched,
        maxPlans: ctx.plans.MAX_PLANS_PER_STUDENT,
        activeId: (list.find((p) => p.active) || list[0] || {}).id || null,
        isDraft: true,
        disclaimer: '选课计划为个人预案，不代表教务系统正式选课结果',
      }, { 'Cache-Control': 'no-store' }), true;
    }
    if (method === 'POST') {
      let body;
      try { body = await readJsonBody(req); }
      catch (e) { return sendError(res, 400, e.message), true; }
      const r = ctx.plans.create(uid, body);
      if (!r.ok) {
        return sendError(res, r.code === 'LIMIT_PLANS' ? 409 : 400, r.error, { code: r.code }), true;
      }
      return sendJson(res, 201, { ok: true, plan: r.plan }, { 'Cache-Control': 'no-store' }), true;
    }
  }

  m = pathname.match(/^\/api\/me\/plans\/([^/]+)$/);
  if (m) {
    const ctx = ctxOf(req);
    const planId = decodeURIComponent(m[1]);
    if (method === 'GET') {
      const p = ctx.plans.getById(uid, planId);
      if (!p) return sendError(res, 404, '未找到该计划'), true;
      return sendJson(res, 200, {
        plan: p,
        evaluation: core.evaluateSelection(ctx.plan(), p.courseIds),
        isDraft: true,
      }, { 'Cache-Control': 'no-store' }), true;
    }
    if (method === 'DELETE') {
      const r = ctx.plans.remove(uid, planId);
      if (!r.ok) return sendError(res, 400, r.error, { code: r.code }), true;
      return sendJson(res, 200, { ok: true, ...r }, { 'Cache-Control': 'no-store' }), true;
    }
    if (method === 'PATCH') {
      let body = {};
      try { body = await readJsonBody(req); }
      catch (e) { return sendError(res, 400, e.message), true; }
      // 与 /api/students/:id/plans/:id 保持完全一致的语义，
      // 前端切换账号后只需要换 URL 前缀，不用改逻辑。
      if (typeof body.name === 'string') {
        const r = ctx.plans.rename(uid, planId, body.name);
        if (!r.ok) return sendError(res, 400, r.error, { code: r.code }), true;
        return sendJson(res, 200, { ok: true, plan: r.plan }, { 'Cache-Control': 'no-store' }), true;
      }
      if (body.active === true) {
        const r = ctx.plans.activate(uid, planId);
        if (!r.ok) return sendError(res, 404, r.error, { code: r.code }), true;
        return sendJson(res, 200, { ok: true, plan: r.plan }, { 'Cache-Control': 'no-store' }), true;
      }
      if (Array.isArray(body.courseIds)) {
        const r = ctx.plans.setCourses(uid, planId, body.courseIds);
        if (!r.ok) return sendError(res, 400, r.error, { code: r.code }), true;
        return sendJson(res, 200, {
          ok: true,
          plan: r.plan,
          evaluation: core.evaluateSelection(ctx.plan(), r.plan.courseIds),
        }, { 'Cache-Control': 'no-store' }), true;
      }
      return sendError(res, 400, '请求体需包含 name / active / courseIds 之一'), true;
    }
  }

  // 单门课程预选/退选（带规则校验，与演示端点同口径）
  m = pathname.match(/^\/api\/me\/plans\/([^/]+)\/courses$/);
  if (m && method === 'POST') {
    const ctx = ctxOf(req);
    const planId = decodeURIComponent(m[1]);
    const target = ctx.plans.getById(uid, planId);
    if (!target) return sendError(res, 404, '未找到该计划'), true;

    let body = {};
    try { body = await readJsonBody(req); }
    catch (e) { return sendError(res, 400, e.message), true; }
    const plan = ctx.plan();

    // 两种写法都支持：
    //   { courseId, picked }  —— 单门课点选/退选（前端图上一个节点一次提交）
    //   { courseIds: [...] }  —— 整份计划整体覆盖（批量脚本/导入用）
    if (Array.isArray(body.courseIds)) {
      const r = ctx.plans.setCourses(uid, planId, body.courseIds);
      if (!r.ok) return sendError(res, 400, r.error, { code: r.code }), true;
      return sendJson(res, 200, {
        ok: true,
        plan: r.plan,
        evaluation: core.evaluateSelection(plan, r.plan.courseIds),
      }, { 'Cache-Control': 'no-store' }), true;
    }

    const courseId = String(body.courseId || '').trim();
    const picked = body.picked !== false;
    if (!courseId) return sendError(res, 400, '缺少 courseId'), true;

    if (picked) {
      const check = core.canPick(plan, target.courseIds, courseId);
      if (!check.ok) {
        return sendError(res, check.code === 'ALREADY_PICKED' ? 409 : 400, check.reason, {
          code: check.code,
          conflicting: check.conflicting || null,
        }), true;
      }
    }

    const r = ctx.plans.toggleCourse(uid, planId, courseId, picked);
    if (!r.ok) return sendError(res, 400, r.error, { code: r.code }), true;
    return sendJson(res, 200, {
      ok: true,
      plan: r.plan,
      evaluation: core.evaluateSelection(plan, r.plan.courseIds),
    }, { 'Cache-Control': 'no-store' }), true;
  }

  m = pathname.match(/^\/api\/me\/plans\/([^/]+)\/(activate|name|courses|duplicate)$/);
  if (m && method === 'POST') {
    const ctx = ctxOf(req);
    const planId = decodeURIComponent(m[1]);
    const action = m[2];
    let body = {};
    try { body = await readJsonBody(req); }
    catch (e) { return sendError(res, 400, e.message), true; }

    let r;
    if (action === 'activate') r = ctx.plans.activate(uid, planId);
    else if (action === 'name') r = ctx.plans.rename(uid, planId, body.name);
    else if (action === 'duplicate') r = ctx.plans.duplicate(uid, planId);
    else r = ctx.plans.setCourses(uid, planId, body.courseIds);

    if (!r.ok) return sendError(res, 400, r.error, { code: r.code }), true;
    return sendJson(res, 200, { ok: true, ...r }, { 'Cache-Control': 'no-store' }), true;
  }

  // 单个课程的勾选/取消
  m = pathname.match(/^\/api\/me\/plans\/([^/]+)\/course\/([^/]+)$/);
  if (m && method === 'POST') {
    const ctx = ctxOf(req);
    const planId = decodeURIComponent(m[1]);
    const courseId = decodeURIComponent(m[2]);
    let body = {};
    try { body = await readJsonBody(req); }
    catch (e) { return sendError(res, 400, e.message), true; }
    const r = ctx.plans.toggleCourse(uid, planId, courseId, !!body.picked);
    if (!r.ok) return sendError(res, 400, r.error, { code: r.code }), true;
    return sendJson(res, 200, { ok: true, ...r }, { 'Cache-Control': 'no-store' }), true;
  }

  return sendError(res, 404, `未知接口: ${pathname}`), true;
}

module.exports = { handle, meSummary, meCalendar, meDay, ctxOf };
