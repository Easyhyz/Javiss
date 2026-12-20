/**
 * 深蓝主题 + 动态效果回归
 * 用法: node tests/theme.js
 *
 * 用户要求：
 *   1. 配色是"整个页面"，不要那么多白色 —— 页面应该是深蓝底、浅色字，
 *      白色只保留在主色按钮上的文字与状态图标上；
 *   2. 添加动态效果，比如完成度。
 *
 * 这里分两部分验证：
 *   A. 静态：读 CSS / JS 源，确认深色主题变量、没有残留的大面积白色表面、
 *      动画关键帧与「减少动态效果」兜底都在；
 *   B. 真实浏览器：启动服务 + 无头浏览器，量 body / 顶栏 / 画布 / 面板的实际
 *      背景色亮度，并确认动画确实在跑（getAnimations）。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { requireBrowser } = require('./browser');
const { connectPage, findPageTarget } = require('./cdp');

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

/** 相对亮度（0=黑, 1=白） */
function luminance(hex) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const rgb = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}
function rootVar(name) {
  const m = CSS.match(new RegExp(`${name}:\\s*([^;]+);`));
  return m ? m[1].trim() : '';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ============ A. 静态检查 ============
console.log('\n[A1] 深色主题变量');
const bg = rootVar('--bg');
ok('--bg 是深蓝（不是浅色）', /^#[0-9a-fA-F]{6}$/.test(bg) && luminance(bg) < 0.05, `${bg} 亮度 ${luminance(bg).toFixed(3)}`);
const panel = rootVar('--panel');
ok('--panel 是深蓝（面板不再是白色）', luminance(panel) < 0.08, `${panel} 亮度 ${luminance(panel).toFixed(3)}`);
const panel2 = rootVar('--panel-2');
ok('--panel-2 比 --panel 略亮（层次）', luminance(panel2) > luminance(panel), `${panel2} vs ${panel}`);
const text = rootVar('--text');
ok('--text 是浅色（深底浅字）', luminance(text) > 0.7, `${text} 亮度 ${luminance(text).toFixed(3)}`);
const muted = rootVar('--muted');
ok('--muted 也是浅色（次要文字仍可读）', luminance(muted) > 0.35, `${muted} 亮度 ${luminance(muted).toFixed(3)}`);
ok('定义了整页渐变背景 --bg-grad', /--bg-grad:/.test(CSS));
ok('html/body 使用渐变背景', /background-image:\s*var\(--bg-grad\)/.test(CSS));

console.log('\n[A2] 白色只保留在该保留的地方');
// 面板/顶栏/图例/画布：不能是纯白
ok('顶栏是深蓝渐变（不是白底）', /\.topbar\s*\{[\s\S]*?background:\s*linear-gradient/.test(CSS));
ok('画布是深蓝渐变（不是白底）', /\.canvas-wrap\s*\{[\s\S]*?linear-gradient/.test(CSS));
ok('进度栏是深蓝渐变', /\.summary\s*\{[\s\S]*?linear-gradient/.test(CSS));
// 只检查 .legend 规则块本身（原来用 [\s\S]*? 会跨规则匹配到后面 .notice-tab 的白底，误报）
ok('图例不再是纯白底', !/\.legend\s*\{[^}]*background:\s*#fff/.test(CSS));
ok('登录面板是深蓝渐变', /\.auth-box\s*\{[\s\S]*?linear-gradient/.test(CSS));
// 允许的白色：主色按钮文字 / 选中日期 / 图标
const whiteCount = (CSS.match(/#fff\b|#ffffff\b/gi) || []).length;
ok('白色出现次数已大幅下降（≤ 25 处）', whiteCount <= 25, `实际 ${whiteCount} 处`);
ok('主色按钮上的文字仍是白色', /\.btn\.primary\s*\{[\s\S]*?color:\s*#fff/.test(CSS));
// 不允许再出现浅色面板底
const lightSurfaces = (CSS.match(/background:\s*#(F8FAFC|F1F5F9|FFFFFF|E2E8F0)/gi) || []).length;
eq('没有浅色面板底残留（#F8FAFC/#F1F5F9/#FFFFFF/#E2E8F0）', lightSurfaces, 0);

console.log('\n[A3] 动态效果：完成度等');
ok('完成度改为液面球（HTML）', /class="summary-percent liquid-ball"/.test(HTML) && /id="summaryPercent"/.test(HTML));
ok('完成度环已移除但液面保留', !/ring-wrap/.test(HTML) && !/ringFg/.test(HTML) && /class="liquid-svg"/.test(HTML) && /id="liquidLevel"/.test(HTML));
ok('液面水位随完成度写 transform（JS）',
  /const level = \$\('liquidLevel'\)/.test(APP) && /level\.style\.transform\s*=\s*`translateY\(/.test(APP));
ok('水波有循环动画', /@keyframes liquidWave/.test(CSS) && /\.liquid-wave-a[\s\S]*?animation:\s*liquidWave/.test(CSS));
ok('90 分以上课程有金色流光环（CSS）', /\.gold-ring\s*\{[\s\S]*?stroke:\s*#fbbf24/.test(CSS) && /@keyframes goldRingSpin/.test(CSS));
ok('90 分以上课程有星点闪烁（CSS）', /\.gold-spark\s*\{[\s\S]*?animation:\s*goldSpark/.test(CSS));
ok('90 分以上课程由 JS 打标', /score-gold/.test(APP) && /rec\.score >= 90/.test(APP));
ok('进度条有流光动画', /barShimmer/.test(CSS) && /\.bar-fill::after[\s\S]*?barShimmer/.test(CSS));
ok('进度条有入场生长动画', /barGrow/.test(CSS) && /\.bar-fill\.grow/.test(CSS));
ok('数字有弹跳动画', /numBump/.test(CSS) && /\.num\.bump/.test(CSS));
ok('在修节点有脉冲动画', /ongoingPulse/.test(CSS) && /data-state="ongoing"/.test(CSS));
ok('选中日期有弹入动画', /cellPop/.test(CSS) && /\.ip-cell\.selected\s*\{[^}]*cellPop/.test(CSS));
ok('面板有入场动画（slideUp / authIn）', /slideUp/.test(CSS) && /authIn/.test(CSS));
ok('顶栏标识有发光效果', /\.logo\s*\{[\s\S]*?text-shadow/.test(CSS));
ok('按钮有悬停/按下反馈', /\.btn:hover[\s\S]*?box-shadow/.test(CSS) && /\.btn:active[\s\S]*?transform/.test(CSS));

console.log('\n[A4] JS 里的完成度动画');
ok('有数字滚动函数 animateNumber', /function animateNumber/.test(APP));
ok('统计值用 animateNumber 更新', /animateNumber\(\$\('summaryPercent'\)/.test(APP));
ok('已修学分 / 挂科 / GPA 也滚动', /animateNumber\(\$\('earnedCredits'\)/.test(APP) &&
  /animateNumber\(\$\('failedCount'\)/.test(APP) && /animateNumber\(\$\('gpaValue'\)/.test(APP));
ok('进度条带 grow 类与 --w 变量', /bar-fill grow/.test(APP) && /--w:/.test(APP));
ok('尊重系统"减少动态效果"', /prefers-reduced-motion/.test(APP) && /prefers-reduced-motion/.test(CSS));
ok('首屏没有旧值时也从 0 滚上来', /const startFrom = Number\.isFinite\(from\) \? from : 0/.test(APP));

console.log('\n[A5] 无障碍与对比度');
// 正文浅色 on 深蓝底
function contrast(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
ok('正文文字对比度 ≥ 7:1', contrast(text, panel) >= 7, contrast(text, panel).toFixed(2));
ok('次要文字对比度 ≥ 4.5:1', contrast(muted, panel) >= 4.5, contrast(muted, panel).toFixed(2));
ok('顶栏文字 on 顶栏底 ≥ 4.5:1', contrast(text, '#072d4f') >= 4.5, contrast(text, '#072d4f').toFixed(2));
// 主色按钮文字
ok('主色按钮白字对比度 ≥ 4.5:1', contrast('#ffffff', '#0558a5') >= 4.5, contrast('#ffffff', '#0558a5').toFixed(2));

// ============ B. 真实浏览器 ============
(async () => {
  console.log('\n[B] 真实浏览器：整页深蓝 + 动画在跑');
  const PORT = 8796;
  const TMP = path.join(os.tmpdir(), `javiss-theme-${process.pid}`);
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });

  const server = spawn(process.execPath, [path.join(ROOT, 'apps/api/src/server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), JAVIS_USERS_DIR: path.join(TMP, 'users') },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let up = false;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) { up = true; break; } } catch {}
  }
  if (!up) { console.error('服务启动超时'); server.kill(); process.exit(1); }

  const browser = requireBrowser('theme');
  const profile = path.join(TMP, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  const CDP_PORT = 9341;
  const chrome = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--window-size=1400,900',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    `http://127.0.0.1:${PORT}/`,
  ], { stdio: 'ignore' });

  try {
    const wsUrl = await findPageTarget(CDP_PORT, 25000);
    if (!wsUrl) { console.error('浏览器未就绪'); chrome.kill(); server.kill(); process.exit(1); }
    const page = await connectPage(wsUrl);
    await page.waitFor("document.querySelectorAll('.node-group').length>0", 25000);
    await sleep(1400);

    const probe = JSON.parse((await page.evaluate(`JSON.stringify((function(){
      function rgb(str){
        var m = str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
        return m ? [Number(m[1]),Number(m[2]),Number(m[3])] : null;
      }
      function lum(c){
        var a = c.map(function(v){v/=255; return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);});
        return 0.2126*a[0]+0.7152*a[1]+0.0722*a[2];
      }
      function bgOf(id){
        var el = document.getElementById(id) || document.querySelector(id);
        if(!el) return null;
        var cs = getComputedStyle(el);
        var c = rgb(cs.backgroundColor);
        return { bg: cs.backgroundColor, lum: c ? lum(c) : null,
                 image: cs.backgroundImage !== 'none' ? cs.backgroundImage.slice(0,60) : '' };
      }
      return {
        body: bgOf('body'),
        topbar: bgOf('.topbar'),
        summary: bgOf('.summary'),
        canvas: bgOf('.canvas-wrap'),
        legend: bgOf('.legend'),
        textColor: getComputedStyle(document.body).color,
        whiteSurfaces: (function(){
          // 找出"面积大且接近纯白"的元素（排除 svg 内部、按钮等小元素）
          var bad = [];
          document.querySelectorAll('#app *').forEach(function(el){
            var r = el.getBoundingClientRect();
            if (r.width * r.height < 40000) return; // 小元素不算
            var cs = getComputedStyle(el);
            var c = rgb(cs.backgroundColor);
            if (!c) return;
            if (lum(c) > 0.85) bad.push((el.id || el.className || el.tagName) + ':' + cs.backgroundColor);
          });
          return bad.slice(0, 8);
        })()
      };
    })())`)).value);

    ok('body 背景是深色', probe.body && probe.body.lum !== null && probe.body.lum < 0.06,
      JSON.stringify(probe.body));
    ok('body 带整页渐变', !!probe.body.image);
    ok('顶栏是深色', probe.topbar && probe.topbar.lum < 0.08, JSON.stringify(probe.topbar));
    ok('进度栏是深色', probe.summary && probe.summary.lum < 0.1, JSON.stringify(probe.summary));
    ok('画布是深色', probe.canvas && probe.canvas.lum < 0.06, JSON.stringify(probe.canvas));
    ok('图例是深色', probe.legend && probe.legend.lum < 0.12, JSON.stringify(probe.legend));
    ok('整页没有大面积白色块', probe.whiteSurfaces.length === 0, JSON.stringify(probe.whiteSurfaces));
    ok('正文是浅色', /^rgb\(2[0-9]{2}, 2[0-9]{2}, 2[0-9]{2}\)/.test(probe.textColor), probe.textColor);

    // 动画确实在跑
    const anim = JSON.parse((await page.evaluate(`JSON.stringify((function(){
      var running = document.getAnimations ? document.getAnimations() : [];
      var names = running.map(function(a){
        var t = a.animationName || (a.effect && a.effect.getKeyframes && a.effect.getKeyframes()[0] && 'css') || '?';
        return t;
      });
      var ring = document.getElementById('ringFg');
      var cs = ring ? getComputedStyle(ring) : null;
      var level = document.getElementById('liquidLevel');
      var lcs = level ? getComputedStyle(level) : null;
      var gold = document.querySelectorAll('.score-gold').length;
      return {
        animationCount: running.length,
        hasRing: !!document.querySelector('.ring-wrap'),
        hasPercent: !!document.querySelector('.summary-percent'),
        liquid: !!level,
        liquidTransform: lcs ? lcs.transform : null,
        liquidWaves: document.querySelectorAll('.liquid-wave').length,
        liquidWaveAnims: (function(){
          var n = 0;
          document.getAnimations().forEach(function(a){
            if (a.animationName === 'liquidWave') n++;
          });
          return n;
        })(),
        goldCount: gold,
        goldRing: document.querySelectorAll('.gold-ring').length,
        goldSpark: document.querySelectorAll('.gold-spark').length,
        goldAnims: (function(){
          var n = 0;
          document.getAnimations().forEach(function(a){
            if (a.animationName === 'goldRingSpin' || a.animationName === 'goldSpark') n++;
          });
          return n;
        })(),
        bars: document.querySelectorAll('.bar-fill').length,
        growBars: document.querySelectorAll('.bar-fill.grow').length,
        shimmer: !!document.querySelector('.bar-fill'),
        numbers: {
          percent: document.getElementById('summaryPercent').textContent,
          earned: document.getElementById('earnedCredits').textContent,
          gpa: document.getElementById('gpaValue').textContent
        }
      };
    })())`)).value);

    ok('页面有正在运行的 CSS 动画', anim.animationCount > 0, `count=${anim.animationCount}`);
    ok('完成度环已去掉', anim.hasRing === false);
    ok('完成度改为液面球', anim.hasPercent === true);
    ok('液面仍在', anim.liquid === true);
    ok('液面水位已按完成度定位（不是停在 0）',
      anim.liquidTransform && anim.liquidTransform !== 'none' && /matrix/.test(anim.liquidTransform),
      anim.liquidTransform);
    ok('液面有两条水波', anim.liquidWaves === 2, `waves=${anim.liquidWaves}`);
    ok('水波在循环流动', anim.liquidWaveAnims >= 2, `liquidWave=${anim.liquidWaveAnims}`);
    ok('90 分以上的课程已打标', anim.goldCount > 0, `gold=${anim.goldCount}`);
    ok('90 分以上的课程有金色光环', anim.goldRing === anim.goldCount, `ring=${anim.goldRing}/${anim.goldCount}`);
    ok('90 分以上的课程有星点', anim.goldSpark === anim.goldCount, `spark=${anim.goldSpark}/${anim.goldCount}`);
    ok('金色特效在运行', anim.goldAnims > 0, `goldAnims=${anim.goldAnims}`);
    // 模块进度条都带生长动画；「课程组要求」那条是 0% 占位条，不参与生长
    ok('模块进度条带生长动画类', anim.growBars > 0 && anim.growBars >= anim.bars - 1,
      `grow=${anim.growBars} / bars=${anim.bars}`);
    ok('完成度数字已落到最终值', /^\d+%$/.test(anim.numbers.percent), anim.numbers.percent);
    ok('已修学分已落到最终值', /^\d+(\.\d+)?$/.test(anim.numbers.earned), anim.numbers.earned);

    // 数字滚动：刚切到另一个学生时，应能看到中间态（在 480ms 内采样）
    await page.evaluate(`window.__javis.loginDemo('demo_freshman')`);
    await sleep(140);
    const mid = (await page.evaluate("document.getElementById('summaryPercent').textContent")).value;
    await sleep(1200);
    const end = (await page.evaluate("document.getElementById('summaryPercent').textContent")).value;
    ok('切换学生时完成度是滚动过渡（中途值 ≠ 最终值）',
      mid !== end, `mid=${mid} end=${end}`);
    eq('滚动结束后落到正确值', end, '0%');

    // 减少动态效果：模拟后动画应被压到瞬时（不能有循环动画），但最终值仍正确
    await page.ws.call('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await page.evaluate(`window.__javis.loginDemo('demo_junior')`);
    await sleep(900);
    const reduced = JSON.parse((await page.evaluate(`JSON.stringify((function(){
      var list = document.getAnimations ? document.getAnimations() : [];
      // 只统计"还在持续循环"的动画：减少动态效果后应当一个都没有
      var loops = list.filter(function(a){
        try { return a.effect.getTiming().iterations === Infinity; } catch(e){ return false; }
      });
      // 有限动画的时长也应被压到 ~0
      var slow = list.filter(function(a){
        try {
          var t = a.effect.getTiming();
          return t.duration > 5 && Number.isFinite(t.iterations);
        } catch(e){ return false; }
      });
      return {
        count: list.length,
        loops: loops.length,
        slow: slow.length,
        percent: document.getElementById('summaryPercent').textContent,
        earned: document.getElementById('earnedCredits').textContent
      };
    })())`)).value);
    ok('系统要求减少动态效果时没有循环动画', reduced.loops === 0, `loops=${reduced.loops} total=${reduced.count}`);
    ok('有限动画的时长也被压到瞬时', reduced.slow === 0, `slow=${reduced.slow}`);
    ok('但最终数值仍然正确', /^\d+%$/.test(reduced.percent) && Number(reduced.earned) > 0,
      JSON.stringify(reduced));

    page.close();
  } catch (e) {
    fail++;
    failures.push('浏览器阶段异常：' + e.message);
    console.error(e);
  } finally {
    try { chrome.kill(); } catch {}
    try { server.kill(); } catch {}
    await sleep(300);
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  }

  console.log('\n' + '='.repeat(48));
  console.log(`通过 ${pass} / 失败 ${fail}`);
  if (fail) {
    console.log('\n失败项:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('全部通过 ✓');
  process.exit(0);
})();
