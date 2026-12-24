import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const directory=path.resolve('Architecture/validation/agent-access');
await mkdir(directory,{recursive:true});
await build({stdin:{contents:"export * from './src/lib/agentAccess';export * from './src/lib/agent/obsidianTool';",resolveDir:process.cwd()},outfile:path.join(directory,'scope.mjs'),bundle:true,platform:'node',format:'esm',plugins:[{name:'bridge',setup(b){b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:'export const invoke=(...args)=>globalThis.scopeIPC(...args);'}));}}]});
const api=await import(pathToFileURL(path.join(directory,'scope.mjs')).href);
const baseline=api.effectiveAgentAccess();
assert.deepEqual(baseline.access,{obsidian:true,attachments:true,materials:true});
assert.equal(baseline.restricted,false);
const project={agentAccess:{obsidian:false},agentExcludedPaths:['D:/Project/private']};
const chat={agentAccess:{obsidian:true,attachments:false}};
const scope=api.effectiveAgentAccess(project,chat,{agentExcludedVaultPaths:['D:/Vault/hidden.md']});
assert.deepEqual(scope.access,{obsidian:false,attachments:false,materials:true});
assert.equal(scope.restricted,true);
assert(api.isScopeExcluded('d:\\PROJECT\\PRIVATE\\Note.md',scope.excludedPaths));
assert(!api.isScopeExcluded('D:/Project/private-other/Note.md',scope.excludedPaths));
assert.equal(api.restrictionSignature(baseline),'');
assert.notEqual(api.restrictionSignature(scope),api.restrictionSignature(api.effectiveAgentAccess(project,{agentAccess:{attachments:true}})));
console.log('PASS backward-compatible access settings, project deny inheritance, independent toggles and case-aware path boundaries');
const calls=[];
globalThis.scopeIPC=async(command,args)=>{
 calls.push({command,args});
 if(command==='obsidian_search_storage')return {items:[{id:'chat:selected-chat:image:chat/orange.png'}]};
 if(command==='obsidian_attach_storage_material'){if(args.materialId!=='chat:selected-chat:image:chat/orange.png')throw Error('Material unavailable');return {notePath:'note.md',assetPath:'attachments/orange.png'};}
 if(command==='obsidian_agent_vault'){if(args.args.relativePath==='hidden.md')throw Error('Path unavailable');if(args.action==='search')return [{relativePath:'note.md',excerpt:'fixture',startLine:2,endLine:4,relatedPaths:['related.md'],score:99}];return 'safe text';}
 if(command==='obsidian_attach_inline_agent')return {notePath:'note.md',assetPath:'attachments/one.png'};
 throw Error(command);
};
const toolScope={vaultPath:'D:/Vault',storageScope:{chats:[{id:'selected-chat',allowAttachments:false,allowMaterials:true}],selectedChatId:'selected-chat',allowUploads:false,exclusions:[]},exclusions:['D:/Vault/hidden.md']};
await api.executeObsidianTool('obsidian_list_app_materials',{chatId:'foreign-chat',query:'orange'},toolScope);
assert.equal(calls.at(-1).args.scope.selectedChatId,'selected-chat');assert.equal(calls.at(-1).args.scope.chats[0].allowAttachments,false);
await api.executeObsidianTool('obsidian_attach_app_material',{chatId:'foreign',root:'other',materialId:'chat:selected-chat:image:chat/orange.png',notePath:'note.md'},toolScope);
assert.deepEqual(calls.at(-1).args.exclusions,['D:/Vault/hidden.md']);assert.equal(calls.at(-1).args.root,'D:/Vault');assert.equal(calls.at(-1).args.scope.selectedChatId,'selected-chat');
await assert.rejects(()=>api.executeObsidianTool('obsidian_attach_app_material',{materialId:'chat:foreign:image:foreign/secret.png',notePath:'note.md'},toolScope),/unavailable/);
await assert.rejects(()=>api.executeObsidianTool('obsidian_attach_app_material',{materialId:'chat:selected-chat:image:chat/orange.png',notePath:'note.md'},{...toolScope,readOnly:true}),/read-only/);
await assert.rejects(()=>api.executeObsidianTool('obsidian_list_app_materials',{}, {vaultPath:'D:/Vault'}),/Storage is unavailable/);
const found=await api.executeObsidianTool('obsidian_search_notes',{query:'fixture',root:'foreign'},toolScope);assert.deepEqual(found.result.hits,[{relativePath:'note.md',excerpt:'fixture',startLine:2,endLine:4,relatedPaths:['related.md']}]);
await api.executeObsidianTool('obsidian_read_note',{root:'foreign',relativePath:'note.md',startLine:2,endLine:4},toolScope);assert.equal(calls.at(-1).args.args.startLine,2);assert.equal(calls.at(-1).args.args.endLine,4);
assert.equal(calls.at(-1).command,'obsidian_agent_vault');assert.equal(calls.at(-1).args.action,'read');assert.deepEqual(calls.at(-1).args.exclusions,toolScope.exclusions);
await assert.rejects(()=>api.executeObsidianTool('obsidian_read_note',{relativePath:'hidden.md'},toolScope),/unavailable/);
const before=calls.length;
await assert.rejects(()=>api.executeObsidianTool('obsidian_attach_image',{notePath:'note.md',attachmentName:'wrong.png'},{...toolScope,attachments:[{name:'one.png',dataUrl:'fixture'}]}),/exact attachment name/);
await assert.rejects(()=>api.executeObsidianTool('obsidian_attach_image',{notePath:'note.md',attachmentName:'one.png'},{...toolScope,allowAttachments:false,attachments:[{name:'one.png',dataUrl:'fixture'}]}),/disabled/);
assert.equal(calls.length,before);
await api.executeObsidianTool('obsidian_attach_image',{notePath:'note.md',attachmentName:'one.png'},{...toolScope,attachments:[{name:'one.png',dataUrl:'fixture'}]});
assert.equal(calls.at(-1).command,'obsidian_attach_inline_agent');
console.log('PASS Obsidian IPC dispatch pins host scope and categories; denies foreign/unknown material, disabled/ambiguous attachments and planning writes');

