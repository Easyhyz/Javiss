/**
 * Javis API 服务（零依赖，仅用 Node 内置 http）
 *
 * 接口设计遵循架构文档的「静态 / 动态分离」：
 *
 *   GET  /api/plans                      培养计划列表
 *   GET  /api/plans/:planId/graph        静态图（可强缓存，跨用户共享）
 *   GET  /api/students                   演示身份列表
 *   GET  /api/students/:id/state         动态状态层（稀疏，仅含有记录的课）
 *   GET  /api/students/:id/gap           缺口视图（"我还差什么"）
 *   GET  /api/students/:id/prereq/:cid   先修闭包
 *   GET  /api/weather                    天气（P0 公开，失败降级）
 *   GET  /api/calendar                   月历网格 + 有备忘的日期
 *   GET  /api/memos                      备忘录查询
 *   POST /api/memos                      备忘录新增
 *   DELETE /api/memos/:date/:id          备忘录删除
 *
 * 所有 P2（私密）数据都带 sensitivity 与 source 标记，
 * 由统一出口标注，前端据此显示"演示数据"角标。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const core = require('../../../packages/kg-core/src');
const { MockProvider } = require('../../../packages/providers/src/mock/mock-provider');
const { getWeather } = require('../../../packages/providers/src/weather');
const { getNotices } = require('../../../packages/providers/src/notices');
const MemoStore = require('../../../packages/providers/src/memo-store');
const PlanStore = require('../../../packages/providers/src/plan-store');
const { getSchoolData } = require('../../../packages/providers/src/school-loader');
const { PLAN_PATH, PUBLIC_DIR, ROOT } = require('../../../packages/providers/src/paths');
const usersStore = require('../../../packages/providers/src/users-store');
const lan = require('../../../packages/providers/src/lan');
const Auth = require('./auth');
const routesMe = require('./routes-me');
const routesAccounts = require('./routes-accounts');
const { sendJson, sendError, readJsonBody } = require('./http-util');

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 8787;

// 每次进程启动生成一个新的构建号，用于给静态资源加版本参数。
// 目的是让"重启服务后浏览器一定拿到新前端"，避免改了代码却看到旧界面。
const BUILD_ID = Date.now().toString(36);

// ---------- 数据加载（静态图只读一次，进程内缓存） ----------
let PLAN = null;
let GRAPH_CACHE = null;

function loadPlan() {
  if (PLAN) return PLAN;
  if (!fs.existsSync(PLAN_PATH)) {
    throw new Error(
      `培养计划数据不存在：${PLAN_PATH}\n请先运行: node packages/kg-extract/src/run.js`
    );
  }
  PLAN = JSON.parse(fs.readFileSync(PLAN_PATH, 'utf-8'));
  return PLAN;
}

/** 静态图：含布局坐标，可强缓存 */
function buildGraph() {
  if (GRAPH_CACHE) return GRAPH_CACHE;
  const plan = loadPlan();
  const lay = core.layout(plan.nodes);

  // 标签位置也在服务端算好：它依赖节点坐标，且需要全局避让，
  // 放前端算会导致每次渲染结果不一致，且多端实现易分歧。
  // 类别簇的中心节点也要作为障碍，否则标签可能压到中心上。
  const obstacles = (lay.categories || []).map((c) => ({ x: c.x, y: c.y, r: c.r }));
  const labels = core.layoutLabels(lay.nodes, { includeRequirements: true, obstacles });

  const nodes = lay.nodes.map((n) => ({
    ...n,
    moduleColor: (plan.modules.find((m) => m.key === n.module) || {}).color || '#94A3B8',
    label: labels.get(n.id) || null,
  }));

  GRAPH_CACHE = {
    planId: plan.planId,
    majorName: plan.majorName,
    grade: plan.grade,
    version: plan.version,
    totalCredits: plan.totalCredits,
    modules: plan.modules,
    nodes,
    edges: plan.edges,
    stats: plan.stats,
    canvas: { width: lay.width, height: lay.height },
    lanes: lay.lanes,
    semesterTicks: lay.semesterTicks,
    contentHeight: lay.contentHeight,
    // 选修类别簇：中心 + 成员课程号，前端据此画放射连线与中心节点
    categories: lay.categories || [],
    electiveZone: lay.electiveZone || null,
    sensitivity: 'P0_PUBLIC',
    source: 'static_asset',
  };

  // 内容哈希：用于 ETag，确保任何字段变化都能让浏览器缓存失效
  GRAPH_CACHE.contentHash = crypto
    .createHash('sha1')
    .update(JSON.stringify(GRAPH_CACHE))
    .digest('hex')
    .slice(0, 12);

  return GRAPH_CACHE;
}

