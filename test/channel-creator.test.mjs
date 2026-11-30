import test from 'node:test';import assert from 'node:assert/strict';
import{mkdtempSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{spawn}from'node:child_process';import{once}from'node:events';
import{openDatabase}from'../src/db.mjs';import{createUser,createChannel,subscribeChannel}from'../src/domain.mjs';
test('public channels attribute only safe creator fields across discovery, subscription, detail and cursor',async()=>{
 const root=mkdtempSync(join(tmpdir(),'channel-creator-')),file=join(root,'db.sqlite'),db=openDatabase(file);
 const owner=createUser(db,{name:'public-creator',password:'creator-password',email:'private-email@example.com',avatarPath:join(root,'avatar.png')});const viewer=createUser(db,{name:'viewer',password:'viewer-password'});
 const shared=createChannel(db,owner.id,{name:'shared',published:true,enabled:false});const privateId=createChannel(db,owner.id,{name:'private',enabled:false});
 subscribeChannel(db,viewer.id,shared);db.close();
 const child=spawn(process.execPath,['src/server.mjs'],{cwd:process.cwd(),env:{...process.env,DB_PATH:file,PORT:'15487',ITEM_ROOT:join(root,'items'),SKILL_ROOT:join(root,'skills')},stdio:['ignore','pipe','pipe']});const base='http://127.0.0.1:15487';
 try{
  await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw new Error('server exited before ready');})]);
  const login=async(username,password)=>(await fetch(base+'/api/v1/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password})})).json();
  const token=(await login('viewer','viewer-password')).token,ownerToken=(await login('public-creator','creator-password')).token;
  const get=async(path,auth=token)=>{const r=await fetch(base+path,{headers:{authorization:'Bearer '+auth}});return{status:r.status,body:await r.json()};};
  const expected={id:owner.id,name:'public-creator',avatarUrl:`/api/v1/users/${owner.id}/avatar`};
  for(const path of ['/api/v1/channels?discover=1','/api/v1/channels']){const r=await get(path);assert.equal(r.status,200);const channel=r.body.items.find(c=>c.id===shared);assert.deepEqual(channel.creator,expected);assert.equal(r.body.items.some(c=>c.id===privateId),false);assert.doesNotMatch(JSON.stringify(r.body),/private-email|password_hash|token_hash|avatar_path/);}
  const detail=await get(`/api/v1/channels/${shared}`);assert.equal(detail.status,200);assert.deepEqual(detail.body.creator,expected);assert.equal(detail.body.owner,'subscriber');
  assert.equal((await get(`/api/v1/channels/${privateId}`)).status,404);assert.equal((await get(`/api/v1/channels/${privateId}`,ownerToken)).body.creator,null);
  assert.deepEqual((await get('/api/v1/cursor')).body.channels.find(c=>c.id===shared).creator,expected);
  let probe=openDatabase(file);probe.prepare('UPDATE users SET name=?,avatar_path=NULL WHERE id=?').run('renamed-creator',owner.id);probe.close();assert.deepEqual((await get(`/api/v1/channels/${shared}`)).body.creator,{id:owner.id,name:'renamed-creator',avatarUrl:null});
  probe=openDatabase(file);probe.prepare('UPDATE channels SET published=0 WHERE id=?').run(shared);probe.close();assert.equal((await get(`/api/v1/channels/${shared}`,ownerToken)).body.creator,null);
  probe=openDatabase(file);probe.prepare('UPDATE channels SET published=1 WHERE id=?').run(shared);probe.prepare('UPDATE users SET deleted_at=? WHERE id=?').run(new Date().toISOString(),owner.id);probe.close();assert.equal((await get('/api/v1/channels?discover=1')).body.items.find(c=>c.id===shared).creator,null);
 }finally{if(child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done;}}
});
