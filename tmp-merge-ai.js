const fs = require('fs');
const path = require('path');
const planPath = path.join('infra/seed/plan/zstu-2024-0809/extracted.fixed.json');
const aiPath = path.join('infra/seed/plan/zstu-2024-0809/ai-prereq.json');
const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
const ai = JSON.parse(fs.readFileSync(aiPath, 'utf8'));
const byId = new Map(plan.nodes.map((n) => [n.id, n]));
const seen = new Set(plan.edges.filter((e) => e.type === 'PREREQ').map((e) => e.from + '>' + e.to));
let added = 0;
const aiEdges = [];
for (const e of ai.edges) {
  const key = e.from + '>' + e.to;
  if (seen.has(key)) continue;
  if (!byId.has(e.from) || !byId.has(e.to)) throw new Error('unknown course ' + key);
  if (byId.get(e.from).kind !== 'course' || byId.get(e.to).kind !== 'course') throw new Error('not course ' + key);
  seen.add(key);
  plan.edges.push({
    from: e.from,
    fromKind: 'course',
    to: e.to,
    toKind: 'course',
    type: 'PREREQ',
    confidence: e.confidence,
    inferred: true,
    ai: true,
    basis: e.basis,
    sourceIds: e.sourceIds,
    reason: e.reason,
    evidence: e.evidence,
  });
  aiEdges.push(e);
  added++;
}
const prereq = plan.edges.filter((e) => e.type === 'PREREQ');
plan.stats.edgeCount = plan.edges.length;
plan.aiPrereq = {
  version: ai.version,
  generatedAt: ai.generatedAt,
  method: ai.method,
  sourceCount: ai.sources.length,
  edgeCount: prereq.filter((e) => e.ai).length,
  sources: ai.sources,
  skipped: ai.skipped,
};
fs.writeFileSync(planPath, JSON.stringify(plan, null, 2) + '\n', 'utf8');
console.log('added', added, 'prereq total', prereq.length, 'edges total', plan.edges.length, 'stats', plan.stats.edgeCount);
