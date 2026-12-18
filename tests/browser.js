/**
 * 测试用浏览器探测（Chrome → Edge → 其它 Chromium）
 *
 * 为什么抽成公共模块：
 *   原先 8 个测试脚本各自写死 'C:/Program Files/Google/Chrome/Application/chrome.exe'，
 *   在只有 Edge 的机器上直接"浏览器未就绪"退出，而 run-all.js 又把这些脚本
 *   一律当失败或静默跳过 —— 结果明明是环境问题，看起来却像代码坏了。
 *   本项目的既定目标是"任何一台电脑都能当服务器"（环境通用），
 *   所以浏览器探测也必须通用：能找到哪个就用哪个。
 *
 * 顺序：环境变量 JAVIS_BROWSER 优先（便于指定非标准安装位置），
 *       然后 Chrome、Edge 的常见安装路径，最后退回 PATH 上的命令名。
 * 全是 Chromium 内核，CDP 协议一致，测试脚本无需区分。
 */

const fs = require('fs');
const path = require('path');

/** 常见安装路径（按优先级） */
function candidates() {
  const la = process.env.LOCALAPPDATA || '';
  const pf = process.env.ProgramFiles || 'C:/Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)';
  return [
    process.env.JAVIS_BROWSER,
    `${pf}/Google/Chrome/Application/chrome.exe`,
    `${pf86}/Google/Chrome/Application/chrome.exe`,
    la && path.join(la, 'Google/Chrome/Application/chrome.exe'),
    `${pf}/Microsoft/Edge/Application/msedge.exe`,
    `${pf86}/Microsoft/Edge/Application/msedge.exe`,
    la && path.join(la, 'Microsoft/Edge/Application/msedge.exe'),
    // 非 Windows（macOS / Linux）：给常见路径与命令名，保证跨平台可用
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    'chrome',
    'msedge',
    'chromium',
  ].filter(Boolean);
}

/** 在 PATH 里查找一个命令名，返回其绝对路径或 null */
function findOnPath(cmd) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  for (const d of dirs) {
    for (const ext of exts) {
      const full = path.join(d, cmd + (process.platform === 'win32' ? ext.toLowerCase() : ''));
      try { if (fs.existsSync(full)) return full; } catch { /* ignore */ }
    }
  }
  return null;
}

/** 找一个可用的浏览器可执行文件；找不到返回 null */
function findBrowser() {
  for (const c of candidates()) {
    // 绝对路径：必须真实存在
    if (/^([A-Za-z]:[\\/]|\/)/.test(c)) {
      try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
      continue;
    }
    // 命令名：真去 PATH 里找，避免"以为找到了、spawn 时 ENOENT"
    const found = findOnPath(c);
    if (found) return found;
  }
  return null;
}

/**
 * 取浏览器；找不到就打印清晰原因并退出。
 * 用 spawn 的错误而不是默默失败，避免"测试通过了"的假象。
 * @param {string} [who] 调用方名字，用于错误提示
 */
function requireBrowser(who) {
  const b = findBrowser();
  if (!b) {
    console.error(
      `\n[${who || 'test'}] 未找到可用的浏览器（Chrome / Edge / Chromium）。\n` +
        '  这是环境问题，不是代码问题。三种解决办法：\n' +
        '    1) 安装 Chrome 或 Edge；\n' +
        '    2) 用 JAVIS_BROWSER 指定浏览器完整路径，例如\n' +
        '       set JAVIS_BROWSER=D:\\Edge\\msedge.exe\n' +
        '    3) 跳过渲染类测试（其余测试仍会照常运行）。\n'
    );
    process.exit(2);
  }
  return b;
}

module.exports = { findBrowser, requireBrowser, candidates };
