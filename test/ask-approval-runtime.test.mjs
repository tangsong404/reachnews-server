import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {openDatabase, now} from '../src/db.mjs';
import {createUser, createChannel, createRun, publishBrief, subscribeChannel} from '../src/domain.mjs';
import {makeAskRuntime} from '../src/ask-runtime.mjs';
import {makeAskHttp} from '../src/ask-http.mjs';
import {setAgentPrompt, ASK_RUNTIME_GUARD} from '../src/agent-config.mjs';
import {applyAskApproval} from '../src/ask-actions.mjs';
import {replaceSkillFiles, approveCollectorSkill, collectorPackage} from '../src/collector-skills.mjs';
import {seedCollectorSkills, TEST_COLLECTORS} from './helpers/collector-fixture.mjs';

async function until(read, predicate, label, timeout=10000) {
  let value; const deadline=Date.now()+timeout;
  do {value=await read();if(predicate(value))return value;await delay(15);}while(Date.now()<deadline);
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}

/** Reusable real SQLite + loopback OpenAI SSE fixture. HTTP wake can be paused
 * without changing production code, so 202 receipts are inspected BEFORE any
 * worker can apply. restart() closes/reopens SQLite and creates a fresh runtime;
 * no pending Promise, original Agent, or model connection survives restart. */
