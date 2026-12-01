import test from 'node:test';
import assert from 'node:assert/strict';
import {createWriterDispatch} from '../src/writer-dispatch.mjs';

test('overlapping and completed default dispatches share one writer regardless of instructions',async()=>{
 let calls=0,finish;const gate=createWriterDispatch(()=>{calls++;return new Promise(r=>finish=r);});
 const a=gate.dispatch({instructions:'first'}),b=gate.dispatch({instructions:'get full body again'});
 await Promise.resolve();assert.equal(calls,1);finish({title:'draft',body:{paragraphs:[]}});
 const [first,second]=await Promise.all([a,b]);assert.equal(first.reused,false);assert.equal(second.reused,true);assert.equal(second.outcome,first.outcome);assert.equal(second.revision,1);
 const done=await gate.dispatch({instructions:'changed text alone is not rewrite'});assert.equal(done.reused,true);assert.equal(calls,1);
});

test('first writer failure is not cached and default retry can succeed',async()=>{
 let calls=0;const gate=createWriterDispatch(()=>{if(++calls===1)throw Error('first failed');return {title:'recovered'};});
 await assert.rejects(()=>gate.dispatch({}));const result=await gate.dispatch({});assert.equal(calls,2);assert.equal(result.revision,1);assert.equal(result.outcome.title,'recovered');
});

test('rewrites require an existing draft and reason; failed rewrite keeps previous draft and revision',async()=>{
 let calls=0;const gate=createWriterDispatch(({revision})=>{calls++;if(calls===2)throw Error('rewrite failed');return {title:'draft'+revision};});
 await assert.rejects(()=>gate.dispatch({rewrite:true,revisionReason:'change'}));assert.equal(calls,0);
 assert.equal((await gate.dispatch({})).revision,1);
 await assert.rejects(()=>gate.dispatch({rewrite:true,revisionReason:' '}));assert.equal(calls,1);
 await assert.rejects(()=>gate.dispatch({rewrite:true,revisionReason:'precise change'}));
 const kept=await gate.dispatch({});assert.equal(kept.revision,1);assert.equal(kept.outcome.title,'draft1');assert.equal(kept.reused,true);
 const changed=await gate.dispatch({rewrite:true,revisionReason:'valid revision'});assert.equal(changed.revision,2);assert.equal(changed.outcome.title,'draft2');
});
