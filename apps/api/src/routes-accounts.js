/**
 * 账户相关路由：登录 / 登出 / 当前身份 / 账户管理 / 转换 API
 *
 * 拆成独立文件的原因：server.js 已经 800 行，再塞这些会难以阅读。
 * 本文件只负责"路由判断 + 参数校验"，业务规则在 users-store / convert 里。
 *
 * 路由清单：
 *   POST   /api/login                登录
 *   POST   /api/logout               登出
 *   GET    /api/me                   当前身份（未登录返回 200 + user:null，便于前端判断）
 *   GET    /api/users                账号列表（管理员）
 *   POST   /api/users                新建账号（管理员）
 *   DELETE /api/users/:name          删除账号（管理员）
 *   POST   /api/users/:name/password 重置密码（管理员）
 *   POST   /api/users/:name/role     改角色（管理员）
 *   POST   /api/users/:name/calendar/reset   重置某人校历为学校默认（管理员）
 *   POST   /api/users/:name/schedule/clear   清空某人课表（管理员）
 *   GET    /api/convert/templates    取校历/课表模板（管理员）
 *   POST   /api/convert/:kind        转换并（可选）写入某账号（管理员或本人）
 */

const usersStore = require('../../../packages/providers/src/users-store');
const sessions = require('../../../packages/providers/src/session-store');
const convert = require('../../../packages/providers/src/convert');
const Auth = require('./auth');
const { sendJson, sendError, readJsonBody, readTextBody } = require('./http-util');

/** 把转换结果写入某账号（校历或课表） */
function saveConverted(username, kind, data) {
  if (kind === 'calendar' || kind === '校历') {
    usersStore.writeUserJson(username, 'calendar.json', data);
    return { file: 'calendar.json' };
  }
  usersStore.writeUserJson(username, 'schedule.json', data);
  return { file: 'schedule.json' };
}

/**
 * 处理账户相关路由。
 * @returns {boolean|Promise<boolean>} true = 已处理（调用方直接 return）
 */
