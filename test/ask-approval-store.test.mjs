import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { openDatabase } from '../src/db.mjs';
import { createUser, createChannel, createRun, publishBrief, subscribeChannel, ownedChannelCount } from '../src/domain.mjs';
import { ensureAskSchema, enqueueAskMessage, claimAskExecution, readAskConversation, requestAskCancellation, finishAskExecution } from '../src/ask-store.mjs';
import { requestAskApproval, decideAskAction, applyAskApproval, readAskApprovalReceipt } from '../src/ask-actions.mjs';

function setup(t,{subscriber=false,file=false}={}) {
  const root=file?mkdtempSync(join(tmpdir(),'ask-v2-race-')):null;
  const path=root?join(root,'test.sqlite'):':memory:';
  const db=openDatabase(path); t.after(()=>{db.close();if(root){const target=realpathSync(root);assert.ok(target.startsWith(`${realpathSync(tmpdir())}/ask-v2-race-`));rmSync(target,{recursive:true});}}); ensureAskSchema(db);
  const actor=createUser(db,{name:'actor'}),other=createUser(db,{name:'other'});
  const channelId=createChannel(db,subscriber?other.id:actor.id,{name:'Source',enabled:false,published:subscriber});
  const runId=createRun(db,channelId); db.prepare("UPDATE runs SET state='writing' WHERE id=?").run(runId);
  const briefId=publishBrief(db,{runId,channelId,title:'Private brief',sections:[]});
  if(subscriber)subscribeChannel(db,actor.id,channelId);
  const queued=enqueueAskMessage(db,actor.id,briefId,{message:'Help',requestId:'original'});
  const execution=claimAskExecution(db,'first',{leaseMs:600000});
  const scope={userId:actor.id,conversationId:queued.conversation.id,executionId:execution.id};
  let n=0;
  const request=(operation='channel.create',payload={name:'Draft'},extra={})=>{
    const toolCallId=`call-${++n}`;
    return requestAskApproval(db,{...scope,workerToken:'first',toolCallId,operation,payload,
      checkpoint:[{role:'assistant',content:[{type:'toolCall',id:toolCallId,name:'propose_action',arguments:{operation,payload}}]}],...extra});
  };
  const decide=(p,decision='approve',extra={})=>decideAskAction(db,{userId:actor.id,conversationId:scope.conversationId,proposalId:p.id,decision,requestId:`decision-${p.id}`,expectedVersion:p.version,...extra});
  const apply=()=>applyAskApproval(db,{...scope,workerToken:'resume'});
  const exec=()=>db.prepare('SELECT * FROM ask_executions WHERE id=?').get(scope.executionId);
  return {db,path,actor,other,channelId,briefId,scope,request,decide,apply,exec};
}

