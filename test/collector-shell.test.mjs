import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync,readFileSync,writeFileSync,chmodSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { collectorCommand,createCollectorWorkspace,destroyCollectorWorkspace,readCollectorOutput,runCollectorShell } from '../src/collector-shell.mjs';
import { publicAddress,resolvePublicTarget } from '../src/collector-egress.mjs';
const capFor=(content)=>({id:'test-only',version:'fixture',body:'testing only',keys:[],scripts:['scripts/fetch.sh'],files:[{path:'scripts/fetch.sh',content}]});
test('structured Shell allows only approved package sh argv and original readonly tools',()=>{
 const cap=capFor('');
 for(const [command,args] of [['python3',['-c','print(1)']],['node',['-e','x']],['go',['run','x']],['bash',['scripts/fetch.sh']],['bash',['-c','x']],['sh',['-c','x']],['sh',['-s']],['sh',[]],['source',['x']],['find',['.','-exec','sh']],['curl',['https://example.com']],['sed',['x']],['mkdir',['x']],['sleep',['1']],['cat',['../bad']],['cat',['/etc/passwd']],['ls',['--help']],['sh',['scripts/other.sh']],['sh',['/skill/scripts/fetch.sh']],['sh',['scripts/../fetch.sh']]])assert.throws(()=>collectorCommand(cap,command,args));
 assert.deepEqual(collectorCommand(cap,'sh',['scripts/fetch.sh','data;not shell','-c','$(touch nope)']),['/usr/bin/bash','--noprofile','--norc','--posix','/skill/scripts/fetch.sh','data;not shell','-c','$(touch nope)']);
 for(const command of ['ls','cat','head','tail','wc','pwd','stat'])assert.equal(collectorCommand(cap,command)[0],'/usr/bin/'+command);
 for(const path of ['scripts/old.py','scripts/old.js','scripts/old.go','outside.sh','scripts/../bad.sh','scripts//bad.sh']){
  const legacy={...cap,scripts:[path],files:[{path,content:''}]};
  assert.throws(()=>collectorCommand(legacy,'sh',[path]));
  for(const command of ['python3','node','go'])assert.throws(()=>collectorCommand(legacy,command,[path]));
 }
 assert.throws(()=>collectorCommand({...cap,files:[]},'sh',['scripts/fetch.sh']));
});
test('public egress denies internal, reserved and mapped destinations',async()=>{
 for(const ip of ['127.0.0.1','10.0.0.1','172.16.1.1','192.168.1.2','169.254.169.254','100.64.0.1','0.0.0.0','224.0.0.1','::1','fc00::1','fe80::1','::ffff:127.0.0.1','64:ff9b::a00:1','2002:7f00::1','2001:db8::1'])assert.equal(publicAddress(ip),false,ip);
 assert.equal(publicAddress('1.1.1.1'),true);assert.equal(publicAddress('2606:4700:4700::1111'),true);
 for(const host of ['127.0.0.1','localhost','metadata.google.internal','[::1]'])await assert.rejects(()=>resolvePublicTarget(host,80));
 await assert.rejects(()=>resolvePublicTarget('public.example',443,{lookup:async()=>[{address:'1.1.1.1',family:4},{address:'10.0.0.1',family:4}]}));
 await assert.rejects(()=>resolvePublicTarget('1.1.1.1',22));
});
test('real namespace confines filesystem and cleans environment while work stays writable',async()=>{
 const cap=capFor(`set -eu
printf '{' > /work/result.json
for path in /etc/reach-news/env /var/lib/dsh/reach-news/data/reach-news.sqlite /root/.ssh/id_rsa; do
 if cat "$path" >/dev/null 2>&1; then value=LEAK; else value=denied; fi
 printf '"%s":"%s",' "$path" "$value" >> /work/result.json
done
if (printf changed > /skill/scripts/fetch.sh) 2>/dev/null; then value=WRITABLE; else value=readonly; fi
printf '"skill":"%s"}' "$value" >> /work/result.json
cat /work/result.json
[ -z "\${REACH_CREDENTIAL_KEY+x}" ] && printf '\\nenvclean true\\n'
printf '%s' "$API_TOKEN" > /work/token.txt
mkdir /tmp/private
printf private > /tmp/private/value
[ ! -e /tmp/host-sentinel ] && printf 'tmp-private\\n'
`);
 cap.keys=['API_TOKEN'];const w=createCollectorWorkspace(cap);
 try{
  const result=await runCollectorShell(cap,w,{command:'sh',args:['scripts/fetch.sh'],env:{API_TOKEN:'explicit-only-token'}});
  assert.equal(result.ok,true,JSON.stringify(result));
  const content=JSON.parse(readCollectorOutput(w,'result.json'));
  assert.equal(content.skill,'readonly');for(const path of ['/etc/reach-news/env','/var/lib/dsh/reach-news/data/reach-news.sqlite','/root/.ssh/id_rsa'])assert.equal(content[path],'denied');
  assert.match(result.stdout,/envclean true/);assert.match(result.stdout,/tmp-private/);assert.equal(readCollectorOutput(w,'token.txt'),'explicit-only-token');
 }finally{destroyCollectorWorkspace(w);}
});
test('real approved script receives shell-looking arguments as inert data',async()=>{
 const cap=capFor('set -eu\nprintf "%s" "$1" > result.txt\nprintf "%s" "$2" > option.txt\n'),w=createCollectorWorkspace(cap);
 const data='$(printf injected > /work/escaped); `printf bad`; "quotes"';
 try{const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/fetch.sh',data,'-c']});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(readCollectorOutput(w,'result.txt'),data);assert.equal(readCollectorOutput(w,'option.txt'),'-c');assert.equal(existsSync(join(w.work,'escaped')),false);}finally{destroyCollectorWorkspace(w);}
});
test('real net namespace only reaches HTTP fixture through policy proxy',async()=>{
 let hits=0;const server=createServer((_req,res)=>{hits++;res.end('test fixture body');});server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;
 const cap=capFor(`set -eu
curl --fail --silent --show-error --max-time 5 http://127.0.0.1:${port}/
printf '\\n'
if curl --noproxy '*' --fail --silent --max-time 1 http://127.0.0.1:${port}/; then printf 'DIRECT-LEAK\\n'; else printf 'direct-denied\\n'; fi
if NO_PROXY='*' no_proxy='*' curl --fail --silent --max-time 1 http://127.0.0.1:${port}/; then printf 'NO-PROXY-LEAK\\n'; else printf 'no-proxy-denied\\n'; fi
if curl --fail --silent --max-time 3 http://169.254.169.254/; then printf 'METADATA-LEAK\\n'; else printf 'metadata-denied\\n'; fi
if curl --fail --silent --max-time 3 http://metadata.google.internal/; then printf 'METADATA-HOST-LEAK\\n'; else printf 'metadata-host-denied\\n'; fi
`);
 const w=createCollectorWorkspace(cap);
 try{
  const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/fetch.sh'],egressOptions:{allowTestTarget:(host,p)=>host==='127.0.0.1'&&p===port}});
  assert.equal(r.ok,true,JSON.stringify(r));assert.match(r.stdout,/test fixture body/);assert.match(r.stdout,/direct-denied/);assert.match(r.stdout,/no-proxy-denied/);assert.match(r.stdout,/metadata-denied/);assert.match(r.stdout,/metadata-host-denied/);assert.doesNotMatch(r.stdout,/LEAK/);assert.equal(hits,1);
 }finally{destroyCollectorWorkspace(w);await new Promise(r=>server.close(r));}
});
test('fixed launcher waits for delayed bridge readiness before invoking an immediate curl',async()=>{
 let hits=0;const server=createServer((_req,res)=>{hits++;res.end('delayed-bridge-ready');});server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;
 const cap=capFor(`set -eu\ncurl --fail --silent --show-error --max-time 3 http://127.0.0.1:${port}/\n`),w=createCollectorWorkspace(cap);
 // Host test fixture delays only socat startup; approved package bytes and the
 // production readiness loop remain unchanged. No extra mounts or privileges.
 try{
  const launcher=readFileSync(w.launcher,'utf8');
  assert.ok(launcher.includes('/usr/bin/socat TCP4-LISTEN:8888'));
  chmodSync(w.launcher,0o600);
  writeFileSync(w.launcher,launcher.replace('/usr/bin/socat TCP4-LISTEN:8888','(/usr/bin/sleep 0.15; /usr/bin/socat TCP4-LISTEN:8888').replace('UNIX-CONNECT:/egress/proxy.sock &','UNIX-CONNECT:/egress/proxy.sock) &'));
  chmodSync(w.launcher,0o400);
  for(let i=0;i<3;i++){const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/fetch.sh'],egressOptions:{allowTestTarget:(host,p)=>host==='127.0.0.1'&&p===port}});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.stdout,'delayed-bridge-ready');}
  assert.equal(hits,3);
 }finally{destroyCollectorWorkspace(w);await new Promise(r=>server.close(r));}
});
test('fixed launcher fails closed when the bridge exits before readiness',async()=>{
 const cap=capFor('printf should-not-run'),w=createCollectorWorkspace(cap),start=Date.now();
 try{
  const launcher=readFileSync(w.launcher,'utf8');chmodSync(w.launcher,0o600);
  writeFileSync(w.launcher,launcher.replace('/usr/bin/socat TCP4-LISTEN:8888','/usr/bin/socat --invalid-collector-test-option TCP4-LISTEN:8888'));chmodSync(w.launcher,0o400);
  const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/fetch.sh']});
  assert.equal(r.ok,false);assert.match(r.stderr,/egress bridge failed to start/);assert.doesNotMatch(r.stdout,/should-not-run/);assert.ok(Date.now()-start<3000);
 }finally{destroyCollectorWorkspace(w);}
});
test('timeout kills namespace descendants and signals failure',async()=>{
 const cap=capFor('set -m\n(sleep 1; printf leaked > /work/late.txt) &\nsleep 20\n');const w=createCollectorWorkspace(cap);
 try {const r=await runCollectorShell(cap,w,{command:'sh',args:['scripts/fetch.sh'],timeoutMs:300});assert.equal(r.ok,false);assert.match(r.error,/超时/);await delay(1100);assert.equal(existsSync(join(w.work,'late.txt')),false);}finally{destroyCollectorWorkspace(w);}
});
