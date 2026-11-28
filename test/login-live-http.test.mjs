import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{spawn}from'node:child_process';import{once}from'node:events';
import{openDatabase}from'../src/db.mjs';import{createUser,softDeleteUser}from'../src/domain.mjs';
import{saveMailConfig}from'../src/mail.mjs';import{issueCode}from'../src/verification.mjs';
test('HTTP login with reused nickname and email authenticates only live user password',async()=>{
 const root=mkdtempSync(join(tmpdir(),'live-login-http-')),file=join(root,'db.sqlite'),db=openDatabase(file);
 const old=createUser(db,{name:'reused',email:'reuse@example.com',password:'old-password-123',tier:'free'});softDeleteUser(db,old.id);
 const live=createUser(db,{name:'reused',email:'reuse@example.com',password:'new-password-123',tier:'free'});db.close();
 const child=spawn(process.execPath,['src/server.mjs'],{cwd:process.cwd(),env:{...process.env,DB_PATH:file,PORT:'15481',ITEM_ROOT:join(root,'items'),SKILL_ROOT:join(root,'skills')},stdio:['ignore','pipe','pipe']});
 try{
  await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw new Error('server exited before ready');})]);
  for(const username of ['reused','REUSE@EXAMPLE.COM']){
   const good=await fetch('http://127.0.0.1:15481/api/v1/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password:'new-password-123'})});assert.equal(good.status,200);const result=await good.json();assert.equal(result.user.id,live.id);
   const me=await fetch('http://127.0.0.1:15481/api/v1/me',{headers:{authorization:`Bearer ${result.token}`}});assert.equal(me.status,200);assert.equal((await me.json()).id,live.id);
   const bad=await fetch('http://127.0.0.1:15481/api/v1/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password:'old-password-123'})});assert.equal(bad.status,401);
  }
 }finally{if(child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done;}}
});

test('password recovery requires the bound live email, never an email-shaped nickname',async()=>{
 const root=mkdtempSync(join(tmpdir(),'email-recovery-http-')),file=join(root,'db.sqlite'),db=openDatabase(file);
 const old=createUser(db,{name:'old-owner',email:'identity@example.com',password:'old-password-123',tier:'free'});softDeleteUser(db,old.id);
 const live=createUser(db,{name:'identity@example.com',email:'different@example.com',password:'real-password-123',tier:'free'});
 saveMailConfig(db,{host:'127.0.0.1',port:1,secure:'none',from:'noreply@example.com'},{secret:'test-secret'});
 const wrongCode=issueCode(db,{email:'identity@example.com',purpose:'reset-password'});
 const correctCode=issueCode(db,{email:'different@example.com',purpose:'reset-password'});db.close();
 const child=spawn(process.execPath,['src/server.mjs'],{cwd:process.cwd(),env:{...process.env,DB_PATH:file,PORT:'15482',ITEM_ROOT:join(root,'items'),SKILL_ROOT:join(root,'skills'),REACH_CREDENTIAL_KEY:'test-secret'},stdio:['ignore','pipe','pipe']});
 const post=async(path,body)=>{const r=await fetch('http://127.0.0.1:15482'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return{status:r.status,body:await r.json()};};
 try{
  await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw new Error('server exited before ready');})]);
  // Wrong nickname address must not attempt SMTP, even with no current records.
  for(const purpose of ['reset-password','change-password']){const r=await post('/api/v1/auth/email-code',{email:'identity@example.com',purpose});assert.equal(r.status,200);}
  const bad=await post('/api/v1/auth/reset-password',{email:'identity@example.com',code:wrongCode.code,newPassword:'attacker-password-123',newPasswordConfirm:'attacker-password-123'});assert.equal(bad.status,400);
  assert.equal((await post('/api/v1/login',{username:'different@example.com',password:'real-password-123'})).status,200);
  assert.equal((await post('/api/v1/login',{username:'different@example.com',password:'attacker-password-123'})).status,401);
  const good=await post('/api/v1/auth/reset-password',{email:'different@example.com',code:correctCode.code,newPassword:'new-password-123',newPasswordConfirm:'new-password-123'});assert.equal(good.status,200);
  const login=await post('/api/v1/login',{username:'different@example.com',password:'new-password-123'});assert.equal(login.status,200);assert.equal(login.body.user.id,live.id);
 }finally{if(child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done;}}
});