async function fixture(t) {
  const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'ask-approval-runtime-'))), file=join(root,'db.sqlite');
  const envKeys=['LLM_BASE_URL','LLM_API_KEY','LLM_MODEL','LLM_PROTOCOL','ASK_WORK_ROOT','ITEM_ROOT','SKILL_ROOT','REACH_CREDENTIAL_KEY'];
  const saved=Object.fromEntries(envKeys.map(k=>[k,process.env[k]]));
  let db=openDatabase(file),runtime,enabled=true,sequence=0,wakes=0;
  const requests=[],scripts=new Map(),streams=new Set();let mockError;
  const mock=createServer(async(req,res)=>{
    try {
      assert.equal(req.url,'/v1/chat/completions');assert.equal(req.headers.authorization,'Bearer approval-fixture-key');
      let raw='';for await(const part of req)raw+=part;
      const body=JSON.parse(raw);assert.equal(body.stream,true);
      const messages=body.messages||[],user=messages.filter(m=>m.role==='user').at(-1);
      const marker=typeof user?.content==='string'?user.content:JSON.stringify(user?.content);
      const record={marker,body};requests.push(record);
      for(const name of ['shell','run_collector','read_collector','list_collectors'])assert.ok(!body.tools?.some(t=>t.function.name===name));
      streams.add(res);res.once('close',()=>streams.delete(res));
      res.writeHead(200,{'content-type':'text/event-stream'});
      const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'approval-fixture',object:'chat.completion.chunk',created:1,model:'approval-test',choices:[{index:0,delta,finish_reason}]})+'\n\n');
      const end=()=>res.end('data: [DONE]\n\n');
      const current=messages.slice(messages.lastIndexOf(user)+1),outputs=current.filter(m=>m.role==='tool');
      const script=scripts.get(marker)||[];
      if(outputs.length<script.length){
        const step=script[outputs.length],batch=Array.isArray(step)?step:[step];
        const calls=batch.map((s,index)=>({index,id:'approval_call_'+(++sequence),type:'function',function:{name:s.name,arguments:JSON.stringify(s.args)}}));
        record.sentCalls=calls;chunk({role:'assistant',tool_calls:calls});chunk({},'tool_calls');end();return;
      }
      chunk({role:'assistant',content:'Actual outcome: '+(outputs.at(-1)?.content||marker)});chunk({},'stop');end();
    } catch(error){mockError=error;res.destroy(error);}
  });
  mock.listen(0,'127.0.0.1');await once(mock,'listening');
  Object.assign(process.env,{LLM_BASE_URL:`http://127.0.0.1:${mock.address().port}/v1`,LLM_API_KEY:'approval-fixture-key',LLM_MODEL:'approval-test',LLM_PROTOCOL:'openai',ASK_WORK_ROOT:join(root,'workspaces'),ITEM_ROOT:join(root,'items'),SKILL_ROOT:join(root,'skills')});
  delete process.env.REACH_CREDENTIAL_KEY;
  seedCollectorSkills(db);
  const users={};for(const role of ['owner','actor','other'])users[role]=createUser(db,{name:'approval-'+role,tier:'pro'});
  const skillId=TEST_COLLECTORS[0].id;
  const channelId=createChannel(db,users.owner.id,{name:'PRIVATE SOURCE',prompt:'PRIVATE SOURCE PROMPT',enabled:false,published:true,collectorSkillIds:[skillId]});
  for(const role of ['actor','other'])subscribeChannel(db,users[role].id,channelId);
  const runId=createRun(db,channelId);db.prepare("UPDATE runs SET state='writing' WHERE id=?").run(runId);
  db.prepare('INSERT INTO items(id,run_id,connector_id,title,url,content_path,created_at) VALUES(?,?,?,?,?,?,?)').run('approval-item',runId,skillId,'Private item','https://example.invalid','unused',now());
  const briefId=publishBrief(db,{runId,channelId,title:'PRIVATE BRIEF',sections:[{title:'News',items:[{itemIds:['approval-item']}]}]});
  const newRuntime=()=>makeAskRuntime(db,{pollMs:100000,maxActive:1});runtime=newRuntime();
  const dispatcher={wake(){wakes++;if(enabled)runtime.wake();}};
  const http=createServer(async(req,res)=>{
    const role=String(req.headers.authorization||'').replace('Bearer ',''),user=users[role];
    if(!user){res.writeHead(401);res.end('{}');return;}
    try {if(!await makeAskHttp(db,dispatcher)(req,res,new URL(req.url,'http://localhost'),user)){res.writeHead(404);res.end('{}');}}
    catch(error){mockError=error;res.destroy(error);}
  });
  http.listen(0,'127.0.0.1');await once(http,'listening');
  t.after(async()=>{
    await runtime.close();http.closeAllConnections();await new Promise(r=>http.close(r));
    for(const res of streams)res.destroy();mock.closeAllConnections();await new Promise(r=>mock.close(r));db.close();
    for(const k of envKeys){if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];}
    const absolute=fs.realpathSync(root);assert.equal(absolute,root);assert.ok(absolute.startsWith(fs.realpathSync(tmpdir())+'/ask-approval-runtime-'));fs.rmSync(absolute,{recursive:true,force:true});
    if(mockError)throw mockError;
  });
  const base=`http://127.0.0.1:${http.address().port}`,askPath=`/api/v1/briefs/${briefId}/ask`;
  const request=(path,{role='actor',...opts}={})=>fetch(base+path,{signal:AbortSignal.timeout(10000),...opts,headers:{authorization:`Bearer ${role}`,...opts.headers}});
  const json=async(path,opts={},status=200)=>{const response=await request(path,opts),data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data;};
  const post=(path,body,status=202,role='actor',headers={})=>json(path,{role,method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)},status);
  const snapshot=(role='actor')=>json(askPath,{role});
  const enqueue=(message,role='actor')=>post(askPath,{message,requestId:message},202,role);
  const row=id=>db.prepare('SELECT * FROM ask_executions WHERE id=?').get(id);
  const waiting=async(exec)=>{await until(()=>row(exec.id),e=>e.status==='waiting_approval','waiting approval');await until(()=>runtime.activeCount(),n=>n===0,'worker released');return (await snapshot()).proposals.find(p=>p.executionId===exec.id&&p.status==='pending');};
  const terminal=exec=>until(()=>row(exec.id),e=>['completed','failed','cancelled'].includes(e.status),'execution terminal');
  const path=p=>`/api/v1/ask/conversations/${p.conversationId}/proposals/${p.id}/decision`;
  const decide=(p,decision='approve',extra={},status=202,role='actor')=>post(path(p),{decision,requestId:'decision-'+p.id,expectedVersion:p.version,...extra},status,role);
  return {get db(){return db;},root,users,skillId,channelId,briefId,requests,scripts,request,json,post,snapshot,enqueue,row,waiting,terminal,path,decide,
    async pause(){enabled=false;await runtime.close();},
    async restart({run=true}={}){enabled=false;await runtime.close();db.close();db=openDatabase(file);runtime=newRuntime();enabled=run;if(run)runtime.wake();},
    pump(){enabled=true;runtime.wake();},get wakes(){return wakes;},get active(){return runtime.activeCount();}};
}
const create=(name='Authorized once')=>({name:'propose_action',args:{operation:'channel.create',payload:{name,enabled:false}}});
const business=(f,name='Authorized once')=>f.db.prepare('SELECT * FROM channels WHERE name=?').all(name);

