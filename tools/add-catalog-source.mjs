// Maintainer helper: add a named source without hand-writing hashes or installer code.
import {readFile,writeFile} from 'node:fs/promises';
import {json,resolveSkill} from './catalog-sources.mjs';
const args=Object.fromEntries(process.argv.slice(2).reduce((rows,value,index,all)=>{if(index%2===0){if(!value.startsWith('--')||!all[index+1])throw Error('Use --kind skill|npm|python --id english-id --name "Name" --source owner/repo|package [--folder skills/id] [--bin executable] [--repository owner/repo] [--description text]');rows.push([value.slice(2),all[index+1]]);}return rows;},[]));
if(!['skill','npm','python'].includes(args.kind)||!/^[a-z][a-z0-9-]{0,47}$/.test(args.id??'')||!args.name||!args.source)throw Error('kind, id, name and source are required');
const skill=args.kind==='skill',file=skill?'tools/skill-catalog.json':'tools/mcp-catalog.json';const entries=JSON.parse(await readFile(file,'utf8'));if(entries.some(row=>row.id===args.id)||args.id==='create-skill')throw Error('Command already exists');
const repository=value=>String(value??'').replace(/^git\+/,'').replace(/^https?:\/\/github.com\//,'').replace(/^git@github.com:/,'').replace(/\.git$/,'').replace(/\/$/,'');
let entry;
if(skill){
 const repo=await json('https://api.github.com/repos/'+args.source);const license=args.license??repo.license?.spdx_id;if(!['MIT','Apache-2.0','BSD-2-Clause','BSD-3-Clause','ISC'].includes(license))throw Error('Review the skill license; mixed-license repositories need --license and --license-source');
 const notice=args['license-source']?{path:args['license-source']}:await json('https://api.github.com/repos/'+args.source+'/license');
 const description=args.description??repo.description??args.name;
 entry=await resolveSkill({id:args.id,name:args.name,description,details:description,capabilities:[],author:repo.owner.login,license,repository:args.source,folder:args.folder??'skills/'+args.id,revision:'',licenseSource:notice.path,keywords:args.name});
}else{
 const metadata=await json(args.kind==='npm'?'https://registry.npmjs.org/'+encodeURIComponent(args.source)+'/latest':'https://pypi.org/pypi/'+encodeURIComponent(args.source)+'/json');
 const info=args.kind==='npm'?metadata:metadata.info;const repo=args.repository??repository(typeof info.repository==='object'?info.repository.url:info.repository??Object.values(info.project_urls??{}).find(url=>url.includes('github.com')));
 if(!/^[\w.-]+\/[\w.-]+$/.test(repo))throw Error('Provide --repository owner/repo');
 const bins=typeof info.bin==='string'?[args.source.split('/').at(-1)]:Object.keys(info.bin??{});const bin=args.bin??(args.kind==='npm'&&bins.length===1?bins[0]:args.kind==='python'?args.source:null);if(!bin)throw Error('Provide --bin executable');
 entry={id:args.id,name:args.name,repository:repo,description:args.description??info.description??info.summary??args.name,requirements:args.requirements??'',kind:args.kind,package:args.source,bin,license:info.license_expression??info.license??'Review required',version:info.version,integrity:args.kind==='npm'?info.dist.integrity:''};
}
if(args['dry-run']==='true'){console.log(JSON.stringify(entry,null,2));}else{entries.push(entry);await writeFile(file,JSON.stringify(entries,null,2)+'\n');console.log('Added '+args.id+'. Review metadata/license and run installation checks before distributing.');}
