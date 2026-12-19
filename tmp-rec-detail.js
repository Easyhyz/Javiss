const core=require('./packages/kg-core/src');
const {MockProvider}=require('./packages/providers/src/mock/mock-provider');
const plan=require('./infra/seed/plan/zstu-2024-0809/extracted.fixed.json');
for(const u of ['demo-junior','demo-warning']){
 const r=core.recommendCourses(plan,MockProvider.getRecords(u),{limit:10});
 console.log('==',u,'candidates',r.meta.candidates);
 r.items.forEach((it,i)=>console.log(i,it.semester,it.name,it.score,'failed',it.failed,'ongoing',it.ongoing,it.reasons.join(' / ')));
 console.log('blocked',r.blockedPreview.map(b=>b.name+' <- '+b.unmetPrereqs.join(',')).join(' | '));
}
const f=core.recommendCourses(plan,MockProvider.getRecords('demo-freshman'),{limit:10});
console.log('== freshman'); f.items.forEach((it,i)=>console.log(i,it.semester,it.name,it.score));
