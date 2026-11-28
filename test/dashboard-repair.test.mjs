import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {openDatabase} from '../src/db.mjs';import {buildContext,overviewPage} from '../src/admin/pages.mjs';
import {layout} from '../src/admin/layout.mjs';
test('overview rates compare real equal 24-hour periods, including zero base',()=>{
 const db=openDatabase(join(mkdtempSync(join(tmpdir(),'kpi-repair-')),'db.sqlite'));
 db.prepare("INSERT INTO users(id,name,token_hash,created_at) VALUES('owner','owner','hash','now')").run();
 db.prepare("INSERT INTO channels(id,user_id,name,prompt,enabled,created_at,updated_at) VALUES('ch','owner','test','p',0,'now','now')").run();
 const now=Date.now();
 const insert=db.prepare("INSERT INTO runs(id,channel_id,state,trigger,created_at) VALUES(?,'ch','published','manual',?)");
 insert.run('old',new Date(now-30*3600000).toISOString());insert.run('new1',new Date(now-4*3600000).toISOString());insert.run('new2',new Date(now-3*3600000).toISOString());
 const html=overviewPage(buildContext(db,{user:{name:'owner'}}));
 assert.equal((html.match(/data-kpi-rate/g)||[]).length,4);assert.match(html,/\+100\.0% · 较前24h/);assert.match(html,/0% · 较前24h/);
 db.prepare("INSERT INTO pending_changes(id,channel_id,patch_json,status,created_at) VALUES('pending','ch','{}','pending',?)").run(new Date(now-1000).toISOString());
 assert.match(overviewPage(buildContext(db,{user:{name:'owner'}})),/不可计算（前期为0）/);db.close();
});
test('navigation supplies accessible narrow-screen expand/collapse control',()=>{
 const html=layout({user:{name:'owner'},active:'overview',title:'总览',body:''});
 assert.match(html,/data-nav-toggle aria-controls="admin-navigation" aria-expanded="false"/);
 assert.match(html,/id="admin-navigation"/);assert.match(html,/sidebar\.classList\.toggle\('nav-open',expanded\)/);
 assert.match(html,/\.sidebar \.nav-wrap,\.sidebar \.side-foot\{display:none\}/);
});
