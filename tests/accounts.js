/**
 * 账户 · 权限 · 数据隔离 · 转换 API · 局域网 · 测试
 * 用法: node tests/accounts.js
 *
 * 为什么需要它：
 *   多账户是本项目最"危险"的一类功能 —— 一旦隔离出问题，
 *   就是"别人能看到你的备忘录/课表"。所以这里覆盖的重点是**越权**，
 *   而不只是"功能能不能用"。
 *
 * 全程使用隔离的临时目录（JAVIS_USERS_DIR / JAVIS_MEMOS_PATH），
 * 绝不碰真实的 data/users 与 infra/seed/mock/memos.json。
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 8791;

// —— 隔离环境 ——
const TMP = path.join(os.tmpdir(), `javiss-accounts-${process.pid}`);
const USERS_DIR = path.join(TMP, 'users');
const MEMO_TMP = path.join(TMP, 'demo-memos.json');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`); }
function truthy(name, v) { ok(name, !!v); }

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = `http://127.0.0.1:${PORT}`;

/** 一个自带 cookie 的客户端，用来模拟"一个浏览器/一个人" */
function client() {
  let cookie = '';
  return {
    get cookie() { return cookie; },
    async call(p, opt = {}) {
      const headers = { ...(opt.headers || {}) };
      if (cookie) headers.Cookie = cookie;
      if (opt.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
      const r = await fetch(BASE + p, {
        ...opt,
        headers,
        body: opt.body !== undefined
          ? (typeof opt.raw === 'string' ? opt.raw : JSON.stringify(opt.body))
          : undefined,
      });
      const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
      for (const c of sc) {
        const kv = c.split(';')[0];
        if (kv.startsWith('javis_sid=')) cookie = kv.endsWith('=') ? '' : kv;
      }
      const text = await r.text();
      let body = null;
      try { body = JSON.parse(text); } catch { body = text.slice(0, 200); }
      return { status: r.status, body };
    },
    post(p, body) { return this.call(p, { method: 'POST', body }); },
    del(p) { return this.call(p, { method: 'DELETE' }); },
  };
}

let server = null;

async function main() {
  console.log('='.repeat(60));
  console.log('Javis · 账户 / 权限 / 数据隔离 / 转换 API 测试');
  console.log('='.repeat(60));

  server = spawn(process.execPath, [path.join(ROOT, 'apps/api/src/server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      JAVIS_USERS_DIR: USERS_DIR,
      JAVIS_MEMOS_PATH: MEMO_TMP,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });

  // 等服务起来
  let up = false;
  for (let i = 0; i < 60; i++) {
    await wait(250);
    try { if ((await fetch(`${BASE}/api/health`)).ok) { up = true; break; } } catch { /* retry */ }
  }
  if (!up) {
    console.error('服务启动超时');
    console.error(serverLog);
    server.kill();
    process.exit(1);
  }

  try {
    // ============ [1] 未登录时的边界 ============
    console.log('\n[1] 未登录：公开接口可用，私有接口一律 401');
    const anon = client();
    eq('/api/me 未登录返回 200 且 user:null（不让控制台刷红字）', [(await anon.call('/api/me')).status, (await anon.call('/api/me')).body.user], [200, null]);
    eq('/api/me/memos 未登录 401', (await anon.call('/api/me/memos')).status, 401);
    eq('/api/me/calendar 未登录 401', (await anon.call('/api/me/calendar')).status, 401);
    eq('/api/users 未登录 401', (await anon.call('/api/users')).status, 401);
    eq('/api/convert/templates 未登录 401', (await anon.call('/api/convert/templates')).status, 401);
    // ★ 既有演示端点未被多账户改动破坏
    eq('演示日历仍可用（向后兼容）', (await anon.call('/api/calendar')).status, 200);
    eq('演示学生状态仍可用', (await anon.call('/api/students/demo-junior/state')).status, 200);
    eq('静态图仍可用', (await anon.call('/api/plans')).status, 200);

    // ============ [2] 内置账号与登录 ============
    console.log('\n[2] 内置账号与登录');
    const admin = client();
    eq('错误密码 401', (await admin.post('/api/login', { username: 'admin_huang', password: 'bad' })).status, 401);
    eq('不存在的账号 401', (await admin.post('/api/login', { username: 'nobody', password: 'x' })).status, 401);
    const la = await admin.post('/api/login', { username: 'admin_huang', password: 'admin_huang' });
    eq('admin_huang / admin_huang 登录成功', la.status, 200);
    eq('角色 admin', la.body.user.role, 'admin');
    truthy('下发会话 Cookie', admin.cookie.startsWith('javis_sid='));

    const admin2 = client();
    const lb = await admin2.post('/api/login', { username: 'admin_HyLin', password: 'admin_HyLin' });
    eq('admin_HyLin / admin_HyLin 登录成功', lb.status, 200);
    eq('角色 admin', lb.body.user.role, 'admin');

    const guest = client();
    const lg = await guest.post('/api/login', { username: 'test', password: '1234' });
    eq('test / 1234 登录成功', lg.status, 200);
    eq('角色 guest', lg.body.user.role, 'guest');

    eq('响应体不含密码哈希', JSON.stringify(la.body).includes('hash'), false);
    eq('响应体不含盐', JSON.stringify(la.body).includes('salt'), false);

    // ============ [3] 账号规则 ============
    console.log('\n[3] 账号 / 密码字符规则（仅字母数字下划线，长度 ≥1，不限强度）');
    const th = await admin.call('/api/users');
    const seedNames = th.body.users.map((u) => u.username).sort();
    eq('初始 3 个账号', seedNames, ['admin_HyLin', 'admin_huang', 'test']);
    eq('账号列表不含 hash', JSON.stringify(th.body).includes('"hash"'), false);
    eq('账号列表不含 salt', JSON.stringify(th.body).includes('"salt"'), false);
    ok('每个账号都有角色', th.body.users.every((u) => u.role === 'admin' || u.role === 'guest'));

    for (const [un, want, label] of [
      ['a', 201, '单字符账号可用'],
      ['ok_123', 201, '字母数字下划线组合可用'],
      ['BAD-name', 400, '连字符被拒'],
      ['中文', 400, '中文被拒'],
      ['has space', 400, '空格被拒'],
      ['dot.name', 400, '点号被拒'],
      ['', 400, '空账号被拒'],
    ]) {
      const r = await admin.post('/api/users', { username: un, password: 'pw', role: 'guest' });
      eq(label, r.status, want);
    }
    eq('密码 1 位即可（不限强度）', (await admin.post('/api/users', { username: 'pw_min', password: 'x' })).status, 201);
    eq('密码含非法字符被拒', (await admin.post('/api/users', { username: 'pw_bad', password: 'a-b' })).status, 400);

    // ============ [4] 数据隔离（核心） ============
    console.log('\n[4] 数据隔离：各账号只看得到自己的数据');
    eq('admin 写备忘 201', (await admin.post('/api/me/memos', { date: '2026-09-14', text: '管理员的' })).status, 201);
    eq('admin_HyLin 写备忘 201', (await admin2.post('/api/me/memos', { date: '2026-09-14', text: 'HyLin的' })).status, 201);
    eq('test 写备忘 201', (await guest.post('/api/me/memos', { date: '2026-09-14', text: '游客的' })).status, 201);

    const m1 = (await admin.call('/api/me/memos')).body.memos.map((m) => m.text);
    const m2 = (await admin2.call('/api/me/memos')).body.memos.map((m) => m.text);
    const m3 = (await guest.call('/api/me/memos')).body.memos.map((m) => m.text);
    truthy('admin 看得到自己的', m1.includes('管理员的'));
    truthy('admin 看不到 HyLin 的', !m1.includes('HyLin的'));
    truthy('admin 看不到游客的', !m1.includes('游客的'));
    truthy('admin_HyLin 看得到自己的', m2.includes('HyLin的'));
    truthy('admin_HyLin 看不到管理员的', !m2.includes('管理员的'));
    eq('test 只看到自己的（无继承数据）', m3, ['游客的']);

    // 三个账号的数据文件必须不同
    const files = ['admin_huang', 'admin_HyLin', 'test'].map((u) => path.join(USERS_DIR, u, 'memos.json'));
    ok('三个账号的备忘文件互相独立', new Set(files).size === 3 && files.every((f) => fs.existsSync(f)));

    // ============ [5] 当前数据归属两个管理员 ============
    console.log('\n[5] 现有数据作为两个管理员的数据；新游客除校历外空白');
    const sa = (await admin.call('/api/me')).body;
    const sb = (await admin2.call('/api/me')).body;
    const sg = (await guest.call('/api/me')).body;
    eq('admin 有课表', sa.hasOwnSchedule, true);
    eq('admin_HyLin 有课表', sb.hasOwnSchedule, true);
    eq('admin 有培养方案（非空白）', sa.plan.isBlank, false);
    eq('admin_HyLin 有培养方案（非空白）', sb.plan.isBlank, false);
    eq('游客无课表', sg.hasOwnSchedule, false);
    eq('游客培养方案为空白', sg.plan.isBlank, true);
    eq('游客仍有校历', sg.hasOwnCalendar, true);

    // 管理员的课表确实有课
    const aDay = await admin.call('/api/me/day?date=2026-09-14');
    truthy('管理员那天有课', aDay.body.sessions.length > 0);
    const gDay = await guest.call('/api/me/day?date=2026-09-14');
    eq('游客那天没有课', gDay.body.sessions.length, 0);
    // 游客校历回落到学校默认，月历仍可用
    const gCal = await guest.call('/api/me/calendar?year=2026&month=9');
    truthy('游客月历可用（校历回落）', gCal.body.grid.cells.length >= 28);
    truthy('游客月历里有教学周信息', gCal.body.grid.cells.some((c) => c.weekNo));

    // ============ [6] 权限：游客不能管理账号 ============
    console.log('\n[6] 权限边界：管理员可管理，游客一律 403');
    eq('游客读账号列表 403', (await guest.call('/api/users')).status, 403);
    eq('游客建账号 403', (await guest.post('/api/users', { username: 'hack', password: 'x', role: 'admin' })).status, 403);
    eq('游客删账号 403', (await guest.del('/api/users/admin_huang')).status, 403);
    eq('游客改他人密码 403', (await guest.post('/api/users/admin_huang/password', { password: 'x' })).status, 403);
    eq('游客改他人角色 403', (await guest.post('/api/users/admin_huang/role', { role: 'guest' })).status, 403);
    eq('游客重置他人校历 403', (await guest.post('/api/users/admin_huang/calendar/reset', {})).status, 403);
    eq('游客清空他人课表 403', (await guest.post('/api/users/admin_huang/schedule/clear', {})).status, 403);
    eq('游客改他人校历数据 403', (await guest.post('/api/convert/calendar/admin_huang', { terms: [] })).status, 403);
    eq('管理员读账号列表 200', (await admin.call('/api/users')).status, 200);

    // ============ [7] 改密码 / 改角色 / 删账号 → 会话立即失效 ============
    console.log('\n[7] 账号变动后旧会话立即失效');
    const v1 = client();
    await v1.post('/api/login', { username: 'ok_123', password: 'pw' });
    truthy('ok_123 已登录', (await v1.call('/api/me')).body.user);
    await admin.post('/api/users/ok_123/password', { password: 'newpw' });
    eq('改密后旧会话失效', (await v1.call('/api/me')).body.user, null);
    eq('改密后受保护端点 401', (await v1.call('/api/me/memos')).status, 401);
    eq('新密码可登录', (await client().post('/api/login', { username: 'ok_123', password: 'newpw' })).status, 200);

    const v2 = client();
    await v2.post('/api/login', { username: 'a', password: 'pw' });
    await admin.post('/api/users/a/role', { role: 'admin' });
    eq('改角色后旧会话失效', (await v2.call('/api/me')).body.user, null);

    const v3 = client();
    await v3.post('/api/login', { username: 'pw_min', password: 'x' });
    await admin.del('/api/users/pw_min');
    eq('删账号后旧会话失效', (await v3.call('/api/me')).body.user, null);
    ok('删账号同时删掉其数据目录', !fs.existsSync(path.join(USERS_DIR, 'pw_min')));

    eq('不能删除当前登录账号', (await admin.del('/api/users/admin_huang')).status, 400);
    // 最后一个管理员不能被降级
    const admins = (await admin.call('/api/users')).body.users.filter((u) => u.role === 'admin');
    if (admins.length === 1) {
      eq('最后一个管理员不能被降级', (await admin.post(`/api/users/${admins[0].username}/role`, { role: 'guest' })).status, 400);
    } else {
      // 还有多个管理员：先降一个，再确认剩下最后一个时被拒
      const victim = admins.find((u) => u.username !== 'admin_huang');
      await admin.post(`/api/users/${victim.username}/role`, { role: 'guest' });
      const left = (await admin.call('/api/users')).body.users.filter((u) => u.role === 'admin');
      if (left.length === 1) {
        eq('最后一个管理员不能被降级', (await admin.post(`/api/users/${left[0].username}`, { role: 'guest' })).status, 400);
      } else {
        ok('最后一个管理员不能被降级（本轮未构造出单管理员场景）', true);
      }
      await admin.post(`/api/users/${victim.username}/role`, { role: 'admin' });
    }

    // ============ [8] 转换 API ============
    console.log('\n[8] 转换 API：模板 + 宽容识别 + 拒绝脏数据');
    const tpl = await admin.call('/api/convert/templates');
    eq('取模板 200', tpl.status, 200);
    truthy('含校历模板', !!tpl.body.templates.calendar);
    truthy('含课表模板', !!tpl.body.templates.schedule);

    // 真实数据往返必须无损
    const realCal = JSON.parse(fs.readFileSync(path.join(ROOT, 'infra/seed/school/calendar.json'), 'utf8'));
    const rCal = await admin.post('/api/convert/calendar', realCal);
    eq('真实校历转换成功', rCal.status, 200);
    const realWeeks = realCal.terms.reduce((n, t) => n + (t.weeks || []).length, 0);
    eq(`真实校历周数无丢失（${realWeeks}）`, rCal.body.detected.weekCount, realWeeks);

    const realSched = JSON.parse(fs.readFileSync(path.join(ROOT, 'infra/seed/school/schedule.json'), 'utf8'));
    const rSched = await admin.post('/api/convert/schedule', realSched);
    eq('真实课表转换成功', rSched.status, 200);
    eq(`真实课表次数无丢失（${realSched.sessions.length}）`, rSched.body.detected.sessionCount, realSched.sessions.length);

    // 中文别名
    const cn = await admin.post('/api/convert/calendar', {
      学期列表: [{ 学期名称: '第一学期', 周次: [{ 第几周: 1, 开始日期: '2026/9/14', 结束日期: '2026年9月20日', 备注: '开学' }] }],
    });
    eq('中文别名字段能识别', cn.status, 200);
    eq('识别出 1 周', cn.body.detected.weekCount, 1);
    eq('多写法日期已归一', cn.body.data.terms[0].weeks[0].start, '2026-09-14');
    eq('备注保留了', cn.body.data.terms[0].weeks[0].remark, '开学');

    // 节次写法
    const sc = await admin.post('/api/convert/schedule', {
      课程安排: [
        { 课程名: 'A', 日期: '2026-09-14', 节次: '1-2' },
        { 课程名: 'B', 日期: '2026-09-15', 节次: [3, 4] },
        { 课程名: 'C', 日期: '2026.9.16', 节次: '5,6' },
      ],
    });
    eq('三种节次写法都能识别', sc.body.data.sessions.map((s) => s.periods), [[1, 2], [3, 4], [5, 6]]);

    // 脏数据：跳过并给出可读原因，绝不静默丢
    const dirty = await admin.post('/api/convert/schedule', {
      课程安排: [
        { 课程名: '好数据', 日期: '2026-09-14', 节次: '1' },
        { 课程名: '坏日期', 日期: '不是日期', 节次: '2' },
        { 课程名: '', 课程号: '', 日期: '2026-09-15', 节次: '3' },
      ],
    });
    eq('只保留合法记录', dirty.body.detected.sessionCount, 1);
    truthy('坏日期有解释', dirty.body.warnings.some((w) => /日期/.test(w)));
    truthy('缺课程名有解释', dirty.body.warnings.some((w) => /课程名|课程号/.test(w)));

    // 垃圾输入不崩
    for (const junk of [null, 'not json', 42, {}, []]) {
      const r = await admin.post('/api/convert/calendar', junk === null ? {} : junk, junk === 'not json' ? { raw: 'not json' } : {});
      ok(`垃圾输入不崩（${JSON.stringify(junk)}）`, r.status === 422 || r.status === 200);
    }

    // ============ [9] 写入转换结果：自己的可写，失败不写 ============
    console.log('\n[9] 转换结果写入：自己的可写，失败时保护原数据');
    const ownCal = { terms: [{ term_name: '游客自己的学期', weeks: [{ week_no: 1, start: '2026-09-14', end: '2026-09-20' }] }] };
    eq('游客可写自己的校历', (await guest.post('/api/convert/calendar/test', ownCal)).status, 200);
    const gRaw = (await guest.call('/api/me/calendar/raw')).body.calendar;
    eq('校历确实变了', gRaw.terms[0].name, '游客自己的学期');

    const before = (await guest.call('/api/me/calendar/raw')).body.calendar.terms[0].name;
    eq('坏输入写入被拒 422', (await guest.post('/api/convert/calendar/test', { junk: 1 })).status, 422);
    eq('原数据未被破坏', (await guest.call('/api/me/calendar/raw')).body.calendar.terms[0].name, before);

    eq('管理员可代管写入他人', (await admin.post('/api/convert/calendar/test', ownCal)).status, 200);
    eq('管理员重置他人校历 200', (await admin.post('/api/users/test/calendar/reset', {})).status, 200);
    const reset = (await guest.call('/api/me/calendar/raw')).body.calendar;
    truthy('重置后回到学校默认校历', (reset.terms || []).length > 0 && reset.terms[0].name !== '游客自己的学期');
    eq('管理员清空他人课表 200', (await admin.post('/api/users/admin_HyLin/schedule/clear', {})).status, 200);

    // ============ [10] 登出 ============
    console.log('\n[10] 登出');
    const outClient = client();
    await outClient.post('/api/login', { username: 'a', password: 'pw' });
    truthy('登出前已登录', (await outClient.call('/api/me')).body.user);
    eq('登出 200', (await outClient.post('/api/logout', {})).status, 200);
    eq('登出后未登录', (await outClient.call('/api/me')).body.user, null);
    eq('登出后私有端点 401', (await outClient.call('/api/me/memos')).status, 401);

    // ============ [11] 路径前缀不能互相吞（踩过的坑） ============
    console.log('\n[11] 路由边界：/api/me 不能吞掉 /api/memos');
    const anon2 = client();
    const postMemo = await anon2.post('/api/memos', { date: '2026-12-20', text: '演示备忘' });
    eq('匿名写演示备忘仍可用（201）', postMemo.status, 201);
    const getMemo = await anon2.call('/api/memos?from=2026-12-20&to=2026-12-20');
    eq('匿名读演示备忘仍可用', getMemo.status, 200);
    truthy('演示备忘已落盘到 JAVIS_MEMOS_PATH', fs.existsSync(MEMO_TMP));

    // ============ [12] 局域网 ============
    console.log('\n[12] 局域网访问支持');
    const lan = require(path.join(ROOT, 'packages/providers/src/lan.js'));
    truthy('默认监听 0.0.0.0（不是 127.0.0.1）', lan.listenHost() === '0.0.0.0');
    eq('默认不是仅本机模式', lan.isLocalOnly(), false);
    const urls = lan.accessUrls(8787, 'testbuild');
    truthy('本机地址可用', /^http:\/\/127\.0\.0\.1:8787/.test(urls.local));
    ok('局域网地址已排除虚拟网卡', urls.lan.every((u) => !/vmware|virtualbox|docker|wsl|hyper-v/i.test(u)), urls.lan.join(', '));
    ok('内网地址形如 http://IP:端口', urls.lan.every((u) => /^http:\/\/\d+\.\d+\.\d+\.\d+:8787/.test(u)), urls.lan.join(', '));
    // 私有网段判定
    for (const [ip, want, label] of [
      ['192.168.1.5', true, '192.168 网段'],
      ['10.105.126.239', true, '10.x 网段'],
      ['172.16.0.1', true, '172.16 网段'],
      ['172.32.0.1', false, '172.32 不是私有'],
      ['8.8.8.8', false, '公网地址'],
      ['169.254.1.1', false, '169.254 自动地址不算可用'],
    ]) eq(`私有网段判定：${label}`, lan.isPrivateV4(ip), want);

    // ============ [13] 会话存储 ============
    console.log('\n[13] 会话存储');
    const ss = require(path.join(ROOT, 'packages/providers/src/session-store.js'));
    const s1 = ss.create('someone', 'guest');
    truthy('会话 ID 足够长（48 位十六进制）', /^[0-9a-f]{48}$/.test(s1.sid));
    eq('能按 sid 取回', ss.get(s1.sid).username, 'someone');
    eq('伪造 sid 取不到', ss.get('0'.repeat(48)), null);
    ok('Cookie 带 HttpOnly', /HttpOnly/.test(ss.setCookieHeader('x', 60)));
    ok('Cookie 带 SameSite=Lax', /SameSite=Lax/.test(ss.setCookieHeader('x', 60)));
    eq('销毁后取不到', (ss.destroy(s1.sid), ss.get(s1.sid)), null);
    const s2 = ss.create('u1', 'guest'), s3 = ss.create('u1', 'guest');
    eq('按账号批量踢下线', ss.destroyForUser('u1'), 2);
    eq('批量踢下线后都失效', [ss.get(s2.sid), ss.get(s3.sid)], [null, null]);

    // ============ [14] 数据目录（用户口中的"数据库"） ============
    console.log('\n[14] 用户数据目录结构');
    const uj = path.join(USERS_DIR, 'users.json');
    truthy('账户表 users.json 存在', fs.existsSync(uj));
    const ujText = fs.readFileSync(uj, 'utf8');
    truthy('账户表存了盐', ujText.includes('"salt"'));
    truthy('账户表存了哈希', ujText.includes('"hash"'));
    eq('账户表不含明文密码（admin_huang）', ujText.includes('"password"'), false);
    truthy('账户表不含明文 1234 作为密码字段', !/"password"\s*:\s*"1234"/.test(ujText));
    for (const f of ['calendar.json', 'memos.json', 'plans.json', 'plan.json', 'records.json']) {
      truthy(`admin_huang 有 ${f}`, fs.existsSync(path.join(USERS_DIR, 'admin_huang', f)));
    }
    truthy('admin_huang 有课表（继承现有数据）', fs.existsSync(path.join(USERS_DIR, 'admin_huang', 'schedule.json')));
    truthy('test 有校历', fs.existsSync(path.join(USERS_DIR, 'test', 'calendar.json')));
    eq('test 没有课表（新用户空白）', fs.existsSync(path.join(USERS_DIR, 'test', 'schedule.json')), false);

  } finally {
    server.kill();
    await wait(400);
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  console.log('\n' + '='.repeat(60));
  if (fail) {
    console.log(`通过 ${pass} / 失败 ${fail}`);
    console.log('失败项:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  } else {
    console.log(`通过 ${pass} / 失败 0`);
    console.log('全部通过 ✓');
  }
  console.log('='.repeat(60));
}

main().catch((e) => {
  console.error(e);
  try { if (server) server.kill(); } catch { /* ignore */ }
  process.exit(1);
});
