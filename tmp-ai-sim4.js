const core=require('./packages/kg-core/src');
const {MockProvider}=require('./packages/providers/src/mock/mock-provider');
const base=require('./infra/seed/plan/zstu-2024-0809/extracted.fixed.json');
const ai=require('./infra/seed/plan/zstu-2024-0809/ai-prereq.json');
const plan=JSON.parse(JSON.stringify(base));
const seen=new Set(plan.edges.filter(e=>e.type==='PREREQ').map(e=>e.from+'>'+e.to));
for(const e of ai.edges){const k=e.from+'>'+e.to;if(seen.has(k))continue;seen.add(k);plan.edges.push({from:e.from,to:e.to,type:'PREREQ',confidence:e.confidence,inferred:true,ai:true,reason:e.reason,basis:e.basis,sourceIds:e.sourceIds,evidence:e.evidence});}
const byId=new Map(plan.nodes.map(n=>[n.id,n]));
console.log('prereq',plan.edges.filter(e=>e.type==='PREREQ').length);
for(const u of ['demo-freshman','demo-junior','demo-warning']){
 const rec=MockProvider.getRecords(u);
 const r=core.recommendCourses(plan,rec,{limit:8});
 console.log('\n==',u);
 console.log(r.items.map(it=>it.semester+':'+it.name+(it.failed?'(挂)':'')).join(' | '));
 const ids=new Set(r.items.map(i=>i.courseId));
 const direct=plan.edges.filter(e=>e.type==='PREREQ'&&ids.has(e.from)&&ids.has(e.to));
 console.log('direct rec-rec',direct.map(e=>byId.get(e.from).name+'('+byId.get(e.from).semester+')→'+byId.get(e.to).name+'('+byId.get(e.to).semester+')').join(' | '));
 // for each rec, prerequisites from any
 for(const it of r.items){
   const preds=plan.edges.filter(e=>e.type==='PREREQ'&&e.to===it.courseId).map(e=>byId.get(e.from)).filter(Boolean).filter(p=>p.semester<it.semester);
   if(preds.length) console.log('  ',it.name,'<-',preds.map(p=>p.name+'('+p.semester+')').join('/'));
 }
}
