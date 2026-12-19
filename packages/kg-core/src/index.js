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
const {
  buildMonthGrid,
  todayKey,
  addMonths,
  shiftDateKey,
  daysBetweenKeys,
  MIN_FORWARD_DAYS,
  isValidDateKey,
  daysInMonth,
  toDateKey,
} = require('./calendar');
const {
  normalizeCalendar,
  eventsOn,
  weekOf,
  weekInfoOf,
  isInTerm,
  periodKindOf,
  monthMarks,
  currentTerm,
  vacationOn,
  toDateKeyLoose,
  DAY_BREAK_WORDS,
  DAY_EXAM_WORDS,
  WEEK_EXAM_WORDS,
} = require('./school-calendar');
const {
  normalizeSchedule,
  courseKey,
  sessionsOn,
  datesWithSessions,
  upcoming,
  weekView,
  calendarWeekday,
} = require('./schedule');
const { evaluateSelection, evaluateGroup, canPick } = require('./selection');
const { recommendCourses, evaluateGroupNeeds } = require('./recommend');
const {
  MAJOR_ELECTIVE_GROUPS,
  PRACTICE_ELECTIVE_GROUPS,
  ALL_ELECTIVE_GROUPS,
  MAJOR_ELECTIVE_RULE,
  PRACTICE_ELECTIVE_RULE,
  GENERAL_ELECTIVE_RULES,
  CORE_TONGSHI_RULE,
  groupOfCourse,
  electiveCategories,
} = require('./elective-rules');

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
  buildMonthGrid,
  todayKey,
  addMonths,
  shiftDateKey,
  daysBetweenKeys,
  MIN_FORWARD_DAYS,
  isValidDateKey,
  daysInMonth,
  toDateKey,
  // 校历
  normalizeCalendar,
  eventsOn,
  weekOf,
  weekInfoOf,
  isInTerm,
  periodKindOf,
  monthMarks,
  currentTerm,
  vacationOn,
  toDateKeyLoose,
  DAY_BREAK_WORDS,
  DAY_EXAM_WORDS,
  WEEK_EXAM_WORDS,
  // 课表（导入不受节假日影响，见 schedule.js 顶部说明）
  normalizeSchedule,
  courseKey,
  sessionsOn,
  datesWithSessions,
  upcoming,
  weekView,
  calendarWeekday,
  // 选课计划与修读要求
  evaluateSelection,
  evaluateGroup,
  canPick,
  recommendCourses,
  evaluateGroupNeeds,
  MAJOR_ELECTIVE_GROUPS,
  PRACTICE_ELECTIVE_GROUPS,
  ALL_ELECTIVE_GROUPS,
  MAJOR_ELECTIVE_RULE,
  PRACTICE_ELECTIVE_RULE,
  GENERAL_ELECTIVE_RULES,
  CORE_TONGSHI_RULE,
  groupOfCourse,
  electiveCategories,
};
