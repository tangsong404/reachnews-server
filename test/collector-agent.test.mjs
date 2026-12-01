import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../src/db.mjs';
import {createUser,createChannel,createRun,transitionRun} from '../src/domain.mjs';
import {seedCollectorSkills,TEST_COLLECTORS} from './helpers/collector-fixture.mjs';
import {replaceSkillFiles,collectorPackage,approveCollectorSkill,collectorCapability} from '../src/collector-skills.mjs';
import {makeRunEngine} from '../src/run-engine.mjs';
import {redactCollectorText,collectorTools} from '../src/collector-tools.mjs';
import {createCollectorWorkspace,destroyCollectorWorkspace} from '../src/collector-shell.mjs';
import {createRecorder} from '../src/trace.mjs';

test('secret redaction handles structured values and escaped strings',()=>{
 const secret='value"with\\quotes\nand中文';
 const secrets={TOKEN:secret};
 const pythonJson=JSON.stringify({token:secret}).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
 for(const data of [{stdout:secret,args:[secret]},JSON.stringify({stdout:secret}),{stdout:JSON.stringify({token:secret})},pythonJson]){
  const output=redactCollectorText(data,secrets);assert.doesNotMatch(output,/with/);assert.match(output,/REDACTED/);
 }
});
test('collector tools scope read and require actual successful execution before accepting output',async()=>{
 const root=mkdtempSync(join(tmpdir(),'collector-tools-')),db=openDatabase(join(root,'db.sqlite'));seedCollectorSkills(db);
 const user=createUser(db,{name:'owner'}),channel=createChannel(db,user.id,{name:'test',collectorSkillIds:[TEST_COLLECTORS[0].id]});const runId=createRun(db,channel);
 const cap=collectorCapability(db,TEST_COLLECTORS[0].id),workspace=createCollectorWorkspace(cap),recorder=createRecorder(db,runId),traceId=recorder.startTrace({role:'collector',label:'test'}),saved=[];
 try{
  const scope=collectorTools({db,runId,cap,workspace,recorder,traceId,saved});
  assert.equal((await scope.tools[0].execute('a',{name:TEST_COLLECTORS[1].name})).isError,true);
  assert.equal((await scope.tools[2].execute('b',{path:'result.json'})).isError,true);
  const read=await scope.tools[0].execute('c',{});
  const manifest=JSON.parse(read.content[0].text);
  assert.equal(manifest.entrypointCommand,'sh');assert.deepEqual(manifest.scripts,['scripts/fetch.sh']);
  const shell=await scope.tools[1].execute('d',{command:'sh',args:['scripts/fetch.sh']});assert.equal(shell.isError,false);
  await scope.tools[2].execute('e',{path:'result.json'});assert.equal(scope.complete().status,'empty');
 }finally{destroyCollectorWorkspace(workspace);db.close();}
});

