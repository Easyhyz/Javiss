/**
 * SessionStore —— 登录会话（内存 + 可选落盘）
 *
 * 为什么不用 JWT / 外部库：
 *   本项目零依赖，且是局域网内的小规模部署（几个账号）。
 *   服务端持有会话表最简单可靠，也能"重启后让所有人重新登录"。
 *
 * 设计要点：
 *   1. ★ 会话 ID 用 crypto.randomBytes 生成，不是自增数字：
 *      自增 ID 可被猜中，等于谁都能冒充别人。
 *   2. ★ **默认落盘**（`data/users/sessions.json`），所以**服务重启不掉线**。
 *      这点是用户明确要求的：手机加进主屏幕后，重启服务不该被踢出去重新登录。
 *      会话文件与账户数据同在 data/users/ 下（已被 .gitignore 排除）。
 *      设 JAVIS_SESSION_FILE=off 可退回"只存内存、重启即失效"。
 *   3. ★ 会话带绝对过期时间（默认 7 天）。不用滑动续期，
 *      避免"一直用就永不过期"。
 *   4. 上限保护：会话数达到上限时清理最旧的，防止内存被无限占。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const paths = require('./paths');

/** 会话 Cookie 名 */
const COOKIE_NAME = 'javis_sid';

/** 绝对有效期：30 天。手机加主屏后不该频繁要求重新登录。 */
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** 会话数上限（含所有账号），超出时淘汰最旧 */
const MAX_SESSIONS = 500;

/** 内存表：sid -> { username, role, createdAt, expiresAt } */
const sessions = new Map();

let loadedFromFile = false;

/**
 * 会话文件路径。
 *   · 未设置 JAVIS_SESSION_FILE → 默认 data/users/sessions.json（落盘，重启不掉线）
 *   · 设为 'off' / 'none' / '0' → 只存内存
 *   · 设为其它值 → 用该路径
 */
function sessionFile() {
  const v = process.env.JAVIS_SESSION_FILE;
  if (v === undefined || v === '') return path.join(paths.usersDir(), 'sessions.json');
  if (/^(off|none|0|false|no)$/i.test(v)) return '';
  return v;
}

function persist() {
  const f = sessionFile();
  if (!f) return;
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const data = { version: 1, sessions: [...sessions.entries()].map(([sid, v]) => ({ sid, ...v })) };
    const tmp = `${f}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, f);
  } catch (err) {
    console.error(`[session] 会话落盘失败（不影响运行）：${err.message}`);
  }
}

function loadFromFile() {
  const f = sessionFile();
  if (!f || loadedFromFile) return;
  loadedFromFile = true;
  try {
    if (!fs.existsSync(f)) return;
    const data = JSON.parse(fs.readFileSync(f, 'utf-8'));
    const now = Date.now();
    for (const s of data.sessions || []) {
      if (s && s.sid && s.username && s.expiresAt > now) {
        sessions.set(s.sid, {
          username: s.username,
          role: s.role,
          createdAt: s.createdAt || now,
          expiresAt: s.expiresAt,
        });
      }
    }
  } catch (err) {
    console.error(`[session] 会话文件损坏，按空会话继续：${err.message}`);
  }
}

/** 清掉已过期的会话；返回清理条数 */
function sweep() {
  const now = Date.now();
  let n = 0;
  for (const [sid, s] of sessions) {
    if (!s || s.expiresAt <= now) { sessions.delete(sid); n++; }
  }
  return n;
}

/** 淘汰最旧的会话直到不超上限 */
function enforceLimit() {
  if (sessions.size <= MAX_SESSIONS) return 0;
  const arr = [...sessions.entries()].sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
  const drop = sessions.size - MAX_SESSIONS;
  for (let i = 0; i < drop; i++) sessions.delete(arr[i][0]);
  return drop;
}

/**
 * 新建会话。
 * @param {string} username
 * @param {string} role
 * @returns {{sid:string, expiresAt:number}}
 */
function create(username, role) {
  loadFromFile();
  sweep();
  enforceLimit();
  const sid = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  const expiresAt = now + TTL_MS;
  sessions.set(sid, { username, role, createdAt: now, expiresAt });
  persist();
  return { sid, expiresAt };
}

/** 取会话（过期即删并返回 null） */
function get(sid) {
  loadFromFile();
  if (!sid) return null;
  const s = sessions.get(sid);
  if (!s) return null;
  if (s.expiresAt <= Date.now()) { sessions.delete(sid); persist(); return null; }
  return { ...s };
}

/** 删除单个会话（登出） */
function destroy(sid) {
  if (!sid) return false;
  const had = sessions.delete(sid);
  if (had) persist();
  return had;
}

/** 删除某账号的全部会话（改密码 / 删账号 / 改角色时用） */
function destroyForUser(username) {
  let n = 0;
  for (const [sid, s] of sessions) {
    if (s && s.username === username) { sessions.delete(sid); n++; }
  }
  if (n) persist();
  return n;
}

/** 会话统计（诊断用，不泄露 sid） */
function stats() {
  sweep();
  return { count: sessions.size, max: MAX_SESSIONS, ttlMs: TTL_MS, persisted: !!sessionFile() };
}

// ---------- Cookie 工具 ----------

/** 从 Cookie 头里取某个 cookie 的值 */
function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    let v = part.slice(i + 1).trim();
    try { v = decodeURIComponent(v); } catch { /* 保留原值 */ }
    out[k] = v;
  }
  return out;
}

/** 从请求里取会话 ID */
function sidOf(req) {
  const cookies = parseCookies(req && req.headers && req.headers.cookie);
  return cookies[COOKIE_NAME] || null;
}

/**
 * 生成 Set-Cookie 值。
 * HttpOnly：JS 读不到，防 XSS 偷会话。
 * SameSite=Lax：防 CSRF，同时不影响正常导航。
 * 不加 Secure：局域网多是 http，加了浏览器会拒收。
 */
function setCookieHeader(sid, maxAgeSec) {
  return `${COOKIE_NAME}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

/** 清除 Cookie 的 Set-Cookie 值 */
function clearCookieHeader() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

module.exports = {
  COOKIE_NAME,
  TTL_MS,
  MAX_SESSIONS,
  create,
  get,
  destroy,
  destroyForUser,
  sweep,
  stats,
  parseCookies,
  sidOf,
  setCookieHeader,
  clearCookieHeader,
};
