/**
 * 选课计划校验引擎
 *
 * 职责：给定「培养方案 + 学生已选课程集合」，算出：
 *   1. 每个选修组还差多少学分 / 门数
 *   2. 是否违反互斥规则（模块课2 只能选一个方向）
 *   3. 总体是否满足专业选修 29 学分的要求
 *   4. 每条要求的达成状态（用于界面上的"修读要求提示"）
 *
 * 设计原则：
 *   · 纯函数，不碰 IO，方便单测与前后端复用
 *   · 返回"缺口 + 人话解释"，而不是只返回 true/false
 *     —— 学生需要知道"还差什么、为什么不合格"
 */

const {
  MAJOR_ELECTIVE_GROUPS,
  PRACTICE_ELECTIVE_GROUPS,
  ALL_ELECTIVE_GROUPS,
  MAJOR_ELECTIVE_RULE,
  PRACTICE_ELECTIVE_RULE,
  GENERAL_ELECTIVE_RULES,
  CORE_TONGSHI_RULE,
  groupOfCourse,
} = require('./elective-rules');

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * 计算某个选修组的当前完成情况。
 * @param {object} group 组定义
 * @param {Array} pickedCourses 学生选中的课程（含 id/credit）
 */
function evaluateGroup(group, pickedCourses) {
  const inGroup = pickedCourses.filter((c) => group.courses.includes(c.id));
  const credits = round2(inGroup.reduce((s, c) => s + (c.credit || 0), 0));
  const ok = credits >= group.minCredits;

  return {
    group: group.group,
    name: group.name,
    minCredits: group.minCredits,
    credits,
    ok,
    remainingCredits: round2(Math.max(0, group.minCredits - credits)),
    pickedCount: inGroup.length,
    pickedIds: inGroup.map((c) => c.id),
    exclusiveWith: group.exclusiveWith || null,
  };
}

/**
 * 校验整个选课计划。
 *
 * @param {object} plan 培养方案（nodes 里带 credit/nature/module）
 * @param {Array<string>} pickedIds 选中的课程号
 * @returns {object} 校验结果
 */
