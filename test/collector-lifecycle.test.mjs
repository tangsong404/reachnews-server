import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {openDatabase} from '../src/db.mjs';
import {createUser,createChannel,createRun,applyPendingChange,updateChannelCollection,forkChannel,createFollowFromBrief} from '../src/domain.mjs';
import {seedCollectorSkills,TEST_COLLECTORS} from './helpers/collector-fixture.mjs';
import {collectorCapability,collectorPackage,approveCollectorSkill,replaceSkillFiles,assertCollectorCapability} from '../src/collector-skills.mjs';
import {setSkillEnabled,setSkillAgents,deleteSkill} from '../src/skills.mjs';
import {createCollectorWorkspace,destroyCollectorWorkspace} from '../src/collector-shell.mjs';
import {collectorTools} from '../src/collector-tools.mjs';
import {createRecorder} from '../src/trace.mjs';
function fixture(){const root=mkdtempSync(join(tmpdir(),'collector-life-')),db=openDatabase(join(root,'db.sqlite'));seedCollectorSkills(db);const user=createUser(db,{name:'owner'});const id=TEST_COLLECTORS[0].id;return{db,user,id};}
test('a pinned capability cannot hot-swap into newly approved content',()=>{
 const {db,id}=fixture(),old=collectorCapability(db,id);
 replaceSkillFiles(db,id,[{path:'scripts/fetch.py',content:'print("new version")'}]);approveCollectorSkill(db,id,{version:collectorPackage(db,id).version,scripts:['scripts/fetch.py']});
 assert.notEqual(old.version,collectorCapability(db,id).version);assert.throws(()=>assertCollectorCapability(db,old),{code:'skill_permission_changed'});db.close();
});
test('disable, role removal and deletion pause selected channels and cannot auto-resume them',()=>{
 function check(kind){const{db,user,id}=fixture();const ch=createChannel(db,user.id,{name:'life',collectorSkillIds:[id]});
  if(kind==='disable')setSkillEnabled(db,id,false);else if(kind==='role')setSkillAgents(db,id,['writer']);else deleteSkill(db,id);
  let row=db.prepare('SELECT * FROM channels WHERE id=?').get(ch);assert.equal(row.enabled,0);assert.ok(row.collection_paused_reason);assert.deepEqual(JSON.parse(row.collector_skill_ids_json),[id]);
  if(kind==='disable'){setSkillEnabled(db,id,true);row=db.prepare('SELECT * FROM channels WHERE id=?').get(ch);assert.equal(row.enabled,0);}
  db.close();
 }
 for(const kind of ['disable','role','delete'])check(kind);
});
test('pending config cannot enable no-source channel via nonboolean truthiness',()=>{
 const{db,user}=fixture();const ch=createChannel(db,user.id,{name:'paused',enabled:false});
 for(const value of [1,'true',{}]){
  const id=crypto.randomUUID();db.prepare('INSERT INTO pending_changes(id,channel_id,patch_json,status,created_at) VALUES(?,?,?,?,?)').run(id,ch,JSON.stringify({enabled:value}),'approved','now');
  assert.throws(()=>applyPendingChange(db,id),{code:'invalid_input'});assert.equal(db.prepare('SELECT enabled FROM channels WHERE id=?').get(ch).enabled,0);
 }
 db.close();
});
test('failed script followed by empty submission is failure, partial data retains diagnostic',async()=>{
 for(const hasItems of [false,true]){
  const{db,user,id}=fixture();replaceSkillFiles(db,id,[{path:'scripts/fail.py',content:'raise RuntimeError("failed source")'},{path:'scripts/fetch.py',content:`import json\nopen('result.json','w').write(json.dumps(${hasItems?"[{'title':'real fixture','url':'https://example.com/','content':'test evidence'}]":"[]"}))\n`}]);
  approveCollectorSkill(db,id,{version:collectorPackage(db,id).version,scripts:['scripts/fail.py','scripts/fetch.py']});
  const ch=createChannel(db,user.id,{name:'partial',collectorSkillIds:[id]}),runId=createRun(db,ch),cap=collectorCapability(db,id),workspace=createCollectorWorkspace(cap),recorder=createRecorder(db,runId),traceId=recorder.startTrace({role:'collector',label:'test'}),saved=[];
  try{
   const scope=collectorTools({db,runId,cap,workspace,recorder,traceId,saved});await scope.tools[0].execute('read',{});
   assert.equal((await scope.tools[1].execute('fail',{command:'python3',args:['scripts/fail.py']})).isError,true);
   assert.equal((await scope.tools[1].execute('ok',{command:'python3',args:['scripts/fetch.py']})).isError,false);
   assert.equal((await scope.tools[1].execute('denied',{command:'python3',args:['-c','print(1)']})).isError,true);
   await scope.tools[2].execute('save',{path:'result.json'});const result=scope.complete();assert.equal(result.status,hasItems?'partial_failure':'failure');assert.equal(result.failures.length,2);
  }finally{destroyCollectorWorkspace(workspace);db.close();}
 }
});

test('legacy expanded connectors are rejected by all domain mutation boundaries',()=>{
 const{db,user}=fixture();const ch=createChannel(db,user.id,{name:'draft',enabled:false});
 assert.throws(()=>createChannel(db,user.id,{name:'old',enabled:false,connectors:[]}),{code:'collector_migration_required'});
 assert.throws(()=>updateChannelCollection(db,ch,{connectors:[]}),{code:'collector_migration_required'});
 assert.throws(()=>forkChannel(db,user.id,ch,{connectors:[]}),{code:'collector_migration_required'});
 assert.throws(()=>createFollowFromBrief(db,user.id,'missing',{connectors:[]}),{code:'collector_migration_required'});
 const id=crypto.randomUUID();db.prepare('INSERT INTO pending_changes(id,channel_id,patch_json,status,created_at) VALUES(?,?,?,?,?)').run(id,ch,JSON.stringify({connectors:[]}),'approved','now');assert.throws(()=>applyPendingChange(db,id),{code:'collector_migration_required'});db.close();
});
