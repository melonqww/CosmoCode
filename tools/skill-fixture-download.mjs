import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const transientStatus=status=>status===408||status===429||(status>=500&&status<600);
const transientError=error=>error instanceof TypeError||error?.name==='TimeoutError'||error?.name==='AbortError';
const retryDelay=(attempt,retryAfter)=>{
 const seconds=retryAfter&&Number(retryAfter);
 if(Number.isFinite(seconds)&&seconds>=0)return Math.min(10000,Math.max(1000*2**(attempt-1),seconds*1000));
 return 1000*2**(attempt-1);
};

// Network failures may be temporary, but a missing file or integrity failure is not.
// Keep the pinned revision and SHA-256 authoritative, including on every retry.
export async function fetchPinnedSkillFixture(url,file,label,{fetchImpl=fetch,wait=delay,attempts=4,onRetry=()=>{}}={}){
 for(let attempt=1;attempt<=attempts;attempt++){
  let response,bytes,temporary;
  try{
   response=await fetchImpl(url,{signal:AbortSignal.timeout(30000)});
   if(response.ok)bytes=Buffer.from(await response.arrayBuffer());
  }catch(error){
   if(!transientError(error)||attempt===attempts)throw error;
   temporary=error;
  }
  if(!temporary&&response.ok){
   if(bytes.length!==file.bytes||createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw Error(`Fixture integrity mismatch: ${label}`);
   return bytes;
  }
  if(!temporary){
   if(response.body)await response.body.cancel().catch(()=>{});
   const error=Error(`${response.status}: ${label}`);
   if(!transientStatus(response.status)||attempt===attempts)throw error;
   temporary=error;
  }
  onRetry(temporary,attempt);
  await wait(retryDelay(attempt,response?.headers.get('retry-after')));
 }
 throw Error(`Fixture download exhausted: ${label}`);
}
