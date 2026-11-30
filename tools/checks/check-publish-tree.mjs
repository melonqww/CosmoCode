import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
const ignored=execFileSync('git',['ls-files','-ci','--exclude-standard','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
const groups={};
for(const file of ignored){const group=file.split('/')[0];groups[group]=(groups[group]??0)+1;}
await mkdir('output',{recursive:true});
await writeFile('output/publish-tree-report.json',JSON.stringify({ok:ignored.length===0,trackedIgnoredCount:ignored.length,groups,paths:ignored},null,2));
if(ignored.length){
 console.error(JSON.stringify({ok:false,trackedIgnoredCount:ignored.length,groups,report:'output/publish-tree-report.json',reason:'Generated/local files are still tracked. Gitignore does not remove existing index entries. Review index cleanup before publishing; this check never changes the index or local files.'}));
 process.exitCode=1;
}else console.log('PASS publish tree contains no tracked files excluded by the repository ignore rules');
