/** Static SVG display assets. Not executable Skill content or an execution grant. */
import { createHash } from 'node:crypto';
import { SaxesParser } from 'saxes';

export const MAX_COLLECTOR_ICON_BYTES=64*1024;
const SVG_NS='http://www.w3.org/2000/svg';
const ELEMENTS=new Set(['svg','g','path','rect','circle','ellipse','line','polyline','polygon','defs','linearGradient','radialGradient','stop','clipPath','mask','title','desc']);
const ATTRS=new Set(['id','viewBox','width','height','x','y','x1','y1','x2','y2','cx','cy','r','rx','ry','d','points','transform','fill','fill-rule','fill-opacity','stroke','stroke-width','stroke-linecap','stroke-linejoin','stroke-miterlimit','stroke-dasharray','stroke-dashoffset','stroke-opacity','opacity','clip-rule','clip-path','mask','maskUnits','maskContentUnits','gradientUnits','gradientTransform','spreadMethod','offset','stop-color','stop-opacity','fx','fy','fr','preserveAspectRatio','vector-effect']);
const PAINT=new Set(['fill','stroke','stop-color']);
const REF=new Set(['clip-path','mask']);
const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const invalid=message=>Object.assign(new Error(message),{status:400,code:'invalid_collector_icon'});
const color=/^(?:none|currentColor|transparent|[a-zA-Z]{1,30}|#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%+\-\s/]+\))$/;
/** Strict XML parse, allowlist, and reconstruction. Never return the original XML. */
export function sanitizeCollectorSvg(input){
 const buffer=Buffer.isBuffer(input)?input:Buffer.from(String(input??''));
 if(!buffer.length)throw invalid('请选择 SVG 图标');
 if(buffer.length>MAX_COLLECTOR_ICON_BYTES)throw Object.assign(invalid('SVG 图标不能超过 64 KB'),{code:'collector_icon_too_large',status:413});
 let source;try{source=new TextDecoder('utf-8',{fatal:true}).decode(buffer);}catch{throw invalid('SVG 必须是 UTF-8 文本');}
 const parser=new SaxesParser({xmlns:false});const stack=[],output=[],ids=new Map(),references=[];let nodes=0,roots=0;
 parser.on('error',()=>{throw invalid('SVG XML 格式不正确');});
 parser.on('doctype',()=>{throw invalid('SVG 不允许 DOCTYPE 或实体声明');});
 parser.on('processinginstruction',()=>{throw invalid('SVG 不允许处理指令或样式表');});
 parser.on('opentag',node=>{
  if(++nodes>500||stack.length>=32)throw invalid('SVG 图标结构过于复杂');
  if(!ELEMENTS.has(node.name))throw invalid(`SVG 不支持元素：${node.name}`);
  if(!stack.length){if(++roots!==1||node.name!=='svg')throw invalid('图标必须只有一个 svg 根元素');}
  else if(node.name==='svg')throw invalid('SVG 不支持嵌套 svg');
  const attrs=[];
  for(const [name,raw]of Object.entries(node.attributes)){
   const value=String(raw);
   if(value.length>(name==='d'?16384:4096))throw invalid('SVG 属性值过长');
   if(name==='xmlns'){
    if(stack.length||value!==SVG_NS)throw invalid('SVG 命名空间不正确');
    continue;
   }
   if(!ATTRS.has(name)||name.includes(':')||/[\u0000-\u001f\u007f]/.test(value))throw invalid(`SVG 不支持属性：${name}`);
   if(name==='id'){
    if(!/^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/.test(value)||ids.has(value))throw invalid('SVG id 无效或重复');ids.set(value,node.name);
   }else if(PAINT.has(name)||REF.has(name)){
    const ref=/^url\(#([A-Za-z_][A-Za-z0-9_.-]{0,79})\)$/.exec(value);
    if(ref){if([...stack,node.name].some(s=>['defs','clipPath','mask','linearGradient','radialGradient'].includes(s)))throw invalid('SVG 定义区域不能递归引用其他定义');references.push({id:ref[1],attribute:name});}
    else if(REF.has(name)?value!=='none':!color.test(value))throw invalid('SVG 仅允许静态颜色和本图标内部引用');
   }else if(name==='d'){
    if(!/^[MmZzLlHhVvCcSsQqTtAa0-9eE.,+\-\s]*$/.test(value))throw invalid('SVG path 数据无效');
   }else if(name==='transform'||name==='gradientTransform'){
    const functions=/(matrix|translate|scale|rotate|skewX|skewY)\s*\([0-9eE.,+\-\s]+\)/gy;
    let at=0,count=0;
    while(at<value.length){while(at<value.length&&/\s/.test(value[at]))at++;if(at===value.length)break;functions.lastIndex=at;const match=functions.exec(value);if(!match||++count>32)throw invalid('SVG transform 无效');at=functions.lastIndex;}
    if(!count)throw invalid('SVG transform 无效');
   }else if(!/^[A-Za-z0-9.,+%\-\s]*$/.test(value)||value.length>4096)throw invalid('SVG 属性值不支持');
   // Bound numeric magnitudes to discourage pathological geometry/rendering.
   if(name!=='id'&&[...value.matchAll(/[+\-]?(?:\d+\.?\d*|\.\d+)(?:e[+\-]?\d+)?/gi)].some(m=>!Number.isFinite(Number(m[0]))||Math.abs(Number(m[0]))>1000000))throw invalid('SVG 数值超出范围');
   attrs.push(`${name}="${esc(value)}"`);
  }
  output.push('<'+node.name+(stack.length?'':` xmlns="${SVG_NS}"`)+(attrs.length?' '+attrs.join(' '):'')+'>');stack.push(node.name);
 });
 parser.on('closetag',()=>{output.push('</'+stack.pop()+'>');});
 const text=value=>{
  if(!value.trim())return;
  if(!['title','desc'].includes(stack.at(-1)))throw invalid('SVG 仅支持图形及 title/desc 描述文本');
  output.push(esc(value));
 };
 parser.on('text',text);parser.on('cdata',text);
 try{parser.write(source).close();}catch(e){if(e.code)throw e;throw invalid('SVG XML 格式不正确');}
 if(roots!==1||stack.length)throw invalid('SVG 图标结构不完整');
 if(references.some(({id,attribute})=>!ids.has(id)||(attribute==='clip-path'?ids.get(id)!=='clipPath':attribute==='mask'?ids.get(id)!=='mask':!['linearGradient','radialGradient'].includes(ids.get(id)))))throw invalid('SVG 内部引用不存在或类型不匹配');
 return output.join('');
}
export function collectorIconUrl(db,skillId){
 const icon=db.prepare("SELECT i.version FROM collector_skill_icons i JOIN skills s ON s.id=i.skill_id WHERE s.id=?").get(skillId);
 return icon?`/api/v1/collector-skills/${encodeURIComponent(skillId)}/icon.svg?v=${icon.version}`:null;
}
export function saveCollectorIcon(db,skillId,input,{userId=null}={}){
 const row=db.prepare('SELECT agents,deleted_at FROM skills WHERE id=?').get(skillId);
 if(!row)throw Object.assign(invalid('技能不存在'),{status:404,code:'skill_not_found'});
 if(row.deleted_at)throw Object.assign(invalid('连接器已删除，不能修改历史图标'),{code:'skill_deleted'});
 if(!row.agents.split(',').includes('collector'))throw invalid('请先将技能绑定到采集角色');
 const svg=sanitizeCollectorSvg(input),version=createHash('sha256').update(svg).digest('hex');
 const result=db.prepare(`INSERT INTO collector_skill_icons(skill_id,svg,version,updated_at,updated_by) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM skills WHERE id=? AND deleted_at IS NULL AND (','||agents||',') LIKE '%,collector,%') ON CONFLICT(skill_id) DO UPDATE SET svg=excluded.svg,version=excluded.version,updated_at=excluded.updated_at,updated_by=excluded.updated_by`).run(skillId,svg,version,new Date().toISOString(),userId,skillId);
 if(!result.changes)throw Object.assign(invalid('连接器已删除或采集角色已变更，不能修改图标'),{code:'skill_unavailable'});
 return {iconUrl:collectorIconUrl(db,skillId)};
}
export function clearCollectorIcon(db,skillId){
 const row=db.prepare('SELECT agents,deleted_at FROM skills WHERE id=?').get(skillId);
 if(row?.deleted_at)throw Object.assign(invalid('连接器已删除，不能清除历史图标'),{code:'skill_deleted'});
 if(row&&!row.agents.split(',').includes('collector'))throw invalid('请先将技能绑定到采集角色');
 db.prepare("DELETE FROM collector_skill_icons WHERE skill_id=? AND EXISTS (SELECT 1 FROM skills WHERE id=? AND deleted_at IS NULL AND (','||agents||',') LIKE '%,collector,%')").run(skillId,skillId);return {iconUrl:null};
}
export function readCollectorIcon(db,skillId){
 return db.prepare("SELECT i.svg,i.version FROM collector_skill_icons i JOIN skills s ON s.id=i.skill_id WHERE s.id=?").get(skillId)||null;
}
