/* V10.14: per-tab monitor telemetry, no optimistic liveness indicators. */
(() => {
 'use strict';
 const MAX_UNRESPONSIVE_MS=12*60*1000;
 const MAX_TICK_AGE_MS=110000;
 const MIN_STABLE_HEALTH_MS=60000;
 const SUPERVISOR_TIMEOUT_MS=5500;
 async function deadline(promise,ms=SUPERVISOR_TIMEOUT_MS) {
   let timer;
   try {return await Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{
     timer=setTimeout(()=>reject(Error('Tab monitor timed out')),ms);
   })]);} finally {clearTimeout(timer);}
 }
 function classify(job,tab,response,at=Date.now()){
   if(!tab)return 'missing-tab';
   if(tab.discarded)return 'discarded';
   if(tab.frozen)return 'frozen';
   if(!response?.ok || response.jobId!==job.id || response.chatUrl!==job.chatUrl)
     return 'unreachable';
   if(response.status!==job.status && !(
      job.status==='scheduled' && response.status==='sending'))return 'out-of-sync';
   const tickAt=Number(response.monitorOkAt);
   if(!Number.isFinite(tickAt)||tickAt<=0||tickAt>at+10000||at-tickAt>MAX_TICK_AGE_MS)
     return 'stale-monitor';
   if(Number(response.tickErrorCount||0)>=3)return 'monitor-errors';
   return 'responsive';
 }
 function advance(job,tab,response,at=Date.now()) {
   const code=classify(job,tab,response,at);
   const before=job.monitorWatchdog||{};
   const healthy=code==='responsive';
   const wasHealthy=before.code==='responsive';
   const since=healthy
     ? (wasHealthy?Number(before.since)||at:at)
     : (!wasHealthy?Number(before.since)||at:at);
   const healthySince=healthy?since:null;
   const result={code,at,since,healthySince,
     lastMonitorAt: Number(response?.monitorOkAt)||Number(before.lastMonitorAt)||0,
     successfulSamples:healthy?(wasHealthy?Number(before.successfulSamples||0)+1:1):0,
     timeoutCount:healthy?0:(Number(before.timeoutCount||0)+1)};
   const changed=code!==before.code;
   const stable=healthy && result.successfulSamples>=2 && at-since>=MIN_STABLE_HEALTH_MS;
   const shouldPause=!healthy && at-since>=MAX_UNRESPONSIVE_MS;
   // Never infer that a message was sent, and never re-click in a watchdog.
   const shouldPersist=changed || shouldPause || at-Number(before.at||0)>=60000 ||
      (stable && !before.stable);
   result.stable=stable;
   return {next:result,code,changed,healthy,stable,shouldPause,shouldPersist};
 }
 globalThis.GACMonitorSupervisor=Object.freeze({MAX_UNRESPONSIVE_MS,
   MAX_TICK_AGE_MS,MIN_STABLE_HEALTH_MS,SUPERVISOR_TIMEOUT_MS,deadline,classify,advance});
})();
