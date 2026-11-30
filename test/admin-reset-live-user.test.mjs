import test from 'node:test';import assert from 'node:assert/strict';
import{mkdtempSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{spawn}from'node:child_process';import{once}from'node:events';
import{openDatabase}from'../src/db.mjs';import{createUser,softDeleteUser,setPassword,changePassword}from'../src/domain.mjs';
test('admin reset changes only live reused nickname, revokes its sessions and audits live ID',async()=>{
 const root=mkdtempSync(join(tmpdir(),'admin-reset-live-')),file=join(root,'db.sqlite'),db=openDatabase(file);
 createUser(db,{name:'operator',password:'operator-password'});
 const old=createUser(db,{name:'reused',password:'old-password-123',tier:'free'});softDeleteUser(db,old.id);
 db.prepare('UPDATE users SET created_at=? WHERE id=?').run('2020-01-01',old.id);
 const live=createUser(db,{name:'reused',email:'current@example.com',password:'current-password-123',tier:'free'});
 const oldHash=db.prepare('SELECT password_hash FROM users WHERE id=?').get(old.id).password_hash;
 const deletedOnly=createUser(db,{name:'deleted-only',password:'deleted-password-123',tier:'free'});softDeleteUser(db,deletedOnly.id);
 const deletedHash=db.prepare('SELECT password_hash FROM users WHERE id=?').get(deletedOnly.id).password_hash;db.close();
 const child=spawn(process.execPath,['src/server.mjs'],{cwd:process.cwd(),env:{...process.env,DB_PATH:file,PORT:'15486',ITEM_ROOT:join(root,'items'),SKILL_ROOT:join(root,'skills')},stdio:['ignore','pipe','pipe']});
 const base='http://127.0.0.1:15486';
 const jsonPost=async(path,data)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
 try{
  await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw new Error('server exited before ready');})]);
  const login=await fetch(base+'/admin/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'operator',password:'operator-password'})});assert.equal(login.status,303);const cookie=login.headers.get('set-cookie');
  const before=await jsonPost('/api/v1/login',{username:'reused',password:'current-password-123'});assert.equal(before.status,200);const token=(await before.json()).token;
  const reset=await fetch(base+'/admin/users/password',{method:'POST',redirect:'manual',headers:{cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({name:'reused',password:'new-password-123'})});assert.equal(reset.status,303);assert.match(reset.headers.get('location'),/ok=/);
  const success=await jsonPost('/api/v1/login',{username:'reused',password:'new-password-123'});assert.equal(success.status,200);assert.equal((await success.json()).user.id,live.id);
  assert.equal((await jsonPost('/api/v1/login',{username:'reused',password:'current-password-123'})).status,401);assert.equal((await jsonPost('/api/v1/login',{username:'reused',password:'old-password-123'})).status,401);
  assert.equal((await fetch(base+'/api/v1/me',{headers:{authorization:'Bearer '+token}})).status,401);
  const probe=openDatabase(file);assert.equal(probe.prepare('SELECT password_hash FROM users WHERE id=?').get(old.id).password_hash,oldHash);assert.ok(probe.prepare('SELECT deleted_at FROM users WHERE id=?').get(old.id).deleted_at);assert.equal(probe.prepare("SELECT entity_id FROM audit_log WHERE action='user.password.reset' ORDER BY id DESC LIMIT 1").get().entity_id,live.id);probe.close();
  const rejected=await fetch(base+'/admin/users/password',{method:'POST',redirect:'manual',headers:{cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({name:'deleted-only',password:'must-not-write-123'})});assert.match(rejected.headers.get('location'),/error=/);
  const verify=openDatabase(file);assert.equal(verify.prepare('SELECT password_hash FROM users WHERE id=?').get(deletedOnly.id).password_hash,deletedHash);assert.throws(()=>setPassword(verify,old.id,'must-not-write-123'),/不存在/);assert.equal(changePassword(verify,old.id,{currentPassword:'old-password-123',newPassword:'must-not-write-123',newPasswordConfirm:'must-not-write-123'}).status,404);verify.close();
 }finally{if(child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done;}}
});
