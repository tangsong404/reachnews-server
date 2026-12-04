import {getAskAgent,updateAskAgentPrompt,enqueueAgentAskMessage,readAskContext,ensureAskAgentSchema} from './ask-agent-store.mjs';
import {saveAskContext,clearAskContext,restoreAskContext,listAskContextSnapshots,getAskContextSnapshot,ensureAskContextSnapshotSchema} from './ask-context-snapshots.mjs';
import {ensureAskAgentEventsSchema,getAskAgentStatus,listAskAgentStatusEvents} from './ask-agent-events.mjs';

/** User-owned Agent management. No model can save/clear/restore or change its own instructions. */
export function makeAskAgentHttp(db,runtime) {
 ensureAskAgentSchema(db);ensureAskContextSnapshotSchema(db);ensureAskAgentEventsSchema(db);
 const send=(res,status,data)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(data));};
 async function body(req){let bytes=0,parts=[];for await(const c of req){bytes+=c.length;if(bytes>100000)throw Object.assign(new Error('too_large'),{status:413,code:'too_large'});parts.push(c);}let p;try{p=JSON.parse(Buffer.concat(parts).toString('utf8')||'{}');}catch{throw Object.assign(new Error('invalid_input'),{status:400,code:'invalid_input'});}if(!p||typeof p!=='object'||Array.isArray(p))throw Object.assign(new Error('invalid_input'),{status:400,code:'invalid_input'});return p;}
 function keyed(req,p){const h=req.headers['idempotency-key'];if(h&&p.requestId&&h!==p.requestId)throw Object.assign(new Error('request_id_conflict'),{status:409,code:'request_id_conflict'});return {...p,requestId:p.requestId||h};}
 return async(req,res,url,user)=>{
  const p=url.pathname,known=/^\/api\/v1\/ask(?:\/(agent|messages|state|events|snapshots|clear|archive)(?:\/([^/]+))?(?:\/(restore))?)?$/.exec(p);if(!known)return false;
  const section=known[1],id=known[2],action=known[3];
  try{
   if(!section&&req.method==='GET'){
    const agent=getAskAgent(db,user.id),state=getAskAgentStatus(db,user.id);
    const context=agent.contextStatus==='available'?readAskContext(db,user.id,agent.activeConversationId,{limit:Number(url.searchParams.get('limit')||100)}):null;
    send(res,200,{protocolVersion:3,capabilities:{persistentAgent:true,contextSnapshots:true,messageSegments:true,approvalContinuation:true,askPromptEditable:true,personalPrompt:true},agent,state,context});return true;
   }
   if(section==='agent'&&!id&&req.method==='GET'){send(res,200,getAskAgent(db,user.id));return true;}
   if(section==='agent'&&!id&&req.method==='PATCH'){send(res,200,updateAskAgentPrompt(db,user.id,await body(req)));return true;}
   if(section==='messages'&&!id&&req.method==='POST'){const value=enqueueAgentAskMessage(db,user.id,keyed(req,await body(req)));runtime.wake();send(res,202,{...value,state:getAskAgentStatus(db,user.id)});return true;}
   if(section==='state'&&!id&&req.method==='GET'){send(res,200,getAskAgentStatus(db,user.id));return true;}
   if(section==='events'&&!id&&req.method==='GET'){
    let after=Number(url.searchParams.get('after')||req.headers['last-event-id']||0);if(!Number.isSafeInteger(after)||after<0)after=0;
    if(!String(req.headers.accept||'').includes('text/event-stream')){send(res,200,listAskAgentStatusEvents(db,user.id,{afterId:after,limit:Number(url.searchParams.get('limit')||100)}));return true;}
    res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store','x-accel-buffering':'no'});res.write(': connected\n\n');let stopped=false;
    const poll=()=>{if(stopped)return;try{const result=listAskAgentStatusEvents(db,user.id,{afterId:after,limit:100});for(const e of result.events){if(!res.write(`id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)){cleanup();res.end();return;}after=e.id;}}catch{cleanup();res.end();}};
    const timer=setInterval(poll,500),deadline=setTimeout(()=>{cleanup();res.end();},25000);const cleanup=()=>{stopped=true;clearInterval(timer);clearTimeout(deadline);};res.on('close',cleanup);poll();return true;
   }
   if(section==='snapshots'&&!id&&req.method==='GET'){send(res,200,listAskContextSnapshots(db,user.id,{after:url.searchParams.get('after')??undefined,limit:Number(url.searchParams.get('limit')||50)}));return true;}
   if(section==='snapshots'&&id&&!action&&req.method==='GET'){send(res,200,getAskContextSnapshot(db,user.id,id));return true;}
   if(section==='snapshots'&&id&&action==='restore'&&req.method==='POST'){send(res,200,{...restoreAskContext(db,user.id,id,keyed(req,await body(req))),state:getAskAgentStatus(db,user.id)});return true;}
   if(section==='snapshots'&&!id&&req.method==='POST'){send(res,201,{...saveAskContext(db,user.id,{...keyed(req,await body(req)),action:'save'}),state:getAskAgentStatus(db,user.id)});return true;}
   if(section==='archive'&&!id&&req.method==='POST'){send(res,201,{...saveAskContext(db,user.id,{...keyed(req,await body(req)),action:'archive'}),state:getAskAgentStatus(db,user.id)});return true;}
   if(section==='clear'&&!id&&req.method==='POST'){send(res,200,{...clearAskContext(db,user.id,keyed(req,await body(req))),state:getAskAgentStatus(db,user.id)});return true;}
   send(res,405,{error:{code:'method_not_allowed',message:'不支持的Ask操作'}});return true;
  }catch(e){send(res,e.status||400,{error:{code:e.code||'ask_error',message:'Ask请求未完成，请核对当前上下文、权限及操作状态'}});return true;}
 };
}
