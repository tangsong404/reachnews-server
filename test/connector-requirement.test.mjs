/** Replacement for retired adapter-selection contracts: real HTTP Skill migration. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,existsSync} from 'node:fs';
import {skillZip} from './helpers/skill-zip.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {openDatabase} from '../src/db.mjs';
import {createUser} from '../src/domain.mjs';
import {seedCollectorSkills,TEST_COLLECTORS} from './helpers/collector-fixture.mjs';
let child,base,token,cookie,file,skillRoot;
const call=async(method,path,input)=>{
 const r=await fetch(base+path,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:input===undefined?undefined:JSON.stringify(input)});return {status:r.status,body:await r.json()};
};
const admin=async(path,input)=>fetch(base+path,{method:'POST',redirect:'manual',headers:{cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(input)});
test.before(async()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-contract-'));file=join(root,'db.sqlite');skillRoot=join(root,'skills');const db=openDatabase(file);
 createUser(db,{name:'owner',password:'password-123'});seedCollectorSkills(db);db.close();
 child=spawn(process.execPath,['src/server.mjs'],{cwd:process.cwd(),env:{...process.env,DB_PATH:file,PORT:'5231',ITEM_ROOT:join(root,'items'),SKILL_ROOT:skillRoot,REACH_CREDENTIAL_KEY:'test-secret'},stdio:['ignore','pipe','inherit']});
 await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw new Error('test server exited before ready');})]);base='http://127.0.0.1:5231';
 token=(await call('POST','/api/v1/login',{username:'owner',password:'password-123'})).body.token;
 cookie=(await fetch(base+'/admin/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'owner',password:'password-123'})})).headers.get('set-cookie');
});
test.after(()=>child?.kill());
test('new collector enumeration is safe, old directory is empty',async()=>{
 const list=await call('GET','/api/v1/collector-skills');assert.equal(list.status,200);assert.equal(list.body.items.length,3);
 for(const s of list.body.items){assert.equal(s.available,true);assert.equal(typeof s.description,'string');assert.equal(s.body,undefined);assert.equal(s.keys,undefined);assert.equal(s.scripts,undefined);}
 const connectors=(await call('GET','/api/v1/connectors')).body.items;
 assert.equal(connectors.length,3);
 for(const c of connectors){assert.equal(c.body,undefined);assert.equal(c.scripts,undefined);assert.ok(Array.isArray(c.keys));assert.equal(c.connected,true);}
});
test('connector page retains product name and import/actions keep connector context',async()=>{
 const page=await fetch(base+'/admin/connectors',{headers:{cookie}});assert.equal(page.status,200);const html=await page.text();assert.match(html,/<h1>连接器<\/h1>/);assert.match(html,/上传连接器/);assert.match(html,/配置/);
 const markdown='---\nname: terminology-connector\ndescription: connector naming test\n---\nRun the approved script.';
 const form=new FormData();form.set('zip',new Blob([skillZip({'terminology-connector/SKILL.md':markdown,'terminology-connector/scripts/fetch.sh':'printf 1'})]),'connector.zip');
 const upload=await fetch(base+'/admin/skills/import?role=collector',{method:'POST',redirect:'manual',headers:{cookie},body:form});assert.match(upload.headers.get('location'),/^\/admin\/connectors/);
 const db=openDatabase(file);const s=db.prepare("SELECT * FROM skills WHERE name='terminology-connector'").get();assert.equal(s.agents,'collector');assert.equal(s.enabled,0);db.close();
 const enabled=await admin(`/admin/skills/${s.id}/toggle`,{});assert.match(enabled.headers.get('location'),/^\/admin\/connectors/);
 const after=await fetch(base+'/admin/connectors',{headers:{cookie}}).then(r=>r.text());assert.match(after,/版本尚未批准/);assert.match(after,/审查批准/);
 const removed=await admin(`/admin/skills/${s.id}/delete`,{});assert.match(removed.headers.get('location'),/^\/admin\/connectors/);
});
test('legacy source mutations are explicit migration errors',async()=>{
 const old=await call('POST','/api/v1/channels',{name:'old',prompt:'p',connectorIds:[TEST_COLLECTORS[0].id]});
 assert.equal(old.status,400);assert.equal(old.body.error.code,'collector_migration_required');
});
test('expanded legacy connectors payload is rejected on mobile and admin creates',async()=>{
 const payload={name:'legacy-expanded',prompt:'p',enabled:false,collectorSkillIds:[],connectors:[{id:'old'}]};
 const mobile=await call('POST','/api/v1/channels',payload);assert.equal(mobile.status,400);assert.equal(mobile.body.error.code,'collector_migration_required');
 const db=openDatabase(file);const owner=db.prepare("SELECT id FROM users WHERE name='owner'").get().id;db.close();
 const adminResult=await fetch(base+'/admin/api/channels',{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({...payload,userId:owner})});assert.equal(adminResult.status,400);assert.equal((await adminResult.json()).error.code,'collector_migration_required');
});
test('JSON admin user creation defaults free and cannot inherit low-level admin default',async()=>{
 const result=await fetch(base+'/admin/api/users',{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({name:'json-created-free',password:'temporary-password',tier:'admin'})});assert.equal(result.status,201);
 const db=openDatabase(file);assert.equal(db.prepare("SELECT tier FROM users WHERE name='json-created-free'").get().tier,'free');db.close();
});
test('SSR save of paused unbound channel retains visible configuration reason',async()=>{
 const draft=await call('POST','/api/v1/channels',{name:'ssr-draft',prompt:'p',enabled:false,collectorSkillIds:[]});assert.equal(draft.status,201);
 const result=await admin(`/admin/channels/${draft.body.id}/edit`,{name:'ssr-draft',prompt:'p',enabled:'0',collectorSkillIds:''});assert.equal(result.status,303);
 const after=(await call('GET',`/api/v1/channels/${draft.body.id}`)).body;
 assert.equal(after.enabled,false);assert.equal(after.collectionStatus.pausedReason,'collector_skill_required');
 const html=await fetch(base+`/admin/channels/${draft.body.id}`,{headers:{cookie}}).then(r=>r.text());assert.match(html,/采集已暂停/);
 const patched=await call('PATCH',`/api/v1/channels/${draft.body.id}`,{enabled:false,collectorSkillIds:[]});assert.equal(patched.status,200);assert.equal(patched.body.collectionStatus.pausedReason,'collector_skill_required');
});
test('active channels require approved selected Skills, paused drafts can be empty',async()=>{
 for(const ids of [undefined,[]]){const r=await call('POST','/api/v1/channels',{name:'missing',prompt:'p',collectorSkillIds:ids});assert.equal(r.status,400);assert.equal(r.body.error.code,'collector_skill_required');}
 const bad=await call('POST','/api/v1/channels',{name:'bad',prompt:'p',collectorSkillIds:['absent']});assert.equal(bad.body.error.code,'invalid_collector_skill');
 const draft=await call('POST','/api/v1/channels',{name:'draft',prompt:'p',enabled:false,collectorSkillIds:[]});assert.equal(draft.status,201);assert.equal(draft.body.enabled,false);
 const enable=await call('PATCH',`/api/v1/channels/${draft.body.id}`,{enabled:true});assert.equal(enable.status,400);
 for(const enabled of [1,'true','1',{},[]]){const r=await call('PATCH',`/api/v1/channels/${draft.body.id}`,{enabled});assert.equal(r.status,400);assert.equal(r.body.error.code,'invalid_input');}
 assert.equal((await call('GET',`/api/v1/channels/${draft.body.id}`)).body.enabled,false);
});
test('Skill approval revocation pauses channels without deleting selection/history',async()=>{
 const skill=TEST_COLLECTORS[1];const create=await call('POST','/api/v1/channels',{name:'approval-linked',prompt:'p',collectorSkillIds:[skill.id],schedule:{mon:['08:00']}});assert.equal(create.status,201);
 const revoke=await admin(`/admin/skills/${skill.id}/revoke`,{});assert.equal(revoke.status,303);
 const c=(await call('GET',`/api/v1/channels/${create.body.id}`)).body;assert.equal(c.enabled,false);assert.deepEqual(c.collectorSkillIds,[skill.id]);assert.deepEqual(c.schedule,{mon:['08:00']});assert.ok(c.collectionStatus.pausedReason);
 const r=await call('POST','/api/v1/channels',{name:'invalidated',prompt:'p',collectorSkillIds:[skill.id]});assert.equal(r.status,400);
 const list=(await call('GET','/api/v1/collector-skills')).body.items;assert.equal(list.some(s=>s.id===skill.id),false);
});
test('admin approval and user credential API do not echo secret values',async()=>{
 const skill=TEST_COLLECTORS[0];const db=openDatabase(file);const {collectorPackage}=await import('../src/collector-skills.mjs');const version=collectorPackage(db,skill.id).version;db.close();
 assert.equal((await admin(`/admin/skills/${skill.id}/approve`,{version,scripts:'scripts/fetch.sh',keys:'API_TOKEN'})).status,303);
 const credential='private-test-secret-credential';
 const saved=await call('POST',`/api/v1/connectors/${skill.id}/credentials`,{key:'API_TOKEN',value:credential});
 assert.equal(saved.status,200);assert.deepEqual(saved.body,{key:'API_TOKEN',configured:true});
 const status=await call('GET',`/api/v1/connectors/${skill.id}/credentials`);
 assert.equal(status.status,200);assert.equal(status.body.keys.length,1);assert.deepEqual(status.body.keys[0],{key:'API_TOKEN',configured:true});
 assert.doesNotMatch(JSON.stringify(status.body),/private-test-secret-credential/);
 const html=await fetch(base+`/admin/skills?view=${skill.id}`,{headers:{cookie}}).then(r=>r.text());
 assert.match(html,/1 位用户已连接/);assert.doesNotMatch(html,/private-test-secret-credential/);
 const audit=await fetch(base+'/admin/api/audit',{headers:{cookie}}).then(r=>r.text());assert.doesNotMatch(audit,/private-test-secret-credential/);
 const cleared=await call('DELETE',`/api/v1/connectors/${skill.id}/credentials/API_TOKEN`);
 assert.equal(cleared.status,200);assert.equal(cleared.body.configured,false);
 const after=await call('GET',`/api/v1/connectors/${skill.id}/credentials`);
 assert.equal(after.body.keys[0].configured,false);
});

test('HTTP ZIP import failure preserves DB and old files; replacement removes stale scripts',async()=>{
 const markdown='---\nname: test-import\ndescription: noncollector import regression\n---\nRead the test script.';
 const upload=async files=>{const form=new FormData();form.set('zip',new Blob([skillZip(files)]),'skill.zip');return fetch(base+'/admin/skills/import',{method:'POST',redirect:'manual',headers:{cookie},body:form});};
 assert.equal((await upload({'test-import/SKILL.md':markdown,'test-import/scripts/old.py':'print(1)'})).status,303);
 const before=readFileSync(join(skillRoot,'test-import/scripts/old.py'),'utf8');
 const rejected=await upload({'test-import/SKILL.md':markdown,'test-import/scripts/x.py':'x','test-import/scripts/x.py/y.py':'y'});
 assert.match(decodeURIComponent(rejected.headers.get('location')),/error=/);
 assert.equal(readFileSync(join(skillRoot,'test-import/scripts/old.py'),'utf8'),before);
 let db=openDatabase(file);const id=db.prepare("SELECT id FROM skills WHERE name='test-import'").get().id;assert.deepEqual(db.prepare('SELECT path FROM skill_files WHERE skill_id=?').all(id).map(r=>r.path),['scripts/old.py']);db.close();
 assert.equal((await upload({'test-import/SKILL.md':markdown,'test-import/scripts/new.py':'print(2)'})).status,303);
 assert.equal(existsSync(join(skillRoot,'test-import/scripts/old.py')),false);assert.equal(readFileSync(join(skillRoot,'test-import/scripts/new.py'),'utf8'),'print(2)');
 db=openDatabase(file);assert.deepEqual(db.prepare('SELECT path FROM skill_files WHERE skill_id=?').all(id).map(r=>r.path),['scripts/new.py']);db.close();
});
