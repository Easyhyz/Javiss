/**
 * 一键运行全部测试
 * 用法: node tests/run-all.js
 */
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const net = require('net');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8787;

/**
 * 自动探测可用浏览器（Chrome → Edge）。
 * 原来这里写死 'C:/Program Files/Google/Chrome/Application/chrome.exe'，
 * 在只有 Edge 的机器上会导致渲染测试被静默跳过。
 */
function findBrowser() {
  const candidates = [
    process.env.JAVIS_BROWSER,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}
const chrome = findBrowser();
/** tests/ui.js 与 tests/overlap-check.js 内部仍写死 Chrome 路径，单独保留判定 */
const CHROME_LEGACY = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

function runNode(args) {
  return spawnSync(process.execPath, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env },
  });
}

function waitPort(port, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const start = Date.now();
    (function attempt() {
      const s = net.connect(port, '127.0.0.1');
      s.on('connect', () => { s.destroy(); resolve(true); });
      s.on('error', () => {
        s.destroy();
        if (Date.now() - start > timeoutMs) return resolve(false);
        setTimeout(attempt, 250);
      });
    })();
  });
}

async function main() {
  console.log('='.repeat(60));
  console.log('Javis 培养计划知识图谱 · 完整测试');
  console.log('='.repeat(60));

  // 1. 抽取流水线
  console.log('\n▶ [A] 抽取流水线（PDF → 校验 → JSON）\n');
  const extract = runNode([path.join(ROOT, 'packages/kg-extract/src/run.js')]);
  if (extract.status !== 0) {
    console.error('抽取流水线失败');
    process.exit(1);
  }

  // 2. 单元测试
  console.log('\n▶ [B] 单元测试\n');
  const unit = runNode([path.join(ROOT, 'tests/unit.js')]);
  if (unit.status !== 0) {
    console.error('\n单元测试失败');
    process.exit(1);
  }

  // 2.5 选课计划单元测试（规则引擎 + 存储层，无需服务）
  console.log('\n▶ [B2] 选课计划单元测试\n');
  const planUnit = runNode([path.join(ROOT, 'tests/plan-unit.js')]);
  if (planUnit.status !== 0) {
    console.error('\n选课计划单元测试失败');
    process.exit(1);
  }

  // 3. 启动服务
  //    选课计划写到临时文件：测试会反复建/删计划，
  //    绝不能动用户真实的选择（infra/seed/mock/plans.json）。
  console.log('\n▶ [C] 启动服务\n');
  const testPlansPath = path.join(os.tmpdir(), `javiss-plans-runall-${process.pid}.json`);
  try { fs.unlinkSync(testPlansPath); } catch {}
  const server = spawn(process.execPath, [path.join(ROOT, 'apps/api/src/server.js')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, JAVIS_PLANS_PATH: testPlansPath },
  });

  const up = await waitPort(PORT);
  if (!up) {
    console.error('服务启动超时');
    server.kill();
    process.exit(1);
  }

  try {
    // 4. API 端到端
    console.log('\n▶ [D] API 端到端测试\n');
    const e2e = runNode([path.join(ROOT, 'tests/e2e.js'), `http://127.0.0.1:${PORT}`]);
    if (e2e.status !== 0) {
      console.error('\nAPI 测试失败');
      process.exitCode = 1;
    }

    // 5. 前端渲染（需要 Chrome，缺失时跳过而非失败）
    //    注意：ui.js 内部自己写死了 Chrome 路径，所以这里仍按 Chrome 判定，
    //    不能换成 Edge —— 否则会在只有 Edge 的机器上把"跳过"变成"失败"。
    console.log('\n▶ [E] 前端渲染与交互测试\n');
    if (fs.existsSync(CHROME_LEGACY)) {
      const ui = runNode([path.join(ROOT, 'tests/ui.js'), `http://127.0.0.1:${PORT}`]);
      if (ui.status !== 0) {
        console.error('\n前端测试失败');
        process.exitCode = 1;
      }
    } else {
      console.log('  跳过：未找到 Chrome（tests/ui.js 仍写死 Chrome 路径）');
    }

    // 6. 布局重叠检测（纯数据层，无需浏览器）
    console.log('\n▶ [F] 布局重叠检测\n');
    const diag = runNode([path.join(ROOT, 'tests/layout-diagnose.js')]);
    if (diag.status !== 0) {
      console.error('\n布局检测失败');
      process.exitCode = 1;
    }

    // 7. 真实渲染重叠检测（需要 Chrome，同上）
    if (fs.existsSync(CHROME_LEGACY)) {
      console.log('\n▶ [G] 真实渲染重叠检测\n');
      const ov = runNode([path.join(ROOT, 'tests/overlap-check.js'), `http://127.0.0.1:${PORT}`]);
      if (ov.status !== 0) {
        console.error('\n渲染重叠检测失败');
        process.exitCode = 1;
      }
    }

    // 8. 日历 / 天气 / 备忘录（纯数据层，无需浏览器）
    console.log('\n▶ [H] 日历 · 天气 · 备忘录\n');
    const calendar = runNode([path.join(ROOT, 'tests/calendar.js')]);
    if (calendar.status !== 0) {
      console.error('\n日历/天气/备忘测试失败');
      process.exitCode = 1;
    }

    // 8.5 校历 + 课表（内含 /api/day 与 /api/calendar 的端到端，自带独立端口）
    console.log('\n▶ [K] 校历 · 课表\n');
    const school = runNode([path.join(ROOT, 'tests/school.js')]);
    if (school.status !== 0) {
      console.error('\n校历/课表测试失败');
      process.exitCode = 1;
    }

    // 8.6 选课计划真实渲染（同心圆 / 预选 / 方向互斥）
    //     必须用独立的数据文件，避免测试打乱用户真实的选课计划
    if (fs.existsSync(CHROME_LEGACY)) {
      console.log('\n▶ [L] 选课计划渲染验证\n');
      const planUi = runNode([path.join(ROOT, 'tests/plan-ui.js'), `http://127.0.0.1:${PORT}`]);
      if (planUi.status !== 0) {
        console.error('\n选课计划渲染测试失败');
        process.exitCode = 1;
      }
    } else {
      console.log('  跳过：未找到 Chrome');
      process.exitCode = 1;
    }

    // 8.7 选修课分类同心圆 + 成绩换算（同类同色 / 异类异色 / 图例筛选）
    if (fs.existsSync(CHROME_LEGACY)) {
      console.log('\n▶ [M] 选修分类同心圆验证\n');
      const catUi = runNode([path.join(ROOT, 'tests/elective-cat.js'), `http://127.0.0.1:${PORT}`]);
      if (catUi.status !== 0) {
        console.error('\n选修分类渲染测试失败');
        process.exitCode = 1;
      }
    } else {
      console.log('  跳过：未找到 Chrome');
      process.exitCode = 1;
    }

    // 8.8 图谱左键拖动（平移 + 不误触发点击）
    if (fs.existsSync(CHROME_LEGACY)) {
      console.log('\n▶ [N] 图谱左键拖动验证\n');
      const dragUi = runNode([path.join(ROOT, 'tests/drag.js'), `http://127.0.0.1:${PORT}`]);
      if (dragUi.status !== 0) {
        console.error('\n图谱拖动测试失败');
        process.exitCode = 1;
      }
    } else {
      console.log('  跳过：未找到 Chrome');
      process.exitCode = 1;
    }

    // 8.9 画布缩放（按钮 + Ctrl+滚轮）
    if (fs.existsSync(CHROME_LEGACY)) {
      console.log('\n▶ [O] 画布缩放验证\n');
      const zoomUi = runNode([path.join(ROOT, 'tests/zoom.js'), `http://127.0.0.1:${PORT}`]);
      if (zoomUi.status !== 0) {
        console.error('\n画布缩放测试失败');
        process.exitCode = 1;
      }
    } else {
      console.log('  跳过：未找到 Chrome');
      process.exitCode = 1;
    }

    // 9. 灵动岛真实渲染（自动探测 Chrome → Edge，本机只有 Edge也能跑）
    const islandBrowser = findBrowser();
    if (islandBrowser) {
      console.log('\n▶ [I] 灵动岛渲染验证\n');
      const island = runNode([path.join(ROOT, 'tests/island.js'), `http://127.0.0.1:${PORT}`]);
      if (island.status !== 0) {
        console.error('\n灵动岛渲染测试失败');
        process.exitCode = 1;
      }

      // 10. 跨年/跨月回归。
      // 该测试自带独立服务 + Open-Meteo stub + 仅测试用的 Date 垫片，
      // 不占用上面的 PORT，因此与 [I] 无冲突。
      console.log('\n▶ [J] 跨年 / 跨月回归\n');
      const xy = runNode([path.join(ROOT, 'tests/crossyear.js')]);
      if (xy.status !== 0) {
        console.error('\n跨年回归测试失败');
        process.exitCode = 1;
      }
    } else {
      // 这里刻意不用"跳过就不算失败"：浏览器缺失意味着渲染层没有任何验证，
      // 必须让整体结果反映出来，否则会得到"全部通过"的假象。
      console.log('  ✗ 未找到 Chrome / Edge：灵动岛渲染与跨年回归未经真实浏览器验证');
      process.exitCode = 1;
    }
  } finally {
    server.kill();
    // 清理测试用的计划数据
    try { fs.unlinkSync(testPlansPath); } catch {}
  }

  console.log('\n' + '='.repeat(60));
  if (process.exitCode) {
    console.log('测试存在失败项');
  } else {
    console.log('全部测试通过 ✓');
  }
  console.log('='.repeat(60));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
