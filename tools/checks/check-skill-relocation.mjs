import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {resolveSkill} from '../catalog-sources.mjs';
const originalFetch=globalThis.fetch,revision='a'.repeat(40),folder='plugins/obsidian/skills/obsidian-markdown';
const content=Buffer.from('# Skill\nSafe instructions\n'),license=Buffer.from('MIT\n');
const blob=(path,body)=>({path,type:'blob',mode:'100644',size:body.length,sha:createHash('sha1').update(Buffer.concat([Buffer.from('blob '+body.length+'\0'),body])).digest('hex')});
let ambiguous=false;
globalThis.fetch=async url=>{url=String(url);if(url.includes('/commits?'))return Response.json([{sha:revision}]);if(url.includes('/git/trees/'))return Response.json({truncated:false,tree:[blob(folder+'/SKILL.md',content),blob('LICENSE',license),...(ambiguous?[blob('other/skills/obsidian-markdown/SKILL.md',content)]:[])]});return new Response(url.endsWith('/LICENSE')?license:content)};
try{
 const source={id:'obsidian-markdown',repository:'kepano/obsidian-skills',folder:'skills/obsidian-markdown',revision:'b'.repeat(40),licenseSource:'LICENSE',files:[{path:'SKILL.md',sha256:createHash('sha256').update(content).digest('hex')},{path:'LICENSE',sha256:createHash('sha256').update(license).digest('hex')}]};
 const updated=await resolveSkill(source);assert.equal(updated.folder,folder);assert.equal(updated.revision,revision);assert.equal(updated.files.find(file=>file.path==='SKILL.md').source,folder+'/SKILL.md');assert.equal(source.folder,'skills/obsidian-markdown');
 ambiguous=true;await assert.rejects(resolveSkill(source),/no unique/);console.log('PASS: moved skill folders update paths and hashes; ambiguous moves are rejected; previous descriptors remain intact');
}finally{globalThis.fetch=originalFetch}