async function runAgentScenario(mode='happy'){
 const root=mkdtempSync(join(tmpdir(),'collector-agents-')),db=openDatabase(join(root,'db.sqlite'));seedCollectorSkills(db);
 const scripts=new Map();let seq=0,writerRequests=0,writerAborted=false;const controller=new AbortController();
 const server=createServer(async(req,res)=>{
  let text='';for await(const b of req)text+=b;const body=JSON.parse(text);const messages=body.messages||[];
  const system=String(messages.find(m=>m.role==='system')?.content||'');
  const prior=messages.filter(m=>m.role==='tool').length;
  const tools=[];let content='';
  const call=(name,args)=>tools.push({id:'tool_'+(++seq),type:'function',function:{name,arguments:JSON.stringify(args)}});
  if(system.includes('独立采集Agent')){
   const label=system.includes('test-secondary')?'secondary':'primary';
   const names=messages.filter(m=>m.role==='assistant').flatMap(m=>m.tool_calls||[]).map(t=>t.function.name);
   if(!names.includes('read_skill'))call('read_skill',{});
   else if(!names.includes('shell')){
    if(mode==='update-queued'&&label==='primary'){
      const id=TEST_COLLECTORS[1].id;
      replaceSkillFiles(db,id,[{path:'scripts/fetch.sh',content:'printf \"%s\\n\" \"new version must not execute in old Run\" >&2; exit 1'}]);
      approveCollectorSkill(db,id,{version:collectorPackage(db,id).version,scripts:['scripts/fetch.sh']});
    }
    scripts.set(label,(scripts.get(label)||0)+1);call('shell',{command:'sh',args:['scripts/fetch.sh']});
   }
   else if(!names.includes('submit_items'))call('submit_items',{path:'result.json'});
   else content='采集完成';
  }else if(system.includes('主 agent')){
   if(['parent-interrupted','cancel-after-writer'].includes(mode)&&messages.some(m=>m.role==='assistant'&&(m.tool_calls||[]).some(t=>t.function.name==='dispatch_writer'))){if(mode==='cancel-after-writer')controller.abort(new Error('cancel-after-writer'));res.destroy();return;}
   if(!prior){call('dispatch_collector',{skillId:TEST_COLLECTORS[0].id,instructions:'repeat must reuse'});call('dispatch_collector',{skillId:TEST_COLLECTORS[0].id,instructions:'repeat twice'});}
   else if(!messages.some(m=>m.role==='assistant'&&(m.tool_calls||[]).some(t=>t.function.name==='dispatch_writer')))call('dispatch_writer',{instructions:'write true items'});
   else if(!messages.some(m=>m.role==='assistant'&&(m.tool_calls||[]).some(t=>t.function.name==='publish_brief')))call('publish_brief',{title:'两个测试来源的可核验进展',memorySummary:'test evidence',groups:[]});
   else content='完成';
  }else{
   writerRequests++;
   if(mode==='writer-cancel'){
     if(writerRequests===1){content='not valid json';}
     else {res.on('close',()=>{writerAborted=true;});setTimeout(()=>controller.abort(new Error('cancel-writer-retry')),50);return;}
   }
   const items=db.prepare('SELECT * FROM items').all();
   if(mode!=='writer-cancel')content=JSON.stringify({title:'两个测试来源的可核验进展',summary:'两个测试技能均产生真实文件素材。',body:{paragraphs:[{segments:[{type:'text',text:'## 两个来源分别采集'}]},{segments:items.map(i=>({type:'link',text:i.title,url:i.url}))}]}});
  }
  if(body.stream){
    res.writeHead(200,{'content-type':'text/event-stream'});
    const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'completion',object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'test-model',choices:[{index:0,delta,finish_reason}]})+'\n\n');
    chunk({role:'assistant',...(tools.length?{tool_calls:tools.map((tool,index)=>({index,...tool}))}:{content})});chunk({},tools.length?'tool_calls':'stop');res.end('data: [DONE]\n\n');
  }else{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({id:'completion',object:'chat.completion',created:Math.floor(Date.now()/1000),model:'test-model',choices:[{index:0,message:{role:'assistant',content:content||null,...(tools.length?{tool_calls:tools}:{})},finish_reason:tools.length?'tool_calls':'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}));}
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const previous={...Object.fromEntries(['LLM_BASE_URL','LLM_API_KEY','LLM_MODEL','LLM_PROTOCOL','ITEM_ROOT'].map(k=>[k,process.env[k]]))};
 process.env.LLM_BASE_URL=`http://127.0.0.1:${server.address().port}/v1`;process.env.LLM_API_KEY='test';process.env.LLM_MODEL='test-model';process.env.LLM_PROTOCOL='openai';process.env.ITEM_ROOT=join(root,'items');
 try{
  for(const [index,skill]of TEST_COLLECTORS.slice(0,2).entries()){
   replaceSkillFiles(db,skill.id,[{path:'scripts/fetch.sh',content:`printf '%s\\n' '[{"title":"fixture ${index}","url":"https://example.com/${index}","content":"Raw fixture evidence ${index}"}]' > result.json\n`}]);
   approveCollectorSkill(db,skill.id,{version:collectorPackage(db,skill.id).version,scripts:['scripts/fetch.sh']});
  }
  const user=createUser(db,{name:'owner'}),channelId=createChannel(db,user.id,{name:'测试采集链',prompt:'测试fixture',collectorSkillIds:TEST_COLLECTORS.slice(0,2).map(s=>s.id)});
  const runId=createRun(db,channelId);transitionRun(db,runId,'collecting');
  db.prepare('UPDATE runs SET resume_count=3 WHERE id=?').run(runId);
  const engine=makeRunEngine(db,{maxCollectors:1});
  const result=await engine.executeRun(runId,channelId,controller.signal);
   if(mode==='cancel-after-writer'){
     assert.equal(result.state,'failed');assert.equal(controller.signal.aborted,true);
     assert.equal(db.prepare('SELECT count(*) c FROM briefs WHERE run_id=?').get(runId).c,0);return;
   }
   if(mode==='writer-cancel'){
     assert.equal(result.state,'failed');assert.equal(writerRequests,2);
     await new Promise(r=>setTimeout(r,50));assert.equal(writerAborted,true,'cancel must close the second model request');
     assert.equal(db.prepare('SELECT count(*) c FROM briefs WHERE run_id=?').get(runId).c,0);
     return;
   }
  assert.equal(result.state,'published',JSON.stringify(result));
   if(mode==='update-queued'){
    const child=db.prepare("SELECT status FROM agent_traces WHERE run_id=? AND role='collector'").all(runId);
    assert.equal(child.filter(t=>t.status==='failed').length,1);
    assert.equal(scripts.get('primary'),1);assert.equal(scripts.has('secondary'),false);
    assert.equal(db.prepare('SELECT count(*) c FROM items WHERE run_id=?').get(runId).c,1);
    return;
   }
  const items=db.prepare('SELECT * FROM items WHERE run_id=?').all(runId);assert.equal(items.length,2);
  assert.equal(scripts.get('primary'),1);assert.equal(scripts.get('secondary'),1);
  const traces=db.prepare('SELECT * FROM agent_traces WHERE run_id=?').all(runId);assert.equal(traces.filter(t=>t.role==='collector').length,2);assert.equal(traces.filter(t=>t.role==='writer').length,1);
  const calls=db.prepare('SELECT tool_name FROM agent_tool_calls WHERE run_id=?').all(runId).map(c=>c.tool_name);
  assert.equal(calls.filter(n=>n==='shell').length,2);assert.equal(calls.filter(n=>n==='submit_items').length,2);assert.ok(!calls.includes('fetch_source'));
  for(const item of items){assert.match(readFileSync(item.content_path,'utf8'),/Raw fixture evidence/);assert.equal(JSON.parse(item.metadata_json).collectorSkill.id,item.connector_id);}
  const brief=db.prepare('SELECT * FROM briefs WHERE run_id=?').get(runId);assert.equal(JSON.parse(brief.sections_json).length,2);assert.ok(brief.body_json);
 }finally{
  for(const [key,value]of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));db.close();
 }
}

test('actual Pi Agents execute each selected Skill exactly once, then writer publishes true items',()=>runAgentScenario());
test('cancel during the second writer prompt aborts the model request and cannot publish',()=>runAgentScenario('writer-cancel'));
test('queued collector refuses a newer reapproved package rather than hot-swapping',()=>runAgentScenario('update-queued'));
test('completed writer result survives a later parent stream interruption',()=>runAgentScenario('parent-interrupted'));
test('explicit cancellation after writer completion never publishes',()=>runAgentScenario('cancel-after-writer'));
