import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,symlinkSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectorOutputItems,saveCollectorCapture} from '../src/collector-output.mjs';
import {openDatabase} from '../src/db.mjs';
import {createUser,createChannel,createRun} from '../src/domain.mjs';
import {seedCollectorSkills,TEST_COLLECTORS} from './helpers/collector-fixture.mjs';
import {replaceSkillFiles,approveCollectorSkill,collectorPackage,collectorCapability} from '../src/collector-skills.mjs';
import {collectorTools} from '../src/collector-tools.mjs';
import {createCollectorWorkspace,destroyCollectorWorkspace} from '../src/collector-shell.mjs';
import {createRecorder} from '../src/trace.mjs';

test('capture exclusively saves complete JSON, denies traversal, symlinks and overwrites',()=>{
 const work=mkdtempSync(join(tmpdir(),'capture-test-')),workspace={work,closed:false};
 const raw='{"items":[]}';assert.equal(saveCollectorCapture(workspace,'result.json',raw),'result.json');assert.equal(readFileSync(join(work,'result.json'),'utf8'),raw);
 for(const name of ['result.json','../bad.json','/tmp/bad.json','sub/out.json','x.txt','.json'])assert.throws(()=>saveCollectorCapture(workspace,name,raw));
 symlinkSync(join(work,'result.json'),join(work,'link.json'));assert.throws(()=>saveCollectorCapture(workspace,'link.json',raw));
 assert.throws(()=>saveCollectorCapture(workspace,'partial.json','{"items":'));
});

test('note adapter uses actual desc and source time, refuses status/search/failure/empty正文',()=>{
 const note={title:'真实标题',url:'https://www.xiaohongshu.com/explore/test123',desc:'确实读取的正文',time:1796090000000};
 const items=collectorOutputItems({ok:true,note},'rednote-note');assert.equal(items.length,1);assert.equal(items[0].content,note.desc);assert.equal(items[0].publishedAt,new Date(note.time).toISOString());
 assert.equal(collectorOutputItems({ok:true,note:{...note,time:undefined}},'rednote-note')[0].publishedAt,null);
 for(const value of [{ok:true,logged_in:true},{ok:true,feeds:[{title:'仅搜索',description:''}]},{ok:false,note},{ok:true,note:{...note,desc:''}},{ok:true,note:{...note,url:'https://evil.test/explore/test'}}])assert.throws(()=>collectorOutputItems(value,'rednote-note'));
 assert.throws(()=>collectorOutputItems({ok:false,items:[]},'items'));assert.throws(()=>collectorOutputItems({},'unknown'));
});

test('real approved stdout capture converts multiple note files into nonduplicated persisted evidence',async()=>{
 const root=mkdtempSync(join(tmpdir(),'collector-capture-')),db=openDatabase(join(root,'db.sqlite'));seedCollectorSkills(db);const id=TEST_COLLECTORS[0].id;
 const note={ok:true,note:{title:'Fixture body evidence',url:'https://www.xiaohongshu.com/explore/fixture123',desc:'Actual fixture body',time:1796090000000}};
 replaceSkillFiles(db,id,[{path:'scripts/fetch.sh',content:`printf '%s\\n' '${JSON.stringify(note)}'\n`}]);approveCollectorSkill(db,id,{version:collectorPackage(db,id).version,scripts:['scripts/fetch.sh']});
 const user=createUser(db,{name:'fixture'}),channel=createChannel(db,user.id,{name:'fixture',collectorSkillIds:[id]}),runId=createRun(db,channel),cap=collectorCapability(db,id),workspace=createCollectorWorkspace(cap),recorder=createRecorder(db,runId),saved=[];
 const old=process.env.ITEM_ROOT;process.env.ITEM_ROOT=join(root,'items');
 try{
  const scope=collectorTools({db,runId,cap,workspace,recorder,traceId:recorder.startTrace({role:'collector',label:'fixture'}),saved});await scope.tools[0].execute('read',{});
  assert.equal((await scope.tools[1].execute('shell',{command:'sh',args:['scripts/fetch.sh'],outputFile:'note-1.json'})).isError,false);
  assert.equal((await scope.tools[2].execute('submit',{path:'note-1.json',format:'rednote-note'})).isError,false);
  assert.equal((await scope.tools[2].execute('again',{path:'note-1.json',format:'rednote-note'})).isError,false);assert.equal(saved.length,1);
  assert.equal((await scope.tools[2].execute('alias',{path:'././note-1.json',format:'rednote-note'})).isError,false);assert.equal(saved.length,1);
  assert.equal((await scope.tools[1].execute('shell2',{command:'sh',args:['scripts/fetch.sh'],outputFile:'note-2.json'})).isError,false);
  assert.equal((await scope.tools[2].execute('submit2',{path:'note-2.json',format:'rednote-note'})).isError,false);assert.equal(saved.length,2);assert.equal(scope.complete().status,'success');
  const writer=scope.tools.find(t=>t.name==='write_file'),reader=scope.tools.find(t=>t.name==='read_file');
  assert.equal((await writer.execute('scratch',{path:'notes/plan.txt',content:'directory writes are allowed'})).isError,false);
  const scratch=await reader.execute('readscratch',{path:'notes/plan.txt'});assert.match(JSON.stringify(scratch),/directory writes are allowed/);
  assert.equal((await writer.execute('fake',{path:'handwritten.json',content:JSON.stringify({items:[{title:'Invented',url:'https://example.com',content:'not script evidence'}]})})).isError,false);
  assert.equal((await scope.tools[2].execute('rejectfake',{path:'handwritten.json'})).isError,true);assert.equal(saved.length,2);
  for(const row of db.prepare('SELECT * FROM items WHERE run_id=?').all(runId)){assert.equal(readFileSync(row.content_path,'utf8'),note.note.desc);assert.equal(row.published_at,new Date(note.note.time).toISOString());}
 }finally{if(old===undefined)delete process.env.ITEM_ROOT;else process.env.ITEM_ROOT=old;destroyCollectorWorkspace(workspace);db.close();}
});
