const fs = require('fs');
const sources = [
  { id: 'zstu-plan', kind: 'plan', title: '浙江理工大学 2024 智能科学与技术培养计划（PDF 抽取）', url: 'data/培养计划/2024智能科学与技术.pdf', retrievedAt: '2026-12-19', note: '课程号、课程名、学分、开课学期、模块；课程设计与其理论课同名。' },
  { id: 'berkeley-cs61b', kind: 'web', title: 'UC Berkeley CS 61B — Course Info / Prerequisites', url: 'https://sp24.datastructur.es/policies/', retrievedAt: '2026-12-19', quote: 'This class assumes you have taken CS 61A, CS 88, or E7, or have equivalent background to a student who has taken one of these courses.' },
  { id: 'berkeley-cs61c', kind: 'web', title: 'UC Berkeley CS 61C — Policies / Prerequisites', url: 'https://cs61c.org/fa26/policies/', retrievedAt: '2026-12-19', quote: 'CS 61A and CS 61B (or equivalents) or experience with a C-based programming language (e.g. Java, C++).' },
  { id: 'berkeley-cs162', kind: 'web', title: 'UC Berkeley CS 162 — Policies / Prerequisites', url: 'https://cs162.org/policies/', retrievedAt: '2026-12-19', quote: 'CS 61A, CS 61B, CS 61C, and CS 70, or equivalent courses. This means that you understand: Data structures ... The C programming language ... Basic knowledge of random variables and probability distributions as covered in CS 70.' },
  { id: 'berkeley-cs170', kind: 'web', title: 'UC Berkeley CS 170 — Policies / Prerequisites', url: 'https://cs170.org/policies/', retrievedAt: '2026-12-19', quote: 'The prerequisites for CS 170 are CS 61B and CS 70.' },
  { id: 'berkeley-cs186', kind: 'web', title: 'UC Berkeley CS 186 — Syllabus', url: 'https://cs186berkeley.net/syllabus/', retrievedAt: '2026-12-19', quote: 'We will expect students to have taken CS 61A, CS 61B, and CS 61C. CS61A/B will be enforced as a prerequisite.' },
  { id: 'berkeley-cs189', kind: 'web', title: 'UC Berkeley CS 189/289A — Prerequisites', url: 'https://people.eecs.berkeley.edu/~jrs/189/', retrievedAt: '2026-12-19', quote: 'Math 54, Math 110, or EE 16A+16B (or another linear algebra course); CS 70, EECS 126, or Stat 134 (or another probability course); Math 53 (or another vector calculus course); enough programming experience ... with some attention to data structures.' },
  { id: 'berkeley-cs285', kind: 'web', title: 'UC Berkeley CS 285 — Syllabus / Prerequisites', url: 'https://rail.eecs.berkeley.edu/deeprlcourse/syllabus/', retrievedAt: '2026-12-19', quote: 'CS189 or equivalent is a prerequisite for the course.' },
  { id: 'mit-6s081', kind: 'web', title: 'MIT 6.S081 — General Information', url: 'https://pdos.csail.mit.edu/6.S081/2021/general.html', retrievedAt: '2026-12-19', quote: 'It is intended for undergraduates who enjoyed 6.004 and want to learn about design and implementation of operating systems ... Textbooks: xv6 ... The C programming language (second edition).' },
  { id: 'ossu', kind: 'web', title: 'OSSU Computer Science — Curriculum / Prerequisites', url: 'https://github.com/ossu/computer-science', retrievedAt: '2026-12-19', quote: 'Discrete math (Math for CS) is a prerequisite and closely related to the study of algorithms and data structures. ... Databases ... core programming ... Machine Learning ... Basic coding ... Computer Graphics ... C++ or Java, Basic Linear Algebra ... Introduction to Numerical Methods ... Linear Algebra.' },
  { id: 'teachyourselfcs', kind: 'web', title: 'Teach Yourself Computer Science — subject order', url: 'https://teachyourselfcs.com/', retrievedAt: '2026-12-19', quote: 'Study all nine subjects below, in roughly the presented order ... Programming, Computer Architecture, Algorithms and Data Structures, ... Operating Systems, Computer Networking, Databases ...' }
];
const edges = [];
function E(from, to, fromName, toName, confidence, basis, sourceIds, reason, evidence, extra = {}) {
  edges.push({ from, to, fromName, toName, confidence, basis, sourceIds, reason, evidence, ...extra });
}
// ---------- 同名课程设计（培养计划课程结构） ----------
const designs = [
  ['58094','电子电路基础','58116','电子电路基础课程设计'],
  ['62647','数据结构与算法','62612','数据结构与算法课程设计'],
  ['58095','算法导论与体系结构','58114','算法导论与体系结构课程设计'],
  ['58142','机器学习','58100','机器学习课程设计'],
  ['58056','操作系统','58082','操作系统课程设计'],
  ['58144','面向对象程序设计','58145','面向对象程序设计课程设计'],
  ['58058','Python程序设计及应用','58085','Python程序设计及应用课程设计'],
  ['58112','单片机原理及接口技术','58119','单片机原理及接口技术课程设计'],
  ['58007','计算机网络','58086','计算机网络课程设计'],
  ['58098','数据库原理及应用','58117','数据库原理及应用课程设计']
];
for (const [f, fn, t, tn] of designs) {
  E(f, t, fn, tn, 0.95, 'course-design', ['zstu-plan'],
    '课程设计依赖同名理论课',
    '培养计划中理论课与其同名课程设计成对出现；课程设计通常要求先修/同步修读理论课。该判断来自培养计划的课程结构，不是公开课程大纲的硬性先修声明。',
    { sameSemester: true });
}
// ---------- 公开课程大纲支持（web） ----------
E('62500','62647','C程序设计','数据结构与算法',0.90,'web',['berkeley-cs61b','berkeley-cs61c','ossu'],
  '编程基础先于数据结构',
  'CS 61B 假设学生已修 CS 61A（编程基础）；CS 61C 先修要求 CS 61A/61B 或 C 系语言经验；OSSU 把数据结构列为 Core CS 核心编程之后的内容。');
