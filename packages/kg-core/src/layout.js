/**
 * 布局：学期驱动的分层 DAG
 *
 * 为什么不用力导向：
 *   力导向会打乱学期顺序，而"这门课第几学期"恰恰是学生唯一
 *   真正关心的信息。它的每次打开位置还都不一样，无法形成肌肉记忆。
 *
 * 坐标系：
 *   x = 学期（1..8）
 *   y = 模块分带（通识 / 学科基础 / 专业 / 实践），带内按学分降序
 *   要求节点（课程组）无固定学期，放在最右侧"弹性区"
 */

const MODULE_ORDER = ['通识课', '学科（专业）基础课', '专业课', '实践教学环节'];

const LANE_HEIGHT = 96;      // 每条模块带的高度
const COL_WIDTH = 168;       // 每个学期的列宽
const NODE_MIN_R = 9;        // 最小节点半径
const ELASTIC_COL = 9;       // 弹性区（要求节点）所在列
const ELASTIC_PAD = 130;     // 弹性区预留的右侧额外宽度（容纳长名称）

/**
 * 计算节点尺寸：面积正比于学分，半径取平方根，视觉上更符合直觉。
 */
function nodeRadius(credit) {
  const c = Math.max(0.25, credit || 0);
  return NODE_MIN_R + 3.2 * Math.sqrt(c);
}

/**
 * 主布局函数。
 * @param {Array} nodes 节点
 * @param {object} opts { moduleOrder }
 * @returns {{nodes: Array, width: number, height: number, lanes: Array, semesters: number[]}}
 */
function layout(nodes, opts = {}) {
  const moduleOrder = opts.moduleOrder || MODULE_ORDER;
  const laneIndex = new Map();
  moduleOrder.forEach((m, i) => laneIndex.set(m, i));

  // 按 (学期, 模块) 分桶
  const buckets = new Map(); // `${semester}|${module}` -> nodes[]
  const semesters = new Set();
  const requirements = [];

  for (const n of nodes) {
    if (n.kind === 'requirement' || n.semester == null) {
      requirements.push(n);
      continue;
    }
    semesters.add(n.semester);
    const key = `${n.semester}|${n.module}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(n);
  }

  const semList = Array.from(semesters).sort((a, b) => a - b);
  const maxSem = semList.length ? Math.max(...semList) : 8;

  const laneCount = moduleOrder.length;
  const height = laneCount * LANE_HEIGHT + 80;
  const width = (Math.max(maxSem, ELASTIC_COL) + 1) * COL_WIDTH + 60 + ELASTIC_PAD;

  const placed = [];

  // 普通课程：按桶放置
  for (const [key, list] of buckets) {
    const [semStr, module] = key.split('|');
    const sem = parseInt(semStr, 10);
    const lane = laneIndex.has(module) ? laneIndex.get(module) : moduleOrder.length;
    // 带内按学分降序，学分大的靠上，视觉重心稳定
    list.sort((a, b) => (b.credit || 0) - (a.credit || 0) || a.name.localeCompare(b.name, 'zh'));

    const baseY = lane * LANE_HEIGHT + LANE_HEIGHT / 2 + 40;
    const n = list.length;
    // 带内纵向均匀分布，避免重叠
    const span = Math.min(LANE_HEIGHT - 18, 26);
    list.forEach((node, i) => {
      const offset = n === 1 ? 0 : (i - (n - 1) / 2) * (span / Math.max(1, n - 1)) * 1.7;
      placed.push({
        ...node,
        x: Math.round(40 + sem * COL_WIDTH),
        y: Math.round(baseY + offset),
        r: Math.round(nodeRadius(node.credit) * 10) / 10,
        lane,
      });
    });
  }

  // 要求节点（课程组）：独立的右侧弹性区，纵向铺满画布高度。
  //
  // 为什么不塞进模块带：通识课一条带里就有 10 个课程组，
  // 挤进 96px 必然重叠。课程组本来就没有固定学期，
  // 单独成区在语义上也更准确（"弹性学分区"）。
  const reqSorted = requirements.slice().sort((a, b) => {
    const la = laneIndex.has(a.module) ? laneIndex.get(a.module) : 0;
    const lb = laneIndex.has(b.module) ? laneIndex.get(b.module) : 0;
    if (la !== lb) return la - lb;
    return a.name.localeCompare(b.name, 'zh');
  });
  const elasticX = Math.round(40 + ELASTIC_COL * COL_WIDTH);
  const nReq = reqSorted.length;
  reqSorted.forEach((node, i) => {
    // 均匀分布在画布可用高度内，首尾留出边距
    const topPad = 60;
    const usable = height - topPad - 30;
    const y = nReq === 1 ? topPad + usable / 2 : topPad + (usable * i) / (nReq - 1);
    placed.push({
      ...node,
      x: elasticX,
      y: Math.round(y),
      r: Math.round(nodeRadius(node.credit) * 10) / 10,
      lane: laneIndex.has(node.module) ? laneIndex.get(node.module) : 0,
      elastic: true,
    });
  });

  // 计算每条模块带的标签位置与学分
  const lanes = moduleOrder.map((m, i) => {
    const credits = nodes
      .filter((n) => n.module === m && n.kind === 'course')
      .reduce((s, n) => s + (n.credit || 0), 0);
    return {
      module: m,
      y: i * LANE_HEIGHT + 40,
      height: LANE_HEIGHT,
      totalCredits: Math.round(credits * 100) / 100,
    };
  });

  // 学期分隔线位置
  const semesterTicks = semList.map((s) => ({
    semester: s,
    x: 40 + s * COL_WIDTH,
    label: `第${s}学期`,
  }));

  return {
    nodes: placed,
    width: Math.ceil(width),
    height: Math.ceil(height),
    lanes,
    semesters: semList,
    semesterTicks,
  };
}

module.exports = { layout, nodeRadius, MODULE_ORDER, COL_WIDTH, LANE_HEIGHT, ELASTIC_COL };
