/** Tools scoped to a single immutable collector capability and task directory. */
import { Type } from 'typebox';
import { posix, join } from 'node:path';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readCollectorFile, writeCollectorFile } from './collector-files.mjs';
import { addItem, assertRunNotCancelled } from './domain.mjs';
import { saveCollectorCapture, collectorOutputItems, validateCollectorCapture } from './collector-output.mjs';
import { assertCollectorCapability } from './collector-skills.mjs';
import { readUserConnectorCredentials } from './user-connector-credentials.mjs';
import { egressOptionsForSkill } from './collector-egress-routes.mjs';
import { runCollectorShell, readCollectorOutput } from './collector-shell.mjs';
export function redactCollectorText(value, secrets) {
  const redact=value=>{
    if(typeof value==='string'){
      let text=value;
      for(const secret of Object.values(secrets).sort((a,b)=>b.length-a.length))if(secret){
        const escaped=JSON.stringify(secret).slice(1,-1);
        const unicode=escaped.replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
        // Minimal locales can make Python expose UTF-8 env bytes via surrogateescape.
        const surrogate=Array.from(Buffer.from(secret,'utf8'),b=>b<128?JSON.stringify(String.fromCharCode(b)).slice(1,-1):'\\udc'+b.toString(16)).join('');
        for(const variant of [secret,escaped,unicode,surrogate,unicode.replace(/\\u[0-9a-f]{4}/g,s=>s.toUpperCase().replace('\\U','\\u'))])text=text.split(variant).join('[REDACTED]');
      }
      return text;
    }
    if(Array.isArray(value))return value.map(redact);
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,redact(v)]));
    return value;
  };
  const cleaned=redact(value);
  return typeof cleaned==='string'?cleaned:JSON.stringify(cleaned);
}
export function collectorTools({db,runId,cap,workspace,recorder,traceId,signal,saved,secret,egressOptions,userId}){
  // 调用方未显式指定时，按连接器名选择是否走专用出口；未配置则直连。
  const route=egressOptions??egressOptionsForSkill(cap);
  // 有凭据要求的连接器只用频道主人自己的凭据；无凭据的公共连接器只校验权限。
  let secrets=cap.keys.length?readUserConnectorCredentials(db,cap,userId,{secret}):(assertCollectorCapability(db,cap),{});
  const redact=value=>redactCollectorText(value,secrets);
  let shellSucceeded=false, read=false, shellCalls=0;
  const submittedPaths=new Set();
  const scriptEvidence=new Map();
  const modelWrittenPaths=new Set();
  const evidenceDigest=content=>createHash('sha256').update(content).digest('hex');
  const refreshScriptEvidence=()=>{const pending=[workspace.work];while(pending.length){for(const entry of readdirSync(pending.pop(),{withFileTypes:true})){const full=join(entry.parentPath||entry.path,entry.name),stat=lstatSync(full);if(stat.isSymbolicLink())continue;if(stat.isDirectory())pending.push(full);else if(stat.isFile()&&stat.size<=2*1024*1024){const path=posix.relative(workspace.work,full);if(!modelWrittenPaths.has(path))scriptEvidence.set(path,evidenceDigest(readFileSync(full)));}}}};
  const failures=[];
  const tool=(name,description,parameters,execute)=>({name,label:description,description,parameters,execute:async(_id,params)=>{
    if(signal?.aborted)throw signal.reason||new Error('采集已取消');
    assertCollectorCapability(db,cap);
    assertRunNotCancelled(db,runId);
    const stepId=recorder.startStep({traceId,kind:'tool',title:name});const startedAt=new Date().toISOString(),started=Date.now();
    try{
      const result=await execute(params);
      const text=redact(result);
      const failed=result?.ok===false;
      recorder.recordToolCall({stepId,traceId,toolName:name,args:JSON.parse(redact(params)),resultText:text.slice(0,12000),isError:failed,startedAt,durationMs:Date.now()-started});
      recorder.finishStep(stepId,{status:failed?'failed':'succeeded'});
      return {content:[{type:'text',text}],isError:failed,details:{}};
    }catch(e){const message=redact(e.message);
      if(name==='shell')failures.push(message);
      recorder.recordToolCall({stepId,traceId,toolName:name,args:JSON.parse(redact(params)),resultText:message,isError:true,startedAt,durationMs:Date.now()-started});recorder.finishStep(stepId,{status:'failed',detail:{error:message}});
      return {content:[{type:'text',text:message}],isError:true,details:{error:message}};
    }
  }});
  const tools=[
    tool('read_skill','读取本任务唯一绑定的连接器和附件',Type.Object({name:Type.Optional(Type.String()),file:Type.Optional(Type.String())}),async p=>{
      if(p.name&&p.name!==cap.name&&p.name!==cap.id)throw new Error('只能读取本任务绑定的技能');read=true;
      if(p.file){const file=cap.files.find(f=>f.path===p.file);if(!file)throw new Error('附件不存在');return {path:file.path,content:file.content.slice(0,40000),truncated:file.content.length>40000};}
      return {name:cap.name,version:cap.version,body:cap.body,scripts:cap.scripts,entrypointCommand:'sh',stdoutCapture:{parameter:'outputFile',example:'note-1.json',formats:['items','rednote-note'],instructions:'脚本仅输出JSON时用shell.outputFile保存真实输出。status/search不是素材；小红书须读取note正文后submit_items({path:文件名,format:"rednote-note"})。可提交多个不同正文文件，相同文件只入库一次。'},environmentKeys:[...cap.keys],files:cap.files.map(f=>({path:f.path,size:Buffer.byteLength(f.content)})),workDirectory:'/work'};
    }),
    tool('shell','用 command=sh、args=[已批准的 scripts/*.sh, 数据参数] 执行采集，或使用安全查看命令。禁止 sh -c、任意命令文本或其他语言入口。用outputFile把脚本成功返回的完整JSON保存到工作区，再submit_items；不用Shell重定向。',Type.Object({command:Type.String(),args:Type.Array(Type.String()),outputFile:Type.Optional(Type.String())}),async p=>{
      if(!read)throw new Error('请先读取绑定 Skill 正文');if(++shellCalls>20)throw new Error('本任务 Shell 调用次数已达上限');
      if(p.outputFile!==undefined){if(p.command!=='sh')throw new Error('outputFile 仅供批准脚本使用');validateCollectorCapture(workspace,p.outputFile);}
      // 每轮 Shell 前重新读取：用户解绑/轮换后，后续执行不再使用旧凭据。
      if(cap.keys.length)secrets=readUserConnectorCredentials(db,cap,userId,{secret});
      const r=await runCollectorShell(cap,workspace,{...p,env:secrets,signal,egressOptions:route});
      assertCollectorCapability(db,cap);assertRunNotCancelled(db,runId);
      if(r.ok&&p.command==='sh'){shellSucceeded=true;refreshScriptEvidence();}
      else if(!r.ok)failures.push(redact(r.error||r.stderr||`退出码 ${r.exitCode}`));
      if(p.outputFile!==undefined){
        if(p.command!=='sh'||!r.ok)throw new Error('只有批准脚本成功执行后才能保存JSON输出');
        const raw=JSON.parse(r.stdout);
        if(raw?.ok===false)throw Object.assign(new Error('脚本返回业务失败，未保存素材输出'),{code:'collector_business_failure'});
        const path=saveCollectorCapture(workspace,p.outputFile,redact(r.stdout));
        scriptEvidence.set(path,evidenceDigest(readFileSync(join(workspace.work,path))));
        return {...r,outputFile:path,stdout:r.stdout};
      }
      return r;
    }),
    tool('submit_items','提交真实脚本文件：format=items接受数组或{items:[]}，条目需title/url/content；format=rednote-note仅接受note命令的非空正文。可依次提交多个文件，相同文件不重复入库。',Type.Object({path:Type.String(),format:Type.Optional(Type.Union([Type.Literal('items'),Type.Literal('rednote-note')]))}),async p=>{
      if(!shellSucceeded)throw new Error('必须先成功执行本技能批准的采集脚本');if(typeof p.path!=='string'||p.path.startsWith('/')||p.path.split('/').includes('..'))throw new Error('素材文件路径不合法');const submissionPath=posix.normalize(p.path);if(submittedPaths.has(submissionPath))return {count:saved.length,reused:true};
      const evidenceText=readCollectorOutput(workspace,p.path);
      if(scriptEvidence.get(submissionPath)!==evidenceDigest(evidenceText))throw new Error('只能提交成功脚本生成或真实stdout捕获的素材，不能提交模型手写或修改的新闻正文');
      const parsed=JSON.parse(evidenceText);const items=collectorOutputItems(parsed,p.format||'items');
      if(!Array.isArray(items)||items.length>100)throw new Error('素材须为最多100项的数组');
      const prepared=items.map(item=>{
        if(!item||typeof item.title!=='string'||typeof item.url!=='string'||typeof item.content!=='string'||!item.title.trim()||item.title.length>500||item.content.length>100000)throw new Error('素材字段或长度不合法');
        const url=new URL(item.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('素材 URL 不合法');
        return {title:redact(item.title),url:redact(item.url),content:redact(item.content),publishedAt:typeof item.publishedAt==='string'&&Number.isFinite(Date.parse(item.publishedAt))?new Date(item.publishedAt).toISOString():null};
      });
      for(const item of prepared){
        if(signal?.aborted)throw new Error('采集已取消');assertCollectorCapability(db,cap);assertRunNotCancelled(db,runId);
        const id=addItem(db,{runId,connectorId:cap.id,...item,metadata:{collectorSkill:{id:cap.id,name:cap.name,version:cap.version}}});
        saved.push({...db.prepare('SELECT * FROM items WHERE id=?').get(id),content:item.content});
      }
      submittedPaths.add(submissionPath);return {count:saved.length,items:saved.map(i=>({id:i.id,title:i.title,url:i.url}))};
    }),
    tool('read_file','读取当前采集工作目录内文件；仅相对路径，不接受宿主或技能目录。offset/limit为字节，limit最多40000。',Type.Object({path:Type.String(),offset:Type.Optional(Type.Number()),limit:Type.Optional(Type.Number())}),async p=>{
      return readCollectorFile(workspace,p.path,{offset:p.offset,limit:p.limit});
    }),
    tool('write_file','在当前采集工作目录内创建或更新文本文件，可建子目录；overwrite默认false，不能越界或跟随符号链接。可写计划、分析和中间数据，但不能把模型手写新闻当脚本原文提交。',Type.Object({path:Type.String(),content:Type.String(),overwrite:Type.Optional(Type.Boolean())}),async p=>{
      const result=writeCollectorFile(workspace,p.path,redact(p.content),{overwrite:p.overwrite});
      const path=posix.normalize(p.path);modelWrittenPaths.add(path);scriptEvidence.delete(path);return result;
    }),
  ];
  return {tools,complete:()=>{if(!read||!shellSucceeded||!submittedPaths.size)throw new Error('采集任务未完成真实脚本执行与素材提交');return {items:saved,failures:[...failures],status:failures.length?(saved.length?'partial_failure':'failure'):(saved.length?'success':'empty')};}};
}