E('62500','58144','C程序设计','面向对象程序设计',0.86,'web',['berkeley-cs61b','ossu'],
  '编程基础先于面向对象',
  'CS 61B 假设已修 CS 61A，课程以 Java 讲授面向对象；OSSU 的面向对象设计先修 Class-based Program Design。本计划把 C 程序设计排在第 1 学期、面向对象排在第 2 学期。');
E('62500','58056','C程序设计','操作系统',0.90,'web',['berkeley-cs162','mit-6s081'],
  '操作系统需要 C 语言编程',
  'CS 162 先修包含 CS 61A/61B/61C，并明确列出 C 语言编程与 GDB 调试能力；MIT 6.S081 使用 K&R《C 程序设计语言》作为教材。');
E('62647','58056','数据结构与算法','操作系统',0.93,'web',['berkeley-cs162'],
  '操作系统需要数据结构',
  'CS 162 先修包含 CS 61B，并明确列出数组、链表、二叉树、哈希等数据结构基础。');
E('62647','58095','数据结构与算法','算法导论与体系结构',0.93,'web',['berkeley-cs170'],
  '算法导论需要数据结构',
  'CS 170 的先修课程是 CS 61B（数据结构）与 CS 70（离散数学/概率）。');
E('62611','58095','离散数学B','算法导论与体系结构',0.90,'web',['berkeley-cs170','ossu'],
  '算法导论需要离散数学',
  'CS 170 先修包含 CS 70（离散数学与概率）；OSSU 明确写“Discrete math is a prerequisite ... algorithms and data structures”。');
