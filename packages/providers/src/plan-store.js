/**
 * PlanStore —— 学生的选课计划（最多 3 个）
 *
 * 与 MemoStore 同构：服务端文件 + 原子写 + 文件损坏不炸服务。
 *
 * 为什么是"计划"而不是"选课结果"：
 *   这是学生自己排的预案（"如果这样选会怎样"），
 *   不是教务系统的正式选课记录。界面上要明确区分，
 *   不能让用户以为是真实选课（数据要求里那条"不得冒充学校官方系统"）。
 *
 * 设计要点：
 *   1. ★ 每个学生最多 3 个计划 —— 这是需求明确的上限，硬性拒绝第 4 个。
 *   2. ★ 同时只有一个"激活"计划，切换激活不影响其它计划的内容。
 *   3. ★ 全程同步 IO：读-改-写必须原子，否则并发请求会互相覆盖。
 *   4. 计划名限长、去重（同一学生不能有两个同名计划），避免界面上分不清。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const paths = require('./paths');

const MAX_PLANS_PER_STUDENT = 3;
const MAX_NAME_LEN = 24;
const MAX_COURSES = 80; // 单个计划的课程数上限，防止异常输入撑爆文件

const EMPTY = { version: 1, plans: [] };

function defaultFilePath() {
  return paths.plansPath ? paths.plansPath() : paths.PLANS_PATH;
}

/**
 * 创建一个绑定到指定文件的选课计划仓库。
 * 不传 filePathFn 时使用全局默认路径，保持旧调用方式完全兼容。
 */
