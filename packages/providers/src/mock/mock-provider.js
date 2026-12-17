/**
 * MockProvider —— P2 私密数据的唯一来源
 *
 * 合规要求原文："涉及身份认证、财务、人事、学籍……演示使用模拟数据；
 *              不得收集或公开真实账号、口令及个人敏感信息。"
 *
 * 因此本项目不实现任何教务系统登录，课表/成绩全部来自本 Provider。
 * 若将来学校授权开放数据接口，只需替换本文件的实现，
 * 上层业务代码无需改动（这是接口一致性的价值）。
 *
 * 成绩不是逐条硬编码，而是用「确定性伪随机」按学号种子生成：
 *  - 同一学生每次得到相同结果（可复现）
 *  - 三个演示画像有明确差异（新生 / 中上 / 挂科）
 */

const { PLAN_PATH } = require('../paths');

const fs = require('fs');

/** 简单确定性哈希，用作伪随机种子 */
function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32：小巧的确定性 PRNG */
function makeRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 分数 → 绩点
 *
 * 换算规则（按需求明确指定）：
 *   60 分 = 1.0，90 分 = 4.0，91 分 = 4.1，以此类推（每分 +0.1，无上限）
 *   60 分以下不及格，绩点为 0
 *
 * 即：(-inf, 60) → 0；[60, +inf) → (score - 50) / 10
 *
 * 与常见的"分段映射"（85→3.7、82→3.3…）不同，这里是**连续线性**的：
 * 多考 1 分就多 0.1 绩点，不存在"卡在某个档位"的跳变。
 * 90 分以上继续每分 +0.1，因此 100 分对应 5.0。
 *
 * 注意：本函数只做分数→绩点换算，不含任何"是否通过"的业务判断；
 * 及格线（60）由 state.js 的 PASS_SCORE 单独控制。
 */
function scoreToGpa(score) {
  const s = Number(score);
  if (!Number.isFinite(s)) return 0;
  if (s < 60) return 0;
  // 保留一位小数，避免浮点误差（如 91.00000001 → 4.1）
  return Math.round((s - 50) * 10) / 100;
}

/**
 * 生成本科生的修读记录。
 *
 * 规则（模拟真实学业进程）：
 *  - 学期 < 当前学期：已出成绩（passed / failed）
 *  - 学期 == 当前学期：在修（ongoing）
 *  - 学期 > 当前学期：未修（不产生记录）
 */
function generateRecords(plan, profile) {
  const rng = makeRng(hashSeed(profile.id + '|' + profile.studentNo));
  const records = {};
  const cur = profile.currentSemester;

  // 三个画像的成绩分布参数
  const preset = {
    'demo-freshman': { mean: 0, spread: 0, failRate: 0 },
    'demo-junior': { mean: 82, spread: 9, failRate: 0.04 },
    'demo-warning': { mean: 68, spread: 13, failRate: 0.22 },
  }[profile.id] || { mean: 78, spread: 10, failRate: 0.08 };

  for (const n of plan.nodes) {
    if (n.kind !== 'course') continue;
    if (n.semester == null) continue;

    if (n.semester < cur) {
      // 正态近似：用三次均匀分布求和逼近
      const noise = (rng() + rng() + rng() - 1.5) * 2;
      let score = preset.mean + noise * preset.spread;
      // 实践类课程通常给分偏高
      if ((n.nature || '').includes('实践')) score += 6;
      if (rng() < preset.failRate) score = 38 + rng() * 20;

      score = Math.max(0, Math.min(100, Math.round(score)));
      const failed = score < 60;
      records[n.id] = {
        status: failed ? 'failed' : 'passed',
        score,
        gpa: scoreToGpa(score),
        semester: n.semester,
      };
    } else if (n.semester === cur) {
      records[n.id] = { status: 'ongoing', semester: n.semester };
    }
  }

  // 重修：若存在同名课程更早学期的通过记录，则清除挂科
  const byName = new Map();
  for (const n of plan.nodes) {
    if (n.kind !== 'course') continue;
    if (!byName.has(n.name)) byName.set(n.name, []);
    byName.get(n.name).push(n);
  }
  for (const [, list] of byName) {
    if (list.length < 2) continue;
    list.sort((a, b) => (a.semester || 0) - (b.semester || 0));
    const passedLater = list.some((n) => records[n.id] && records[n.id].status === 'passed');
    if (passedLater) {
      for (const n of list) {
        const r = records[n.id];
        if (r && r.status === 'failed') {
          r.status = 'passed';
          r.score = 62;
          r.gpa = scoreToGpa(62);
          r.retake = true;
        }
      }
    }
  }

  return records;
}

let _planCache = null;
function loadPlan() {
  if (_planCache) return _planCache;
  _planCache = JSON.parse(fs.readFileSync(PLAN_PATH, 'utf-8'));
  return _planCache;
}

/**
 * MockProvider 接口。
 * 与未来的真实 Provider 保持完全相同的签名与返回结构。
 */
const MockProvider = {
  /** 是否为演示数据（前端据此显示"演示数据"角标） */
  isDemo: true,

  listStudents() {
    const file = JSON.parse(
      fs.readFileSync(require('../paths').MOCK_STUDENTS_PATH, 'utf-8')
    );
    return file.demoStudents.map((s) => ({
      id: s.id,
      label: s.label,
      subtitle: s.subtitle,
      studentNo: s.studentNo,
      major: s.major,
      grade: s.grade,
      currentSemester: s.currentSemester,
      description: s.description,
    }));
  },

  getStudent(id) {
    const list = this.listStudents();
    return list.find((s) => s.id === id) || list[1] || list[0];
  },

  /** 返回该学生的全部修读记录：{ [courseId]: {status, score, gpa, semester} } */
  getRecords(studentId) {
    const plan = loadPlan();
    const student = this.getStudent(studentId);
    return generateRecords(plan, student);
  },
};

module.exports = { MockProvider, generateRecords, scoreToGpa, makeRng, hashSeed };