E('62647','58098','数据结构与算法','数据库原理及应用',0.85,'web',['berkeley-cs186'],
  '数据库需要数据结构',
  'CS 186 要求 CS 61A/61B/61C；数据库项目需要编程与数据结构基础。');
E('62500','58098','C程序设计','数据库原理及应用',0.78,'web',['berkeley-cs186','ossu'],
  '数据库需要编程基础',
  'CS 186 要求 CS 61A/61B/61C；OSSU 数据库课程先修 core programming。');
E('62500','62521','C程序设计','计算机组成原理',0.82,'web',['berkeley-cs61c'],
  '计算机组成原理需要 C 编程',
  'CS 61C 先修要求 CS 61A/61B 或 C 系语言经验，课程内容覆盖 C、汇编、机器级表示与 CPU 设计。');
E('62647','62521','数据结构与算法','计算机组成原理',0.78,'web',['berkeley-cs61c'],
  '计算机组成原理需要数据结构基础',
  'CS 61C 先修包含 CS 61B（数据结构）。');
E('63519','58056','概率论与数理统计A','操作系统',0.78,'web',['berkeley-cs162'],
  '操作系统需要概率基础',
  'CS 162 先修包含 CS 70，并明确列出随机变量与概率分布基础。');
E('63522','63523','高等数学A1','高等数学A2',0.98,'web',['ossu'],
  '高等数学 A1 → A2 顺序课程',
  'OSSU 微积分序列：Calculus 1B 的先修是 Calculus 1A；对应本计划的高等数学 A1 → A2。');
E('63522','63519','高等数学A1','概率论与数理统计A',0.90,'web',['ossu'],
  '概率论需要微积分基础',
  'OSSU 概率课程先修微分与积分；本计划高等数学 A1 在第 1 学期、概率论在第 2 学期。');
E('63564','58142','线性代数A','机器学习',0.93,'web',['berkeley-cs189'],
  '机器学习需要线性代数',
  'CS 189 先修要求线性代数（Math 54/110 或 EE 16A+16B）。');
E('63519','58142','概率论与数理统计A','机器学习',0.92,'web',['berkeley-cs189'],
  '机器学习需要概率论',
  'CS 189 先修要求概率（CS 70、EECS 126 或 Stat 134）。');
E('63523','58142','高等数学A2','机器学习',0.85,'web',['berkeley-cs189'],
  '机器学习需要多元微积分',
  'CS 189 先修要求向量微积分（Math 53），并强调梯度与多元链式法则。');
E('62647','58142','数据结构与算法','机器学习',0.82,'web',['berkeley-cs189'],
  '机器学习需要编程与数据结构基础',
  'CS 189 要求足够编程经验，并明确提到对数据结构的关注。');
E('58058','58142','Python程序设计及应用','机器学习',0.75,'web',['berkeley-cs189','ossu'],
  '机器学习需要 Python 编程基础',
  'CS 189 要求编程经验；OSSU 机器学习课程先修 Basic coding；本计划 Python 在第 2 学期、机器学习在第 3 学期。');
E('63564','58101','线性代数A','计算机图形学',0.85,'web',['ossu'],
  '计算机图形学需要线性代数',
  'OSSU 计算机图形学先修 C++/Java 与基础线性代数。');
E('63564','58059','线性代数A','计算方法',0.85,'web',['ossu'],
  '计算方法需要线性代数',
  'OSSU 数值方法课程先修线性代数。');
E('58144','58150','面向对象程序设计','软件工程与测试',0.80,'web',['ossu'],
  '软件工程需要面向对象基础',
  'OSSU 软件工程先修 core programming，并要求完成较大项目；面向对象设计是常见前置。');
E('58007','58113','计算机网络','数据信息安全',0.80,'web',['ossu'],
  '数据信息安全需要计算机网络',
  'OSSU 核心安全课程覆盖网络安全；数据信息安全需要计算机网络基础。');
