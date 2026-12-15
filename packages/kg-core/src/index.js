/**
 * kg-core —— 培养计划知识图谱的领域逻辑（纯函数，零依赖，可单测）
 *
 * 这一层被 API（服务端算状态/缺口）和前端（客户端算坐标）共同复用，
 * 保证"颜色规则"和"布局规则"全局只有一份实现。
 */

const { nodeState, NODE_STATES, STATE_COLORS, summarize } = require('./state');
const { layout } = require('./layout');
const { layoutLabels } = require('./labels');
const { prereqClosure, dependents, blockedByPrereq, findPrereqCycles } = require('./graph');
const { computeGap, moduleProgress } = require('./gap');

module.exports = {
  nodeState,
  NODE_STATES,
  STATE_COLORS,
  summarize,
  layout,
  layoutLabels,
  prereqClosure,
  dependents,
  blockedByPrereq,
  findPrereqCycles,
  computeGap,
  moduleProgress,
};
