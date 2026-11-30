import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";
import {validateArguments} from "./tool-contracts.mjs";
export async function connectLocalMcp(server){
 if(!server?.enabled)throw Error("MCP выключен.");
 const transport=new StdioClientTransport({command:server.command,args:server.args??[],cwd:server.cwd??undefined,env:server.env,stderr:"pipe",maxBufferSize:2*1024*1024});
 transport.stderr?.on("data",()=>{});
 const client=new Client({name:"cosmocode",version:"0.1.0"});
 const close=async()=>{await client.close().catch(()=>{});await transport.close().catch(()=>{});};
 try{await client.connect(transport,{timeout:server.catalogId==='qdrant'?900000:60000});}catch(error){await close();throw error;}
 return {close,async request(input){
  const tools=[];let cursor;const seen=new Set();
  do{
   const page=await client.listTools(cursor?{cursor}:{});
   tools.push(...page.tools);
   if(tools.length>256||JSON.stringify(tools).length>1024*1024)throw Error("Каталог MCP слишком большой.");
   cursor=page.nextCursor;
   if(cursor&&seen.has(cursor))throw Error("MCP повторяет страницу каталога.");
   if(cursor)seen.add(cursor);
  }while(cursor);
  const available=server.catalogId==='blender'?tools.filter(tool=>['get_addon_status','get_scene_info','execute_blender_code'].includes(tool.name)):tools;
  if(input.operation==="list"){
   if(server.catalogId==='blender'&&input.verifyConnection===true){
    const scene=await client.callTool({name:'get_scene_info',arguments:{limit:1}});const text=(scene.content??[]).filter(c=>c.type==='text').map(c=>c.text).join('\n');
    if(scene.isError||/^Error\b/i.test(text)||!text.trim())throw Error('Не удалось прочитать сцену Blender. Откройте Blender, установите addon.py, включите дополнение и запустите MCP Server на порту 9876.');
   }
   return {transport:"stdio",tools:available,checkedAt:new Date().toISOString()};
  }
  if(input.operation!=="call")throw Error("Неизвестная операция MCP.");
  if(!server.allowedTools?.includes(input.name))throw Error("Инструмент MCP не разрешён.");
  const definition=available.find(tool=>tool.name===input.name);
  if(!definition)throw Error("Инструмент отсутствует в актуальном каталоге MCP.");
  const error=validateArguments(definition.inputSchema,input.args??{});
  if(error)throw Error("Некорректные параметры MCP: "+error);
  const result=await client.callTool({name:input.name,arguments:input.args??{}});
  if(server.catalogId==='blender'){
   const text=(result.content??[]).filter(c=>c.type==='text').map(c=>c.text).join('\n');
   if(/^Error\b|^Rejected by safe mode/i.test(text))return {...result,isError:true};
  }
  if(JSON.stringify(result).length>1024*1024)throw Error("Ответ MCP слишком большой; состояние действия нужно проверить перед повтором.");
  return result;
 }};
}
export async function localMcpRequest(input){
 const session=await connectLocalMcp(input.server);
 try{return await session.request(input);}finally{await session.close();}
}
