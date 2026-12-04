import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { openDatabase } from '../src/db.mjs';
import { createUser, createChannel, createRun, transitionRun, publishBrief, subscribeChannel } from '../src/domain.mjs';

// Headless, disposable DB/workspaces, PORT=0 and loopback OpenAI SSE only.
// No queue drain, UI, production DB, collector shell, deployment or real model.
async function until(read, predicate, description, timeout = 12000) {
  const deadline = Date.now() + timeout;
  let value;
  do {
    value = await read();
    if (predicate(value)) return value;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail(`${description}: ${JSON.stringify(value)}`);
}

async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ask-http-runtime-')));
  const file = join(root, 'db.sqlite'), db = openDatabase(file);
  const requests = [], toolResults = [], held = new Map(), streams = new Set(), controllers = new Set();
  let child, diagnostics = '', readyTimer, sequence = 0;
  const mock = createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer ask-fixture-key');
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw), messages = body.messages || [];
      assert.equal(body.stream, true, 'exercise the real OpenAI SSE adapter');
      const names = (body.tools || []).map(tool => tool.function?.name);
      for (const forbidden of ['list_collectors','read_collector','run_collector','shell','submit_items','publish_brief','read_skill']) assert.ok(!names.includes(forbidden),`Ask must not advertise collector capability ${forbidden}`);
      const lastUser = messages.filter(m => m.role === 'user').at(-1);
      const marker = typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content);
      requests.push({marker, body});
      streams.add(res); res.once('close', () => streams.delete(res));
      const chunk = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({id:'ask-fixture',object:'chat.completion.chunk',created:1,model:'ask-test-model',choices:[{index:0,delta,finish_reason}]}) + '\n\n');
      const answer = text => { chunk({role:'assistant',content:text}); chunk({},'stop'); res.end('data: [DONE]\n\n'); };
      const call = (name, args) => { chunk({role:'assistant',tool_calls:[{index:0,id:'call_'+(++sequence),type:'function',function:{name,arguments:JSON.stringify(args)}}]}); chunk({},'tool_calls'); res.end('data: [DONE]\n\n'); };
      res.writeHead(200, {'content-type':'text/event-stream'});
      if (marker.startsWith('hold:')) {
        // Deliberately incomplete SSE: neither disconnect nor partial text is success.
        chunk({role:'assistant',content:'partial answer must not be saved'});
        held.set(marker, {res, finish: () => answer(`Answer to ${marker}`)});
        return;
      }
      if (marker.startsWith('fail:')) {
        chunk({role:'assistant',content:'failed partial must not be saved'});
        res.end('data: {malformed-json\n\n');
        return;
      }
      const start = messages.lastIndexOf(lastUser), current = messages.slice(start + 1);
      const calls = current.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls || []);
      const outputs = current.filter(m => m.role === 'tool');
      for (const output of outputs) {
        const tool = calls.find(c => c.id === output.tool_call_id);
        if (tool && !toolResults.some(r => r.id === tool.id)) toolResults.push({id:tool.id,name:tool.function.name,content:output.content,marker});
      }
      if (marker.startsWith('empty-final:')) {
        if (!outputs.length) {
          chunk({role:'assistant',content:'我来查'});
          call('web_search',{query:'empty final regression'});
        } else answer('');
        return;
      }
      if (marker.startsWith('tools:')) {
        const script = [
          ['web_search',{query:'fixture only'}],
          ['write_file',{path:'notes.txt',content:'private file evidence'}],
          ['read_file',{path:'notes.txt'}],
          ['present_file',{path:'notes.txt',name:'notes.txt'}],
          ['propose_action',{operation:'channel.create',payload:{name:'Approved fixture channel',enabled:false}}],
          ['propose_action',{operation:'channel.create',payload:{name:'Rejected fixture channel',enabled:false}}],
        ];
        if (outputs.length < script.length) { call(...script[outputs.length]); return; }
      }
      answer(`Answer to ${marker}`);
    } catch (error) {
      diagnostics += '\nMOCK: ' + error.stack;
      res.destroy(error);
    }
  });
  t.after(async () => {
    clearTimeout(readyTimer);
    for (const controller of controllers) controller.abort();
    // Kill the application first: an unfinished model client must not keep tests alive.
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit'); child.kill('SIGTERM');
      const force = setTimeout(() => child.kill('SIGKILL'), 3000);
      try { await exited; } finally { clearTimeout(force); }
    }
    for (const res of streams) res.destroy();
    mock.closeAllConnections();
    if (mock.listening) await new Promise(resolve => mock.close(resolve));
    db.close();
    // Verify the resolved removal target, never a computed unverified path.
    const absolute = realpathSync(root);
    assert.equal(absolute, root);
    assert.ok(absolute.startsWith(realpathSync(tmpdir()) + '/ask-http-runtime-'));
    rmSync(absolute, {recursive:true,force:true});
  });
  const users = {};
  for (const name of ['owner','reader','reader2','stranger']) users[name] = createUser(db,{name:'ask-http-'+name,password:'password-123',tier:'pro'});
  const channelId = createChannel(db,users.owner.id,{name:'Shared Ask fixture',enabled:false,published:true});
  subscribeChannel(db,users.reader.id,channelId); subscribeChannel(db,users.reader2.id,channelId);
  const publish = title => {
    const run = createRun(db,channelId); transitionRun(db,run,'collecting'); transitionRun(db,run,'writing');
    return publishBrief(db,{runId:run,channelId,title,sections:[]});
  };
  const briefId = publish('Shared Ask brief'), deletedBriefId = publish('Deleted Ask brief');
  db.prepare('UPDATE briefs SET deleted_at=? WHERE id=?').run(new Date().toISOString(),deletedBriefId);
  db.prepare('INSERT INTO sessions(id,brief_id,summary,created_at) VALUES(?,?,?,?)').run('legacy-session',briefId,'LEGACY SHARED SUMMARY',new Date().toISOString());
  db.prepare('INSERT INTO asks(id,session_id,role,message,created_at) VALUES(?,?,?,?,?)').run('legacy-message','legacy-session','assistant','LEGACY SHARED ANSWER',new Date().toISOString());
  mock.listen(0,'127.0.0.1'); await once(mock,'listening');
  const env={...process.env,DB_PATH:file,PORT:'0',ITEM_ROOT:join(root,'items'),SKILL_ROOT:join(root,'skills'),ASK_WORK_ROOT:join(root,'workspaces'),LLM_BASE_URL:`http://127.0.0.1:${mock.address().port}/v1`,LLM_API_KEY:'ask-fixture-key',LLM_MODEL:'ask-test-model',LLM_PROTOCOL:'openai'};
  delete env.REACH_CREDENTIAL_KEY; // Ask search/files/actions must not require connector credentials.
  child = spawn(process.execPath,['src/server.mjs'],{
    cwd:new URL('..',import.meta.url), stdio:['ignore','pipe','pipe'], env,
  });
  child.stderr.on('data',chunk => { diagnostics += chunk; });
  let output = '';
  const port = await new Promise((resolve,reject) => {
    readyTimer = setTimeout(() => reject(new Error('Ask server readiness timeout: '+diagnostics)),15000);
    child.once('error',reject); child.once('exit',() => reject(new Error('Ask server exited before ready: '+diagnostics)));
    child.stdout.on('data',chunk => { output += chunk; const match = /"listeningPort":(\d+)/.exec(output); if(match)resolve(Number(match[1])); });
  });
  clearTimeout(readyTimer);
  const base = `http://127.0.0.1:${port}`, tokens = {};
  const request = (path,role='reader',options={}) => fetch(base+path,{redirect:'manual',signal:AbortSignal.timeout(10000),...options,headers:{...(tokens[role]?{authorization:`Bearer ${tokens[role]}`} : {}),...options.headers}});
  for (const role of Object.keys(users)) {
    const response = await request('/api/v1/login',role,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'ask-http-'+role,password:'password-123'})});
    assert.equal(response.status,200); tokens[role] = (await response.json()).token; assert.ok(tokens[role]);
  }
  const json = async (path,role='reader',options={},status=200) => {
    const response = await request(path,role,options), data = await response.json();
    assert.equal(response.status,status,`${path}: ${JSON.stringify(data)}\n${diagnostics}`); return data;
  };
  const askPath = `/api/v1/briefs/${briefId}/ask`;
  const post = (path,body,role='reader',status=200) => json(path,role,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)},status);
  const enqueue = (message,requestId=message,role='reader') => post(askPath,{message,requestId},role,202);
  const snapshot = (role='reader') => json(askPath,role);
  const terminal = (execution,role='reader') => until(() => snapshot(role),s => s.executions.some(e => e.id===execution.id && ['completed','failed','cancelled'].includes(e.status)),`execution ${execution.id} terminal`);
  return {db,users,briefId,deletedBriefId,requests,toolResults,held,streams,controllers,request,json,post,askPath,enqueue,snapshot,terminal};
}

