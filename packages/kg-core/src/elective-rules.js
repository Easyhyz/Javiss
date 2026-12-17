/**
 * 选修模块规则
 *
 * 来源：data/培养计划/2024智能科学与技术.pdf
 *   「3. 专业课 → (2) 选修课」与「4. 实践教学环节 → (2) 实践选修」
 *
 * ★ 归属是**从 PDF 版面自动还原**的，不是人工猜的。
 *   之前的版本是人工归类，结果错了 3 门：
 *     · 58015 脑与认知基础   —— 实际在「3) 其他」，被错放进多媒体方向
 *     · 58134 多模态数据挖掘 —— 实际在「3) 其他」，被错放进多媒体方向
 *     · 58059 计算方法       —— 实际在「3) 其他」，被错放进实用技术
 *   根因：纯文本抽取把版面拍平了（PDF 用 Td 相对定位，行序 ≠ 阅读序），
 *   "A) 程序语言" 和它下面的课程行在文本流里被拆散，人工很容易接错。
 *
 *   现在用 tools/plan-hierarchy.js 按坐标还原版面（按 y 分行、按 x 排序、
 *   沿 y 自上而下走层级），并由 tests/plan-unit.js 做**一致性断言**：
 *   规则里的每个分组都必须与 PDF 版面还原出来的分组逐课一致。
 *   若日后 PDF 改版或规则改错，测试会直接失败。
 *
 * 原文规则：
 *   专业课选修 29 学分：
 *     「模块课1 程序语言模块、信号信息模块、图形图像模块，每个模块至少选修 2 学分，
 *       实用技术模块至少选修 4 学分；模块课2 多媒体智能计算和智能交互应用开发两个方向中，
 *       选定一个方向后，在该方向至少选修 9 学分，其他课程至少选修 4 学分。」
 *   实践选修 10 学分：
 *     「模块课1 程序语言模块至少选修 1 学分，实用技术模块至少选修 2 学分；
 *       模块课2 ... 选定一个方向后，在该方向至少选修 4 学分。」
 */

/**
 * 专业课选修分组。
 *
 * group: 组标识；name/short: 展示名；minCredits: 组内最低学分；
 * choose: 'any'（组内任选）| 'one-direction'（多方向互斥，选一个）
 * kind: 'major' | 'practice' —— 用于图谱把两组簇分两排摆放
 * color/ringStyle: 图谱上的分类视觉编码（避开状态色 绿/红/蓝）
 */
const MAJOR_ELECTIVE_GROUPS = [
  {
    group: 'module1-programming',
    kind: 'major',
    name: '模块课1 · 程序语言',
    short: '程序语言',
    minCredits: 2,
    choose: 'any',
    color: '#8B5CF6', // 紫
    ringStyle: 'solid',
    courses: ['58058', '58144'],
  },
  {
    group: 'module1-signal',
    kind: 'major',
    name: '模块课1 · 信号信息',
    short: '信号信息',
    minCredits: 2,
    choose: 'any',
    color: '#0EA5E9', // 青
    ringStyle: 'dashed',
    courses: ['58156', '58072'],
  },
  {
    group: 'module1-graphics',
    kind: 'major',
    name: '模块课1 · 图形图像',
    short: '图形图像',
    minCredits: 2,
    choose: 'any',
    color: '#EC4899', // 粉
    ringStyle: 'dotted',
    courses: ['58101', '58006'],
  },
  {
    group: 'module1-practice',
    kind: 'major',
    name: '模块课1 · 实用技术',
    short: '实用技术',
    minCredits: 4,
    choose: 'any',
    color: '#F59E0B', // 琥珀
    ringStyle: 'dashdot',
    // 注意：只有 3 门（58112/58098/58007）。58059 计算方法在「其他」里。
    courses: ['58112', '58098', '58007'],
  },
  {
    group: 'module2-multimedia',
    kind: 'major',
    name: '模块课2 · 多媒体智能计算方向',
    short: '多媒体方向',
    minCredits: 9,
    choose: 'one-direction',
    color: '#6366F1', // 靛
    ringStyle: 'double',
    exclusiveWith: 'module2-interaction',
    // 注意：只有 6 门。58015 脑与认知基础、58134 多模态数据挖掘在「其他」里。
    courses: ['58162', '58060', '58068', '58163', '58074', '58148'],
  },
  {
    group: 'module2-interaction',
    kind: 'major',
    name: '模块课2 · 智能交互应用开发方向',
    short: '交互方向',
    minCredits: 9,
    choose: 'one-direction',
    color: '#14B8A6', // 蓝绿
    ringStyle: 'wavy',
    exclusiveWith: 'module2-multimedia',
    courses: ['58071', '58146', '58130', '58158', '58132', '58141'],
  },
  {
    group: 'major-other',
    kind: 'major',
    name: '其他专业选修',
    short: '其他',
    minCredits: 4,
    choose: 'any',
    color: '#64748B', // 石板灰
    ringStyle: 'dashed',
    // 原文：「其他课程至少选修 4 学分」
    courses: [
      '58059', '58015', '58134', '58113', '58078', '58150',
      '58161', '58157', '58155', '58061', '58905', '58903', '58901',
    ],
  },
];

