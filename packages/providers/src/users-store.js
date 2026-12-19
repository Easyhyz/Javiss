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
 *   - 初始三个账号 = 三个演示学生：demo_freshman / demo_junior / demo_warning。
 *     账号密码相同，登录后看到的就是该学生本人的成绩、缺口、课表与选课计划；
 *     顶栏不再有"演示身份"下拉。
 *   - 管理员不再默认内置（否则登录界面就会混进一套"非学生"的账号）。
 *     需要账号管理能力时，用 `node tools/make-admin.js <账号> <密码>` 建一个管理员。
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

/**
 * 内置账号 = 三个演示学生画像。
 *
 * 以前这里是 admin_huang / admin_HyLin / test 三个"通用"账号；
 * 用户要求把「3 个演示学生测试数据」和登录界面统一起来：
 * 新生 / 大三 / 预警 各自就是一个登录账号，登录后看到的就是这个学生本人的
 * 成绩、缺口、课表和选课计划。顶栏的"演示身份"下拉因此被删掉。
 *
 * 账号名固定用 `demo_` 前缀（校验只禁止 `demo-`，下划线合法），
 * 这样能和旧的演示身份 id（demo-junior 等）一眼对应上，
 * 也保留 studentId 字段把账号与修读画像绑定。
 */
const SEED_USERS = [
  {
    username: 'demo_freshman',
    password: 'demo_freshman',
    role: 'guest',
    studentId: 'demo-freshman',
    displayName: '大一新生',
    seedData: true,
  },
  {
    username: 'demo_junior',
    password: 'demo_junior',
    role: 'guest',
    studentId: 'demo-junior',
    displayName: '大三在读',
    seedData: true,
  },
  {
    username: 'demo_warning',
    password: 'demo_warning',
    role: 'guest',
    studentId: 'demo-warning',
    displayName: '学业预警',
    seedData: true,
  },
];

/**
 * #16 的旧内置账号。用户已明确要求去掉，启动时把它们及其数据目录一并清理。
 * 只清理这三个固定名字，不会碰用户自己注册的其它账号。
 */
const LEGACY_SEED_USERNAMES = ['admin_huang', 'admin_HyLin', 'test'];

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
  const out = {
    username: user.username,
    role: user.role,
    createdAt: user.createdAt || null,
  };
  // 演示学生账号携带画像信息：前端顶栏显示「大三在读」而不是下划线账号；
  // 普通注册账号没有这两个字段，前端自动回退到 username。
  if (user.displayName) out.displayName = user.displayName;
  if (user.studentId) out.studentId = user.studentId;
  return out;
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

/** 某个演示画像的修读记录（确定性生成，同一画像每次一致） */
function recordsForStudent(studentId) {
  try {
    const { MockProvider } = require('./mock/mock-provider');
    return MockProvider.getRecords(studentId) || {};
  } catch {
    return {};
  }
}

/**
 * 某个演示学生的初始选课计划。
 *
 * 注意归属：ProposedPlanStore 按「账号名」归属计划（/api/me/plans 用 req.user.username），
 * 而仓库里的 plans.json 按「演示画像 id」归属（demo-junior）。
 * 所以这里要把 studentId 改写成账号名，否则登录后计划列表会是空的。
 * 课程内容从画像那条复制过来（当前都是空的「计划 A」）。
 */
