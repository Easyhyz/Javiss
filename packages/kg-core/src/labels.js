/**
 * 标签布局：为每个节点计算一个不与其它标签/节点重叠的位置。
 *
 * 为什么需要单独做这件事：
 *   节点本身已经被布局拉开（实测 0 重叠），但课程名标签比节点宽得多
 *   （最长约 76px，节点直径才 18px），统一放在正下方时，
 *   同列相邻节点的标签会纵向叠成一团，完全没法读。
 *
 * 策略：
 *   1. 每个标签依次尝试若干候选方位（右、左、下、上、右下、左下）
 *   2. 选第一个不与"已放置标签"和"任何节点圆"冲突的位置
 *   3. 都冲突则退回到下方，并接受轻微重叠（保证总有标签）
 *   4. 记录是否加引线：位置偏离正下方时画一条细线连回节点
 */

const CHAR_W = 9.6;          // 中文约 9.6px/字（10px 字号）
const LABEL_H = 12;          // 标签行高
const LABEL_PAD = 2;         // 标签与节点的间隙
const MAX_LABEL_CHARS = 9;   // 标签最大字数（超出截断）

/**
 * @param {Array} nodes 已布局节点（含 x, y, r）
 * @param {object} opts { showLabels }
 * @returns {Map<string, {text, x, y, anchor, leader}>}
 */
function layoutLabels(nodes, opts = {}) {
  const maxChars = opts.maxChars || MAX_LABEL_CHARS;
  const out = new Map();
  const placedBoxes = [];

  // 节点圆也作为障碍，避免标签压在别的节点上
  const circles = nodes.map((n) => ({ x: n.x, y: n.y, r: (n.r || 8) + 1 }));
  // 额外障碍：如"选修类别中心"这类不是课程节点、但占画布空间的元素
  if (Array.isArray(opts.obstacles)) {
    for (const o of opts.obstacles) {
      circles.push({ x: o.x, y: o.y, r: (o.r || 10) + 1 });
    }
  }

  /**
   * 按文字对齐方式计算标签的占用矩形。
   *
   * 注意：SVG 的 text-anchor=start 表示"文字从 x 向右展开"，
   * end 表示"文字在 x 左侧结束"。之前这里一律按居中算，
   * 会让避让判断偏掉半个标签宽（密簇布局下暴露：标签压住邻节点）。
   */
  function boxOf(cx, cy, w, h, anchor) {
    let x1;
    if (anchor === 'start') x1 = cx;
    else if (anchor === 'end') x1 = cx - w;
    else x1 = cx - w / 2;
    return { x1, y1: cy - h / 2, x2: x1 + w, y2: cy + h / 2 };
  }

  function hitsBox(b) {
    for (const p of placedBoxes) {
      if (b.x1 < p.x2 && b.x2 > p.x1 && b.y1 < p.y2 && b.y2 > p.y1) return true;
    }
    return false;
  }

  // 标签矩形与圆是否相交（近似：最近点距离 < r）
  function hitsCircle(b) {
    for (const c of circles) {
      const nx = Math.max(b.x1, Math.min(c.x, b.x2));
      const ny = Math.max(b.y1, Math.min(c.y, b.y2));
      const dx = c.x - nx;
      const dy = c.y - ny;
      if (dx * dx + dy * dy < c.r * c.r) return true;
    }
    return false;
  }

  // 按 y 从上到下、x 从左到右处理，使标签布局稳定可复现
  const order = nodes
    .filter((n) => n.kind !== 'requirement' || opts.includeRequirements)
    .slice()
    .sort((a, b) => a.y - b.y || a.x - b.x);

  for (const n of order) {
    const text = truncate(n.name, maxChars);
    const w = text.length * CHAR_W + 4;
    const h = LABEL_H;
    const r = n.r || 8;

    // 候选位置：dx/dy 是相对节点的偏移方向，anchor 是文字锚点。
    // 对 start/end 锚点，dx 就是"文字起点/终点相对于节点中心"的偏移，
    // 不再加 w/2 —— 否则文字会额外离节点半个宽度。
    const candidates = [
      { dx: r + LABEL_PAD, dy: 0, anchor: 'start', ox: r + LABEL_PAD, leader: false },
      { dx: -(r + LABEL_PAD), dy: 0, anchor: 'end', ox: -(r + LABEL_PAD), leader: false },
      { dx: 0, dy: r + LABEL_PAD + h / 2, anchor: 'middle', oy: r + LABEL_PAD, leader: false },
      { dx: 0, dy: -(r + LABEL_PAD + h / 2), anchor: 'middle', oy: -(r + LABEL_PAD), leader: false },
      {
        dx: r * 0.7 + LABEL_PAD,
        dy: r * 0.7 + h / 2,
        anchor: 'start',
        ox: r * 0.7,
        oy: r * 0.7,
        leader: true,
      },
      {
        dx: -(r * 0.7 + LABEL_PAD),
        dy: r * 0.7 + h / 2,
        anchor: 'end',
        ox: -r * 0.7,
        oy: r * 0.7,
        leader: true,
      },
    ];

    let chosen = null;
    for (const c of candidates) {
      const cx = n.x + c.dx;
      const cy = n.y + c.dy;
      const b = boxOf(cx, cy, w, h, c.anchor);
      if (!hitsBox(b) && !hitsCircle(b)) {
        chosen = { c, cx, cy, b };
        break;
      }
    }

    // 全部冲突：退回正下方，保证一定有标签（宁可轻微重叠也不留空）
    if (!chosen) {
      const c = { dx: 0, dy: r + LABEL_PAD + h / 2, anchor: 'middle', oy: r + LABEL_PAD, leader: false };
      chosen = {
        c,
        cx: n.x + c.dx,
        cy: n.y + c.dy,
        b: boxOf(n.x + c.dx, n.y + c.dy, w, h, 'middle'),
      };
    }

    placedBoxes.push(chosen.b);
    out.set(n.id, {
      text,
      x: chosen.cx,
      y: chosen.cy,
      anchor: chosen.c.anchor,
      leader: !!chosen.c.leader,
      // 引线终点（相对节点中心的坐标）
      leaderEnd: chosen.c.leader
        ? { x: chosen.c.ox, y: chosen.c.oy }
        : null,
    });
  }

  return out;
}

function truncate(s, n) {
  const str = String(s || '');
  if (str.length <= n) return str;
  return str.slice(0, n) + '…';
}

module.exports = { layoutLabels, MAX_LABEL_CHARS, CHAR_W, LABEL_H };
