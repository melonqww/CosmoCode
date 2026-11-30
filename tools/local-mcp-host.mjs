import {createInterface} from "node:readline";
import {connectLocalMcp} from "./local-mcp.mjs";
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
let session=null,idle=null,closing=false;
async function close(){
 if(closing)return;closing=true;clearTimeout(idle);
 await session?.close();input.close();
}
function waitForNextRequest(){idle=setTimeout(()=>void close().finally(()=>process.exit(0)),60000);}
try{
 for await(const line of input){
  clearTimeout(idle);idle=null;
  if(closing)break;
  try{
   if(line.length>1024*1024)throw Error("Запрос MCP слишком большой.");
   const request=JSON.parse(line);
   if(!session){
    process.stdout.write(JSON.stringify({event:{phase:'starting'}})+'\n');
    session=await connectLocalMcp(request.server);
    process.stdout.write(JSON.stringify({event:{phase:'connected'}})+'\n');
   }
   const result=await session.request(request);
   process.stdout.write(JSON.stringify({ok:true,result})+"\n");
  }catch(error){
   process.stdout.write(JSON.stringify({ok:false,error:String(error?.message??error)})+"\n");
   // No automatic retry: a failed mutation might already have taken effect.
   await close();break;
  }
  waitForNextRequest();
 }
}finally{await close();}
