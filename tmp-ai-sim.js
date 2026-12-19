const core=require('./packages/kg-core/src');
const {MockProvider}=require('./packages/providers/src/mock/mock-provider');
const base=require('./infra/seed/plan/zstu-2024-0809/extracted.fixed.json');
const E=[
['58094','58116',.95,'课程设计依赖同名理论课',['zstu-plan']],
['62647','62612',.95,'课程设计依赖同名理论课',['zstu-plan']],
['58095','58114',.95,'课程设计依赖同名理论课',['zstu-plan']],
['58142','58100',.95,'课程设计依赖同名理论课',['zstu-plan']],
['58056','58082',.95,'课程设计依赖同名理论课',['zstu-plan']],
['58144','58145',.95,'课程设计依赖同名理论课',['zstu-plan']],
['58058','58085',.95,'课程设计依赖同名理论课',['zstu-plan']],
['58112','58119',.95,'课程设计依赖同名理论课',['zstu-plan']],
['58007','58086',.95,'课程设计依赖同名理论课',['zstu-plan']],
['58098','58117',.95,'课程设计依赖同名理论课',['zstu-plan']],
['62500','62647',.90,'数据结构需要编程基础',['cs61b','cs61c','cs162','ossu']],
['62500','58144',.86,'面向对象程序设计需要编程基础',['cs61b','ossu']],
['62500','58056',.90,'操作系统需要 C 语言编程',['cs162','mit-6s081']],
['62647','58056',.93,'操作系统需要数据结构',['cs162']],
['62647','58095',.93,'算法导论需要数据结构',['cs170']],
['62611','58095',.90,'算法需要离散数学',['cs170','ossu']],
['62500','58098',.78,'数据库需要编程基础',['cs186']],
['62647','58098',.85,'数据库需要数据结构',['cs186']],
['62500','62521',.82,'计算机组成原理需要 C 编程',['cs61c']],
['62647','62521',.78,'计算机组成原理需要数据结构基础',['cs61c']],
['58144','58150',.80,'软件工程需要面向对象基础',['ossu']],
['62500','58150',.75,'软件工程需要编程基础',['ossu']],
['58144','58158',.74,'移动应用开发需要面向对象基础',['ossu']],
['58007','58113',.80,'数据信息安全需要计算机网络',['ossu']],
['58007','58154',.80,'网络智能应用实践需要计算机网络',['ossu']],
['58112','58146',.85,'嵌入式系统需要单片机基础',['zstu-plan']],
['58112','58155',.80,'物联网技术需要单片机基础',['zstu-plan','ossu']],
['58056','58147',.80,'嵌入式智能体实践需要操作系统',['zstu-plan']],
['58146','58147',.82,'嵌入式智能体实践需要嵌入式系统',['zstu-plan']],
['58156','58006',.80,'数字图像处理需要信号与信息处理',['zstu-plan']],
['58156','58163',.85,'音视频信号处理需要信号与信息处理',['zstu-plan']],
['58163','58140',.80,'多媒体处理实践需要音视频信号处理',['zstu-plan']],
['58006','58068',.82,'机器视觉需要数字图像处理',['zstu-plan']],
['58142','58068',.84,'机器视觉需要机器学习',['cs189']],
['58142','58162',.82,'自然语言处理需要机器学习',['cs189','ossu']],
['58142','58148',.93,'强化学习需要机器学习',['cs285']],
['58142','58134',.85,'多模态数据挖掘需要机器学习',['ossu']],
['58142','58152',.82,'数据挖掘实践需要机器学习',['ossu']],
['58142','58151',.88,'深度学习实践需要机器学习',['cs189','ossu']],
['58142','58149',.85,'人工智能综合实践需要机器学习',['zstu-plan']],
['58142','58074',.78,'知识图谱需要机器学习',['zstu-plan']],
['58151','58149',.80,'人工智能综合实践需要深度学习实践',['zstu-plan']],
['58098','58152',.82,'数据仓库实践需要数据库',['zstu-plan']],
['58142','58157',.75,'信息检索需要机器学习',['zstu-plan']],
['58098','58157',.78,'信息检索需要数据库',['zstu-plan']],
['58101','58153',.82,'图形智能应用需要计算机图形学',['zstu-plan']],
['58142','58153',.78,'图形智能应用需要机器学习',['zstu-plan']],
['58101','58071',.78,'混合现实需要计算机图形学',['zstu-plan']],
['63522','63523',.98,'高等数学 A1 → A2 顺序课程',['zstu-plan','ossu']],
['63522','63519',.90,'概率论需要微积分基础',['ossu']],
['63564','58142',.93,'机器学习需要线性代数',['cs189']],
['63519','58142',.92,'机器学习需要概率论',['cs189']],
['63523','58142',.85,'机器学习需要多元微积分',['cs189']],
['62647','58142',.82,'机器学习需要数据结构与编程基础',['cs189']],
['63564','58101',.85,'计算机图形学需要线性代数',['ossu']],
['63523','58059',.80,'计算方法需要微积分基础',['ossu']],
['63564','58059',.85,'计算方法需要线性代数',['ossu']],
['63519','58903',.92,'随机过程基础需要概率论',['zstu-plan']],
['00997','00998',.95,'劳动教育实践是劳动教育的实践环节',['zstu-plan']],
['03509','03510',.95,'身体素质课 1 → 2 顺序课程',['zstu-plan']],
['07506','07507',.95,'形势与政策同名分阶段课程',['zstu-plan']],
['07507','07508',.95,'形势与政策同名分阶段课程',['zstu-plan']],
['07508','07509',.95,'形势与政策同名分阶段课程',['zstu-plan']],
['07509','07510',.95,'形势与政策同名分阶段课程',['zstu-plan']],
['07510','07511',.95,'形势与政策同名分阶段课程',['zstu-plan']],
['07511','07512',.95,'形势与政策同名分阶段课程',['zstu-plan']],
['07512','07513',.95,'形势与政策同名分阶段课程',['zstu-plan']],
['75005','74523',.82,'毛概需要马克思主义基本原理',['zstu-plan']],
['74523','74522',.85,'习近平新时代中国特色社会主义思想概论需要毛概',['zstu-plan']],
['74520','74523',.78,'毛概需要中国近现代史纲要',['zstu-plan']],
['62725','58016',.78,'人工智能基础需要计算机类学科导论',['zstu-plan']],
['58016','58142',.82,'机器学习需要人工智能基础',['zstu-plan']],
['58058','58142',.75,'机器学习需要 Python 编程基础',['cs189']],
['58089','58133',.85,'专业实习需要认知实习',['zstu-plan']],
['58133','58042',.82,'毕业设计需要专业实习',['zstu-plan']],
['58149','58042',.82,'毕业设计需要人工智能综合实践',['zstu-plan']],
['04509','04510',.80,'就业指导需要生涯规划',['zstu-plan']],
['58007','58155',.78,'物联网技术需要计算机网络',['ossu']],
['63519','58056',.78,'操作系统需要概率论基础',['cs162']],
];
const plan=JSON.parse(JSON.stringify(base));
for(const [from,to,confidence,reason,sourceIds] of E) plan.edges.push({from,to,type:'PREREQ',confidence,inferred:true,ai:true,reason,sourceIds});
const byId=new Map(plan.nodes.map(n=>[n.id,n]));
const ai=plan.edges.filter(e=>e.ai);
console.log('edges',E.length,'prereq',plan.edges.filter(e=>e.type==='PREREQ').length,'cycles',core.findPrereqCycles(plan.edges).length);
// duplicates
const seen=new Set(); let dup=0; for(const [a,b] of E){const k=a+'>'+b;if(seen.has(k)){console.log('DUP',k);dup++}seen.add(k)} console.log('dups',dup);
for(const u of ['demo-freshman','demo-junior','demo-warning']){
 const rec=MockProvider.getRecords(u);
 const r=core.recommendCourses(plan,rec,{limit:8});
 console.log('\n==',u,'candidates',r.meta.candidates,'items',r.items.length);
 console.log(r.items.map(it=>it.semester+':'+it.name+(it.failed?'(挂)':'')+(it.ongoing?'(在修)':'')+(it.unmetPrereqs.length?'[缺'+it.unmetPrereqs.join('/')+']':'')).join(' | '));
 console.log('blocked',r.blockedPreview.map(b=>b.name+'('+b.semester+')<-'+b.unmetPrereqs.join('/')).join(' ; '));
 // routes: for each recommended course choose latest direct prereq earlier semester
 const routePairs=[];
 for(const it of r.items){
   const preds=plan.edges.filter(e=>e.type==='PREREQ'&&e.to===it.courseId)
     .map(e=>({e,from:byId.get(e.from)})).filter(x=>x.from&&x.from.semester<it.semester)
     .sort((a,b)=>(b.from.semester-a.from.semester)||(b.e.confidence-a.e.confidence)||String(a.e.from).localeCompare(String(b.e.from)));
   if(preds.length) routePairs.push(preds[0]);
 }
 console.log('routes',routePairs.map(x=>byId.get(x.e.from).name+'('+byId.get(x.e.from).semester+')→'+byId.get(x.e.to).name+'('+byId.get(x.e.to).semester+')').join(' | '));
}
// certificate: all edges from->to semesters
console.log('\nreverse semester edges',plan.edges.filter(e=>e.type==='PREREQ'&&byId.get(e.from)&&byId.get(e.to)&&byId.get(e.from).semester>byId.get(e.to).semester).map(e=>e.from+'>'+e.to).length);
