/**
 * LAN —— 局域网访问支持
 *
 * 需求：程序以网页方式运行，任何一台电脑都能当服务器（环境通用），
 *       同一 ZstuWlan 下的其它终端用浏览器即可访问。
 *
 * 关键点：
 *   1. ★ 必须监听 0.0.0.0 而不是 127.0.0.1。绑 127.0.0.1 只有本机能连，
 *      局域网其它设备连不上（这是最常见的"打不开"原因）。
 *   2. ★ 要给用户打印出**真实可用的局域网地址**。用户不知道自己的 IP，
 *      只告诉他 localhost 等于没说。
 *   3. 环境通用：不依赖任何外部命令（不用 ipconfig / ifconfig），
 *      只用 Node 内置 os.networkInterfaces()，Windows/macOS/Linux 一致。
 *   4. 排除虚拟网卡（VMware/Hyper-V/VirtualBox/Docker/WSL）——
 *      它们也有 IPv4 地址，但别的设备连不上，列出来只会误导。
 */

const os = require('os');

/** 常见虚拟网卡关键字：这些地址对局域网内其它设备不可达 */
const VIRTUAL_HINTS = [
  'vmware', 'virtualbox', 'hyper-v', 'vethernet', 'docker', 'wsl',
  'loopback', 'tap', 'tun', 'zerotier', 'tailscale', 'radmin', 'npcap',
  'bluetooth', 'vpn', 'android', 'usb',
];

/** 判断一个网卡名是否像虚拟网卡 */
function looksVirtual(name) {
  const n = String(name || '').toLowerCase();
  return VIRTUAL_HINTS.some((h) => n.includes(h));
}

/** 私有网段判断（局域网地址基本都在这几段里） */
function isPrivateV4(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return false;
  if (p[0] === 10) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  // 169.254.x.x 是"没拿到 DHCP"的自动地址，连不通，不算可用
  return false;
}

/**
 * 列出本机可用的局域网 IPv4 地址。
 * 返回按"可信度"排序：先私有网段、非虚拟网卡、名字像 WLAN/以太网的。
 * @returns {Array<{address:string, iface:string, virtual:boolean, private:boolean}>}
 */
function listAddresses() {
  const out = [];
  let ifaces;
  try { ifaces = os.networkInterfaces(); } catch { return out; }

  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const info of list || []) {
      // Node 18+ 用 family === 4（字符串）或 4（旧版数字），两者都兼容
      const isV4 = info.family === 'IPv4' || info.family === 4;
      if (!isV4 || info.internal) continue;
      out.push({
        address: info.address,
        iface: name,
        virtual: looksVirtual(name),
        private: isPrivateV4(info.address),
      });
    }
  }

  const score = (a) => (a.virtual ? 100 : 0) + (a.private ? 0 : 10);
  out.sort((a, b) => score(a) - score(b));
  return out;
}

/** 挑一个最可能连得通的地址（没有则 null） */
function primaryAddress() {
  const list = listAddresses().filter((a) => !a.virtual && a.private);
  return list.length ? list[0].address : null;
}

/** 监听地址：可用 JAVIS_HOST 覆盖（如只想本机跑就设 127.0.0.1） */
function listenHost() {
  return process.env.JAVIS_HOST || '0.0.0.0';
}

/** 是否只允许本机访问 */
function isLocalOnly() {
  const h = listenHost();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

/**
 * 生成给用户看的访问地址清单。
 * @param {number} port
 * @param {string} [buildId]
 * @returns {{local:string, lan:string[], host:string, localOnly:boolean}}
 */
function accessUrls(port, buildId) {
  const suffix = buildId ? `/?v=${buildId}` : '/';
  const lan = listAddresses()
    .filter((a) => !a.virtual)
    .map((a) => `http://${a.address}:${port}${suffix}`);
  return {
    local: `http://127.0.0.1:${port}${suffix}`,
    lan,
    host: listenHost(),
    localOnly: isLocalOnly(),
  };
}

module.exports = {
  listAddresses,
  primaryAddress,
  listenHost,
  isLocalOnly,
  accessUrls,
  looksVirtual,
  isPrivateV4,
};
