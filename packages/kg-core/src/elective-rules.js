/**
 * 选修模块规则（人工校对后的结构化数据）
 *
 * 来源：data/培养计划/2024智能科学与技术.pdf 中的「3. 专业课 → (2) 选修课」段落。
 * 原文：
 *   "要求在列出的专业选修课程中最低修读 29 学分，
 *    模块课1 程序语言模块、信号信息模块、图形图像模块，每个模块至少选修 2 学分，
 *    实用技术模块至少选修 4 学分；
 *    模块课2 多媒体智能计算和智能交互应用开发两个方向中，选定一个方向后，
 *    在该方向至少选修 9 学分，其他课程至少选修 4 学分。"
 *
 * 为什么要人工维护而不是让解析器自动抽：
 *   PDF 里"模块课1 / 模块课2 / 方向"是排版层级，课程行却是一张平表，
 *   两者之间没有可靠的文本关联（实测无法从行内恢复归属）。
 *   这类"语义层级"正是 LLM/人工校对擅长、正则无能为力的部分。
 *   所以这里显式声明，并用课程号绑定，避免课程名重复带来的歧义。
 */

/**
 * 专业课选修的模块结构。
 * group: 组标识；name: 展示名；minCredits: 组内最低学分；choose: 'any' | 'one-direction'
 */
const MAJOR_ELECTIVE_GROUPS = [
  {
    group: 'module1-programming',
    name: '模块课1 · 程序语言',
    minCredits: 2,
    choose: 'any',
    // 原文只写了"每个模块至少选修2学分"，未给具体课程清单；
    // 按课程名与方向语义归入。属于**推断归属**，界面上要标明可调整。
    courses: ['58058', '58144'],
  },
  {
    group: 'module1-signal',
    name: '模块课1 · 信号信息',
    minCredits: 2,
    choose: 'any',
    courses: ['58156', '58072'],
  },
  {
    group: 'module1-graphics',
    name: '模块课1 · 图形图像',
    minCredits: 2,
    choose: 'any',
    courses: ['58101', '58006'],
  },
  {
    group: 'module1-practice',
    name: '模块课1 · 实用技术',
    minCredits: 4,
    choose: 'any',
    courses: ['58112', '58098', '58007', '58059'],
  },
  {
    group: 'module2-multimedia',
    name: '模块课2 · 多媒体智能计算方向',
    minCredits: 9,
    choose: 'one-direction',
    // 与 module2-interaction 互斥：选定一个方向后只能在其中修满
    exclusiveWith: 'module2-interaction',
    courses: ['58162', '58060', '58068', '58163', '58074', '58148', '58015', '58134'],
  },
  {
    group: 'module2-interaction',
    name: '模块课2 · 智能交互应用开发方向',
    minCredits: 9,
    choose: 'one-direction',
    exclusiveWith: 'module2-multimedia',
    courses: ['58071', '58146', '58130', '58158', '58132', '58141'],
  },
];

/**
 * 专业课选修的总学分要求。
 * 原文："最低修读 29 学分" + "其他课程至少选修 4 学分"。
 */
const MAJOR_ELECTIVE_RULE = {
  totalMinCredits: 29,
  otherMinCredits: 4, // 模块课之外的"其他课程"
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

/** 建立 课程号 → 组 的反查表 */
function buildCourseGroupIndex() {
  const idx = new Map();
  for (const g of MAJOR_ELECTIVE_GROUPS) {
    for (const cid of g.courses) {
      idx.set(cid, {
        group: g.group,
        name: g.name,
        minCredits: g.minCredits,
        choose: g.choose,
        exclusiveWith: g.exclusiveWith || null,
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

module.exports = {
  MAJOR_ELECTIVE_GROUPS,
  MAJOR_ELECTIVE_RULE,
  PRACTICE_ELECTIVE_RULE,
  GENERAL_ELECTIVE_RULES,
  CORE_TONGSHI_RULE,
  COURSE_GROUP_INDEX,
  groupOfCourse,
};
