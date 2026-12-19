/**
 * 配色回归 · 浙江理工大学主色（#0558a5）
 * 用法: node tests/palette.js
 *
 * 为什么单独测配色：
 *   需求是"采用浙江理工大学配色"。主色散落在 CSS 变量、内联 SVG 描边、
 *   图例圆点等多个位置，只改 CSS 变量会留下"紫一块蓝一块"的半成品。
 *   这里既检查"该用主色的地方都用了"，也检查"旧的紫色没有残留"。
 *
 * 语义色不动：绿色=通过、红色=挂科、蓝色=在修 —— 这些是状态编码，
 * 不能为了统一主色而改掉（见 packages/kg-core/src/state.js）。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'apps/web/public/styles.css'), 'utf-8');
const APP = fs.readFileSync(path.join(ROOT, 'apps/web/public/app.js'), 'utf-8');
const HTML = fs.readFileSync(path.join(ROOT, 'apps/web/public/index.html'), 'utf-8');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`); }

const PRIMARY = '#0558a5';
const PRIMARY_UP = '#0558A5';

console.log('\n[1] 主色 = 浙江理工大学官网主导色');
const rootBlock = CSS.slice(CSS.indexOf(':root'), CSS.indexOf('}', CSS.indexOf(':root')));
const m = rootBlock.match(/--primary:\s*([^;]+);/);
ok('CSS 变量 --primary 存在', !!m, rootBlock.slice(0, 200));
eq('--primary = #0558a5', (m ? m[1].trim() : '').toLowerCase(), PRIMARY);
ok('有深一档的悬停色 --primary-dark', /--primary-dark:\s*#[0-9a-fA-F]{6}/.test(rootBlock));
ok('有浅底 --primary-soft', /--primary-soft:\s*#[0-9a-fA-F]{6}/.test(rootBlock));

console.log('\n[2] 旧紫色已全部替换');
const PURPLES = ['#4F46E5', '#4338CA', '#EEF2FF', '#E0E7FF', '#3730A3', '#A78BFA',
  'rgba(79, 70, 229'];
for (const p of PURPLES) {
  ok(`styles.css 不再含 ${p}`, !CSS.toUpperCase().includes(p.toUpperCase()), p);
  ok(`app.js 不再含 ${p}`, !APP.toUpperCase().includes(p.toUpperCase()), p);
  ok(`index.html 不再含 ${p}`, !HTML.toUpperCase().includes(p.toUpperCase()), p);
}
// 文案里也不该再说"紫色虚线圈"（现在环是分类彩色）
ok('文案不再说"紫色虚线圈"', !APP.includes('紫色虚线圈'));
ok('文案不再说"同样是紫色"', !CSS.includes('同样是紫色'));

console.log('\n[3] 硬编码处已改为主色（不能只改变量）');
ok('进度环的中段颜色是主色', APP.includes(PRIMARY_UP) && !APP.includes('#4F46E5'));
ok('图例"查看缺口清单"圆点是主色', /gapItem\.innerHTML\s*=\s*`<span class="legend-dot" style="background:#0558A5"><\/span>/.test(APP));
ok('分类环兜底色是主色（app.js）', APP.includes("grpInfo.color || '#0558A5'"));
ok('分类环兜底色是主色（styles.css）', /\.opt-ring\s*\{[\s\S]*?stroke:\s*#0558A5/.test(CSS));
ok('灵动岛展开阴影不再是紫色', CSS.includes('rgba(5, 88, 165'));

console.log('\n[4] 状态语义色保持不动（绿=通过、红=挂科、蓝=在修）');
const state = require(path.join(ROOT, 'packages/kg-core/src/state'));
eq('优秀 = #059669', state.STATE_COLORS.excellent.fill, '#059669');
eq('良好 = #10B981', state.STATE_COLORS.good.fill, '#10B981');
eq('及格 = #84CC16', state.STATE_COLORS.pass.fill, '#84CC16');
eq('挂科 = #EF4444', state.STATE_COLORS.failed.fill, '#EF4444');
eq('在修 = #3B82F6', state.STATE_COLORS.ongoing.fill, '#3B82F6');

console.log('\n[5] 主色对比度（WCAG AA）');
function luminance(hex) {
  const h = hex.replace('#', '');
  const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}
function contrast(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
const onWhite = contrast(PRIMARY, '#FFFFFF');
const whiteOnPrimary = contrast('#FFFFFF', PRIMARY);
ok('主色文字在白色背景上 ≥ 4.5:1（正文 AA）', onWhite >= 4.5, onWhite.toFixed(2));
ok('白色文字在主色按钮上 ≥ 4.5:1', whiteOnPrimary >= 4.5, whiteOnPrimary.toFixed(2));
ok('主色是深蓝（亮度低），符合校色观感', luminance(PRIMARY) < 0.2, luminance(PRIMARY).toFixed(3));

console.log('\n[6] 页面确实加载了主色变量');
ok('styles.css 被 index.html 引用', /<link rel="stylesheet" href="\/styles\.css">/.test(HTML));
// 主色变量必须真的被使用（否则改了等于没改）。
// #20 之后页面整体是深蓝底，主色家族的三个变量都会用到：
//   --primary（填充）、--primary-bright（前景/描边）、--primary-ink（深底上的文字）。
const usageCount =
  (CSS.match(/var\(--primary\)/g) || []).length +
  (CSS.match(/var\(--primary-bright\)/g) || []).length +
  (CSS.match(/var\(--primary-ink\)/g) || []).length;
ok('主色家族变量在 CSS 中被大量使用（≥ 15 处）', usageCount >= 15, `实际 ${usageCount} 处`);
ok('--primary-soft 被使用（选中态底色）', /var\(--primary-soft\)/.test(CSS));
ok('--primary-dark 被使用（悬停/文字）', /var\(--primary-dark\)/.test(CSS));
ok('--primary-bright 被使用（深底上的前景色）', /var\(--primary-bright\)/.test(CSS));
ok('--primary-ink 被使用（深底上的文字色）', /var\(--primary-ink\)/.test(CSS));

console.log('\n' + '='.repeat(48));
console.log(`通过 ${pass} / 失败 ${fail}`);
if (fail) {
  console.log('\n失败项:');
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('全部通过 ✓');