function evaluateSelection(plan, pickedIds) {
  const idSet = new Set((pickedIds || []).map(String));
  const nodesById = new Map(plan.nodes.map((n) => [n.id, n]));

  // 只保留真实存在、且是选修性质的课程
  const picked = [];
  const unknown = [];
  for (const id of idSet) {
    const node = nodesById.get(id);
    if (!node) {
      unknown.push(id);
      continue;
    }
    picked.push(node);
  }

  // ---------- 1. 专业课选修 ----------
  const majorPicked = picked.filter(
    (n) => n.module === '专业课' && (n.nature === '选修课' || n.nature === '限选课')
  );
  const majorGroups = MAJOR_ELECTIVE_GROUPS.map((g) => evaluateGroup(g, majorPicked));
  const majorCredits = round2(majorPicked.reduce((s, n) => s + (n.credit || 0), 0));

  // 模块课1 的组（group 前缀 module1-）与模块课2 的组
  const module1Groups = majorGroups.filter((g) => g.group.startsWith('module1-'));
  const module2Groups = majorGroups.filter((g) => g.group.startsWith('module2-'));
  const module1Credits = round2(module1Groups.reduce((s, g) => s + g.credits, 0));
  const module2Credits = round2(module2Groups.reduce((s, g) => s + g.credits, 0));

  // "其他课程" = 归入 major-other 组的课程。
  // 注意：现在「其他」也是一个显式分组（PDF 的「3) 其他」），
  // 所以不能再用"不属于任何组"来推断 —— 那样会永远得到 0。
  const otherGroup = majorGroups.find((g) => g.group === 'major-other');
  const otherPicked = majorPicked.filter(
    (n) => (groupOfCourse(n.id) || {}).group === 'major-other'
  );
  const otherCredits = round2(otherPicked.reduce((s, n) => s + (n.credit || 0), 0));

  // ---------- 2. 模块课2 方向互斥 ----------
  // 选定一个方向后，另一个方向不应再有选课。若两边都选了，视为冲突。
  const directionsPicked = module2Groups.filter((g) => g.pickedCount > 0);
  const directionConflict =
    directionsPicked.length > 1
      ? {
          groups: directionsPicked.map((g) => g.group),
          names: directionsPicked.map((g) => g.name),
          message:
            '模块课2 要求「选定一个方向」后在该方向修读，当前两个方向都有选课。请只保留一个方向。',
        }
      : null;

  // 方向是否已达成（某个方向 ≥9 学分）
  const directionDone = module2Groups.some((g) => g.ok);

  // ---------- 3. 实践选修 ----------
  // 实践选修同样有模块结构（程序语言/实用技术/两个方向/其他），
  // 之前只算了总学分，没有按子模块校验 —— 现在补上。
  const practicePicked = picked.filter(
    (n) => n.module === '实践教学环节' && n.nature === '实践选修'
  );
  const practiceGroups = PRACTICE_ELECTIVE_GROUPS.map((g) => evaluateGroup(g, practicePicked));
  const practiceCredits = round2(practicePicked.reduce((s, n) => s + (n.credit || 0), 0));
  const practiceOk = practiceCredits >= PRACTICE_ELECTIVE_RULE.totalMinCredits;

  const practiceModule1 = practiceGroups.filter((g) => g.group.startsWith('practice-module1-'));
  const practiceModule2 = practiceGroups.filter((g) => g.group.startsWith('practice-module2-'));
  const practiceDirectionsPicked = practiceModule2.filter((g) => g.pickedCount > 0);
  const practiceDirectionConflict =
    practiceDirectionsPicked.length > 1
      ? {
          groups: practiceDirectionsPicked.map((g) => g.group),
          names: practiceDirectionsPicked.map((g) => g.name),
          message:
            '实践选修的模块课2 也要求「选定一个方向」，当前两个方向都有选课。请只保留一个方向。',
        }
      : null;
  const practiceDirectionDone = practiceModule2.some((g) => g.ok);

  // ---------- 4. 专业选修总学分 ----------
  const majorTotalOk = majorCredits >= MAJOR_ELECTIVE_RULE.totalMinCredits;

  // ---------- 5. 汇总成"要求清单"，供界面逐条展示 ----------
  const requirements = [];

  // 5.1 模块课1 各子组
  for (const g of module1Groups) {
    requirements.push({
      id: g.group,
      scope: 'major',
      title: g.name,
      kind: 'min-credits',
      minCredits: g.minCredits,
      credits: g.credits,
      ok: g.ok,
      remainingCredits: g.remainingCredits,
      message: g.ok
        ? `已满足（${g.credits}/${g.minCredits} 学分）`
        : `还需 ${g.remainingCredits} 学分（当前 ${g.credits}/${g.minCredits}）`,
      pickedIds: g.pickedIds,
    });
  }

  // 5.2 模块课2 方向
  requirements.push({
    id: 'module2-direction',
    scope: 'major',
    title: '模块课2 · 选定方向 ≥9 学分',
    kind: 'one-direction',
    minCredits: 9,
    credits: round2(Math.max(...module2Groups.map((g) => g.credits), 0)),
    ok: directionDone && !directionConflict,
    conflict: directionConflict,
    message: directionConflict
      ? directionConflict.message
      : directionDone
        ? '已选定方向并满足学分要求'
        : `请选定一个方向并修满 9 学分（当前最多 ${round2(
            Math.max(...module2Groups.map((g) => g.credits), 0)
          )}）`,
    groups: module2Groups,
  });

  // 5.3 其他课程
  requirements.push({
    id: 'major-other',
    scope: 'major',
    title: '其他专业选修（模块课之外）',
    kind: 'min-credits',
    minCredits: MAJOR_ELECTIVE_RULE.otherMinCredits,
    credits: otherCredits,
    ok: otherCredits >= MAJOR_ELECTIVE_RULE.otherMinCredits,
    remainingCredits: round2(
      Math.max(0, MAJOR_ELECTIVE_RULE.otherMinCredits - otherCredits)
    ),
    message: `当前 ${otherCredits} 学分，要求 ≥ ${MAJOR_ELECTIVE_RULE.otherMinCredits}`,
    pickedIds: otherPicked.map((n) => n.id),
  });

  // 5.4 专业选修总学分
  requirements.push({
    id: 'major-total',
    scope: 'major',
    title: '专业课选修总学分',
    kind: 'min-credits',
    minCredits: MAJOR_ELECTIVE_RULE.totalMinCredits,
    credits: majorCredits,
    ok: majorTotalOk,
    remainingCredits: round2(Math.max(0, MAJOR_ELECTIVE_RULE.totalMinCredits - majorCredits)),
    message: `当前 ${majorCredits} / ${MAJOR_ELECTIVE_RULE.totalMinCredits} 学分`,
  });

  // 5.5 实践选修（子模块）
  for (const g of practiceModule1) {
    requirements.push({
      id: g.group,
      scope: 'practice',
      title: g.name,
      kind: 'min-credits',
      minCredits: g.minCredits,
      credits: g.credits,
      ok: g.ok,
      remainingCredits: g.remainingCredits,
      message: g.ok
        ? `已满足（${g.credits}/${g.minCredits} 学分）`
        : `还需 ${g.remainingCredits} 学分（当前 ${g.credits}/${g.minCredits}）`,
      pickedIds: g.pickedIds,
    });
  }
  requirements.push({
    id: 'practice-module2-direction',
    scope: 'practice',
    title: '实践模块课2 · 选定方向 ≥4 学分',
    kind: 'one-direction',
    minCredits: 4,
    credits: round2(Math.max(...practiceModule2.map((g) => g.credits), 0)),
    ok: practiceDirectionDone && !practiceDirectionConflict,
    conflict: practiceDirectionConflict,
    message: practiceDirectionConflict
      ? practiceDirectionConflict.message
      : practiceDirectionDone
        ? '已选定方向并满足学分要求'
        : `请选定一个方向并修满 4 学分（当前最多 ${round2(
            Math.max(...practiceModule2.map((g) => g.credits), 0)
          )}）`,
    groups: practiceModule2,
  });

  // 5.6 实践选修总学分
  requirements.push({
    id: 'practice-total',
    scope: 'practice',
    title: '实践教学环节选修总学分',
    kind: 'min-credits',
    minCredits: PRACTICE_ELECTIVE_RULE.totalMinCredits,
    credits: practiceCredits,
    ok: practiceOk,
    remainingCredits: round2(
      Math.max(0, PRACTICE_ELECTIVE_RULE.totalMinCredits - practiceCredits)
    ),
    message: `当前 ${practiceCredits} / ${PRACTICE_ELECTIVE_RULE.totalMinCredits} 学分`,
  });

  // 5.6 通识选修（没有课表清单，只能提醒）
  for (const rule of GENERAL_ELECTIVE_RULES) {
    const node = nodesById.get(rule.id);
    if (!node) continue;
    // 核心通识合并成一条，避免 5 条重复
    if (rule.choicesFromCoreGroup) continue;
    requirements.push({
      id: rule.id,
      scope: 'general',
      title: node.name,
      kind: rule.minCount ? 'min-count' : 'min-credits',
      minCredits: rule.minCredits,
      minCount: rule.minCount || null,
      credits: 0,
      ok: false,
      needsManual: true,
      message: rule.minCount
        ? `需修 ${rule.minCount} 门${rule.minCredits ? `（约 ${rule.minCredits} 学分）` : ''}，课程清单需在教务系统查看`
        : '需在教务系统查看可选课程',
      pickedIds: [],
    });
  }

  // 核心通识合并规则
  const coreNodes = (plan.nodes || []).filter(
    (n) => n.kind === 'requirement' && n.group === 'core'
  );
  if (coreNodes.length) {
    requirements.push({
      id: 'core-tongshi',
      scope: 'general',
      title: '核心通识选修课',
      kind: 'core-modules',
      minCredits: CORE_TONGSHI_RULE.totalMinCredits,
      minModules: CORE_TONGSHI_RULE.minModules,
      credits: 0,
      ok: false,
      needsManual: true,
      message: CORE_TONGSHI_RULE.note,
      pickedIds: [],
    });
  }

  // ---------- 6. 总体判定 ----------
  const blocking = requirements.filter((r) => !r.ok && !r.needsManual);
  const manual = requirements.filter((r) => r.needsManual);

  return {
    pickedIds: Array.from(idSet),
    pickedCount: idSet.size,
    unknown, // 不存在的课程号（数据异常或撤课）
    totals: {
      majorCredits,
      module1Credits,
      module2Credits,
      otherCredits,
      practiceCredits,
      allCredits: round2(picked.reduce((s, n) => s + (n.credit || 0), 0)),
    },
    directionConflict: directionConflict || practiceDirectionConflict,
    requirements,
    majorGroups,
    practiceGroups,
    // ok 只表示"能自动判定的部分全部满足"；通识那几条需要人工核对
    ok: blocking.length === 0,
    blockingCount: blocking.length,
    manualCount: manual.length,
    summary: blocking.length === 0
      ? manual.length
        ? `可自动校验的要求均已满足；另有 ${manual.length} 项需在教务系统人工确认`
        : '所有修读要求均已满足'
      : `还有 ${blocking.length} 项要求未满足`,
  };
}

