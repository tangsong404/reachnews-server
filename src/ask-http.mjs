/** Authenticated Ask routes; every identifier is resolved under the Bearer principal. */
import { ensureAskSchema, enqueueAskMessage, readAskConversation, assertAskAccess, requestAskCancellation, readAskContext } from './ask-store.mjs';
import { decideAskAction, previewAskProposal, readAskApprovalReceipt } from './ask-actions.mjs';
import { readAskArtifact } from './ask-tools.mjs';
import { makeAskAgentHttp } from './ask-agent-http.mjs';
import { getAskAgentStatus } from './ask-agent-events.mjs';
import {getAskAgent,enqueueAgentAskMessage} from './ask-agent-store.mjs';
import {liveBrief} from './domain.mjs';

export function makeAskHttp(db, runtime) {
  ensureAskSchema(db);
  const agentHttp=makeAskAgentHttp(db,runtime);
  const contextSnapshot=(userId,conversation,opts)=>conversation.kind==='agent'?{...readAskContext(db,userId,conversation.id,opts),state:getAskAgentStatus(db,userId)}:readAskConversation(db,userId,conversation.briefId,opts);
  const send=(res,status,data)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(data));};
  const snapshotFor=(userId,briefId,opts)=>{if(!liveBrief(db,briefId,userId))throw Object.assign(new Error('not_found'),{status:404,code:'not_found'});const agent=getAskAgent(db,userId),snapshot=readAskContext(db,userId,agent.activeConversationId,opts);return {...snapshot,state:getAskAgentStatus(db,userId)};};
  const body=async req=>{let value='';for await(const chunk of req){value+=chunk;if(Buffer.byteLength(value)>100000)throw Object.assign(new Error('请求过大'),{status:413,code:'too_large'});}try{return value?JSON.parse(value):{};}catch{throw Object.assign(new Error('无效JSON'),{status:400,code:'invalid_input'});}};
  const options=url=>Object.fromEntries(['after','messageAfter','executionAfter','activityAfter','proposalAfter','artifactAfter','limit'].filter(k=>url.searchParams.has(k)).map(k=>[k,Number(url.searchParams.get(k))]));
  return async function askHttp(req,res,url,user) {
    if(await agentHttp(req,res,url,user))return true;
    const initial=url.pathname.match(/^\/api\/v1\/briefs\/([^/]+)\/ask$/),path=url.pathname.match(/^\/api\/v1\/ask\/conversations\/([^/]+)(?:\/(events|executions|proposals|files)(?:\/([^/]+))?(?:\/(cancel|decision|receipt))?)?$/);
    if(!initial&&!path)return false;
    try{
      if(initial){
        if(req.method==='GET'){const snapshot=snapshotFor(user.id,initial[1],options(url));send(res,200,{...snapshot,items:snapshot.messages.map(m=>({...m,message:m.text}))});return true;}
        if(req.method==='POST'){if(!liveBrief(db,initial[1],user.id))throw Object.assign(new Error('not_found'),{status:404,code:'not_found'});const input=await body(req);const accepted=enqueueAgentAskMessage(db,user.id,{message:input.message,requestId:input.requestId||req.headers['idempotency-key'],sourceBriefId:initial[1]});runtime.wake();send(res,202,accepted);return true;}
      }else{
        const conversationId=path[1],section=path[2],entityId=path[3],action=path[4];
        if(section==='proposals'&&entityId&&action==='receipt'&&req.method==='GET'){send(res,200,readAskApprovalReceipt(db,{userId:user.id,conversationId,proposalId:entityId}));return true;}
        const {conversation}=assertAskAccess(db,user.id,conversationId);
        if(req.method==='GET'&&(!section||section==='events')&&!entityId){
          if(section==='events'&&String(req.headers.accept||'').includes('text/event-stream')){
            let after=Number(url.searchParams.get('after')||req.headers['last-event-id']||0);if(!Number.isSafeInteger(after)||after<0)after=0;
            res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store','connection':'keep-alive','x-accel-buffering':'no'});res.write(': connected\n\n');
            let stopped=false,ticks=0;
            const poll=()=>{if(stopped)return;try{const snapshot=contextSnapshot(user.id,conversation,{after,limit:100});for(const event of snapshot.events){res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);after=event.id;}if(++ticks%15===0)res.write(': heartbeat\n\n');}catch{res.write('event: access.revoked\ndata: {"code":"not_found"}\n\n');cleanup();res.end();}};
            const timer=setInterval(poll,500),deadline=setTimeout(()=>{cleanup();res.end();},25000);
            const cleanup=()=>{stopped=true;clearInterval(timer);clearTimeout(deadline);};res.on('close',cleanup);poll();return true;
          }
          send(res,200,contextSnapshot(user.id,conversation,options(url)));return true;
        }
        if(section==='executions'&&entityId&&action==='cancel'&&req.method==='POST'){send(res,200,requestAskCancellation(db,user.id,conversationId,entityId));runtime.wake();return true;}
        if(section==='proposals'&&entityId&&action==='decision'&&req.method==='POST'){if(conversation.kind!=='agent')throw Object.assign(new Error('旧日报上下文只读'),{status:409,code:'legacy_context_read_only'});const input=await body(req);if(input.requestId!=null&&req.headers['idempotency-key']!=null&&input.requestId!==req.headers['idempotency-key'])throw Object.assign(new Error('请求ID冲突'),{status:409,code:'request_id_conflict'});if(!['approve','reject'].includes(input.decision))throw Object.assign(new Error('无效决定'),{status:400,code:'invalid_decision'});const outcome=decideAskAction(db,{userId:user.id,conversationId,proposalId:entityId,decision:input.decision,requestId:input.requestId??req.headers['idempotency-key'],expectedVersion:input.expectedVersion});runtime.wake();send(res,202,outcome);return true;}
        if(section==='files'&&entityId&&!action&&req.method==='GET'){
          const {artifact,content}=readAskArtifact(db,{userId:user.id,conversationId,artifactId:entityId});
          const name=String(artifact.name||'download.txt').replace(/[^A-Za-z0-9_.-]/g,'_');res.writeHead(200,{'content-type':'text/plain; charset=utf-8','content-disposition':`attachment; filename="${name}"`,'content-security-policy':"default-src 'none'; sandbox",'x-content-type-options':'nosniff','cache-control':'no-store'});res.end(content);return true;
        }
      }
      send(res,405,{error:{code:'method_not_allowed',message:'不支持的Ask操作'}});return true;
    }catch(error){send(res,error.status||400,{error:{code:error.code||'ask_error',message:error.status===404?'对话或日报不可见':'Ask请求失败，请核对输入或当前权限'}});return true;}
  };
}
