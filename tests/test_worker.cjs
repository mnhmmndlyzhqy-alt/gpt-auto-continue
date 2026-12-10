const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const C=require(root+'/completion-state.js'),S=require(root+'/stage-engine.js'),G=require(root+'/goal-engine.js');
let count=0;function test(name,fn){return Promise.resolve().then(fn).then(()=>{++count;console.log('PASS',name)});}
const job={id:'j',mode:'response',completed:0,expectedUserKey:'u:1',lastHandledUserKey:null,lastHandledKey:null};
const sample={key:'a:1',latestUserKey:'u:1',assistantIsLast:true,text:'done',fingerprint:'abc',isGenerating:false,finalActions:true,idleComposer:true,generationReason:'final-actions'};
const state=(p,s,t,composer=true)=>C.evaluate(p,job,{...sample,...s},t,composer);
function event(){return {listeners:[],addListener(f){this.listeners.push(f)},fire(...a){for(const f of this.listeners)f(...a)}}}
function storage(values){return {async get(key){if(key==null)return structuredClone(values);const keys=Array.isArray(key)?key:[key];return Object.fromEntries(keys.filter(k=>k in values).map(k=>[k,structuredClone(values[k])]));},async set(x){Object.assign(values,structuredClone(x))},async remove(keys){for(const k of [].concat(keys))delete values[k]}}}
const local={},session={},tabs=new Map();let worker;
function boot(sessionData){
 const chrome={storage:{local:storage(local),session:storage(sessionData)},runtime:{onMessage:event(),onStartup:event(),onInstalled:event()},tabs:{onActivated:event(),onUpdated:event(),onRemoved:event(),async get(id){if(!tabs.has(id))throw Error('no tab');return structuredClone(tabs.get(id))},async query(){return [...tabs.values()].map(x=>structuredClone(x))},async update(id,changes){Object.assign(tabs.get(id),changes);return tabs.get(id)}},windows:{onRemoved:event()},alarms:{onAlarm:event(),async get(){return {periodInMinutes:.5}},async create(){}},action:{async setBadgeText(){},async setBadgeBackgroundColor(){},async setTitle(){}}};
 const ctx=vm.createContext({chrome,URL,console,crypto:require('node:crypto').webcrypto,structuredClone,TextEncoder,TextDecoder,setTimeout,clearTimeout,atob,btoa,Blob});
 ctx.importScripts=(...files)=>files.forEach(f=>vm.runInContext(fs.readFileSync(path.join(root,f),'utf8'),ctx,{filename:f}));
 vm.runInContext(fs.readFileSync(root+'/background.js','utf8'),ctx,{filename:'background.js'});
 const command=(msg,sender={})=>new Promise(r=>chrome.runtime.onMessage.listeners[0](msg,sender,r));
 return {chrome,ctx,command};
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));async function until(fn){for(let i=0;i<100;i++){let x=await fn();if(x)return x;await wait(15)}throw Error('timeout')}
function newJob(id,tabId,status='watching'){return {id,tabId,chatUrl:`https://chatgpt.com/c/${id}`,status,completed:1,total:5,mode:'response',updatedAt:Date.now(),night:{enabled:false},events:[],expectedUserKey:'u:1',queuedFromKey:status==='scheduled'?'a:1':null,dueAt:status==='scheduled'?Date.now()+3000:null}}
function putTab(j){tabs.set(j.tabId,{id:j.tabId,url:j.chatUrl,autoDiscardable:true,status:'complete'})}
(async()=>{
 await test('matching final actions and idle composer: 650ms stability',()=>{const a=state(null,{},1000);assert.equal(a.code,'settling');assert.equal(state(a.state,{},1649).ready,false);assert.equal(state(a.state,{},1650).ready,true)});
 await test('one completion signal retains the slower path',()=>{const x={finalActions:false};const a=state(null,x,1000);assert.equal(state(a.state,x,3799).ready,false);assert.equal(state(a.state,x,3800).ready,true)});
 await test('cosmetic final-actions / idle reason changes do not reset',()=>{const a=state(null,{},1000);const b=state(a.state,{generationReason:'idle-composer',finalActions:false},2500);assert.equal(b.settledAt,1000);assert.equal(state(b.state,{},3800).ready,true)});
 await test('stale streaming attributes require 5 seconds',()=>{const x={generationReason:'stale-stream-final-idle'};const a=state(null,x,1000);assert.equal(state(a.state,x,5999).ready,false);assert.equal(state(a.state,x,6000).ready,true)});
 await test('no completion indicators requires conservative fallback',()=>{const x={finalActions:false,idleComposer:false,generationReason:'no-stream-signal'};const a=state(null,x,1000);assert.equal(state(a.state,x,6999).ready,false);assert.equal(state(a.state,x,7000).ready,true)});
 await test('streaming resets settled window',()=>{const a=state(null,{},1000);const b=state(a.state,{isGenerating:true},5000);assert.equal(b.ready,false);const c=state(b.state,{},8000);assert.equal(c.ready,false);assert.equal(c.settledAt,8000)});
 await test('content change resets settled window',()=>{const a=state(null,{},1000);assert.equal(state(a.state,{fingerprint:'changed'},9000).ready,false)});
 await test('no composer, no user, mismatched user and missing response rejected',()=>{assert.equal(state(null,{},1000,false).code,'no-composer');assert.equal(state(null,{latestUserKey:''},1000).code,'no-user');assert.equal(state(null,{latestUserKey:'u:2'},1000).code,'identity-mismatch');assert.equal(state(null,{assistantIsLast:false},1000).code,'waiting-answer');assert.equal(state(null,{text:'',fingerprint:''},1000).code,'empty-answer')});
 await test('already counted reply remains blocked',()=>{assert.equal(C.identity({...job,lastHandledUserKey:'u:1'},sample),'already-handled')});
 await test('unnumbered normal response counted, strict mode not loosened',()=>{assert.equal(S.analyze({text:'All requested changes are ready.',mode:'response',total:5,completed:0}).advanceTo,1);assert.equal(S.analyze({text:'All requested changes are ready.',mode:'smart',total:5,completed:0}).decision,'hold')});
 await test('continuation cue not a user blocker',()=>{for(const text of ['כדי להמשיך, שלח ״המשך״.','אנא שלח "המשך".','Please type "continue".'])assert.equal(S.responseNeedsUser(text),false,text)});
 await test('real upload, approval and rate limits still block',()=>{for(const text of ['כדי להמשיך, שלח את הקובץ.','כדי להמשיך, שלח את הקובץ וכתוב המשך.','נדרש אישורך','Please upload the project','rate limit exceeded','הגעת למגבלת השימוש'])assert.equal(S.responseNeedsUser(text),true,text)});
 worker=boot(session);await worker.command({command:'GET_ALL_JOBS'});
 const a=newJob('a',1,'scheduled'),b=newJob('b',2,'paused'),c=newJob('c',3,'watching');[a,b,c].forEach(putTab);for(const j of [a,b,c])await worker.ctx.GACJobStore.save(j);
 await test('ordinary service worker restart keeps current browser session',async()=>{worker=boot(session);const r=await worker.command({command:'GET_ALL_JOBS'});assert.equal(r.jobs.length,3)});
 await test('tab closure removes queued tracker and preserves others',async()=>{tabs.delete(1);worker.chrome.tabs.onRemoved.fire(1,{isWindowClosing:false});await until(async()=>!(await worker.ctx.GACJobStore.byId('a')));const r=await worker.ctx.GACJobStore.reportByUrl(a.chatUrl);assert.equal(r.status,'stopped');assert.equal(r.completed,1);assert.equal(r.dueAt,null);assert.equal((await worker.command({command:'GET_ALL_JOBS'})).jobs.length,2);assert.equal((await worker.command({command:'GET_JOB',tabId:1})).job,null)});
 await test('paused tab closure is STOP not orphan',async()=>{tabs.delete(2);worker.chrome.tabs.onRemoved.fire(2,{isWindowClosing:true});await until(async()=>!(await worker.ctx.GACJobStore.byId('b')));assert.equal((await worker.ctx.GACJobStore.reportByUrl(b.chatUrl)).status,'stopped')});
 await test('send in flight archived uncertain and never retry',async()=>{const d={...newJob('d',4,'sending'),token:'token',sendingKind:'continue',sendIntent:{token:'token',kind:'continue'}};putTab(d);await worker.ctx.GACJobStore.save(d);tabs.delete(4);worker.chrome.tabs.onRemoved.fire(4,{});await until(async()=>!(await worker.ctx.GACJobStore.byId('d')));const r=await worker.ctx.GACJobStore.reportByUrl(d.chatUrl);assert.equal(r.status,'stopped');assert.equal(r.sendHistory[0].result,'uncertain');assert.equal(r.token,null);const z=await worker.command({command:'ACQUIRE_SEND',jobId:'d'},{tab:{id:4,url:d.chatUrl}});assert.equal(z.ok,false)});
 await test('window closure fallback prunes missed onRemoved',async()=>{tabs.delete(3);worker.chrome.windows.onRemoved.fire(1);await until(async()=>!(await worker.ctx.GACJobStore.byId('c')));assert.equal((await worker.command({command:'GET_ALL_JOBS'})).jobs.length,0)});
 const stale=newJob('stale',5,'scheduled');putTab(stale);await worker.ctx.GACJobStore.save(stale);
 await test('fresh browser session clears even a restored tab before any command',async()=>{worker=boot({});const r=await worker.command({command:'GET_JOB',tabId:5,url:stale.chatUrl});assert.equal(r.job,null);assert.equal((await worker.ctx.GACJobStore.reportByUrl(stale.chatUrl)).status,'stopped');const z=await worker.command({command:'ACQUIRE_SEND',jobId:'stale'},{tab:{id:5,url:stale.chatUrl}});assert.equal(z.ok,false)});
 // V10.19 actual worker command integration with simulated Chrome APIs.
 const M=require(root+'/manual-turn-state.js');
 const u0='user:old',u1='user:note',u2='user:note2',a0='assistant:old',a1='assistant:new';
 const rows=(...keys)=>keys.map(key=>({role:key.split(':')[0],key}));
 const mk=(id,tabId,status='watching',extra={})=>({...newJob(id,tabId,status),expectedUserKey:u0,
   delayMs:3000,lastHandledUserKey:u0,lastHandledKey:a0,lastHandledFingerprint:'old-fp',
   ...(status==='scheduled'?{queuedFromKey:a0,queuedFingerprint:'old-fp',scheduledUserKey:u0,dueAt:Date.now()-1000,
   stageCycle:{stage:1,assistantKey:a0,phase:'queued',sentAt:null}}:{}),...extra});
 const persist=async j=>{putTab(j);await worker.ctx.GACJobStore.save(j);return j};
 const ask=(j,msg,sender={tab:{id:j.tabId,url:j.chatUrl}})=>worker.command({jobId:j.id,...msg},sender);
 const adopt=(j,seq=rows(u0,a0,u1))=>ask(j,{command:'ADOPT_MANUAL_TURN',proof:M.proof(j,seq,null)});
 const finish=(j,key=a1,user=u1,fp='new-fp')=>ask(j,{command:'STAGE_FINISHED',key,latestUserKey:user,fingerprint:fp,
   assistantIsLast:true,completedBefore:j.completed,mode:'response',responseText:'All requested changes are ready.',
   responseSettledAt:Date.now()-3000,report:{decision:j.completed+1===j.total?'done':'complete',advanceTo:j.completed+1,source:'response',confidence:0.9}});
 await test('ordered manual user turn is independent of its text',()=>{const j=mk('p',30);const p=M.proof(j,rows(u0,a0,u1),null);assert.equal(p.kind,'ordered-user-turns');assert.equal(p.newKey,u1)});
 await test('old/reordered/missing user IDs do not create a false manual turn',()=>{const j=mk('p',30,'watching',{lastHandledUserKey:'user:before',expectedUserKey:u0});assert.equal(M.proof(j,rows(u1,u0),null),null);assert.equal(M.proof(j,rows(a0,u1),null),null);assert.equal(M.proof(j,rows('user:before'),null),null)});
 await test('trusted submit can prove new turn when earlier DOM was virtualized',()=>{const j=mk('p',30);const g={jobId:j.id,chatUrl:j.chatUrl,previousKey:u0,completed:1,at:1000};assert.equal(M.proof(j,rows(u1),g,1500).kind,'trusted-submit');assert.equal(M.proof(j,rows(u1),g,122000),null);assert.equal(M.proof(j,rows(u1),{...g,jobId:'other'},1500),null)});
 await test('manual message while watching preserves progress and stays active',async()=>{const j=await persist(mk('manual-watch',31));const r=await adopt(j);assert.equal(r.adopted,true);assert.equal(r.job.status,'watching');assert.equal(r.job.completed,1);assert.equal(r.job.expectedUserKey,u1);assert.equal(r.job.lastHandledKey,a0);assert.equal(r.job.dueAt,null)});
 await test('manual message during countdown cancels stale continuation without changing count',async()=>{const j=await persist(mk('manual-queue',32,'scheduled'));const r=await adopt(j);assert.equal(r.adopted,true);assert.equal(r.job.status,'watching');assert.equal(r.job.completed,1);assert.equal(r.job.queuedFromKey,null);assert.equal(r.job.dueAt,null);assert.equal(r.job.stageCycle.phase,'manual-superseded');assert.equal((await ask(j,{command:'ACQUIRE_SEND',currentUserKey:u0})).ready,false)});
 await test('full answer to manual note counts exactly once in response mode; next continuation queues',async()=>{const j=await persist(mk('manual-reply',33,'scheduled'));const a=await adopt(j);assert.equal(a.adopted,true);const b=await finish(a.job);assert.equal(b.job.completed,2);assert.equal(b.job.status,'scheduled');assert.equal(b.job.scheduledUserKey,u1);assert.equal(b.job.queuedFromKey,a1);assert.equal((await finish(a.job)).ignored,true);assert.equal((await worker.ctx.GACJobStore.byId(j.id)).completed,2)});
 await test('multiple consecutive user messages never increment the counter before a reply',async()=>{const j=await persist(mk('manual-many',34));const a=await adopt(j);const b=await adopt(a.job,rows(u0,a0,u1,u2));assert.equal(b.adopted,true);assert.equal(b.job.expectedUserKey,u2);assert.equal(b.job.completed,1);assert.equal(b.job.manualTurnCount,2);const r=await finish(b.job,a1,u2);assert.equal(r.job.completed,2)});
 await test('legacy identity pause resumes only after a verified newer user message',async()=>{const j=await persist(mk('legacy',35,'paused',{pauseKind:'monitor',pausedFrom:'watching',reason:'זוהתה הודעה ידנית או שינוי מזהה שלא ניתן לאמת. לא תישלח הודעה כפולה.'}));const r=await adopt(j);assert.equal(r.adopted,true);assert.equal(r.job.pauseKind,null);assert.equal(r.job.status,'watching')});
 await test('explicit user pause, done, and uncertain send never auto-resume',async()=>{for(const [i,status,extra] of [[36,'paused',{pauseKind:'user',reason:'זוהתה הודעה ידנית'}],[37,'done',{completed:5}],[38,'error',{pauseKind:'uncertain-send'}],[39,'sending',{token:'t',sendingKind:'continue'}],[40,'watching',{sendIntent:{token:'unknown',receipt:null}}]]){const j=await persist(mk('blocked-'+i,i,status,extra));const r=await ask(j,{command:'ADOPT_MANUAL_TURN',proof:{previousKey:u0,newKey:u1,completedBefore:j.completed,kind:'ordered-user-turns'}});assert.equal(r.adopted,false);assert.equal(r.job.status,status)}});
 await test('different tab and navigation cannot change tracker identity',async()=>{const j=await persist(mk('isolation',41));const proof=M.proof(j,rows(u0,a0,u1),null);let r=await ask(j,{command:'ADOPT_MANUAL_TURN',proof},{tab:{id:99,url:j.chatUrl}});assert.notEqual(r.adopted,true);tabs.get(j.tabId).url='https://chatgpt.com/c/wrong';r=await ask(j,{command:'ADOPT_MANUAL_TURN',proof});assert.equal(r.adopted,false);assert.equal((await worker.ctx.GACJobStore.byId(j.id)).expectedUserKey,u0);tabs.get(j.tabId).url=j.chatUrl});
 await test('worker rejects stale completion and stale PAUSE without disabling current tracker',async()=>{const j=await persist(mk('stale-turn',42));const a=await adopt(j);const r=await finish(a.job,a1,u0);assert.equal(r.ignored,true);assert.equal(r.job.status,'watching');const z=await ask(j,{command:'PAUSE',expectedUserKey:u0,reason:'stale callback'});assert.equal(z.ignored,true);assert.equal(z.job.expectedUserKey,u1)});
 await test('worker rejects stale acquisition without a permanent pause',async()=>{const j=await persist(mk('acquire-race',43,'scheduled'));const r=await ask(j,{command:'ACQUIRE_SEND',currentUserKey:u1});assert.equal(r.ready,false);assert.equal(r.job.status,'scheduled');assert.equal(r.job.token,undefined);assert.equal((await adopt(j)).job.status,'watching')});
 await test('verified pre-click cancellation can be superseded, never counted as a send',async()=>{const j=await persist(mk('preclick',44,'scheduled'));const token=await ask(j,{command:'ACQUIRE_SEND',currentUserKey:u0});assert.equal(token.ready,true);const cancelled=await ask(j,{command:'SEND_RESULT',token:token.token,success:false,notClicked:true,reason:'user intervened'});assert.equal(cancelled.cancelled,true);assert.equal(cancelled.job.sendHistory[0].result,'cancelled-before-click');assert.equal(cancelled.job.token,null);assert.equal((await adopt(cancelled.job)).job.status,'watching')});
 await test('post-click failure remains uncertain and cannot be retried or resumed',async()=>{const j=await persist(mk('postclick',45,'scheduled'));const token=await ask(j,{command:'ACQUIRE_SEND',currentUserKey:u0});assert.equal(token.ready,true);const r=await ask(j,{command:'SEND_RESULT',token:token.token,success:false,reason:'no verified receipt'});assert.equal(r.job.status,'error');assert.equal(r.job.sendHistory[0].result,'uncertain');assert.equal((await adopt(r.job)).adopted,false)});
 await test('pending draft does not pause even after a long countdown',async()=>{const j=await persist(mk('draft',46,'scheduled',{dueAt:Date.now()-500000,schedulerHealth:{code:'draft',stage:1,since:Date.now()-500000,at:Date.now()-20000,background:false}}));const r=await ask(j,{command:'SCHEDULED_HEALTH',stage:1,code:'draft',detail:'User is typing'});assert.equal(r.job.status,'scheduled');assert.equal(r.job.dueAt,j.dueAt)});
 await test('checkpoint not yet sent is safely deferred to a later verified boundary',async()=>{const j=await persist(mk('checkpoint',47,'checkpoint_scheduled',{queuedFromKey:a0,queuedFingerprint:'old-fp',scheduledUserKey:u0,dueAt:Date.now()-1000,stageCycle:{stage:1,phase:'checkpoint_queued',sentAt:null},night:{enabled:true,events:[],forceAtNext:false}}));const r=await adopt(j);assert.equal(r.job.status,'watching');assert.equal(r.job.night.forceAtNext,true);assert.equal(r.job.queuedFromKey,null)});
 await test('changed response under reused assistant ID is allowed only for new verified user',()=>{const j=mk('p',30,'watching',{expectedUserKey:u1,manualUserKey:u1});assert.equal(C.identity(j,{...sample,key:a0,latestUserKey:u1,fingerprint:'old-fp'}),'reused-key');assert.equal(C.identity(j,{...sample,key:a0,latestUserKey:u1,fingerprint:'changed'}),'new');assert.equal(C.identity({...j,lastHandledUserKey:u1},{...sample,key:a0,latestUserKey:u1,fingerprint:'changed'}),'already-handled')});
 await test('manual turn re-render preserves identity and queued counter only with text and anchor proof',async()=>{const j=await persist(mk('manual-rekey',48,'scheduled'));const a=await ask(j,{command:'ADOPT_MANUAL_TURN',proof:{...M.proof(j,rows(u0,a0,u1),null),textHash:'hash1',anchorKey:a0}});assert.equal(a.adopted,true);const b=await finish(a.job);const q={previousKey:u1,newKey:'user:note-rekey',previousKeyStillVisible:false,completedBefore:2,textHash:'hash1',anchorKey:a0};let r=await ask(j,{command:'REKEY_MANUAL_TURN',proof:{...q,textHash:'wrong'}});assert.equal(r.rekeyed,false);r=await ask(j,{command:'REKEY_MANUAL_TURN',proof:q});assert.equal(r.rekeyed,true);assert.equal(r.job.status,'scheduled');assert.equal(r.job.completed,2);assert.equal(r.job.scheduledUserKey,q.newKey);assert.equal(r.job.lastHandledUserKey,q.newKey);assert.equal(r.job.manualTurnCount,1)});
 await test('trusted mode ignores mismatching numbers and claims of whole project completion',()=>{for(const text of ['Stage 999 of 1000 completed','כל 80 השלבים הושלמו','A brief answer without stage numbers.']){const a=S.analyze({text,total:80,completed:9,mode:'response',trustedCount:true});assert.equal(a.advanceTo,10);assert.equal(a.source,'response');assert.equal(a.decision,'complete')}});
 await test('trusted mode still blocks a real required action or quota and stops exactly at cap',()=>{assert.equal(S.analyze({text:'rate limit exceeded',total:8,completed:2,trustedCount:true}).decision,'hold');assert.equal(S.analyze({text:'Please upload the project',total:8,completed:2,trustedCount:true}).decision,'hold');const a=S.analyze({text:'Done',total:8,completed:7,trustedCount:true});assert.equal(a.decision,'done');assert.equal(a.advanceTo,8)});
 await test('remaining progress supports Hebrew and English',()=>{assert.deepEqual(S.remainingFromTurns([{role:'assistant',text:'נשארו 17 שלבים מתוך 80'}]),{remaining:17,total:80,index:0});assert.deepEqual(S.remainingFromTurns([{role:'user',text:'12 tasks remaining'},{role:'assistant',text:'7 steps remaining'}]),{remaining:7,total:null,index:1});assert.equal(S.remainingFromTurns([{role:'assistant',text:'נשארו 8 שלבים'}],true),null)});
 await test('manual START trusts numbers even when history reports another stage',async()=>{const j=mk('trusted-start',70);putTab(j);const snapshot={chatUrl:j.chatUrl,key:a0,fingerprint:'old-fp',latestUserKey:u0,hasComposer:true,hasAssistant:true,assistantIsLast:true,isGenerating:false,suggestedTotal:999,suggestedCompleted:100,stageState:'completed',stageConfidence:1};const data={tabId:j.tabId,url:j.chatUrl,total:8,completed:2,mode:'smart',trustedCount:true,delaySec:3,includeLast:true,autoTotalDiscovery:true,snapshot};const r=await worker.command({command:'START',tabId:j.tabId,url:j.chatUrl,data});assert.equal(r.ok,true,r.error);assert.equal(r.job.completed,2);assert.equal(r.job.total,8);assert.equal(r.job.mode,'response');assert.equal(r.job.trustedCount,true);assert.equal(r.job.autoTotalDiscovery,false);assert.equal(r.job.status,'scheduled');assert.equal(r.job.manualTransfer.kickoffQueued,true);const z=await ask(r.job,{command:'AUTO_ADOPT_TOTAL',total:999,source:'assistant',evidenceVerified:true});assert.equal(z.adopted,false);assert.equal(z.job.total,8);});
 await test('manual START refuses visible platform warning',async()=>{const j=mk('warning-start',71);putTab(j);const data={tabId:j.tabId,url:j.chatUrl,total:8,completed:2,mode:'response',trustedCount:true,delaySec:3,includeLast:true,snapshot:{chatUrl:j.chatUrl,latestUserKey:u0,platformWarning:true,hasComposer:true}};const r=await worker.command({command:'START',tabId:j.tabId,url:j.chatUrl,data});assert.equal(r.ok,false);assert.equal(await worker.ctx.GACJobStore.byTab(j.tabId),null)});
 await test('worker refuses automatic plan changes on locked manual count and does not jump to end',async()=>{const j=await persist(mk('trusted-run',72,'watching',{trustedCount:true,autoTotalDiscovery:true,completed:3,total:8,expectedUserKey:u1}));const z=await ask(j,{command:'FOLLOWUP_PLAN',origin:'auto',latestUserKey:u2,userText:'Add 100 stages'});assert.equal(z.ignored,true);assert.equal(z.job.total,8);const text='All 8 stages completed.';const report={decision:'done',advanceTo:8,source:'all-done',confidence:.97};const r=await ask(j,{command:'STAGE_FINISHED',mode:'response',completedBefore:3,key:a1,latestUserKey:u1,fingerprint:'new',assistantIsLast:true,responseText:text,report});assert.equal(r.ok,false);const q=await ask(j,{command:'STAGE_FINISHED',mode:'response',completedBefore:3,key:a1,latestUserKey:u1,fingerprint:'new',assistantIsLast:true,responseText:text,report:{decision:'complete',advanceTo:4,source:'response',confidence:.45}});assert.equal(q.ok,true,q.error);assert.equal(q.job.completed,4);assert.equal(q.job.status,'scheduled');});
 await test('manual sync while model generates preserves exact count and awaits current answer',async()=>{const j=await persist(mk('trusted-sync',73,'watching',{completed:2,total:7}));const r=await worker.command({command:'MANUAL_SYNC',jobId:j.id,tabId:j.tabId,url:j.chatUrl,data:{total:90,completed:56,trustedCount:true,userConfirmed:true,kickoff:true,snapshot:{chatUrl:j.chatUrl,hasComposer:true,isGenerating:true,assistantIsLast:true,key:a1,fingerprint:'partial',latestUserKey:u1,stageConfidence:1,suggestedCompleted:200}}});assert.equal(r.ok,true,r.error);assert.equal(r.job.total,90);assert.equal(r.job.completed,56);assert.equal(r.job.trustedCount,true);assert.equal(r.job.status,'watching');assert.equal(r.job.lastHandledUserKey,null);assert.equal(r.job.expectedUserKey,u1);});
 await test('platform warning pause cannot auto-resume on a manual message',async()=>{const j=await persist(mk('platform-pause',74,'paused',{trustedCount:true,pauseKind:'monitor',pausedFrom:'watching',reason:'זוהתה אזהרת מערכת, שגיאת שירות או מגבלת שימוש ב-ChatGPT.'}));const z=await ask(j,{command:'ADOPT_MANUAL_TURN',proof:{previousKey:u0,newKey:u1,completedBefore:j.completed,kind:'ordered-user-turns'}});assert.equal(z.adopted,false);assert.equal(z.job.status,'paused');});
 const full='You’ve reached the maximum length for this conversation';
 const file={name:'latest.pdf',href:'https://files.oaiusercontent.com/latest.pdf'};
 const staged=new Map();
 worker.ctx.staged=staged;
 vm.runInContext(`GACVault.info=async id=>staged.get(id);
   GACVault.downloadRecoveryFile=async(id,name,url)=>{
     if(url.includes('expired'))throw Error('expired');
     const meta={status:'complete',name,size:221,type:'application/pdf',count:1};
     staged.set(id,meta);return meta;
   };`,worker.ctx);
 const recover=(j,overrides={})=>ask(j,{command:'RECOVER_FULL_CHAT',alert:full,latestUserKey:j.expectedUserKey,
   file,context:'[User] Build a report.\n[ChatGPT] Completed the first section.',...overrides});
 await test('full conversation transfers the latest file, source context, and exact stage without night mode',async()=>{
   const j=await persist(mk('full-chat',90,'watching',{night:{enabled:false}}));
   const started=await recover(j);
   assert.equal(started.job.status,'archive_staging');assert.equal(started.job.completed,1);
   assert.equal((await recover(j)).ignored,true);
   const saved=await ask(j,{command:'SAVE_RECOVERY_FILE',transferId:started.job.checkpoint.transferId});
   assert.equal(saved.job.status,'handoff_ready');assert.equal(saved.job.checkpoint.fileSize,221);
   assert.equal((await ask(j,{command:'OPEN_NEW_CHAT',latestUserKey:'user:other'})).ok,false);
   const opened=await ask(j,{command:'OPEN_NEW_CHAT',latestUserKey:j.expectedUserKey});
   assert.equal(opened.job.status,'handoff_navigating');assert.equal(tabs.get(j.tabId).url,'https://chatgpt.com/');
   const incoming={tab:{...tabs.get(j.tabId)},url:'https://chatgpt.com/'};
   const authorized=await ask(j,{command:'ACQUIRE_HANDOFF'},incoming);
   assert.equal(authorized.ready,true);assert.match(authorized.prompt,/latest\.pdf/);
   assert.ok(authorized.prompt.includes(j.chatUrl));assert.match(authorized.prompt,/Completed the first section/);
   assert.match(authorized.prompt,/\[\[STAGE_DONE:2\]\]/);
   assert.equal((await ask(j,{command:'ACQUIRE_HANDOFF'},incoming)).ready,false);
   const chatUrl='https://chatgpt.com/c/after-recovery';
   tabs.get(j.tabId).url=chatUrl;
   const userKey='user:resumed';
   const receipt=await ask(j,{command:'HANDOFF_UPLOAD_RESULT',token:authorized.token,success:true,chatUrl,userKey},incoming);
   assert.equal(receipt.job.status,'watching');assert.equal(receipt.job.chatUrl,chatUrl);
   assert.equal(receipt.job.completed,1);assert.equal(receipt.job.expectedUserKey,userKey);
   assert.equal(receipt.job.checkpoint.text,undefined);
   assert.equal((await recover(receipt.job)).job.status,'paused');
 });
 await test('quota and network errors cannot trigger a new chat',async()=>{
   const j=await persist(mk('quota',91));
   for(const alert of ['You reached your usage limit','Something went wrong','Too many requests'])
     assert.equal((await recover(j,{alert})).ignored,true);
   assert.equal(tabs.get(j.tabId).url,j.chatUrl);
 });
 await test('context recovery pauses with missing files, existing drafts, or a disabled setting',async()=>{
   for(const [id,overrides,night] of [[92,{file:null},{}],[93,{hasDraft:true},{}],[94,{},{recoverFullChat:false}]]){
     const j=await persist(mk('blocked-recovery-'+id,id,'watching',{night}));
     const r=await recover(j,overrides);
     assert.equal(r.job.status,'paused');assert.equal(r.job.completed,j.completed);assert.equal(tabs.get(j.tabId).url,j.chatUrl);
   }
 });
 await test('expired link prevents navigation and preserves the counter',async()=>{
   const j=await persist(mk('expired-file',95));
   const r=await recover(j,{file:{...file,href:'https://files.oaiusercontent.com/expired.pdf'}});
   const saved=await ask(j,{command:'SAVE_RECOVERY_FILE',transferId:r.job.checkpoint.transferId});
   assert.equal(saved.job.status,'paused');assert.equal(saved.job.completed,1);assert.equal(tabs.get(j.tabId).url,j.chatUrl);
 });
 await test('sandbox download is accepted only from the matching source conversation and file name',async()=>{
   const j=await persist(mk('sandbox-file',96));
   const r=await recover(j,{file:{...file,href:'sandbox:/mnt/data/latest.pdf'}});
   assert.equal(r.clickDownload,undefined);
   assert.equal(r.job.status,'paused');
   const other=await persist(mk('real-sandbox-file',97));
   const item={referrer:'https://chatgpt.com/c/unrelated',filename:'C:/Downloads/latest.pdf',state:'complete',danger:'safe',finalUrl:file.href};
   worker.chrome.downloads={search:async()=>[item]};
   const start=await recover(other,{file:{...file,href:'sandbox:/mnt/data/latest.pdf'}});
   assert.equal(start.clickDownload,true);
   const msg={command:'SAVE_RECOVERY_FILE',transferId:start.job.checkpoint.transferId};
   assert.equal((await ask(other,msg)).pending,true);
   item.referrer=other.chatUrl;
   assert.equal((await ask(other,msg)).job.status,'handoff_ready');
 });
 await test('explicit English and Hebrew targets identify the target rather than the measured number',()=>{
   for(const text of ['יעד של 60 FPS לא מושג','יעד של 60 פריימים לשנייה עדיין לא הושג','The 60 FPS target has not been achieved.',
     'Measured 43 FPS, but the target of 60 FPS was not met.'])assert.equal(G.find(text)?.key,'FPS:60',text);
   assert.equal(G.find('The latency budget of 16 ms was not met.').key,'ms:16');
   assert.equal(G.find('Build: failed').key,'build');
   assert.equal(G.find('- Tests: 3 failed').key,'tests');
   for(const text of ['If the 60 FPS target is not met, optimize.', '> The 60 FPS target was not met',
     '```txt\nThe 60 FPS target was not met\n```','The 60 FPS target was not met. The target was met after the fix.',
     'Measured 43 FPS below the target.', 'Was the 60 FPS target not met?'])assert.equal(G.find(text),null,text);
 });
 const goalProof=(j,overrides={})=>({command:'QUEUE_GOAL',key:'assistant:goal',latestUserKey:j.expectedUserKey,
   fingerprint:'goal-fp',assistantIsLast:true,isGenerating:false,hasDraft:false,completedBefore:j.completed,
   text:'The target of 60 FPS was not achieved. Current measurement is 43 FPS.',responseSettledAt:Date.now()-2500,...overrides});
 await test('smart target follow-up requests remeasurement and quality, preserves count, and never repeats a missed target',async()=>{
   const j=await persist(mk('goal-final',100,'watching',{mode:'response',completed:4,total:5,delayMs:1000,lastHandledUserKey:'user:prior'}));
   const queued=await ask(j,goalProof(j));
   assert.equal(queued.queued,true);assert.equal(queued.job.completed,4);
   await wait(160);
   assert.equal((await ask(j,{command:'ACQUIRE_SEND',currentUserKey:j.expectedUserKey,currentAssistantKey:'assistant:goal',currentFingerprint:'changed'})).ready,false);
   const token=await ask(j,{command:'ACQUIRE_SEND',currentUserKey:j.expectedUserKey,currentAssistantKey:'assistant:goal',currentFingerprint:'goal-fp'});
   assert.equal(token.ready,true);assert.match(token.prompt,/60 FPS/);assert.match(token.prompt,/שמירה על האיכות/);
   assert.match(token.prompt,/נמדד או נבדק לפני ואחרי/);
   const receipt=await ask(j,{command:'SEND_RESULT',token:token.token,success:true,sentUserKey:'user:goal-attempt'});
   assert.equal(receipt.job.completed,4);assert.equal(receipt.job.status,'watching');assert.equal(receipt.job.goalAttempts.length,1);
   const again=await ask(receipt.job,goalProof(receipt.job,{key:'assistant:measure',fingerprint:'still-short'}));
   assert.equal(again.ignored,true);
   const finished=await finish(receipt.job,'assistant:measure','user:goal-attempt');
   assert.equal(finished.job.completed,5);assert.equal(finished.job.status,'done');
 });
 await test('a hand-written message supersedes the automated target without a pause or counter change',async()=>{
   const j=await persist(mk('manual-goal',101,'watching',{lastHandledUserKey:'user:prior'}));
   const queued=await ask(j,goalProof(j));
   const result=await adopt(queued.job);
   assert.equal(result.adopted,true);assert.equal(result.job.status,'watching');
   assert.equal(result.job.completed,j.completed);assert.equal(result.job.queuedGoal,null);assert.ok(!result.job.goalAttempts?.length);
 });
 await test('goal checks preserve the setting, require a real stable answer and reject a request for user action',async()=>{
   const disabled=await persist(mk('disabled-goal',102,'watching',{smartGoals:false,lastHandledUserKey:'user:prior'}));
   assert.equal((await ask(disabled,goalProof(disabled))).ignored,true);
   const active=await persist(mk('blocked-goal',103,'watching',{lastHandledUserKey:'user:prior'}));
   for(const data of [{isGenerating:true},{hasDraft:true},{text:'The 60 FPS target was not met. Please upload the project.'},
     {assistantIsLast:false},{latestUserKey:'user:unrelated'}])assert.equal((await ask(active,goalProof(active,data))).ignored,true);
   const queued=await ask(active,goalProof(active));
   const dropped=await ask(queued.job,{command:'DROP_QUEUED_GOAL',key:'assistant:goal',fingerprint:'updated',
      latestUserKey:active.expectedUserKey,previousKey:'assistant:goal',previousFingerprint:'goal-fp'});
   assert.equal(dropped.job.status,'watching');assert.equal(dropped.job.completed,active.completed);
 });
 await test('one recovery per stage and a maximum of three distinct smart requests per job',()=>{
   const goal=G.find('Build: failed');
   assert.equal(G.eligible({completed:2,goalAttempts:[{key:'FPS:60',stage:2}]},goal),false);
   assert.equal(G.eligible({completed:2,goalAttempts:[{key:'FPS:60',stage:1}]},goal),true);
   assert.equal(G.eligible({completed:5,goalAttempts:[{key:'FPS:60',stage:1},{key:'ms:16',stage:2},{key:'tests',stage:4}]},goal),false);
 });
 worker.ctx.removedBackups=[];
 vm.runInContext(`GACVault.removeFile=async id=>{removedBackups.push(id);staged.delete(id);};
   GACVault.downloadRecoveryFile=async(id,name,url)=>{
     if(url.includes('inflight'))await holdBackup;
     const meta={status:'complete',name,size:221,type:'application/pdf',count:1,sha256:url.split('/').at(-1),createdAt:Date.now()};
     staged.set(id,meta);return meta;
   };`,worker.ctx);
 const reserve=(j,key,href,overrides={})=>ask(j,{command:'RESERVE_OUTPUT_BACKUP',file:{name:'latest.pdf',fileKey:key,href,...overrides}});
 const capture=(j,id)=>ask(j,{command:'SAVE_OUTPUT_BACKUP',id});
 await test('background file capture does not delay manual messages and keeps their updated identity',async()=>{
   const j=await persist(mk('backup-inflight',104));
   let release;
   worker.ctx.holdBackup=new Promise(resolve=>{release=resolve;});
   const prepared=await reserve(j,'output:1','https://files.oaiusercontent.com/inflight');
   assert.equal(prepared.ready,true);
   let captured=false;
   const task=capture(j,prepared.job.pendingBackup.id).then(result=>{captured=true;return result;});
   const manual=await adopt(j);
   assert.equal(captured,false);assert.equal(manual.job.expectedUserKey,u1);
   release();
   const saved=await task;
   assert.equal(saved.job.backups.length,1);assert.equal(saved.job.expectedUserKey,u1);assert.equal(saved.job.status,'watching');
 });
 await test('three versions retained, byte-identical versions deduplicated, and the cache can bridge an expired link',async()=>{
   const j=await persist(mk('backup-versions',105));
   let saved;
   for(let i=1;i<=4;i++){
     const prepared=await reserve(j,'output:'+i,`https://files.oaiusercontent.com/v${i}`);
     saved=await capture(j,prepared.job.pendingBackup.id);
   }
   assert.deepEqual(Array.from(saved.job.backups,entry=>entry.sha256),['v4','v3','v2']);
   assert.equal(worker.ctx.removedBackups.length,1);
   const prepared=await reserve(j,'output:5','https://files.oaiusercontent.com/v4');
   saved=await capture(j,prepared.job.pendingBackup.id);
   assert.equal(saved.job.backups.length,3);assert.equal(saved.job.backups[0].fileKey,'output:5');
   assert.equal((await reserve(j,'output:5','https://files.oaiusercontent.com/v4')).ignored,true);
   const cached=await recover(j,{file:{...file,fileKey:'output:5',href:'https://files.oaiusercontent.com/expired.pdf'}});
   assert.equal(cached.job.status,'handoff_ready');assert.equal(cached.job.checkpoint.transferId,saved.job.backups[0].id);
 });
 await test('closing one GPT window removes all its trackers, retains backup access and leaves another window active',async()=>{
   const j=await persist(mk('window-a',106,'scheduled'));
   const k=await persist(mk('window-b',107));
   const other=await persist(mk('window-other',108));
   const prepared=await reserve(j,'output:1','https://files.oaiusercontent.com/window');
   const backupId=prepared.job.pendingBackup.id;
   await capture(j,backupId);
   tabs.delete(j.tabId);tabs.delete(k.tabId);
   worker.chrome.windows.onRemoved.fire(1);
   await until(async()=>!(await worker.ctx.GACJobStore.byId(j.id)) && !(await worker.ctx.GACJobStore.byId(k.id)));
   assert.equal((await worker.ctx.GACJobStore.byId(other.id)).status,'watching');
   const reopened={...j,tabId:109};putTab(reopened);
   assert.equal((await worker.command({command:'GET_JOB',tabId:109,url:j.chatUrl})).job,null);
   assert.equal((await worker.command({command:'GET_FILE_BACKUPS',tabId:109,url:j.chatUrl})).backups[0].id,backupId);
   assert.equal((await worker.command({command:'GET_ARCHIVE_INFO',tabId:109,url:j.chatUrl,backupId})).ok,true);
   assert.equal((await worker.command({command:'GET_ARCHIVE_INFO',tabId:other.tabId,url:other.chatUrl,backupId})).ok,false);
 });
 const R=require(root+'/run-engine.js');globalThis.GACStageEngine=S;
 const F=require(root+'/folder-plan.js');
 const applyRun=(total,completed=0)=>({mode:'smart',total,completed,delayMs:1000,lastHandledUserKey:'user:prior',
   run:R.create({enabled:true,interval:15},completed,Date.now())});
 const runReport=(j,text,extra={})=>ask(j,{command:'RUN_REPORT',text,completedBefore:j.completed,assistantIsLast:true,
   isGenerating:false,hasDraft:false,key:`assistant:part-${j.completed+1}`,fingerprint:'part-proof',latestUserKey:j.expectedUserKey,
   responseSettledAt:Date.now()-2500,...extra});
 const advanceClock=async j=>{
   j.dueAt=Date.now()-500;await worker.ctx.GACJobStore.save(j);return j;
 };
 const acquirePart=j=>ask(j,{command:'ACQUIRE_SEND',currentUserKey:j.scheduledUserKey,
   currentAssistantKey:j.queuedFromKey,currentFingerprint:j.queuedFingerprint});
 const confirmedPart=part=>`The requested work was completed, reviewed and tested against the original plan.\n[[STAGE_DONE:${part}]]`;

 await test('report from the screenshot style advances 0/200 using the actual stage ZIP',async()=>{
   const j=await persist(mk('screenshot-delivery',110,'watching',applyRun(200)));
   const report='מה נבנה בפועל\nנבנה מנוע מודולרי ונבדקה הרצה ראשונית.\nהורדת הפרויקט המלא — שלב 001 ZIP\nהשלב הבא — 2/200: בניית מנוע הרינדור המתקדם.';
   assert.equal(R.report(j,report,'stage-001-browser.png'),'retry');
   const result=await runReport(j,report,{fileName:'project-stage-001.zip',fileKey:'file:a001'});
   assert.equal(result.job.completed,1);assert.equal(result.job.status,'scheduled');
   await advanceClock(result.job);
   const send=await acquirePart(result.job);
   assert.equal(send.ready,true);assert.match(send.prompt,/2 מתוך 200/);
 });

 await test('reflowed finished answer reuses its measured quiet time and never resets a full delay',async()=>{
   const j=await persist(mk('fast-reflow',111,'scheduled',{mode:'response',trustedCount:true,delayMs:1000}));
   const settledAt=Date.now()-2500;
   const result=await ask(j,{command:'REVALIDATE_QUEUED',view:{key:'assistant:rerender',fingerprint:'new-fp',latestUserKey:u0,
     assistantIsLast:true,isGenerating:false,hasDraft:false,dialogOpen:false,responseSettledAt:settledAt,
     responseText:'The implementation was completed and tested.',analysis:{decision:'complete',advanceTo:1,source:'response'}}});
   assert.equal(result.ok,true,result.error);assert.equal(result.job.lastAnswerSettledAt,settledAt);
   assert.ok(result.job.dueAt-Date.now()<120);
   assert.equal((await acquirePart(result.job)).ready,true);
 });

 await test('300-part run completes in order with 19 verified checkpoint transfers and no duplicate sends',async()=>{
   let j=await persist(mk('run-300',112,'watching',applyRun(300)));
   const summary='The user requested a staged report. Keep the original scope and decisions. The latest sections are verified. The next part continues the analysis using the same definitions and evidence.';
   for(let part=1;part<=300;part++){
     const accepted=await runReport(j,confirmedPart(part));
     assert.equal(accepted.job.completed,part,`Part ${part}`);
     assert.equal((await runReport(j,confirmedPart(part))).ignored,true);
     j=accepted.job;
     if(part===300)break;
     await advanceClock(j);
     if(part%15===0){
       const request=await ask(j,{command:'ACQUIRE_CHECKPOINT_SEND',currentUserKey:j.scheduledUserKey});
       assert.equal(request.ready,true,request.error);assert.match(request.prompt,/GAC_CHECKPOINT/);
       j=(await ask(j,{command:'SEND_RESULT',token:request.token,success:true,sentUserKey:`user:checkpoint-${part}`})).job;
       const checkpoint=await ask(j,{command:'RUN_CHECKPOINT_READY',assistantKey:`assistant:checkpoint-${part}`,
         fingerprint:'checkpoint-fp',latestUserKey:j.expectedUserKey,text:`${summary}\n[[GAC_CHECKPOINT:${part}]]`});
       assert.equal(checkpoint.job.status,'handoff_ready');assert.equal(checkpoint.job.checkpoint.textOnly,true);
       j=(await ask(checkpoint.job,{command:'OPEN_NEW_CHAT',latestUserKey:checkpoint.job.expectedUserKey})).job;
       const blank={tab:{id:j.tabId,url:'https://chatgpt.com/'},url:'https://chatgpt.com/'};
       const approval=await ask(j,{command:'ACQUIRE_HANDOFF'},blank);
       assert.equal(approval.ready,true,approval.error);assert.equal(approval.meta,null);
       assert.ok(approval.prompt.includes(`${part+1} מתוך 300`));
       const newUrl=`https://chatgpt.com/c/run-300-${part}`;
       tabs.get(j.tabId).url=newUrl;
       j=(await ask(j,{command:'HANDOFF_UPLOAD_RESULT',success:true,token:approval.token,chatUrl:newUrl,userKey:`user:resumed-${part}`},blank)).job;
     }else{
       const acquire=await acquirePart(j);
       assert.equal(acquire.ready,true,acquire.error);
       assert.ok(acquire.prompt.includes(`${part+1} מתוך 300`));
       j=(await ask(j,{command:'SEND_RESULT',token:acquire.token,success:true,sentUserKey:`user:part-${part+1}`})).job;
     }
     assert.equal(j.status,'watching');assert.equal(j.completed,part);
   }
   assert.equal(j.status,'done');assert.equal(j.run.checkpoints,19);
   assert.equal((await acquirePart(j)).ready,false);
 });

 await test('repeat numbering drift reopens a known checkpoint without advancing or accepting invented progress',async()=>{
   let j=await persist(mk('drift',113,'watching',applyRun(20,2)));
   j.run.recent=[{step:2,text:'Completed the verified second part.'}];await worker.ctx.GACJobStore.save(j);
   const drift=await runReport(j,confirmedPart(10),{userContext:'Build the agreed staged report.'});
   assert.equal(drift.job.completed,2);assert.equal(drift.job.run.repairPending,'drift');
   await advanceClock(drift.job);
   const retry=await acquirePart(drift.job);
   const receipt=await ask(drift.job,{command:'SEND_RESULT',token:retry.token,success:true,sentUserKey:'user:repair-drift'});
   const rebase=await runReport(receipt.job,confirmedPart(10),{key:'assistant:new-drift',userContext:'Build the agreed staged report.'});
   assert.equal(rebase.job.status,'handoff_ready');assert.equal(rebase.job.checkpoint.drift,true);
   assert.equal(rebase.job.completed,2);assert.match(rebase.job.checkpoint.text,/verified second part/);
 });

 await test('large-file report requests a folder of complete files with no quality reduction',async()=>{
   const j=await persist(mk('too-large',114,'watching',applyRun(9)));
   const next=await runReport(j,'The output file is too large to download.');
   assert.equal(next.job.run.repairPending,'size');
   await advanceClock(next.job);
   const send=await acquirePart(next.job);
   assert.match(send.prompt,/GAC_FOLDER/);assert.match(send.prompt,/האיכות והרזולוציה/);
 });

 await test('nested folder downloads preserve paths and reject unsafe model-supplied layouts',async()=>{
   const j=await persist(mk('folders',115,'watching',applyRun(3)));
   const manifest='[[GAC_FOLDER:Demo]]\n[[GAC_FILE:texture.png|assets/textures/texture.png]]\n[[GAC_FILE:manual.pdf|docs/manual.pdf]]';
   assert.equal(F.parse(manifest).files.length,2);
   for(const bad of ['../manual.pdf','C:/manual.pdf','docs/COM1/manual.pdf','docs/../manual.pdf','docs\\manual.pdf'])
     assert.equal(F.parse(`[[GAC_FOLDER:Demo]]\n[[GAC_FILE:manual.pdf|${bad}]]`).invalid,true);
   const requests=[];
   worker.chrome.downloads={download:async options=>{requests.push(options);return requests.length;},search:async({id})=>[
     {id,state:'complete',filename:'C:/Downloads/'+requests[id-1].filename,finalUrl:requests[id-1].url}]};
   const result=await ask(j,{command:'RESERVE_OUTPUT_FOLDER',text:manifest,key:'assistant:files',fingerprint:'files-fp',latestUserKey:u0,
     links:[{name:'texture.png',href:'https://files.oaiusercontent.com/texture.png'},{name:'manual.pdf',href:'https://files.oaiusercontent.com/manual.pdf'}]});
   assert.equal(result.ok,true);assert.equal(result.job.folderTask.files.length,2);
   for(let i=0;i<4;i++)await ask(j,{command:'OUTPUT_FOLDER_TICK'});
   const updated=await worker.ctx.GACJobStore.byId(j.id);
   assert.equal(updated.folders[0].complete,2);
   assert.match(requests[0].filename,/\/assets\/textures\/texture\.png$/);
   assert.match(requests[1].filename,/\/docs\/manual\.pdf$/);
   assert.ok(requests.every(request=>request.conflictAction==='uniquify'));
 });

 await test('transient site errors wait, permit one safe reload, and do not bypass quota errors',async()=>{
   const j=await persist(mk('transient',116,'watching',applyRun(12)));
   let reloads=0;worker.chrome.tabs.reload=async()=>{reloads++;};
   const transient={command:'RUN_SITE_STATUS',text:'Something went wrong. Network error.',latestUserKey:j.expectedUserKey,online:true};
   let status=await ask(j,transient);
   assert.equal(status.job.status,'watching');assert.equal(reloads,0);
   status.job.run.siteIssue.since=Date.now()-40000;await worker.ctx.GACJobStore.save(status.job);
   status=await ask(j,{...transient,hasDraft:true});assert.equal(reloads,0);
   status=await ask(j,transient);assert.equal(reloads,1);
   assert.equal((await ask(j,{...transient,text:'Something went wrong. You have reached your usage limit.'})).ignored,true);
   assert.equal((await ask(j,{command:'RUN_SITE_STATUS',clear:true})).job.run.siteIssue.active,false);
 });
 console.log('TOTAL',count);
})().catch(e=>{console.error(e);process.exitCode=1});
