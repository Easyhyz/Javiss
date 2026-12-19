const fs=require('fs');
const names=['apps/web/public/app.js','apps/web/public/styles.css','apps/web/public/index.html','apps/api/src/server.js','apps/api/src/routes-me.js','packages/providers/src/users-store.js','README.md','change.md','tests/run-all.js'];
for(const f of names){const b=fs.readFileSync(f);const s=b.toString('utf8');if(s.includes('\r\n')){fs.writeFileSync(f,s.replace(/\r\n/g,'\n'),'utf8');console.log('to LF',f);} }