/**
 * 实践教学选修分组（结构与专业课选修同构，但门槛更低）。
 * 原文：「模块课1 程序语言模块至少选修 1 学分，实用技术模块至少选修 2 学分；
 *        模块课2 ... 选定一个方向后，在该方向至少选修 4 学分。」
 */
const PRACTICE_ELECTIVE_GROUPS = [
  {
    group: 'practice-module1-programming',
    kind: 'practice',
    name: '实践 · 程序语言',
    short: '程序语言',
    minCredits: 1,
    choose: 'any',
    color: '#A855F7', // 浅紫
    ringStyle: 'solid',
    courses: ['58145', '58085'],
  },
  {
    group: 'practice-module1-practice',
    kind: 'practice',
    name: '实践 · 实用技术',
    short: '实用技术',
    minCredits: 2,
    choose: 'any',
    color: '#FBBF24', // 浅琥珀
    ringStyle: 'dashdot',
    courses: ['58119', '58086', '58117'],
  },
  {
    group: 'practice-module2-multimedia',
    kind: 'practice',
    name: '实践 · 多媒体智能计算方向',
    short: '多媒体方向',
    minCredits: 4,
    choose: 'one-direction',
    color: '#818CF8', // 浅靛
    ringStyle: 'double',
    exclusiveWith: 'practice-module2-interaction',
    courses: ['58151', '58152', '58140'],
  },
  {
    group: 'practice-module2-interaction',
    kind: 'practice',
    name: '实践 · 智能交互应用开发方向',
    short: '交互方向',
    minCredits: 4,
    choose: 'one-direction',
    color: '#2DD4BF', // 浅蓝绿
    ringStyle: 'wavy',
    exclusiveWith: 'practice-module2-multimedia',
    courses: ['58153', '58147', '58154'],
  },
  {
    group: 'practice-other',
    kind: 'practice',
    name: '实践 · 其他',
    short: '其他',
    minCredits: 0,
    choose: 'any',
    color: '#94A3B8', // 浅石板灰
    ringStyle: 'dashed',
    // 原文「3) 其他」未给学分下限，只列出 1 门
    courses: ['58160'],
  },
];

/** 全部分组（专业课 + 实践），图谱簇、反查表都基于它 */
const ALL_ELECTIVE_GROUPS = [...MAJOR_ELECTIVE_GROUPS, ...PRACTICE_ELECTIVE_GROUPS];

/**
 * 专业课选修的总学分要求。
 * 原文："最低修读 29 学分" + "其他课程至少选修 4 学分"。
 */
const MAJOR_ELECTIVE_RULE = {
  totalMinCredits: 29,
  otherMinCredits: 4, // 对应 major-other 组
  note: '模块课1（≥10学分，各子模块有下限）+ 模块课2（选定方向≥9学分）+ 其他≥4学分',
};

