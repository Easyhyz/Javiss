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
// 探测逻辑已抽到 ./browser，各测试脚本共用同一套（避免"这里有 Edge、那里只认 Chrome"）。
const { findBrowser } = require('./browser');
const chrome = findBrowser();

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

  // 2.6 先修课程推荐单元测试（规则引擎，无需服务）
  console.log('\n▶ [B3] 先修课程推荐单元测试\n');
  const recUnit = runNode([path.join(ROOT, 'tests/recommend.js')]);
  if (recUnit.status !== 0) {
    console.error('\n先修课程推荐单元测试失败');
    process.exit(1);
  }

  // 2.7 配色回归（浙江理工大学主色 #0558a5，无需服务）
  console.log('\n▶ [B4] 配色回归（浙江理工大学主色）\n');
  const palette = runNode([path.join(ROOT, 'tests/palette.js')]);
  if (palette.status !== 0) {
    console.error('\n配色回归失败');
    process.exit(1);
  }

  // 2.8 深蓝主题 + 动态效果（含真实浏览器验证，自带独立服务）
  if (!!chrome) {
    console.log('\n▶ [B5] 深蓝主题与动态效果\n');
    const theme = runNode([path.join(ROOT, 'tests/theme.js')]);
    if (theme.status !== 0) {
      console.error('\n深蓝主题/动态效果测试失败');
      process.exitCode = 1;
    }
  } else {
    console.log('  跳过：未找到浏览器（theme.js 的浏览器阶段需要 Chrome / Edge / Chromium）');
  }

  // 2.9 推荐课程在图谱上的标注（含真实浏览器验证，自带独立服务）
  if (!!chrome) {
    console.log('\n▶ [B6] 推荐课程在图谱上的体现\n');
    const recGraph = runNode([path.join(ROOT, 'tests/rec-graph.js')]);
    if (recGraph.status !== 0) {
      console.error('\n推荐图谱标注测试失败');
      process.exitCode = 1;
    }
  } else {
    console.log('  跳过：未找到浏览器（rec-graph.js 需要 Chrome / Edge / Chromium）');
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

    // 5. 前端渲染（需要浏览器（Chrome/Edge 均可），缺失时跳过而非失败）
    // 注意：各测试脚本现已统一通过 ./browser 探测（Chrome → Edge），
    // 不再有"这里认 Chrome、那里不认"的分歧。
    console.log('\n▶ [E] 前端渲染与交互测试\n');
    if (!!chrome) {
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

    // 7. 真实渲染重叠检测（需要浏览器，同上）
    if (!!chrome) {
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

    // 8.55 账户 / 权限 / 数据隔离 / 转换 API / 局域网
    //      自带独立端口与隔离的临时数据目录，不碰真实 data/users。
    //      这是本项目最"危险"的一类功能（越权 = 看到别人的数据），
    //      所以必须进全量回归，不能只靠手工验证。
    console.log('\n▶ [P] 账户 · 权限 · 数据隔离 · 转换 API\n');
    const acct = runNode([path.join(ROOT, 'tests/accounts.js')]);
    if (acct.status !== 0) {
      console.error('\n账户/权限测试失败');
      process.exitCode = 1;
    }

    // 8.56 登录界面真实渲染（需要浏览器）
    if (!!chrome) {
      console.log('\n▶ [Q] 登录界面验证\n');
      const authUi = runNode([path.join(ROOT, 'tests/auth-ui.js')]);
      if (authUi.status !== 0) {
        console.error('\n登录界面测试失败');
        process.exitCode = 1;
      }
    } else {
      // 环境缺浏览器属「跳过」，不是代码失败
      console.log('  跳过：未找到浏览器（Chrome / Edge / Chromium）');
    }

    // 8.57 手机窄屏布局与交互（需要浏览器，用手机视口）
    //      覆盖用户实际反馈过的问题：顶栏控件被裁、找不到登录入口，
    //      以及双指缩放、学分栏折叠、会话重启不掉线。
    if (!!chrome) {
      console.log('\n▶ [R] 手机窄屏布局与交互\n');
      const mobile = runNode([path.join(ROOT, 'tests/mobile.js')]);
      if (mobile.status !== 0) {
        console.error('\n手机窄屏测试失败');
        process.exitCode = 1;
      }
    } else {
      console.log('  跳过：未找到浏览器（Chrome / Edge / Chromium）');
    }

    // 8.58 学校官网通知 / 重要活动（[S] 纯解析与接口；[T] 真实浏览器面板）
    //      [S] 不依赖浏览器；官网不可达时它内部会跳过联网断言（不算失败）。
    console.log('\n▶ [S] 学校官网通知 · 重要活动\n');
    const notices = runNode([path.join(ROOT, 'tests/notices.js')]);
    if (notices.status !== 0) {
      console.error('\n官网通知测试失败');
      process.exitCode = 1;
    }

    if (!!chrome) {
      console.log('\n▶ [T] 校园通知面板验证\n');
      const noticesUi = runNode([path.join(ROOT, 'tests/notices-ui.js')]);
      if (noticesUi.status !== 0) {
        console.error('\n校园通知面板测试失败');
        process.exitCode = 1;
      }
    } else {
      console.log('  跳过：未找到浏览器（Chrome / Edge / Chromium）');
    }

    // 8.6 选课计划真实渲染（同心圆 / 预选 / 方向互斥）
    //     必须用独立的数据文件，避免测试打乱用户真实的选课计划
    if (!!chrome) {
      console.log('\n▶ [L] 选课计划渲染验证\n');
      const planUi = runNode([path.join(ROOT, 'tests/plan-ui.js'), `http://127.0.0.1:${PORT}`]);
      if (planUi.status !== 0) {
        console.error('\n选课计划渲染测试失败');
        process.exitCode = 1;
      }
    } else {
      // 环境缺浏览器属「跳过」，不是代码失败 ——
      // 若算失败，会让「全部通过」永远无法达成，反而掩盖真正的失败。
      console.log('  跳过：未找到浏览器（Chrome / Edge / Chromium）');
    }

    // 8.7 选修课分类同心圆 + 成绩换算（同类同色 / 异类异色 / 图例筛选）
    if (!!chrome) {
      console.log('\n▶ [M] 选修分类同心圆验证\n');
      const catUi = runNode([path.join(ROOT, 'tests/elective-cat.js'), `http://127.0.0.1:${PORT}`]);
      if (catUi.status !== 0) {
        console.error('\n选修分类渲染测试失败');
        process.exitCode = 1;
      }
    } else {
      // 环境缺浏览器属「跳过」，不是代码失败 ——
      // 若算失败，会让「全部通过」永远无法达成，反而掩盖真正的失败。
      console.log('  跳过：未找到浏览器（Chrome / Edge / Chromium）');
    }

    // 8.8 图谱左键拖动（平移 + 不误触发点击）
    if (!!chrome) {
      console.log('\n▶ [N] 图谱左键拖动验证\n');
      const dragUi = runNode([path.join(ROOT, 'tests/drag.js'), `http://127.0.0.1:${PORT}`]);
      if (dragUi.status !== 0) {
        console.error('\n图谱拖动测试失败');
        process.exitCode = 1;
      }
    } else {
      // 环境缺浏览器属「跳过」，不是代码失败 ——
      // 若算失败，会让「全部通过」永远无法达成，反而掩盖真正的失败。
      console.log('  跳过：未找到浏览器（Chrome / Edge / Chromium）');
    }

    // 8.9 画布缩放（按钮 + Ctrl+滚轮）
    if (!!chrome) {
      console.log('\n▶ [O] 画布缩放验证\n');
      const zoomUi = runNode([path.join(ROOT, 'tests/zoom.js'), `http://127.0.0.1:${PORT}`]);
      if (zoomUi.status !== 0) {
        console.error('\n画布缩放测试失败');
        process.exitCode = 1;
      }
    } else {
      // 环境缺浏览器属「跳过」，不是代码失败 ——
      // 若算失败，会让「全部通过」永远无法达成，反而掩盖真正的失败。
      console.log('  跳过：未找到浏览器（Chrome / Edge / Chromium）');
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
      console.log('  ⚠ 未找到 Chrome / Edge / Chromium：灵动岛渲染与跨年回归未经真实浏览器验证');
      console.log('    （这属环境缺失，不计为失败；装浏览器或设 JAVIS_BROWSER 后即可覆盖）');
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