E('58142','58148','机器学习','强化学习',0.93,'web',['berkeley-cs285'],
  '强化学习需要机器学习',
  'CS 285 明确写“CS189 or equivalent is a prerequisite for the course”。');
E('58142','58152','机器学习','数据仓库与数据挖掘综合实践',0.82,'web',['ossu'],
  '数据挖掘实践需要机器学习',
  'OSSU 数据挖掘专项先修 machine learning；本计划机器学习在第 3 学期、该实践在第 6 学期。');
E('58142','58134','机器学习','多模态数据挖掘',0.85,'web',['ossu'],
  '多模态数据挖掘需要机器学习',
  'OSSU 数据挖掘专项先修 machine learning；多模态数据挖掘属于数据挖掘方向。');
E('62611','62647','离散数学B','数据结构与算法',0.85,'web',['ossu'],
  '数据结构需要离散数学',
  'OSSU 明确写“Discrete math ... is a prerequisite and closely related to the study of algorithms and data structures”；本计划离散数学在第 1 学期、数据结构在第 2 学期。');
// ---------- 培养计划课程结构/顺序（plan-sequence） ----------
E('58016','58142','人工智能基础','机器学习',0.82,'plan-sequence',['zstu-plan'],
  '机器学习需要人工智能基础',
  '按培养计划课程结构，人工智能基础（第 2 学期）先于机器学习（第 3 学期）。');
E('62725','58016','计算机类学科导论','人工智能基础',0.78,'plan-sequence',['zstu-plan'],
  '人工智能基础需要学科导论',
  '按培养计划课程结构，计算机类学科导论（第 1 学期）先于人工智能基础（第 2 学期）。');
E('00997','00998','劳动教育','劳动教育实践',0.95,'plan-sequence',['zstu-plan'],
  '劳动教育实践是劳动教育的实践环节',
  '按培养计划课程结构，劳动教育（第 2 学期）先于劳动教育实践（第 7 学期）。');
E('03509','03510','身体素质课1','身体素质课2',0.95,'plan-sequence',['zstu-plan'],
  '身体素质课 1 → 2 顺序课程',
  '按培养计划课程结构，身体素质课 1（第 5 学期）先于身体素质课 2（第 6 学期）。');
E('58089','58133','认知实习','专业实习',0.85,'plan-sequence',['zstu-plan'],
  '专业实习需要认知实习',
  '按培养计划课程结构，认知实习（第 3 学期）先于专业实习（第 6 学期）。');
E('58133','58042','专业实习','毕业设计(论文)',0.82,'plan-sequence',['zstu-plan'],
  '毕业设计需要专业实习',
  '按培养计划课程结构，专业实习（第 6 学期）先于毕业设计（第 8 学期）。');
E('58149','58042','人工智能综合实践','毕业设计(论文)',0.82,'plan-sequence',['zstu-plan'],
  '毕业设计需要人工智能综合实践',
  '按培养计划课程结构，人工智能综合实践（第 7 学期）先于毕业设计（第 8 学期）。');
E('04509','04510','大学生生涯规划','大学生就业指导',0.80,'plan-sequence',['zstu-plan'],
  '就业指导需要生涯规划',
  '按培养计划课程结构，大学生生涯规划（第 2 学期）先于大学生就业指导（第 5 学期）。');
E('58007','58154','计算机网络','网络智能应用综合实践',0.80,'plan-sequence',['zstu-plan'],
  '网络智能实践需要计算机网络',
  '按培养计划课程结构，计算机网络（第 4 学期）先于网络智能应用综合实践（第 6 学期）。');
E('63523','58059','高等数学A2','计算方法',0.80,'plan-sequence',['zstu-plan'],
  '计算方法需要微积分基础',
  '按培养计划课程结构，高等数学 A2（第 2 学期）先于计算方法（第 3 学期）。');
