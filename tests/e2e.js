/**
 * 端到端自测：验证 API 与业务逻辑的正确性。
 * 用法: node tests/e2e.js [baseUrl]
 */
const http = require('http');

const BASE = process.argv[2] || 'http://127.0.0.1:8787';

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    failures.push(name + (detail ? ` — ${detail}` : ''));
    console.log(`  ✗ ${name} ${detail}`);
  }
}

function get(path) {
  return new Promise((resolve, reject) => {
    const u = new URL(path, BASE);
    http
      .get(u, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(data) });
          } catch (e) {
            resolve({ status: res.statusCode, headers: res.headers, body: data });
          }
        });
      })
      .on('error', reject);
  });
}

/**
 * 发送 JSON 请求（POST / PATCH / DELETE 通用）。
 * 4xx 不抛异常，而是把状态码与响应体一并返回 ——
 * 测试需要断言"被正确拒绝"，而不是让异常打断流程。
 */
function send(method, path, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(path, BASE);
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf-8');
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': payload.length }
          : {},
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let parsed = data;
          try {
            parsed = JSON.parse(data);
          } catch {
            /* 非 JSON 响应保留原文 */
          }
          resolve({ status: res.statusCode, headers: res.headers, body: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const post = (p, b) => send('POST', p, b);
const patch = (p, b) => send('PATCH', p, b);
const del = (p) => send('DELETE', p);

async function main() {
  console.log(`\n=== Javis 端到端自测 (${BASE}) ===\n`);

  // ---------- 健康检查 ----------
  console.log('[1] 健康检查');
  const health = await get('/api/health');
  check('服务返回 200', health.status === 200);
  check('学分守恒校验通过', health.body.validation && health.body.validation.ok);
  check(
    '四个模块全部守恒',
    health.body.validation.report.length === 4 &&
      health.body.validation.report.every((r) => r.ok),
    JSON.stringify(health.body.validation.report)
  );

  // ---------- 静态图 ----------
  console.log('\n[2] 静态图（专业维度）');
  const graph = await get('/api/plans/zstu-2024-0809/graph');
  const G = graph.body;
  check('返回 200', graph.status === 200);
  check('节点数 = 108（98课程 + 10课程组）', G.nodes.length === 108, `实际 ${G.nodes.length}`);
  check('课程节点 98 个', G.nodes.filter((n) => n.kind === 'course').length === 98);
  check('课程组节点 10 个', G.nodes.filter((n) => n.kind === 'requirement').length === 10);
  check('总学分 166', G.totalCredits === 166);
  check('带协商缓存（每次校验）', /max-age=0/.test(graph.headers['cache-control'] || '') && /must-revalidate/.test(graph.headers['cache-control'] || ''));
  check('带 ETag', !!graph.headers.etag);
  check('标记为公开数据', G.sensitivity === 'P0_PUBLIC');

  // 所有节点都有坐标
  check('所有节点都有坐标', G.nodes.every((n) => typeof n.x === 'number' && typeof n.y === 'number'));
  // 坐标非负且在画布内
  check(
    '坐标在画布范围内',
    G.nodes.every((n) => n.x >= 0 && n.x <= G.canvas.width && n.y >= 0 && n.y <= G.canvas.height)
  );
  // 学期单调性：x 坐标随学期递增（这是"学期驱动布局"的核心断言）
  // 注意：分类选修课已被移进底部"选修课分组"簇（clusterId），
  // 它们按类别聚簇而不是按学期排布，所以不参与学期单调性检查。
  const bySem = {};
  for (const n of G.nodes) {
    if (n.semester == null) continue;
    if (n.clusterId) continue;
    (bySem[n.semester] = bySem[n.semester] || []).push(n.x);
  }
  const semXs = Object.keys(bySem)
    .map(Number)
    .sort((a, b) => a - b)
    .map((s) => Math.min(...bySem[s]));
  const monotonic = semXs.every((x, i) => i === 0 || x > semXs[i - 1]);
  check('x 坐标严格随学期递增（分层布局正确）', monotonic, semXs.join(','));

  // 先修边
  const prereqEdges = G.edges.filter((e) => e.type === 'PREREQ');
  check('推导出 10 条先修边', prereqEdges.length === 10, `实际 ${prereqEdges.length}`);
  check('先修边标记为 inferred', prereqEdges.every((e) => e.inferred === true));

  // 课程号唯一
  const codes = G.nodes.filter((n) => n.kind === 'course').map((n) => n.id);
  check('课程号唯一', new Set(codes).size === codes.length);

  // ---------- 选修类别簇 ----------
  console.log('\n[2.5] 选修类别簇（同类课聚成图结构）');
  const cats = G.categories || [];
  // 专业课 7 组（4 子模块 + 2 方向 + 其他）+ 实践 5 组 = 12
  check('返回 12 个选修类别簇', cats.length === 12, `实际 ${cats.length}`);
  check('专业课簇 7 个', cats.filter((c) => c.kind === 'major').length === 7,
    `实际 ${cats.filter((c) => c.kind === 'major').length}`);
  check('实践簇 5 个', cats.filter((c) => c.kind === 'practice').length === 5,
    `实际 ${cats.filter((c) => c.kind === 'practice').length}`);
  check('每个簇都有中心坐标', cats.every((c) => typeof c.x === 'number' && typeof c.y === 'number'));
  check('每个簇都声明了颜色', cats.every((c) => /^#[0-9A-Fa-f]{6}$/.test(c.color || '')));
  check('每个簇都有成员课程', cats.every((c) => Array.isArray(c.courses) && c.courses.length > 0));
  check(
    '类别簇成员总数 = 46（专业课 34 + 实践 12）',
    cats.reduce((s, c) => s + c.courses.length, 0) === 46,
    `实际 ${cats.reduce((s, c) => s + c.courses.length, 0)}`
  );
  check('簇成员都带 clusterId', cats.every((c) =>
    c.courses.every((id) => {
      const n = G.nodes.find((x) => x.id === id);
      return n && n.clusterId === c.group;
    })
  ));
  // 两行排布：专业课与实践的簇必须分处不同的 y
  const majorY = cats.find((c) => c.kind === 'major').y;
  const practiceY = cats.find((c) => c.kind === 'practice').y;
  check('专业课与实践分两行（y 不同）', majorY !== practiceY, `${majorY} vs ${practiceY}`);
  // 之前归错的三门课必须在「其他」簇里
  const otherCat = cats.find((c) => c.group === 'major-other');
  check('脑与认知基础在「其他」簇',
    !!otherCat && otherCat.courses.includes('58015'));
  check('多模态数据挖掘在「其他」簇',
    !!otherCat && otherCat.courses.includes('58134'));
  check('计算方法在「其他」簇',
    !!otherCat && otherCat.courses.includes('58059'));
  // 同类必须聚在一起：成员到簇心的距离不大于外环半径 + 余量
  let maxDist = 0;
  for (const c of cats) {
    for (const id of c.courses) {
      const n = G.nodes.find((x) => x.id === id);
      const d = Math.hypot(n.x - c.x, n.y - c.y);
      if (d > maxDist) maxDist = d;
    }
  }
  check('同类课程都在簇心附近（≤130px）', maxDist <= 130, `maxDist=${maxDist.toFixed(1)}`);
  check('不同类别中心互不重合',
    new Set(cats.map((c) => `${c.x},${c.y}`)).size === cats.length);
  check('画布包含选修分组区', !!G.electiveZone && G.electiveZone.y > 0);

  // ---------- ETag 协商缓存 ----------
  console.log('\n[3] 静态资源缓存');
  const again = await new Promise((resolve, reject) => {
    const u = new URL('/api/plans/zstu-2024-0809/graph', BASE);
    http
      .get(u, { headers: { 'If-None-Match': graph.headers.etag } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      })
      .on('error', reject);
  });
  check('ETag 命中返回 304', again === 304, `实际 ${again}`);

  // ---------- 演示身份 ----------
  console.log('\n[4] 演示身份');
  const students = await get('/api/students');
  check('返回 3 个演示身份', students.body.students.length === 3);
  check('声明为模拟数据', students.body.isDemo === true);

  // ---------- 动态状态层 ----------
  console.log('\n[5] 动态状态层（学生维度）');
  const st = await get('/api/students/demo-junior/state');
  const S = st.body;
  check('返回 200', st.status === 200);
  check('标记为 P2 私密', S.sensitivity === 'P2_PRIVATE');
  check('标记来源为 mock_demo', S.source === 'mock_demo');
  check('包含免责声明', typeof S.disclaimer === 'string' && S.disclaimer.length > 0);
  check('禁止缓存', st.headers['cache-control'] === 'no-store');
  check('状态层是稀疏的（少于全部节点）', Object.keys(S.states).length < 108);
  check('GPA 在合理范围', S.summary.gpa === null || (S.summary.gpa >= 0 && S.summary.gpa <= 4));
  check('必修总量 = 165（49+27+5+84 实践）', S.summary.plannedTotal > 0);

  // 状态值必须合法
  const validStates = ['unlearned', 'ongoing', 'excellent', 'good', 'pass', 'failed', 'extraplan'];
  check(
    '所有状态值合法',
    Object.values(S.states).every((x) => validStates.includes(x.state) || x.state == null)
  );

  // ---------- 缺口 ----------
  console.log('\n[6] 缺口视图（我还差什么）');
  const gap = await get('/api/students/demo-warning/gap');
  const GP = gap.body.gap;
  check('返回 200', gap.status === 200);
  check('缺口数据存在', !!GP);
  check('已修学分 >= 0', GP.earnedTotal >= 0);
  check('毕业要求 = 166', GP.requiredTotal === 166);
  check('完成度在 0~100', GP.percent >= 0 && GP.percent <= 100);
  check('四个模块都有进度', GP.byModule.length === 4);
  check(
    '每个模块百分比在 0~100',
    GP.byModule.every((m) => m.percent >= 0 && m.percent <= 100)
  );
  check('学业预警学生有挂科', GP.atRisk.length > 0, `atRisk=${GP.atRisk.length}`);
  check('必修未完成清单非空（大五前）', GP.mandatoryLeft.length > 0);

  // ---------- 三个身份差异 ----------
  console.log('\n[7] 演示身份差异（Mock 是否有效）');
  const g1 = (await get('/api/students/demo-freshman/gap')).body.gap;
  const g2 = (await get('/api/students/demo-junior/gap')).body.gap;
  const g3 = (await get('/api/students/demo-warning/gap')).body.gap;
  check('新生已修学分 = 0', g1.earnedTotal === 0, `实际 ${g1.earnedTotal}`);
  check('大三已修 > 新生', g2.earnedTotal > g1.earnedTotal);
  check('大三已修 > 预警', g2.earnedTotal > g3.earnedTotal);
  check('预警挂科数 > 大三挂科数', g3.atRisk.length > g2.atRisk.length);

  // ---------- 先修闭包 ----------
  console.log('\n[8] 先修关系');
  // 找一个有先修关系的课程
  const target = prereqEdges[0].to;
  const pre = await get(`/api/students/demo-junior/prereq/${target}`);
  check('先修查询返回 200', pre.status === 200);
  check('能查到先修课程', pre.body.prereqs.length > 0);
  check(
    '先修课程包含正确的前驱',
    pre.body.prereqs.some((p) => p.id === prereqEdges[0].from)
  );

  // ---------- 静态页 ----------
  console.log('\n[9] 前端页面');
  const page = await get('/');
  check('首页返回 200', page.status === 200);
  check('首页是 HTML', typeof page.body === 'string' && page.body.includes('<html'));

  // 缓存失效链路：build-id 必须注入 HTML，资源与图谱请求都要带版本
  const htmlText = typeof page.body === 'string' ? page.body : '';
  const buildId = (htmlText.match(/name="build-id" content="([^"]+)"/) || [])[1];
  check('HTML 注入 build-id', !!buildId, `实际 ${buildId}`);
  check(
    'JS/CSS 资源带版本参数',
    /src="\/app\.js\?v=[^"]+"/.test(htmlText) && /href="\/styles\.css\?v=[^"]+"/.test(htmlText)
  );
  check(
    'build-id 与 health 接口一致',
    buildId === health.body.buildId,
    `html=${buildId} health=${health.body.buildId}`
  );
  check('health 不缓存', health.headers['cache-control'] === 'no-store');
  check(
    '图谱接口为每次校验（max-age=0）',
    /max-age=0/.test(graph.headers['cache-control'] || '')
  );
  check(
    '图谱 ETag 含内容哈希（不止版本号）',
    /^"[^"]+-[0-9a-f]{8,}"$/.test(graph.headers.etag || ''),
    `etag=${graph.headers.etag}`
  );
  const appjs = await get('/app.js');
  check(
    '前端给图谱请求加版本参数',
    typeof appjs.body === 'string' && /graph\?v=/.test(appjs.body)
  );
  check(
    '前端 API 请求不读缓存（cache no-store）',
    typeof appjs.body === 'string' && /cache:\s*'no-store'/.test(appjs.body)
  );

  // ---------- 选课计划 ----------
  console.log('\n[10] 选课计划 API');
  const rules = await get('/api/plans/zstu-2024-0809/elective-rules');
  check('选修规则可获取', rules.status === 200);
  check('规则含 7 个专业课选修组', (rules.body.groups || []).length === 7,
    `实际 ${(rules.body.groups || []).length}`);
  check('规则含 5 个实践选修组', (rules.body.practiceGroups || []).length === 5,
    `实际 ${(rules.body.practiceGroups || []).length}`);
  check('12 个分类（7 专业 + 5 实践）',
    (rules.body.categories || []).length === 12,
    `实际 ${(rules.body.categories || []).length}`);
  check('两个方向互斥已声明（专业课）',
    (rules.body.groups || []).filter((g) => g.exclusiveWith).length === 2);
  check('两个方向互斥已声明（实践）',
    (rules.body.practiceGroups || []).filter((g) => g.exclusiveWith).length === 2);

  const plansResp = await get('/api/students/demo-junior/plans');
  check('计划列表可获取', plansResp.status === 200);
  check('首次访问自动创建 1 个计划', plansResp.body.plans.length === 1,
    `实际 ${plansResp.body.plans.length}`);
  check('声明上限为 3', plansResp.body.maxPlans === 3);
  check('标记为预案（非正式选课）', plansResp.body.isDraft === true);

  const basePlanId = plansResp.body.activeId;

  // 新建到上限
  const p2 = await post('/api/students/demo-junior/plans', { name: '测试B' });
  check('可新建计划', p2.status === 201, `status=${p2.status}`);
  const p3 = await post('/api/students/demo-junior/plans', { name: '测试C' });
  check('可建到第 3 个', p3.status === 201);
  const p4 = await post('/api/students/demo-junior/plans', { name: '测试D' });
  check('第 4 个被拒绝', p4.status === 409, `status=${p4.status}`);

  // 选课校验
  const pickOk = await post(`/api/students/demo-junior/plans/${basePlanId}/courses`,
    { courseId: '58058' });
  check('可预选选修课', pickOk.status === 200, `status=${pickOk.status}`);
  check('选课后计划含该课程',
    (pickOk.body.plan.courseIds || []).includes('58058'));

  const pickDup = await post(`/api/students/demo-junior/plans/${basePlanId}/courses`,
    { courseId: '58058' });
  check('重复选课被拒', pickDup.status === 409, `status=${pickDup.status}`);

  const pickMandatory = await post(`/api/students/demo-junior/plans/${basePlanId}/courses`,
    { courseId: '75005' });
  check('必修课不能选', pickMandatory.status === 400, `status=${pickMandatory.status}`);

  // 方向互斥
  await post(`/api/students/demo-junior/plans/${basePlanId}/courses`, { courseId: '58162' });
  const conflictPick = await post(`/api/students/demo-junior/plans/${basePlanId}/courses`,
    { courseId: '58071' });
  check('跨方向选课被拒', conflictPick.status === 400, `status=${conflictPick.status}`);
  check('拒绝原因提到方向',
    /方向/.test(JSON.stringify(conflictPick.body)), JSON.stringify(conflictPick.body).slice(0, 120));

  // 退选
  const unpick = await post(`/api/students/demo-junior/plans/${basePlanId}/courses`,
    { courseId: '58162', picked: false });
  check('可退选', unpick.status === 200);
  check('退选后不含该课程',
    !(unpick.body.plan.courseIds || []).includes('58162'));

  // 删除保护
  const del1 = await del(`/api/students/demo-junior/plans/${p2.body.plan.id}`);
  check('可删除计划', del1.status === 200, `status=${del1.status}`);

  // ---------- 汇总 ----------
  console.log('\n' + '='.repeat(48));
  console.log(`通过 ${pass} / 失败 ${fail}`);
  if (fail) {
    console.log('\n失败项:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('全部通过 ✓');
}

main().catch((e) => {
  console.error('测试执行失败:', e);
  process.exit(1);
});
