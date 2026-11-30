// Read-only audit. Outputs counts and integrity, never names, prompts or document content.
import {DatabaseSync} from 'node:sqlite';
import {access,mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const root=path.join(process.env.LOCALAPPDATA,'CosmoCode','UserData');
const legacy=path.join(process.env.APPDATA,'com.photon.desktop');
const profile=JSON.parse(await readFile(path.join(root,'profile.json'),'utf8'));
const results=[];
for(const file of ['chat-history.sqlite3','personal-notes.sqlite3','mcp.sqlite3']){
 const before=new DatabaseSync(path.join(legacy,file),{readOnly:true}),after=new DatabaseSync(path.join(root,'database',file),{readOnly:true});
 const integrity=after.prepare('PRAGMA integrity_check').get().integrity_check;
 const tables=before.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
 const digest=(db,quoted)=>createHash('sha256').update(JSON.stringify(db.prepare('SELECT * FROM '+quoted).all().map(row=>JSON.stringify(row)).sort())).digest('hex');
 const counts=tables.map(({name})=>{const quoted='"'+name.replaceAll('"','""')+'"';return {table:name,before:before.prepare('SELECT count(*) AS count FROM '+quoted).get().count,after:after.prepare('SELECT count(*) AS count FROM '+quoted).get().count,contentsMatch:digest(before,quoted)===digest(after,quoted)};});
 results.push({file,integrity,counts});before.close();after.close();
}
const workspace=new DatabaseSync(path.join(root,'database/workspace.sqlite3'),{readOnly:true});
const projects=JSON.parse(workspace.prepare("SELECT value FROM preferences WHERE key='photon-workspace-projects-v1'").get()?.value??'[]');
const origins=workspace.prepare('SELECT origin,count(*) AS keys FROM legacy_imports GROUP BY origin').all();
const paths=projects.flatMap(project=>[project.rootPath,...(project.folderPaths??[])].filter(Boolean));
const accessible=await Promise.all(paths.map(file=>access(file).then(()=>true,()=>false)));
const manifest=JSON.parse(await readFile(path.join(root,'backups/initial-migration/manifest.json'),'utf8'));
let verifiedFiles=0;
for(const item of manifest.files){if(/\.(sqlite3?|db)$/.test(item.path))continue;const file=/^(adapters\.json|.*\.dpapi)$/.test(item.path)?path.join(root,'config',item.path):path.join(root,item.path);const bytes=await readFile(file);if(createHash('sha256').update(bytes).digest('hex')!==item.sha256)throw Error('Migrated resource hash mismatch');verifiedFiles++;}
for(const item of manifest.speech){const bytes=await readFile(path.join(root,'speech',item.path));if(createHash('sha256').update(bytes).digest('hex')!==item.sha256)throw Error('Migrated speech hash mismatch');verifiedFiles++;}
const report={schemaVersion:profile.schemaVersion,root,databases:results,verifiedResourceFiles:verifiedFiles,workspaceIntegrity:workspace.prepare('PRAGMA integrity_check').get().integrity_check,projectCount:projects.length,projectPathCount:paths.length,accessibleProjectPaths:accessible.filter(Boolean).length,importedOrigins:origins};workspace.close();
await mkdir('tests/.storage-runtime',{recursive:true});await writeFile('tests/.storage-runtime/actual-profile-summary.json',JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));
if(results.some(item=>item.integrity!=='ok'||item.counts.some(table=>!table.contentsMatch))||report.workspaceIntegrity!=='ok')process.exitCode=1;
