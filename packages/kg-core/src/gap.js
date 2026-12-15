/**
 * 缺口计算 —— "我离毕业还差什么"
 *
 * 这是整个功能真正的价值锚点。学生打开图谱不是为了看漂亮网络图，
 * 而是想知道还差什么。所以缺口视图应是首屏默认视图，图谱作为展开。
 */

const { nodeState, NODE_STATES, round2 } = require('./state');

/**
 * 按模块统计完成度。
 * @returns {Array<{module, earned, required, remaining, percent, courseCount, remainingCourses}>}
 */
function moduleProgress(nodes, records, modules) {
  const out = [];

  for (const mod of modules) {
    const key = typeof mod === 'string' ? mod : mod.key;

    const courses = nodes.filter((n) => n.kind === 'course' && n.module === key);
    const mandatory = courses.filter((n) => (n.nature || '').includes('必修'));

    // 统一口径：完成度按「必修」核算。
    // 选修是可选池（全列会远超毕业要求），其完成情况由课程组节点单独承载，
    // 否则百分比会被稀释成误导性的数字。
    let earned = 0;
    let mandatoryEarned = 0;
    const remaining = [];

    for (const n of courses) {
      const st = nodeState(n, records[n.id]);
      const passed =
        st === NODE_STATES.EXCELLENT || st === NODE_STATES.GOOD || st === NODE_STATES.PASS;
      const isMandatory = (n.nature || '').includes('必修');

      if (passed) {
        earned += n.credit;
        if (isMandatory) mandatoryEarned += n.credit;
      } else if (isMandatory) {
        remaining.push({ id: n.id, name: n.name, credit: n.credit, state: st });
      }
    }

    const required = round2(mandatory.reduce((s, n) => s + n.credit, 0));

    out.push({
      module: key,
      earned: round2(mandatoryEarned),      // 必修已得
      earnedAll: round2(earned),            // 含选修的已得（供展示）
      required,
      remaining: round2(Math.max(0, required - mandatoryEarned)),
      percent: required > 0 ? Math.min(100, Math.round((mandatoryEarned / required) * 100)) : 0,
      courseCount: courses.length,
      mandatoryCount: mandatory.length,
      remainingCourses: remaining.sort((a, b) => (a.credit || 0) - (b.credit || 0)),
    });
  }

  return out;
}

/**
 * 计算毕业缺口总览。
 * @param {object} plan 培养计划（含 nodes / modules / totalCredits）
 * @param {object} records 学生修读记录
 * @param {Array} prereqBlocked 被先修阻塞的课程
 */
function computeGap(plan, records, prereqBlocked = []) {
  const nodes = plan.nodes;
  const modules = (plan.modules || []).map((m) => ({ key: m.key, declaredCredits: m.declaredCredits }));

  const progress = moduleProgress(nodes, records, modules);

  // 必修未完成清单
  const mandatoryLeft = [];
  for (const n of nodes) {
    if (n.kind !== 'course') continue;
    if (!(n.nature || '').includes('必修')) continue;
    const st = nodeState(n, records[n.id]);
    if (st === NODE_STATES.UNLEARNED || st === NODE_STATES.FAILED) {
      mandatoryLeft.push({
        id: n.id,
        name: n.name,
        credit: n.credit,
        semester: n.semester,
        module: n.module,
        state: st,
        blocked: prereqBlocked.some((b) => b.courseId === n.id),
      });
    }
  }
  mandatoryLeft.sort((a, b) => (a.semester || 99) - (b.semester || 99));

  // 仍在修但可能挂科的
  const atRisk = [];
  for (const n of nodes) {
    if (n.kind !== 'course') continue;
    const rec = records[n.id];
    if (rec && rec.status === 'failed') {
      atRisk.push({ id: n.id, name: n.name, credit: n.credit, score: rec.score, kind: 'failed' });
    }
  }

  // 两套口径必须分开，否则数字会互相打架：
  //   总进度 = 全部已修学分（含选修）对 166，这才是"离毕业还差多少"
  //   模块进度 = 必修口径，见 moduleProgress
  const earnedTotal = round2(progress.reduce((s, p) => s + p.earnedAll, 0));
  const mandatoryEarned = round2(progress.reduce((s, p) => s + p.earned, 0));
  const mandatoryRequired = round2(progress.reduce((s, p) => s + p.required, 0));
  const requiredTotal = plan.totalCredits || mandatoryRequired;

  // 课程组承载的学分（英语拓展/体育/通识选修等），没有具体课程清单，
  // 无法从课程记录推算完成度，必须显式告知使用者。
  const requirementCredits = round2(Math.max(0, requiredTotal - mandatoryRequired));

  return {
    earnedTotal,
    requiredTotal,
    remainingTotal: round2(Math.max(0, requiredTotal - earnedTotal)),
    percent: requiredTotal > 0 ? Math.min(100, Math.round((earnedTotal / requiredTotal) * 100)) : 0,

    mandatoryEarned,
    mandatoryRequired,
    mandatoryRemaining: round2(Math.max(0, mandatoryRequired - mandatoryEarned)),
    mandatoryPercent:
      mandatoryRequired > 0 ? Math.min(100, Math.round((mandatoryEarned / mandatoryRequired) * 100)) : 0,

    requirementCredits,
    byModule: progress,
    mandatoryLeft,
    mandatoryLeftCredits: round2(mandatoryLeft.reduce((s, c) => s + c.credit, 0)),
    atRisk,
    blockedCourses: prereqBlocked,
  };
}

module.exports = { computeGap, moduleProgress };