// ---------- 响应工具 ----------
// sendJson / sendError / readJsonBody 已抽到 ./http-util，
// 因为新增的路由模块（routes-me / routes-accounts）也要用，
// 放在这里会造成"路由 require server、server 又 require 路由"的循环依赖。

/** P2 数据统一出口：必须标注来源与权限，前端据此显示"演示数据" */
function tagPrivate(payload) {
  return {
    ...payload,
    sensitivity: 'P2_PRIVATE',
    source: 'mock_demo',
    isDemo: MockProvider.isDemo,
    disclaimer: '演示数据，非真实学籍信息',
  };
}

// ---------- 路由 ----------
async function handleApi(req, res, pathname, query) {
  const method = req.method || 'GET';

  // 0. 身份解析 + 新增路由（多账户 / 转换）
  //    身份只来自服务端会话（Cookie），不信任请求里的用户名。
  Auth.resolve(req);

  // 账户相关（登录/登出/账号管理/转换）—— 与既有演示视图互不影响
  if (await routesAccounts.handle(req, res, pathname, query, method)) return;
  // 当前账户自己的数据（要求登录）
  if (await routesMe.handle(req, res, pathname, query, method)) return;

  // 1. 培养计划列表
  if (pathname === '/api/plans') {
    const plan = loadPlan();
    return sendJson(res, 200, {
      plans: [
        {
          planId: plan.planId,
          majorName: plan.majorName,
          grade: plan.grade,
          version: plan.version,
          totalCredits: plan.totalCredits,
          stats: plan.stats,
          validation: plan.validation.ok,
        },
      ],
    });
  }

  // 2. 静态图
  let m = pathname.match(/^\/api\/plans\/([^/]+)\/graph$/);
  if (m) {
    const graph = buildGraph();
    if (m[1] !== graph.planId) return sendError(res, 404, `未找到培养计划: ${m[1]}`);

    // ETag 必须反映"响应内容的指纹"，而不只是培养计划版本号。
    // 踩过的坑：最初用 `planId-version` 做 ETag 并配 24h 强缓存，
    // 导致布局算法/标签字段改动后，浏览器仍认为数据没变，
    // 继续用旧缓存 —— 表现为"改了代码但页面没变"。
    // 现在把内容哈希纳入 ETag，任何字段变化都会让缓存自动失效。
    const etag = `"${graph.planId}-${graph.version}-${graph.contentHash}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag });
      return res.end();
    }
    return sendJson(res, 200, graph, {
      ETag: etag,
      // 改为"每次校验"：命中 ETag 时返回 304，几乎零成本。
      // 为什么不用 max-age=86400：一旦浏览器已缓存旧响应，
      // 在有效期内它不会发请求，改了服务端也拿不到更新，
      // 这正是"页面一直没变"的根源。
      'Cache-Control': 'public, max-age=0, must-revalidate',
    });
  }

  // 3. 演示身份列表
  if (pathname === '/api/students') {
    return sendJson(res, 200, {
      students: MockProvider.listStudents(),
      isDemo: true,
      disclaimer: '以下均为模拟身份，不含任何真实学生信息',
    });
  }

  // 4. 动态状态层
  m = pathname.match(/^\/api\/students\/([^/]+)\/state$/);
  if (m) {
    const plan = loadPlan();
    const student = MockProvider.getStudent(m[1]);
    if (!student) return sendError(res, 404, `未找到演示身份: ${m[1]}`);
    const records = MockProvider.getRecords(student.id);

    // 稀疏结构：只含有记录的课程
    const states = {};
    for (const [cid, rec] of Object.entries(records)) {
      const node = plan.nodes.find((n) => n.id === cid);
      if (!node) continue;
      const st = core.nodeState(node, rec);
      states[cid] = {
        status: rec.status,
        state: st,
        score: rec.score ?? null,
        gpa: rec.gpa ?? null,
        semester: rec.semester ?? null,
        retake: !!rec.retake,
      };
    }

    const summary = core.summarize(plan.nodes, records);
    return sendJson(
      res,
      200,
      tagPrivate({
        student,
        planId: plan.planId,
        asOf: new Date().toISOString(),
        states,
        summary,
        colors: core.STATE_COLORS,
      }),
      { 'Cache-Control': 'no-store' }
    );
  }

  // 5. 先修课程推荐（演示身份；规则引擎，不调用外部模型）
  m = pathname.match(/^\/api\/students\/([^/]+)\/recommendations$/);
  if (m) {
    const plan = loadPlan();
    const student = MockProvider.getStudent(m[1]);
    if (!student) return sendError(res, 404, `未找到演示身份: ${m[1]}`);
    const records = MockProvider.getRecords(student.id);
    const pickedIds = PlanStore.listFor(student.id).flatMap((p) => p.courseIds || []);
    const groupNeeds = core.evaluateGroupNeeds(plan, records, pickedIds);
    const limit = parseInt(query.get('limit'), 10);
    const rec = core.recommendCourses(plan, records, {
      pickedIds,
      groupNeeds,
      limit: Number.isFinite(limit) ? limit : 8,
    });
    return sendJson(
      res,
      200,
      tagPrivate({
        student,
        planId: plan.planId,
        ...rec,
        disclaimer: '基于培养方案先修关系与修读记录的确定性规则推荐，非教务系统正式结论',
      }),
      { 'Cache-Control': 'no-store' }
    );
  }

  // 5. 缺口视图
  m = pathname.match(/^\/api\/students\/([^/]+)\/gap$/);
  if (m) {
    const plan = loadPlan();
    const student = MockProvider.getStudent(m[1]);
    if (!student) return sendError(res, 404, `未找到演示身份: ${m[1]}`);
    const records = MockProvider.getRecords(student.id);
    const blocked = core.blockedByPrereq(plan.nodes, plan.edges, records);
    const gap = core.computeGap(plan, records, blocked);
    return sendJson(
      res,
      200,
      tagPrivate({ student, planId: plan.planId, gap }),
      { 'Cache-Control': 'no-store' }
    );
  }

  // 6. 先修闭包
  m = pathname.match(/^\/api\/students\/([^/]+)\/prereq\/(.+)$/);
  if (m) {
    const plan = loadPlan();
    const courseId = decodeURIComponent(m[2]);
    const node = plan.nodes.find((n) => n.id === courseId);
    if (!node) return sendError(res, 404, `未找到课程: ${courseId}`);
    const prereqs = core.prereqClosure(courseId, plan.edges);
    const dependents = core.dependents(courseId, plan.edges);
    const byId = new Map(plan.nodes.map((n) => [n.id, n]));
    return sendJson(res, 200, {
      courseId,
      name: node.name,
      prereqs: prereqs.map((id) => byId.get(id)).filter(Boolean),
      dependents: dependents.map((id) => byId.get(id)).filter(Boolean),
    });
  }

  // 7. 健康检查
  if (pathname === '/api/health') {
    const plan = loadPlan();
    return sendJson(
      res,
      200,
      {
        ok: true,
        plan: plan.planId,
        buildId: BUILD_ID,
        validation: plan.validation,
        uptime: process.uptime(),
      },
      { 'Cache-Control': 'no-store' }
    );
  }

  // 8. 天气（P0 公开）。失败时降级返回，绝不让附加功能拖垮主页面。
  if (pathname === '/api/weather') {
    const force = query.get('force') === '1';
    const payload = await getWeather({ force });
    const status = payload.ok ? 200 : 503;
    // 降级结果也要给前端缓存，避免每次刷新都去等 8 秒超时
    return sendJson(res, status, payload, { 'Cache-Control': 'no-store' });
  }

  // 8.5 学校官网的通知公告与重要活动（P0 公开）。
  //     数据来自官网公开页面，属公开信息，与账户无关（谁看都一样）。
  //     与天气同样的原则：官网不可达时降级返回，绝不拖垮主页面。
  if (pathname === '/api/notices') {
    const force = query.get('force') === '1';
    const keysRaw = query.get('keys');
    const keys = keysRaw ? keysRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const limitRaw = parseInt(query.get('limit'), 10);
    const payload = await getNotices({
      force,
      keys,
      limit: Number.isInteger(limitRaw) && limitRaw > 0 ? limitRaw : undefined,
    });
    // 与天气一致：即使降级也返回 200（前端据 ok/degraded 显示"暂时读不到"），
    // 只有完全取不到任何栏目时才用 503，让上游能识别"这次真的没数据"。
    return sendJson(res, payload.ok ? 200 : 503, payload, { 'Cache-Control': 'no-store' });
  }

  // 9. 日历（月历网格由服务端算，前端只渲染）
  if (pathname === '/api/calendar') {
    const now = new Date();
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
    const withMemos = MemoStore.datesWithMemos(from, to);

    // —— 校历 + 课表 ——
    // 两者都是附加信息：读取失败只降级，不影响日历本身（与天气同样的原则）。
    const school = getSchoolData();
    const courseDates = core.datesWithSessions(school.schedule, from, to);
    const marks = core.monthMarks(school.calendar, from, to);

    // 每个格子上要显示的小标记由服务端算好，前端只渲染（沿用既有约定）
    for (const cell of grid.cells) {
      const evs = core.eventsOn(school.calendar, cell.date);
      const wk = core.weekInfoOf(school.calendar, cell.date);
      const mk = marks.get(cell.date) || null;
      cell.events = evs.map((e) => e.content);
      cell.weekNo = wk ? wk.weekNo : null;
      // periodKind 必须由 periodKindOf 统一判定，不能只看 monthMarks：
      // marks 只收"有事件/假期/考试"的日子，普通教学周不在其中，
      // 直接取 mk.kind 会让普通日变成 null，而 /api/day 同一天给的是 'term'，
      // 两个端点对同一天的说法不一致（实测踩过）。
      cell.periodKind = core.periodKindOf(school.calendar, cell.date);
      cell.hasCourse = courseDates.has(cell.date);
      cell.courseCount = cell.hasCourse ? core.sessionsOn(school.schedule, cell.date).length : 0;
      // 校历事件的首条内容用于格子上悬停提示（过长则由前端截断）
      cell.eventBrief = evs.length ? evs[0].content : '';
    }

    // 月份切换按钮的状态也放服务端算，前端不用自己判断边界
    const prev = core.addMonths(year, month, -1);
    const next = core.addMonths(year, month, 1);

    return sendJson(
      res,
      200,
      {
        today,
        grid,
        prefill: { from, to },
        memoDates: Array.from(withMemos),
        memoCount: MemoStore.list({ from, to }).length,
        prev,
        next,
        school: {
          degraded: school.degraded,
          calendarTitle: school.calendar.title,
          calendarTerm: school.calendar.terms.length ? school.calendar.terms[0].name : '',
          scheduleTitle: school.schedule.title,
          scheduleTerm: school.schedule.term,
          sources: school.sources,
          courseDateCount: courseDates.size,
        },
        sensitivity: 'P0_PUBLIC',
        generatedAt: now.toISOString(),
      },
      { 'Cache-Control': 'no-store' }
    );
  }

  // 10. 备忘录：查询
  if (pathname === '/api/memos' && method === 'GET') {
    const from = query.get('from') || undefined;
    const to = query.get('to') || undefined;
    for (const [k, v] of [['from', from], ['to', to]]) {
      if (v !== undefined && !core.isValidDateKey(v)) {
        return sendError(res, 400, `参数 ${k} 不是合法日期: ${v}`);
      }
    }
    const memos = MemoStore.list({ from, to });
    return sendJson(res, 200, { memos, count: memos.length, version: 1 }, {
      'Cache-Control': 'no-store',
    });
  }

  // 10.5 某一天的详情：课程 + 校历事件 + 教学周 + 备忘。
  // 单独一个端点而不是塞进 /api/calendar 的每个格子，是因为：
  // 月视图只需要"有没有课/有没有事件"，而点开某天要的是完整列表；
  // 把完整列表铺满 42 个格子会让月视图响应体积膨胀十几倍。
  if (pathname === '/api/day') {
    const date = query.get('date') || core.todayKey();
    if (!core.isValidDateKey(date)) {
      return sendError(res, 400, `参数 date 不是合法日期: ${date}`);
    }
    const school = getSchoolData();
    const sessions = core.sessionsOn(school.schedule, date);
    const events = core.eventsOn(school.calendar, date);
    const week = core.weekInfoOf(school.calendar, date);
    const term = core.currentTerm(school.calendar, date);
    const memos = MemoStore.list({ from: date, to: date });
    const periodKind = core.periodKindOf(school.calendar, date);
    // 注意：这里曾经返回 holidayConflict（"假期却有课"）。
    // 需求已明确"课表导入不受节假日影响"，所以假期有课是**预期行为**，
    // 不再是异常，该字段已移除。节假日只在日历上标出来。

    return sendJson(
      res,
      200,
      {
        date,
        weekday: core.calendarWeekday(date),
        sessions,
        events,
        week,
        periodKind,
        vacation: core.vacationOn(school.calendar, date),
        term: term ? term.name : '',
        memos,
        school: {
          degraded: school.degraded,
          sources: school.sources,
          // 校历格式无法保证，解析中遇到的看不懂的记录交给管理员处理
          calendarWarnings: school.calendar.warnings || [],
        },
        sensitivity: 'P0_PUBLIC',
      },
      { 'Cache-Control': 'no-store' }
    );
  }

  // 11. 备忘录：新增
  if (pathname === '/api/memos' && method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (e) {
      return sendError(res, 400, e.message);
    }
    const r = MemoStore.add(body);
    if (!r.ok) return sendError(res, 400, r.error, { code: r.code });
    return sendJson(res, 201, { ok: true, memo: r.memo, total: r.total }, {
      'Cache-Control': 'no-store',
    });
  }

  // 12. 备忘录：删除
  m = pathname.match(/^\/api\/memos\/(\d{4}-\d{2}-\d{2})\/([^/]+)$/);
  if (m && method === 'DELETE') {
    const date = m[1];
    const id = decodeURIComponent(m[2]);
    const r = MemoStore.remove(date, id);
    if (!r.ok) {
      return sendError(res, r.code === 'NOT_FOUND' ? 404 : 400, r.error, { code: r.code });
    }
    return sendJson(res, 200, { ok: true, removed: r.removed, total: r.total }, {
      'Cache-Control': 'no-store',
    });
  }

  // ==================== 选课计划 ====================
  // 说明：这里的"计划"是学生自己排的**预案**，不是教务系统的正式选课结果。
  // 所有响应都带 isDraft:true，前端据此提示"仅供规划，不代表已选上课"。

  // 13. 列出某学生的全部选课计划（含每个计划的校验结果）
  m = pathname.match(/^\/api\/students\/([^/]+)\/plans$/);
  if (m && method === 'GET') {
    const studentId = decodeURIComponent(m[1]);
    const plan = loadPlan();
    if (!MockProvider.getStudent(studentId)) {
      return sendError(res, 404, `未找到演示身份: ${studentId}`);
    }

    const list = PlanStore.ensureDefault(studentId);
    const enriched = list.map((p) => ({
      ...p,
      evaluation: core.evaluateSelection(plan, p.courseIds),
    }));

    return sendJson(
      res,
      200,
      {
        studentId,
        plans: enriched,
        maxPlans: PlanStore.MAX_PLANS_PER_STUDENT,
        activeId: (list.find((p) => p.active) || list[0] || {}).id || null,
        isDraft: true,
        disclaimer: '选课计划为个人预案，不代表教务系统正式选课结果',
      },
      { 'Cache-Control': 'no-store' }
    );
  }

  // 14. 新建计划（必须重新匹配：上面的 m 只在 GET 分支内有效）
  m = pathname.match(/^\/api\/students\/([^/]+)\/plans$/);
  if (m && method === 'POST') {
    const studentId = decodeURIComponent(m[1]);
    if (!MockProvider.getStudent(studentId)) {
      return sendError(res, 404, `未找到演示身份: ${studentId}`);
    }
    let body = {};
    try {
      body = await readJsonBody(req);
    } catch (e) {
      return sendError(res, 400, e.message);
    }
    const r = PlanStore.create(studentId, body);
    if (!r.ok) {
      return sendError(res, r.code === 'LIMIT_PLANS' ? 409 : 400, r.error, { code: r.code });
    }
    return sendJson(res, 201, { ok: true, plan: r.plan }, { 'Cache-Control': 'no-store' });
  }

  // 15. 单个计划的读 / 改 / 删
  m = pathname.match(/^\/api\/students\/([^/]+)\/plans\/([^/]+)$/);
  if (m) {
    const studentId = decodeURIComponent(m[1]);
    const planId = decodeURIComponent(m[2]);
    const plan = loadPlan();

    if (method === 'GET') {
      const p = PlanStore.getById(studentId, planId);
      if (!p) return sendError(res, 404, '未找到该计划');
      return sendJson(
        res,
        200,
        {
          plan: p,
          evaluation: core.evaluateSelection(plan, p.courseIds),
          isDraft: true,
        },
        { 'Cache-Control': 'no-store' }
      );
    }

    if (method === 'DELETE') {
      const r = PlanStore.remove(studentId, planId);
      if (!r.ok) {
        return sendError(res, r.code === 'NOT_FOUND' ? 404 : 400, r.error, { code: r.code });
      }
      return sendJson(res, 200, { ok: true }, { 'Cache-Control': 'no-store' });
    }

    if (method === 'PATCH') {
      let body = {};
      try {
        body = await readJsonBody(req);
      } catch (e) {
        return sendError(res, 400, e.message);
      }
      // 重命名
      if (typeof body.name === 'string') {
        const r = PlanStore.rename(studentId, planId, body.name);
        if (!r.ok) return sendError(res, 400, r.error, { code: r.code });
        return sendJson(res, 200, { ok: true, plan: r.plan }, { 'Cache-Control': 'no-store' });
      }
      // 设为激活
      if (body.active === true) {
        const r = PlanStore.activate(studentId, planId);
        if (!r.ok) return sendError(res, 404, r.error, { code: r.code });
        return sendJson(res, 200, { ok: true, plan: r.plan }, { 'Cache-Control': 'no-store' });
      }
      // 整体覆盖课程集合
      if (Array.isArray(body.courseIds)) {
        const r = PlanStore.setCourses(studentId, planId, body.courseIds);
        if (!r.ok) return sendError(res, 400, r.error, { code: r.code });
        return sendJson(
          res,
          200,
          {
            ok: true,
            plan: r.plan,
            evaluation: core.evaluateSelection(plan, r.plan.courseIds),
          },
          { 'Cache-Control': 'no-store' }
        );
      }
      return sendError(res, 400, '请求体需包含 name / active / courseIds 之一');
    }
  }

  // 16. 选课 / 退选单门课程（带规则校验）
  m = pathname.match(/^\/api\/students\/([^/]+)\/plans\/([^/]+)\/courses$/);
  if (m && method === 'POST') {
    const studentId = decodeURIComponent(m[1]);
    const planId = decodeURIComponent(m[2]);
    const plan = loadPlan();
    const target = PlanStore.getById(studentId, planId);
    if (!target) return sendError(res, 404, '未找到该计划');

    let body = {};
    try {
      body = await readJsonBody(req);
    } catch (e) {
      return sendError(res, 400, e.message);
    }

    const courseId = String(body.courseId || '').trim();
    const picked = body.picked !== false; // 默认选中

    if (!courseId) return sendError(res, 400, '缺少 courseId');

    if (picked) {
      // 选课前先过一遍规则，不合法直接拒绝并说明原因
      const check = core.canPick(plan, target.courseIds, courseId);
      if (!check.ok) {
        return sendError(res, check.code === 'ALREADY_PICKED' ? 409 : 400, check.reason, {
          code: check.code,
          conflicting: check.conflicting || null,
        });
      }
    }

    const r = PlanStore.toggleCourse(studentId, planId, courseId, picked);
    if (!r.ok) return sendError(res, 400, r.error, { code: r.code });

    return sendJson(
      res,
      200,
      {
        ok: true,
        plan: r.plan,
        evaluation: core.evaluateSelection(plan, r.plan.courseIds),
      },
      { 'Cache-Control': 'no-store' }
    );
  }

  // 17. 复制计划
  m = pathname.match(/^\/api\/students\/([^/]+)\/plans\/([^/]+)\/duplicate$/);
  if (m && method === 'POST') {
    const studentId = decodeURIComponent(m[1]);
    const planId = decodeURIComponent(m[2]);
    const r = PlanStore.duplicate(studentId, planId);
    if (!r.ok) {
      return sendError(res, r.code === 'LIMIT_PLANS' ? 409 : 400, r.error, { code: r.code });
    }
    return sendJson(res, 201, { ok: true, plan: r.plan }, { 'Cache-Control': 'no-store' });
  }

  // 18. 选课规则元数据（供前端画"修读要求"与同心圆分组）
  if (pathname === '/api/plans/zstu-2024-0809/elective-rules') {
    return sendJson(
      res,
      200,
      {
        groups: core.MAJOR_ELECTIVE_GROUPS,
        practiceGroups: core.PRACTICE_ELECTIVE_GROUPS,
        // categories 是给前端画"选修分类图例"用的精简版：
        // 只含标识/简称/颜色/环样式/门槛，不含完整课程号列表的重复字段。
        categories: core.electiveCategories(),
        majorRule: core.MAJOR_ELECTIVE_RULE,
        practiceRule: core.PRACTICE_ELECTIVE_RULE,
        generalRules: core.GENERAL_ELECTIVE_RULES,
        coreTongshiRule: core.CORE_TONGSHI_RULE,
        sensitivity: 'P0_PUBLIC',
      },
      { ETag: `"rules-${BUILD_ID}"`, 'Cache-Control': 'public, max-age=0, must-revalidate' }
    );
  }

  return sendError(res, 404, `未知接口: ${pathname}`);
}

// ---------- 静态文件 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname, query) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const full = path.join(PUBLIC_DIR, rel);
  // 防目录穿越
  if (!full.startsWith(PUBLIC_DIR)) return sendError(res, 403, 'Forbidden');

  let content = null;
  let ext = '.html';
  if (fs.existsSync(full) && fs.statSync(full).isFile()) {
    content = fs.readFileSync(full);
    ext = path.extname(full).toLowerCase();
  } else {
    const index = path.join(PUBLIC_DIR, 'index.html');
    if (!fs.existsSync(index)) return sendError(res, 404, 'Not found');
    content = fs.readFileSync(index);
    ext = '.html';
  }

  // ?selftest=1 时在页面里注入自检脚本（仅用于自动化验证，不影响正常访问）
  if (query && query.get('selftest') === '1' && ext === '.html') {
    const harnessPath = path.join(ROOT, 'tests/ui-harness.js');
    if (fs.existsSync(harnessPath)) {
      const harness = fs.readFileSync(harnessPath, 'utf-8');
      let html = content.toString('utf-8');
      html = html.replace('</body>', `<script>${harness}</script></body>`);
      const buf = Buffer.from(html, 'utf-8');
      res.writeHead(200, {
        'Content-Type': MIME['.html'],
        'Content-Length': buf.length,
        'Cache-Control': 'no-cache',
      });
      return res.end(buf);
    }
  }

  // HTML 内联注入资源版本号与 buildId：
  // 服务每次启动都会生成新的 BUILD_ID，于是 /app.js?v=xxx 变化，
  // 浏览器必定重新拉取。这样"改了前端却看到旧界面"就不会再发生。
  //
  // 同时把 buildId 写进 <meta>，前端据此给图谱接口 URL 加 ?v=，
  // 否则 max-age=86400 的旧响应会一直命中缓存（即使 ETag 改了也没用，
  // 因为浏览器根本不会重新发请求去校验）。
  if (ext === '.html') {
    let html = content.toString('utf-8');
    html = html.replace(/(src|href)="(\/[^"]+\.(?:js|css))"/g, `$1="$2?v=${BUILD_ID}"`);
    html = html.replace(
      '</head>',
      `<meta name="build-id" content="${BUILD_ID}">\n</head>`
    );
    const buf = Buffer.from(html, 'utf-8');
    res.writeHead(200, {
      'Content-Type': MIME['.html'],
      'Content-Length': buf.length,
      'Cache-Control': 'no-cache',
    });
    return res.end(buf);
  }

  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': content.length,
    // 静态资源永不使用过期缓存，但允许条件请求
    'Cache-Control': 'no-cache',
  });
  return res.end(content);
}

// ---------- 服务启动 ----------
const server = http.createServer((req, res) => {
  try {
    const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(u.pathname);

    if (pathname.startsWith('/api/')) {
      // handleApi 是 async：必须接住返回的 Promise，否则内部抛错会变成
      // unhandledRejection，请求端只能一直挂着等超时。
      const p = handleApi(req, res, pathname, u.searchParams);
      if (p && typeof p.catch === 'function') {
        p.catch((err) => {
          console.error('[error]', err);
          if (!res.headersSent) sendError(res, 500, err.message);
        });
      }
      return;
    }
    return serveStatic(req, res, pathname, u.searchParams);
  } catch (err) {
    console.error('[error]', err);
    sendError(res, 500, err.message);
  }
});

if (require.main === module) {
  // 启动前先校验数据，避免带着坏数据跑起来
  const plan = loadPlan();
  console.log(`[plan] ${plan.majorName} ${plan.grade} (v${plan.version})`);
  console.log(`[plan] 节点 ${plan.stats.nodeCount} / 边 ${plan.stats.edgeCount}`);
  if (!plan.validation.ok) {
    console.error('[plan] 数据校验失败，拒绝启动：');
    plan.validation.errors.forEach((e) => console.error('  - ' + e));
    process.exit(1);
  }
  console.log('[plan] 学分守恒校验通过 ✓');

  // 首次运行写入内置账号（幂等：已存在则只补齐缺失的数据文件）
  try {
    usersStore.ensureInitialized();
  } catch (err) {
    console.error(`[users] 账号初始化失败（不影响演示视图）：${err.message}`);
  }

  // 监听 0.0.0.0：局域网内其它设备才能访问。
  // 只想本机用就设 JAVIS_HOST=127.0.0.1。
  const host = lan.listenHost();
  server.listen(PORT, host, () => {
    const urls = lan.accessUrls(PORT, BUILD_ID);
    console.log(`\nJavis 服务已启动（监听 ${host}:${PORT}）`);
    console.log(`  本机访问:   ${urls.local}`);
    if (urls.localOnly) {
      console.log('  ⚠ 当前仅监听本机（JAVIS_HOST=127.0.0.1），局域网其它设备无法访问');
    } else if (urls.lan.length) {
      console.log('  局域网访问（同一 ZstuWlan 下的其它设备用这些地址）:');
      for (const u of urls.lan) console.log(`    ${u}`);
    } else {
      console.log('  ⚠ 没检测到可用的局域网地址，请确认已连接 WiFi/网线');
    }
  });
}

module.exports = { server, buildGraph, loadPlan };
