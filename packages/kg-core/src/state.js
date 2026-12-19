/**
 * 状态判定与着色 —— 唯一事实来源
 *
 * 放在服务端与前端共享的 core 包里，而不是复制到各端：
 * 小程序 / H5 / 未来的其他端必须颜色完全一致。
 */

const NODE_STATES = {
  UNLEARNED: 'unlearned',
  ONGOING: 'ongoing',
  EXCELLENT: 'excellent',
  GOOD: 'good',
  PASS: 'pass',
  FAILED: 'failed',
  EXTRAPLAN: 'extraplan',
};

/** 状态 → 视觉配置。颜色只是编码之一，同时提供 icon 与纹理，照顾色弱用户。 */
const STATE_COLORS = {
  // #20：整页改为深蓝底，未修（占 108 个节点的绝大多数）不再是浅灰 ——
  // 否则满屏浅灰节点反而把"已通过/挂科"淹没。改成深石板蓝，
  // 只留已修/挂科/在修三种高饱和色当视觉焦点。
  [NODE_STATES.UNLEARNED]: { fill: '#1f4a70', stroke: '#4b83b3', icon: '',   label: '未修',   text: '#cfe3f5' },
  [NODE_STATES.ONGOING]:   { fill: '#3B82F6', stroke: '#1D4ED8', icon: '●',  label: '在修',   text: '#FFFFFF' },
  [NODE_STATES.EXCELLENT]: { fill: '#059669', stroke: '#047857', icon: '✓',  label: '优秀',   text: '#FFFFFF' },
  [NODE_STATES.GOOD]:      { fill: '#10B981', stroke: '#059669', icon: '✓',  label: '良好',   text: '#FFFFFF' },
  [NODE_STATES.PASS]:      { fill: '#84CC16', stroke: '#65A30D', icon: '✓',  label: '及格',   text: '#1F2937' },
  [NODE_STATES.FAILED]:    { fill: '#EF4444', stroke: '#B91C1C', icon: '!',  label: '挂科',   text: '#FFFFFF' },
  [NODE_STATES.EXTRAPLAN]: { fill: '#22384e', stroke: '#456277', icon: '',   label: '计划外', text: '#8ea9bf' },
};

/**
 * 着色阈值。
 *
 * 成绩→绩点的换算是**连续线性**的（见 mock-provider.js 的 scoreToGpa）：
 *   60 分 = 1.0，90 分 = 4.0，91 分 = 4.1，每分 +0.1，无上限。
 *
 * 所以这里直接用**分数**作为阈值，比用 GPA 更直观、也不会因为换算规则
 * 调整而失配：
 *   优秀 ≥ 90 分（GPA 4.0）
 *   良好 ≥ 75 分（GPA 2.5）
 *   及格 ≥ 60 分（GPA 1.0）
 *
 * 若某条记录只有 GPA 没有分数，再按 GPA 回退判断
 * （对应关系：4.0 / 2.5 / 1.0）。
 */
const SCORE_EXCELLENT = 90;
const SCORE_GOOD = 75;
const PASS_SCORE = 60;

/** GPA 回退阈值：与上面的分数阈值一一对应 */
const GPA_EXCELLENT = 4.0; // = 90 分
const GPA_GOOD = 2.5;      // = 75 分
const GPA_PASS = 1.0;      // = 60 分

/**
 * 判定单个节点的状态。
 * @param {object} node 图谱节点
 * @param {object|undefined} rec 学生的修读记录 { status, score, gpa }
 * @param {boolean} inPlan 是否属于当前培养方案
 */
function nodeState(node, rec, inPlan = true) {
  if (!inPlan) return NODE_STATES.EXTRAPLAN;

  // 要求节点（课程组）不参与逐课着色，单独处理
  if (node.kind === 'requirement') {
    return rec && rec.satisfied ? NODE_STATES.EXCELLENT : NODE_STATES.UNLEARNED;
  }

  if (!rec) return NODE_STATES.UNLEARNED;
  if (rec.status === 'ongoing') return NODE_STATES.ONGOING;

  if (rec.status === 'failed') return NODE_STATES.FAILED;

  // 优先用分数判断：分数是原始数据，GPA 是换算值，
  // 用分数可以避免"换算规则变了但阈值没跟上"的失配。
  if (typeof rec.score === 'number') {
    if (rec.score < PASS_SCORE) return NODE_STATES.FAILED;
    if (rec.score >= SCORE_EXCELLENT) return NODE_STATES.EXCELLENT;
    if (rec.score >= SCORE_GOOD) return NODE_STATES.GOOD;
    return NODE_STATES.PASS;
  }
  // 只有 GPA 时按 GPA 回退
  if (typeof rec.gpa === 'number') {
    if (rec.gpa >= GPA_EXCELLENT) return NODE_STATES.EXCELLENT;
    if (rec.gpa >= GPA_GOOD) return NODE_STATES.GOOD;
    if (rec.gpa >= GPA_PASS) return NODE_STATES.PASS;
    return NODE_STATES.FAILED;
  }
  return NODE_STATES.UNLEARNED;
}

/** 取状态对应的视觉配置，未知状态回退到"未修" */
function stateVisual(state) {
  return STATE_COLORS[state] || STATE_COLORS[NODE_STATES.UNLEARNED];
}

/**
 * 汇总学业统计。
 *
 * 口径说明（重要）：
 *   培养方案里列出的选修课是"可选池"，把全部选修学分加起来会远超 166。
 *   因此 plannedTotal 只累计「必修」，与官方声明的最低毕业学分对齐
 *   （实测 49+27+5+24 = 165，加 1 学分弹性课即为 166）。
 *   选修的完成情况由 gap.js 按课程组单独核算。
 */
function summarize(nodes, records) {
  let earned = 0;          // 已获得学分（含选修，真实值）
  let mandatoryTotal = 0;  // 必修学分总量
  let failedCredits = 0;
  let gpaSum = 0;
  let gpaCount = 0;
  let failedCount = 0;
  let passedCount = 0;
  let ongoingCount = 0;

  for (const n of nodes) {
    if (n.kind !== 'course') continue;
    const isMandatory = (n.nature || '').includes('必修');
    if (isMandatory) mandatoryTotal += n.credit;

    const rec = records[n.id];
    const st = nodeState(n, rec);

    if (st === NODE_STATES.EXCELLENT || st === NODE_STATES.GOOD || st === NODE_STATES.PASS) {
      earned += n.credit;
      passedCount++;
      if (typeof rec.gpa === 'number') {
        gpaSum += rec.gpa * n.credit; // 学分加权
        gpaCount += n.credit;
      }
    } else if (st === NODE_STATES.ONGOING) {
      ongoingCount++;
    } else if (st === NODE_STATES.FAILED) {
      failedCredits += n.credit;
      failedCount++;
    }
  }

  return {
    earned: round2(earned),
    plannedTotal: round2(mandatoryTotal),
    failedCredits: round2(failedCredits),
    failedCount,
    passedCount,
    ongoingCount,
    gpa: gpaCount > 0 ? round2(gpaSum / gpaCount) : null,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

module.exports = {
  NODE_STATES,
  STATE_COLORS,
  nodeState,
  stateVisual,
  summarize,
  round2,
};
