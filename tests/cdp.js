/**
 * 测试用 CDP（Chrome DevTools Protocol）客户端
 *
 * 为什么要自己写：本项目**零依赖**（没有 ws / puppeteer），
 * 所以直接拿 TCP socket 讲 WebSocket 协议。原来这段代码在 island.js 里，
 * 现在抽出来供多个测试共用，避免每个脚本各抄一份。
 *
 * 只实现测试需要的最小集合：连接、发命令、收事件、关连接。
 * 不做分片、不做压缩、不做 ping/pong —— 服务端在本地，用不到。
 */

const net = require('net');
const crypto = require('crypto');

/**
 * 连接一个 CDP 的 WebSocket 端点。
 * @param {string} wsUrl 形如 ws://127.0.0.1:9222/devtools/page/XXXX
 * @returns {Promise<{send:Function, onMessage:Function, close:Function, call:Function}>}
 */
function wsConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const u = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(Number(u.port), u.hostname, () => {
      sock.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\n` +
          `Upgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      );
    });

    let hs = false;
    let buf = Buffer.alloc(0);
    const handlers = new Set();
    let seq = 0;
    const pending = new Map();

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!hs) {
        const i = buf.indexOf('\r\n\r\n');
        if (i === -1) return;
        if (!/101/.test(buf.subarray(0, i).toString('latin1').split('\r\n')[0])) {
          return reject(new Error('WebSocket 握手失败'));
        }
        hs = true;
        buf = buf.subarray(i + 4);
        resolve({ send, onMessage, close, call });
      }
      // 逐帧解析：只处理文本帧（0x81），够用
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + len) return;
        const p = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        const t = p.toString('utf-8');
        if (!t) continue;
        // 把带 id 的响应交给等待者，其余广播给事件监听
        let handled = false;
        try {
          const msg = JSON.parse(t);
          if (msg.id && pending.has(msg.id)) {
            pending.get(msg.id)(msg);
            pending.delete(msg.id);
            handled = true;
          }
        } catch { /* 非 JSON：当普通消息广播 */ }
        if (!handled) handlers.forEach((h) => h(t));
      }
    });
    sock.on('error', reject);

    function send(obj) {
      const d = Buffer.from(JSON.stringify(obj), 'utf-8');
      const len = d.length;
      let h;
      if (len < 126) h = Buffer.from([0x81, 0x80 | len]);
      else if (len < 65536) {
        h = Buffer.alloc(4);
        h[0] = 0x81;
        h[1] = 0xfe;
        h.writeUInt16BE(len, 2);
      } else {
        h = Buffer.alloc(10);
        h[0] = 0x81;
        h[1] = 0xff;
        h.writeBigUInt64BE(BigInt(len), 2);
      }
      const m = crypto.randomBytes(4);
      const out = Buffer.alloc(len);
      for (let i = 0; i < len; i++) out[i] = d[i] ^ m[i % 4];
      sock.write(Buffer.concat([h, m, out]));
    }

    /** 发命令并等其响应（比手工配 id 更省事） */
    function call(method, params = {}) {
      return new Promise((res) => {
        const id = ++seq;
        pending.set(id, res);
        send({ id, method, params });
      });
    }

    function onMessage(fn) {
      handlers.add(fn);
    }

    function close() {
      try { sock.destroy(); } catch { /* ignore */ }
    }
  });
}

/**
 * 极简 CDP 页面会话：连上后可直接 evaluate / click。
 * @param {string} pageWsUrl
 */
async function connectPage(pageWsUrl) {
  const ws = await wsConnect(pageWsUrl);
  await ws.call('Page.enable');
  await ws.call('Runtime.enable');

  /** 在页面里求值；出错时返回 { error } */
  async function evaluate(expression) {
    const r = await ws.call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.result && r.result.exceptionDetails) {
      return { error: r.result.exceptionDetails.text || 'evaluate 异常' };
    }
    return { value: r.result && r.result.result ? r.result.result.value : undefined };
  }

  /** 等某个表达式变为真值（返回其值），超时返回 null */
  async function waitFor(expression, timeoutMs = 15000, intervalMs = 250) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const r = await evaluate(expression);
      if (r.value) return r.value;
      await new Promise((res) => setTimeout(res, intervalMs));
    }
    return null;
  }

  return { ws, evaluate, waitFor, close: () => ws.close() };
}

/** 找浏览器里第一个 page 目标的 ws 地址（轮询直到超时） */
async function findPageTarget(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await r.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* 还没起来 */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  return null;
}

module.exports = { wsConnect, connectPage, findPageTarget };