test('v2 wait releases global slot, blocks same conversation, decision queues original without applying, exactly-once worker apply',t=>{
  const f=setup(t),before=ownedChannelCount(f.db,f.actor.id);
  f.db.prepare('UPDATE channels SET published=1 WHERE id=?').run(f.channelId);
  const p=f.request();
  assert.equal(f.exec().status,'waiting_approval'); assert.equal(f.exec().worker_token,null);
  assert.equal(p.version,1); assert.ok(p.summary); assert.ok(Array.isArray(p.effects)); assert.ok(Array.isArray(p.warnings));
  assert.equal(finishAskExecution(f.db,f.scope.executionId,'first',{assistantText:'must not finish'}),false);
  const later=enqueueAskMessage(f.db,f.actor.id,f.briefId,{message:'later',requestId:'later'});
  assert.equal(claimAskExecution(f.db,'blocked'),null);
  f.db.prepare('UPDATE channels SET published=1 WHERE id=?').run(f.channelId); subscribeChannel(f.db,f.other.id,f.channelId);
  const other=enqueueAskMessage(f.db,f.other.id,f.briefId,{message:'other',requestId:'other'});
  const unrelated=claimAskExecution(f.db,'unrelated',{maxActive:1}); assert.equal(unrelated.id,other.execution.id);
  finishAskExecution(f.db,unrelated.id,'unrelated',{assistantText:'ok'});
  const receipt=f.decide(p); assert.equal(receipt.execution.id,f.scope.executionId); assert.equal(receipt.execution.status,'queued');
  assert.equal(receipt.decisionMessage.kind,'approval_decision'); assert.equal(receipt.decisionMessage.text,'同意');
  assert.equal(ownedChannelCount(f.db,f.actor.id),before);
  const retry=f.decide(p); assert.equal(retry.reused,true); assert.equal(retry.decisionMessage.id,receipt.decisionMessage.id);
  const otherDevice=f.decide(p,'reject',{requestId:'second-device'}); assert.equal(otherDevice.proposal.decision,'approve');
  assert.throws(()=>f.decide(p,'reject'),{code:'request_id_conflict'});
  assert.equal(claimAskExecution(f.db,'resume').id,f.scope.executionId);
  const result=f.apply(); assert.equal(result.toolResult.status,'succeeded'); assert.equal(result.toolCallId,p.toolCallId);
  assert.deepEqual(f.apply(),result); assert.equal(ownedChannelCount(f.db,f.actor.id),before+1);
  assert.equal(readAskConversation(f.db,f.actor.id,f.briefId).messages.filter(m=>m.kind==='approval_decision').length,1);
  const snap=readAskConversation(f.db,f.actor.id,f.briefId); assert.equal(snap.protocolVersion,2); assert.equal(snap.capabilities.approvalContinuation,true);
  assert.equal(JSON.stringify(snap).includes('checkpointJson'),false); assert.equal(JSON.stringify(snap).includes('workerToken'),false);
  finishAskExecution(f.db,f.scope.executionId,'resume',{assistantText:'Created'});
  assert.equal(claimAskExecution(f.db,'next').id,later.execution.id);
});

test('compact approval effects expose full fixed prompt and tone without truncating long values',t=>{
  const f=setup(t);
  const prompt='只采集经过原始来源确认的信息。'.repeat(600)+'PROMPT-END';
  const tone='保持客观，明确区分事实与推测。'.repeat(80)+'TONE-END';
  const p=f.request('channel.edit',{channelId:f.channelId,prompt,tone});
  assert.ok(p.effects.includes(`采集要求：${prompt}`));
  assert.ok(p.effects.includes(`写作风格：${tone}`));
  const snapshot=readAskConversation(f.db,f.actor.id,f.briefId).proposals.find(proposal=>proposal.id===p.id);
  assert.deepEqual(snapshot.effects,p.effects);
  assert.equal(snapshot.effects.find(effect=>effect.startsWith('采集要求：')).endsWith('PROMPT-END'),true);
  assert.equal(snapshot.effects.find(effect=>effect.startsWith('写作风格：')).endsWith('TONE-END'),true);
  assert.equal(f.db.prepare('SELECT prompt,tone FROM channels WHERE id=?').get(f.channelId).prompt,'');
});

test('compact approval effects explicitly describe clearing prompt and tone to defaults',t=>{
  const f=setup(t);
  f.db.prepare('UPDATE channels SET prompt=?,tone=? WHERE id=?').run('Old requirement','Old style',f.channelId);
  const p=f.request('channel.edit',{channelId:f.channelId,prompt:'',tone:''});
  assert.ok(p.effects.includes('采集要求：清空（使用默认）'));
  assert.ok(p.effects.includes('写作风格：清空（使用默认）'));
});