E('63519','58903','概率论与数理统计A','随机过程基础*',0.92,'plan-sequence',['zstu-plan'],
  '随机过程基础需要概率论',
  '按培养计划课程结构，概率论与数理统计 A（第 2 学期）先于随机过程基础（第 7 学期）。');
E('58098','58152','数据库原理及应用','数据仓库与数据挖掘综合实践',0.82,'plan-sequence',['zstu-plan'],
  '数据仓库实践需要数据库',
  '按培养计划课程结构，数据库原理及应用（第 4 学期）先于数据仓库与数据挖掘综合实践（第 6 学期）。');
E('58098','58157','数据库原理及应用','信息检索技术',0.78,'plan-sequence',['zstu-plan'],
  '信息检索需要数据库',
  '按培养计划课程结构，数据库原理及应用（第 4 学期）先于信息检索技术（第 6 学期）。');
E('58142','58157','机器学习','信息检索技术',0.75,'plan-sequence',['zstu-plan'],
  '信息检索需要机器学习',
  '按培养计划课程结构，机器学习（第 3 学期）先于信息检索技术（第 6 学期）。');
E('58006','58068','数字图像处理','机器视觉',0.82,'plan-sequence',['zstu-plan'],
  '机器视觉需要数字图像处理',
  '按培养计划课程结构，数字图像处理（第 3 学期）先于机器视觉（第 4 学期）。');
E('58142','58068','机器学习','机器视觉',0.84,'plan-sequence',['zstu-plan'],
  '机器视觉需要机器学习',
  '按培养计划课程结构，机器学习（第 3 学期）先于机器视觉（第 4 学期）。');
E('58142','58162','机器学习','自然语言处理',0.82,'plan-sequence',['zstu-plan'],
  '自然语言处理需要机器学习',
  '按培养计划课程结构，机器学习（第 3 学期）先于自然语言处理（第 4 学期）。');
E('58142','58151','机器学习','深度学习与应用综合实践',0.88,'plan-sequence',['zstu-plan'],
  '深度学习实践需要机器学习',
  '按培养计划课程结构，机器学习（第 3 学期）先于深度学习与应用综合实践（第 5 学期）。');
E('58142','58149','机器学习','人工智能综合实践',0.85,'plan-sequence',['zstu-plan'],
  '人工智能综合实践需要机器学习',
  '按培养计划课程结构，机器学习（第 3 学期）先于人工智能综合实践（第 7 学期）。');
E('58142','58074','机器学习','知识图谱与认知智能',0.78,'plan-sequence',['zstu-plan'],
  '知识图谱需要机器学习',
  '按培养计划课程结构，机器学习（第 3 学期）先于知识图谱与认知智能（第 5 学期）。');
E('58151','58149','深度学习与应用综合实践','人工智能综合实践',0.80,'plan-sequence',['zstu-plan'],
  '人工智能综合实践需要深度学习实践',
  '按培养计划课程结构，深度学习与应用综合实践（第 5 学期）先于人工智能综合实践（第 7 学期）。');
E('58101','58153','计算机图形学','图形智能应用综合实践',0.82,'plan-sequence',['zstu-plan'],
  '图形智能实践需要计算机图形学',
  '按培养计划课程结构，计算机图形学（第 3 学期）先于图形智能应用综合实践（第 6 学期）。');
E('58142','58153','机器学习','图形智能应用综合实践',0.78,'plan-sequence',['zstu-plan'],
  '图形智能实践需要机器学习',
  '按培养计划课程结构，机器学习（第 3 学期）先于图形智能应用综合实践（第 6 学期）。');
E('58101','58071','计算机图形学','混合现实与智能交互',0.78,'plan-sequence',['zstu-plan'],
  '混合现实需要计算机图形学',
  '按培养计划课程结构，计算机图形学（第 3 学期）先于混合现实与智能交互（第 4 学期）。');
