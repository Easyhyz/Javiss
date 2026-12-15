/**
 * Javis API 服务（零依赖，仅用 Node 内置 http）
 *
 * 接口设计遵循架构文档的「静态 / 动态分离」：
 *
 *   GET  /api/plans                      培养计划列表
 *   GET  /api/plans/:planId/graph        静态图（可强缓存，跨用户共享）
 *   GET  /api/students                   演示身份列表
 *   GET  /api/students/:id/state         动态状态层（稀疏，仅含有记录的课）
 *   GET  /api/students/:id/gap           缺口视图（"我还差什么"）
 *   GET  /api/students/:id/prereq/:cid   先修闭包
 *
 * 所有 P2（私密）数据都带 sensitivity 与 source 标记，
 * 由统一出口标注，前端据此显示"演示数据"角标。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const core = require('../../../packages/kg-core/src');
const { MockProvider } = require('../../../packages/providers/src/mock/mock-provider');
const { PLAN_PATH, PUBLIC_DIR, ROOT } = require('../../../packages/providers/src/paths');

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 8787;

// ---------- 数据加载（静态图只读一次，进程内缓存） ----------
let PLAN = null;
let GRAPH_CACHE = null;

function loadPlan() {
  if (PLAN) return PLAN;
  if (!fs.existsSync(PLAN_PATH)) {
    throw new Error(
      `培养计划数据不存在：${PLAN_PATH}\n请先运行: node packages/kg-extract/src/run.js`
    );
  }
  PLAN = JSON.parse(fs.readFileSync(PLAN_PATH, 'utf-8'));
  return PLAN;
}

/** 静态图：含布局坐标，可强缓存 */
function buildGraph() {
  if (GRAPH_CACHE) return GRAPH_CACHE;
  const plan = loadPlan();
  const lay = core.layout(plan.nodes);

  // 标签位置也在服务端算好：它依赖节点坐标，且需要全局避让，
  // 放前端算会导致每次渲染结果不一致，且多端实现易分歧。
  const labels = core.layoutLabels(lay.nodes, { includeRequirements: true });

  const nodes = lay.nodes.map((n) => ({
    ...n,
    moduleColor: (plan.modules.find((m) => m.key === n.module) || {}).color || '#94A3B8',
    label: labels.get(n.id) || null,
  }));

  GRAPH_CACHE = {
    planId: plan.planId,
    majorName: plan.majorName,
    grade: plan.grade,
    version: plan.version,
    totalCredits: plan.totalCredits,
    modules: plan.modules,
    nodes,
    edges: plan.edges,
    stats: plan.stats,
    canvas: { width: lay.width, height: lay.height },
    lanes: lay.lanes,
    semesterTicks: lay.semesterTicks,
    sensitivity: 'P0_PUBLIC',
    source: 'static_asset',
  };
  return GRAPH_CACHE;
}

// ---------- 响应工具 ----------
function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    ...headers,
  });
  res.end(data);
}

function sendError(res, status, message, extra = {}) {
  sendJson(res, status, { error: message, ...extra });
}

/** P2 数据统一出口：必须标注来源与权限，前端据此显示"演示数据" */
function tagPrivate(payload) {
  return {
    ...payload,
    sensitivity: 'P2_PRIVATE',
    source: 'mock_demo',
    isDemo: MockProvider.isDemo,
    disclaimer: '演示数据，非真实学籍信息',
  };
}