test('strict request version and scope, checkpoint mismatches roll back proposal and waiting state',t=>{
  const f=setup(t);
  assert.throws(()=>f.request('channel.create',{name:'Draft'},{checkpoint:[]}),{code:'approval_scope_mismatch'});
  assert.equal(f.exec().status,'running'); assert.equal(f.db.prepare('SELECT count(*) n FROM ask_proposals').get().n,0);
  assert.throws(()=>f.request('channel.create',{name:'Draft'},{workerToken:'stale'}),{code:'execution_not_active'});
  const p=f.request();
  for(const extra of [{requestId:undefined},{requestId:''},{expectedVersion:undefined},{expectedVersion:1.1}]) assert.throws(()=>f.decide(p,'approve',extra));
  assert.throws(()=>f.decide(p,'approve',{expectedVersion:2}),{code:'proposal_version_conflict'});
  assert.throws(()=>f.decide(p,'approve',{userId:f.other.id}),{code:'not_found'});
  f.db.prepare("UPDATE ask_proposals SET tool_call_id='wrong' WHERE id=?").run(p.id);
  assert.throws(()=>f.decide(p),{code:'approval_scope_mismatch'});
});

test('reject skips fixed action, does not repeat without a new human instruction',t=>{
  const f=setup(t),before=ownedChannelCount(f.db,f.actor.id),p=f.request(); f.decide(p,'reject');
  claimAskExecution(f.db,'resume'); const outcome=f.apply(); assert.equal(outcome.toolResult.reason,'user_denied');
  assert.equal(outcome.toolResult.status,'skipped'); assert.equal(ownedChannelCount(f.db,f.actor.id),before);
  assert.throws(()=>f.request('channel.create',{name:'Draft'},{workerToken:'resume'}),{code:'approval_already_resolved'});
});

test('waiting expiry restores same execution before later queue, no business write',t=>{
  const f=setup(t),p=f.request(),before=ownedChannelCount(f.db,f.actor.id);
  enqueueAskMessage(f.db,f.actor.id,f.briefId,{message:'later',requestId:'later'});
  f.db.prepare("UPDATE ask_proposals SET expires_at='2000-01-01' WHERE id=?").run(p.id);
  const execution=claimAskExecution(f.db,'resume'); assert.equal(execution.id,f.scope.executionId); assert.equal(execution.resume_reason,'approval_expired');
  const result=f.apply(); assert.equal(result.toolResult.reason,'proposal_expired'); assert.equal(result.toolResult.status,'skipped');
  assert.equal(ownedChannelCount(f.db,f.actor.id),before);
});

test('cancel both waiting and approved queued executions prevents apply and retains receipt',t=>{
  for(const decided of [false,true]) {
    const f=setup(t),p=f.request(),before=ownedChannelCount(f.db,f.actor.id); if(decided) f.decide(p);
    assert.equal(requestAskCancellation(f.db,f.actor.id,f.scope.conversationId,f.scope.executionId).status,'cancelled');
    assert.equal(claimAskExecution(f.db,'resume'),null); assert.throws(()=>f.apply(),{code:'execution_not_active'});
    assert.equal(ownedChannelCount(f.db,f.actor.id),before);
    const row=f.db.prepare('SELECT * FROM ask_proposals WHERE id=?').get(p.id);
    assert.equal(row.status,decided?'approved':'invalidated'); if(decided)assert.equal(row.action_status,'skipped');
  }
});

test('approve then stale baseline fails in worker without partial writes; rejected decisions do not bypass ownership',t=>{
  const f=setup(t),p=f.request(); f.decide(p);
  f.db.prepare('UPDATE briefs SET title=? WHERE id=?').run('changed',f.briefId);
  claimAskExecution(f.db,'resume'); assert.equal(f.apply().toolResult.status,'failed');
  assert.equal(ownedChannelCount(f.db,f.actor.id),1);
});

