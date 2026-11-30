import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import path from 'node:path';
const folder=path.resolve('tests/.mcp-runtime/event-fixture');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'sample.txt'),'MCP_EVENT_FIXTURE');
const receipt={id:'filesystem',command:process.execPath,args:[path.resolve('node_modules/@modelcontextprotocol/server-filesystem/dist/index.js')]};
async function withHost(server,check){
 const child=spawn(process.execPath,['tools/local-mcp-host.mjs'],{stdio:['pipe','pipe','pipe'],windowsHide:true});child.stderr.on('data',()=>{});
 const lines=createInterface({input:child.stdout});const iterator=lines[Symbol.asyncIterator]();
 const exit=new Promise(resolve=>child.once('exit',resolve));
 async function request(operation){
  child.stdin.write(JSON.stringify({...operation,server})+'\n');const events=[];
  let timer;try{return await Promise.race([(async()=>{for(;;){const line=await iterator.next();assert.ok(!line.done,'Host closed before result');const message=JSON.parse(line.value);if(message.event)events.push(message.event.phase);else return {...message,events};}})(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('MCP host timeout')),30000);})]);}finally{clearTimeout(timer);}
 }
 try{await check(request);}finally{child.stdin.end();let timer;await Promise.race([exit,new Promise(resolve=>{timer=setTimeout(()=>{child.kill();resolve();},3000);})]);clearTimeout(timer);lines.close();}
}
await withHost({...receipt,id:'event-fixture',catalogId:'filesystem',args:[receipt.args[0],folder],enabled:true,allowedTools:['read_text_file']},async request=>{
 const first=await request({operation:'list'});assert.equal(first.ok,true);assert.deepEqual(first.events,['starting','connected']);assert.ok(first.result.tools.length);
 const second=await request({operation:'call',name:'read_text_file',args:{path:path.join(folder,'sample.txt')}});assert.equal(second.ok,true);assert.deepEqual(second.events,[]);assert.match(JSON.stringify(second.result),/MCP_EVENT_FIXTURE/);
});
console.log('PASS real local MCP emits startup and connection once; reused calls emit no fake startup');
await withHost({id:'missing-fixture',command:path.join(folder,'missing-mcp.exe'),enabled:true,args:[],allowedTools:[]},async request=>{const result=await request({operation:'list'});assert.equal(result.ok,false);assert.deepEqual(result.events,['starting']);});
console.log('PASS failed startup never emits connected');