function createStore(filePathFn) {
    function filePath() {
      return filePathFn ? filePathFn() : defaultFilePath();
    }


  function readAll() {
    const FILE = filePath();
    try {
      if (!fs.existsSync(FILE)) return { ...EMPTY, plans: [] };
      const raw = fs.readFileSync(FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.plans)) return { ...EMPTY, plans: [] };
      return parsed;
    } catch (err) {
      try {
        const bak = `${FILE}.corrupt-${Date.now()}`;
        fs.renameSync(FILE, bak);
        console.error(`[plan] 选课计划文件损坏，已备份到 ${bak}：${err.message}`);
      } catch {
        /* 备份失败不阻断主流程 */
      }
      return { ...EMPTY, plans: [] };
    }
  }

  /** 原子写：临时文件 + rename */
  function writeAll(data) {
    const FILE = filePath();
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, FILE);
  }

  function normalizeName(name) {
    return String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
  }

  /** 取某学生的全部计划，按创建时间升序 */
  function listFor(studentId, opts = {}) {
    const plans = readAll().plans.filter((p) => p.studentId === studentId);
    plans.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));

    if (!opts.planId) return plans;

    // 首次访问某学生时自动建一个默认计划，避免界面空着无从下手
    return plans;
  }

  /** 确保某学生至少有一个计划（首次使用时自动创建"计划 A"） */
  function ensureDefault(studentId) {
    const data = readAll();
    const mine = data.plans.filter((p) => p.studentId === studentId);
    if (mine.length) return mine.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));

    const plan = {
      id: crypto.randomUUID(),
      studentId,
      name: '计划 A',
      courseIds: [],
      active: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    data.plans.push(plan);
    writeAll(data);
    return [plan];
  }

  function getById(studentId, planId) {
    return readAll().plans.find((p) => p.studentId === studentId && p.id === planId) || null;
  }

  /**
   * 新建计划。
   * @returns {{ok:true, plan} | {ok:false, code, error}}
   */
  function create(studentId, input = {}) {
    const data = readAll();
    const mine = data.plans.filter((p) => p.studentId === studentId);

    if (mine.length >= MAX_PLANS_PER_STUDENT) {
      return {
        ok: false,
        code: 'LIMIT_PLANS',
        error: `每位学生最多保存 ${MAX_PLANS_PER_STUDENT} 个选课计划，请先删除一个再新建`,
      };
    }

    // 名称：默认"计划 B/C"，也可自定义
    const fallbackLetter = String.fromCharCode(65 + mine.length); // A/B/C
    const name = normalizeName(input.name) || `计划 ${fallbackLetter}`;
    if (name.length > MAX_NAME_LEN) {
      return {
        ok: false,
        code: 'INVALID_NAME',
        error: `计划名称过长（${name.length} > ${MAX_NAME_LEN} 字）`,
      };
    }
    if (mine.some((p) => p.name === name)) {
      return { ok: false, code: 'DUPLICATE_NAME', error: `已存在同名计划「${name}」` };
    }

    const shouldActivate = input.active === true || mine.length === 0;

    const plan = {
      id: crypto.randomUUID(),
      studentId,
      name,
      courseIds: [],
      active: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // 激活新计划时，把同学生其它计划置为非激活
    if (shouldActivate) {
      for (const p of data.plans) {
        if (p.studentId === studentId) p.active = false;
      }
      plan.active = true;
    }

    data.plans.push(plan);
    writeAll(data);
    return { ok: true, plan };
  }

  /** 重命名 */
  function rename(studentId, planId, name) {
    const data = readAll();
    const plan = data.plans.find((p) => p.studentId === studentId && p.id === planId);
    if (!plan) return { ok: false, code: 'NOT_FOUND', error: '未找到该计划' };

    const n = normalizeName(name);
    if (!n) return { ok: false, code: 'INVALID_NAME', error: '计划名称不能为空' };
    if (n.length > MAX_NAME_LEN) {
      return { ok: false, code: 'INVALID_NAME', error: `计划名称过长（${n.length} > ${MAX_NAME_LEN} 字）` };
    }
    const dup = data.plans.some(
      (p) => p.studentId === studentId && p.id !== planId && p.name === n
    );
    if (dup) return { ok: false, code: 'DUPLICATE_NAME', error: `已存在同名计划「${n}」` };

    plan.name = n;
    plan.updatedAt = new Date().toISOString();
    writeAll(data);
    return { ok: true, plan };
  }

  /** 删除（不允许删到 0 个：始终保留至少一个，避免界面空白） */
  function remove(studentId, planId) {
    const data = readAll();
    const mine = data.plans.filter((p) => p.studentId === studentId);
    if (mine.length <= 1) {
      return {
        ok: false,
        code: 'LAST_PLAN',
        error: '至少要保留一个选课计划。如需清空内容，请使用「清空」而不是删除。',
      };
    }
    const idx = data.plans.findIndex((p) => p.studentId === studentId && p.id === planId);
    if (idx === -1) return { ok: false, code: 'NOT_FOUND', error: '未找到该计划' };

    const wasActive = data.plans[idx].active;
    const [removed] = data.plans.splice(idx, 1);

    // 删掉的是激活计划时，把剩下的第一个设为激活
    if (wasActive) {
      const rest = data.plans.filter((p) => p.studentId === studentId);
      if (rest.length) rest[0].active = true;
    }
    writeAll(data);
    return { ok: true, removed };
  }

  /** 设为当前激活计划 */
  function activate(studentId, planId) {
    const data = readAll();
    const mine = data.plans.filter((p) => p.studentId === studentId);
    const target = mine.find((p) => p.id === planId);
    if (!target) return { ok: false, code: 'NOT_FOUND', error: '未找到该计划' };

    for (const p of mine) p.active = p.id === planId;
    target.updatedAt = new Date().toISOString();
    writeAll(data);
    return { ok: true, plan: target };
  }

  /**
   * 覆盖某计划的课程集合。
   * 传整个数组而不是"加一门/删一门"，是因为前端本身就是"选中状态整体提交"，
   * 这样天然幂等，重试不会造成重复。
   */
  function setCourses(studentId, planId, courseIds) {
    const data = readAll();
    const plan = data.plans.find((p) => p.studentId === studentId && p.id === planId);
    if (!plan) return { ok: false, code: 'NOT_FOUND', error: '未找到该计划' };

    if (!Array.isArray(courseIds)) {
      return { ok: false, code: 'INVALID_INPUT', error: 'courseIds 必须是数组' };
    }
    const uniq = Array.from(new Set(courseIds.map((x) => String(x).trim()).filter(Boolean)));
    if (uniq.length > MAX_COURSES) {
      return {
        ok: false,
        code: 'TOO_MANY',
        error: `单个计划最多 ${MAX_COURSES} 门课程（当前 ${uniq.length}）`,
      };
    }

    plan.courseIds = uniq;
    plan.updatedAt = new Date().toISOString();
    writeAll(data);
    return { ok: true, plan };
  }

  /** 单门课增删（便于前端做"点一下"操作，避免每次回传整个数组） */
  function toggleCourse(studentId, planId, courseId, picked) {
    const plan = getById(studentId, planId);
    if (!plan) return { ok: false, code: 'NOT_FOUND', error: '未找到该计划' };

    const set = new Set(plan.courseIds);
    const cid = String(courseId);
    if (picked) set.add(cid);
    else set.delete(cid);

    return setCourses(studentId, planId, Array.from(set));
  }

  /** 清空某计划的课程 */
  function clear(studentId, planId) {
    return setCourses(studentId, planId, []);
  }

  /** 复制一个计划（学生常想"基于当前方案改一版"） */
  function duplicate(studentId, planId) {
    const src = getById(studentId, planId);
    if (!src) return { ok: false, code: 'NOT_FOUND', error: '未找到该计划' };

    const data = readAll();
    const mine = data.plans.filter((p) => p.studentId === studentId);
    if (mine.length >= MAX_PLANS_PER_STUDENT) {
      return {
        ok: false,
        code: 'LIMIT_PLANS',
        error: `每位学生最多保存 ${MAX_PLANS_PER_STUDENT} 个选课计划`,
      };
    }

    // 生成不重名的名字：计划 A → 计划 A（副本）→ 计划 A（副本2）
    let base = `${src.name}（副本）`;
    let name = base;
    let i = 2;
    while (mine.some((p) => p.name === name)) {
      name = `${base}${i}`;
      i++;
    }
    if (name.length > MAX_NAME_LEN) name = name.slice(0, MAX_NAME_LEN);

    const plan = {
      id: crypto.randomUUID(),
      studentId,
      name,
      courseIds: src.courseIds.slice(),
      active: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    data.plans.push(plan);
    writeAll(data);
    return { ok: true, plan };
  }


  return {
    listFor,
    ensureDefault,
    getById,
    create,
    rename,
    remove,
    activate,
    setCourses,
    toggleCourse,
    clear,
    duplicate,
    readAll,
    filePath,
    MAX_PLANS_PER_STUDENT,
    MAX_NAME_LEN,
    MAX_COURSES,
  };
}

const defaultStore = createStore();

module.exports = {
  ...defaultStore,
  /** 创建绑定到指定文件的独立仓库（多账户用） */
  forFile(filePath) {
    return createStore(() => filePath);
  },
  createStore,
  MAX_PLANS_PER_STUDENT,
  MAX_NAME_LEN,
  MAX_COURSES,
};

