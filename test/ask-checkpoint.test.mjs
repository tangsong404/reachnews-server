import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalCheckpoint } from '../src/ask-runtime.mjs';

test('approval checkpoint excludes thinking/provider metadata and unexecuted sibling calls but retains earlier results',()=>{
 const messages=[{role:'user',content:'Read then ask',timestamp:1},{role:'assistant',api:'openai-completions',provider:'openai',model:'test',content:[{type:'thinking',thinking:'PRIVATE_INTERNAL_REASONING',signature:'secret'},{type:'text',text:'I will check.'},{type:'toolCall',id:'read',name:'get_brief',arguments:{}},{type:'toolCall',id:'permission',name:'propose_action',arguments:{operation:'channel.create',payload:{name:'Draft'}}},{type:'toolCall',id:'later',name:'write_file',arguments:{path:'unexpected.txt',content:'no'}}],stopReason:'toolUse',apiKey:'NOT_ALLOWED',timestamp:2},{role:'toolResult',toolCallId:'read',toolName:'get_brief',content:[{type:'text',text:'REAL_EVIDENCE'}],timestamp:3}];
 const cp=approvalCheckpoint(messages,'permission');
 assert.equal(cp.length,3);assert.equal(cp[1].content.filter(p=>p.type==='toolCall').length,2);
 assert.equal(cp[2].toolCallId,'read');assert.ok(JSON.stringify(cp).includes('REAL_EVIDENCE'));
 for(const secret of ['PRIVATE_INTERNAL_REASONING','NOT_ALLOWED','unexpected.txt','signature'])assert.equal(JSON.stringify(cp).includes(secret),false);
 assert.throws(()=>approvalCheckpoint(messages,'unknown'),/缺少/);
});
