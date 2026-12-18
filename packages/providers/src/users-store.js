/**
 * UsersStore —— 账户与「每账户数据目录」
 *
 * 用户规模小，刻意不用数据库：
 *   data/users/users.json          账户表（只存加盐哈希，不存明文）
 *   data/users/<账号>/calendar.json  该账号的校历
 *   data/users/<账号>/schedule.json  该账号的课表
 *   data/users/<账号>/memos.json     该账号的备忘录
 *   data/users/<账号>/plans.json     该账号的选课计划
 *   data/users/<账号>/plan.json      该账号的培养方案图谱
 *   data/users/<账号>/records.json   该账号的修读记录
 *
 * 规则：
 *   - 账号/密码只允许 [A-Za-z0-9_] 且长度 >= 1（需求明确不做强度限制）。
 *   - 密码只存 scrypt 哈希 + 随机盐；接口接受明文创建，落盘前哈希。
 *   - 新账号：校历默认复制学校校历，其余空白；管理员可自行上传转换。
 *   - 初始三个账号：admin_huang / admin_HyLin（管理员）、test（游客，密码 1234）。
 *     两个管理员沿用仓库现有的课表、备忘录、培养计划、修读记录。
 *
 * 整个目录被 .gitignore 排除：账户数据只存在运行服务的这台机器上。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const paths = require('./paths');

const MAX_USERNAME_LEN = 32;
const MAX_PASSWORD_LEN = 128;
const USERNAME_RE = /^[A-Za-z0-9_]+$/;
const ROLES = ['admin', 'guest'];

const SEED_USERS = [
  { username: 'admin_huang', password: 'admin_huang', role: 'admin', seedData: true },
  { username: 'admin_HyLin', password: 'admin_HyLin', role: 'admin', seedData: true },
  { username: 'test', password: '1234', role: 'guest', seedData: false },
];

const RESERVED_NAMES = new Set(['me', 'admin', 'root', 'users', 'session', 'login', 'logout']);

let seededThisProcess = false;

function usersDir() {
  return paths.usersDir();
}

function usersFile() {
  return path.join(usersDir(), 'users.json');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** 原子写 JSON（与 MemoStore / PlanStore 同样的策略） */
function writeJsonAtomic(file, data) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const text = fs.readFileSync(file, 'utf-8');
    const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    return JSON.parse(clean);
  } catch (err) {
    try {
      const bak = `${file}.corrupt-${Date.now()}`;
      fs.renameSync(file, bak);
      console.error(`[users] 数据文件损坏，已备份到 ${bak}：${err.message}`);
    } catch {
      /* ignore */
    }
    return fallback;
  }
}

function readUsers() {
  const data = readJson(usersFile(), null);
  if (!data || !Array.isArray(data.users)) return { version: 1, users: [] };
  return data;
}

function writeUsers(data) {
  writeJsonAtomic(usersFile(), data);
}

/** 密码校验规则：仅允许字母、数字、下划线，长度 >= 1（不设强度限制） */
function validateCredentials(username, password) {
  const u = String(username == null ? '' : username);
  const p = String(password == null ? '' : password);
  if (!u) return { ok: false, error: '账号不能为空' };
  if (u.length > MAX_USERNAME_LEN) return { ok: false, error: `账号过长（最多 ${MAX_USERNAME_LEN} 位）` };
  if (!USERNAME_RE.test(u)) {
    return { ok: false, error: '账号只能包含英文字母大小写、阿拉伯数字和符号 _' };
  }
  if (RESERVED_NAMES.has(u.toLowerCase())) return { ok: false, error: `账号「${u}」为系统保留名` };
  if (/^demo-/i.test(u)) return { ok: false, error: '账号不能以 demo- 开头（与旧演示身份冲突）' };
  if (!p) return { ok: false, error: '密码不能为空' };
  if (p.length > MAX_PASSWORD_LEN) return { ok: false, error: `密码过长（最多 ${MAX_PASSWORD_LEN} 位）` };
  if (!USERNAME_RE.test(p)) {
    return { ok: false, error: '密码只能包含英文字母大小写、阿拉伯数字和符号 _' };
  }
  return { ok: true, value: { username: u, password: p } };
}

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), s, 32).toString('hex');
  return { salt: s, hash };
}

