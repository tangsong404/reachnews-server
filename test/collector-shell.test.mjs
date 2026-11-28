import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectorCommand,createCollectorWorkspace,destroyCollectorWorkspace,readCollectorOutput,runCollectorShell } from '../src/collector-shell.mjs';
import { publicAddress,resolvePublicTarget } from '../src/collector-egress.mjs';
const capFor=(content)=>({id:'test-only',version:'fixture',body:'testing only',keys:[],scripts:['scripts/fetch.py'],files:[{path:'scripts/fetch.py',content}]});
test('structured Shell cannot invoke inline interpreters or utility execution escapes',()=>{
 const cap=capFor('');
 for(const [command,args] of [['python3',['-c','print(1)']],['node',['-e','x']],['bash',['-c','x']],['source',['x']],['find',['.','-exec','sh']],['cat',['../bad']],['cat',['/etc/passwd']],['ls',['--help']],['python3',['scripts/other.py']]])assert.throws(()=>collectorCommand(cap,command,args));
 assert.deepEqual(collectorCommand(cap,'python3',['scripts/fetch.py','data;not shell']),['/usr/bin/python3','-I','-S','-B','/python-launcher.py','/skill/scripts/fetch.py','data;not shell']);
});
test('public egress denies internal, reserved and mapped destinations',async()=>{
 for(const ip of ['127.0.0.1','10.0.0.1','172.16.1.1','192.168.1.2','169.254.169.254','100.64.0.1','0.0.0.0','224.0.0.1','::1','fc00::1','fe80::1','::ffff:127.0.0.1','64:ff9b::a00:1','2002:7f00::1','2001:db8::1'])assert.equal(publicAddress(ip),false,ip);
 assert.equal(publicAddress('1.1.1.1'),true);assert.equal(publicAddress('2606:4700:4700::1111'),true);
 for(const host of ['127.0.0.1','localhost','metadata.google.internal','[::1]'])await assert.rejects(()=>resolvePublicTarget(host,80));
 await assert.rejects(()=>resolvePublicTarget('public.example',443,{lookup:async()=>[{address:'1.1.1.1',family:4},{address:'10.0.0.1',family:4}]}));
 await assert.rejects(()=>resolvePublicTarget('1.1.1.1',22));
});
test('real namespace confines filesystem and cleans environment while work stays writable',async()=>{
 const cap=capFor(`import os,json\nchecks={}\nfor path in ['/etc/reach-news/env','/var/lib/dsh/reach-news/data/reach-news.sqlite','/root/.ssh/id_rsa']:\n try:\n  open(path).read(); checks[path]='LEAK'\n except OSError: checks[path]='denied'\ntry:\n open('/skill/scripts/fetch.py','w').write('changed');checks['skill']='WRITABLE'\nexcept OSError: checks['skill']='readonly'\nopen('/work/result.json','w').write(json.dumps(checks))\nprint(json.dumps(checks))\nprint('envclean', 'REACH_CREDENTIAL_KEY' not in os.environ)\n`);
 const w=createCollectorWorkspace(cap);
 try{
  const result=await runCollectorShell(cap,w,{command:'python3',args:['scripts/fetch.py']});
  assert.equal(result.ok,true,JSON.stringify(result));
  const content=JSON.parse(readCollectorOutput(w,'result.json'));
  assert.equal(content.skill,'readonly');assert.equal(content['/etc/reach-news/env'],'denied');assert.equal(content['/var/lib/dsh/reach-news/data/reach-news.sqlite'],'denied');
  assert.match(result.stdout,/envclean True/);
 }finally{destroyCollectorWorkspace(w);}
});
test('real net namespace only reaches HTTP fixture through policy proxy',async()=>{
 const server=createServer((_req,res)=>res.end('test fixture body'));server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;
 const cap=capFor(`import urllib.request,socket\nprint(urllib.request.urlopen('http://127.0.0.1:${port}/',timeout=10).read().decode())\ntry:\n socket.create_connection(('127.0.0.1',${port}),timeout=1);print('DIRECT-LEAK')\nexcept OSError: print('direct-denied')\ntry:\n urllib.request.urlopen('http://169.254.169.254/',timeout=3);print('METADATA-LEAK')\nexcept Exception: print('metadata-denied')\n`);
 const w=createCollectorWorkspace(cap);
 try{
  const r=await runCollectorShell(cap,w,{command:'python3',args:['scripts/fetch.py'],egressOptions:{allowTestTarget:(host,p)=>host==='127.0.0.1'&&p===port}});
  assert.equal(r.ok,true,JSON.stringify(r));assert.match(r.stdout,/test fixture body/);assert.match(r.stdout,/direct-denied/);assert.match(r.stdout,/metadata-denied/);assert.doesNotMatch(r.stdout,/LEAK/);
 }finally{destroyCollectorWorkspace(w);await new Promise(r=>server.close(r));}
});
test('timeout kills namespace descendants and signals failure',async()=>{
 const cap=capFor('import time\ntime.sleep(20)\n');const w=createCollectorWorkspace(cap);
 try {const r=await runCollectorShell(cap,w,{command:'python3',args:['scripts/fetch.py'],timeoutMs:500});assert.equal(r.ok,false);assert.match(r.error,/超时/);}finally{destroyCollectorWorkspace(w);}
});
