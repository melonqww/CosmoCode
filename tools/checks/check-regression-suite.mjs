import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
const root='tests/.performance-runtime';await mkdir(root,{recursive:true});
const suites=['system-offline','agent-loop','agent-reliability','sidebar','skills','chemistry','storage','catalog:updates','catalog:notices','mcp:events','sounds','questions','plan-progress','task-state','task-completion','tool-recovery','runtime-upgrades','code-search','chat-continuity','prompt-efficiency','runtime-regressions','project-git','token-usage'];
const external=['catalog:updates','skills'];
suites.push('transfers','transfer-contract','obsidian-lifecycle','obsidian-sessions','model-display-names','thinking-badge','model-speeds','transfer-speed','library-preparation','chat-review','message-rail','pdf-read','extension-transfers','free-search');
suites.push('localization');
suites.push('model-compatibility');
suites.push('app-updater');
suites.push('agent-modules','chat-modules','adapter-modules','module-boundaries','platform-modules','chat-hosts','review-fixes','chat-recovery','resource-queue','lifecycle-budget');
suites.push('hybrid-routing');
suites.push('image-transport','image-generation','image-security','provider-credentials');
suites.push('docx');
suites.push('word-layout');
suites.push('word-features');
suites.push('word-edit');
suites.push('presentation-layout');
suites.push('presentation-features');
suites.push('xlsx','xlsx-agent','xlsx-advanced','conversions');
const live=process.argv.includes('--live');
const selected=suites.filter(name=>live?external.includes(name):!external.includes(name));
console.log(JSON.stringify({mode:live?'external-integration':'offline',excluded:live?[]:external,reason:live?undefined:'External package checks require network access and installed MCP fixtures; run --live explicitly.'}));
const scripts=JSON.parse(await (await import('node:fs/promises')).readFile('package.json','utf8')).scripts;
const results=[];let next=0;let reportWrite=Promise.resolve();
function saveReport(){const snapshot=JSON.stringify(results,null,2);reportWrite=reportWrite.then(()=>writeFile(root+(live?'/live-results.json':'/offline-results.json'),snapshot));return reportWrite;}
async function worker(){while(next<selected.length){const name=selected[next++],command=scripts['test:'+name],file=command.slice(5);const start=performance.now();const child=spawn(process.execPath,[file],{windowsHide:true});let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);const code=await new Promise(resolve=>{child.on('error',e=>{output+=String(e);resolve(-1)});child.on('close',resolve)});const item={name,code,milliseconds:Math.round(performance.now()-start),passLines:output.split(/\r?\n/).filter(s=>/^PASS\b/.test(s)).length};results.push(item);await writeFile(root+'/'+name.replaceAll(':','-')+'.log',output);await saveReport();console.log(JSON.stringify(item));}}
await Promise.all([worker(),worker(),worker()]);process.exitCode=results.some(r=>r.code!==0)?1:0;
