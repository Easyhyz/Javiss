/**
 * 先修推荐引擎 —— 「AI 推荐学什么」
 *
 * 本项目明确不调用外部大模型 / 外部 API（运行环境不访问外网，也没有可用的
 * 模型密钥），因此这里用**确定性的规则引擎**实现"推荐"：
 * 输入是培养方案 + 学生的修读记录 + 当前选课计划，输出是一份可解释的
 * 课程推荐清单。每一条都带"为什么推荐"，学生能看懂、也能复核。
 *
 * 推荐依据（按优先级）：
 *   1. 先修已满足 —— 这门课的前置课程都已通过（这是最硬的条件）
 *   2. 推荐立刻解锁 —— 学完这门，能解锁多少门后续课（先修链价值）
 *   3. 补毕业缺口 —— 必修未修 / 挂科待重修 / 学分缺口
 *   4. 补齐选修组 —— 哪个选修组还没达到最低学分
 *   5. 适应当前学期 —— 优先推荐本学期应修的课，其次才是更早/更晚的
 *
 * 设计原则：
 *   · 纯函数，不碰 IO，前后端/单测可共用
 *   · 每条推荐给 reasons（人话原因）与 score（可比较），而不是只给课程号
 *   · 先修的判定口径与 blockedByPrereq 一致：只有"通过"才算满足，
 *     "在修"不算（还没出成绩），挂科不算。
 */

const { nodeState, NODE_STATES } = require('./state');
const { prereqClosure, dependents } = require('./graph');
const { groupOfCourse } = require('./elective-rules');

const round2 = (n) => Math.round(n * 100) / 100;

/** 这门课是否已通过（只有通过才算满足先修） */
function passed(records, id) {
  const rec = records && records[id];
  if (!rec) return false;
  if (rec.status === 'ongoing') return false;
  const st = nodeState({ kind: 'course' }, rec);
  return st === NODE_STATES.EXCELLENT || st === NODE_STATES.GOOD || st === NODE_STATES.PASS;
}

/** 是否已在本学期修读（在修） */
function ongoing(records, id) {
  const rec = records && records[id];
  return !!(rec && rec.status === 'ongoing');
}

/** 是否挂科（需要重修） */
function failed(records, id) {
  const rec = records && records[id];
  return !!(rec && rec.status === 'failed');
}

/**
 * 对每个候选课程算出一个可解释的推荐结果。
 *
 * @param {object} plan 培养方案（nodes/edges/modules）
 * @param {object} records 修读记录 { [courseId]: {status, score, gpa} }
 * @param {object} opts
 * @param {number} [opts.currentSemester] 当前学期（不传则由记录与计划推断）
 * @param {Array<string>} [opts.pickedIds] 当前选课计划里已选的课程
 * @param {number} [opts.limit=8] 返回条数
 * @returns {object} { items, summary, meta }
 */