E('58112','58146','单片机原理及接口技术','嵌入式系统智能应用',0.85,'plan-sequence',['zstu-plan'],
  '嵌入式系统需要单片机基础',
  '按培养计划课程结构，单片机原理及接口技术（第 3 学期）先于嵌入式系统智能应用（第 4 学期）。');
E('58112','58155','单片机原理及接口技术','物联网技术',0.80,'plan-sequence',['zstu-plan'],
  '物联网技术需要单片机基础',
  '按培养计划课程结构，单片机原理及接口技术（第 3 学期）先于物联网技术（第 6 学期）。');
E('58056','58147','操作系统','嵌入式智能体综合实践',0.80,'plan-sequence',['zstu-plan'],
  '嵌入式智能体实践需要操作系统',
  '按培养计划课程结构，操作系统（第 5 学期）先于嵌入式智能体综合实践（第 6 学期）。');
E('58146','58147','嵌入式系统智能应用','嵌入式智能体综合实践',0.82,'plan-sequence',['zstu-plan'],
  '嵌入式智能体实践需要嵌入式系统',
  '按培养计划课程结构，嵌入式系统智能应用（第 4 学期）先于嵌入式智能体综合实践（第 6 学期）。');
E('58156','58006','信号与信息处理','数字图像处理',0.80,'plan-sequence',['zstu-plan'],
  '数字图像处理需要信号基础',
  '按培养计划课程结构，信号与信息处理（第 2 学期）先于数字图像处理（第 3 学期）。');
E('58156','58163','信号与信息处理','音视频信号处理',0.85,'plan-sequence',['zstu-plan'],
  '音视频信号处理需要信号基础',
  '按培养计划课程结构，信号与信息处理（第 2 学期）先于音视频信号处理（第 5 学期）。');
E('58163','58140','音视频信号处理','多媒体处理综合实践',0.80,'plan-sequence',['zstu-plan'],
  '多媒体实践需要音视频信号处理',
  '按培养计划课程结构，音视频信号处理（第 5 学期）先于多媒体处理综合实践（第 6 学期）。');
E('58144','58158','面向对象程序设计','移动应用开发',0.75,'plan-sequence',['zstu-plan'],
  '移动应用开发需要面向对象基础',
  '按培养计划课程结构，面向对象程序设计（第 2 学期）先于移动应用开发（第 5 学期）。');
const skipped = [
  {
    from: '62521', fromName: '计算机组成原理', to: '58056', toName: '操作系统',
    sourceIds: ['berkeley-cs162','teachyourselfcs'],
    reason: '公开课程资料普遍把计算机组成/体系结构放在操作系统之前（CS 162 先修包含 CS 61C；Teach Yourself CS 也把 Computer Architecture 排在 Operating Systems 之前），但本校培养计划把操作系统排在第 5 学期、计算机组成原理排在第 6 学期。按“结合培养计划”的原则不添加这条反向边，也不把计划顺序改掉。'
  },
  {
    from: '63522', fromName: '高等数学A1', to: '62611', toName: '离散数学B',
    sourceIds: ['ossu'],
    reason: 'OSSU 提到微积分为离散数学做准备，但本校计划把高等数学 A1 与离散数学 B 都排在第 1 学期；本知识库除“同名课程设计”外只收录跨学期边，避免同修课程互相阻塞。'
  }
];
const data = {
  version: 1,
  generatedAt: '2026-12-19',
  method: 'AI 联网检索公开课程大纲/培养方案先修要求，再与浙江理工大学 2024 智能科学与技术培养计划的课程号、课程名、开课学期对齐。运行时离线读取本文件，不调用外部模型；只保留与培养计划学期顺序一致的边（同名课程设计除外）。',
  sources,
  edges,
  skipped
};
fs.writeFileSync('infra/seed/plan/zstu-2024-0809/ai-prereq.json', JSON.stringify(data, null, 2) + '\n', 'utf8');
console.log('sources', sources.length, 'edges', edges.length, 'skipped', skipped.length);
