import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {openDatabase} from '../src/db.mjs';
import {createUser,createChannel,createRun} from '../src/domain.mjs';
import {appendAskMessage} from '../src/ask-store.mjs';
import {getAskAgent,updateAskAgentPrompt,enqueueAgentAskMessage,readAskContext} from '../src/ask-agent-store.mjs';
import {saveAskContext,clearAskContext,restoreAskContext,listAskContextSnapshots,getAskContextSnapshot,readRestoredAskContext} from '../src/ask-context-snapshots.mjs';
import {askWorkspacePath,askSnapshotPath,readSnapshotTree} from '../src/ask-context-snapshot-files.mjs';

function fixture(t) {
  const root=fs.mkdtempSync(join(tmpdir(),'ask-snapshots-'));
  const savedWork=process.env.ASK_WORK_ROOT,savedSnapshots=process.env.ASK_CONTEXT_SNAPSHOT_ROOT;
  process.env.ASK_WORK_ROOT=join(root,'workspaces'); process.env.ASK_CONTEXT_SNAPSHOT_ROOT=join(root,'snapshots');
  const path=join(root,'db.sqlite'),db=openDatabase(path);
  const user=createUser(db,{name:'snapshot-owner'}),other=createUser(db,{name:'snapshot-foreign'});
  const agent=getAskAgent(db,user.id);
  const work=askWorkspacePath(agent.activeConversationId);
  const input=(requestId,extra={})=>({requestId,expectedConversationId:getAskAgent(db,user.id).activeConversationId,...extra});
  const put=(name,content,conv=getAskAgent(db,user.id).activeConversationId)=>{
    const p=join(askWorkspacePath(conv),name); fs.mkdirSync(join(p,'..'),{recursive:true,mode:0o700});fs.writeFileSync(p,content);return p;
  };
  const message=(text,role='user')=>appendAskMessage(db,getAskAgent(db,user.id).activeConversationId,{role,text});
  const queue=(requestId='queued',sourceBriefId)=>enqueueAgentAskMessage(db,user.id,{message:'work',requestId,...(sourceBriefId?{sourceBriefId}:{})});
  const settle=execution=>db.prepare("UPDATE ask_executions SET status='completed',worker_token=NULL,lease_until=NULL WHERE id=?").run(execution.id);
  const brief=()=>{
    const channel=createChannel(db,user.id,{name:'snapshot source',enabled:false}),run=createRun(db,channel),id='brf_'+randomUUID();
    db.prepare('INSERT INTO briefs(id,run_id,channel_id,title,sections_json,created_at) VALUES(?,?,?,?,?,?)').run(id,run,channel,'private source','[]',new Date().toISOString());
    return {id,channel,run};
  };
  t.after(()=>{db.close();if(savedWork===undefined)delete process.env.ASK_WORK_ROOT;else process.env.ASK_WORK_ROOT=savedWork;if(savedSnapshots===undefined)delete process.env.ASK_CONTEXT_SNAPSHOT_ROOT;else process.env.ASK_CONTEXT_SNAPSHOT_ROOT=savedSnapshots;/* keep private fixtures for diagnostics */});
  return {root,path,db,user,other,agent,work,input,put,message,queue,settle,brief};
}
const throwsCode=(fn,code,status)=>assert.throws(fn,error=>error.code===code&&(!status||error.status===status));

