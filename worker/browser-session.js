/* V10.18: browser-session lifetime, not MV3 worker lifetime. */
(() => {
 'use strict';
 const KEY='gac_v10_browser_session_1018';
 const {GACJobStore,addEvent,LAST_REPORT_KEY,updateBadge}=GACWorkerState;
 let initializing=null;
 async function stop(job,reason){
   if(!job)return;
   const previous=job.status;
   const uncertain=previous==='sending'||Boolean(job.token||job.sendingKind);
   if(uncertain)GACTransactionGuard.uncertain(job,'Browser/tab closed during a send. Check the chat manually; no retry.');
   job.stoppedFrom=previous;
   job.status='stopped';job.stoppedAt=Date.now();job.updatedAt=job.stoppedAt;
   job.reason=reason+(uncertain?' '+ 'תוצאת השליחה האחרונה אינה ודאית; יש לבדוק את השיחה.':'');
   job.pauseKind=null;job.pausedFrom=null;job.dueAt=null;job.queuedFromKey=null;
   job.queuedFingerprint=null;job.scheduledUserKey=null;job.token=null;
   job.queuedGoal=null;job.pendingBackup=null;
   if(job.folderTask)job.folderTask=null;
   job.sendingKind=null;job.sendStartedAt=null;job.schedulerHealth=null;
   if(job.stageCycle && !job.stageCycle.sentAt)job.stageCycle.phase='stopped';
   addEvent(job,job.reason);
   // Report is separate from the live registry; it cannot be reattached or resumed.
   // Remove the active record even if optional report storage is unavailable.
   try{
     await GACJobStore.saveReport(job);
     if(job.night?.enabled)await chrome.storage.local.set({[LAST_REPORT_KEY]:job});
   }catch(e){console.warn('[GAC] stop report could not be saved',e);}
   await GACJobStore.remove(job);
   await updateBadge(null,job.tabId);
 }
 async function ensure(restoreProtection=async()=>{}){
   if(initializing)return initializing;
   initializing=(async()=>{
     if(!chrome.storage.session)throw Error('Browser session storage is unavailable; tracking disabled for safety.');
     const stored=await chrome.storage.session.get(KEY);
     if(stored[KEY])return;
     // session storage survives normal service-worker suspension, but not a
     // browser restart or extension reload/update. Gate ALL commands before
     // publishing a new session, including GET_JOB and ACQUIRE_SEND.
     await GACJobStore.repairIndex();
     for(const job of await GACJobStore.all()){
       await restoreProtection(job,false);
       await stop(job,'המעקב הופסק בסיום הפעלת הדפדפן או בטעינה מחדש של התוסף. יש להפעיל מעקב חדש במידת הצורך.');
     }
     await chrome.storage.session.set({[KEY]:true});
   })().catch(e=>{initializing=null;throw e;});
   return initializing;
 }
 globalThis.GACBrowserSession=Object.freeze({ensure,stop,KEY});
})();
