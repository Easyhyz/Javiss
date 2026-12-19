const core=require('./packages/kg-core/src');
const {MockProvider}=require('./packages/providers/src/mock/mock-provider');
const base=require('./infra/seed/plan/zstu-2024-0809/extracted.fixed.json');
const E=require('./tmp-ai-edges.json');
const plan=JSON.parse(JSON.stringify(base));
for(const e of E) plan.edges.push({from:e.from,to:e.to,type:'PREREQ',confidence:e.confidence,inferred:true,ai:true,reason:e.reason,sourceIds:e.sourceIds});
const byId=new Map(plan.nodes.map(n=>[n.id,n]));
// quick custom scoring clone? easier: monkey-patch by editing recommend not possible. Reimplement minimal? Instead print all candidates with current scores for freshman.
const rec=MockProvider.getRecords('demo-freshman');
const r=core.recommendCourses(plan,rec,{limit:50});
console.log('freshman scores >=35');
console.log(r.items.filter(i=>i.score>=35).map(i=>i.semester+':'+i.name+'='+i.score+(i.ongoing?'(ongoing)':'')).join(' | '));
const recJ=MockProvider.getRecords('demo-junior');
const rJ=core.recommendCourses(plan,recJ,{limit:50});
console.log('\njunior scores >=30');
console.log(rJ.items.filter(i=>i.score>=30).map(i=>i.semester+':'+i.name+'='+i.score+(i.ongoing?'(ongoing)':'')).join(' | '));