test('SAVE freezes complete files and chat, continues current context, and never changes independent prompt',t=>{
  const f=fixture(t),m=f.message('remember this');f.put('nested/notes.md','saved bytes');f.put('empty.bin',Buffer.alloc(0));
  updateAskAgentPrompt(f.db,f.user.id,{prompt:'agent-level preference',expectedVersion:1});
  const saved=saveAskContext(f.db,f.user.id,f.input('save',{name:'mine'}));
  assert.equal(saved.agent.activeConversationId,f.agent.activeConversationId);assert.equal(saved.agent.contextGeneration,1);
  assert.equal(saved.snapshot.fileCount,2);assert.equal(saved.reused,false);
  f.put('nested/notes.md','continued mutable bytes');f.message('continue after SAVE');
  const detail=getAskContextSnapshot(f.db,f.user.id,saved.snapshot.id);
  assert.equal(detail.messages.length,1);assert.equal(detail.messages[0].id,m.id);assert.equal(detail.name,'mine');
  assert.equal(fs.readFileSync(join(askSnapshotPath(saved.snapshot.id),'nested/notes.md'),'utf8'),'saved bytes');
  assert.equal(JSON.stringify(detail).includes('agent-level preference'),false);
  assert.throws(()=>f.db.prepare('UPDATE ask_context_snapshots SET name=? WHERE id=?').run('mutate',saved.snapshot.id),/immutable/);
  assert.throws(()=>f.db.prepare('DELETE FROM ask_context_snapshots WHERE id=?').run(saved.snapshot.id),/immutable/);
});

test('CLEAR creates a blank isolated context; ARCHIVE atomically combines SAVE and CLEAR',t=>{
  const f=fixture(t);f.message('old chat');f.put('same.txt','old bytes');
  const clear=clearAskContext(f.db,f.user.id,f.input('clear'));
  assert.notEqual(clear.conversation.id,f.agent.activeConversationId);assert.equal(clear.agent.contextGeneration,2);
  assert.equal(readAskContext(f.db,f.user.id,clear.conversation.id).messages.length,0);
  assert.equal(listAskContextSnapshots(f.db,f.user.id).items.length,0);assert.equal(fs.existsSync(askWorkspacePath(clear.conversation.id)),false);
  f.put('same.txt','new bytes');f.message('new context');
  const archive=saveAskContext(f.db,f.user.id,f.input('archive',{action:'archive',name:'archived'}));
  assert.notEqual(archive.conversation.id,clear.conversation.id);assert.equal(archive.agent.contextGeneration,3);
  assert.equal(getAskContextSnapshot(f.db,f.user.id,archive.snapshot.id).messages[0].text,'new context');
  assert.equal(fs.readFileSync(join(f.work,'same.txt'),'utf8'),'old bytes');
  assert.equal(fs.readFileSync(join(askSnapshotPath(archive.snapshot.id),'same.txt'),'utf8'),'new bytes');
  assert.equal(readAskContext(f.db,f.user.id,archive.conversation.id).messages.length,0);
});

