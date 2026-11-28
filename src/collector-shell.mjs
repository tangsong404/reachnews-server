/** Narrow argv-based Shell contract, backed by OS namespaces. Never executes host bash input. */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, realpathSync, lstatSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, relative } from 'node:path';
import { startCollectorEgress } from './collector-egress.mjs';
import { safePackagePath } from './collector-skills.mjs';

export const COLLECTOR_TOOL_TIMEOUT_MS=60000;
export const COLLECTOR_OUTPUT_LIMIT=200000;
const utilities=new Map(['ls','cat','head','tail','wc','pwd','stat'].map(c=>[c,'/usr/bin/'+c]));
function problem(message){return Object.assign(new Error(message),{code:'collector_command_denied'});}
function safeWorkPath(p){
  if(typeof p!=='string' || /[\x00-\x1f\x7f]/.test(p) || p.startsWith('/') || p.split('/').includes('..'))throw problem('文件参数必须在当前采集目录内');
}
export function collectorCommand(cap, command, args=[]) {
  if(typeof command!=='string' || !Array.isArray(args) || args.length>100 || args.some(x=>typeof x!=='string'||x.length>8192||/[\x00-\x1f\x7f]/.test(x)))throw problem('Shell 参数格式无效');
  if(command==='python3'||command==='node'){
    const [script,...data]=args;
    if(!script || !cap.scripts.includes(script))throw problem('只允许运行本技能已批准的脚本入口');
    safePackagePath(script);
    if(command==='python3'&&!script.endsWith('.py') || command==='node'&&!/\.(mjs|js)$/.test(script))throw problem('脚本与解释器不匹配');
    // Remaining argv is script data, not interpreter options; interpreter position is fixed.
    return command==='python3'?['/usr/bin/python3','-I','-S','-B','/python-launcher.py','/skill/'+script,...data]:['/usr/bin/node','--max-old-space-size=256','--use-env-proxy','/skill/'+script,...data];
  }
  if(!utilities.has(command))throw problem('命令不在采集 Shell 白名单中');
  if(command==='pwd'&&args.length)throw problem('pwd 不接受参数');
  for(const arg of args){
    if(arg==='--')continue;
    if(arg.startsWith('-')){
      const allowed={ls:['-l','-a','-la','-al'],head:['-n','-c'],tail:['-n','-c'],wc:['-l','-c','-w'],cat:[],stat:[]};
      if(!(allowed[command]||[]).includes(arg))throw problem('不允许该命令选项');
    } else safeWorkPath(arg);
  }
  return [utilities.get(command),...args];
}
let runtimeMounts;
function getRuntimeMounts(){
  if(runtimeMounts)return runtimeMounts;
  const mounts=new Map();
  const add=(src,dest=src)=>{const real=realpathSync(src);mounts.set(dest,real);};
  const executables=[['/usr/bin/bash','/usr/bin/bash'],['/usr/bin/socat','/usr/bin/socat'],['/usr/bin/python3','/usr/bin/python3'],[process.execPath,'/usr/bin/node'],...utilities.values()].map(x=>Array.isArray(x)?x:[x,x]);
  for(const [path,dest] of executables){
    add(path,dest);
    const output=execFileSync('/usr/bin/ldd',[realpathSync(path)],{encoding:'utf8',env:{PATH:'/usr/bin:/bin',LANG:'C'},timeout:5000});
    for(const match of output.matchAll(/(?:=>\s*)?(\/[^\s()]+)/g))add(match[1]);
  }
  const stdlib=execFileSync('/usr/bin/python3',['-I','-S','-c','import sysconfig; print(sysconfig.get_path("stdlib"))'],{encoding:'utf8',env:{PATH:'/usr/bin:/bin'},timeout:5000}).trim();
  add(stdlib); // interpreter stdlib only, not site-packages or the application checkout
  for(const path of ['/etc/ssl/certs/ca-bundle.crt','/etc/pki/tls/certs/ca-bundle.crt']){
    try{add(path,'/etc/ssl/cert.pem');break;}catch{}
  }
  runtimeMounts=mounts;return mounts;
}
export function createCollectorWorkspace(cap,{root=process.env.COLLECTOR_WORK_ROOT||tmpdir()}={}){
  const taskRoot=mkdtempSync(join(resolve(root),'reach-collector-'));
  chmodSync(taskRoot,0o700);
  const work=join(taskRoot,'work'),skill=join(taskRoot,'skill'),bridge=join(taskRoot,'bridge');
  for(const path of [work,skill,bridge])mkdirSync(path,{mode:0o700});
  const files=[{path:'SKILL.md',content:cap.body},...cap.files];
  for(const file of files){
    safePackagePath(file.path);const path=join(skill,file.path);mkdirSync(dirname(path),{recursive:true,mode:0o700});writeFileSync(path,file.content,{mode:0o400,flag:'wx'});
  }
  const launcher=join(taskRoot,'launcher.sh');
  // This fixed host-owned launcher is NOT model-controlled shell text. Socket bridge
  // is inside the isolated netns; target policy is enforced outside by our proxy.
  writeFileSync(launcher,`#!/usr/bin/bash\n/usr/bin/socat TCP4-LISTEN:8888,bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:/egress/proxy.sock &\nbridge=$!\ntrap 'kill "$bridge" 2>/dev/null' EXIT\n"$@"\nstatus=$?\nexit "$status"\n`,{mode:0o400});
  const pythonLauncher=join(taskRoot,'python-launcher.py');
  writeFileSync(pythonLauncher,`import sys,runpy,resource\nresource.setrlimit(resource.RLIMIT_AS,(536870912,536870912))\nentry=sys.argv[1]\nsys.argv=sys.argv[1:]\nsys.path[:0]=['/skill',entry.rsplit('/',1)[0]]\nrunpy.run_path(entry,run_name='__main__')\n`,{mode:0o400});
  return {taskRoot,work,skill,bridge,launcher,pythonLauncher,closed:false};
}
export function readCollectorOutput(workspace,path,{maxBytes=2*1024*1024}={}){
  safeWorkPath(path);
  const target=resolve(workspace.work,path);
  if(!relative(workspace.work,target)||relative(workspace.work,target).startsWith('..'))throw problem('素材文件路径无效');
  // Check every path component plus canonical resolution. The sandbox cannot alter
  // host parents, and caller only reads after the Shell process has fully exited.
  let cursor=workspace.work;
  for(const part of relative(workspace.work,target).split('/')){cursor=join(cursor,part);if(lstatSync(cursor).isSymbolicLink())throw problem('素材文件不能通过符号链接读取');}
  if(realpathSync(target)!==target)throw problem('素材文件逃逸');
  const stat=lstatSync(target);if(!stat.isFile()||stat.size>maxBytes)throw problem('素材文件过大或不是普通文件');
  return readFileSync(target,'utf8');
}
export function destroyCollectorWorkspace(workspace){
  if(!workspace||workspace.closed)return;
  const target=realpathSync(workspace.taskRoot);
  if(target!==resolve(workspace.taskRoot)||!/^reach-collector-[A-Za-z0-9]+$/.test(target.split('/').at(-1)))throw problem('拒绝清理非采集工作区');
  workspace.closed=true;rmSync(target,{recursive:true,force:true});
}
export async function runCollectorShell(cap,workspace,{command,args=[],env={},signal,timeoutMs=COLLECTOR_TOOL_TIMEOUT_MS,outputLimit=COLLECTOR_OUTPUT_LIMIT,egressOptions={}}={}){
  if(workspace.closed)throw problem('采集工作区已关闭');
  if(signal?.aborted)throw signal.reason||new Error('采集已取消');
  const argv=collectorCommand(cap,command,args);
  // Validate before acquiring proxy resources; rejection must leave no server behind.
  for(const key of Object.keys(env))if(!cap.keys.includes(key))throw problem('尝试注入未许可的凭据');
  const mounts=getRuntimeMounts();
  const socketPath=join(workspace.bridge,'proxy.sock');
  // The old socket is removed by server.close on supported platforms; remove only
  // this previously verified per-task endpoint if the filesystem retained it.
  try{const stat=lstatSync(socketPath);if(!stat.isSocket())throw problem('代理路径被替换');rmSync(socketPath);}catch(e){if(e.code!=='ENOENT')throw e;}
  const proxy=await startCollectorEgress(socketPath,egressOptions);
  const bargs=['--unshare-all','--new-session','--die-with-parent','--cap-drop','ALL','--uid','1000','--gid','1000','--proc','/proc','--dev','/dev','--tmpfs','/tmp','--dir','/home','--dir','/home/collector'];
  for(const [dest,src] of mounts)bargs.push('--ro-bind',src,dest);
  // Python distributions place third-party packages under stdlib. Hide them;
  // approved collectors get stdlib, never ambient host packages or their secrets.
  const pythonRoot=[...mounts.keys()].find(p=>/\/python\d+\.\d+$/.test(p));
  if(pythonRoot)bargs.push('--tmpfs',pythonRoot+'/site-packages','--remount-ro',pythonRoot+'/site-packages');
  bargs.push('--ro-bind',workspace.skill,'/skill','--bind',workspace.work,'/work','--ro-bind',workspace.bridge,'/egress','--ro-bind',workspace.launcher,'/launcher.sh','--ro-bind',workspace.pythonLauncher,'/python-launcher.py','--chdir','/work',
    '/usr/bin/bash','--noprofile','--norc','/launcher.sh',...argv);
  const fixedEnv={PATH:'/usr/bin',HOME:'/home/collector',LANG:'C.UTF-8',TZ:'UTC',TMPDIR:'/tmp',HTTP_PROXY:'http://127.0.0.1:8888',HTTPS_PROXY:'http://127.0.0.1:8888',http_proxy:'http://127.0.0.1:8888',https_proxy:'http://127.0.0.1:8888',SSL_CERT_FILE:'/etc/ssl/cert.pem',NODE_USE_ENV_PROXY:'1'};
  for(const [key,value]of Object.entries(env)){
    if(!cap.keys.includes(key))throw problem('尝试注入未许可的凭据');fixedEnv[key]=value;
  }
  let child, timer, monitor, aborted=false, timedOut=false, exceeded=false, resourceExceeded=false;let stdout='',stderr='';let size=0;
  const kill=()=>{if(child?.pid){try{process.kill(-child.pid,'SIGKILL');}catch{}}};
  const onAbort=()=>{aborted=true;kill();};
  try{
    const result=await new Promise((resolvePromise,reject)=>{
      child=spawn('/usr/bin/prlimit',['--core=0','--nofile=128','--nproc=512','--fsize=16777216','--as=17179869184','--cpu=60','--','/usr/bin/bwrap',...bargs],{cwd:workspace.work,env:fixedEnv,detached:true,stdio:['ignore','pipe','pipe']});
      const output=(chunk,which)=>{size+=chunk.length;if(size>outputLimit){exceeded=true;kill();return;}if(which==='out')stdout+=chunk.toString();else stderr+=chunk.toString();};
      child.stdout.on('data',b=>output(b,'out'));child.stderr.on('data',b=>output(b,'err'));
      child.once('error',reject);child.once('close',(exitCode,termSignal)=>resolvePromise({exitCode,signal:termSignal}));
      signal?.addEventListener('abort',onAbort,{once:true});if(signal?.aborted)onAbort();
      timer=setTimeout(()=>{timedOut=true;kill();},Math.max(1,Math.min(timeoutMs,COLLECTOR_TOOL_TIMEOUT_MS)));
      // Defense in depth where this deployment has no delegated cgroup. Sample
      // the namespace's visible host PIDs and disk, stopping excess as a whole.
      // This is a watchdog, NOT a hard aggregate cgroup/quota guarantee.
      monitor=setInterval(()=>{
        try {
          let bytes=0,files=0;const pending=[workspace.work];
          while(pending.length){for(const entry of readdirSync(pending.pop(),{withFileTypes:true})){
            const path=join(entry.parentPath||entry.path,entry.name);const stat=lstatSync(path);files++;
            if(stat.isDirectory())pending.push(path);else bytes+=stat.size;
            if(files>300||bytes>20*1024*1024){resourceExceeded=true;kill();return;}
          }}
          if(!child?.pid)return;
          const records=[];
          for(const pid of readdirSync('/proc').filter(p=>/^\d+$/.test(p))){try{
            const text=readFileSync('/proc/'+pid+'/stat','utf8');const values=text.slice(text.lastIndexOf(')')+2).split(' ');
            records.push({pid:Number(pid),parent:Number(values[1]),rss:Number(values[21])*4096});
          }catch{}}
          const descendants=new Set([child.pid]);let changed=true;
          while(changed){changed=false;for(const r of records)if(descendants.has(r.parent)&&!descendants.has(r.pid)){descendants.add(r.pid);changed=true;}}
          const rss=records.filter(r=>descendants.has(r.pid)).reduce((sum,r)=>sum+r.rss,0);
          if(descendants.size>24||rss>512*1024*1024){resourceExceeded=true;kill();}
        }catch{resourceExceeded=true;kill();}
      },100);
    });
    if(aborted||timedOut||exceeded||resourceExceeded)return {ok:false,exitCode:result.exitCode,stdout,stderr,error:aborted?'采集已取消':timedOut?'采集 Shell 超时':resourceExceeded?'采集 Shell 资源超过上限':'采集 Shell 输出超过上限'};
    return {ok:result.exitCode===0,...result,stdout,stderr};
  }finally{clearTimeout(timer);clearInterval(monitor);signal?.removeEventListener('abort',onAbort);kill();await proxy.close();}
}
