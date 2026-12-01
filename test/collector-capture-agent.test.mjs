import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../src/db.mjs';
import {createUser,createChannel,createRun,transitionRun} from '../src/domain.mjs';
import {saveSkill} from '../src/skills.mjs';
import {replaceSkillFiles,collectorPackage,approveCollectorSkill} from '../src/collector-skills.mjs';
import {makeRunEngine} from '../src/run-engine.mjs';

test('Pi collector captures real stdout note bodies from two files, then writer publishes their actual sources', {timeout:30000}, async()=>{
 const root=mkdtempSync(join(tmpdir(),'collector-capture-agent-'));
 const db=openDatabase(join(root,'db.sqlite'));
 const notes=[
  {title:'第一份真实笔记证据',url:'https://www.xiaohongshu.com/explore/fixture123',desc:'真实fixture正文一：批准脚本 stdout 中的原始材料，不是搜索摘要。',time:1796090000000},
  {title:'第二份真实笔记证据',url:'https://www.xiaohongshu.com/explore/fixture456',desc:'真实fixture正文二：第二个独立文件必须追加入库，不能被全局 submitted 跳过。',time:1796093600000},
 ];
 const skillId=saveSkill(db,{name:'capture-note-fixture',description:'Synthetic stdout-only note collector',agents:['collector'],body:'TEST ONLY: run sh scripts/fetch.sh with note ID fixture123 or fixture456; use outputFile to capture JSON stdout, then submit each file as rednote-note. The script does not create files.'});
 const payload=note=>JSON.stringify({ok:true,note});
 replaceSkillFiles(db,skillId,[{path:'scripts/fetch.sh',content:`set -eu
case "$1" in
 fixture123) printf '%s\\n' '${payload(notes[0])}' ;;
 fixture456) printf '%s\\n' '${payload(notes[1])}' ;;
 *) printf '%s\\n' 'unexpected fixture note ID' >&2; exit 1 ;;
esac
`}]);
 approveCollectorSkill(db,skillId,{version:collectorPackage(db,skillId).version,scripts:['scripts/fetch.sh']});
 const user=createUser(db,{name:'capture-fixture-owner'});
 const channelId=createChannel(db,user.id,{name:'stdout 笔记采集链',prompt:'读取两份 fixture 笔记正文，按真实来源写简报。',collectorSkillIds:[skillId]});
 const runId=createRun(db,channelId);transitionRun(db,runId,'collecting');
 // Disable automatic retries: one actual collector execution must be sufficient.
 db.prepare('UPDATE runs SET resume_count=3 WHERE id=?').run(runId);
 const collectorPlan=[
  ['read_skill',{}],
  ['shell',{command:'sh',args:['scripts/fetch.sh','fixture123'],outputFile:'note.json'}],
  ['submit_items',{path:'note.json',format:'rednote-note'}],
  ['shell',{command:'sh',args:['scripts/fetch.sh','fixture456'],outputFile:'note-2.json'}],
  ['submit_items',{path:'note-2.json',format:'rednote-note'}],
 ];
 const mainPlan=[
  ['dispatch_collector',{skillId,instructions:'Capture both real fixture note bodies and submit both files.'}],
  ['dispatch_writer',{instructions:'Write only persisted note body evidence and link both actual source URLs.'}],
  ['publish_brief',{title:'两份脚本正文材料的可核验进展',memorySummary:'Two actual note bodies were captured and submitted.',groups:[]}],
 ];
 let seq=0,writerRequests=0;
 const requests=[],serverErrors=[];
 const server=createServer(async(req,res)=>{
  try{
   let text='';for await(const chunk of req)text+=chunk;
   const body=JSON.parse(text),messages=body.messages||[];
   const system=String(messages.find(message=>message.role==='system')?.content||'');
   const prior=messages.filter(message=>message.role==='assistant').flatMap(message=>message.tool_calls||[]);
   const role=system.includes('独立采集Agent')?'collector':system.includes('主 agent')?'channel':'writer';
   requests.push({role,messages});
   const tools=[];let content='';
   if(role==='collector'||role==='channel'){
    const plan=role==='collector'?collectorPlan:mainPlan;
    const next=plan[prior.length];
    if(next)tools.push({id:'capture_tool_'+(++seq),type:'function',function:{name:next[0],arguments:JSON.stringify(next[1])}});
    else content=role==='collector'?'两份真实脚本正文已提交。':'完成。';
   }else{
    writerRequests++;
    const items=db.prepare('SELECT * FROM items WHERE run_id=? ORDER BY rowid').all(runId);
    content=JSON.stringify({title:'两份脚本正文材料的可核验进展',summary:'两份独立脚本 stdout 已转换为可核验正文证据。',body:{paragraphs:[
     {segments:[{type:'text',text:'## 两份笔记正文分别采集'}]},
     ...items.map(item=>({segments:[{type:'text',text:readFileSync(item.content_path,'utf8')+' '},{type:'link',text:item.title,url:item.url}]})),
    ]}});
   }
   if(body.stream){
    res.writeHead(200,{'content-type':'text/event-stream'});
    const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'capture-completion',object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'test-model',choices:[{index:0,delta,finish_reason}]})+'\n\n');
    chunk({role:'assistant',...(tools.length?{tool_calls:tools.map((tool,index)=>({index,...tool}))}:{content})});
    chunk({},tools.length?'tool_calls':'stop');res.end('data: [DONE]\n\n');
   }else{
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({id:'capture-completion',object:'chat.completion',created:Math.floor(Date.now()/1000),model:'test-model',choices:[{index:0,message:{role:'assistant',content:content||null,...(tools.length?{tool_calls:tools}:{})},finish_reason:tools.length?'tool_calls':'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}));
   }
  }catch(error){serverErrors.push(error);res.writeHead(500);res.end(JSON.stringify({error:{message:error.message}}));}
 });
 const keys=['LLM_BASE_URL','LLM_API_KEY','LLM_MODEL','LLM_PROTOCOL','ITEM_ROOT'];
 const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
 try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  Object.assign(process.env,{LLM_BASE_URL:`http://127.0.0.1:${server.address().port}/v1`,LLM_API_KEY:'test',LLM_MODEL:'test-model',LLM_PROTOCOL:'openai',ITEM_ROOT:join(root,'items')});
  const result=await makeRunEngine(db,{maxCollectors:1}).executeRun(runId,channelId,new AbortController().signal);
  assert.deepEqual(serverErrors,[]);
  assert.equal(result.state,'published',JSON.stringify(result));
  assert.equal(writerRequests,1);
  const items=db.prepare('SELECT * FROM items WHERE run_id=? ORDER BY rowid').all(runId);
  assert.equal(items.length,2,'both captured files must add their distinct note body, not reuse a global submitted flag');
  for(const [index,item]of items.entries()){
   const note=notes[index];
   assert.equal(item.title,note.title);assert.equal(item.url,note.url);
   assert.equal(item.published_at,new Date(note.time).toISOString());
   assert.equal(readFileSync(item.content_path,'utf8'),note.desc);
   assert.equal(item.connector_id,skillId);
   const source=JSON.parse(item.metadata_json).collectorSkill;
   assert.equal(source.id,skillId);assert.equal(source.name,'capture-note-fixture');
   assert.equal(source.version,collectorPackage(db,skillId).version);
  }
  const traces=db.prepare('SELECT * FROM agent_traces WHERE run_id=?').all(runId);
  const collector=traces.filter(trace=>trace.role==='collector');
  assert.equal(collector.length,1);assert.equal(collector[0].status,'succeeded');
  assert.equal(traces.filter(trace=>trace.role==='writer').length,1);
  const calls=db.prepare('SELECT * FROM agent_tool_calls WHERE run_id=? ORDER BY rowid').all(runId);
  const collectorCalls=calls.filter(call=>call.trace_id===collector[0].id);
  assert.deepEqual(collectorCalls.map(call=>[call.tool_name,JSON.parse(call.args_json)]),collectorPlan);
  assert.ok(calls.every(call=>call.is_error===0),JSON.stringify(calls));
  const manifest=JSON.parse(collectorCalls[0].result_text);
  assert.equal(manifest.entrypointCommand,'sh');
  assert.deepEqual(manifest.stdoutCapture.formats,['items','rednote-note']);
  for(const [index,position]of [1,3].entries()){
   const captured=JSON.parse(collectorCalls[position].result_text);
   assert.equal(captured.ok,true);assert.equal(captured.exitCode,0);
   assert.equal(captured.outputFile,index===0?'note.json':'note-2.json');
   assert.deepEqual(JSON.parse(captured.stdout),{ok:true,note:notes[index]});
   const submission=JSON.parse(collectorCalls[position+1].result_text);
   assert.equal(submission.count,index+1);assert.notEqual(submission.reused,true);
  }
  const channelCalls=calls.filter(call=>traces.find(trace=>trace.id===call.trace_id)?.role==='channel');
  assert.deepEqual(channelCalls.map(call=>call.tool_name),mainPlan.map(([name])=>name));
  const dispatch=calls.find(call=>call.tool_name==='dispatch_collector');
  const writer=calls.find(call=>call.tool_name==='dispatch_writer');
  const publish=calls.find(call=>call.tool_name==='publish_brief');
  // Parent dispatch calls are recorded on completion, after their actual child work.
  assert.ok(calls.indexOf(collectorCalls.at(-1))<calls.indexOf(dispatch));
  assert.ok(calls.indexOf(dispatch)<calls.indexOf(writer));
  assert.ok(calls.indexOf(writer)<calls.indexOf(publish));
  const writerInput=JSON.stringify(requests.find(request=>request.role==='writer').messages);
  for(const note of notes){assert.ok(writerInput.includes(note.desc));assert.ok(writerInput.includes(note.url));}
  const brief=db.prepare('SELECT * FROM briefs WHERE run_id=?').get(runId);
  assert.ok(brief?.body_json);
  const body=JSON.parse(brief.body_json);
  const links=body.paragraphs.flatMap(paragraph=>paragraph.segments).filter(segment=>segment.type==='link');
  assert.deepEqual(links.map(link=>link.url).sort(),notes.map(note=>note.url).sort());
  const sections=JSON.parse(brief.sections_json);
  assert.equal(sections.length,1);assert.equal(sections[0].connectorId,skillId);
  assert.deepEqual(sections[0].items.flatMap(entry=>entry.itemIds).sort(),items.map(item=>item.id).sort());
  for(const note of notes)assert.ok(brief.body_json.includes(note.desc));
  const persisted=JSON.stringify({items,brief});
  assert.doesNotMatch(persisted,/Raw fixture evidence|example\.com|fabricated|虚构新闻/);
 }finally{
  for(const [key,value]of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
  server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));
  db.close();
 }
});