test('RESTORE first safely archives nonempty current then clones messages/files/artifacts with fresh IDs and inert historical action audit',t=>{
  const f=fixture(t),queued=f.queue('history');f.settle(queued.execution);
  const businessChannel=createChannel(f.db,f.user.id,{name:'real channel must not roll back',enabled:false});
  f.message('answer','assistant');f.put('same.txt','original mutable bytes');
  const artifactId=randomUUID(),artifactPath=`.artifacts/${artifactId}.txt`;
  f.put(artifactPath,'immutable presented bytes');
  f.db.prepare('INSERT INTO ask_artifacts(id,conversation_id,execution_id,path,name,mime,bytes,created_at) VALUES(?,?,?,?,?,?,?,?)').run(artifactId,f.agent.activeConversationId,queued.execution.id,artifactPath,'frozen.txt','text/plain',25,new Date().toISOString());
  const tstamp=new Date().toISOString();
  f.db.prepare('INSERT INTO ask_proposals(id,conversation_id,execution_id,operation,payload_json,baseline_json,status,result_json,expires_at,created_at,decision,action_status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('aprop_history',f.agent.activeConversationId,queued.execution.id,'pause_channel','{}',JSON.stringify({secret:'not snapshot baseline'}),'applied',JSON.stringify({status:'applied',providerKey:'secret provider key',receipt:'paused previously'}),tstamp,tstamp,'approve','applied');
  f.db.prepare('INSERT INTO ask_transcripts(execution_id,messages_json) VALUES(?,?)').run(queued.execution.id,JSON.stringify([{role:'assistant',providerKey:'secret',content:[{type:'thinking',thinking:'private thought'},{type:'text',text:'safe transcript'},{type:'toolCall',name:'pause_channel',arguments:{}}]}]));
  const saved=saveAskContext(f.db,f.user.id,f.input('original'));
  f.db.prepare('UPDATE channels SET enabled=1 WHERE id=?').run(businessChannel);
  const clear=clearAskContext(f.db,f.user.id,f.input('clear'));f.put('current.md','preserve before restore');f.message('do not lose current');
  updateAskAgentPrompt(f.db,f.user.id,{prompt:'new preference kept',expectedVersion:1});
  const result=restoreAskContext(f.db,f.user.id,saved.snapshot.id,f.input('restore'));
  assert.ok(result.safetySnapshotId);assert.notEqual(result.conversation.id,clear.conversation.id);
  assert.equal(result.agent.userPrompt,'new preference kept');assert.equal(result.agent.contextGeneration,3);
  assert.equal(f.db.prepare('SELECT enabled FROM channels WHERE id=?').get(businessChannel).enabled,1);
  const restored=readAskContext(f.db,f.user.id,result.conversation.id);
  assert.deepEqual(restored.messages.map(m=>m.text),['work','answer']);
  assert.deepEqual(restored.messages.map(m=>m.seq),[1,2]);
  assert.ok(restored.messages.every(m=>m.executionId===null&&m.proposalId===null&&m.decision===null));
  assert.ok(restored.messages.every(m=>!getAskContextSnapshot(f.db,f.user.id,saved.snapshot.id).messages.some(o=>o.id===m.id)));
  assert.equal(fs.readFileSync(join(askWorkspacePath(result.conversation.id),'same.txt'),'utf8'),'original mutable bytes');
  assert.equal(fs.existsSync(join(askWorkspacePath(result.conversation.id),'current.md')),false);
  assert.equal(fs.readFileSync(join(askSnapshotPath(result.safetySnapshotId),'current.md'),'utf8'),'preserve before restore');
  assert.equal(restored.artifacts.length,1);assert.notEqual(restored.artifacts[0].id,artifactId);
  const a=f.db.prepare('SELECT * FROM ask_artifacts WHERE conversation_id=?').get(result.conversation.id);
  assert.equal(a.execution_id,null);assert.equal(fs.readFileSync(join(askWorkspacePath(result.conversation.id),a.path),'utf8'),'immutable presented bytes');
  for(const table of ['ask_executions','ask_proposals','ask_decisions'])assert.equal(f.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE conversation_id=?`).get(result.conversation.id).n,0);
  const memory=readRestoredAskContext(f.db,f.user.id,result.conversation.id);
  assert.equal(memory.auditReceipts[0].readOnly,true);assert.equal(memory.auditReceipts[0].result.receipt,'paused previously');
  assert.equal(memory.transcript[0].content[0].text,'safe transcript');
  assert.doesNotMatch(JSON.stringify(memory),/secret provider key|private thought|providerKey|toolCall|not snapshot baseline/);
});

test('RESTORE into an empty context makes no unnecessary safety snapshot; repeated save/clear/archive/restore are strict durable idempotent operations',t=>{
  const f=fixture(t);f.message('saved');const saveInput=f.input('samekey',{name:'named'});
  const saved=saveAskContext(f.db,f.user.id,saveInput);
  assert.equal(saveAskContext(f.db,f.user.id,saveInput).reused,true);
  throwsCode(()=>saveAskContext(f.db,f.user.id,{...saveInput,name:'changed'}),'request_id_conflict',409);
  throwsCode(()=>clearAskContext(f.db,f.user.id,{requestId:'samekey',expectedConversationId:saveInput.expectedConversationId}),'request_id_conflict',409);
  const clearInput=f.input('clear'),cleared=clearAskContext(f.db,f.user.id,clearInput);
  assert.equal(clearAskContext(f.db,f.user.id,clearInput).conversation.id,cleared.conversation.id);
  const restoreInput=f.input('restore'),restored=restoreAskContext(f.db,f.user.id,saved.snapshot.id,restoreInput);
  assert.equal(restored.safetySnapshotId,null);
  const count=f.db.prepare('SELECT count(*) AS n FROM ask_conversations').get().n;
  const replay=restoreAskContext(f.db,f.user.id,saved.snapshot.id,restoreInput);
  assert.equal(replay.reused,true);assert.equal(replay.conversation.id,restored.conversation.id);assert.equal(f.db.prepare('SELECT count(*) AS n FROM ask_conversations').get().n,count);
  const archInput=f.input('archive',{action:'archive'}),archived=saveAskContext(f.db,f.user.id,archInput);
  assert.equal(saveAskContext(f.db,f.user.id,archInput).conversation.id,archived.conversation.id);
  // An old replay never moves the pointer back into its response's old context.
  assert.equal(clearAskContext(f.db,f.user.id,clearInput).agent.activeConversationId,archived.conversation.id);
});

test('foreign user cannot read or restore snapshots; metadata pagination remains owner scoped',t=>{
  const f=fixture(t);f.message('private');
  const saved=saveAskContext(f.db,f.user.id,f.input('save'));
  assert.equal(listAskContextSnapshots(f.db,f.other.id).items.length,0);
  throwsCode(()=>getAskContextSnapshot(f.db,f.other.id,saved.snapshot.id),'not_found',404);
  const other=getAskAgent(f.db,f.other.id);
  throwsCode(()=>restoreAskContext(f.db,f.other.id,saved.snapshot.id,{requestId:'foreign',expectedConversationId:other.activeConversationId}),'not_found',404);
  for(let i=0;i<3;i++)saveAskContext(f.db,f.user.id,f.input(`save-${i}`));
  const first=listAskContextSnapshots(f.db,f.user.id,{limit:2}),second=listAskContextSnapshots(f.db,f.user.id,{after:first.nextCursor,limit:2});
  assert.equal(first.items.length,2);assert.equal(first.hasMore,true);assert.equal(second.items.length,2);assert.equal(second.hasMore,false);assert.equal(new Set([...first.items,...second.items].map(i=>i.id)).size,4);
});

test('revoked source blocks SAVE/detail/RESTORE, restricted profile/list remain available, CLEAR can discard without private reads',t=>{
  const f=fixture(t),brief=f.brief(),queued=f.queue('source',brief.id);f.settle(queued.execution);f.put('source.md','protected source text');
  const saved=saveAskContext(f.db,f.user.id,f.input('saved'));
  f.db.prepare('UPDATE channels SET deleted_at=? WHERE id=?').run(new Date().toISOString(),brief.channel);
  assert.equal(getAskAgent(f.db,f.user.id).contextStatus,'restricted');
  const list=listAskContextSnapshots(f.db,f.user.id);assert.equal(list.items[0].available,false);assert.equal(list.items[0].status,'restricted');assert.doesNotMatch(JSON.stringify(list),/protected source text|private source/);
  throwsCode(()=>saveAskContext(f.db,f.user.id,f.input('denied-save')),'source_access_revoked',403);
  throwsCode(()=>getAskContextSnapshot(f.db,f.user.id,saved.snapshot.id),'source_access_revoked',403);
  throwsCode(()=>restoreAskContext(f.db,f.user.id,saved.snapshot.id,f.input('denied-restore')),'source_access_revoked',403);
  const cleared=clearAskContext(f.db,f.user.id,f.input('owner-clear'));assert.equal(cleared.agent.contextStatus,'available');
  throwsCode(()=>restoreAskContext(f.db,f.user.id,saved.snapshot.id,f.input('still-denied')),'source_access_revoked',403);
  assert.equal(getAskAgent(f.db,f.user.id).activeConversationId,cleared.conversation.id);
});

test('RESTORE copies live subscribed source dependencies; later revocation blocks restored data without resurrecting brief access',t=>{
  const f=fixture(t),channel=createChannel(f.db,f.other.id,{name:'shared source',enabled:false}),run=createRun(f.db,channel),briefId='brf_'+randomUUID(),stamp=new Date().toISOString();
  f.db.prepare('UPDATE channels SET published=1 WHERE id=?').run(channel);
  f.db.prepare('INSERT INTO channel_subscriptions(id,user_id,channel_id,created_at) VALUES(?,?,?,?)').run('sub_snapshot',f.user.id,channel,stamp);
  f.db.prepare('INSERT INTO briefs(id,run_id,channel_id,title,sections_json,created_at) VALUES(?,?,?,?,?,?)').run(briefId,run,channel,'subscribed source','[]',stamp);
  const q=f.queue('subscribed',briefId);f.settle(q.execution);
  const saved=saveAskContext(f.db,f.user.id,f.input('save'));
  clearAskContext(f.db,f.user.id,f.input('clear'));
  const restored=restoreAskContext(f.db,f.user.id,saved.snapshot.id,f.input('restore'));
  assert.deepEqual(f.db.prepare('SELECT brief_id FROM ask_context_sources WHERE conversation_id=?').all(restored.conversation.id).map(r=>r.brief_id),[briefId]);
  assert.equal(listAskContextSnapshots(f.db,f.user.id).items[0].available,true);
  f.db.prepare('DELETE FROM channel_subscriptions WHERE id=?').run('sub_snapshot');
  throwsCode(()=>readAskContext(f.db,f.user.id,restored.conversation.id),'source_access_revoked',403);
  throwsCode(()=>readRestoredAskContext(f.db,f.user.id,restored.conversation.id),'source_access_revoked',403);
  assert.equal(listAskContextSnapshots(f.db,f.user.id).items[0].available,false);
  assert.equal(clearAskContext(f.db,f.user.id,f.input('clear-revoked')).agent.contextStatus,'available');
});

test('snapshot dependencies are pinned at SAVE, later context source additions do not rewrite old snapshots',t=>{
  const f=fixture(t);f.message('no sources yet');const saved=saveAskContext(f.db,f.user.id,f.input('save'));
  const source=f.brief(),q=f.queue('later-source',source.id);f.settle(q.execution);
  f.db.prepare('UPDATE briefs SET deleted_at=? WHERE id=?').run(new Date().toISOString(),source.id);
  clearAskContext(f.db,f.user.id,f.input('clear'));
  const restored=restoreAskContext(f.db,f.user.id,saved.snapshot.id,f.input('restore'));
  assert.equal(restored.agent.contextStatus,'available');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM ask_context_sources WHERE conversation_id=?').get(restored.conversation.id).n,0);
});

for(const status of ['queued','running','waiting_approval'])test(`all explicit context mutations return 409 while ${status}, without implicit cancellation`,t=>{
  const f=fixture(t);const saved=saveAskContext(f.db,f.user.id,f.input('saved')),queued=f.queue();
  f.db.prepare('UPDATE ask_executions SET status=? WHERE id=?').run(status,queued.execution.id);
  for(const [requestId,fn] of [['save',i=>saveAskContext(f.db,f.user.id,i)],['clear',i=>clearAskContext(f.db,f.user.id,i)],['archive',i=>saveAskContext(f.db,f.user.id,{...i,action:'archive'})],['restore',i=>restoreAskContext(f.db,f.user.id,saved.snapshot.id,i)]]) throwsCode(()=>fn(f.input(requestId)),'context_busy',409);
  const execution=f.db.prepare('SELECT status,cancel_requested_at FROM ask_executions WHERE id=?').get(queued.execution.id);assert.equal(execution.status,status);assert.equal(execution.cancel_requested_at,null);
  assert.equal(getAskAgent(f.db,f.user.id).activeConversationId,f.agent.activeConversationId);
});

test('SAVE rejects file/directory FD symlinks, hardlinks, oversized files and arbitrary DB artifact paths without activation',t=>{
  const f=fixture(t);f.put('ordinary.txt','okay');const outside=join(f.root,'secret.txt');fs.writeFileSync(outside,'host secret');
  fs.symlinkSync('/proc/self/fd',join(f.work,'fd-link'));
  throwsCode(()=>saveAskContext(f.db,f.user.id,f.input('fd')),'snapshot_files_invalid',409);
  // Paths below are fixed fixture-owned absolute paths, verified before unlink.
  const fdLink=resolve(f.work,'fd-link');assert.equal(fdLink,join(f.work,'fd-link'));fs.unlinkSync(fdLink);
  fs.symlinkSync(outside,join(f.work,'file-link'));throwsCode(()=>saveAskContext(f.db,f.user.id,f.input('file-link')),'snapshot_files_invalid',409);
  const fileLink=resolve(f.work,'file-link');assert.equal(fileLink,join(f.work,'file-link'));fs.unlinkSync(fileLink);
  fs.linkSync(outside,join(f.work,'hardlink'));throwsCode(()=>saveAskContext(f.db,f.user.id,f.input('hardlink')),'snapshot_files_invalid',409);
  const hardlink=resolve(f.work,'hardlink');assert.equal(hardlink,join(f.work,'hardlink'));fs.unlinkSync(hardlink);
  f.put('huge',Buffer.alloc(2*1024*1024+1));throwsCode(()=>saveAskContext(f.db,f.user.id,f.input('big')),'snapshot_files_invalid',409);
  const huge=resolve(f.work,'huge');assert.equal(huge,join(f.work,'huge'));fs.unlinkSync(huge);
  const q=f.queue('artifact');f.settle(q.execution);
  f.db.prepare('INSERT INTO ask_artifacts(id,conversation_id,execution_id,path,name,mime,bytes,created_at) VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),f.agent.activeConversationId,q.execution.id,outside,'bad','text/plain',11,new Date().toISOString());
  throwsCode(()=>saveAskContext(f.db,f.user.id,f.input('bad-db-path')),'snapshot_files_invalid',409);
  assert.equal(listAskContextSnapshots(f.db,f.user.id).items.length,0);
});

test('the total file budget accepts exactly 20MiB, rejects extra bytes, and snapshots binary bytes without conversion',t=>{
  const f=fixture(t),data=Buffer.alloc(2*1024*1024,0xff);
  for(let i=0;i<10;i++)f.put(`binary-${i}.bin`,data);
  const saved=saveAskContext(f.db,f.user.id,f.input('twenty'));
  assert.equal(saved.snapshot.bytes,20*1024*1024);
  assert.deepEqual(fs.readFileSync(join(askSnapshotPath(saved.snapshot.id),'binary-0.bin')),data);
  f.put('extra','x');throwsCode(()=>saveAskContext(f.db,f.user.id,f.input('over-twenty')),'snapshot_files_invalid',409);
  assert.equal(listAskContextSnapshots(f.db,f.user.id).items.length,1);
});

test('a directory replaced by an FD symlink during traversal fails closed without reading host bytes',t=>{
  const f=fixture(t);f.put('nested/file.txt','private work');
  const host=join(f.root,'host-dir');fs.mkdirSync(host);fs.writeFileSync(join(host,'file.txt'),'host secret');
  const original=fs.openSync;let injected=false;
  try{
    fs.openSync=(path,...args)=>{
      if(!injected&&typeof path==='string'&&path.startsWith('/proc/self/fd/')&&path.endsWith('/nested')){
        injected=true;
        const source=resolve(f.work,'nested'),target=resolve(f.work,'renamed-nested');
        assert.equal(source,join(f.work,'nested'));assert.equal(target,join(f.work,'renamed-nested'));
        fs.renameSync(source,target);fs.symlinkSync(host,source);
      }
      return original(path,...args);
    };
    assert.throws(()=>saveAskContext(f.db,f.user.id,f.input('raced-symlink')));
  }finally{fs.openSync=original;}
  assert.equal(injected,true);assert.equal(listAskContextSnapshots(f.db,f.user.id).items.length,0);
  assert.equal(getAskAgent(f.db,f.user.id).activeConversationId,f.agent.activeConversationId);
});

test('tampered frozen bytes or manifest fail hash verification and cannot activate a restore',t=>{
  const f=fixture(t);f.put('file.txt','original');const saved=saveAskContext(f.db,f.user.id,f.input('save'));
  const frozen=join(askSnapshotPath(saved.snapshot.id),'file.txt');fs.chmodSync(frozen,0o600);fs.writeFileSync(frozen,'tampered');
  throwsCode(()=>restoreAskContext(f.db,f.user.id,saved.snapshot.id,f.input('restore')),'snapshot_files_invalid',409);
  throwsCode(()=>getAskContextSnapshot(f.db,f.user.id,saved.snapshot.id),'snapshot_files_invalid',409);
  assert.equal(getAskAgent(f.db,f.user.id).activeConversationId,f.agent.activeConversationId);
  assert.equal(listAskContextSnapshots(f.db,f.user.id).items.length,1);
});

test('competing connections fence stale expected context atomically before any old-context write',t=>{
  const f=fixture(t);f.message('before');f.put('file.txt','before');
  const expected=f.agent.activeConversationId,external=new DatabaseSync(f.path);t.after(()=>external.close());
  let inject=true;
  const db=new Proxy(f.db,{get(target,key){
    if(key==='exec')return sql=>{
      if(inject&&sql==='BEGIN IMMEDIATE'){
        inject=false;
        clearAskContext(external,f.user.id,{requestId:'other-process-clear',expectedConversationId:expected});
      }
      return target.exec(sql);
    };
    const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
  }});
  // Initialization is already complete; inject at the transaction acquiring the
  // operation fence (the public ensure also uses a BEGIN, still before checks).
  throwsCode(()=>saveAskContext(db,f.user.id,{requestId:'stale-process-save',expectedConversationId:expected}),'context_changed',409);
  assert.notEqual(getAskAgent(f.db,f.user.id).activeConversationId,expected);
  assert.equal(listAskContextSnapshots(f.db,f.user.id).items.length,0);
  assert.equal(fs.readFileSync(join(f.work,'file.txt'),'utf8'),'before');
});

test('all snapshot reads/writes run synchronously under the writer lock; failed write rolls back metadata and active pointer',t=>{
  const f=fixture(t);f.put('notes.md','file bytes');f.message('chat');
  const original=fs.writeFileSync;let writes=0;
  try{
    fs.writeFileSync=(...args)=>{assert.equal(f.db.isTransaction,true);writes++;if(writes===1)throw new Error('simulated disk error');return original(...args);};
    assert.throws(()=>saveAskContext(f.db,f.user.id,f.input('archive',{action:'archive'})),/simulated disk error/);
  }finally{fs.writeFileSync=original;}
  assert.equal(writes,1);assert.equal(getAskAgent(f.db,f.user.id).activeConversationId,f.agent.activeConversationId);assert.equal(listAskContextSnapshots(f.db,f.user.id).items.length,0);
  assert.equal(saveAskContext(f.db,f.user.id,f.input('archive',{action:'archive'})).reused,false);
});

test('snapshot file budget includes hidden internal entries, empty directories and every file byte',t=>{
  const f=fixture(t);f.put('.artifacts/private.txt','safe internal bytes');fs.mkdirSync(join(f.work,'empty'));
  const tree=readSnapshotTree(f.work);assert.ok(tree.manifest.some(e=>e.path==='empty'&&e.type==='directory'));assert.ok(tree.files.has('.artifacts/private.txt'));
  for(let i=0;i<301;i++)f.put(`n${i}`,'');
  throwsCode(()=>saveAskContext(f.db,f.user.id,f.input('over-limit')),'snapshot_files_invalid',409);
});

async function raceOperations(f,inputs,action='clear') {
  const children=[];
  const source=`import {DatabaseSync} from 'node:sqlite';
    const data=JSON.parse(process.env.ASK_SNAPSHOT_TEST_RACE);
    const {clearAskContext,saveAskContext}=await import(data.moduleUrl);
    const db=new DatabaseSync(data.path);db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000');
    const gate=new Promise(resolve=>process.once('message',resolve));
    process.send({ready:true});await gate;
    try{const result=(data.action==='archive'?saveAskContext:clearAskContext)(db,data.userId,data.input);process.send({ok:true,result});}
    catch(error){process.send({ok:false,code:error.code,status:error.status,message:error.message});}
    finally{db.close();process.disconnect();}`;
  let ready=0;
  const results=inputs.map(input=>new Promise((resolve,reject)=>{
    const data={path:f.path,userId:f.user.id,input,action,moduleUrl:new URL('../src/ask-context-snapshots.mjs',import.meta.url).href};
    const child=spawn(process.execPath,['--input-type=module','-e',source],{env:{...process.env,ASK_SNAPSHOT_TEST_RACE:JSON.stringify(data)},stdio:['ignore','ignore','pipe','ipc']});children.push(child);
    let result,stderr='';child.stderr.on('data',data=>{stderr+=data;});
    child.on('error',reject);child.on('message',value=>{
      if(value.ready){if(++ready===inputs.length)for(const proc of children)proc.send('start');}
      else result=value;
    });
    child.on('exit',code=>{if(code!==0||!result)reject(new Error(`snapshot child exit ${code}: ${stderr}`));else resolve(result);});
  }));
  try{return await Promise.all(results);}finally{for(const child of children)if(child.exitCode===null)child.kill();}
}

test('two independent processes replay the same ARCHIVE claim once and reject stale competing CLEAR parameters',async t=>{
  const f=fixture(t);f.message('single archive');f.put('once.txt','only frozen once');
  const input=f.input('shared-claim',{action:'archive'});
  const result=await raceOperations(f,[input,input],'archive');
  assert.ok(result.every(r=>r.ok),JSON.stringify(result));
  assert.equal(result.filter(r=>r.result.reused).length,1);
  assert.equal(result[0].result.snapshot.id,result[1].result.snapshot.id);
  assert.equal(result[0].result.conversation.id,result[1].result.conversation.id);
  assert.equal(listAskContextSnapshots(f.db,f.user.id).items.length,1);
  assert.equal(getAskAgent(f.db,f.user.id).contextGeneration,2);
  const first=f.input('competing-one'),second=f.input('competing-two');
  const competing=await raceOperations(f,[first,second]);
  assert.equal(competing.filter(r=>r.ok).length,1,JSON.stringify(competing));
  const conflict=competing.find(r=>!r.ok);assert.equal(conflict.status,409);assert.equal(conflict.code,'context_changed');
  assert.equal(getAskAgent(f.db,f.user.id).contextGeneration,3);
});

test('legacy shared sessions and old per-brief contexts are neither imported nor modified',t=>{
  const f=fixture(t),b=f.brief(),tstamp=new Date().toISOString();
  f.db.prepare('INSERT INTO sessions(id,brief_id,summary,created_at) VALUES(?,?,?,?)').run('ses_legacy',b.id,'legacy memory',tstamp);
  f.db.prepare("INSERT INTO ask_conversations(id,user_id,brief_id,kind,created_at,updated_at) VALUES(?,?,?,'brief',?,?)").run('aconv_old',f.user.id,b.id,tstamp,tstamp);
  appendAskMessage(f.db,'aconv_old',{role:'user',text:'legacy v2 brief chat'});
  const sessions=JSON.stringify(f.db.prepare('SELECT * FROM sessions').all()),old=JSON.stringify(f.db.prepare("SELECT * FROM ask_messages WHERE conversation_id='aconv_old'").all());
  const saved=saveAskContext(f.db,f.user.id,f.input('save'));clearAskContext(f.db,f.user.id,f.input('clear'));restoreAskContext(f.db,f.user.id,saved.snapshot.id,f.input('restore'));
  assert.equal(JSON.stringify(f.db.prepare('SELECT * FROM sessions').all()),sessions);assert.equal(JSON.stringify(f.db.prepare("SELECT * FROM ask_messages WHERE conversation_id='aconv_old'").all()),old);
  assert.equal(getAskContextSnapshot(f.db,f.user.id,saved.snapshot.id).messages.length,0);
});
