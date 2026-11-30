import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {safeDevelopmentPath,versionKey} from './development-paths.mjs';
export class ProcessSessions{
 constructor(directory,attach,release){this.directory=directory;this.attach=attach;this.release=release;this.sessions=new Map();this.reservations=0;}
 async scope(input){return JSON.stringify((await Promise.all((input.projectRoots??input.roots).map(root=>safeDevelopmentPath([root],'.')))).map(versionKey).sort());}
 async owned(input){const session=this.sessions.get(input.args.sessionId);if(!session||session.scope!==await this.scope(input))throw Error('Сессия не найдена в этом проекте. После перезапуска приложения создайте новую.');return session;}
 async policyInput(input){
  if(!['start','list'].includes(input.args.action))return {...input,args:{...input.args,path:(await this.owned(input)).cwd}};
  return input;
 }
 record(session,stream,text){
  for(let offset=0;offset<text.length;offset+=4096){const chunk=text.slice(offset,offset+4096);session.events.push({cursor:session.next++,stream,text:chunk});session.size+=Buffer.byteLength(chunk);}
  while(session.size>1024*1024&&session.events.length)session.size-=Buffer.byteLength(session.events.shift().text);
 }
 summary(s){return {sessionId:s.id,command:s.command,cwd:s.cwd,status:s.status,exitCode:s.exitCode,signal:s.signal??null,startedAt:s.startedAt,finishedAt:s.finishedAt??null,timeoutSeconds:s.timeoutSeconds,error:s.error??null};}
 async stop(s,reason='stopped'){
  if(s.releasing)return s.releasing;
  s.releasing=(async()=>{clearTimeout(s.timer);s.requestedStop=reason;await this.release(s.id,s.host);for(const write of s.writes.values())write.reject(Error('Процесс остановлен.'));s.writes.clear();
   let timer;await Promise.race([s.closed,new Promise(resolve=>{timer=setTimeout(resolve,2000);})]);clearTimeout(timer);
   if(!s.finishedAt){s.status=reason;s.exitCode=s.completion?.exitCode??null;s.finishedAt=new Date().toISOString();}
  })();return s.releasing;
 }
 async execute(input,signal){
  const args=input.args,scope=await this.scope(input);
  if(args.action==='list')return {sessions:[...this.sessions.values()].filter(s=>s.scope===scope).map(s=>this.summary(s))};
  if(args.action==='start'){
   if(this.reservations+[...this.sessions.values()].filter(s=>s.status==='running'||s.status==='starting').length>=8)throw Error('Уже работают 8 фоновых команд. Остановите ненужные.');
   this.reservations++;
   try{
   while(this.sessions.size>=32){const old=[...this.sessions.values()].find(s=>s.finishedAt);if(!old)throw Error('Слишком много сессий.');this.sessions.delete(old.id);}
   const cwd=await safeDevelopmentPath(input.roots,args.path??'.');if(!(await stat(cwd)).isDirectory())throw Error('Рабочий путь должен быть папкой.');
   const s={id:randomUUID(),scope,command:args.command,cwd,status:'starting',exitCode:null,startedAt:new Date().toISOString(),timeoutSeconds:args.timeoutSeconds??1800,events:[],size:0,next:0,writes:new Map()};
   s.closed=new Promise(resolve=>{s.resolveClosed=resolve;});
   this.sessions.set(s.id,s);
   s.host=fork(path.join(this.directory,'process-host.mjs'),[],{cwd,windowsHide:true,detached:process.platform!=='win32',silent:true,execArgv:[]});
   const decoder={stdout:new StringDecoder('utf8'),stderr:new StringDecoder('utf8')};
   for(const stream of ['stdout','stderr'])s.host[stream].on('data',chunk=>this.record(s,stream,decoder[stream].write(chunk)));
   s.host.on('error',error=>{s.error=error.message;void this.stop(s,'failed');});
   s.host.on('close',()=>{
    for(const stream of ['stdout','stderr'])this.record(s,stream,decoder[stream].end());
    if(s.completion){s.exitCode=s.completion.exitCode;s.signal=s.completion.signal;s.error=s.completion.error;s.status=s.error?'failed':'exited';}
    else if(s.requestedStop)s.status=s.requestedStop;
    else{s.error??='Хост фоновой команды завершился неожиданно.';s.status='failed';}
    s.finishedAt=new Date().toISOString();s.resolveClosed();
   });
   s.host.on('message',message=>{
    if(message.writeId){const pending=s.writes.get(message.writeId);s.writes.delete(message.writeId);if(message.error)pending?.reject(Error(message.error));else pending?.resolve();return;}
    if('exitCode'in message){s.completion=message;void this.stop(s,message.error?'failed':'exited');}
   });
   try{
    await this.attach(s.id,s.host.pid);
    if(signal?.aborted||!s.host.connected||s.status==='failed')throw Error('Запуск остановлен.');
    s.status='running';s.host.send({action:'run',command:s.command,cwd});
    s.timer=setTimeout(()=>void this.stop(s,'timed_out'),s.timeoutSeconds*1000);s.timer.unref();
    return {...this.summary(s),nextCursor:0,note:'Команда запущена, результат ещё неизвестен. Используйте poll. Изменения фонового процесса не входят в файловый checkpoint.'};
   }catch(error){s.error=error.message;await this.stop(s,'failed');throw error;}
   }finally{this.reservations--;}
  }
  const s=await this.owned(input);
  if(args.action==='stop'){await this.stop(s);return this.summary(s);}
  if(args.action==='write'){
   if(s.status!=='running')throw Error('Процесс уже завершён.');
   const writeId=randomUUID();await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{s.writes.delete(writeId);reject(Error('Истекло ожидание записи stdin.'));},5000);
    s.writes.set(writeId,{resolve:()=>{clearTimeout(timer);resolve();},reject:error=>{clearTimeout(timer);reject(error);}});
    s.host.send({action:'write',data:args.data??'',end:args.end===true,writeId},error=>{if(error){const pending=s.writes.get(writeId);s.writes.delete(writeId);pending?.reject(error);}});
   });return {...this.summary(s),stdinWritten:true};
  }
  const cursor=args.cursor??0,first=s.events[0]?.cursor??s.next;
  if(cursor>s.next)throw Error('Курсор лога находится после конца вывода.');
  const events=s.events.filter(e=>e.cursor>=cursor).slice(0,args.maxEvents??4);
  return {...this.summary(s),events,nextCursor:events.length?events.at(-1).cursor+1:Math.max(first,cursor),outputTruncated:cursor<first,hasMore:events.length>0&&events.at(-1).cursor+1<s.next};
 }
 async close(){await Promise.all([...this.sessions.values()].map(s=>this.stop(s)));}
}