async function handle(req, res, pathname, query, method) {
  // ---------- 登录 ----------
  if (pathname === '/api/login' && method === 'POST') {
    let body;
    try { body = await readJsonBody(req); }
    catch (e) { return sendError(res, 400, e.message), true; }

    const r = Auth.login(body.username, body.password);
    if (!r.ok) return sendError(res, 401, r.error, { code: 'BAD_CREDENTIALS' }), true;
    console.log(`[auth] 登录成功：${r.user.username}（${r.user.role}）`);
    return sendJson(res, 200, { ok: true, user: r.user }, {
      'Cache-Control': 'no-store',
      'Set-Cookie': r.cookie,
    }), true;
  }

  // ---------- 注册（自助，任何人可用）----------
  // 与"管理员建账号"的区别：
  //   · 不需要登录、也不需要管理员权限（否则新人根本无法自己开通）；
  //   · **只能建游客**，role 由服务端写死 —— 绝不能接受请求里的 role，
  //     否则谁都能给自己开一个管理员。
  // 新账号除校历（复制学校校历）外均为空白。
  if (pathname === '/api/register' && method === 'POST') {
    let body;
    try { body = await readJsonBody(req); }
    catch (e) { return sendError(res, 400, e.message), true; }

    const r = usersStore.createUser(body.username, body.password, 'guest');
    if (!r.ok) return sendError(res, 400, r.error, { code: 'REGISTER_FAILED' }), true;

    // 注册即登录，省去"刚注册完还要再输一遍"
    const login = Auth.login(body.username, body.password);
    console.log(`[users] 新注册：${r.user.username}（游客）`);
    const payload = {
      ok: true,
      user: r.user,
      note: '已注册并登录。新账号的课表/备忘录/培养方案为空，校历为学校默认校历。',
      canUploadData: true,
    };
    if (login.ok) {
      return sendJson(res, 201, payload, {
        'Cache-Control': 'no-store',
        'Set-Cookie': login.cookie,
      }), true;
    }
    // 极端情况：账号建好了但自动登录失败（如并发限制），如实告知而非假装成功
    return sendJson(res, 201, { ...payload, autoLogin: false }, { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 登出 ----------
  if (pathname === '/api/logout' && method === 'POST') {
    const r = Auth.logout(req);
    return sendJson(res, 200, { ok: true }, {
      'Cache-Control': 'no-store',
      'Set-Cookie': r.cookie,
    }), true;
  }

  // 注意：/api/me 由 routes-me.js 负责（那里能给出"我的数据概要"）。
  // 这里刻意不处理它 —— 两个模块都处理会导致其中一个被静默遮蔽（实际踩过：
  // 本模块若先应答，前端就拿不到 hasOwnSchedule/plan 等概要字段）。

  // ---------- 账号列表（管理员）----------
  if (pathname === '/api/users' && method === 'GET') {
    if (!Auth.requireAdmin(req, res, sendError)) return true;
    const list = usersStore.listUsers().map((u) => ({
      ...u,
      hasSchedule: !!usersStore.readUserJson(u.username, 'schedule.json', null),
      // 不返回 salt / hash
    }));
    return sendJson(res, 200, {
      users: list,
      count: list.length,
      sessionStats: sessions.stats(),
    }, { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 新建账号（管理员）----------
  if (pathname === '/api/users' && method === 'POST') {
    if (!Auth.requireAdmin(req, res, sendError)) return true;
    let body;
    try { body = await readJsonBody(req); }
    catch (e) { return sendError(res, 400, e.message), true; }

    const role = body.role || 'guest';
    const r = usersStore.createUser(body.username, body.password, role);
    if (!r.ok) return sendError(res, 400, r.error), true;
    console.log(`[users] ${req.user.username} 新建账号：${r.user.username}（${r.user.role}）`);
    return sendJson(res, 201, { ok: true, user: r.user }, { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 单个账号的删除 / 重置密码 / 改角色 ----------
  let m = pathname.match(/^\/api\/users\/([^/]+)$/);
  if (m && method === 'DELETE') {
    if (!Auth.requireAdmin(req, res, sendError)) return true;
    const name = decodeURIComponent(m[1]);
    if (name === req.user.username) {
      return sendError(res, 400, '不能删除当前登录的账号', { code: 'CANNOT_DELETE_SELF' }), true;
    }
    const r = usersStore.deleteUser(name);
    if (!r.ok) return sendError(res, 404, r.error), true;
    const killed = sessions.destroyForUser(name);
    console.log(`[users] ${req.user.username} 删除账号：${name}（同时失效 ${killed} 个会话）`);
    return sendJson(res, 200, { ok: true, user: r.user, sessionsRevoked: killed }, {
      'Cache-Control': 'no-store',
    }), true;
  }

  m = pathname.match(/^\/api\/users\/([^/]+)\/password$/);
  if (m && method === 'POST') {
    if (!Auth.requireAdmin(req, res, sendError)) return true;
    const name = decodeURIComponent(m[1]);
    let body;
    try { body = await readJsonBody(req); }
    catch (e) { return sendError(res, 400, e.message), true; }

    const r = usersStore.setPassword(name, body.password);
    if (!r.ok) return sendError(res, 400, r.error), true;
    // 改完密码让旧会话失效，否则"改密码踢不掉别人"就失去意义
    const killed = sessions.destroyForUser(name);
    return sendJson(res, 200, { ok: true, sessionsRevoked: killed }, {
      'Cache-Control': 'no-store',
    }), true;
  }

  m = pathname.match(/^\/api\/users\/([^/]+)\/role$/);
  if (m && method === 'POST') {
    if (!Auth.requireAdmin(req, res, sendError)) return true;
    const name = decodeURIComponent(m[1]);
    let body;
    try { body = await readJsonBody(req); }
    catch (e) { return sendError(res, 400, e.message), true; }

    // 不允许把自己降级：否则可能把最后一个管理员变成游客，没人能再管理
    if (name === req.user.username && body.role !== 'admin') {
      const admins = usersStore.listUsers().filter((u) => u.role === 'admin');
      if (admins.length <= 1) {
        return sendError(res, 400, '系统至少需要一个管理员，不能把最后一个管理员降级', {
          code: 'LAST_ADMIN',
        }), true;
      }
    }
    const r = usersStore.setRole(name, body.role);
    if (!r.ok) return sendError(res, 400, r.error), true;
    const killed = sessions.destroyForUser(name);
    return sendJson(res, 200, { ok: true, user: r.user, sessionsRevoked: killed }, {
      'Cache-Control': 'no-store',
    }), true;
  }

  // ---------- 重置某人校历（管理员）----------
  m = pathname.match(/^\/api\/users\/([^/]+)\/calendar\/reset$/);
  if (m && method === 'POST') {
    if (!Auth.requireAdmin(req, res, sendError)) return true;
    const name = decodeURIComponent(m[1]);
    if (!usersStore.getUserRaw(name)) return sendError(res, 404, '未找到该账号'), true;
    const r = usersStore.resetUserCalendar(name);
    if (!r.ok) return sendError(res, 400, r.error), true;
    return sendJson(res, 200, { ok: true }, { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 清空某人课表（管理员）----------
  m = pathname.match(/^\/api\/users\/([^/]+)\/schedule\/clear$/);
  if (m && method === 'POST') {
    if (!Auth.requireAdmin(req, res, sendError)) return true;
    const name = decodeURIComponent(m[1]);
    if (!usersStore.getUserRaw(name)) return sendError(res, 404, '未找到该账号'), true;
    const r = usersStore.clearUserSchedule(name);
    if (!r.ok) return sendError(res, 400, r.error), true;
    return sendJson(res, 200, { ok: true }, { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 转换模板 ----------
  // 模板本身不含隐私，但也没必要给未登录者看；要求登录即可。
  if (pathname === '/api/convert/templates' && method === 'GET') {
    if (!Auth.requireLogin(req, res, sendError)) return true;
    return sendJson(res, 200, {
      templates: convert.templates(),
      // 让管理员知道"哪些字段名都认"，照着填或直接给原始 JSON 都行
      calendarAliases: convert.CALENDAR_ALIASES,
      scheduleAliases: convert.SCHEDULE_ALIASES,
      note: '可直接把原始 JSON 交给 POST /api/convert/calendar 或 /api/convert/schedule，服务端按别名自动识别',
    }, { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 转换（不写入，只预览）----------
  m = pathname.match(/^\/api\/convert\/(calendar|schedule)$/);
  if (m && method === 'POST') {
    if (!Auth.requireLogin(req, res, sendError)) return true;
    const kind = m[1];
    let text;
    try { text = await readTextBody(req); }
    catch (e) { return sendError(res, 413, e.message), true; }

    const r = convert.convert(kind, text);
    return sendJson(res, r.ok ? 200 : 422, {
      ok: r.ok,
      kind,
      detected: r.detected,
      warnings: r.warnings,
      data: r.data,
    }, { 'Cache-Control': 'no-store' }), true;
  }

  // ---------- 转换并写入（管理员，或写自己的）----------
  m = pathname.match(/^\/api\/convert\/(calendar|schedule)\/([^/]+)$/);
  if (m && method === 'POST') {
    const kind = m[1];
    const target = decodeURIComponent(m[2]);
    // 写自己的数据：登录即可；写别人的：必须是管理员
    if (!Auth.isAuthed(req)) return sendError(res, 401, '请先登录', { code: 'UNAUTHORIZED' }), true;
    if (!Auth.canAccess(req, target)) {
      return sendError(res, 403, '只能修改自己的数据', { code: 'FORBIDDEN' }), true;
    }
    if (!usersStore.getUserRaw(target)) return sendError(res, 404, '未找到该账号'), true;

    let text;
    try { text = await readTextBody(req); }
    catch (e) { return sendError(res, 413, e.message), true; }

    const r = convert.convert(kind, text);
    if (!r.ok) {
      // 转换失败不写入：宁可保持原样，也不要写进去一份半成品
      return sendJson(res, 422, {
        ok: false,
        warnings: r.warnings,
        detected: r.detected,
        note: '转换未通过校验，已放弃写入（原有数据未改动）',
      }, { 'Cache-Control': 'no-store' }), true;
    }

    const saved = saveConverted(target, kind, r.data);
    console.log(`[convert] ${req.user.username} 写入 ${target}/${saved.file}（${kind}）`);
    // 写完清缓存，让下一次读取拿到新数据
    try { require('../../../packages/providers/src/school-loader').clearCache(); } catch { /* ignore */ }
    return sendJson(res, 200, {
      ok: true,
      kind,
      target,
      file: saved.file,
      detected: r.detected,
      warnings: r.warnings,
    }, { 'Cache-Control': 'no-store' }), true;
  }

  return false;
}

module.exports = { handle };
