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
  const id = saveSkill(db, { name:'test-collector', description:'test-only fixture', body:'Use scripts/fetch.py', agents:['collector'] });
  replaceSkillFiles(db,id,[{path:'scripts/fetch.py',content:'print("test fixture")'}]);
  return {db,id};
}
function approve(db,id,keys=[]) { return approveCollectorSkill(db,id,{ version:collectorPackage(db,id).version,scripts:['scripts/fetch.py'],keys }); }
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
 replaceSkillFiles(db,id,[{path:'scripts/new.py',content:'print(2)'}]);
 assert.deepEqual(collectorPackage(db,id).files.map(f=>f.path),['scripts/new.py']);
 assert.equal(collectorPermission(db,id).approved,false);
 assert.throws(()=>assertCollectorCapability(db,cap),{code:'skill_approval_required'});
 assert.throws(()=>approveCollectorSkill(db,id,{version:cap.version,scripts:['scripts/new.py']}),{code:'skill_version_changed'});
 db.close();
});
test('hash covers auxiliary modules and instructions, not just entrypoint',()=>{
 const {db,id}=fixture();approve(db,id); const cap=collectorCapability(db,id);
 db.prepare('UPDATE skills SET body=? WHERE id=?').run('Changed instructions',id);
 assert.notEqual(collectorPackage(db,id).version,cap.version);
 assert.throws(()=>assertCollectorCapability(db,cap),{code:'skill_approval_required'});
 db.close();
});
test('entrypoint approval cannot select absent, escaping, or arbitrary interpreter files',()=>{
 const {db,id}=fixture();const version=collectorPackage(db,id).version;
 for(const script of ['../host.py','/etc/passwd','scripts/missing.py','scripts/../fetch.py','scripts/fetch.py\u0000']) {
   assert.throws(()=>approveCollectorSkill(db,id,{version,scripts:[script]}));
 }
 assert.throws(()=>replaceSkillFiles(db,id,[{path:'scripts/a.py',content:'a'},{path:'scripts/a.py',content:'b'}]),{code:'invalid_skill_package'});
 db.close();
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
