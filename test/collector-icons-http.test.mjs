import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{spawn}from'node:child_process';import{once}from'node:events';
import{openDatabase}from'../src/db.mjs';import{createUser,createChannel}from'../src/domain.mjs';import{seedCollectorSkills,TEST_COLLECTORS}from'./helpers/collector-fixture.mjs';
import{collectorPackage,collectorCapability}from'../src/collector-skills.mjs';
const ICON='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#6366f1"/></svg>';
test('admin SVG upload, public image, frontend fields, replacement cache and removal',async()=>{
 const root=mkdtempSync(join(tmpdir(),'icon-http-')),file=join(root,'db.sqlite'),db=openDatabase(file);seedCollectorSkills(db);const id=TEST_COLLECTORS[0].id;
 const user=createUser(db,{name:'owner',password:'password-123'}),ch=createChannel(db,user.id,{name:'icons',collectorSkillIds:[id]});const version=collectorPackage(db,id).version;db.close();
 const child=spawn(process.execPath,['src/server.mjs'],{cwd:process.cwd(),env:{...process.env,DB_PATH:file,PORT:'15483',ITEM_ROOT:join(root,'items'),SKILL_ROOT:join(root,'skills')},stdio:['ignore','pipe','pipe']});
 const base='http://127.0.0.1:15483';
 try{
  await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw new Error('server exited before ready');})]);
  const login=await fetch(base+'/admin/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'owner',password:'password-123'})});const cookie=login.headers.get('set-cookie');
  const mobile=await fetch(base+'/api/v1/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'owner',password:'password-123'})}).then(r=>r.json());
  const get=path=>fetch(base+path,{headers:{authorization:`Bearer ${mobile.token}`}});
  const upload=async(svg,headers={cookie})=>{const form=new FormData();form.set('icon',new Blob([svg],{type:'image/svg+xml'}),'icon.svg');return fetch(base+`/admin/skills/${id}/icon`,{method:'POST',redirect:'manual',headers,body:form});};
  assert.equal((await upload(ICON,{})).status,302);
  const saved=await upload(ICON);assert.equal(saved.status,303);assert.match(saved.headers.get('location'),/ok=/);
  const list=await get('/api/v1/collector-skills').then(r=>r.json());let url=list.items.find(s=>s.id===id).iconUrl;assert.ok(url);assert.equal((await get(`/api/v1/channels/${ch}`).then(r=>r.json())).collectorSkills[0].iconUrl,url);
  const image=await fetch(base+url);assert.equal(image.status,200);assert.match(image.headers.get('content-type'),/image\/svg\+xml/);assert.equal(image.headers.get('x-content-type-options'),'nosniff');assert.match(image.headers.get('content-security-policy'),/sandbox/);assert.match(await image.text(),/<svg/);
  const etag=image.headers.get('etag');assert.equal((await fetch(base+url,{headers:{'if-none-match':etag}})).status,304);assert.equal((await fetch(base+url,{method:'HEAD'})).status,200);
  const rejected=await upload('<svg onload="alert(1)"></svg>');assert.match(rejected.headers.get('location'),/error=/);assert.equal((await get('/api/v1/collector-skills').then(r=>r.json())).items.find(s=>s.id===id).iconUrl,url);
  await upload(ICON.replace('#6366f1','#10b981'));const next=(await get('/api/v1/collector-skills').then(r=>r.json())).items.find(s=>s.id===id).iconUrl;assert.notEqual(next,url);assert.equal((await fetch(base+url,{headers:{'if-none-match':etag}})).status,200);
  const probe=openDatabase(file);assert.equal(collectorPackage(probe,id).version,version);assert.equal(collectorCapability(probe,id).approved,true);probe.close();
  const html=await fetch(base+`/admin/skills?view=${id}`,{headers:{cookie}}).then(r=>r.text());assert.match(html,/采集器图标 · SVG/);assert.match(html,/class="collector-icon"/);
  assert.equal((await fetch(base+`/admin/skills/${id}/icon/delete`,{method:'POST',redirect:'manual',headers:{cookie,'content-type':'application/x-www-form-urlencoded'},body:''})).status,303);
  assert.equal((await get('/api/v1/collector-skills').then(r=>r.json())).items.find(s=>s.id===id).iconUrl,null);assert.equal((await fetch(base+next)).status,404);
 }finally{if(child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done;}}
});
