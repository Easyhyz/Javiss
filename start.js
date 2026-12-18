#!/usr/bin/env node
/**
 * 一键启动脚本
 *
 *   node start.js              启动服务并自动打开浏览器
 *   node start.js --port 9000  指定端口
 *   node start.js --no-open    不自动打开浏览器
 *   node start.js --check      只做环境与数据检查，不启动服务
 *
 * 设计要点：
 *  - 零依赖，只用 Node 标准库
 *  - 端口被占用时自动顺延，而不是直接报错退出
 *  - 数据缺失时自动跑一遍抽取流水线
 *  - 数据校验不通过时拒绝启动（防止带着坏数据跑起来）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const ROOT = __dirname;
const DEFAULT_PORT = 8787;
const MIN_NODE_MAJOR = 18;

// ---------- 命令行参数 ----------
function parseArgs(argv) {
  const opts = { port: DEFAULT_PORT, open: true, check: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-open') opts.open = false;
    else if (a === '--check') opts.check = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a.startsWith('--port=')) opts.port = parseInt(a.split('=')[1], 10);
    else if (a === '--port') opts.port = parseInt(argv[++i], 10);
  }
  if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) {
    opts.port = DEFAULT_PORT;
  }
  return opts;
}

// ---------- 输出工具 ----------
const SAY = {
  title: (s) => console.log(`\n${s}`),
  ok: (s) => console.log(`  [OK]   ${s}`),
  warn: (s) => console.log(`  [警告] ${s}`),
  err: (s) => console.log(`  [错误] ${s}`),
  info: (s) => console.log(`         ${s}`),
};

// ---------- 1. 环境检查 ----------
function checkNode() {
  const major = parseInt(process.versions.node.split('.')[0], 10);
  if (major < MIN_NODE_MAJOR) {
    SAY.err(`Node.js 版本过低：当前 v${process.versions.node}，需要 v${MIN_NODE_MAJOR} 以上`);
    SAY.info('请前往 https://nodejs.org 下载 LTS 版本');
    process.exit(1);
  }
  SAY.ok(`Node.js v${process.versions.node}`);
  return major;
}

// ---------- 2. 数据准备 ----------
const PLAN_FILE = path.join(ROOT, 'infra/seed/plan/zstu-2024-0809/extracted.fixed.json');
const PDF_FILE = path.join(ROOT, 'data/培养计划/2024智能科学与技术.pdf');

function ensureData() {
  if (fs.existsSync(PLAN_FILE)) {
    SAY.ok('图谱数据已就绪');
    return loadAndValidate();
  }

  SAY.warn('未找到图谱数据，正在从 PDF 自动生成…');
  if (!fs.existsSync(PDF_FILE)) {
    SAY.err(`源文件不存在：${PDF_FILE}`);
    SAY.info('请把培养计划 PDF 放到 data/培养计划/ 目录下');
    process.exit(1);
  }

  const r = spawnSyncNode([path.join(ROOT, 'packages/kg-extract/src/run.js')]);
  if (r) {
    SAY.err('自动生成失败，请手动运行：node packages/kg-extract/src/run.js');
    process.exit(1);
  }
  return loadAndValidate();
}

function loadAndValidate() {
  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf-8'));
  } catch (e) {
    SAY.err(`图谱数据无法解析：${e.message}`);
    process.exit(1);
  }

  const v = plan.validation || {};
  const report = v.report || [];

  if (!v.ok) {
    SAY.err('数据校验未通过，拒绝启动：');
    (v.errors || []).forEach((e) => SAY.info('- ' + e));
    SAY.info('');
    SAY.info('这通常意味着 PDF 结构变化导致解析出错。');
    SAY.info('修复方式：检查 packages/kg-extract/src/parse-plan.js 后重新运行抽取。');
    process.exit(1);
  }

  SAY.ok(`数据校验通过（${plan.stats.courseCount} 门课程 / ${plan.stats.nodeCount} 节点）`);

  // 逐模块打印守恒结果，让使用者一眼看到"数据是对的"
  for (const r of report) {
    const mark = r.ok ? '✓' : '✗';
    console.log(`         ${mark} ${r.module}: ${r.actual} / ${r.expected} 学分`);
  }
  return plan;
}

function spawnSyncNode(args) {
  try {
    execFileSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
    return null;
  } catch (e) {
    return e;
  }
}

// ---------- 3. 端口选择 ----------
function portAvailable(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
}

/**
 * 探测目标端口上是不是一个"正在运行的 Javis 旧实例"。
 *
 * 为什么需要这个判断：
 *   如果用户之前开过一个 start.bat，服务还在跑，那么再次启动时
 *   端口被占用。旧版逻辑会静默顺延到 8788，用户却仍然停留在
 *   旧标签页（8787），看到的是旧代码渲染的页面 ——
 *   这会让人以为"改了代码但没生效"。
 *   所以这里要明确识别并提示，而不是悄悄换端口。
 */
async function probeExistingInstance(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: 1200 },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            const json = JSON.parse(data);
            resolve(json && json.ok ? json : null);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

/** 找出监听指定端口的进程 PID（仅在确认是本项目旧实例后才用于停止它） */
function listListeningPids(port) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf-8' });
      return out
        .split(/\r?\n/)
        .filter((l) => l.includes(`:${port}`) && /LISTENING/i.test(l))
        .map((l) => Number(l.trim().split(/\s+/).pop()))
        .filter((n) => Number.isInteger(n) && n > 0);
    }
    const out = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf-8',
    });
    return out.split(/\s+/).filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

