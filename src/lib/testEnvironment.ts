import {invoke} from "@tauri-apps/api/core";
import type {Chat} from "../types/workspace";
export type TestEnvironmentOwner={chatId:string;projectId:string|null;apiModel:boolean};
export async function removeChatTestEnvironment(chat:Pick<Chat,"id"|"projectId"|"testEnvironmentUsed"|"testEnvironmentId">){
  const owner:TestEnvironmentOwner={chatId:chat.id,projectId:chat.projectId??null,apiModel:false};
  try{const browser=await invoke<{exists:boolean;browserId?:string}>("agent_browser_status",{owner});if(browser.exists&&browser.browserId)await invoke("agent_browser_close",{owner,browserId:browser.browserId});}catch{/* browser sessions are ephemeral; the canceled task or app exit also releases them */}
  let status:{exists:boolean;environmentId?:string};
  try{status=await invoke("test_environment_status",{owner});}
  catch(error){if(chat.testEnvironmentUsed||chat.testEnvironmentId)throw error;return;}
  if(status.exists&&status.environmentId)await invoke("test_environment_delete",{owner,environmentId:status.environmentId});
}
export function shouldWithholdTestEnvironmentHistory(chat:Pick<Chat,"testEnvironmentUsed"|"testEnvironmentId"|"testEnvironmentRevision"|"testEnvironmentProjectId">|null,model:string,projectId:string|null,current?:{exists:boolean;environmentId?:string;revision?:string}|null):boolean{
  if(!chat)return false;
  if(model.startsWith("api:")&&(chat.testEnvironmentUsed||chat.testEnvironmentId))return true;
  if(!chat.testEnvironmentId)return false;
  return !current?.exists||current.environmentId!==chat.testEnvironmentId||!chat.testEnvironmentRevision||current.revision!==chat.testEnvironmentRevision||(chat.testEnvironmentProjectId??null)!==projectId;
}


export function shouldWithholdAgentBrowserHistory(chat:Pick<Chat,"agentBrowserUsed"|"agentBrowserId">|null,model:string,current?:{exists:boolean;browserId?:string}|null):boolean{if(!chat)return false;if(model.startsWith("api:")&&(chat.agentBrowserUsed||chat.agentBrowserId))return true;return Boolean(chat.agentBrowserId&&(!current?.exists||current.browserId!==chat.agentBrowserId));}
