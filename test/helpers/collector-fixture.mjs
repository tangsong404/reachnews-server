/** Synthetic uploaded Skill packages for tests ONLY. No real source implementation. */
import { saveSkill } from '../../src/skills.mjs';
import { replaceSkillFiles, approveCollectorSkill, collectorPackage } from '../../src/collector-skills.mjs';
export const TEST_COLLECTORS=[
 {id:'skl_test_primary',name:'test-primary',kind:'skill',description:'Synthetic primary test Skill'},
 {id:'skl_test_secondary',name:'test-secondary',kind:'skill',description:'Synthetic secondary test Skill'},
 {id:'skl_test_third',name:'test-third',kind:'skill',description:'Synthetic third test Skill'},
];
export function seedCollectorSkills(db){
 for(const s of TEST_COLLECTORS){
  if(db.prepare('SELECT id FROM skills WHERE id=?').get(s.id))continue;
  const generated=saveSkill(db,{name:s.name,description:s.description,body:'TEST ONLY: execute scripts/fetch.py then submit result.json',agents:['collector']});
  db.prepare('UPDATE skills SET id=? WHERE id=?').run(s.id,generated);
  replaceSkillFiles(db,s.id,[{path:'scripts/fetch.py',content:'import json\nopen("result.json","w").write(json.dumps([]))\n'}]);
  approveCollectorSkill(db,s.id,{version:collectorPackage(db,s.id).version,scripts:['scripts/fetch.py']});
 }
 return TEST_COLLECTORS;
}
