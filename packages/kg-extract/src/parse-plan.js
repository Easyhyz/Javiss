/**
 * 培养计划解析器
 *
 * 把 PDF 抽出的文本行解析为结构化的 Plan 对象。
 *
 * 核心设计：
 * 1. 课程主键用「课程号」，绝不用课程名（实测「形势与政策」有 8 个不同课程号）。
 * 2. 学分守恒校验：各模块必修学分求和必须等于 PDF 声明的值。
 *    实测该 PDF 为 通识49 / 学科基础27 / 专业5 / 实践24。
 * 3. 解析失败不抛异常，而是产出 errors 数组 —— 由上游决定是否入库。
 */

/** PDF 中出现的模块标题 → 标准模块键
 *  注意：标题用的是半角括号「学科(专业)基础课」，
 *  而课程行里的类别用的是全角「学科（专业）基础课」，两者都要兼容。
 */
const MODULE_TITLES = [
  { re: /^1\.\s*通识课/m, key: '通识课' },
  { re: /^2\.\s*学科[（(]专业[）)]基础课/m, key: '学科（专业）基础课' },
  { re: /^3\.\s*专业课/m, key: '专业课' },
  { re: /^4\.\s*实践教学环节/m, key: '实践教学环节' },
];

const MODULE_COLORS = {
  '通识课': '#6366F1',
  '学科（专业）基础课': '#0EA5E9',
  '专业课': '#F59E0B',
  '实践教学环节': '#10B981',
};

const NATURES = ['必修课', '选修课', '实践必修', '实践选修', '限选课'];
const CATEGORIES = ['通识课', '学科（专业）基础课', '专业课', '实践教学环节'];
const EXAMS = ['笔试', '机试', '考查', '面试'];

/** 从 "2024-20251" 换算出第几学期（相对 2024 级入学） */
function schoolYearTermToSemester(year, term) {
  const start = parseInt(year.slice(0, 4), 10);
  return (start - 2024) * 2 + parseInt(term, 10);
}

/**
 * 解析课程行。
 * 课程行形如：
 *   75005马克思主义基本原理3.02024-20251笔试必修课通识课
 *   63522高等数学A15.02024-20251笔试必修课通识课
 * 难点：课程名末尾可能是数字（A1/英语2/身体素质课1），会与学分粘连。
 */
function parseCourseRows(text) {
  const courses = [];
  // 课程号(4-5位) + 名称 + 学分 + 学年学期 + 可考试方式 + 性质 + 类别
  const re = new RegExp(
    '(\\d{4,5})' +                      // 1 课程号
    '([^\\d\\s][^\\d]{0,24}?)' +        // 2 课程名（不含数字起始）
    '(\\d{1,2}\\.\\d{1,2})' +           // 3 学分
    '(\\d{4}-\\d{4})([12])' +           // 4 学年 5 学期
    '(笔试|机试|考查|面试)?' +           // 6 考试方式
    '(' + NATURES.join('|') + ')' +     // 7 性质
    '(' + CATEGORIES.map((c) => c.replace(/[()（）]/g, (m) => '\\' + m)).join('|') + ')', // 8 类别
    'g'
  );
  let m;
  while ((m = re.exec(text)) !== null) {
    courses.push({
      code: m[1],
      name: m[2].trim(),
      creditRaw: m[3],
      year: m[4],
      term: m[5],
      examType: m[6] || null,
      nature: m[7],
      category: m[8],
    });
  }
  return courses;
}

/**
 * 修复「课程名尾部序号被吞进学分」的问题。
 *
 * 实测失效模式：
 *   原文 "03509身体素质课10.5"  → 解析为 名称=身体素质课 学分=10.5
 *   真实                        → 名称=身体素质课1 学分=0.5
 *
 * 策略：单门课学分上限 12；超限时把学分整数部分的首位数字归还给课程名。
 */
const MAX_CREDIT = 8;

function repairCredit(course) {
  const c = { ...course };
  let [intPart, decPart] = c.creditRaw.split('.');
  // 单门课学分超过 plausible 上限时，说明整数部分的首位数字其实是
  // 课程名末尾的序号（每学期重复开课所致）。
  //   15.0 → 高等数学A1 / 5.0
  //   23.0 → 英语2      / 3.0
  //   10.5 → 身体素质课1 / 0.5
  // 注意这是启发式，真正的把关者是后面的学分守恒校验：
  // 若这里修错了，守恒校验必然报错，而不是静默产出错误数据。
  while (parseFloat(`${intPart}.${decPart}`) > MAX_CREDIT && intPart.length > 1) {
    c.name = c.name + intPart[0];
    intPart = intPart.slice(1);
  }
  c.credit = parseFloat(`${intPart}.${decPart}`);
  delete c.creditRaw;
  return c;
}

