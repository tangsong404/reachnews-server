import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../src/db.mjs';
import {createUser,createChannel,createRun,addItem} from '../src/domain.mjs';
import {briefConnectors} from '../src/brief-connectors.mjs';

test('historical source display preserves known IDs without inventing sources for empty IDs',()=>{
 const root=mkdtempSync(join(tmpdir(),'brief-sources-')),db=openDatabase(join(root,'db.sqlite'));
 const user=createUser(db,{name:'fixture'}),channel=createChannel(db,user.id,{name:'fixture',enabled:false}),run=createRun(db,channel);
 const unknown=addItem(db,{runId:run,connectorId:'retired-source',title:'old',url:'https://example.com/old',content:'old evidence',root:join(root,'items')}),empty=addItem(db,{runId:run,connectorId:'',title:'empty identity',url:'https://example.com/empty',content:'old evidence',root:join(root,'items')});
 const row={run_id:run,sections_json:JSON.stringify([{items:[{itemIds:[unknown,empty]}]}])};
 assert.deepEqual(briefConnectors(db,row),[{id:'retired-source',name:'retired-source',iconUrl:null,deleted:true}]);
 assert.deepEqual(briefConnectors(db,{run_id:run,sections_json:'invalid json'}),[]);
 assert.deepEqual(briefConnectors(db,{run_id:run,sections_json:'[]'}),[]);db.close();
});
