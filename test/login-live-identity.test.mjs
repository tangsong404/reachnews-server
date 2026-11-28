import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase} from '../src/db.mjs';
import {createUser,softDeleteUser,findAccountByIdentifier,verifyCredentials} from '../src/domain.mjs';
function fixture(t){const db=openDatabase(join(mkdtempSync(join(tmpdir(),'login-live-')),'db.sqlite'));t.after(()=>db.close());return db;}
test('reused nickname selects the live account, never the earlier deleted identity',t=>{
 const db=fixture(t);
 const old=createUser(db,{name:'reused-name',email:'old@example.com',password:'old-secret-123',tier:'free'});
 assert.equal(softDeleteUser(db,old.id).changed,true);
 db.prepare('UPDATE users SET created_at=? WHERE id=?').run('2020-01-01T00:00:00.000Z',old.id);
 const current=createUser(db,{name:'reused-name',email:'new@example.com',password:'new-secret-123',tier:'free'});
 assert.equal(findAccountByIdentifier(db,'reused-name')?.id,current.id);
 assert.equal(verifyCredentials(db,'reused-name','new-secret-123')?.id,current.id);
 assert.equal(verifyCredentials(db,'reused-name','old-secret-123'),null);
 assert.equal(verifyCredentials(db,'old@example.com','old-secret-123'),null);
 assert.equal(db.prepare('SELECT last_login_at FROM users WHERE id=?').get(old.id).last_login_at,null);
 assert.ok(db.prepare('SELECT deleted_at FROM users WHERE id=?').get(old.id).deleted_at);
});
test('reused email selects only the live account and retains case normalization',t=>{
 const db=fixture(t);
 const old=createUser(db,{name:'previous',email:'reuse@example.com',password:'old-secret-123',tier:'free'});softDeleteUser(db,old.id);
 const current=createUser(db,{name:'current',email:'reuse@example.com',password:'new-secret-123',tier:'free'});
 assert.equal(findAccountByIdentifier(db,'  REUSE@EXAMPLE.COM  ')?.id,current.id);
 assert.equal(verifyCredentials(db,'REUSE@EXAMPLE.COM','new-secret-123')?.id,current.id);
 assert.equal(verifyCredentials(db,'reuse@example.com','old-secret-123'),null);
});
test('deleted email match cannot mask an active nickname match',t=>{
 const db=fixture(t);
 const old=createUser(db,{name:'old',email:'identity@example.com',password:'old-secret-123',tier:'free'});softDeleteUser(db,old.id);
 const current=createUser(db,{name:'identity@example.com',email:'different@example.com',password:'new-secret-123',tier:'free'});
 assert.equal(findAccountByIdentifier(db,'identity@example.com')?.id,current.id);
 assert.equal(verifyCredentials(db,'identity@example.com','new-secret-123')?.id,current.id);
});
test('deleted-only identifiers return no login or recovery target; live email precedence unchanged',t=>{
 const db=fixture(t);
 const old=createUser(db,{name:'deleted-only',email:'deleted@example.com',password:'old-secret-123',tier:'free'});softDeleteUser(db,old.id);
 assert.equal(findAccountByIdentifier(db,'deleted-only'),null);assert.equal(findAccountByIdentifier(db,'deleted@example.com'),null);
 const emailOwner=createUser(db,{name:'email-owner',email:'collision@example.com',password:'email-secret-123',tier:'free'});
 createUser(db,{name:'collision@example.com',email:'nickname-owner@example.com',password:'nickname-secret-123',tier:'free'});
 assert.equal(findAccountByIdentifier(db,'collision@example.com')?.id,emailOwner.id);
 assert.equal(findAccountByIdentifier(db,''),null);
});
