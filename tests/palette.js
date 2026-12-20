/**
 * 配色回归 · 浙江理工大学蓝绿配色（主色官网深蓝 #0558a5 / 辅色校徽浅绿 #1c7b46）
 * 用法: node tests/palette.js
 *
 * 为什么单独测配色：
 *   需求是"采用浙江理工大学配色"。官网主导色是深蓝 #0558a5，校徽/官网里另有
 *   浅绿 #1c7b46 作辅色（早期试过深翠绿 #006d34 做主色，用户反馈"绿色太深"，
 *   已改回深蓝为主、浅绿点缀）。主色散落在 CSS 变量、内联 SVG 描边、图例圆点等
 *   多个位置，只改 CSS 变量会留下"紫一块蓝一块"的半成品。这里既检查"该用主色
 *   的地方都用了"，也检查"旧的紫色没有残留"。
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
const SECONDARY = '#1c7b46';

console.log('\n[1] 主色 = 浙江理工大学官网深蓝，浅绿作辅色');
const rootBlock = CSS.slice(CSS.indexOf(':root'), CSS.indexOf('}', CSS.indexOf(':root')));
const m = rootBlock.match(/--primary:\s*([^;]+);/);
ok('CSS 变量 --primary 存在', !!m, rootBlock.slice(0, 200));
eq('--primary = #0558a5（官网主导色深蓝）', (m ? m[1].trim() : '').toLowerCase(), PRIMARY);
ok('页面含校徽浅绿辅色 #1c7b46', CSS.toLowerCase().includes(SECONDARY));
ok('主色不是用户反馈"太深"的深翠绿 #006d34', !/--primary:\s*#006d34/i.test(CSS));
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
ok('图例"查看缺口清单"圆点是主色', /gapItem\.innerHTML\s*=\s*`<span class="legend-dot" style="background:#0558A5"><\/span>/.test(APP));
ok('分类环兜底色是主色（app.js）', APP.includes("grpInfo.color || '#0558A5'"));
ok('分类环兜底色是主色（styles.css）', /\.opt-ring\s*\{[\s\S]*?stroke:\s*#0558A5/.test(CSS));
ok('灵动岛展开阴影仍是主色蓝', CSS.includes('rgba(5, 88, 165'));
ok('90 分以上的课程有金色特效（CSS）', /\.gold-ring\s*\{[\s\S]*?stroke:\s*#fbbf24/.test(CSS) && /goldRingSpin/.test(CSS));
ok('90 分以上星点闪烁动画（CSS）', /\.gold-spark\s*\{[\s\S]*?animation:\s*goldSpark/.test(CSS));
ok('90 分以上节点由 JS 打标（app.js）', /score-gold/.test(APP) && /rec\.score >= 90/.test(APP));
ok('背景有校徽水印（HTML）', /class="zstu-mark"/.test(HTML) && /assets\/zstu-emblem-mark\.png/.test(HTML));
ok('画布有吉祥物思思（HTML）', /class="sisi"/.test(HTML) && /assets\/sisi\.png/.test(HTML));
ok('校徽与思思资源文件存在', fs.existsSync(path.join(ROOT, 'apps/web/public/assets/zstu-emblem-mark.png')) &&
  fs.existsSync(path.join(ROOT, 'apps/web/public/assets/sisi.png')));
ok('完成度环已去掉（HTML 不再有 ring-wrap）', !/ring-wrap/.test(HTML) && !/ring-fg/.test(HTML));
ok('液面保留（HTML 有 liquid-svg / liquidLevel）', /class="liquid-svg"/.test(HTML) && /id="liquidLevel"/.test(HTML));
ok('液面水位由 JS 按完成度写入', /const level = \$\('liquidLevel'\)/.test(APP) && /level\.style\.transform\s*=\s*`translateY\(/.test(APP));
ok('水波循环动画仍在', /@keyframes liquidWave/.test(CSS) && /\.liquid-wave-a[\s\S]*?animation:\s*liquidWave/.test(CSS));

console.log('\n[3.5] 整页蓝绿渐变（图谱除外）');
ok('整页背景是蓝→绿渐变（--bg-grad 同时含蓝与绿）',
  /--bg-grad:[\s\S]*?rgba\(5, 88, 165/.test(CSS) && /--bg-grad:[\s\S]*?rgba\(28, 123, 70/.test(CSS));
ok('整页背景渐变含三段（蓝 → 青 → 绿）',
  /--bg-grad:[\s\S]*?linear-gradient\([^)]*#04233f[^)]*#063a45[^)]*#05372b/.test(CSS));
ok('顶栏是蓝绿横向渐变', /\.topbar\s*\{[\s\S]*?linear-gradient\(100deg, rgba\(5, 60, 112, \.96\)[^\n]*rgba\(14, 88, 58, \.94\)/.test(CSS));
ok('进度栏是蓝绿横向渐变', /\.summary\s*\{[\s\S]*?linear-gradient\(100deg, rgba\(8, 46, 84, \.95\)[^\n]*rgba\(10, 62, 42, \.92\)/.test(CSS));
ok('面板是蓝→绿渐变', /\.plan-panel\s*\{[\s\S]*?linear-gradient\(160deg, rgba\(13, 59, 99, \.98\)[^\n]*rgba\(7, 48, 36, \.98\)/.test(CSS));
ok('主色选中态是蓝→绿渐变', /linear-gradient\(100deg, var\(--primary\), #0b5f52 60%, var\(--secondary\)\)/.test(CSS));
ok('图谱画布仍是原深蓝（不参与整页渐变）', /\.canvas-wrap\s*\{[\s\S]*?linear-gradient\(180deg, #04203a 0%, #031a31 100%\)/.test(CSS));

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
