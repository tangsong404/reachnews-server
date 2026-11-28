import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stageSkillDirectories} from '../src/skill-import.mjs';
import {openDatabase} from '../src/db.mjs';
import {saveSkill} from '../src/skills.mjs';
import {replaceSkillFiles} from '../src/collector-skills.mjs';
test('staging rejects file-directory collisions before touching existing files',()=>{
 const previous=process.env.SKILL_ROOT;const root=mkdtempSync(join(tmpdir(),'skill-atomic-'));process.env.SKILL_ROOT=root;mkdirSync(join(root,'example'));writeFileSync(join(root,'example','kept.py'),'old');
 try{assert.throws(()=>stageSkillDirectories([{name:'example',files:[{path:'scripts/x.py',content:'x'},{path:'scripts/x.py/helper.py',content:'y'}]}]));assert.equal(readFileSync(join(root,'example','kept.py'),'utf8'),'old');}
 finally{if(previous===undefined)delete process.env.SKILL_ROOT;else process.env.SKILL_ROOT=previous;}
});
test('directory publication can rollback and successful replacement removes stale files',()=>{
 const previous=process.env.SKILL_ROOT;const root=mkdtempSync(join(tmpdir(),'skill-atomic-'));process.env.SKILL_ROOT=root;mkdirSync(join(root,'example'));writeFileSync(join(root,'example','old.py'),'old');
 try{
  let staged=stageSkillDirectories([{name:'example',files:[{path:'scripts/new.py',content:'new'}]}]);staged.publish();assert.equal(existsSync(join(root,'example','old.py')),false);staged.rollback();assert.equal(readFileSync(join(root,'example','old.py'),'utf8'),'old');
  staged=stageSkillDirectories([{name:'example',files:[{path:'scripts/new.py',content:'new'}]}]);staged.publish();staged.finish();assert.equal(readFileSync(join(root,'example','scripts/new.py'),'utf8'),'new');assert.equal(existsSync(join(root,'example','old.py')),false);
 }finally{if(previous===undefined)delete process.env.SKILL_ROOT;else process.env.SKILL_ROOT=previous;}
});
test('logical replacement rejects prefix conflict without changing old package',()=>{
 const root=mkdtempSync(join(tmpdir(),'skill-logical-'));const db=openDatabase(join(root,'db.sqlite'));const id=saveSkill(db,{name:'test-import',body:'old',description:'test'});replaceSkillFiles(db,id,[{path:'old.py',content:'kept'}]);
 assert.throws(()=>replaceSkillFiles(db,id,[{path:'x.py',content:'x'},{path:'x.py/y.py',content:'y'}]),/前缀冲突/);
 assert.equal(db.prepare('SELECT path FROM skill_files WHERE skill_id=?').get(id).path,'old.py');db.close();
});
