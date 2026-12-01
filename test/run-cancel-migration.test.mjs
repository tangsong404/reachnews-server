import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {openDatabase} from '../src/db.mjs';

test('simultaneous service opens atomically migrate legacy cancellation columns',async()=>{
 const root=mkdtempSync(join(tmpdir(),'cancel-migration-')),file=join(root,'db.sqlite');
 const db=openDatabase(file);for(const col of ['cancel_requested_at','cancel_requested_by','cancel_reason'])db.exec('ALTER TABLE runs DROP COLUMN '+col);db.close();
 const child=()=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,['--input-type=module','-e',`import{openDatabase}from'./src/db.mjs';openDatabase(${JSON.stringify(file)}).close();`],{cwd:process.cwd(),stdio:['ignore','pipe','pipe']});let err='';p.stderr.on('data',c=>err+=c);p.once('error',reject);p.once('close',code=>code===0?resolve():reject(new Error('migration child exit '+code+': '+err)));});
 await Promise.all(Array.from({length:6},child));
 const result=openDatabase(file),columns=result.prepare('PRAGMA table_info(runs)').all().map(r=>r.name);for(const name of ['cancel_requested_at','cancel_requested_by','cancel_reason'])assert.equal(columns.filter(c=>c===name).length,1);result.close();
});
