/** Display-only historical sources, derived from this brief's actual referenced items. */
import { collectorIconUrl } from './collector-icons.mjs';

export function briefConnectors(db, brief) {
  let sections;try { sections=JSON.parse(brief.sections_json||'[]'); } catch { sections=[]; }
  if(!Array.isArray(sections))return [];
  const references=new Set();
  for(const section of sections)for(const entry of Array.isArray(section?.items)?section.items:[])for(const id of Array.isArray(entry?.itemIds)?entry.itemIds:[])if(typeof id==='string')references.add(id);
  // Never trust arbitrary item IDs embedded in a section to reveal another run's source.
  const rows=db.prepare('SELECT id,connector_id,metadata_json FROM items WHERE run_id=? ORDER BY created_at,id').all(brief.run_id).filter(row=>references.has(row.id));
  const sources=new Map();
  for(const item of rows){
    if(typeof item.connector_id!=='string'||!item.connector_id.trim()||sources.has(item.connector_id))continue;
    let metadata;try{metadata=JSON.parse(item.metadata_json||'{}');}catch{metadata={};}
    const skill=db.prepare('SELECT id,name,deleted_at FROM skills WHERE id=?').get(item.connector_id);
    const legacy=skill?null:db.prepare('SELECT id,name,removed FROM connectors WHERE id=?').get(item.connector_id);
    const snapshot=metadata?.collectorSkill;
    const name=typeof snapshot?.name==='string'&&snapshot.name?snapshot.name:skill?.name||legacy?.name||item.connector_id;
    sources.set(item.connector_id,{id:item.connector_id,name,iconUrl:skill?collectorIconUrl(db,skill.id):null,deleted:skill?Boolean(skill.deleted_at):legacy?Boolean(legacy.removed):true});
  }
  return [...sources.values()];
}