test('source unsubscribe succeeds with minimal durable receipt and completes without reading lost context',t=>{
  const f=setup(t,{subscriber:true}),p=f.request('channel.unsubscribe',{channelId:f.channelId});
  assert.ok(p.warnings.some(w=>w.code==='brief_access_will_end')); f.decide(p); claimAskExecution(f.db,'resume');
  const result=f.apply(); assert.equal(result.accessLost,true); assert.equal(result.toolResult.status,'succeeded');
  assert.equal(f.exec().status,'completed'); assert.equal(f.exec().worker_token,null);
  assert.equal(result.proposal.payload,undefined); assert.equal(result.proposal.preview,undefined);
  assert.throws(()=>readAskConversation(f.db,f.actor.id,f.briefId),{code:'not_found'});
  const receipt=readAskApprovalReceipt(f.db,{userId:f.actor.id,conversationId:f.scope.conversationId,proposalId:p.id});
  assert.equal(receipt.actionStatus,'succeeded'); assert.equal(receipt.result.accessLost,true);
  assert.throws(()=>readAskApprovalReceipt(f.db,{userId:f.other.id,conversationId:f.scope.conversationId,proposalId:p.id}),{code:'not_found'});
  for(const secret of ['Private brief','payload','preview','checkpoint','baseline','Source'])assert.equal(JSON.stringify(receipt).includes(secret),false);
});

test('old checked execution table rebuild preserves FK children, rowids, indexes, triggers, rows and shared history',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE briefs(id TEXT PRIMARY KEY); CREATE TABLE channels(id TEXT PRIMARY KEY);
      INSERT INTO users VALUES('u'); INSERT INTO briefs VALUES('b');
      CREATE TABLE sessions(id TEXT PRIMARY KEY); INSERT INTO sessions VALUES('shared');
      CREATE TABLE asks(id TEXT PRIMARY KEY); INSERT INTO asks VALUES('shared-secret');
      CREATE TABLE ask_conversations(id TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id),brief_id TEXT REFERENCES briefs(id),created_at TEXT,updated_at TEXT,UNIQUE(user_id,brief_id));
      CREATE TABLE ask_messages(id TEXT PRIMARY KEY,conversation_id TEXT REFERENCES ask_conversations(id),execution_id TEXT,seq INTEGER,role TEXT,text TEXT,status TEXT,created_at TEXT,UNIQUE(conversation_id,seq));
      CREATE TABLE ask_executions(id TEXT PRIMARY KEY,conversation_id TEXT REFERENCES ask_conversations(id),message_id TEXT REFERENCES ask_messages(id),request_id TEXT,status TEXT CHECK(status IN ('queued','running','completed','failed','cancelled')),cancel_requested_at TEXT,worker_token TEXT,lease_until TEXT,error TEXT,created_at TEXT,updated_at TEXT,UNIQUE(conversation_id,request_id));
      INSERT INTO ask_conversations VALUES('c','u','b','x','x'); INSERT INTO ask_messages VALUES('m','c','e',1,'user','private','completed','x');
      INSERT INTO ask_executions(rowid,id,conversation_id,message_id,request_id,status,created_at,updated_at) VALUES(47,'e','c','m','r','completed','x','x');
      CREATE TABLE extension_child(execution_id TEXT REFERENCES ask_executions(id)); INSERT INTO extension_child VALUES('e');
      CREATE INDEX custom_execution_request ON ask_executions(request_id);
      CREATE TABLE trigger_log(value TEXT);
      CREATE TRIGGER custom_execution_trigger AFTER UPDATE OF status ON ask_executions BEGIN INSERT INTO trigger_log VALUES(NEW.status); END;`);
    ensureAskSchema(db); ensureAskSchema(db);
    assert.equal(db.prepare('SELECT rowid,* FROM ask_executions').get().rowid,47);
    assert.equal(db.prepare('SELECT * FROM extension_child').get().execution_id,'e');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name='custom_execution_request'").get());
    db.prepare("UPDATE ask_executions SET status='waiting_approval' WHERE id='e'").run();
    assert.equal(db.prepare('SELECT value FROM trigger_log').get().value,'waiting_approval');
    assert.equal(db.prepare('SELECT id FROM sessions').get().id,'shared'); assert.equal(db.prepare('SELECT id FROM asks').get().id,'shared-secret');
  } finally {db.close();}
});

function child(path,fn,args) {
  const module=new URL('../src/ask-actions.mjs',import.meta.url).href;
  const program=`import {DatabaseSync} from 'node:sqlite';import * as actions from ${JSON.stringify(module)};const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=10000');try{console.log(JSON.stringify(actions[process.argv[2]](db,JSON.parse(process.argv[3]))));}catch(e){console.log(JSON.stringify({code:e.code,status:e.status}));}finally{db.close()}`;
  return new Promise((resolve,reject)=>{const p=spawn(process.execPath,['--input-type=module','-e',program,path,fn,JSON.stringify(args)]);let out='',errors='';p.stdout.on('data',v=>out+=v);p.stderr.on('data',v=>errors+=v);p.on('error',reject);p.on('close',code=>{if(code)reject(new Error(errors));else {try{resolve(JSON.parse(out));}catch(e){reject(e);}}});});
}