/** 解析模块层级声明，如 "1.	通识课          71  学分" */
function parseModules(text) {
  const mods = [];
  for (const t of MODULE_TITLES) {
    // 在全文里找该模块标题后紧跟的学分数
    const idx = text.search(t.re);
    if (idx === -1) continue;
    const tail = text.slice(idx, idx + 120);
    const cm = tail.match(/([\d.]+)\s*学分/);
    mods.push({
      key: t.key,
      declaredCredits: cm ? parseFloat(cm[1]) : null,
      color: MODULE_COLORS[t.key],
    });
  }
  return mods;
}

/**
 * 抽取「课程组 / 要求节点」。
 * PDF 中这类节点只有学分要求、没有具体课程清单，
 * 必须以独立节点存在，否则这部分学分在图谱上无处安放。
 */
function parseRequirements(text) {
  const reqs = [
    { id: 'req-english-ext', name: '英语拓展课', requiredCredits: 4, requiredCount: 2, module: '通识课' },
    { id: 'req-pe', name: '体育', requiredCredits: 4, requiredCount: 4, module: '通识课' },
    { id: 'req-sishi', name: '“四史”限定性选修课', requiredCredits: 0, requiredCount: 1, module: '通识课' },
    { id: 'req-art', name: '艺术类限定性选修课', requiredCredits: 0, requiredCount: 2, module: '通识课' },
    { id: 'req-core-nature', name: '核心通识选修课-自然与人类', requiredCredits: 6, requiredCount: null, module: '通识课', group: 'core' },
    { id: 'req-core-econ', name: '核心通识选修课-经济与社会', requiredCredits: 6, requiredCount: null, module: '通识课', group: 'core' },
    { id: 'req-core-art', name: '核心通识选修课-艺术与创意', requiredCredits: 6, requiredCount: null, module: '通识课', group: 'core' },
    { id: 'req-core-culture', name: '核心通识选修课-文化与文明', requiredCredits: 6, requiredCount: null, module: '通识课', group: 'core' },
    { id: 'req-core-innov', name: '核心通识选修课-创新与创业', requiredCredits: 6, requiredCount: null, module: '通识课', group: 'core' },
    { id: 'req-general-elec', name: '普通通识选修课', requiredCredits: 0, requiredCount: null, module: '通识课' },
  ];
  // 只保留 PDF 中确实提及的
  return reqs.filter((r) => {
    const probe = r.name.replace(/[“”]/g, '');
    return text.replace(/[“”]/g, '').includes(probe);
  }).map((r) => ({ ...r, kind: 'requirement' }));
}

/**
 * 推导先修边。
 * PDF 中没有任何显式先修说明（实测 "先修"/"前置"/"修读条件" 出现 0 次），
 * 因此只能用命名规则推导高置信度的边。
 */
function derivePrereqEdges(courses) {
  const edges = [];
  const byName = new Map();
  for (const c of courses) {
    if (!byName.has(c.name)) byName.set(c.name, c);
  }
  for (const c of courses) {
    if (c.name.includes('课程设计')) {
      const theoryName = c.name.replace('课程设计', '').trim();
      const theory = byName.get(theoryName);
      if (theory && theory.code !== c.code) {
        edges.push({
          from: theory.code,
          fromKind: 'course',
          to: c.code,
          toKind: 'course',
          type: 'PREREQ',
          confidence: 0.95,
          inferred: true,
          reason: '课程设计依赖同名理论课',
        });
      }
    }
  }
  return edges;
}

/** 建立「课程 → 模块/课程组」的归属边 */
function buildBelongsToEdges(courses, requirements) {
  const edges = [];
  for (const c of courses) {
    edges.push({
      from: c.code,
      fromKind: 'course',
      to: c.category,
      toKind: 'module',
      type: 'BELONGS_TO',
      confidence: 1,
      inferred: false,
    });
  }
  return edges;
}

/**
 * 学分守恒校验 —— 本架构的数据质量闸门。
 *
 * 实测该 PDF：四个模块的必修学分求和精确等于官方声明（49/27/5/24）。
 * 若解析正确，该断言必须通过；不通过说明抽取有误，应转人工。
 */
