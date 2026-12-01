import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.mjs';
import { saveSkill, setSkillAgents } from '../src/skills.mjs';
import { collectorPackage, collectorPermission, approveCollectorSkill, collectorSkillStatus, collectorCapability, assertCollectorCapability, replaceSkillFiles, validateCollectorSkillIds, credentialKeys, saveCollectorCredential, collectorCredentials, collectorCredentialDisplay, retireBuiltinCollectors } from '../src/collector-skills.mjs';
function fixture() {
  const db = openDatabase(join(mkdtempSync(join(tmpdir(),'collector-cap-')),'db.sqlite'));
  const id = saveSkill(db, { name:'test-collector', description:'test-only fixture', body:'Use scripts/fetch.sh', agents:['collector'] });
  replaceSkillFiles(db,id,[{path:'scripts/fetch.sh',content:'printf \"%s\\n\" \"test fixture\"'}]);
  return {db,id};
}
function approve(db,id,keys=[]) { return approveCollectorSkill(db,id,{ version:collectorPackage(db,id).version,scripts:['scripts/fetch.sh'],keys }); }
test('collector qualification requires enabled role and host-owned content approval',()=>{
 const {db,id}=fixture();
 assert.equal(collectorSkillStatus(db,id).reason,'skill_approval_required');
 approve(db,id);
 assert.equal(collectorSkillStatus(db,id).available,true);
 assert.deepEqual(validateCollectorSkillIds(db,[id,id]),[id]);
 assert.throws(()=>validateCollectorSkillIds(db,[]),{code:'collector_skill_required'});
 setSkillAgents(db,id,['writer']);
 assert.equal(collectorSkillStatus(db,id).reason,'collector_role_required');
 db.close();
});
test('package replacement removes stale files and revokes old approval',()=>{
 const {db,id}=fixture(); approve(db,id); const cap=collectorCapability(db,id);
 replaceSkillFiles(db,id,[{path:'scripts/new.sh',content:'printf \"%s\\n\" 2'}]);
 assert.deepEqual(collectorPackage(db,id).files.map(f=>f.path),['scripts/new.sh']);
 assert.equal(collectorPermission(db,id).approved,false);
 assert.throws(()=>assertCollectorCapability(db,cap),{code:'skill_approval_required'});
 assert.throws(()=>approveCollectorSkill(db,id,{version:cap.version,scripts:['scripts/new.sh']}),{code:'skill_version_changed'});
 db.close();
});
test('hash covers auxiliary shell scripts and instructions, not just entrypoint',()=>{
 const {db,id}=fixture();
 replaceSkillFiles(db,id,[...collectorPackage(db,id).files,{path:'scripts/helper.sh',content:'printf "%s\\n" "helper version 1"'}]);
 approve(db,id);const cap=collectorCapability(db,id);
 db.prepare('UPDATE skill_files SET content=? WHERE skill_id=? AND path=?').run('printf "%s\\n" "helper version 2"',id,'scripts/helper.sh');
 assert.notEqual(collectorPackage(db,id).version,cap.version);
 assert.throws(()=>assertCollectorCapability(db,cap),{code:'skill_approval_required'});
 approve(db,id);const updated=collectorCapability(db,id);
 db.prepare('UPDATE skills SET body=? WHERE id=?').run('Changed instructions',id);
 assert.notEqual(collectorPackage(db,id).version,updated.version);
 assert.throws(()=>assertCollectorCapability(db,updated),{code:'skill_approval_required'});
 db.close();
});
test('entrypoint approval cannot select absent, escaping, or arbitrary interpreter files',()=>{
 const {db,id}=fixture();
 const legacy=['scripts/fetch.py','scripts/fetch.mjs','scripts/fetch.js','scripts/fetch.go'];
 replaceSkillFiles(db,id,[...collectorPackage(db,id).files,...legacy.map(path=>({path,content:'legacy entrypoint must not execute'})),{path:'fetch.sh',content:'printf 1'}]);
 const version=collectorPackage(db,id).version;
 for(const script of ['../host.sh','/etc/passwd','scripts/missing.sh','scripts/../fetch.sh','scripts/fetch.sh\u0000','fetch.sh',...legacy]) {
   assert.throws(()=>approveCollectorSkill(db,id,{version,scripts:[script]}),undefined,script);
 }
 assert.equal(collectorPermission(db,id).approved,false);
 approve(db,id);assert.deepEqual(collectorPermission(db,id).scripts,['scripts/fetch.sh']);
 assert.throws(()=>replaceSkillFiles(db,id,[{path:'scripts/a.sh',content:'a'},{path:'scripts/a.sh',content:'b'}]),{code:'invalid_skill_package'});
 db.close();
});
test('stored legacy or missing entrypoint approvals cannot execute or auto-migrate',()=>{
 const legacy=['scripts/fetch.py','scripts/fetch.mjs','scripts/fetch.js','scripts/fetch.go'];
 for(const scripts of [...legacy.map(path=>[path]),['scripts/missing.sh'],['scripts/fetch.sh','scripts/fetch.py']]){
  const {db,id}=fixture();
  replaceSkillFiles(db,id,[...collectorPackage(db,id).files,...legacy.map(path=>({path,content:'legacy entrypoint must not execute'}))]);
  const version=collectorPackage(db,id).version,scriptsJson=JSON.stringify(scripts);
  db.prepare('INSERT INTO collector_skill_approvals(skill_id,package_hash,scripts_json,keys_json,approved_at) VALUES(?,?,?,?,?)').run(id,version,scriptsJson,'[]','legacy-approval');
  const before=db.prepare('SELECT * FROM collector_skill_approvals WHERE skill_id=?').get(id);
  assert.equal(collectorPermission(db,id).approved,false);
  assert.equal(collectorSkillStatus(db,id).available,false);
  assert.equal(collectorSkillStatus(db,id).reason,'shell_entrypoint_required');
  assert.throws(()=>collectorCapability(db,id),{code:'shell_entrypoint_required'});
  assert.deepEqual(db.prepare('SELECT * FROM collector_skill_approvals WHERE skill_id=?').get(id),before);
  db.close();
 }
});
test('per-skill secrets encrypted and only explicitly permitted keys are injected',()=>{
 const {db,id}=fixture();approve(db,id,['API_TOKEN']);const cap=collectorCapability(db,id);
 assert.throws(()=>collectorCredentials(db,cap,{secret:'test-secret'}),{code:'credential_required'});
 saveCollectorCredential(db,id,'API_TOKEN','long-private-test-token',{secret:'test-secret'});
 assert.deepEqual(collectorCredentials(db,cap,{secret:'test-secret'}),{API_TOKEN:'long-private-test-token'});
 assert.doesNotMatch(db.prepare('SELECT encrypted_value FROM collector_skill_credentials').get().encrypted_value,/long-private/);
 assert.doesNotMatch(JSON.stringify(collectorCredentialDisplay(db,id,{secret:'test-secret'})),/long-private/);
 assert.throws(()=>saveCollectorCredential(db,id,'OTHER','x',{secret:'test-secret'}),{code:'credential_not_permitted'});
 for(const name of ['PATH','NODE_OPTIONS','PYTHONPATH','REACH_CREDENTIAL_KEY','HTTP_PROXY','LLM_API_KEY']) assert.throws(()=>credentialKeys([name]),{code:'invalid_credential_key'});
 db.close();
});
test('legacy migration pauses once without changing references or schedule',()=>{
 const {db,id}=fixture();
 db.prepare("INSERT INTO users(id,name,token_hash,created_at) VALUES('user','owner','hash','now')").run();
 db.prepare("INSERT INTO connectors(id,name,kind,created_at) VALUES('legacy','old source','rss','now')").run();
 db.prepare(`INSERT INTO channels(id,user_id,name,prompt,schedule_json,connector_ids_json,created_at,updated_at) VALUES('channel','user','old','p','{"mon":["07:00"]}','["legacy"]','now','now')`).run();
 retireBuiltinCollectors(db);
 let c=db.prepare("SELECT * FROM channels WHERE id='channel'").get();
 assert.equal(c.enabled,0);assert.equal(c.collection_paused_reason,'collector_skill_required');
 assert.equal(c.connector_ids_json,'["legacy"]');assert.equal(c.schedule_json,'{"mon":["07:00"]}');
 assert.equal(db.prepare("SELECT enabled FROM connectors WHERE id='legacy'").get().enabled,0);
 approve(db,id); db.prepare("UPDATE channels SET collector_skill_ids_json=?,enabled=1 WHERE id='channel'").run(JSON.stringify([id]));
 retireBuiltinCollectors(db);c=db.prepare("SELECT * FROM channels WHERE id='channel'").get();assert.equal(c.enabled,1);
 db.close();
});