const eligible=[
 {id:'ordinary',title:'Ordinary chat',autoEligible:true,allowAttachments:true,allowMaterials:true},
 {id:'project',title:'Private project chat',autoEligible:false,allowAttachments:true,allowMaterials:true},
 {id:'reduced',title:'Reduced ordinary chat',autoEligible:true,allowAttachments:false,allowMaterials:true},
 {id:'denied',title:'Denied ordinary chat',autoEligible:true,allowAttachments:false,allowMaterials:false}
];
const auto=api.storageMaterialScope(eligible,'',[]);
assert.deepEqual(auto.chats.map(chat=>chat.id),['ordinary','reduced']);
assert.equal(auto.allowUploads,true);
assert.equal(auto.chats.find(chat=>chat.id==='reduced').allowAttachments,false);
const selected=api.storageMaterialScope(eligible,'project',[]);
assert.deepEqual(selected.chats.map(chat=>chat.id),['project']);assert.equal(selected.allowUploads,false);
const excluded=api.storageMaterialScope(eligible,'',['D:/Vault/private.md']);
assert.deepEqual(excluded.chats,[]);assert.equal(excluded.allowUploads,false);
assert.notEqual(api.storageScopeSignature(auto),api.storageScopeSignature(api.storageMaterialScope(eligible.filter(chat=>chat.id!=='ordinary'),'',[])));
console.log('PASS automatic Storage scope includes permitted ordinary chats and uploads, never auto-selects a project, and revocation changes context fingerprint');
globalThis.scopeIPC=async(command,args)=>{
 calls.push({command,args});
 if(command==='obsidian_search_storage')return {items:[{id:'chat:ordinary:image:ordinary/orange.png'}]};
 if(command==='obsidian_attach_storage_material'){
  if(args.materialId!=='chat:ordinary:image:ordinary/orange.png')throw Error('Material not found.');
  return {notePath:'note.md',assetPath:'attachments/orange.png'};
 }
 throw Error(command);
};
const storageToolScope={vaultPath:'D:/Vault',storageScope:auto};
await api.executeObsidianTool('obsidian_list_app_materials',{query:'orange',kind:'image',scope:{chats:[{id:'project'}]}},storageToolScope);
assert.equal(calls.at(-1).command,'obsidian_search_storage');assert.deepEqual(calls.at(-1).args.scope,auto);assert.equal(calls.at(-1).args.kind,'image');
await api.executeObsidianTool('obsidian_attach_app_material',{materialId:'chat:ordinary:image:ordinary/orange.png',notePath:'note.md',root:'D:/other'},storageToolScope);
assert.equal(calls.at(-1).args.root,'D:/Vault');assert.deepEqual(calls.at(-1).args.scope,auto);
await assert.rejects(()=>api.executeObsidianTool('obsidian_attach_app_material',{materialId:'chat:project:image:project/secret.png',notePath:'note.md'},storageToolScope),/not found/);
console.log('PASS Storage bridge ignores model-supplied scope/root and uses exact ID with immutable host authorization');
