import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';
import{openDatabase}from'../src/db.mjs';import{seedCollectorSkills,TEST_COLLECTORS}from'./helpers/collector-fixture.mjs';
import{collectorCapability,collectorPackage,collectorSkillStatus}from'../src/collector-skills.mjs';
import{sanitizeCollectorSvg,saveCollectorIcon,readCollectorIcon,clearCollectorIcon,MAX_COLLECTOR_ICON_BYTES}from'../src/collector-icons.mjs';
import{deleteSkill,setSkillAgents}from'../src/skills.mjs';
export const ICON='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><title>采集 &amp; 图标</title><path fill="currentColor" d="M2 2h20v20H2z"/></svg>';
test('strict SVG accepts static paths and safe gradients, reconstructs XML',()=>{
 const svg=sanitizeCollectorSvg(ICON);assert.match(svg,/采集 &amp; 图标/);assert.match(svg,/<path/);assert.doesNotMatch(svg,/script/);
 assert.match(sanitizeCollectorSvg('<svg viewBox="0 0 24 24"><defs><linearGradient id="g"><stop offset="0%" stop-color="#fff"/></linearGradient></defs><rect width="24" height="24" fill="url(#g)"/></svg>'),/url\(#g\)/);
});
test('reject active, external, malformed, recursive and oversized SVG',()=>{
 for(const xml of ['<svg><script>alert(1)</script></svg>','<svg onload="alert(1)"></svg>','<svg><foreignObject/></svg>','<svg><image href="https://evil.test/x"/></svg>','<svg><use href="#x"/></svg>','<svg><style>path{fill:red}</style></svg>','<svg><path style="fill:red"/></svg>','<svg><path fill="url(https://evil.test/x)"/></svg>','<svg xmlns="https://evil.test"/>','<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg/>','<?xml-stylesheet href="http://evil.test"?><svg/>','<svg><path></svg>','<html/>','<svg><svg/></svg>','<svg><defs><mask id="m"><rect mask="url(#m)"/></mask></defs><rect mask="url(#m)"/></svg>','<svg><path fill="url(#missing)"/></svg>'])assert.throws(()=>sanitizeCollectorSvg(xml),undefined,xml);
 assert.throws(()=>sanitizeCollectorSvg(Buffer.alloc(MAX_COLLECTOR_ICON_BYTES+1)),{code:'collector_icon_too_large'});
 assert.throws(()=>sanitizeCollectorSvg(Buffer.from([0xff,0xfe])),{code:'invalid_collector_icon'});
});
test('definition self references and oversized transforms reject without expensive regex work',()=>{
 for(const svg of ['<svg><clipPath id="c" clip-path="url(#c)"><rect width="1"/></clipPath></svg>','<svg><mask id="m" mask="url(#m)"><rect width="1"/></mask></svg>','<svg><clipPath id="a" clip-path="url(#b)"/><clipPath id="b" clip-path="url(#a)"/></svg>'])assert.throws(()=>sanitizeCollectorSvg(svg),/递归/);
 const start=Date.now();assert.throws(()=>sanitizeCollectorSvg('<svg><path transform="translate(1)'+' '.repeat(64000)+'!"/></svg>'),/过长/);assert.ok(Date.now()-start<500);
});
test('display icon is independent from script approval/version and deletion lifecycle',()=>{
 const db=openDatabase(join(mkdtempSync(join(tmpdir(),'collector-icon-')),'db.sqlite'));seedCollectorSkills(db);const id=TEST_COLLECTORS[0].id;
 const before=collectorCapability(db,id);assert.equal(collectorSkillStatus(db,id).iconUrl,null);
 const saved=saveCollectorIcon(db,id,ICON);assert.match(saved.iconUrl,/icon\.svg\?v=[a-f0-9]{64}$/);assert.equal(collectorPackage(db,id).version,before.version);assert.equal(collectorCapability(db,id).approved,true);
 const changed=saveCollectorIcon(db,id,ICON.replace('M2 2h20v20H2z','M3 3h18v18H3z'));assert.notEqual(changed.iconUrl,saved.iconUrl);
 assert.equal(readCollectorIcon(db,id).svg.includes('M3'),true);clearCollectorIcon(db,id);assert.equal(collectorSkillStatus(db,id).iconUrl,null);
 saveCollectorIcon(db,id,ICON);setSkillAgents(db,id,['writer']);assert.ok(collectorSkillStatus(db,id).iconUrl);assert.ok(readCollectorIcon(db,id));assert.throws(()=>saveCollectorIcon(db,id,ICON));setSkillAgents(db,id,['collector']);assert.ok(readCollectorIcon(db,id));deleteSkill(db,id);assert.equal(db.prepare('SELECT count(*) c FROM collector_skill_icons').get().c,1);assert.ok(readCollectorIcon(db,id));assert.equal(collectorSkillStatus(db,id).reason,'skill_deleted');assert.throws(()=>collectorCapability(db,id),{code:'skill_deleted'});assert.throws(()=>saveCollectorIcon(db,id,ICON),{code:'skill_deleted'});assert.throws(()=>clearCollectorIcon(db,id),{code:'skill_deleted'});db.close();
});