test('multi-process retries persist one decision message and one fixed applied action',async t=>{
  const f=setup(t,{file:true}),p=f.request(),input={userId:f.actor.id,conversationId:f.scope.conversationId,proposalId:p.id,decision:'approve',requestId:'race-decision',expectedVersion:1};
  const decisions=await Promise.all(Array.from({length:5},()=>child(f.path,'decideAskAction',input)));
  assert.equal(decisions.filter(r=>r.reused===false).length,1);
  assert.equal(new Set(decisions.map(r=>r.decisionMessage.id)).size,1);
  claimAskExecution(f.db,'resume',{leaseMs:600000});
  const results=await Promise.all(Array.from({length:5},()=>child(f.path,'applyAskApproval',{...f.scope,workerToken:'resume'})));
  assert.ok(results.every(r=>r.toolResult.status==='succeeded'));
  assert.equal(new Set(results.map(r=>r.toolResult.result.channelId)).size,1);
  assert.equal(ownedChannelCount(f.db,f.actor.id),2);
  assert.equal(f.db.prepare("SELECT count(*) n FROM ask_events WHERE type='approval.action_succeeded'").get().n,1);
});

test('transaction failure rolls back both domain mutation and receipt, only retry with known rollback can apply',t=>{
  const f=setup(t),p=f.request();f.decide(p);claimAskExecution(f.db,'resume');
  f.db.exec("CREATE TEMP TRIGGER receipt_failure BEFORE UPDATE OF applied_at ON ask_proposals WHEN NEW.applied_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'forced receipt failure');END;");
  assert.throws(()=>f.apply(),/forced receipt failure/);
  assert.equal(ownedChannelCount(f.db,f.actor.id),1);
  assert.equal(f.db.prepare('SELECT applied_at FROM ask_proposals WHERE id=?').get(p.id).applied_at,null);
  f.db.exec('DROP TRIGGER receipt_failure');assert.equal(f.apply().toolResult.status,'succeeded');
  // Lost worker lease cannot replay even an already-applied operation.
  f.db.prepare("UPDATE ask_executions SET lease_until='2000-01-01' WHERE id=?").run(f.scope.executionId);
  assert.throws(()=>f.apply(),{code:'execution_not_active'});claimAskExecution(f.db,'new');
  assert.equal(f.exec().status,'failed');assert.equal(ownedChannelCount(f.db,f.actor.id),2);
});

test('approved scope tampering and stale actor access cannot apply',t=>{
  const f=setup(t),p=f.request();f.decide(p);claimAskExecution(f.db,'resume');
  f.db.prepare('UPDATE ask_proposals SET version=version+1 WHERE id=?').run(p.id);
  assert.throws(()=>f.apply(),{code:'approval_scope_mismatch'});assert.equal(ownedChannelCount(f.db,f.actor.id),1);
  f.db.prepare('UPDATE ask_proposals SET version=version-1 WHERE id=?').run(p.id);
  f.db.prepare("UPDATE briefs SET deleted_at='x' WHERE id=?").run(f.briefId);
  assert.throws(()=>f.apply(),{code:'not_found'});assert.equal(ownedChannelCount(f.db,f.actor.id),1);
});