function verifyPassword(user, password) {
  if (!user || !user.salt || !user.hash) return false;
  const { hash } = hashPassword(password, user.salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(user.hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function publicUser(user) {
  return {
    username: user.username,
    role: user.role,
    createdAt: user.createdAt || null,
  };
}

function getUserRaw(username) {
  return readUsers().users.find((u) => u.username === username) || null;
}

function listUsers() {
  return readUsers().users.map(publicUser);
}

function userDir(username) {
  return path.join(usersDir(), username);
}

function userFile(username, name) {
  return path.join(userDir(username), name);
}

const EMPTY_MEMOS = { version: 1, memos: [] };
const EMPTY_PLANS = { version: 1, plans: [] };

/** 学校默认校历的原始 JSON（用于新账号初始化 / 重置） */
function defaultCalendarRaw() {
  const p = paths.calendarPath();
  try {
    if (!fs.existsSync(p)) return null;
    const text = fs.readFileSync(p, 'utf-8');
    const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    return JSON.parse(clean);
  } catch {
    return null;
  }
}

/** 一个空白的培养方案（没有课程/模块时，图谱接口也能正常返回） */
function blankPlan(username) {
  return {
    planId: `${username}-blank`,
    majorName: '未设置培养方案',
    grade: null,
    version: 'blank',
    totalCredits: 0,
    modules: [],
    nodes: [],
    edges: [],
    validation: { ok: true, errors: [], warnings: [], report: [] },
    stats: {
      courseCount: 0,
      requirementCount: 0,
      nodeCount: 0,
      edgeCount: 0,
      semesters: {},
    },
  };
}

/** 仓库里现有的培养方案（两个管理员作为初始数据） */
function currentSchoolPlan() {
  try {
    const p = paths.PLAN_PATH;
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch {
    return null;
  }
}

/** 旧版演示身份 demo-junior 的修读记录（当前数据的一部分） */
function legacyRecords() {
  try {
    const { MockProvider } = require('./mock/mock-provider');
    return MockProvider.getRecords('demo-junior') || {};
  } catch {
    return {};
  }
}

/** 初始化某个账号的数据文件；已存在的文件不覆盖 */
function initUserData(username, opts = {}) {
  ensureDir(userDir(username));

  const ensure = (name, makeContent) => {
    const f = userFile(username, name);
    if (fs.existsSync(f)) return;
    try {
      const content = makeContent();
      if (content === null || content === undefined) return;
      writeJsonAtomic(f, content);
    } catch (err) {
      console.error(`[users] 初始化 ${username}/${name} 失败：${err.message}`);
    }
  };

  ensure('calendar.json', () => {
    const cal = defaultCalendarRaw();
    return cal || { title: '校历', note: '', terms: [] };
  });

  if (opts.seedData) {
    ensure('memos.json', () => {
      const p = paths.memosPath();
      try {
        if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf-8'));
      } catch { /* fallthrough */ }
      return EMPTY_MEMOS;
    });
    ensure('schedule.json', () => {
      const p = paths.schedulePath();
      try {
        if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf-8'));
      } catch { /* fallthrough */ }
      return null;
    });
    ensure('plan.json', () => currentSchoolPlan());
    ensure('records.json', () => legacyRecords());
  }

  ensure('plans.json', () => EMPTY_PLANS);
  if (!opts.seedData) ensure('memos.json', () => EMPTY_MEMOS);
  if (!opts.seedData) ensure('records.json', () => ({}));
  if (!fs.existsSync(userFile(username, 'plan.json'))) {
    writeJsonAtomic(userFile(username, 'plan.json'), blankPlan(username));
  }
}

function createUser(username, password, role) {
  const v = validateCredentials(username, password);
  if (!v.ok) return { ok: false, error: v.error };
  if (!ROLES.includes(role)) return { ok: false, error: '角色只能是 admin 或 guest' };

  const data = readUsers();
  if (data.users.some((u) => u.username === v.value.username)) {
    return { ok: false, error: `账号「${v.value.username}」已存在` };
  }

  const { salt, hash } = hashPassword(v.value.password);
  const user = {
    username: v.value.username,
    role,
    salt,
    hash,
    createdAt: new Date().toISOString(),
  };
  data.users.push(user);
  writeUsers(data);
  initUserData(user.username, { seedData: false });
  return { ok: true, user: publicUser(user) };
}

function deleteUser(username) {
  const data = readUsers();
  const idx = data.users.findIndex((u) => u.username === username);
  if (idx === -1) return { ok: false, error: '未找到该账号' };
  const [removed] = data.users.splice(idx, 1);
  writeUsers(data);
  try {
    fs.rmSync(userDir(username), { recursive: true, force: true });
  } catch (err) {
    console.error(`[users] 删除数据目录失败：${err.message}`);
  }
  return { ok: true, user: publicUser(removed) };
}

function setPassword(username, password) {
  const data = readUsers();
  const user = data.users.find((u) => u.username === username);
  if (!user) return { ok: false, error: '未找到该账号' };
  const v = validateCredentials(username, password);
  if (!v.ok) return { ok: false, error: v.error };
  const { salt, hash } = hashPassword(v.value.password);
  user.salt = salt;
  user.hash = hash;
  writeUsers(data);
  return { ok: true };
}

function setRole(username, role) {
  if (!ROLES.includes(role)) return { ok: false, error: '角色只能是 admin 或 guest' };
  const data = readUsers();
  const user = data.users.find((u) => u.username === username);
  if (!user) return { ok: false, error: '未找到该账号' };
  user.role = role;
  writeUsers(data);
  return { ok: true, user: publicUser(user) };
}

/** 首次运行初始化：写入三个内置账号，并补齐数据目录 */
function ensureInitialized() {
  if (seededThisProcess) return;
  seededThisProcess = true;
  ensureDir(usersDir());

  let data = readUsers();
  let changed = false;
  if (!fs.existsSync(usersFile()) || !data.users.length) {
    data = { version: 1, users: [] };
    for (const s of SEED_USERS) {
      const { salt, hash } = hashPassword(s.password);
      data.users.push({
        username: s.username,
        role: s.role,
        salt,
        hash,
        createdAt: new Date().toISOString(),
      });
    }
    writeUsers(data);
    changed = true;
    console.log(`[users] 已初始化账号：${SEED_USERS.map((s) => s.username).join('、')}`);
  }

  // 为仍不存在的账号数据目录补齐（仅在目录/文件缺失时写入，不覆盖用户数据）
  for (const s of SEED_USERS) {
    if (data.users.some((u) => u.username === s.username)) {
      initUserData(s.username, { seedData: s.seedData });
    }
  }
  for (const u of data.users) {
    initUserData(u.username, { seedData: false });
  }
  void changed;
}

function readUserJson(username, name, fallback) {
  return readJson(userFile(username, name), fallback);
}

function writeUserJson(username, name, data) {
  writeJsonAtomic(userFile(username, name), data);
}

/** 把某账号的校历重置为学校默认校历 */
function resetUserCalendar(username) {
  const cal = defaultCalendarRaw();
  if (!cal) return { ok: false, error: '学校默认校历文件不存在' };
  writeUserJson(username, 'calendar.json', cal);
  return { ok: true };
}

/** 清空某账号的课表（保留空课表结构，避免后续读取 404） */
function clearUserSchedule(username) {
  writeUserJson(username, 'schedule.json', {
    title: '',
    term: '',
    note: '',
    anonymized: true,
    source: {},
    courses: [],
    sessions: [],
    intensive: [],
  });
  return { ok: true };
}

/** 该账号的修读记录（没有则空对象） */
function getUserRecords(username) {
  return readUserJson(username, 'records.json', {});
}

/** 该账号当前培养方案（没有则空白方案） */
function getUserPlan(username) {
  const p = readUserJson(username, 'plan.json', null);
  return p && Array.isArray(p.nodes) ? p : blankPlan(username);
}

function writeUserPlan(username, plan) {
  writeUserJson(username, 'plan.json', plan);
}

module.exports = {
  ensureInitialized,
  validateCredentials,
  listUsers,
  getUserRaw,
  publicUser,
  verifyPassword,
  createUser,
  deleteUser,
  setPassword,
  setRole,
  userDir,
  userFile,
  readUserJson,
  writeUserJson,
  resetUserCalendar,
  clearUserSchedule,
  getUserRecords,
  getUserPlan,
  writeUserPlan,
  blankPlan,
  defaultCalendarRaw,
  ROLES,
  USERNAME_RE,
  MAX_USERNAME_LEN,
  MAX_PASSWORD_LEN,
  SEED_USERS,
};