/**
 * 实践教学环节的选修要求。
 * 原文："最低修读 10 学分，模块课1 程序语言模块至少选修 1 学分，
 *        实用技术模块至少选修 2 学分；模块课2 ... 至少 4 学分"
 */
const PRACTICE_ELECTIVE_RULE = {
  totalMinCredits: 10,
  note: '模块课1（程序语言≥1、实用技术≥2）+ 模块课2（选定方向≥4）',
};

/**
 * 通识选修（requirement 节点承载的部分）的规则。
 * 这些没有具体课程清单，只能按"学分/门数"约束，无法逐课选择。
 */
const GENERAL_ELECTIVE_RULES = [
  { id: 'req-english-ext', minCredits: 4, minCount: 2 },
  { id: 'req-pe', minCredits: 4, minCount: 4 },
  { id: 'req-sishi', minCredits: 0, minCount: 1 },
  { id: 'req-art', minCredits: 0, minCount: 2 },
  { id: 'req-core-nature', minCredits: 6, choicesFromCoreGroup: true },
  { id: 'req-core-econ', minCredits: 6, choicesFromCoreGroup: true },
  { id: 'req-core-art', minCredits: 6, choicesFromCoreGroup: true },
  { id: 'req-core-culture', minCredits: 6, choicesFromCoreGroup: true },
  { id: 'req-core-innov', minCredits: 6, choicesFromCoreGroup: true },
];
// 核心通识的整体规则："至少选择 3 个模块修读，共 6 学分"（不是每个模块 6 学分）
const CORE_TONGSHI_RULE = {
  group: 'core',
  totalMinCredits: 6,
  minModules: 3,
  note: '核心通识选修课在要求模块中至少选择 3 个模块，合计 6 学分',
};

/** 建立 课程号 → 组 的反查表（含视觉编码，供前端分类着色） */
function buildCourseGroupIndex() {
  const idx = new Map();
  for (const g of ALL_ELECTIVE_GROUPS) {
    for (const cid of g.courses) {
      idx.set(cid, {
        group: g.group,
        kind: g.kind,
        name: g.name,
        short: g.short || g.name,
        minCredits: g.minCredits,
        choose: g.choose,
        exclusiveWith: g.exclusiveWith || null,
        color: g.color || '#A78BFA',
        ringStyle: g.ringStyle || 'dashed',
      });
    }
  }
  return idx;
}

const COURSE_GROUP_INDEX = buildCourseGroupIndex();

/** 查某门课属于哪个选修组；不在任何组里返回 null */
function groupOfCourse(courseId) {
  return COURSE_GROUP_INDEX.get(String(courseId)) || null;
}

/**
 * 选修分类列表（给图例用）：
 * 返回每个组的标识、简称、颜色、环样式、课程数、学分下限，
 * 前端据此画"分类图例"，学生能对照颜色找到同类课程。
 */
function electiveCategories() {
  return ALL_ELECTIVE_GROUPS.map((g) => ({
    group: g.group,
    kind: g.kind,
    name: g.name,
    short: g.short || g.name,
    color: g.color || '#A78BFA',
    ringStyle: g.ringStyle || 'dashed',
    minCredits: g.minCredits,
    choose: g.choose,
    courseCount: g.courses.length,
    exclusiveWith: g.exclusiveWith || null,
    courses: g.courses.slice(),
  }));
}

module.exports = {
  MAJOR_ELECTIVE_GROUPS,
  PRACTICE_ELECTIVE_GROUPS,
  ALL_ELECTIVE_GROUPS,
  MAJOR_ELECTIVE_RULE,
  PRACTICE_ELECTIVE_RULE,
  GENERAL_ELECTIVE_RULES,
  CORE_TONGSHI_RULE,
  COURSE_GROUP_INDEX,
  groupOfCourse,
  electiveCategories,
};
