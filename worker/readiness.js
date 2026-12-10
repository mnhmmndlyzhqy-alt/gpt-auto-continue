/* Read-only readiness check across all tabs and windows in this Chrome profile. */
(() => {
 'use strict';
 const {GACJobStore}=globalThis;
 const commands=new Set(['READINESS_CHECK']);
 const LIVE=new Set(['watching','scheduled','sending','checkpoint_scheduled',
   'awaiting_checkpoint','archive_staging','handoff_ready','handoff_navigating',
   'handoff_uploading','handoff_verifying']);
 function timeout(promise,ms){
   return Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('monitor timeout')),ms))]);
 }
 async function checkOne(job){
   const row={id:job.id,tabId:job.tabId,chatUrl:job.chatUrl,
     completed:job.completed,total:job.total,status:job.status,ready:false,detail:''};
   if(job.status==='done'){row.ignored=true;row.detail='Finished (no message pending).';return row;}
   if(!LIVE.has(job.status)){row.ignored=true;row.detail='Tracker stopped/paused: '+(job.reason||job.status);return row;}
   if(job.status==='sending'){row.detail='A send may be in progress; wait until the result is verified.';return row;}
   if(['archive_staging','handoff_ready','handoff_navigating','handoff_uploading',
       'awaiting_checkpoint','handoff_verifying','checkpoint_scheduled'].includes(job.status)){
     row.detail='Automatic ZIP checkpoint, transfer or verification is in progress. It needs supervision.';return row;
   }
   if(job.token){row.detail='An unfinished transaction exists; verify before leaving.';return row;}
   let tab;
   try{tab=await chrome.tabs.get(job.tabId);}catch(_){row.detail='Tab is closed or inaccessible.';return row;}
   if(tab.discarded){row.detail='Chrome discarded this tab. It cannot continue while unloaded.';return row;}
   if(tab.frozen){row.detail='Chrome froze this background tab; its monitor cannot execute until resumed.';return row;}
   if(tab.autoDiscardable===true){
     row.detail='Chrome may automatically unload this tab; memory protection has not taken effect.';
     return row;
   }
   if(!['handoff_navigating','handoff_uploading'].includes(job.status) &&
     GACJobStore.norm(tab.url)!==job.chatUrl){row.detail='Tab URL no longer matches this conversation.';return row;}
   let p;
   try{p=await timeout(chrome.tabs.sendMessage(job.tabId,{command:'MONITOR_PREFLIGHT',jobId:job.id}),6000);}
   catch(e){row.detail='Content monitor not answering: '+(e?.message||e);return row;}
   if(!p?.ok||p.jobId!==job.id){row.detail='The page is attached to another tracker or is still loading.';return row;}
   if(!Number.isFinite(Number(p.monitorOkAt)) || Number(p.monitorOkAt)<=0 ||
      Date.now()-Number(p.monitorOkAt)>GACMonitorSupervisor.MAX_TICK_AGE_MS ||
      Number(p.tickErrorCount||0)>0){
     row.detail='Content monitor has not completed a recent successful DOM scan.';return row;
   }
   const watchdog=job.monitorWatchdog||{};
   if(watchdog.code!=='responsive' || !watchdog.stable ||
      Date.now()-Number(watchdog.at||0)>100000 ||
      Number(watchdog.successfulSamples||0)<2){
     row.detail='Background monitor has not yet passed its 60-second stability check.';return row;
   }

   if(!['handoff_navigating','handoff_uploading'].includes(job.status) && p.chatUrl!==job.chatUrl){
     row.detail='The page is showing another conversation.';return row;
   }
   if(!p.composerReady){row.detail='ChatGPT composer was not found.';return row;}
   if(p.dialog||p.draft){row.detail='A dialog or unsent user draft blocks automatic messages.';return row;}
   if(job.status==='scheduled' || job.status==='checkpoint_scheduled'){
     const isKickoff=job.roundKickoffQueued===true || job.manualTransfer?.kickoffQueued===true;
     const proven=['explicit','marker','progress','delivery','artifact','reconcile-chain','all-done']
       .includes(job.evidence?.source) && Number(job.evidence?.confidence)>=.9;
     if(job.mode==='smart' && !isKickoff && !proven){
       row.detail='Queued stage has insufficient completion evidence. Automatic send is blocked until revalidation.';
       return row;
     }
     if(!Number.isFinite(job.dueAt)||job.dueAt<=0 ||
       !['queued','checkpoint_queued'].includes(job.stageCycle?.phase)||job.stageCycle.stage!==job.completed||
       job.stageCycle.sentAt||!p.queuedAssistantMatches||!p.queuedUserMatches){
       row.detail='Queued stage evidence or due time is not verified.';return row;
     }
   }
   if(job.status==='watching' && ['identity-mismatch','reused-key','dom-unavailable','no-user','no-composer','worker-rejected','composer-blocked','response-blocked'].includes(p.detection?.code||(job.replyDetection?.stage===job.completed?job.replyDetection?.code:null))){
     row.detail=p.detection?.detail||job.replyDetection?.detail||'Response identity is not verified.';return row;
   }
   if(job.status==='watching' && job.unclearReply){
     row.detail='The latest assistant reply has no confirmed stage-completion evidence; automatic progress may stall.';
     return row;
   }
   if(job.status==='watching' && Number(job.monitor?.at)>0 &&
      Date.now()-Number(job.monitor.at)>120000 && !p.generating){
     row.detail='No recent verified monitoring heartbeat; check the page before leaving.';
     return row;
   }
   if(job.status==='watching' && !p.assistantPresent && !p.generating){
     row.detail='No assistant turn is visible. Wait for the conversation to load.';return row;
   }
   const bad=job.monitorWatchdog;
   if(bad && bad.code!=='responsive' && Date.now()-Number(bad.since||0)>120000){
     row.detail='Recent background monitor unreachable: '+bad.code;return row;
   }
   if(job.monitorError && job.monitorError.count>=3 &&
     Date.now()-job.monitorError.at<120000){row.detail='Repeated monitor errors detected.';return row;}
   row.ready=true;
   row.detail=p.generating?'ChatGPT is generating; monitor is listening.':'Monitor responsive, no blocking draft/dialog.';
   return row;
 }
 async function run(msg,sender){
   if(sender?.tab)throw Error('Readiness check is available only from the extension popup.');
   const jobs=await GACJobStore.all();
   const checked=await Promise.all(jobs.map(checkOne));
   // Old paused/finished jobs are not active blockers.
   const active=checked.filter(j=>LIVE.has(j.status));
   const activeCount=active.length;
   // Also detect untracked duplicate views of an active conversation.
   let tabs=[];
   try{tabs=await GACMonitorSupervisor.deadline(chrome.tabs.query({}),6000);}
   catch(_){active.forEach(r=>{r.ready=false;r.detail='Unable to enumerate tabs for duplicate-chat safety.';});}
   for(const row of active){
     if(tabs.some(tab=>tab.id!==row.tabId && !tab.discarded &&
         GACJobStore.norm(tab.url)===row.chatUrl)) {
       row.ready=false;row.detail='Duplicate live tab for the same conversation. Close one before leaving.';
     }
   }
   return {ok:true,at:Date.now(),activeCount,ignoredCount:checked.length-activeCount,
     allReady:activeCount>0 && active.every(j=>j.ready),jobs:checked};
 }
 globalThis.GACWorkerHandlers.push({commands,run});
})();
