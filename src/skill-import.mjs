/** Stage complete Skill directories before any DB mutation; rollback a failed publication. */
import {mkdirSync,mkdtempSync,writeFileSync,renameSync,existsSync,lstatSync,rmSync,realpathSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {skillRoot} from './skill-exec.mjs';
import {safePackagePath} from './collector-skills.mjs';
export function stageSkillDirectories(skills){
  const root=resolve(skillRoot());mkdirSync(root,{recursive:true});
  if(realpathSync(root)!==root)throw new Error('技能根目录不能是符号链接');
  const stage=mkdtempSync(join(root,'.import-'));const published=[];
  const checked=path=>{const target=resolve(path);if(!target.startsWith(stage+'/'))throw new Error('拒绝清理非本次暂存目录');return target;};
  try{
    for(const skill of skills){
      if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.name))throw new Error('技能名称不安全');
      const fresh=join(stage,skill.name);mkdirSync(fresh);
      for(const file of skill.files){safePackagePath(file.path);const target=join(fresh,file.path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,file.content,{flag:'wx',mode:0o600});}
    }
  }catch(e){const target=resolve(stage);if(dirname(target)!==root||!target.split('/').at(-1).startsWith('.import-'))throw new Error('暂存路径不安全');rmSync(target,{recursive:true,force:true});throw e;}
  const clean=()=>{const target=resolve(stage);if(dirname(target)!==root||!target.split('/').at(-1).startsWith('.import-'))throw new Error('暂存路径不安全');rmSync(target,{recursive:true,force:true});};
  return {
    publish(){
      for(const skill of skills){
        const target=join(root,skill.name),fresh=join(stage,skill.name),backup=join(stage,skill.name+'.previous');
        if(dirname(resolve(target))!==root)throw new Error('发布目标不安全');
        if(existsSync(target)){if(lstatSync(target).isSymbolicLink()||!lstatSync(target).isDirectory())throw new Error('技能目录不是普通目录');renameSync(target,backup);}
        published.push({target,fresh,backup});renameSync(fresh,target);
      }
    },
    rollback(){
      for(const p of published.reverse()){
        if(dirname(resolve(p.target))!==root)throw new Error('回滚目标不安全');
        if(existsSync(p.target))renameSync(p.target,checked(p.fresh));
        if(existsSync(p.backup))renameSync(checked(p.backup),p.target);
      }
      clean();
    },
    finish(){clean();},
  };
}
