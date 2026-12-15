/**
 * 一键运行全部测试
 * 用法: node tests/run-all.js
 */
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const net = require('net');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8787;
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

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

  // 3. 启动服务
  console.log('\n▶ [C] 启动服务\n');
  const server = spawn(process.execPath, [path.join(ROOT, 'apps/api/src/server.js')], {
    cwd: ROOT,
    stdio: 'inherit',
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
    console.log('\n▶ [E] 前端渲染与交互测试\n');
    if (fs.existsSync(chrome)) {
      const ui = runNode([path.join(ROOT, 'tests/ui.js'), `http://127.0.0.1:${PORT}`]);
      if (ui.status !== 0) {
        console.error('\n前端测试失败');
        process.exitCode = 1;
      }
    } else {
      console.log('  跳过：未找到 Chrome');
    }

    // 6. 布局重叠检测（纯数据层，无需浏览器）
    console.log('\n▶ [F] 布局重叠检测\n');
    const diag = runNode([path.join(ROOT, 'tests/layout-diagnose.js')]);
    if (diag.status !== 0) {
      console.error('\n布局检测失败');
      process.exitCode = 1;
    }

    // 7. 真实渲染重叠检测（需要 Chrome）
    if (fs.existsSync(chrome)) {
      console.log('\n▶ [G] 真实渲染重叠检测\n');
      const ov = runNode([path.join(ROOT, 'tests/overlap-check.js'), `http://127.0.0.1:${PORT}`]);
      if (ov.status !== 0) {
        console.error('\n渲染重叠检测失败');
        process.exitCode = 1;
      }
    }
  } finally {
    server.kill();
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
