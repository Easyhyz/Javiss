/**
 * 布局拥挤度诊断
 * 量化三类问题：节点重叠、同带过密、标签空间不足
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { layout, COL_WIDTH, LANE_HEIGHT } = require(path.join(ROOT, 'packages/kg-core/src/layout'));
const plan = require(path.join(ROOT, 'infra/seed/plan/zstu-2024-0809/extracted.fixed.json'));

const L = layout(plan.nodes);
const nodes = L.nodes;
console.log(`画布 ${L.width} x ${L.height}，节点 ${nodes.length}\n`);

// 1) 实际两两最近距离（只算同一带/相近区域，全量 O(n²) 可接受）
let minPair = Infinity, minInfo = null;
let overlaps = 0, touching = 0;
const GAP_MIN = 2; // 视觉最小间隙

for (let i = 0; i < nodes.length; i++) {
  for (let j = i + 1; j < nodes.length; j++) {
    const a = nodes[i], b = nodes[j];
    const dx = a.x - b.x, dy = a.y - b.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const need = (a.r || 10) + (b.r || 10);
    const clearance = dist - need;
    if (clearance < 0) overlaps++;
    else if (clearance < GAP_MIN) touching++;
    if (clearance < minPair) {
      minPair = clearance;
      minInfo = { a: a.name, b: b.name, dist: dist.toFixed(1), need: need.toFixed(1), clearance: clearance.toFixed(1) };
    }
  }
}
console.log('=== 节点间隙 ===');
console.log(`  圆形重叠对数: ${overlaps}`);
console.log(`  几乎贴合 (<${GAP_MIN}px) 对数: ${touching}`);
console.log(`  最小间隙: ${minPair.toFixed(1)}px`);
if (minInfo) console.log(`    ${minInfo.a} <-> ${minInfo.b}  圆心距=${minInfo.dist} 半径和=${minInfo.need}`);

// 越界检查
const oob = nodes.filter(
  (n) => n.x < 0 || n.x > L.width || n.y < 0 || n.y > L.height
).length;
console.log(`\n=== 越界 ===\n  ${oob} 个节点超出画布`);

// 2) 同列（同学期同模块）纵向间距
console.log('\n=== 同列纵向间距（每学期每模块） ===');
const cols = new Map();
for (const n of nodes) {
  if (n.kind === 'requirement') continue;
  const k = `${n.semester}|${n.module}`;
  if (!cols.has(k)) cols.set(k, []);
  cols.get(k).push(n);
}
let worstCol = null;
for (const [k, list] of cols) {
  if (list.length < 2) continue;
  list.sort((a, b) => a.y - b.y);
  let minGap = Infinity;
  for (let i = 1; i < list.length; i++) {
    const gap = (list[i].y - list[i - 1].y) - (list[i].r + list[i - 1].r);
    if (gap < minGap) minGap = gap;
  }
  if (!worstCol || minGap < worstCol.gap) worstCol = { k, gap: minGap, count: list.length };
}
if (worstCol) {
  console.log(`  最挤: ${worstCol.k} (${worstCol.count} 门课)，最小间隙 ${worstCol.gap.toFixed(1)}px`);
}

// 3) 同带内最大拥挤（跨学期看 y 方向密度）
console.log('\n=== 各模块带的节点数量 ===');
for (const lane of L.lanes) {
  const inLane = nodes.filter((n) => n.module === lane.module && n.kind === 'course');
  const ys = inLane.map((n) => n.y);
  console.log(`  ${lane.module}: ${inLane.length} 节点, y范围 ${Math.min(...ys)}~${Math.max(...ys)} (带高 ${lane.height})`);
}

// 4) 标签宽度估算
console.log('\n=== 标签横向空间 ===');
const avgR = nodes.reduce((s, n) => s + n.r, 0) / nodes.length;
console.log(`  平均半径 ${avgR.toFixed(1)}px`);
console.log(`  列宽 COL_WIDTH=${COL_WIDTH}px`);

// ---------- 断言：作为回归防线 ----------
console.log('\n=== 判定 ===');
const MIN_CLEARANCE = 4; // 节点之间至少留 4px 视觉间隙
let failed = 0;

if (overlaps > 0) {
  console.log(`  ✗ 节点重叠 ${overlaps} 对`);
  failed++;
} else {
  console.log('  ✓ 节点无重叠');
}

if (minPair < MIN_CLEARANCE) {
  console.log(`  ✗ 最小间隙 ${minPair.toFixed(1)}px < ${MIN_CLEARANCE}px`);
  failed++;
} else {
  console.log(`  ✓ 最小间隙 ${minPair.toFixed(1)}px >= ${MIN_CLEARANCE}px`);
}

if (oob > 0) {
  console.log(`  ✗ ${oob} 个节点超出画布`);
  failed++;
} else {
  console.log('  ✓ 所有节点在画布内');
}

console.log(failed === 0 ? '\n布局检查通过 ✓' : `\n布局检查失败（${failed} 项）`);
process.exit(failed === 0 ? 0 : 1);
