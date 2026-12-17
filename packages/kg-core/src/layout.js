/**
 * 布局：学期驱动的分层 DAG
 *
 * 为什么不用力导向：
 *   力导向会打乱学期顺序，而"这门课第几学期"恰恰是学生唯一
 *   真正关心的信息。它的每次打开位置还都不一样，无法形成肌肉记忆。
 *
 * 坐标系：
 *   x = 学期（1..8）
 *   y = 模块分带（通识 / 学科基础 / 专业 / 实践），带内均匀分布
 *   要求节点（课程组）无固定学期，放在最右侧"弹性区"
 *
 * 关键设计：带高是动态的。
 *   实测本专业最多有 9 门课落在同一个 (学期,模块) 格子里。
 *   若带高固定为 96px，而单节点直径约 36px，9 门课必然重叠。
 *   因此带高 = 该模块在所有学期中的最大并列数 × 单节点所需纵向空间。
 *   代价是画布变高，需要纵向滚动；换来的是节点永不重叠。
 */

const {
  MAJOR_ELECTIVE_GROUPS,
  PRACTICE_ELECTIVE_GROUPS,
  groupOfCourse,
} = require('./elective-rules');

const MODULE_ORDER = ['通识课', '学科（专业）基础课', '专业课', '实践教学环节'];

const COL_WIDTH = 172;       // 每个学期的列宽
const NODE_MIN_R = 6.5;      // 最小节点半径
const RADIUS_FACTOR = 1.9;   // 半径 = MIN_R + FACTOR * sqrt(credit)
const NODE_VGAP = 20;        // 同列相邻节点的最小垂直间隙（像素）
const LANE_PAD = 20;         // 每条模块带的上下留白
const MIN_LANE_HEIGHT = 120; // 带的最小高度（只放 1~2 门课时不至于太扁）
const ELASTIC_COL = 9;       // 弹性区（要求节点）所在列
const ELASTIC_PAD = 150;     // 弹性区右侧额外宽度（容纳长名称）
const TOP_PAD = 56;          // 顶部留白（给学期标签）

// ---------- 选修类别簇（底部"选修课分组"区） ----------
// 同类选修课聚在一起，围绕类别中心呈同心环分布，并用连线连成图结构。
// 这样"同类放在一起"且一眼能看出"这几门是一组、选一个即可"。
const ELECTIVE_ZONE_HEADER = 34;  // 分组区标题高度
const CLUSTER_FIRST_X = 150;      // 第一个簇的中心 x
const CLUSTER_SPACING = 286;      // 簇间距（要大于两倍外环半径，避免相邻簇相撞）
const CLUSTER_TOP_PAD = 56;       // 分组区顶部到簇中心的距离
const RING_R1 = 62;               // 单环簇半径 / 双环簇内环半径
const RING_R2 = 112;              // 双环簇外环半径
const CLUSTER_ZONE_BOTTOM = 150;  // 簇中心到分组区底部的距离

/**
 * 计算节点尺寸：面积正比于学分，半径取平方根，视觉上更符合直觉。
 * 节点上只画状态图标、不画文字，所以半径可以比纯文字布局更小，
 * 从而在同样的纵向空间里容纳更多课程。
 */
function nodeRadius(credit) {
  const c = Math.max(0.25, credit || 0);
  return Math.round((NODE_MIN_R + RADIUS_FACTOR * Math.sqrt(c)) * 10) / 10;
}

/**
 * 主布局函数。
 * @param {Array} nodes 节点
 * @param {object} opts { moduleOrder }
 */
