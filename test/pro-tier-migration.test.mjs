import test from 'node:test';import assert from 'node:assert/strict';
import{mkdtempSync}from'node:fs';import{join}from'node:path';import{tmpdir}from'node:os';
import{openDatabase}from'../src/db.mjs';import{createUser,verifyCredentials,userTier}from'../src/domain.mjs';import{createInvite,checkInvite}from'../src/invites.mjs';import{capabilities,isTier,TIERS,INVITE_TIERS}from'../src/plans.mjs';
test('legacy tier migration preserves user identities, sessions, invite codes and paid capabilities',()=>{
 const file=join(mkdtempSync(join(tmpdir(),'pro-tier-')),'db.sqlite');let db=openDatabase(file);
 const user=createUser(db,{name:'paid-live',email:'paid@example.com',password:'password-123',tier:'pro'});const deleted=createUser(db,{name:'paid-deleted',tier:'pro'});
 db.prepare("UPDATE users SET tier='ultra' WHERE id IN (?,?)").run(user.id,deleted.id);db.prepare("UPDATE users SET deleted_at='old' WHERE id=?").run(deleted.id);
 const invite=createInvite(db,{tier:'pro'});db.prepare("UPDATE invites SET tier='ultra' WHERE id=?").run(invite.id);
 db.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,scope,expires_at,created_at) VALUES('keep',?,'keep-hash','mobile','2099-01-01','2020-01-01')").run(user.id);
 const hash=db.prepare('SELECT password_hash FROM users WHERE id=?').get(user.id).password_hash;db.close();
 db=openDatabase(file);assert.equal(userTier(db,user.id),'pro');assert.equal(userTier(db,deleted.id),'pro');assert.equal(db.prepare('SELECT password_hash FROM users WHERE id=?').get(user.id).password_hash,hash);
 assert.equal(db.prepare("SELECT count(*) c FROM admin_sessions WHERE id='keep'").get().c,1);assert.equal(checkInvite(db,invite.code).invite.tier,'pro');assert.equal(checkInvite(db,invite.code).invite.status,'unused');assert.equal(verifyCredentials(db,'paid-live','password-123').tier,'pro');
 assert.deepEqual(capabilities('pro'),{tier:'pro',ask:true,briefImages:true,channelLimit:10});assert.equal(db.prepare("SELECT count(*) c FROM users WHERE tier='ultra'").get().c,0);db.close();
 db=openDatabase(file);assert.equal(userTier(db,user.id),'pro');assert.equal(checkInvite(db,invite.code).invite.code,invite.code);db.close();
});
test('new product tier enum is strictly admin free pro',()=>{
 assert.deepEqual([...TIERS],['admin','free','pro']);assert.deepEqual([...INVITE_TIERS],['free','pro']);assert.equal(isTier('ultra'),false);
 const db=openDatabase(join(mkdtempSync(join(tmpdir(),'invalid-tier-')),'db.sqlite'));
 assert.equal(createUser(db,{name:'legacy-input',tier:'ultra'}).tier,'free','explicit invalid legacy input never grants admin');
 assert.equal(createUser(db,{name:'bootstrap'}).tier,'admin','omitted internal bootstrap default unchanged');db.close();
});
