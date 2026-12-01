import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import {existsSync,writeFileSync,symlinkSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {collectorCommand,createCollectorWorkspace,runCollectorShell,destroyCollectorWorkspace,readCollectorOutput} from '../src/collector-shell.mjs';
import {publicAddress,startCollectorEgress} from '../src/collector-egress.mjs';
const capFor=(content)=>({id:'regression-test',keys:[],body:'test only',scripts:['scripts/check.sh'],files:[{path:'scripts/check.sh',content}]});
test('IPv6 special-purpose blocks deny equivalent compressed and expanded forms',()=>{
 for(const ip of ['2001:2::1','2001:0002::1','2001:30::1','2001:0030::1','2002:0808:0808::1','3fff::1','::','::ffff:c0a8:1'])assert.equal(publicAddress(ip),false,ip);
});
test('public WordPress-range IPv4 addresses are not mistaken for private ranges',()=>{
 for(const ip of ['192.0.78.24','192.0.78.25','192.0.66.1'])assert.equal(publicAddress(ip),true);
 for(const ip of ['192.0.0.1','192.0.2.1'])assert.equal(publicAddress(ip),false);
});
test('invalid env is rejected before proxy creation and leaves no open socket',async()=>{
 const cap=capFor('printf 1'),w=createCollectorWorkspace(cap);
 try{await assert.rejects(()=>runCollectorShell(cap,w,{command:'sh',args:['scripts/check.sh'],env:{OTHER:'x'}}));assert.equal(existsSync(join(w.bridge,'proxy.sock')),false);}finally{destroyCollectorWorkspace(w);}
});
test('old approved Python and inline shell entry are rejected at real execution before proxy creation',async()=>{
 const cap=capFor('printf harmless');cap.scripts.push('scripts/legacy.py');cap.files.push({path:'scripts/legacy.py',content:'print("not executed")'});const w=createCollectorWorkspace(cap);
 try{
  for(const [command,args] of [['python3',['scripts/legacy.py']],['sh',['scripts/legacy.py']],['bash',['scripts/check.sh']],['sh',['-c','printf bypass']],['sh',['-s']]]){
   assert.throws(()=>collectorCommand(cap,command,args));
   await assert.rejects(()=>runCollectorShell(cap,w,{command,args}));assert.equal(existsSync(join(w.bridge,'proxy.sock')),false);
  }
 }finally{destroyCollectorWorkspace(w);}
});
test('fixed package shell helper sources readonly code but host runtimes and trees do not exist',async()=>{
 const cap=capFor(`set -eu
. /skill/scripts/helper.sh
printf '%s\\n' "$VALUE"
if (printf changed > /skill/scripts/helper.sh) 2>/dev/null; then printf 'HELPER-WRITE-LEAK\\n'; else printf 'helper-readonly\\n'; fi
for name in python python3 node nodejs go; do
 if command -v "$name" >/dev/null 2>&1; then printf 'RUNTIME-LEAK %s\\n' "$name"; else printf '%s-absent\\n' "$name"; fi
done
for path in /usr/bin/python3 /usr/bin/node /usr/local/bin/python3 /usr/local/bin/node /usr/local/go /usr/lib/python3 /usr/lib64/python3 /usr/lib/node_modules /usr/local/lib/node_modules /python-launcher.py /root /opt/deepseek-harness; do
 [ ! -e "$path" ] || { printf 'HOST-TREE-LEAK %s\\n' "$path"; exit 1; }
done
`);
 // Helper is fixed package content, not an approved model-callable entry.
 cap.files.push({path:'scripts/helper.sh',content:'VALUE="approved-helper"\n'});const w=createCollectorWorkspace(cap);
 try{assert.throws(()=>collectorCommand(cap,'sh',['scripts/helper.sh']));const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/check.sh']});assert.equal(r.ok,true,JSON.stringify(r));assert.match(r.stdout,/approved-helper/);assert.match(r.stdout,/helper-readonly/);for(const name of ['python','python3','node','nodejs','go'])assert.match(r.stdout,new RegExp(name+'-absent'));assert.doesNotMatch(r.stdout,/LEAK/);}finally{destroyCollectorWorkspace(w);}
});
test('missing Skill shell helper fails explicitly without using ambient host dependencies',async()=>{
 const cap=capFor('set -eu\n. /skill/scripts/definitely_missing_helper.sh\nprintf success\n'),w=createCollectorWorkspace(cap);
 try{const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/check.sh']});assert.equal(r.ok,false);assert.match(r.stderr,/No such file|not found/);assert.doesNotMatch(r.stdout,/success/);}finally{destroyCollectorWorkspace(w);}
});
test('script-only data tools are mounted without widening model command entry',async()=>{
 const cap=capFor(`set -eu
printf 'b:2\\na:1\\nb:2\\n' | sort | uniq | cut -d: -f1 | tr a-z A-Z | grep -E '^[AB]$' | sed 's/^/tool-/' | awk '{print $1}' > result.txt
date -u +%Y >/work/year.txt
/bin/sh /skill/scripts/helper.sh
/usr/bin/sh /skill/scripts/helper.sh
`);cap.files.push({path:'scripts/helper.sh',content:'printf "sh-alias-ok\\n"\n'});const w=createCollectorWorkspace(cap);
 try{for(const cmd of ['sed','awk','grep','sort','uniq','cut','tr','date'])assert.throws(()=>collectorCommand(cap,cmd,[]));const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/check.sh']});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(readCollectorOutput(w,'result.txt'),'tool-A\ntool-B\n');assert.match(readCollectorOutput(w,'year.txt'),/^\d{4}\n$/);assert.match(r.stdout,/sh-alias-ok/);}finally{destroyCollectorWorkspace(w);}
});
test('one collector cannot read another task workspace even with its absolute host path',async()=>{
 const other=createCollectorWorkspace(capFor(''));writeFileSync(join(other.work,'private.txt'),'other-task-private-marker');
 const cap=capFor(`if cat '${join(other.work,'private.txt')}' 2>/dev/null; then printf 'OTHER-TASK-LEAK\\n'; else printf 'other-task-denied\\n'; fi\n`),w=createCollectorWorkspace(cap);
 try{const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/check.sh']});assert.equal(r.ok,true,JSON.stringify(r));assert.match(r.stdout,/other-task-denied/);assert.doesNotMatch(r.stdout,/private-marker|LEAK/);}finally{destroyCollectorWorkspace(w);destroyCollectorWorkspace(other);}
});
test('each invocation has private tmp while only the task work persists',async()=>{
 const cap=capFor('set -eu\n[ ! -e /tmp/private-marker ]\nprintf private > /tmp/private-marker\nprintf persisted > /work/persisted.txt\n'),w=createCollectorWorkspace(cap);
 try{for(let i=0;i<2;i++){const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/check.sh']});assert.equal(r.ok,true,JSON.stringify(r));}assert.equal(readCollectorOutput(w,'persisted.txt'),'persisted');}finally{destroyCollectorWorkspace(w);}
});
test('abort tears down detached descendants inside the PID namespace',async()=>{
 const cap=capFor('set -m\n(sleep 1; printf leaked > /work/late.txt) &\nprintf ready\\n\nsleep 30\n'),w=createCollectorWorkspace(cap),controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(new Error('test abort')),400),start=Date.now();
 try{const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/check.sh'],signal:controller.signal});assert.equal(r.ok,false);assert.match(r.error,/取消/);assert.ok(Date.now()-start<3000);await delay(1100);assert.equal(existsSync(join(w.work,'late.txt')),false);}finally{clearTimeout(timer);destroyCollectorWorkspace(w);}
});
test('output overflow is an explicit failure, not empty success',async()=>{
 const cap=capFor('i=0\nwhile [ "$i" -lt 1000 ]; do printf aaaaaaaaaa; i=$((i+1)); done\n'),w=createCollectorWorkspace(cap);
 try{const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/check.sh'],outputLimit:100});assert.equal(r.ok,false);assert.match(r.error,/输出/);}finally{destroyCollectorWorkspace(w);}
});
test('resource watchdog stops excessive files instead of reporting success',async()=>{
 const cap=capFor('i=0\nwhile [ "$i" -lt 350 ]; do printf x > /work/file-$i; i=$((i+1)); done\nsleep 5\n'),w=createCollectorWorkspace(cap);
 try{const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/check.sh']});assert.equal(r.ok,false);assert.match(r.error,/资源/);}finally{destroyCollectorWorkspace(w);}
});
test('submitted files cannot follow a symlink to host data or a symlinked parent',()=>{
 const cap=capFor(''),w=createCollectorWorkspace(cap);
 try{symlinkSync('/etc/passwd',join(w.work,'link'));symlinkSync(w.skill,join(w.work,'parent'));assert.throws(()=>readCollectorOutput(w,'link'),/符号链接/);assert.throws(()=>readCollectorOutput(w,'parent/SKILL.md'),/符号链接/);assert.throws(()=>readCollectorOutput(w,'../skill/SKILL.md'));}finally{destroyCollectorWorkspace(w);}
});
test('CONNECT initial head counts toward the task traffic budget',async()=>{
 const target=net.createServer(s=>s.on('data',()=>{}));target.listen(0,'127.0.0.1');await once(target,'listening');
 const dir=mkdtempSync(join(tmpdir(),'egress-head-')),path=join(dir,'proxy.sock'),port=target.address().port;
 const proxy=await startCollectorEgress(path,{maxBytes:1,allowTestTarget:(host,p)=>host==='127.0.0.1'&&p===port});
 const client=net.connect(path);client.on('error',()=>{});client.resume();
 try{await once(client,'connect');client.write(`CONNECT 127.0.0.1:${port} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`+'a'.repeat(1000));await once(client,'close');assert.ok(proxy.transferred>=1000);}finally{client.destroy();await proxy.close();await new Promise(r=>target.close(r));}
});