function layout(nodes, opts = {}) {
  const moduleOrder = opts.moduleOrder || MODULE_ORDER;
  const laneIndex = new Map();
  moduleOrder.forEach((m, i) => laneIndex.set(m, i));

  // ---------- 1. 按 (学期, 模块) 分桶；分类选修课单独收集 ----------
  const buckets = new Map(); // `${semester}|${module}` -> nodes[]
  const semesters = new Set();
  const requirements = [];
  const extraModules = new Set(); // 数据中出现但不在 moduleOrder 里的模块
  const clusterMembers = new Map(); // group -> nodes[]（分类选修课）

  for (const n of nodes) {
    // 学期标签要覆盖"所有课程"，即使某些课被移进类别簇也不例外，
    // 否则可能出现"第 N 学期"标签消失的情况。
    if (n.semester != null) semesters.add(n.semester);

    if (n.kind === 'requirement' || n.semester == null) {
      requirements.push(n);
      continue;
    }

    // 属于某个选修类别的课程：不放进学期网格，改由"类别簇"统一摆放。
    const group = n.kind === 'course' ? groupOfCourse(n.id) : null;
    if (group) {
      if (!clusterMembers.has(group.group)) clusterMembers.set(group.group, []);
      clusterMembers.get(group.group).push(n);
      continue;
    }

    if (!laneIndex.has(n.module)) extraModules.add(n.module);
    const key = `${n.semester}|${n.module}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(n);
  }

  const semList = Array.from(semesters).sort((a, b) => a - b);
  const maxSem = semList.length ? Math.max(...semList) : 8;

  // ---------- 2. 统计每个模块的需求 ----------
  // maxCount: 该模块在任一学期中的最大并列课程数
  // maxR:     该模块中的最大节点半径
  const maxCount = new Map();
  const maxR = new Map();
  for (const [key, list] of buckets) {
    const module = key.split('|')[1];
    maxCount.set(module, Math.max(maxCount.get(module) || 0, list.length));
    for (const n of list) {
      maxR.set(module, Math.max(maxR.get(module) || 0, nodeRadius(n.credit)));
    }
  }

  // ---------- 3. 计算每条带的高度 ----------
  // 单节点纵向所需 = 直径 + 间隙；带高 = 最大并列数 × 该值 + 上下留白
  const laneHeights = new Map();
  for (const m of moduleOrder) {
    const count = maxCount.get(m) || 1;
    const r = maxR.get(m) || NODE_MIN_R;
    const perNode = 2 * r + NODE_VGAP;
    laneHeights.set(m, Math.max(MIN_LANE_HEIGHT, count * perNode + 2 * LANE_PAD));
  }
  // 兜底：数据里出现了未登记的模块，也给它一条带
  for (const m of extraModules) {
    const count = maxCount.get(m) || 1;
    const r = maxR.get(m) || NODE_MIN_R;
    laneHeights.set(m, Math.max(MIN_LANE_HEIGHT, count * (2 * r + NODE_VGAP) + 2 * LANE_PAD));
    moduleOrder.push(m);
    laneIndex.set(m, moduleOrder.length - 1);
  }

  // ---------- 4. 计算每条带的 y 起点 ----------
  const laneTop = new Map();
  let cursor = TOP_PAD;
  for (const m of moduleOrder) {
    laneTop.set(m, cursor);
    cursor += laneHeights.get(m);
  }
  const contentHeight = cursor;
  const height = contentHeight + 40;

  // ---------- 5. 放置课程节点 ----------
  const placed = [];

  for (const [key, list] of buckets) {
    const [semStr, module] = key.split('|');
    const sem = parseInt(semStr, 10);
    const top = laneTop.get(module);
    const laneH = laneHeights.get(module);
    const usable = laneH - 2 * LANE_PAD;

    // 带内按学分降序：学分大的靠上，视觉重心稳定、易扫读
    list.sort(
      (a, b) =>
        (b.credit || 0) - (a.credit || 0) || String(a.name).localeCompare(String(b.name), 'zh')
    );

    const n = list.length;
    // 在带内均分：n=1 时居中，n>1 时铺满可用高度。
    // 因为带高已按最大并列数放大，此时间距必然 >= 2*maxR + NODE_VGAP。
    const step = n > 1 ? usable / (n - 1) : 0;

    list.forEach((node, i) => {
      const y = n === 1 ? top + laneH / 2 : top + LANE_PAD + i * step;
      placed.push({
        ...node,
        x: Math.round(40 + sem * COL_WIDTH),
        y: Math.round(y),
        r: nodeRadius(node.credit),
        lane: laneIndex.get(module),
      });
    });
  }

  // ---------- 6. 要求节点（课程组）：右侧弹性区 ----------
  // 它们没有固定学期，纵向铺满整个内容高度。
  const reqSorted = requirements.slice().sort((a, b) => {
    const la = laneIndex.has(a.module) ? laneIndex.get(a.module) : 0;
    const lb = laneIndex.has(b.module) ? laneIndex.get(b.module) : 0;
    if (la !== lb) return la - lb;
    return String(a.name).localeCompare(String(b.name), 'zh');
  });

  const elasticX = Math.round(40 + ELASTIC_COL * COL_WIDTH);
  const nReq = reqSorted.length;
  if (nReq > 0) {
    const topPad = TOP_PAD + 20;
    const usable = Math.max(120, contentHeight - topPad - 30);
    reqSorted.forEach((node, i) => {
      const y = nReq === 1 ? topPad + usable / 2 : topPad + (usable * i) / (nReq - 1);
      placed.push({
        ...node,
        x: elasticX,
        y: Math.round(y),
        r: nodeRadius(node.credit),
        lane: laneIndex.has(node.module) ? laneIndex.get(node.module) : 0,
        elastic: true,
      });
    });
  }

  // ---------- 6.5 选修类别簇：同类课程围绕类别中心，形成图结构 ----------
  // 同一类别的课程放在一起，围绕中心节点呈同心环分布，
  // 前端会用「中心 → 每门课」的连线把它们连成放射状图。
  //
  // 排两行：专业课选修（7 簇）一行，实践教学选修（5 簇）一行。
  // 放一行会宽到 3500px+，两行各自保持可读的簇间距。
  const zoneTop = contentHeight + 24;
  const ROW_HEIGHT = RING_R2 * 2 + 100; // 两排中心的间距
  const clusterCenterY =
    zoneTop + ELECTIVE_ZONE_HEADER + CLUSTER_TOP_PAD + RING_R2;
  const categories = [];

  // 按规则表里的顺序排列簇，位置稳定、便于记忆
  const orderedGroups = [...MAJOR_ELECTIVE_GROUPS, ...PRACTICE_ELECTIVE_GROUPS].slice();
  // 规则表之外出现的组也兜底成簇（数据兼容）
  for (const g of clusterMembers.keys()) {
    if (!orderedGroups.some((x) => x.group === g)) {
      orderedGroups.push({ group: g, name: g, kind: 'major' });
    }
  }

  const rowIndex = { major: 0, practice: 0 };
  for (const g of orderedGroups) {
    const members = clusterMembers.get(g.group);
    if (!members || !members.length) continue;

    const kind = g.kind === 'practice' ? 'practice' : 'major';
    const cx = Math.round(CLUSTER_FIRST_X + rowIndex[kind] * CLUSTER_SPACING);
    const cy = Math.round(
      clusterCenterY + (kind === 'practice' ? ROW_HEIGHT : 0)
    );
    rowIndex[kind]++;

    // 摆法：≤4 门用单环（半径 62）；5 门用单环（半径 76）；
    // ≥6 门用双环（内环 ceil(n/2) 在 62，外环其余在 112）。
    const n = members.length;
    const innerCount = n <= 5 ? n : Math.ceil(n / 2);
    const outerCount = n - innerCount;

    // 组内顺序：按学分降序，再按名称，保证可复现
    members.sort(
      (a, b) =>
        (b.credit || 0) - (a.credit || 0) ||
        String(a.name).localeCompare(String(b.name), 'zh')
    );

    const base = -Math.PI / 2; // 从正上方开始，顺时针排
    let placedCount = 0;

    function ringPlace(count, radius) {
      for (let i = 0; i < count; i++) {
        const angle = base + (2 * Math.PI * i) / count;
        const node = members[placedCount++];
        placed.push({
          ...node,
          x: Math.round(cx + radius * Math.cos(angle)),
          y: Math.round(cy + radius * Math.sin(angle)),
          r: nodeRadius(node.credit),
          lane: laneIndex.has(node.module) ? laneIndex.get(node.module) : 0,
          clusterId: g.group,
        });
      }
    }

    if (n <= 5) {
      ringPlace(n, n <= 4 ? RING_R1 : RING_R1 + 14);
    } else {
      ringPlace(innerCount, RING_R1);
      ringPlace(outerCount, RING_R2);
    }

    categories.push({
      group: g.group,
      kind,
      name: g.name || g.group,
      short: g.short || g.name || g.group,
      color: g.color || '#A78BFA',
      ringStyle: g.ringStyle || 'dashed',
      minCredits: g.minCredits || 0,
      choose: g.choose || 'any',
      exclusiveWith: g.exclusiveWith || null,
      x: cx,
      y: cy,
      r: 17,
      courseCount: n,
      courses: members.map((m) => m.id),
    });
  }

  // 分组区的高度：最外环 + 节点半径 + 标签余量（取最下面那一簇）
  const clusterBottom = categories.length
    ? Math.max(...categories.map((c) => c.y)) + RING_R2 + 52
    : zoneTop;
  const zoneHeight = categories.length ? clusterBottom - zoneTop : 0;
  const finalHeight = Math.max(height, categories.length ? clusterBottom + 30 : height);

  // 画布宽度必须容纳最宽的一簇（含外环与标签）
  const widthFromClusters = categories.length
    ? Math.max(...categories.map((c) => c.x)) + RING_R2 + 130
    : 0;

  // ---------- 7. 元信息 ----------
  const lanes = moduleOrder.map((m) => {
    const credits = nodes
      .filter((n) => n.module === m && n.kind === 'course')
      .reduce((s, n) => s + (n.credit || 0), 0);
    return {
      module: m,
      y: laneTop.get(m),
      height: laneHeights.get(m),
      totalCredits: Math.round(credits * 100) / 100,
      maxConcurrent: maxCount.get(m) || 0,
    };
  });

  const semesterTicks = semList.map((s) => ({
    semester: s,
    x: 40 + s * COL_WIDTH,
    label: `第${s}学期`,
  }));

  return {
    nodes: placed,
    width: Math.ceil(
      Math.max(
        (Math.max(maxSem, ELASTIC_COL) + 1) * COL_WIDTH + 60 + ELASTIC_PAD,
        widthFromClusters
      )
    ),
    height: Math.ceil(finalHeight),
    lanes,
    semesters: semList,
    semesterTicks,
    contentHeight: Math.ceil(contentHeight),
    // 选修类别簇：前端据此画中心节点、同心环与放射连线
    categories,
    electiveZone: categories.length
      ? { y: Math.ceil(zoneTop), height: Math.ceil(zoneHeight) }
      : null,
  };
}

module.exports = {
  layout,
  nodeRadius,
  MODULE_ORDER,
  COL_WIDTH,
  NODE_VGAP,
  LANE_PAD,
  MIN_LANE_HEIGHT,
  ELASTIC_COL,
};