function seedPlansFor(username, studentId) {
  const now = new Date().toISOString();
  try {
    const file = path.join(paths.ROOT, 'infra/seed/mock/plans.json');
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
      const mine = (data.plans || [])
        .filter((p) => p.studentId === studentId)
        .map((p) => ({
          id: crypto.randomUUID(),
          studentId: username,
          name: p.name || '计划 A',
          courseIds: Array.isArray(p.courseIds) ? p.courseIds.slice() : [],
          active: true,
          createdAt: p.createdAt || now,
          updatedAt: now,
        }));
      if (mine.length) {
        // 只保留一个激活计划，避免界面默认选到非激活那条
        mine.forEach((p, i) => { p.active = i === 0; });
        return { version: 1, plans: mine };
      }
    }
  } catch { /* fallthrough */ }
  return {
    version: 1,
    plans: [
      {
        id: crypto.randomUUID(),
        studentId: username,
        name: '计划 A',
        courseIds: [],
        active: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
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
    // 三个演示学生共用学校这份校历/课表（与"未登录演示视图"看到的一致），
    // 成绩、缺口、选课计划则按各自的 studentId 生成。
    ensure('memos.json', () => EMPTY_MEMOS);
    ensure('schedule.json', () => {
      const p = paths.schedulePath();
      try {
        if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf-8'));
      } catch { /* fallthrough */ }
      return null;
    });
    ensure('plan.json', () => currentSchoolPlan());
    ensure('records.json', () => recordsForStudent(opts.studentId));
    ensure('plans.json', () => seedPlansFor(username, opts.studentId));
  }

  if (!opts.seedData) ensure('plans.json', () => EMPTY_PLANS);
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

/** 首次运行初始化：写入三个演示学生账号，并补齐数据目录 */
function ensureInitialized() {
  if (seededThisProcess) return;
  seededThisProcess = true;
  ensureDir(usersDir());

  const data = readUsers();
  let changed = false;

  // 1) 清理 #16 的内置管理员/游客账号。
  //    用户明确要求"把 3 个演示学生和登录界面统一"，所以旧账号及其数据目录
  //    一并移除（目录是账户私有数据，删账号后留着只会变成无主垃圾）。
  //    这里只认这三个固定名字，绝不碰用户自己注册的账号。
  const legacy = data.users.filter((u) => LEGACY_SEED_USERNAMES.includes(u.username));
  if (legacy.length) {
    data.users = data.users.filter((u) => !LEGACY_SEED_USERNAMES.includes(u.username));
    changed = true;
    for (const u of legacy) {
      try {
        fs.rmSync(userDir(u.username), { recursive: true, force: true });
      } catch (err) {
        console.error(`[users] 清理旧账号目录 ${u.username} 失败：${err.message}`);
      }
    }
    console.log(`[users] 已移除旧内置账号：${legacy.map((u) => u.username).join('、')}`);
  }

  // 2) 补齐三个演示学生账号（已存在的不重建 —— 密码可能被管理员改过）。
  for (const s of SEED_USERS) {
    let u = data.users.find((x) => x.username === s.username);
    if (!u) {
      const { salt, hash } = hashPassword(s.password);
      u = {
        username: s.username,
        role: s.role,
        salt,
        hash,
        studentId: s.studentId,
        displayName: s.displayName,
        createdAt: new Date().toISOString(),
      };
      data.users.push(u);
      changed = true;
      console.log(
        `[users] 已初始化演示账号：${s.username}（${s.displayName} / ${s.studentId}）`
      );
    } else {
      // 老数据可能没有画像字段：补上，前端才能显示「大三在读」并绑定数据
      if (u.studentId !== s.studentId) { u.studentId = s.studentId; changed = true; }
      if (u.displayName !== s.displayName) { u.displayName = s.displayName; changed = true; }
    }
  }

  if (changed) writeUsers(data);

  // 3) 可选运维管理员：仅在启动前显式设置了 JAVIS_ADMIN_USER / JAVIS_ADMIN_PASSWORD 时创建。
  //
  //    为什么不再默认内置管理员：用户要求登录界面只保留三个演示学生账号；
  //    默认再塞一个 admin 账号会让"登录界面 = 3 个学生"这件事不成立。
  //    但账号管理功能仍需要管理员，所以改成**显式开启**，不设就只用学生账号。
  const adminUser = (process.env.JAVIS_ADMIN_USER || '').trim();
  const adminPass = process.env.JAVIS_ADMIN_PASSWORD || '';
  if (adminUser && adminPass) {
    const isSeedName = SEED_USERS.some((s) => s.username === adminUser);
    const v = validateCredentials(adminUser, adminPass);
    if (isSeedName) {
      console.error(`[users] JAVIS_ADMIN_USER 不能使用演示账号名：${adminUser}`);
    } else if (!v.ok) {
      console.error(`[users] JAVIS_ADMIN_USER 无效：${v.error}`);
    } else {
      let u = data.users.find((x) => x.username === adminUser);
      if (!u) {
        const { salt, hash } = hashPassword(adminPass);
        u = {
          username: adminUser,
          role: 'admin',
          salt,
          hash,
          createdAt: new Date().toISOString(),
        };
        data.users.push(u);
        writeUsers(data);
        console.log(`[users] 已按环境变量创建管理员：${adminUser}`);
      } else if (u.role !== 'admin') {
        u.role = 'admin';
        writeUsers(data);
        console.log(`[users] 已按环境变量将 ${adminUser} 提升为管理员`);
      }
    }
  }

  // 4) 补齐各账号的数据文件（仅在文件缺失时写入，不覆盖用户已有数据）。
  //    三个演示学生的成绩/缺口/计划都按自己的 studentId 播种，互不串号。
  const seedNames = new Set(SEED_USERS.map((s) => s.username));
  for (const s of SEED_USERS) {
    if (!data.users.some((u) => u.username === s.username)) continue;
    initUserData(s.username, { seedData: true, studentId: s.studentId });
  }
  for (const u of data.users) {
    if (seedNames.has(u.username)) continue;
    initUserData(u.username, { seedData: false });
  }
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
