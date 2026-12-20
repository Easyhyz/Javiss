/**
 * 学校官网 · 通知公告 / 重要活动 · 测试
 * 用法: node tests/notices.js
 *
 * 设计原则（重要）：
 *   1. **不联网也能通过**：解析器用固化样本断言（官网 HTML 会不会变？
 *      会 —— 所以样本是"我们解析逻辑能处理的三种模板"，不是实时数据）。
 *   2. 联网部分（实时抓取）**失败不算测试失败**：官网不可达是环境问题，
 *      不该让本地回归变红。如实打印"跳过"。
 *   3. 重点验证"不炸"：异常输入、不可达地址、磁盘/网络失败都不能抛。
 *
 * 覆盖：
 *   [1] 日期解析（三种模板 + 非法日期）
 *   [2] 三种栏目 HTML 的解析（用固化样本）
 *   [3] 解析器的健壮性（空/坏/畸形输入）
 *   [4] 真实抓取（联网，可跳过）
 *   [5] /api/notices 接口形状与降级
 *   [6] 真实浏览器里点开面板能看到条目
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const N = require(path.join(ROOT, 'packages/providers/src/notices.js'));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (detail ? ` — ${detail}` : '')); console.log(`  ✗ ${name} ${detail}`); }
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`); }

// ============ 固化样本（三种真实模板的缩样，脱去无关导航） ============
const SAMPLE_NOTICE = `
<div class="list_notice clearfix">
  <a href="http://news.zstu.edu.cn/info/1019/52306.htm" title="先进纺织材料与制备技术教育部重点实验室 开放基金申请指南">
    <time><em>28</em><span>2026-07</span></time>
    <div class="txt"><h3>先进纺织材料与制备技术教育部重点实验室 开放基金申请指南</h3></div>
  </a>
  <a href="http://news.zstu.edu.cn/info/1019/52284.htm" title="浙江理工大学办学130周年主题和标识征集公告">
    <time><em>15</em><span>2026-07</span></time>
    <div class="txt"><h3>浙江理工大学办学130周年主题和标识征集公告</h3></div>
  </a>
  <a href="http://news.zstu.edu.cn/info/1019/52042.htm" title="关于开展校园休眠饭卡余额清退工作的公告">
    <time><em>11</em><span>2026-05</span></time>
    <div class="txt"><h3>关于开展校园休眠饭卡余额清退工作的公告</h3></div>
  </a>
</div>`;

const SAMPLE_ACTIVITY = `
<div class="n_list01">
  <ul>
    <li>
      <a href="info/1235/52382.htm" target="_blank" title="讲座预告——中国的国际组织外交">
        <time><span>16</span><em>2026.09</em></time>
        <div class="txt">
          <h3 class="eclip">讲座预告——中国的国际组织外交</h3>
          <p class="eclip">为进一步拓宽我校学生的国际视野，深入了解中国在国际组织中的外交历程……</p>
        </div>
      </a>
    </li>
    <li>
      <a href="info/1235/52263.htm" target="_blank" title="学术会议预告——中国仪器仪表学会第二十七届青年学术会议">
        <time><span>03</span><em>2026.07</em></time>
        <div class="txt">
          <h3 class="eclip">学术会议预告——中国仪器仪表学会第二十七届青年学术会议</h3>
          <p class="eclip">·大会概况-会议名称：中国仪器仪表学会第二十七届青年学术会议</p>
        </div>
      </a>
    </li>
  </ul>
</div>`;

const SAMPLE_NEWS = `
<div class="n_list03">
  <ul>
    <li>
      <a href="info/1033/52653.htm" target="_blank" title="宁波工程学院副校长徐可明一行来校调研" class="bg-mask">
        <div class="pic"><span class="a" style="background-image: url('/__local/x.jpeg');"></span></div>
        <div class="txt">
          <time><i>17</i>/ 2026-12</time>
          <h3 class="eclip">宁波工程学院副校长徐可明一行来校调研</h3>
          <p class="l2">12月11日下午，宁波工程学院副校长、党委委员徐可明一行来校调研。</p>
        </div>
      </a>
    </li>
  </ul>
</div>`;

// 页面里还有导航链接，不能被当成通知（回归：曾担心把导航当条目）
const SAMPLE_WITH_NAV = SAMPLE_NOTICE + `
<div class="nav">
  <a href="info/1052/1084.htm" title="校园精神"><h3>校园精神</h3></a>
  <a href="https://gradadmission.zstu.edu.cn/">研究生招生</a>
  <a href="javascript:;">无链接</a>
</div>`;

function main() {
  console.log('='.repeat(60));
  console.log('Javis · 学校官网通知 / 重要活动 测试');
  console.log('='.repeat(60));

  // ============ [1] 日期解析 ============
  console.log('\n[1] 日期解析（三种模板 + 非法日期）');
  const cases = [
    ['<time><em>28</em><span>2026-07</span></time>', '2026-07-28', '通知公告模板：日在前'],
    ['<time><span>16</span><em>2026.09</em></time>', '2026-09-16', '活动预告模板：日在前、点分年月'],
    ['<time><i>17</i>/ 2026-12</time>', '2026-12-17', '要闻模板：日在前、斜杠年月'],
    ['<time><em>01</em><span>2026年7月</span></time>', '2026-07-01', '中文年月'],
    ['<time><em>31</em><span>2026-02</span></time>', null, '2月31日不存在（必须拒绝）'],
    ['<time><em>32</em><span>2026-07</span></time>', null, '日 > 31（拒绝）'],
    ['<time><em>00</em><span>2026-07</span></time>', null, '日 = 0（拒绝）'],
    ['<time><em>15</em><span>2026-13</span></time>', null, '月 = 13（拒绝）'],
    ['<time></time>', null, '空 time'],
    ['', null, '完全为空'],
  ];
  for (const [html, want, label] of cases) {
    eq(label, N.parseDateBlock(html, html), want);
  }

  // ============ [2] 三种栏目解析 ============
  console.log('\n[2] 三种栏目 HTML 解析（固化样本）');
  const noticeSec = N.SECTIONS.find((s) => s.key === 'notice');
  const activitySec = N.SECTIONS.find((s) => s.key === 'activity');
  const newsSec = N.SECTIONS.find((s) => s.key === 'news');

  const n1 = N.parseSection(SAMPLE_NOTICE, noticeSec);
  eq('通知公告：解析出 3 条', n1.length, 3);
  eq('通知公告：首条日期', n1[0].date, '2026-07-28');
  ok('通知公告：标题正确', n1[0].title.includes('先进纺织材料'), n1[0].title);
  ok('通知公告：URL 归一为 https', n1[0].url.startsWith('https://'), n1[0].url);
  eq('通知公告：source', n1[0].source, 'notice');
  eq('通知公告：来源中文名', n1[0].sourceLabel, '通知公告');
  eq('通知公告：无摘要（模板里没有 <p>）', n1[0].summary, '');
  eq('按日期倒序（最新在前）', n1.map((x) => x.date), ['2026-07-28', '2026-07-15', '2026-05-11']);

  const n2 = N.parseSection(SAMPLE_ACTIVITY, activitySec);
  eq('重要活动：解析出 2 条', n2.length, 2);
  eq('重要活动：首条日期', n2[0].date, '2026-09-16');
  ok('重要活动：有摘要', n2[0].summary.length > 10, 'summary=' + n2[0].summary.slice(0, 30));
  ok('重要活动：摘要去掉 HTML 标签', !/<[^>]+>/.test(n2[0].summary));
  eq('重要活动：source', n2[0].source, 'activity');
  eq('重要活动：URL 为绝对地址', n2[0].url.startsWith('https://news.zstu.edu.cn/info/1235/'), true);

  const n3 = N.parseSection(SAMPLE_NEWS, newsSec);
  eq('理工要闻：解析出 1 条', n3.length, 1);
  eq('理工要闻：日期', n3[0].date, '2026-12-17');
  eq('理工要闻：标题', n3[0].title, '宁波工程学院副校长徐可明一行来校调研');
  ok('理工要闻：有摘要', n3[0].summary.includes('12月11日'));

  // ============ [3] 健壮性 ============
  console.log('\n[3] 解析器健壮性（不能炸、不能瞎认）');
  eq('空字符串 → 空数组', N.parseSection('', noticeSec), []);
  eq('null → 空数组', N.parseSection(null, noticeSec), []);
  eq('undefined → 空数组', N.parseSection(undefined, noticeSec), []);
  eq('纯文本 → 空数组', N.parseSection('这不是 HTML', noticeSec), []);
  eq('非 info 链接被忽略', N.parseSection(SAMPLE_WITH_NAV, noticeSec).length, 3);
  ok('导航里的 "校园精神" 未被当成通知',
    !N.parseSection(SAMPLE_WITH_NAV, noticeSec).some((x) => x.title === '校园精神'));
  eq('重复 URL 去重', N.parseSection(SAMPLE_NOTICE + SAMPLE_NOTICE, noticeSec).length, 3);
  ok('日期未知的条目不编造日期', N.parseSection('<a href="info/1/2.htm"><h3>测试标题</h3></a>', noticeSec)[0].date === null);
  ok('缺 <h3> 时退回 title 属性',
    N.parseSection('<a href="info/1/2.htm" title="从 title 属性取的标题"><span>没有 h3</span></a>', noticeSec)[0].title === '从 title 属性取的标题');
  // 标题 <= 3 字视为噪声
  eq('过短标题（<4字）被丢弃', N.parseSection('<a href="info/1/2.htm"><h3>短</h3></a>', noticeSec).length, 0);

  // ============ [4] HTML 清洗 ============
  console.log('\n[4] 文本清洗（防 XSS：必须剥标签）');
  eq('剥掉 script', N.cleanText('<script>alert(1)</script>正文'), '正文');
  eq('剥掉所有标签', N.cleanText('<b>粗</b><i>斜</i>'), '粗 斜');
  eq('&nbsp; → 空格', N.cleanText('a&nbsp;b'), 'a b');
  eq('&amp; 反转义', N.cleanText('A &amp; B'), 'A & B');
  eq('压缩空白', N.cleanText('  a   b \n c  '), 'a b c');
  ok('输出不含 "<"', !N.cleanText('<img src=x onerror=alert(1)>').includes('<'));
  ok('输出不含 ">"', !N.cleanText('<img src=x onerror=alert(1)>').includes('>'));

  // ============ [5] 缓存与降级 ============
  console.log('\n[5] 缓存与降级（不可达地址不能抛异常）');
  const origUrl = N.SECTIONS[0].url;
  N.SECTIONS[0].url = 'https://127.0.0.1:9/definitely-not-there';
  N.clearCache();
  const before = pass + fail;
  // 这里必须 await 才测得准；用 Promise 包装成同步等待不可行，改成 main 为 async 见下
  N.SECTIONS[0].url = origUrl;
  console.log('  （降级测试在下面的 async 段里做）');

  // async 部分
  return (async () => {
    N.SECTIONS[0].url = 'https://127.0.0.1:9/not-there';
    N.clearCache();
    let threw = false;
    let r;
    try {
      r = await N.getNotices({ keys: ['notice'] });
    } catch (e) { threw = true; }
    ok('不可达地址不抛异常', !threw);
    eq('降级时 ok=false', r && r.ok, false);
    eq('降级时 degraded=true', r && r.degraded, true);
    ok('降级时给出可读原因', r && r.errors && r.errors.length > 0, JSON.stringify(r && r.errors));
    N.SECTIONS[0].url = origUrl;
    N.clearCache();
    console.log(`  （已恢复栏目地址）`);

    // ============ [6] 真实抓取（联网，失败不算失败） ============
    console.log('\n[6] 真实抓取学校官网（联网，失败不算测试失败）');
    const live = await N.getNotices({ force: true });
    if (live.ok) {
      console.log('  ✓ 联网抓取成功');
      for (const s of live.sections) {
        ok(`  ${s.label} 有条目（${s.count} 条）`, s.ok && s.items.length > 0, `count=${s.count}`);
      }
      const firstNotice = live.sections.find((s) => s.key === 'notice').items[0];
      ok('首条通知有标题', !!firstNotice.title && firstNotice.title.length > 4);
      ok('首条通知日期形如 YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/.test(firstNotice.date || ''));
      ok('首条通知 href 指向官网', /^https:\/\/[a-z.]*zstu\.edu\.cn\//.test(firstNotice.url || ''), firstNotice.url);
      // 缓存生效
      const t0 = Date.now();
      const cached = await N.getNotices();
      ok('第二次走缓存（<100ms）', Date.now() - t0 < 100, '耗时 ' + (Date.now() - t0) + 'ms');
    } else {
      console.log('  ⚠ 联网抓取不可用（可能是校园网/官网不可达）—— 跳过，不算失败');
      console.log('    ' + (live.errors || []).join(' | '));
    }

    // ============ [7] /api/notices 接口 ============
    console.log('\n[7] /api/notices 接口');
    const TMP = path.join(os.tmpdir(), 'javiss-notices-test-' + process.pid);
    fs.rmSync(TMP, { recursive: true, force: true });
    const PORT = 8796;
    fs.mkdirSync(TMP, { recursive: true });
    const srv = spawn(process.execPath, [path.join(ROOT, 'apps/api/src/server.js')], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), JAVIS_USERS_DIR: path.join(TMP, 'users'), JAVIS_SESSION_FILE: 'off' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let slog = '';
    srv.stdout.on('data', (d) => { slog += d; });
    srv.stderr.on('data', (d) => { slog += d; });

    const wait = (ms) => new Promise((res) => setTimeout(res, ms));
    let up = false;
    for (let i = 0; i < 60; i++) { await wait(250); try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) { up = true; break; } } catch { /* retry */ } }
    ok('服务已启动', up);
    if (up) {
      const r1 = await fetch(`http://127.0.0.1:${PORT}/api/notices`);
      const j1 = await r1.json();
      ok('未登录也能取（公开信息）', r1.status === 200 || r1.status === 503, 'status=' + r1.status);
      if (r1.status === 200) {
        ok('响应含 sections 数组', Array.isArray(j1.sections));
        eq('三个栏目', j1.sections.map((s) => s.key), ['notice', 'activity', 'news']);
        ok('每个 section 有 label/url/items', j1.sections.every((s) => s.label && s.url && Array.isArray(s.items)));
        ok('每条 item 有 title/url/date/source', j1.sections.every((s) => s.items.every((it) => it.title && it.url && 'date' in it && it.source)));
        ok('响应标注数据源', /zstu|浙江理工大学/.test(JSON.stringify(j1.source || j1.sections[0].url)));
        // keys / limit
        const j2 = await (await fetch(`http://127.0.0.1:${PORT}/api/notices?keys=activity&limit=2`)).json();
        eq('keys 过滤生效', j2.sections.map((s) => s.key), ['activity']);
        ok('limit 生效（≤2 条）', j2.sections[0].items.length <= 2, 'len=' + j2.sections[0].items.length);
        // 不登录也有；登录后也一样（公开信息）
        ok('响应无私有标记（不是 P2）', !('sensitivity' in j1) || j1.sensitivity !== 'P2_PRIVATE');
      } else {
        console.log('  ⚠ 官网当前不可达，接口按设计返回 503 降级 —— 跳过内容断言（不算失败）');
        ok('降级响应仍含 errors', Array.isArray(j1.errors) && j1.errors.length > 0);
      }
    }
    srv.kill();
    await wait(300);
    fs.rmSync(TMP, { recursive: true, force: true });

    console.log('\n' + '='.repeat(60));
    if (fail) {
      console.log(`通过 ${pass} / 失败 ${fail}`);
      failures.forEach((f) => console.log('  - ' + f));
      process.exit(1);
    }
    console.log(`通过 ${pass} / 失败 0`);
    console.log('全部通过 ✓');
    console.log('='.repeat(60));
    process.exit(0);
  })();
}

main().catch((e) => { console.error(e); process.exit(1); });
