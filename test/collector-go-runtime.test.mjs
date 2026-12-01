import test from 'node:test';
import assert from 'node:assert/strict';
import { collectorCommand, collectorGoRuntime, createCollectorWorkspace, destroyCollectorWorkspace, readCollectorOutput, runCollectorShell } from '../src/collector-shell.mjs';
import { credentialKeys } from '../src/collector-skills.mjs';

const capFor=(script,files=[])=>({id:'go-runtime-test',version:'fixture',body:'test only',keys:[],scripts:['scripts/rednote/query.sh'],files:[{path:'scripts/rednote/query.sh',content:script},...files]});
const sourceFiles=[{path:'scripts/rednote/go.mod',content:'module collector.test/offline\n\ngo 1.27.1\n'},{path:'scripts/rednote/main.go',content:'package main\nfunc main(){}\n'}];
const expectedEnv={GOROOT:'/runtime/go',GOPATH:'/tmp/go-path',GOMODCACHE:'/runtime/go-modules',GOCACHE:'/tmp/go-cache',GOTOOLCHAIN:'local',GOENV:'off',GOWORK:'off',GOPROXY:'off',GOSUMDB:'off',CGO_ENABLED:'0',GOFLAGS:'-p=1 -mod=readonly -buildvcs=false',GOMAXPROCS:'2',GOMEMLIMIT:'384MiB'};

test('Go is only a source dependency under its module directory, never a model entrypoint',()=>{
  const absent={goRoot:'/does/not/exist',moduleRoot:'/does/not/exist/either'};
  for(const files of [[],sourceFiles.slice(0,1),sourceFiles.slice(1),[{path:'a/go.mod',content:''},{path:'b/main.go',content:''}]])assert.equal(collectorGoRuntime(capFor('',files),absent),null);
  const cap=capFor('',sourceFiles);
  for(const [command,args] of [['go',['run','scripts/rednote/main.go']],['sh',['scripts/rednote/main.go']],['sh',['scripts/rednote/go.mod']]])assert.throws(()=>collectorCommand(cap,command,args),{code:'collector_command_denied'});
  assert.deepEqual(collectorCommand(cap,'sh',['scripts/rednote/query.sh']),['/usr/bin/bash','--noprofile','--norc','--posix','/skill/scripts/rednote/query.sh']);
});

test('Go runtime and module configuration fail closed without exposing configured paths',()=>{
  const cap=capFor('',sourceFiles),secretPath='/missing/private-runtime-secret-marker';
  for(const config of [{goRoot:secretPath},{moduleRoot:secretPath},{buildCacheRoot:secretPath},{goRoot:'/opt'},{goRoot:'/opt/reach-news/runtimes/../runtimes/go1.27.4'},{buildCacheRoot:'/opt/reach-news/runtimes/go-modules'}]){
    assert.throws(()=>collectorGoRuntime(cap,config),error=>error.code==='collector_command_denied'&&/Go .*模块缓存/.test(error.message)&&!error.message.includes(secretPath)&&!error.message.includes('/opt'));
  }
});

test('credential keys cannot override any Go compiler or runtime controls, including legacy caps',async()=>{
  for(const key of ['GOROOT','GOPATH','GOMODCACHE','GOCACHE','GOTOOLCHAIN','GOENV','GOWORK','GOPROXY','GOSUMDB','GOFLAGS','GOEXPERIMENT','GOMEMLIMIT','GOMAXPROCS','CGO_ENABLED','CGO_CFLAGS'])assert.throws(()=>credentialKeys([key]),{code:'invalid_credential_key'});
  assert.deepEqual(credentialKeys(['API_TOKEN']),['API_TOKEN']);
  const cap=capFor('printf should-not-run',sourceFiles);cap.keys=['GOROOT'];const workspace=createCollectorWorkspace(cap);
  try{await assert.rejects(()=>runCollectorShell(cap,workspace,{command:'sh',args:cap.scripts,env:{GOROOT:'private-marker'}}),error=>error.code==='invalid_credential_key'&&!error.message.includes('private-marker'));}finally{destroyCollectorWorkspace(workspace);}
});

