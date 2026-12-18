/**
 * HTTP 工具 —— server.js 与各路由模块共用
 *
 * 单独抽出来是为了避免"路由模块 require server、server 又 require 路由"的循环依赖。
 */

const { parseCookies } = require('../../../packages/providers/src/session-store');

/** 发 JSON 响应 */
function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    ...headers,
  });
  res.end(data);
}

/** 发错误响应 */
function sendError(res, status, message, extra = {}) {
  sendJson(res, status, { error: message, ...extra });
}

/**
 * 读取请求体并解析 JSON。有大小上限，避免超大 body 打满内存。
 * @param {import('http').IncomingMessage} req
 * @param {number} [limitBytes]
 */
function readJsonBody(req, limitBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * 读请求体为文本（转换接口需要接收任意 JSON，可能较大）。
 * 上限默认 8MB：一份院系课表 JSON 通常几十 KB，8MB 足够又不至于打满内存。
 */
function readTextBody(req, limitBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(new Error(`请求体过大（上限 ${Math.round(limitBytes / 1024 / 1024)}MB）`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

/** 客户端 IP（局域网下有 X-Forwarded-For 就用它，否则用 socket 地址） */
function clientIp(req) {
  const xf = req.headers && req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || '';
}

module.exports = { sendJson, sendError, readJsonBody, readTextBody, parseCookies, clientIp };