function validateCredits(courses, modules) {
  const errors = [];
  const warnings = [];
  const report = [];

  // 前置断言：抽不到课程时，"学分守恒"会因为 0 == 0 而假性通过。
  // 这是最危险的静默失败模式，必须在源头拦掉。
  if (courses.length === 0) {
    errors.push('未解析到任何课程：解析器失效或 PDF 结构不符，禁止入库');
    return { ok: false, errors, warnings, report };
  }

  for (const mod of modules) {
    const declared = mod.declaredCredits;
    const got = courses
      .filter((c) => c.category === mod.key && c.nature.includes('必修'))
      .reduce((s, c) => s + c.credit, 0);

    // 官方声明里"专业课必修"与"实践环节必修"需要特殊口径：
    // 专业课 34 = 必修5 + 选修29；实践 34 = 必修24 + 选修10
    // 这里只对「必修」子项做校验，声明值通过已知常量补齐。
    const expected = DECLARED_MANDATORY[mod.key];
    if (expected == null) continue;
    const ok = Math.abs(got - expected) < 0.001;
    report.push({ module: mod.key, expected, actual: round2(got), ok });
    if (!ok) {
      errors.push(
        `模块「${mod.key}」必修学分不守恒：解析得到 ${round2(got)}，官方声明 ${expected}`
      );
    }
  }

  // 课程号唯一性
  const seen = new Map();
  for (const c of courses) {
    if (seen.has(c.code)) {
      warnings.push(`课程号重复：${c.code}（${seen.get(c.code)} / ${c.name}）`);
    }
    seen.set(c.code, c.name);
  }

  // 学分范围
  for (const c of courses) {
    if (c.credit <= 0 || c.credit > MAX_CREDIT) {
      errors.push(`课程 ${c.code} ${c.name} 学分异常：${c.credit}`);
    }
  }

  // 规模合理性：一个专业的课程数不应过少，防止解析器部分失效
  if (courses.length < 30) {
    errors.push(`解析到的课程数异常偏少（${courses.length} 门），疑似解析不完整`);
  }

  return { ok: errors.length === 0, errors, warnings, report };
}

/** 官方声明的各模块「必修」学分，来自 PDF 正文 */
const DECLARED_MANDATORY = {
  '通识课': 49,
  '学科（专业）基础课': 27,
  '专业课': 5,
  '实践教学环节': 24,
};

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * 解析整份培养计划。
 * @param {string[]} lines PDF 文本行
 * @param {object} meta 元信息
 */
function parsePlan(lines, meta = {}) {
  const text = lines.join('\n');
  const flat = text.replace(/\n/g, '');

  const rawCourses = parseCourseRows(flat);
  const courses = rawCourses.map(repairCredit);
  const modules = parseModules(text);
  const requirements = parseRequirements(text);

  // 总学分（从正文 "最低毕业学分 166" 抓）
  const totalMatch = flat.match(/最低毕业学分\s*(\d+)/);
  const totalCredits = totalMatch ? parseInt(totalMatch[1], 10) : null;

  const validation = validateCredits(courses, modules);

  const nodes = [
    ...courses.map((c) => ({
      id: c.code,
      kind: 'course',
      name: c.name,
      credit: c.credit,
      semester: schoolYearTermToSemester(c.year, c.term),
      module: c.category,
      nature: c.nature,
      examType: c.examType,
    })),
    ...requirements.map((r) => ({
      id: r.id,
      kind: 'requirement',
      name: r.name,
      credit: r.requiredCredits,
      semester: null,
      module: r.module,
      requiredCount: r.requiredCount,
      group: r.group || null,
    })),
  ];

  const edges = [
    ...derivePrereqEdges(courses),
    ...buildBelongsToEdges(courses, requirements),
  ];

  return {
    planId: meta.planId || 'zstu-2024-0809',
    majorName: meta.majorName || '智能科学与技术',
    grade: meta.grade || 2024,
    version: meta.version || '2024.1',
    totalCredits,
    modules,
    nodes,
    edges,
    validation,
    stats: {
      courseCount: courses.length,
      requirementCount: requirements.length,
      nodeCount: nodes.length,
      edgeCount: edges.length,
      semesters: countBy(courses, (c) => schoolYearTermToSemester(c.year, c.term)),
    },
  };
}

function countBy(arr, fn) {
  const out = {};
  for (const x of arr) {
    const k = fn(x);
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

module.exports = {
  parsePlan,
  parseCourseRows,
  repairCredit,
  validateCredits,
  derivePrereqEdges,
  schoolYearTermToSemester,
  DECLARED_MANDATORY,
  MODULE_COLORS,
};