async function readSse(f,path,role='reader',headers={}) {
  const controller = new AbortController(); f.controllers.add(controller);
  const response = await f.request(path,role,{signal:controller.signal,headers:{accept:'text/event-stream',...headers}});
  assert.equal(response.status,200); assert.match(response.headers.get('content-type'),/text\/event-stream/);
  const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
  return {
    async next() {
      const deadline = setTimeout(() => controller.abort(),5000);
      try {
        for (;;) {
          let end;
          while ((end=buffer.indexOf('\n\n'))>=0) {
            const block=buffer.slice(0,end); buffer=buffer.slice(end+2);
            const data=/^data: (.+)$/m.exec(block), id=/^id: (\d+)$/m.exec(block);
            if(data&&id)return {id:Number(id[1]),data:JSON.parse(data[1]),block};
          }
          const part=await reader.read(); assert.equal(part.done,false,'SSE ended before event'); buffer+=decoder.decode(part.value,{stream:true});
        }
      } finally { clearTimeout(deadline); }
    },
    async close() { controller.abort(); await reader.cancel().catch(()=>{}); f.controllers.delete(controller); },
  };
}

test('private Ask HTTP snapshots, durable model execution, events and confirmations', {timeout:60000}, async t => {
  const f=await fixture(t);
  let conversations, accepted, toolsSnapshot;
  await t.test('real mobile principals share only the brief, never legacy/private histories',async()=>{
    const snapshots=await Promise.all(['owner','reader','reader2'].map(role=>f.snapshot(role)));
    conversations=Object.fromEntries(['owner','reader','reader2'].map((role,i)=>[role,snapshots[i].conversation]));
    assert.equal(new Set(Object.values(conversations).map(c=>c.id)).size,3);
    for(const [i,s] of snapshots.entries()){
      assert.equal(s.protocolVersion,3);assert.equal(s.conversation.kind,'agent');assert.equal(s.conversation.briefId,null);
      assert.deepEqual(s.messages,[]);assert.doesNotMatch(JSON.stringify(s),/LEGACY SHARED/);
      const main=await f.json('/api/v1/ask',['owner','reader','reader2'][i]);
      assert.equal(main.protocolVersion,3);assert.equal(main.agent.activeConversationId,s.conversation.id);
      assert.equal(main.context.conversation.id,s.conversation.id,'legacy brief GET aliases the principal’s main Agent context');
    }
    const repeated=await Promise.all(Array.from({length:6},()=>f.snapshot()));
    assert.ok(repeated.every(s=>s.conversation.id===conversations.reader.id));
    assert.equal(f.db.prepare("SELECT count(*) n FROM ask_conversations WHERE user_id=? AND kind='agent' AND brief_id IS NULL").get(f.users.reader.id).n,1);
    assert.equal(f.db.prepare('SELECT count(*) n FROM ask_conversations WHERE user_id=? AND brief_id=?').get(f.users.reader.id,f.briefId).n,0);
    assert.equal((await f.request(f.askPath,'anonymous')).status,401);
    assert.equal((await f.request(f.askPath,'stranger')).status,404);
    for(const method of ['GET','POST']) assert.equal((await f.request(`/api/v1/briefs/${f.deletedBriefId}/ask`,'owner',{method,...(method==='POST'?{headers:{'content-type':'application/json'},body:JSON.stringify({message:'no',requestId:'deleted'})}:{})})).status,404);
    for(const body of [{message:'missing id'},{message:'blank id',requestId:''},{message:'',requestId:'empty'}]) await f.post(f.askPath,body,'reader',400);
    assert.equal(f.requests.length,0,'reads and invalid sends cannot start model work');
  });
  await t.test('POST returns 202 durable entities and requestId retries reuse without duplicate model work',async()=>{
    accepted=await f.enqueue('plain: reader private','same-request');
    assert.deepEqual(Object.keys(accepted).sort(),['agent','conversation','execution','message','reused']);
    assert.equal(accepted.agent.activeConversationId,conversations.reader.id);
    assert.equal(accepted.conversation.kind,'agent');assert.equal(accepted.conversation.briefId,null);
    assert.equal(accepted.execution.sourceBriefId,f.briefId,'legacy brief POST pins the source on the main Agent execution');
    assert.equal(accepted.reused,false); assert.equal(accepted.message.role,'user'); assert.equal(accepted.message.text,'plain: reader private');
    assert.equal(accepted.execution.messageId,accepted.message.id); assert.equal(accepted.execution.requestId,'same-request');
    assert.equal(accepted.conversation.id,conversations.reader.id); assert.equal('deterministic' in accepted,false); assert.equal('answer' in accepted,false);
    const retry=await f.enqueue('plain: reader private','same-request');
    assert.equal(retry.reused,true); assert.equal(retry.execution.id,accepted.execution.id); assert.equal(retry.message.id,accepted.message.id);
    await f.post(f.askPath,{message:'different payload',requestId:'same-request'},'reader',409);
    const s=await f.terminal(accepted.execution);
    assert.equal(s.executions.find(e=>e.id===accepted.execution.id).status,'completed');
    assert.deepEqual(s.messages.map(m=>[m.role,m.text]),[['user','plain: reader private'],['assistant','Answer to plain: reader private']]);
    assert.equal(f.requests.filter(r=>r.marker==='plain: reader private').length,1);
    for(const role of ['owner','reader2']) assert.deepEqual((await f.snapshot(role)).messages,[]);
    assert.doesNotMatch(JSON.stringify(f.requests),/LEGACY SHARED/);
  });
  await t.test('event poll cursors and SSE reconnect replay only later durable events',async()=>{
    const path=`/api/v1/ask/conversations/${conversations.reader.id}/events`;
    const poll=await f.json(path+'?after=0');
    assert.ok(poll.events.length>=4); assert.equal(new Set(poll.events.map(e=>e.id)).size,poll.events.length);
    assert.ok(poll.events.every((e,i,a)=>i===0||e.id>a[i-1].id));
    const first=poll.events[0], tail=await f.json(path+`?after=${first.id}`);
    assert.deepEqual(tail.events.map(e=>e.id),poll.events.slice(1).map(e=>e.id));
    const stream=await readSse(f,path+'?after=0');
    const received=await stream.next(); assert.equal(received.id,first.id); assert.deepEqual(received.data,first); await stream.close();
    const resumed=await readSse(f,path,'reader',{'last-event-id':String(received.id)});
    const next=await resumed.next(); assert.equal(next.id,poll.events[1].id); await resumed.close();
    assert.deepEqual((await f.json(path+`?after=${poll.events.at(-1).id}`)).events,[]);
    assert.equal((await f.request(path,'owner')).status,404);
  });
  await t.test('SSE disconnect does not cancel; new messages queue FIFO and explicit cancellation is scoped',async()=>{
    const waiting=await f.enqueue('hold: detached','detach');
    await until(()=>f.held.has('hold: detached'),Boolean,'mock received detached execution');
    const path=`/api/v1/ask/conversations/${conversations.reader.id}`;
    const stream=await readSse(f,path+'/events'); await stream.next(); await stream.close();
    let s=await f.snapshot(); assert.equal(s.executions.find(e=>e.id===waiting.execution.id).status,'running');
    assert.equal(s.executions.find(e=>e.id===waiting.execution.id).cancelRequestedAt,null);
    const queued=await f.enqueue('plain: queued supplement','supplement');
    s=await f.snapshot(); assert.equal(s.executions.find(e=>e.id===queued.execution.id).status,'queued');
    assert.equal(f.requests.some(r=>r.marker==='plain: queued supplement'),false);
    const queuedCancel=await f.enqueue('plain: cancelled before model','queued-cancel');
    assert.equal((await f.post(path+`/executions/${queuedCancel.execution.id}/cancel`,{})).status,'cancelled');
    f.held.get('hold: detached').finish();
    s=await f.terminal(queued.execution); assert.equal(s.executions.find(e=>e.id===waiting.execution.id).status,'completed');
    assert.ok(s.messages.some(m=>m.role==='assistant'&&m.executionId===waiting.execution.id&&m.text.endsWith('Answer to hold: detached')),'a detached execution still publishes its complete streamed answer');
    assert.equal(f.requests.some(r=>r.marker==='plain: cancelled before model'),false,'queued cancellation never contacts a model');
    assert.equal(s.messages.some(m=>m.executionId===queuedCancel.execution.id&&m.role==='assistant'),false);
    const cancelled=await f.enqueue('hold: cancel','cancel');
    await until(()=>f.held.has('hold: cancel'),Boolean,'mock received cancellation execution');
    const cancelPath=path+`/executions/${cancelled.execution.id}/cancel`;
    await f.post(cancelPath,{},'owner',404);
    await f.post(`/api/v1/ask/conversations/${conversations.owner.id}/executions/${cancelled.execution.id}/cancel`,{},'owner',404);
    await f.post(cancelPath,{}); s=await f.terminal(cancelled.execution);
    assert.equal(s.executions.find(e=>e.id===cancelled.execution.id).status,'cancelled');
    assert.equal(s.messages.some(m=>m.executionId===cancelled.execution.id&&m.role==='assistant'),false);
    await until(()=>f.held.get('hold: cancel').res.destroyed,Boolean,'cancel closes underlying model client');
    assert.equal((await f.post(cancelPath,{})).status,'cancelled');
  });
  await t.test('broken model SSE fails without persisting partial assistant output',async()=>{
    const failed=await f.enqueue('fail: malformed stream','failed'); const s=await f.terminal(failed.execution);
    assert.equal(s.executions.find(e=>e.id===failed.execution.id).status,'failed');
    assert.equal(s.messages.some(m=>m.executionId===failed.execution.id&&m.role==='assistant'),false);
    assert.doesNotMatch(JSON.stringify(s),/failed partial must not be saved/);
  });
  await t.test('empty final stop fails while a tool preamble remains only an interim assistant bubble',async()=>{
    const run=await f.enqueue('empty-final: preamble then tool','empty-final');
    const s=await f.terminal(run.execution);
    assert.equal(s.executions.find(e=>e.id===run.execution.id).status,'failed');
    const bubbles=s.messages.filter(m=>m.executionId===run.execution.id&&m.role==='assistant');
    assert.deepEqual(bubbles.map(m=>m.text),['我来查'],'v3 keeps the emitted preamble, not an invented final answer');
    assert.ok(bubbles.every(m=>m.isFinal===0),'an interim bubble must never become final after an empty stop');
    assert.equal(f.db.prepare("SELECT count(*) n FROM ask_messages WHERE execution_id=? AND role='assistant' AND is_final=1").get(run.execution.id).n,0);
    assert.equal(f.requests.filter(r=>r.marker==='empty-final: preamble then tool').length,2,'mock supplied a tool turn followed by a normal stop with empty content');
    const output=f.toolResults.find(r=>r.marker==='empty-final: preamble then tool'&&r.name==='web_search');
    assert.ok(output,'web_search really ran before the empty final reply');
    assert.deepEqual(JSON.parse(typeof output.content==='string'?output.content:JSON.stringify(output.content)),{available:false,code:'search_not_configured'});
    assert.ok(s.activities.some(a=>a.executionId===run.execution.id&&a.toolName==='web_search'&&a.status==='completed'));
    assert.equal(s.events.some(e=>e.executionId===run.execution.id&&e.type==='execution.completed'),false);
  });
  await t.test('model tools get honest unavailable search and private files, with no unconfirmed mutation',async()=>{
    const before=f.db.prepare('SELECT * FROM channels ORDER BY id').all();
    const run=await f.enqueue('tools: files and proposals','tools');
    toolsSnapshot=await until(()=>f.snapshot(),s=>s.executions.some(e=>e.id===run.execution.id&&e.status==='waiting_approval'),'tools pause at first approval');
    assert.equal(toolsSnapshot.messages.some(m=>m.executionId===run.execution.id&&m.role==='assistant'),false);
    const result=name=>f.toolResults.find(r=>r.marker.startsWith('tools:')&&r.name===name);
    const text=result=>typeof result.content==='string'?result.content:JSON.stringify(result.content);
    assert.deepEqual(JSON.parse(text(result('web_search'))),{available:false,code:'search_not_configured'});
    assert.equal(JSON.parse(text(result('read_file'))).content,'private file evidence');
    assert.deepEqual(f.db.prepare('SELECT * FROM channels ORDER BY id').all(),before);
    assert.equal(toolsSnapshot.proposals.length,1); assert.ok(toolsSnapshot.proposals.every(p=>p.status==='pending'));
    for(const proposal of toolsSnapshot.proposals){
      const preview=proposal.preview;
      assert.ok(preview,'HTTP snapshot includes the pinned human-readable proposal preview');
      assert.equal(preview.operation,'channel.create'); assert.equal(preview.timeZone,'Asia/Shanghai');
      assert.equal(preview.before,null); assert.equal(preview.after.name,proposal.payload.name);
      assert.equal(preview.after.enabled,false); assert.equal(preview.after.published,false);
      assert.deepEqual(preview.schedule,{}); assert.deepEqual(preview.sources,[]);
      assert.ok(preview.changes.some(change=>change.field==='name'&&change.before===null&&change.after===proposal.payload.name));
      assert.equal(preview.quota.afterCount,preview.quota.ownedCount+1);
      assert.equal('baseline' in proposal,false); assert.equal('baselineJson' in proposal,false);
    }
    assert.equal(toolsSnapshot.artifacts.length,1);
    const artifact=toolsSnapshot.artifacts[0], path=`/api/v1/ask/conversations/${conversations.reader.id}/files/${artifact.id}`;
    const download=await f.request(path); assert.equal(download.status,200); assert.equal(await download.text(),'private file evidence');
    assert.equal(download.headers.get('x-content-type-options'),'nosniff'); assert.match(download.headers.get('content-disposition'),/attachment/);
    assert.equal((await f.request(path,'owner')).status,404);
    assert.equal((await f.request(`/api/v1/ask/conversations/${conversations.owner.id}/files/${artifact.id}`,'owner')).status,404);
    assert.deepEqual((await f.snapshot('reader2')).artifacts,[]);
  });
  await t.test('only authenticated HTTP approve/reject applies proposals; duplicates and cross-user IDs are safe',async()=>{
    const approve=toolsSnapshot.proposals.find(p=>p.payload.name==='Approved fixture channel');
    const path=p=>`/api/v1/ask/conversations/${conversations.reader.id}/proposals/${p.id}/decision`;
    const approveInput={decision:'approve',requestId:'approve-tools',expectedVersion:approve.version};
    await f.post(path(approve),approveInput,'owner',404);
    await f.post(`/api/v1/ask/conversations/${conversations.owner.id}/proposals/${approve.id}/decision`,approveInput,'owner',404);
    await f.post(path(approve),{...approveInput,decision:'yes'},'reader',400);
    await f.post(path(approve),{decision:'approve'},'reader',400); // Never fallback to v1 synchronous apply.
    const decided=await f.post(path(approve),approveInput,'reader',202);
    assert.equal(decided.proposal.status,'approved'); assert.equal(decided.execution.id,approve.executionId);
    assert.equal(decided.execution.status,'queued'); assert.equal(decided.decisionMessage.kind,'approval_decision');
    const retry=await f.post(path(approve),approveInput,'reader',202);
    assert.equal(retry.reused,true); assert.equal(retry.decisionMessage.id,decided.decisionMessage.id);
    toolsSnapshot=await until(()=>f.snapshot(),s=>s.proposals.some(p=>p.payload.name==='Rejected fixture channel'),'resumed model requests next distinct action');
    const reject=toolsSnapshot.proposals.find(p=>p.payload.name==='Rejected fixture channel');
    const rejectInput={decision:'reject',requestId:'reject-tools',expectedVersion:reject.version};
    assert.equal((await f.post(path(reject),rejectInput,'reader',202)).proposal.status,'rejected');
    assert.equal((await f.post(path(reject),{...rejectInput,requestId:'other-device',decision:'approve'},'reader',202)).proposal.status,'rejected');
    toolsSnapshot=await f.terminal({id:approve.executionId});
    const channels=f.db.prepare('SELECT * FROM channels WHERE name=?').all('Approved fixture channel');
    assert.equal(channels.length,1); assert.equal(channels[0].user_id,f.users.reader.id); assert.equal(channels[0].enabled,0); assert.equal(channels[0].published,0);
    assert.equal(f.db.prepare('SELECT count(*) n FROM channels WHERE name=?').get('Rejected fixture channel').n,0);
    assert.deepEqual((await f.snapshot('owner')).proposals,[]);
    const reader2=await f.enqueue('plain: second reader only','same-request','reader2'); await f.terminal(reader2.execution,'reader2');
    const model=f.requests.find(r=>r.marker==='plain: second reader only'); assert.ok(model); assert.doesNotMatch(JSON.stringify(model.body),/plain: reader private|private file evidence|LEGACY SHARED/);
    assert.equal(f.db.prepare('SELECT message FROM asks WHERE id=?').get('legacy-message').message,'LEGACY SHARED ANSWER');
    assert.equal(f.db.prepare("SELECT count(*) n FROM ask_executions WHERE status IN ('queued','running')").get().n,0,'no unfinished fixture jobs');
    await until(()=>f.streams.size,n=>n===0,'all model connections closed');
  });
  await t.test('soft deletion revokes existing private snapshots, events, files and approvals',async()=>{
    f.db.prepare('UPDATE briefs SET deleted_at=? WHERE id=?').run(new Date().toISOString(),f.briefId);
    const conversation=`/api/v1/ask/conversations/${conversations.reader.id}`;
    for(const role of ['owner','reader','reader2']) assert.equal((await f.request(f.askPath,role)).status,404);
    for(const path of [conversation,conversation+'/events',conversation+`/files/${toolsSnapshot.artifacts[0].id}`]){
      const denied=await f.json(path,'reader',{},403);assert.equal(denied.error.code,'source_access_revoked');
      assert.equal((await f.request(path,'stranger')).status,404,'cross-user contexts remain undiscoverable');
    }
    const denied=await f.post(conversation+`/proposals/${toolsSnapshot.proposals[0].id}/decision`,{decision:'approve'},'reader',403);
    assert.equal(denied.error.code,'source_access_revoked');
    const main=await f.json('/api/v1/ask');assert.equal(main.agent.contextStatus,'restricted');assert.equal(main.context,null);
    const agent=await f.json('/api/v1/ask/agent');assert.equal(agent.activeConversationId,conversations.reader.id);
    const updated=await f.json('/api/v1/ask/agent','reader',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({prompt:'Personal instructions remain editable',expectedVersion:agent.promptVersion})});
    assert.equal(updated.userPrompt,'Personal instructions remain editable');assert.equal(updated.contextStatus,'restricted');
    await f.post(f.askPath,{message:'cannot enqueue after delete',requestId:'after-delete'},'reader',404);
    assert.equal(f.db.prepare('SELECT count(*) n FROM ask_executions WHERE request_id=?').get('after-delete').n,0);
  });
});