test('ordinary approved shell gets dirname/basename but no Go, Python or Node runtime',async()=>{
  const cap=capFor(`set -eu
[ "$(basename "$(dirname "$0")")" = rednote ]
for tool in go python python3 node; do
  if command -v "$tool" >/dev/null 2>&1; then printf 'unexpected runtime\\n'; exit 1; fi
done
[ ! -e /runtime/go ] && [ ! -e /runtime/go-modules ] && [ ! -e /runtime/go-build-cache ] && [ ! -e /tmp/go-cache ]
[ -z "\${GOROOT+x}" ] && [ -z "\${GOPROXY+x}" ] && [ -z "\${GOMEMLIMIT+x}" ]
printf ordinary-clean
`),workspace=createCollectorWorkspace(cap);
  try{const result=await runCollectorShell(cap,workspace,{command:'sh',args:cap.scripts});assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.stdout,'ordinary-clean');}finally{destroyCollectorWorkspace(workspace);}
});

test('real Go 1.27 uses a private seeded cache and compiles offline with host isolation', {timeout:60000},async()=>{
  const program=`package main
import ("encoding/json"; "os")
func main() {
  env := map[string]string{}
  for _, key := range []string{${Object.keys(expectedEnv).map(key=>JSON.stringify(key)).join(',')}} { env[key] = os.Getenv(key) }
  for _, key := range []string{"REACH_CREDENTIAL_KEY", "REACH_KEY", "DB_PATH", "COLLECTOR_GO_ROOT", "COLLECTOR_GO_MODULE_ROOT", "COLLECTOR_GO_BUILD_CACHE_ROOT"} { if _, ok := os.LookupEnv(key); ok { panic("host environment visible") } }
  for _, path := range []string{"/etc/reach-news/env", "/var/lib/dsh/reach-news/src/collector-shell.mjs", "/var/lib/dsh/reach-news/data/reach-news.sqlite", "/root/.ssh/id_rsa", "/opt/reach-news/runtimes", "/home/collector/.config/go/env"} { if _, err := os.Stat(path); err == nil { panic("host path visible") } }
  if err := json.NewEncoder(os.Stdout).Encode(env); err != nil { panic(err) }
}
`;
  const cap=capFor(`set -eu
cd "$(dirname "$0")"
[ "$(basename "$PWD")" = rednote ]
if (printf unsafe > /runtime/go/runtime-write-test) 2>/dev/null; then exit 1; fi
if (printf unsafe > /runtime/go-modules/runtime-write-test) 2>/dev/null; then exit 1; fi
if (printf unsafe > /runtime/go-build-cache/runtime-write-test) 2>/dev/null; then exit 1; fi
printf private > /tmp/go-cache/private-cache-test
[ ! -e /runtime/go-build-cache/private-cache-test ]
# Prepared standard library entries must actually hit the copied seed.
[ "$(go list -f '{{.Stale}}' encoding/json)" = false ]
# A requested, uncached dependency must fail rather than use HTTP_PROXY/network.
if go list -m example.invalid/collector-missing@v1.0.0 > /work/module-out.txt 2> /work/module-error.txt; then exit 1; fi
grep -q 'GOPROXY=off' /work/module-error.txt
exec go run .
`,[{...sourceFiles[0]},{path:'scripts/rednote/main.go',content:program}]);
  const runtime=collectorGoRuntime(cap);assert.deepEqual(runtime.env,expectedEnv);
  assert.deepEqual([...runtime.mounts.keys()],['/runtime/go','/runtime/go-modules','/runtime/go-build-cache','/usr/bin/go']);
  const workspace=createCollectorWorkspace(cap),previous={REACH_KEY:process.env.REACH_KEY,REACH_CREDENTIAL_KEY:process.env.REACH_CREDENTIAL_KEY,DB_PATH:process.env.DB_PATH};
  Object.assign(process.env,{REACH_KEY:'host-only-secret-marker',REACH_CREDENTIAL_KEY:'host-only-secret-marker',DB_PATH:'/host-only-db-marker'});
  try{
    const result=await runCollectorShell(cap,workspace,{command:'sh',args:cap.scripts,timeoutMs:55000});
    assert.equal(result.ok,true,JSON.stringify(result));assert.deepEqual(JSON.parse(result.stdout),expectedEnv);
    assert.match(readCollectorOutput(workspace,'module-error.txt'),/GOPROXY=off/);
    assert.doesNotMatch(result.stdout+result.stderr,/host-only-secret-marker|host-only-db-marker/);
  }finally{for(const [key,value]of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;destroyCollectorWorkspace(workspace);}
});