function recommendCourses(plan, records, opts = {}) {
  const nodes = plan.nodes || [];
  const edges = plan.edges || [];
  const rec = records || {};
  const picked = new Set((opts.pickedIds || []).map(String));
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 8));

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const courseNodes = nodes.filter((n) => n.kind === 'course');

  // 当前学期：显式传入优先；否则用"有在修记录的最大学期"；
  // 再否则取"已通过记录的最大学期 + 1"（下学期）。
  let currentSemester = Number.isFinite(Number(opts.currentSemester))
    ? Number(opts.currentSemester)
    : null;
  if (!currentSemester) {
    const ongoingSems = Object.entries(rec)
      .filter(([id, r]) => r && r.status === 'ongoing')
      .map(([id]) => (byId.get(id) || {}).semester)
      .filter((s) => Number.isFinite(s));
    if (ongoingSems.length) currentSemester = Math.max(...ongoingSems);
  }
  if (!currentSemester) {
    const passedSems = Object.entries(rec)
      .filter(([id, r]) => r && r.status === 'passed')
      .map(([id]) => (byId.get(id) || {}).semester)
      .filter((s) => Number.isFinite(s));
    currentSemester = passedSems.length ? Math.max(...passedSems) + 1 : 1;
  }

  // 已通过课程集合：用于判断候选课的先修是否满足
  // （用 records 直接判断，与 blockedByPrereq 同一口径）
  const items = [];
  for (const n of courseNodes) {
    // 已通过的不推荐；在修的不需要再推荐（但可提示"在修"）；计划内已选的不重复推荐
    const alreadyPassed = passed(rec, n.id);
    const isOngoing = ongoing(rec, n.id);
    if (alreadyPassed) continue;
    if (picked.has(n.id)) continue;

    const prereqIds = prereqClosure(n.id, edges);
    const unmet = prereqIds.filter((pid) => !passed(rec, pid));
    const blocked = unmet.length > 0;

    // 先修不满足的课只作为"将来可解锁"信息，不进入推荐清单。
    // 例外：挂科的课需要重修，即使先修有问题也优先提示（通常是先修本身挂了）。
    if (blocked && !failed(rec, n.id)) continue;

    const reasons = [];
    let score = 0;

    const st = nodeState(n, rec[n.id]);
    const isMandatory = (n.nature || '').includes('必修');
    const isFailed = failed(rec, n.id);
    const deps = dependents(n.id, edges);
    const unlockCount = deps.length;

    // 1. 先修已满足（基础分）
    if (!blocked) {
      score += 20;
      reasons.push('先修课程已通过');
    }

    // 2. 挂科待重修：最优先
    if (isFailed) {
      score += 50;
      reasons.push(`挂科待重修（${rec[n.id].score ?? '-'} 分）`);
    }

    // 3. 必修未修：毕业刚需
    if (isMandatory && !isFailed) {
      score += 25;
      reasons.push('必修课程，尚未修读');
    }

    // 4. 学期匹配：当前学期 / 更早未修 / 未来
    const sem = Number(n.semester) || 99;
    if (sem === currentSemester) {
      score += 15;
      reasons.push(`建议第 ${sem} 学期修读`);
    } else if (sem < currentSemester) {
      score += 18;
      reasons.push(`第 ${sem} 学期课程尚未修完（已到第 ${currentSemester} 学期）`);
    } else if (sem === currentSemester + 1) {
      score += 6;
      reasons.push(`下学期（第 ${sem} 学期）可修`);
    } else {
      score -= 5;
    }

    // 5. 先修链价值：这门课解锁多少后续课
    if (unlockCount > 0) {
      score += Math.min(12, unlockCount * 3);
      reasons.push(`学完可解锁 ${unlockCount} 门后续课程`);
    }

    // 6. 正在修：不给推荐分，但保留可见（学生可能想看"这门在修"）
    if (isOngoing) {
      score -= 30;
      reasons.push('当前学期正在修读');
    }

    // 7. 选修课：所属选修组是否还差学分（由 opts.groupNeeds 传入）
    const grp = groupOfCourse(n.id);
    if (grp && !isMandatory) {
      reasons.push(`属于「${grp.short}」选修组（门槛 ≥${grp.minCredits} 学分）`);
      if (opts.groupNeeds && opts.groupNeeds[grp.group] > 0) {
        score += 10;
        reasons.push(`该组还差 ${opts.groupNeeds[grp.group]} 学分`);
      }
    }

    // 8. 有在修记录且先修已过的课，不应排在前面（已经明确了）
    items.push({
      courseId: n.id,
      name: n.name,
      credit: n.credit,
      semester: n.semester,
      module: n.module,
      nature: n.nature,
      state: st,
      failed: isFailed,
      ongoing: isOngoing,
      prerequisiteIds: prereqIds,
      unmetPrereqs: unmet.map((id) => (byId.get(id) || { id, name: id }).name),
      unlocks: deps.map((id) => (byId.get(id) || { id, name: id }).name),
      score: round2(score),
      reasons,
    });
  }

  // 排序：分数高优先；同分时先修已满足优先、学期更早优先、必修优先
  items.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aBlocked = a.unmetPrereqs.length > 0 ? 1 : 0;
    const bBlocked = b.unmetPrereqs.length > 0 ? 1 : 0;
    if (aBlocked !== bBlocked) return aBlocked - bBlocked;
    if ((a.semester || 99) !== (b.semester || 99)) {
      return (a.semester || 99) - (b.semester || 99);
    }
    return String(a.courseId).localeCompare(String(b.courseId));
  });

  const top = items.slice(0, limit);

  // 被先修阻塞、但将来值得关注的课前若干门（给学生"还差什么"的线索）
  const blockedPreview = [];
  for (const n of courseNodes) {
    if (passed(rec, n.id) || picked.has(n.id)) continue;
    const unmet = prereqClosure(n.id, edges).filter((pid) => !passed(rec, pid));
    if (unmet.length) {
      blockedPreview.push({
        courseId: n.id,
        name: n.name,
        semester: n.semester,
        unmetPrereqs: unmet.map((id) => (byId.get(id) || { id, name: id }).name),
      });
    }
  }
  blockedPreview.sort((a, b) => (a.semester || 99) - (b.semester || 99));

  // 汇总：给前端/接口一个一眼能看懂的说明
  const failedTop = top.filter((x) => x.failed);
  const mandatoryTop = top.filter((x) => (x.nature || '').includes('必修') && !x.ongoing);
  const summary = failedTop.length
    ? `优先重修 ${failedTop.length} 门挂科课程，补齐后继续推进必修`
    : mandatoryTop.length
      ? `重点推进 ${mandatoryTop.length} 门必修课，先修已满足`
      : '暂无必须修的课程，可优先补齐选修组学分';

  return {
    items: top,
    blockedPreview: blockedPreview.slice(0, 8),
    summary,
    meta: {
      currentSemester,
      candidates: items.length,
      pickedCount: picked.size,
      engine: 'rule-based',
      note: '基于培养方案先修关系与修读记录的确定性规则推荐，未调用外部模型或接口',
    },
  };
}

/**
 * 计算每个选修组"还差多少学分"。
 *
 * 口径（与推荐引擎一致）：
 *   · 已通过（优秀/良好/及格）的课计入完成度；
 *   · 当前计划里已预选、但还没出成绩的课也计入 —— 预选就是提前占位，
 *     不能推荐学生"再选一次已经预选过的课"。
 *
 * @param {object} plan 培养方案
 * @param {object} records 修读记录
 * @param {Array<string>} pickedIds 当前计划已选课程号
 * @param {Array} groups 选修组定义（默认取 ALL_ELECTIVE_GROUPS）
 * @returns {Object<string, number>} 组标识 → 还差学分
 */
function evaluateGroupNeeds(plan, records, pickedIds, groups) {
  const list = groups || require('./elective-rules').ALL_ELECTIVE_GROUPS;
  const rec = records || {};
  const picked = new Set((pickedIds || []).map(String));
  const byId = new Map(((plan && plan.nodes) || []).map((n) => [n.id, n]));
  const needs = {};

  for (const g of list) {
    let credits = 0;
    for (const cid of g.courses) {
      const node = byId.get(String(cid));
      if (!node) continue;
      if (passed(rec, cid) || picked.has(String(cid))) credits += node.credit || 0;
    }
    needs[g.group] = round2(Math.max(0, (g.minCredits || 0) - credits));
  }
  return needs;
}

module.exports = { recommendCourses, evaluateGroupNeeds, passed };
