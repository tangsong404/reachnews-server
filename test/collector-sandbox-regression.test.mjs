import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import {existsSync,writeFileSync,symlinkSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectorCommand,createCollectorWorkspace,runCollectorShell,destroyCollectorWorkspace,readCollectorOutput} from '../src/collector-shell.mjs';
import {publicAddress,startCollectorEgress} from '../src/collector-egress.mjs';
const capFor=(content)=>({id:'regression-test',keys:[],body:'test only',scripts:['scripts/check.py'],files:[{path:'scripts/check.py',content}]});
test('IPv6 special-purpose blocks deny equivalent compressed and expanded forms',()=>{
 for(const ip of ['2001:2::1','2001:0002::1','2001:30::1','2001:0030::1','2002:0808:0808::1','3fff::1','::','::ffff:c0a8:1'])assert.equal(publicAddress(ip),false,ip);
});
test('public WordPress-range IPv4 addresses are not mistaken for private ranges',()=>{
 for(const ip of ['192.0.78.24','192.0.78.25','192.0.66.1'])assert.equal(publicAddress(ip),true);
 for(const ip of ['192.0.0.1','192.0.2.1'])assert.equal(publicAddress(ip),false);
});
test('invalid env is rejected before proxy creation and leaves no open socket',async()=>{
 const cap=capFor('print(1)'),w=createCollectorWorkspace(cap);
 try{await assert.rejects(()=>runCollectorShell(cap,w,{command:'python3',args:['scripts/check.py'],env:{OTHER:'x'}}));assert.equal(existsSync(join(w.bridge,'proxy.sock')),false);}finally{destroyCollectorWorkspace(w);}
});
test('approved helpers import but ambient third-party packages do not',async()=>{
 const cap=capFor(`import helper,sys,os\nprint(helper.VALUE)\ntry:\n import yaml;print('HOST-PACKAGE-LEAK')\nexcept ImportError: print('host-package-denied')\nprint('uid',os.getuid())\n`);
 cap.files.push({path:'scripts/helper.py',content:'VALUE="approved-helper"'});const w=createCollectorWorkspace(cap);
 try{const r=await runCollectorShell(cap,w,{command:'python3',args:['scripts/check.py']});assert.equal(r.ok,true,JSON.stringify(r));assert.match(r.stdout,/approved-helper/);assert.match(r.stdout,/host-package-denied/);assert.doesNotMatch(r.stdout,/LEAK/);}finally{destroyCollectorWorkspace(w);}
});
test('missing Skill dependency fails explicitly without using host third-party packages',async()=>{
 const cap=capFor('import definitely_missing_collector_dependency\n'),w=createCollectorWorkspace(cap);
 try{const r=await runCollectorShell(cap,w,{command:'python3',args:['scripts/check.py']});assert.equal(r.ok,false);assert.match(r.stderr,/ModuleNotFoundError|ImportError/);assert.doesNotMatch(r.stdout,/success/);}finally{destroyCollectorWorkspace(w);}
});
test('one collector cannot read another task workspace even with its absolute host path',async()=>{
 const other=createCollectorWorkspace(capFor(''));writeFileSync(join(other.work,'private.txt'),'other-task-private-marker');
 const cap=capFor(`try:\n print(open(${JSON.stringify(join(other.work,'private.txt'))}).read())\nexcept OSError:\n print('other-task-denied')\n`),w=createCollectorWorkspace(cap);
 try{const r=await runCollectorShell(cap,w,{command:'python3',args:['scripts/check.py']});assert.equal(r.ok,true,JSON.stringify(r));assert.match(r.stdout,/other-task-denied/);assert.doesNotMatch(r.stdout,/private-marker/);}finally{destroyCollectorWorkspace(w);destroyCollectorWorkspace(other);}
});
test('abort tears down detached descendants inside the PID namespace',async()=>{
 const cap=capFor(`import os,time\nif os.fork()==0:\n os.setsid()\n time.sleep(30)\nelse:\n print('ready',flush=True)\n time.sleep(30)\n`),w=createCollectorWorkspace(cap),controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(new Error('test abort')),400),start=Date.now();
 try{const r=await runCollectorShell(cap,w,{command:'python3',args:['scripts/check.py'],signal:controller.signal});assert.equal(r.ok,false);assert.match(r.error,/取消/);assert.ok(Date.now()-start<3000);}finally{clearTimeout(timer);destroyCollectorWorkspace(w);}
});
test('output overflow is an explicit failure, not empty success',async()=>{
 const cap=capFor('print("a"*10000)'),w=createCollectorWorkspace(cap);
 try{const r=await runCollectorShell(cap,w,{command:'python3',args:['scripts/check.py'],outputLimit:100});assert.equal(r.ok,false);assert.match(r.error,/输出/);}finally{destroyCollectorWorkspace(w);}
});
test('submitted files cannot follow a symlink to host data',()=>{
 const cap=capFor(''),w=createCollectorWorkspace(cap);
 try{symlinkSync('/etc/passwd',join(w.work,'link'));assert.throws(()=>readCollectorOutput(w,'link'),/符号链接/);assert.throws(()=>readCollectorOutput(w,'../skill/SKILL.md'));}finally{destroyCollectorWorkspace(w);}
});
test('CONNECT initial head counts toward the task traffic budget',async()=>{
 const target=net.createServer(s=>s.on('data',()=>{}));target.listen(0,'127.0.0.1');await once(target,'listening');
 const dir=mkdtempSync(join(tmpdir(),'egress-head-')),path=join(dir,'proxy.sock'),port=target.address().port;
 const proxy=await startCollectorEgress(path,{maxBytes:1,allowTestTarget:(host,p)=>host==='127.0.0.1'&&p===port});
 const client=net.connect(path);client.on('error',()=>{});client.resume();
 try{await once(client,'connect');client.write(`CONNECT 127.0.0.1:${port} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`+'a'.repeat(1000));await once(client,'close');assert.ok(proxy.transferred>=1000);}finally{client.destroy();await proxy.close();await new Promise(r=>target.close(r));}
});
