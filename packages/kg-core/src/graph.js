/**
 * 图算法：先修闭包、后继查询
 *
 * 图规模实测约 110 节点 / 110 边，全内存计算即可，
 * 无需数据库递归查询，也无需图数据库。
 */

/** 建立邻接表（只取指定类型的边） */
function buildAdjacency(edges, type) {
  const fwd = new Map(); // from -> [to]
  const rev = new Map(); // to -> [from]
  for (const e of edges) {
    if (type && e.type !== type) continue;
    if (!fwd.has(e.from)) fwd.set(e.from, []);
    fwd.get(e.from).push(e.to);
    if (!rev.has(e.to)) rev.set(e.to, []);
    rev.get(e.to).push(e.from);
  }
  return { fwd, rev };
}

/**
 * 求某节点的全部先修（前驱）闭包。
 * 用于交互：点某门课，高亮"要学这门，得先过哪些"。
 * @returns {string[]} 包含间接先修的 id 列表（不含自身）
 */
function prereqClosure(nodeId, edges, maxDepth = 8) {
  const { rev } = buildAdjacency(edges, 'PREREQ');
  const seen = new Set();
  const queue = [{ id: nodeId, depth: 0 }];
  const out = [];

  while (queue.length) {
    const { id, depth } = queue.shift();
    if (depth >= maxDepth) continue;
    const parents = rev.get(id) || [];
    for (const p of parents) {
      if (seen.has(p)) continue;
      seen.add(p);
      out.push(p);
      queue.push({ id: p, depth: depth + 1 });
    }
  }
  return out;
}

/**
 * 求某节点的全部后继（学完这门之后可以学什么）。
 * 用于"这门课解锁了什么"。
 */
function dependents(nodeId, edges, maxDepth = 8) {
  const { fwd } = buildAdjacency(edges, 'PREREQ');
  const seen = new Set();
  const queue = [{ id: nodeId, depth: 0 }];
  const out = [];

  while (queue.length) {
    const { id, depth } = queue.shift();
    if (depth >= maxDepth) continue;
    const children = fwd.get(id) || [];
    for (const c of children) {
      if (seen.has(c)) continue;
      seen.add(c);
      out.push(c);
      queue.push({ id: c, depth: depth + 1 });
    }
  }
  return out;
}

/**
 * 找出「因先修未通过而被阻塞」的课程。
 * 这是"我还差什么"里最有价值的一条：不是没修，而是卡住了。
 */
function blockedByPrereq(nodes, edges, records) {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const blocked = [];

  for (const n of nodes) {
    if (n.kind !== 'course') continue;
    const rec = records[n.id];
    // 只看还没通过的课
    if (rec && (rec.status === 'passed' || rec.status === 'ongoing')) continue;

    const parents = prereqClosure(n.id, edges, 2);
    const unmet = parents.filter((pid) => {
      const p = nodeMap.get(pid);
      const pr = records[pid];
      if (!p || !pr) return true;
      return pr.status !== 'passed';
    });
    if (unmet.length) {
      blocked.push({ courseId: n.id, name: n.name, unmetPrereq: unmet });
    }
  }
  return blocked;
}

/** 检测先修环。培养计划应是 DAG，出现环说明数据或推导有误。 */
function findPrereqCycles(edges) {
  const { fwd } = buildAdjacency(edges, 'PREREQ');
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map();
  const cycles = [];
  const stack = [];

  function dfs(id) {
    color.set(id, GRAY);
    stack.push(id);
    for (const next of fwd.get(id) || []) {
      if (color.get(next) === GRAY) {
        const i = stack.indexOf(next);
        cycles.push(stack.slice(i).concat(next));
      } else if ((color.get(next) || WHITE) === WHITE) {
        dfs(next);
      }
    }
    stack.pop();
    color.set(id, BLACK);
  }

  const ids = new Set();
  for (const e of edges) {
    if (e.type === 'PREREQ') {
      ids.add(e.from);
      ids.add(e.to);
    }
  }
  for (const id of ids) {
    if ((color.get(id) || WHITE) === WHITE) dfs(id);
  }
  return cycles;
}

module.exports = { buildAdjacency, prereqClosure, dependents, blockedByPrereq, findPrereqCycles };