test('approval v3 via legacy brief alias survives restart, releases slot, blocks same-conversation queue and resumes original tool chain once',{timeout:30000},async t=>{
  const f=await fixture(t),marker='approve with earlier private file';
  const originalWrite=fs.writeFileSync;let privateWrites=0;
  fs.writeFileSync=(path,...args)=>{if(String(args[0])==='written exactly once')privateWrites++;return originalWrite(path,...args);};
  t.after(()=>{fs.writeFileSync=originalWrite;});
  setAgentPrompt(f.db,'ask','CUSTOM ASK INITIAL CLAIM: be concise',now);
  f.scripts.set(marker,[{name:'write_file',args:{path:'before.txt',content:'written exactly once'}},create()]);
  const accepted=await f.enqueue(marker),p=await f.waiting(accepted.execution);
  const initialSystem=f.requests.find(r=>r.marker===marker).body.messages.find(m=>m.role==='system').content;
  assert.ok(initialSystem.includes('CUSTOM ASK INITIAL CLAIM: be concise'));assert.ok(initialSystem.includes(ASK_RUNTIME_GUARD),'editable Ask prompt cannot remove fixed runtime guard');
  assert.equal(p.version,1);assert.equal(p.actionStatus,'not_started');assert.ok(p.summary);assert.ok(p.toolCallId);assert.ok(Array.isArray(p.effects));assert.ok(Array.isArray(p.warnings));
  const raw=f.row(accepted.execution.id);assert.equal(raw.worker_token,null);assert.equal(raw.lease_until,null);assert.equal(f.active,0);assert.equal(business(f).length,0);
  let s=await f.snapshot();assert.equal(s.protocolVersion,3);assert.equal(s.capabilities.approvalContinuation,true);
  assert.equal(s.conversation.kind,'agent');assert.equal(s.conversation.briefId,null);assert.equal(accepted.execution.sourceBriefId,f.briefId);
  const main=await f.json('/api/v1/ask');assert.equal(main.agent.id,accepted.agent.id);assert.equal(main.context.conversation.id,s.conversation.id);
  const dto=s.executions.find(e=>e.id===accepted.execution.id);assert.equal(dto.waitingRequestId,p.id);assert.equal(dto.resumeReason,null);assert.equal('checkpointJson' in dto,false);assert.equal('workerToken' in dto,false);
  assert.equal(s.messages.some(m=>m.role==='assistant'),false);assert.equal(s.events.some(e=>e.type==='execution.completed'),false);
  const queued=await f.enqueue('同意');assert.equal(f.row(queued.execution.id).status,'queued');assert.equal(f.db.prepare('SELECT count(*) n FROM ask_decisions').get().n,0);
  const other=await f.enqueue('other conversation can use only running slot','other');assert.equal((await f.terminal(other.execution)).status,'completed');assert.equal(f.row(queued.execution.id).status,'queued');
  assert.equal(f.requests.some(r=>r.marker==='同意'),false);assert.equal(f.requests.filter(r=>r.marker===marker).length,2);
  await f.restart({run:false});assert.equal(f.row(accepted.execution.id).status,'waiting_approval');assert.equal(f.requests.filter(r=>r.marker===marker).length,2);
  await f.post(f.path(p),{decision:'approve'},400);await f.decide(p,'approve',{expectedVersion:99},409);await f.decide(p,'approve',{},404,'other');
  const first=await f.decide(p),again=await f.decide(p);assert.equal(first.reused,false);assert.equal(again.reused,true);assert.equal(again.decisionMessage.id,first.decisionMessage.id);
  assert.equal(first.execution.id,accepted.execution.id);assert.equal(first.execution.status,'queued');assert.equal(first.execution.resumeReason,'approval_decision');assert.equal(first.proposal.actionStatus,'queued');
  assert.equal(first.decisionMessage.kind,'approval_decision');assert.equal(first.decisionMessage.proposalId,p.id);assert.equal(first.decisionMessage.decision,'approve');
  assert.equal((await f.decide(p,'reject',{requestId:'second-device'})).proposal.decision,'approve');
  await f.decide(p,'reject',{},409);await f.decide(p,'approve',{expectedVersion:2},409);
  assert.equal(business(f).length,0,'HTTP 202 records/schedules only, even after double click and another device');
  assert.equal(f.db.prepare('SELECT count(*) n FROM ask_messages WHERE kind=\'approval_decision\'').get().n,1);
  setAgentPrompt(f.db,'ask','CUSTOM ASK RESUMED CLAIM: report actual result',now);
  f.pump();assert.equal((await f.terminal(accepted.execution)).status,'completed');await f.terminal(queued.execution);
  assert.equal(business(f).length,1);assert.equal(business(f)[0].user_id,f.users.actor.id);
  const turns=f.requests.filter(r=>r.marker===marker);assert.equal(turns.length,3,'resume continues rather than replaying original prompt');
  const resumedSystem=turns[2].body.messages.find(m=>m.role==='system').content;
  assert.ok(resumedSystem.includes('CUSTOM ASK RESUMED CLAIM: report actual result'));assert.equal(resumedSystem.includes('CUSTOM ASK INITIAL CLAIM'),false);assert.ok(resumedSystem.includes(ASK_RUNTIME_GUARD),'fresh resume claim reloads custom prompt and retains fixed guard');
  const result=turns[2].body.messages.find(m=>m.role==='tool'&&m.tool_call_id===p.toolCallId);assert.ok(result,'original toolCall ID receives real action outcome');assert.equal(JSON.parse(result.content).status,'succeeded');
  assert.equal(turns[2].body.messages.at(-1).role,'tool','agent.continue gets saved tool chain, not a new original prompt');
  assert.equal(f.db.prepare("SELECT count(*) n FROM ask_activities WHERE execution_id=? AND tool_name='write_file'").get(accepted.execution.id).n,1);
  assert.equal(privateWrites,1,'completed pre-approval filesystem write is not replayed after runtime/DB restart');
  assert.equal(f.db.prepare("SELECT count(*) n FROM ask_events WHERE execution_id=? AND type='approval.action_succeeded'").get(accepted.execution.id).n,1);
  s=await f.snapshot();for(const type of ['approval.requested','approval.decided','execution.resumed','approval.action_started','approval.action_succeeded'])assert.ok(s.events.some(e=>e.type===type),type);
  assert.equal(s.messages.filter(m=>m.kind==='approval_decision').length,1);assert.doesNotMatch(JSON.stringify(s),/checkpointJson|workerToken|approval-fixture-key/);
  // Repeated worker attempt on the same committed action must use its receipt.
  await f.pause();f.db.prepare("UPDATE ask_executions SET status='running',worker_token='receipt-check',lease_until=? WHERE id=?").run(new Date(Date.now()+60000).toISOString(),accepted.execution.id);
  const replay=applyAskApproval(f.db,{userId:f.users.actor.id,conversationId:p.conversationId,executionId:p.executionId,workerToken:'receipt-check'});assert.equal(replay.toolResult.status,'succeeded');assert.equal(business(f).length,1);
});