function stopPids(pids) {
  for (const pid of pids) {
    try {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
      } else {
        process.kill(pid, 'SIGTERM');
      }
    } catch {
      /* 进程已退出或无权，忽略 */
    }
  }
}

async function pickPort(start) {
  // 先看目标端口是不是我们自己的旧实例
  if (!(await portAvailable(start))) {
    const existing = await probeExistingInstance(start);
    if (existing) {
      SAY.warn(`端口 ${start} 已被一个正在运行的旧实例占用`);
      SAY.info(`该实例加载的计划: ${existing.plan || '(未知)'}`);
      SAY.info('这会导致页面继续显示旧代码 —— 正在自动停止旧实例…');

      const pids = listListeningPids(start);
      if (pids.length) {
        stopPids(pids);
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 200));
          if (await portAvailable(start)) {
            SAY.ok('旧实例已停止，继续启动新版本');
            return start;
          }
        }
      }

      console.log('');
      console.log('  无法自动停止旧实例（可能权限不足）。请手动处理：');
      console.log('    1) 关闭之前运行 start.bat 的那个黑色窗口');
      console.log('    2) 或改用其他端口：node start.js --port ' + (start + 1));
      console.log('');
      console.log('  注意：直接刷新浏览器不会加载到新代码，必须重启服务。');
      console.log('');
      process.exit(1);
    }
    // 端口被别的程序占用，顺延即可
    for (let p = start + 1; p < start + 30; p++) {
      if (await portAvailable(p)) {
        SAY.info(`端口 ${start} 被其它程序占用，改用 ${p}`);
        return p;
      }
    }
    SAY.err(`从 ${start} 起连续 30 个端口都被占用`);
    process.exit(1);
  }
  return start;
}

// ---------- 4. 打开浏览器 ----------
function openBrowser(url) {
  const platform = process.platform;
  try {
    if (platform === 'win32') {
      // start 是 cmd 内建命令，必须经 cmd 调用
      spawn('cmd', ['/c', 'start', '""', url], { stdio: 'ignore', detached: true }).unref();
    } else if (platform === 'darwin') {
      spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
    } else {
      spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    }
    return true;
  } catch {
    return false;
  }
}

// ---------- 5. 主流程 ----------
async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help) {
    console.log(`
贾维·思 · 培养计划知识图谱

用法:
  node start.js                启动并打开浏览器
  node start.js --port 9000    指定端口
  node start.js --no-open      只启动服务，不打开浏览器
  node start.js --check        只检查环境与数据
  node start.js --help         显示本帮助

停止: 按 Ctrl+C
`);
    return;
  }

  console.log('='.repeat(52));
  console.log('  贾维·思 · 培养计划知识图谱');
  console.log('='.repeat(52));

  SAY.title('[1/3] 检查运行环境');
  checkNode();

  SAY.title('[2/3] 准备图谱数据');
  const plan = ensureData();

  if (opts.check) {
    SAY.title('[3/3] 检查完成');
    SAY.ok('一切正常，可以执行 node start.js 启动');
    return;
  }

  SAY.title('[3/3] 启动服务');
  const port = await pickPort(opts.port);
  const url = `http://127.0.0.1:${port}`;

  // 通过环境变量把端口传给服务
  process.env.PORT = String(port);
  const { server } = require(path.join(ROOT, 'apps/api/src/server.js'));

  // ★ 监听 0.0.0.0（而不是 127.0.0.1）：
  //   需求是"局域网内其它终端也能访问"，绑回环地址只有本机连得上。
  //   只想本机用就设 JAVIS_HOST=127.0.0.1。
  const lan = require(path.join(ROOT, 'packages/providers/src/lan.js'));
  const host = lan.listenHost();

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  SAY.ok('服务已启动');

  // 局域网地址要在启动之后取，避免把"还没监听的地址"报给用户
  const urls = lan.accessUrls(port);
  const opened = opts.open ? openBrowser(url) : false;
  console.log('');
  console.log('  ' + '-'.repeat(46));
  console.log(`   本机访问:  ${url}`);
  console.log(`   培养计划:  ${plan.majorName} ${plan.grade} 级`);
  console.log(`   图谱规模:  ${plan.stats.nodeCount} 节点 / ${plan.stats.edgeCount} 边`);
  if (urls.localOnly) {
    console.log('   ⚠ 当前仅监听本机（JAVIS_HOST=127.0.0.1），局域网其它设备无法访问');
  } else if (urls.lan.length) {
    console.log('   局域网访问（同一 WiFi/ZstuWlan 下的其它设备用这些地址）:');
    for (const u of urls.lan) console.log(`     ${u}`);
  } else {
    console.log('   ⚠ 没检测到可用的局域网地址，请确认已连接 WiFi 或网线');
  }
  console.log('  ' + '-'.repeat(46));
  console.log('');
  if (opts.open && opened) {
    console.log('  已尝试打开浏览器。若未自动打开，请手动访问上面的地址。');
  }
  console.log('  按 Ctrl+C 停止服务');
  console.log('');

  // 优雅退出
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    console.log('\n正在停止服务…');
    server.close(() => {
      console.log('已停止。');
      process.exit(0);
    });
    // 兜底：3 秒内未关闭则强制退出
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  SAY.err(e.message);
  process.exit(1);
});