/**
 * 给定当前已修学分与已选课程，判断某门选修课能否加入计划。
 * 返回 { ok, reason }。
 *
 * 这套检查用于"学生点选课程时即时反馈"，避免选完才发现冲突。
 */
function canPick(plan, pickedIds, courseId) {
  const idSet = new Set((pickedIds || []).map(String));
  const cid = String(courseId);

  if (idSet.has(cid)) {
    return { ok: false, reason: '该课程已在当前计划中', code: 'ALREADY_PICKED' };
  }

  const node = plan.nodes.find((n) => n.id === cid);
  if (!node) {
    return { ok: false, reason: `课程不存在：${cid}`, code: 'NOT_FOUND' };
  }
  if (node.kind !== 'course') {
    return { ok: false, reason: '课程组节点不能单独选修', code: 'NOT_A_COURSE' };
  }
  const selectable = node.nature === '选修课' || node.nature === '实践选修' || node.nature === '限选课';
  if (!selectable) {
    return { ok: false, reason: '必修课无需选课', code: 'NOT_ELECTIVE' };
  }

  // 模块课2 方向互斥：若已选另一个方向的课，再选本方向需要先清空。
  // 专业课与实践选修各有一对方向，统一在 ALL_ELECTIVE_GROUPS 里查。
  const group = groupOfCourse(cid);
  if (group && group.exclusiveWith) {
    const otherGroupCourses = new Set(
      (ALL_ELECTIVE_GROUPS.find((g) => g.group === group.exclusiveWith) || { courses: [] })
        .courses
    );
    const conflicting = [...idSet].filter((id) => otherGroupCourses.has(id));
    if (conflicting.length) {
      const names = conflicting
        .map((id) => (plan.nodes.find((n) => n.id === id) || {}).name || id)
        .slice(0, 3)
        .join('、');
      return {
        ok: false,
        reason: `模块课2 只能选定一个方向。当前已选另一方向的课程（${names}${conflicting.length > 3 ? ' 等' : ''}），需先移除。`,
        code: 'DIRECTION_CONFLICT',
        conflicting,
      };
    }
  }

  // 学分上限：单学期不建议超过 30 学分
  const sameSem = [...idSet]
    .map((id) => plan.nodes.find((n) => n.id === id))
    .filter((n) => n && n.semester === node.semester);
  const semCredits = sameSem.reduce((s, n) => s + (n.credit || 0), 0) + (node.credit || 0);
  const SEM_LIMIT = 30;
  if (semCredits > SEM_LIMIT) {
    return {
      ok: false,
      reason: `第 ${node.semester} 学期将达 ${round2(semCredits)} 学分，超过建议上限 ${SEM_LIMIT} 学分`,
      code: 'SEMESTER_OVERLOAD',
    };
  }

  return { ok: true, reason: '' };
}

module.exports = {
  evaluateSelection,
  evaluateGroup,
  canPick,
  round2,
};
