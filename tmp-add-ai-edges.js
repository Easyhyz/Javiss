const fs=require('fs');
const file='infra/seed/plan/zstu-2024-0809/ai-prereq.json';
const data=JSON.parse(fs.readFileSync(file,'utf8'));
const have=new Set(data.edges.map((e)=>e.from+'>'+e.to));
const add=[];
function E(from,to,fromName,toName,confidence,basis,reason,evidence){
  const k=from+'>'+to; if(have.has(k)) return; have.add(k);
  add.push({from,to,fromName,toName,confidence,basis,sourceIds:['zstu-plan'],reason,evidence});
}
// 形势与政策：培养计划明确每学期 8 学时、每学期考核、总成绩为八个学期平均
const xs=['07506','07507','07508','07509','07510','07511','07512','07513'];
for(let i=0;i<xs.length-1;i++){
  E(xs[i],xs[i+1],'形势与政策','形势与政策',0.86,'plan-sequence',
    '形势与政策按学期连续开设（上一学期 → 下一学期）',
    '培养计划脚注写明：「形势与政策」课每学期 8 学时，每学期考核一次，该课程总成绩为八个学期总成绩的平均成绩。课程号随学期连续变化，因此按学期先后推断为顺序先修。');
}
// 英语 2 → 英语 4
E('73567','73569','英语2','英语4',0.9,'plan-sequence',
  '英语 2 → 英语 4 为培养计划中的后续英语课程',
  '培养计划写明第一、二学期分别开设「英语 2」「英语 4」，两门课按学期递进；本计划未单列英语 1/3。因此把英语 2 作为英语 4 的前置。');
// 思想政治理论课顺序
E('75005','74523','马克思主义基本原理','毛泽东思想和中国特色社会主义理论体系概论',0.8,'plan-sequence',
  '思想政治理论课按培养计划顺序开设（马克思主义基本原理 → 毛概）',
  '培养计划把「马克思主义基本原理」排在第 1 学期、「毛泽东思想和中国特色社会主义理论体系概论」排在第 3 学期；按课程内容与学期先后推断为顺序先修。');
E('74523','74522','毛泽东思想和中国特色社会主义理论体系概论','习近平新时代中国特色社会主义思想概论',0.8,'plan-sequence',
  '思想政治理论课按培养计划顺序开设（毛概 → 习概）',
  '培养计划把「毛泽东思想和中国特色社会主义理论体系概论」排在第 3 学期、「习近平新时代中国特色社会主义思想概论」排在第 4 学期；按课程内容与学期先后推断为顺序先修。');
E('74520','74523','中国近现代史纲要','毛泽东思想和中国特色社会主义理论体系概论',0.78,'plan-sequence',
  '中国近现代史纲要为毛概提供历史背景',
  '培养计划把「中国近现代史纲要」排在第 1 学期、「毛泽东思想和中国特色社会主义理论体系概论」排在第 3 学期；两门课程内容连续，推断为顺序先修。');
data.edges.push(...add);
data.edges.forEach((e,i)=>{ e.order=i+1; });
data.method='由 AI 助手联网检索公开课程先修资料（UC Berkeley CS61B/61C/162/170/186/189/285、MIT 6.S081、OSSU、Teach Yourself CS），再与浙江理工大学 2024 智能科学与技术培养计划的课程号、课程名、开课学期逐门对齐。运行时离线读取本文件，不调用外部模型或接口；只保留与培养计划学期顺序一致的边（同名课程设计除外），并对所有边做环检测。';
data.disclaimer='这些先修关系是 AI 推断，用于学习建议；不是教务系统确认的正式先修要求。';
fs.writeFileSync(file, JSON.stringify(data,null,2)+'\n','utf8');
console.log('added',add.length,'total',data.edges.length);
