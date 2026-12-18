/**
 * Auth —— 登录态与权限判定
 *
 * 权限模型（用户确认的那套）：
 *   ★ 各自数据 + 管理员管理权
 *     - 每个人只能读写**自己的**备忘录 / 课表 / 校历 / 培养方案 / 选课计划。
 *     - 管理员额外能：列出、新建、删除账号，重置他人密码、改角色、
 *       重置他人校历、清空他人课表。
 *     - 游客（guest）只能用自己那份数据，看不到也不可改别人的。
 *
 * 为什么把"当前用户"放在请求对象上（req.user）：
 *   各路由分支都要判断身份，统一在入口处解析一次最省事，
 *   也避免每个分支各写一遍取 cookie → 查会话 → 查账号。
 *
 * 设计要点：
 *   1. ★ 身份以**服务端会话**为准，绝不信客户端传来的用户名/角色。
 *      若允许 body 里带 username，谁都能冒充管理员。
 *   2. ★ 账号被删除后，其未过期会话立即失效（每次请求都对一次账号表）。
 *      否则删了账号，旧 cookie 仍能继续用。
 *   3. Cookie 属性（HttpOnly/SameSite）由 session-store 统一给出。
 */

const users = require('../../../packages/providers/src/users-store');
const sessions = require('../../../packages/providers/src/session-store');

/** 解析请求身份：成功则挂到 req.user / req.session，返回用户对象；否则 null */
function resolve(req) {
  const sid = sessions.sidOf(req);
  if (!sid) return null;
  const s = sessions.get(sid);
  if (!s) return null;
  // 每次都对一次账号表：账号被删/改名后，旧会话必须立刻失效
  const raw = users.getUserRaw(s.username);
  if (!raw) {
    sessions.destroy(sid);
    return null;
  }
  const user = users.publicUser(raw);
  req.user = user;
  req.session = { sid, ...s };
  return user;
}

/** 是否已登录 */
function isAuthed(req) {
  return !!req.user;
}

/** 是否管理员 */
function isAdmin(req) {
  return !!(req.user && req.user.role === 'admin');
}

/**
 * 要求已登录。未登录时直接回 401 并返回 false。
 * 用法：if (!Auth.requireLogin(req, res)) return;
 */
function requireLogin(req, res, sendError) {
  if (isAuthed(req)) return true;
  sendError(res, 401, '请先登录', { code: 'UNAUTHORIZED' });
  return false;
}

/** 要求管理员。未登录 401，权限不足 403。 */
function requireAdmin(req, res, sendError) {
  if (!isAuthed(req)) {
    sendError(res, 401, '请先登录', { code: 'UNAUTHORIZED' });
    return false;
  }
  if (!isAdmin(req)) {
    sendError(res, 403, '该操作仅管理员可用', { code: 'FORBIDDEN' });
    return false;
  }
  return true;
}

/**
 * 判断"我能否访问某个账号的数据"。
 * 自己的数据永远可以；管理员可以代管（用于重置校历、清空课表这类管理操作）。
 */
function canAccess(req, username) {
  if (!req.user) return false;
  if (req.user.username === username) return true;
  return isAdmin(req);
}

/**
 * 校验"目标账号"是否可用于读写**私有数据**。
 * 与 canAccess 的区别：管理员能看到别人的账号信息，但浏览别人的
 * 备忘录/选课计划没有意义，也容易误解为"串号"，因此私有数据只允许本人。
 */
function isSelf(req, username) {
  return !!(req.user && req.user.username === username);
}

/** 登录：校验账号密码，成功则建会话并返回 { ok, user, cookie } */
function login(username, password) {
  const u = String(username == null ? '' : username).trim();
  const p = String(password == null ? '' : password);
  if (!u || !p) return { ok: false, error: '账号和密码都不能为空' };

  const raw = users.getUserRaw(u);
  // 账号不存在与密码错误返回同一句提示：不泄露"哪些账号存在"
  const ok = raw ? users.verifyPassword(raw, p) : false;
  if (!ok) return { ok: false, error: '账号或密码不正确' };

  const { sid, expiresAt } = sessions.create(raw.username, raw.role);
  return {
    ok: true,
    user: users.publicUser(raw),
    sid,
    expiresAt,
    cookie: sessions.setCookieHeader(sid, Math.floor(sessions.TTL_MS / 1000)),
  };
}

/** 登出：销毁会话并返回清除 Cookie 的值 */
function logout(req) {
  const sid = sessions.sidOf(req);
  if (sid) sessions.destroy(sid);
  return { ok: true, cookie: sessions.clearCookieHeader() };
}

module.exports = {
  resolve,
  isAuthed,
  isAdmin,
  requireLogin,
  requireAdmin,
  canAccess,
  isSelf,
  login,
  logout,
};