// ---------- 路由 ----------
function handleApi(req, res, pathname, query) {
  // 1. 培养计划列表
  if (pathname === '/api/plans') {
    const plan = loadPlan();
    return sendJson(res, 200, {
      plans: [
        {
          planId: plan.planId,
          majorName: plan.majorName,
          grade: plan.grade,
          version: plan.version,
          totalCredits: plan.totalCredits,
          stats: plan.stats,
          validation: plan.validation.ok,
        },
      ],
    });
  }

  // 2. 静态图
  let m = pathname.match(/^\/api\/plans\/([^/]+)\/graph$/);
  if (m) {
    const graph = buildGraph();
    if (m[1] !== graph.planId) return sendError(res, 404, `未找到培养计划: ${m[1]}`);
    const etag = `"${graph.planId}-${graph.version}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag });
      return res.end();
    }
    // 静态图跨用户共享，可强缓存
    return sendJson(res, 200, graph, {
      ETag: etag,
      'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
    });
  }

  // 3. 演示身份列表
  if (pathname === '/api/students') {
    return sendJson(res, 200, {
      students: MockProvider.listStudents(),
      isDemo: true,
      disclaimer: '以下均为模拟身份，不含任何真实学生信息',
    });
  }

  // 4. 动态状态层
  m = pathname.match(/^\/api\/students\/([^/]+)\/state$/);
  if (m) {
    const plan = loadPlan();
    const student = MockProvider.getStudent(m[1]);
    if (!student) return sendError(res, 404, `未找到演示身份: ${m[1]}`);
    const records = MockProvider.getRecords(student.id);

    // 稀疏结构：只含有记录的课程
    const states = {};
    for (const [cid, rec] of Object.entries(records)) {
      const node = plan.nodes.find((n) => n.id === cid);
      if (!node) continue;
      const st = core.nodeState(node, rec);
      states[cid] = {
        status: rec.status,
        state: st,
        score: rec.score ?? null,
        gpa: rec.gpa ?? null,
        semester: rec.semester ?? null,
        retake: !!rec.retake,
      };
    }

    const summary = core.summarize(plan.nodes, records);
    return sendJson(
      res,
      200,
      tagPrivate({
        student,
        planId: plan.planId,
        asOf: new Date().toISOString(),
        states,
        summary,
        colors: core.STATE_COLORS,
      }),
      { 'Cache-Control': 'no-store' }
    );
  }

  // 5. 缺口视图
  m = pathname.match(/^\/api\/students\/([^/]+)\/gap$/);
  if (m) {
    const plan = loadPlan();
    const student = MockProvider.getStudent(m[1]);
    if (!student) return sendError(res, 404, `未找到演示身份: ${m[1]}`);
    const records = MockProvider.getRecords(student.id);
    const blocked = core.blockedByPrereq(plan.nodes, plan.edges, records);
    const gap = core.computeGap(plan, records, blocked);
    return sendJson(
      res,
      200,
      tagPrivate({ student, planId: plan.planId, gap }),
      { 'Cache-Control': 'no-store' }
    );
  }

  // 6. 先修闭包
  m = pathname.match(/^\/api\/students\/([^/]+)\/prereq\/(.+)$/);
  if (m) {
    const plan = loadPlan();
    const courseId = decodeURIComponent(m[2]);
    const node = plan.nodes.find((n) => n.id === courseId);
    if (!node) return sendError(res, 404, `未找到课程: ${courseId}`);
    const prereqs = core.prereqClosure(courseId, plan.edges);
    const dependents = core.dependents(courseId, plan.edges);
    const byId = new Map(plan.nodes.map((n) => [n.id, n]));
    return sendJson(res, 200, {
      courseId,
      name: node.name,
      prereqs: prereqs.map((id) => byId.get(id)).filter(Boolean),
      dependents: dependents.map((id) => byId.get(id)).filter(Boolean),
    });
  }

  // 7. 健康检查
  if (pathname === '/api/health') {
    const plan = loadPlan();
    return sendJson(res, 200, {
      ok: true,
      plan: plan.planId,
      validation: plan.validation,
      uptime: process.uptime(),
    });
  }

  return sendError(res, 404, `未知接口: ${pathname}`);
}

// ---------- 静态文件 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname, query) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const full = path.join(PUBLIC_DIR, rel);
  // 防目录穿越
  if (!full.startsWith(PUBLIC_DIR)) return sendError(res, 403, 'Forbidden');

  let content = null;
  let ext = '.html';
  if (fs.existsSync(full) && fs.statSync(full).isFile()) {
    content = fs.readFileSync(full);
    ext = path.extname(full).toLowerCase();
  } else {
    const index = path.join(PUBLIC_DIR, 'index.html');
    if (!fs.existsSync(index)) return sendError(res, 404, 'Not found');
    content = fs.readFileSync(index);
    ext = '.html';
  }

  // ?selftest=1 时在页面里注入自检脚本（仅用于自动化验证，不影响正常访问）
  if (query && query.get('selftest') === '1' && ext === '.html') {
    const harnessPath = path.join(ROOT, 'tests/ui-harness.js');
    if (fs.existsSync(harnessPath)) {
      const harness = fs.readFileSync(harnessPath, 'utf-8');
      let html = content.toString('utf-8');
      html = html.replace('</body>', `<script>${harness}</script></body>`);
      const buf = Buffer.from(html, 'utf-8');
      res.writeHead(200, {
        'Content-Type': MIME['.html'],
        'Content-Length': buf.length,
        'Cache-Control': 'no-cache',
      });
      return res.end(buf);
    }
  }

  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': content.length,
    'Cache-Control': 'no-cache',
  });
  return res.end(content);
}

// ---------- 服务启动 ----------
const server = http.createServer((req, res) => {
  try {
    const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(u.pathname);

    if (pathname.startsWith('/api/')) {
      return handleApi(req, res, pathname, u.searchParams);
    }
    return serveStatic(req, res, pathname, u.searchParams);
  } catch (err) {
    console.error('[error]', err);
    sendError(res, 500, err.message);
  }
});

if (require.main === module) {
  // 启动前先校验数据，避免带着坏数据跑起来
  const plan = loadPlan();
  console.log(`[plan] ${plan.majorName} ${plan.grade} (v${plan.version})`);
  console.log(`[plan] 节点 ${plan.stats.nodeCount} / 边 ${plan.stats.edgeCount}`);
  if (!plan.validation.ok) {
    console.error('[plan] 数据校验失败，拒绝启动：');
    plan.validation.errors.forEach((e) => console.error('  - ' + e));
    process.exit(1);
  }
  console.log('[plan] 学分守恒校验通过 ✓');

  server.listen(PORT, '127.0.0.1', () => {
    console.log(`\nJavis 服务已启动: http://127.0.0.1:${PORT}`);
    console.log(`图谱页面:        http://127.0.0.1:${PORT}/`);
  });
}

module.exports = { server, buildGraph, loadPlan };