test('reject feeds skipped outcome to model without reapplying; later tool in one batch is never dispatched',{timeout:20000},async t=>{
  const f=await fixture(t),marker='reject batched action';
  f.scripts.set(marker,[[create('Rejected business'),{name:'write_file',args:{path:'must-not-run.txt',content:'forbidden later batch'}}]]);
  const run=await f.enqueue(marker),p=await f.waiting(run.execution);assert.equal(f.db.prepare('SELECT count(*) n FROM ask_proposals').get().n,1);
  await f.pause();const receipt=await f.decide(p,'reject');assert.equal(receipt.proposal.status,'rejected');assert.equal(receipt.proposal.actionStatus,'queued');
  assert.equal((await f.decide(p,'approve',{requestId:'different-device'})).proposal.decision,'reject');
  await f.restart();assert.equal((await f.terminal(run.execution)).status,'completed');assert.equal(business(f,'Rejected business').length,0);
  const turns=f.requests.filter(r=>r.marker===marker);assert.equal(turns.length,2);const output=turns[1].body.messages.find(m=>m.role==='tool'&&m.tool_call_id===p.toolCallId);assert.ok(output);assert.deepEqual(JSON.parse(output.content),{decision:'reject',status:'skipped',reason:'user_denied',result:null});
  assert.match(turns[1].body.messages.find(m=>m.role==='system').content,/user_denied/);
  assert.equal(f.db.prepare("SELECT count(*) n FROM ask_activities WHERE tool_name='write_file'").get().n,0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM ask_proposals').get().n,1,'no repeated rejected request');
  assert.equal(turns[1].body.messages.flatMap(m=>m.tool_calls||[]).some(c=>c.function.name==='write_file'),false,'checkpoint drops unexecuted sibling call');
});

test('rejected action cannot be re-requested by model continuation; Idempotency-Key is a strict decision identity',{timeout:20000},async t=>{
  const f=await fixture(t),marker='model tries denied operation twice';f.scripts.set(marker,[create('Denied twice'),create('Denied twice')]);
  const run=await f.enqueue(marker),p=await f.waiting(run.execution);await f.pause();
  const receipt=await f.post(f.path(p),{decision:'reject',expectedVersion:p.version},202,'actor',{'idempotency-key':'header-decision-key'});
  assert.equal(receipt.proposal.decision,'reject');
  const retry=await f.post(f.path(p),{decision:'reject',expectedVersion:p.version},202,'actor',{'idempotency-key':'header-decision-key'});assert.equal(retry.reused,true);
  await f.post(f.path(p),{decision:'approve',expectedVersion:p.version},409,'actor',{'idempotency-key':'header-decision-key'});
  await f.restart();assert.equal((await f.terminal(run.execution)).status,'completed');assert.equal(business(f,'Denied twice').length,0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM ask_proposals').get().n,1,'server rejects repeated denied payload in same execution');
  assert.equal(f.requests.filter(r=>r.marker===marker).length,3,'one rejected repeated tool call returns an error, not a second approval wait');
});

test('expiry, cancellation, revocation, quota and source-version changes fail closed across decision/resume',{timeout:60000},async t=>{
  for(const boundary of ['expired-before','expired-after','cancel-before','cancel-after','revoke-before','revoke-after','quota-before','quota-after','version-before','version-after','approval-revoked','busy-after','timezone-after'])await t.test(boundary,async t=>{
    const f=await fixture(t),marker='boundary '+boundary;
    const sourceChange=/version|approval-revoked/.test(boundary);
    const target=boundary==='busy-after'?createChannel(f.db,f.users.actor.id,{name:'Busy target original',enabled:false}):null;
    const step=target?{name:'propose_action',args:{operation:'channel.edit',payload:{channelId:target,name:'Boundary business'}}}:sourceChange?{name:'propose_action',args:{operation:'follow.create',payload:{name:'Boundary business',collectorSkillIds:[f.skillId],eventKey:'boundary'}}}:create('Boundary business');
    f.scripts.set(marker,[step]);
    const run=await f.enqueue(marker),p=await f.waiting(run.execution);await f.pause();
    const before=boundary.endsWith('before');if(!before)await f.decide(p);
    if(boundary.startsWith('expired'))f.db.prepare('UPDATE ask_proposals SET expires_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z',p.id);
    if(boundary.startsWith('cancel'))await f.post(`/api/v1/ask/conversations/${p.conversationId}/executions/${run.execution.id}/cancel`,{},200);
    if(boundary.startsWith('revoke'))f.db.prepare('DELETE FROM channel_subscriptions WHERE user_id=? AND channel_id=?').run(f.users.actor.id,f.channelId);
    if(boundary.startsWith('quota')){f.db.prepare("UPDATE users SET tier='free' WHERE id=?").run(f.users.actor.id);createChannel(f.db,f.users.actor.id,{name:'Quota consumed',enabled:false});}
    if(boundary.startsWith('version')){replaceSkillFiles(f.db,f.skillId,[{path:'scripts/fetch.sh',content:'printf changed'}]);approveCollectorSkill(f.db,f.skillId,{version:collectorPackage(f.db,f.skillId).version,scripts:['scripts/fetch.sh']});}
    if(boundary==='approval-revoked')f.db.prepare('DELETE FROM collector_skill_approvals WHERE skill_id=?').run(f.skillId);
    if(boundary==='busy-after')createRun(f.db,target);
    if(boundary==='timezone-after')f.db.prepare("INSERT INTO admin_settings(key,value,updated_at) VALUES('timeZone','UTC',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").run(now());
    if(before){const receipt=await f.decide(p,'approve',{},boundary==='revoke-before'?403:202);if(boundary==='revoke-before')assert.equal(receipt.error.code,'source_access_revoked');else assert.notEqual(receipt.proposal.actionStatus,'succeeded');}
    await f.restart();await f.terminal(run.execution);assert.equal(business(f,'Boundary business').length,0,'no partial business writes');
    const proposal=f.db.prepare('SELECT * FROM ask_proposals WHERE id=?').get(p.id);assert.notEqual(proposal.action_status,'succeeded');
    if(boundary.startsWith('revoke')||boundary.startsWith('cancel'))assert.equal(f.requests.filter(r=>r.marker===marker).length,1,'no further model access');
    else {const turn=f.requests.filter(r=>r.marker===marker).at(-1),result=turn.body.messages.find(m=>m.role==='tool'&&m.tool_call_id===p.toolCallId);assert.ok(result,'model receives failed/skipped fixed action');assert.ok(['failed','skipped'].includes(JSON.parse(result.content).status));}
  });
});

test('successful current-source unsubscribe ends access with minimal actor-only receipt, no subsequent model',{timeout:20000},async t=>{
  const f=await fixture(t),marker='unsubscribe private current source';f.scripts.set(marker,[{name:'propose_action',args:{operation:'channel.unsubscribe',payload:{channelId:f.channelId}}}]);
  const run=await f.enqueue(marker),p=await f.waiting(run.execution);assert.ok(p.warnings.length>0);await f.pause();await f.decide(p);await f.restart();
  assert.equal((await f.terminal(run.execution)).status,'completed');assert.equal(f.requests.filter(r=>r.marker===marker).length,1,'no model after the action removes brief access');
  assert.equal((await f.request(`/api/v1/briefs/${f.briefId}/ask`)).status,404);
  const denied=await f.json(`/api/v1/ask/conversations/${p.conversationId}`,{},403);assert.equal(denied.error.code,'source_access_revoked');
  const main=await f.json('/api/v1/ask');assert.equal(main.agent.contextStatus,'restricted');assert.equal(main.context,null);
  const agent=await f.json('/api/v1/ask/agent');assert.equal(agent.id,run.agent.id);assert.equal(agent.contextStatus,'restricted');
  const path=`/api/v1/ask/conversations/${p.conversationId}/proposals/${p.id}/receipt`,receipt=await f.json(path);
  assert.equal(receipt.actionStatus,'succeeded');assert.equal(receipt.result.accessLost,true);assert.equal(receipt.result.result.subscribed,false);
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE|payload|preview|summary|checkpoint|toolCall|approval-fixture-key/);
  assert.equal((await f.request(path,{role:'other'})).status,404);assert.equal((await f.request(path,{role:'owner'})).status,404);
  assert.equal(f.db.prepare("SELECT count(*) n FROM ask_messages WHERE execution_id=? AND role='assistant'").get(run.execution.id).n,0);
});
