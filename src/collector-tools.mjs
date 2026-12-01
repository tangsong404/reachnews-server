/** Tools scoped to a single immutable collector capability and task directory. */
import { Type } from 'typebox';
import { addItem } from './domain.mjs';
import { assertCollectorCapability, collectorCredentials } from './collector-skills.mjs';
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
export function collectorTools({db,runId,cap,workspace,recorder,traceId,signal,saved,secret,egressOptions}){
  const secrets=collectorCredentials(db,cap,{secret});
  const redact=value=>redactCollectorText(value,secrets);
  let shellSucceeded=false, read=false, shellCalls=0, submitted=false;
  const failures=[];
  const tool=(name,description,parameters,execute)=>({name,label:description,description,parameters,execute:async(_id,params)=>{
    if(signal?.aborted)throw signal.reason||new Error('采集已取消');
    assertCollectorCapability(db,cap);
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
      return {name:cap.name,version:cap.version,body:cap.body,scripts:cap.scripts,entrypointCommand:'sh',environmentKeys:[...cap.keys],files:cap.files.map(f=>({path:f.path,size:Buffer.byteLength(f.content)})),workDirectory:'/work'};
    }),
    tool('shell','用 command=sh、args=[已批准的 scripts/*.sh, 数据参数] 执行采集，或使用安全查看命令。禁止 sh -c、任意命令文本或其他语言入口。',Type.Object({command:Type.String(),args:Type.Array(Type.String())}),async p=>{
      if(!read)throw new Error('请先读取绑定 Skill 正文');if(++shellCalls>20)throw new Error('本任务 Shell 调用次数已达上限');
      const r=await runCollectorShell(cap,workspace,{...p,env:secrets,signal,egressOptions});
      assertCollectorCapability(db,cap);
      if(r.ok&&p.command==='sh')shellSucceeded=true;
      else if(!r.ok)failures.push(redact(r.error||r.stderr||`退出码 ${r.exitCode}`));
      return r;
    }),
    tool('submit_items','将批准脚本生成的 JSON 文件提交为素材。文件是条目数组或 {items:[]}，每项需 title/url/content，可选 publishedAt。',Type.Object({path:Type.String()}),async p=>{
      if(!shellSucceeded)throw new Error('必须先成功执行本技能批准的采集脚本');if(submitted)return {count:saved.length,reused:true};
      const parsed=JSON.parse(readCollectorOutput(workspace,p.path));const items=Array.isArray(parsed)?parsed:parsed.items;
      if(!Array.isArray(items)||items.length>100)throw new Error('素材须为最多100项的数组');
      const prepared=items.map(item=>{
        if(!item||typeof item.title!=='string'||typeof item.url!=='string'||typeof item.content!=='string'||!item.title.trim()||item.title.length>500||item.content.length>100000)throw new Error('素材字段或长度不合法');
        const url=new URL(item.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('素材 URL 不合法');
        return {title:redact(item.title),url:redact(item.url),content:redact(item.content),publishedAt:typeof item.publishedAt==='string'&&Number.isFinite(Date.parse(item.publishedAt))?new Date(item.publishedAt).toISOString():null};
      });
      for(const item of prepared){
        if(signal?.aborted)throw new Error('采集已取消');assertCollectorCapability(db,cap);
        const id=addItem(db,{runId,connectorId:cap.id,...item,metadata:{collectorSkill:{id:cap.id,name:cap.name,version:cap.version}}});
        saved.push({...db.prepare('SELECT * FROM items WHERE id=?').get(id),content:item.content});
      }
      submitted=true;return {count:saved.length,items:saved.map(i=>({id:i.id,title:i.title,url:i.url}))};
    }),
  ];
  return {tools,complete:()=>{if(!read||!shellSucceeded||!submitted)throw new Error('采集任务未完成真实脚本执行与素材提交');return {items:saved,failures:[...failures],status:failures.length?(saved.length?'partial_failure':'failure'):(saved.length?'success':'empty')};}};
}
