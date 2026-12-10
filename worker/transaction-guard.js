/* V10.14: pre-click journal and live binding verification. Fails closed. */
(() => {
 'use strict';
 const now=()=>Date.now();
 const {GACJobStore}=globalThis;
 async function verifyLiveTab(job,sender) {
   if (!Number.isInteger(job?.tabId) || !sender?.tab || sender.tab.id!==job.tabId)
     throw Error('The sender is not the tracked tab.');
   let tab;
   try {tab=await GACMonitorSupervisor.deadline(chrome.tabs.get(job.tabId),4000);}
   catch(_) {throw Error('Tracked tab is no longer available.');}
   if (tab?.discarded || tab?.frozen || GACJobStore.norm(tab?.url)!==job.chatUrl)
     throw Error('Tracked tab is frozen, discarded or showing another conversation.');
   if (GACJobStore.norm(sender.url||sender.tab.url)!==job.chatUrl)
     throw Error('Sender document does not match the tracked conversation.');
   // A second live tab showing this SAME conversation can race the composer.
   // Different conversation URLs remain fully independent.
   let allTabs;
   try {allTabs=await GACMonitorSupervisor.deadline(chrome.tabs.query({}),4000);}
   catch(_){throw Error('Could not verify whether the conversation is open twice.');}
   if(allTabs.some(other=>other.id!==job.tabId &&
       GACJobStore.norm(other.url)===job.chatUrl && !other.discarded))
     throw Error('This conversation is open in another tab. Close duplicate views before unattended sending.');
   return tab;
 }
 function prepare(job,kind,token,at=now()) {
   if(job.token || job.sendingKind || job.status!=='scheduled' && job.status!=='checkpoint_scheduled')
     throw Error('Send cannot begin while a transaction is in flight.');
   const stage=job.completed;
   if(job.stageCycle?.stage!==stage || job.stageCycle.sentAt ||
      !['queued','checkpoint_queued'].includes(job.stageCycle.phase))
     throw Error('Queued stage has an invalid or already-sent cycle.');
   if(!job.queuedFromKey || !job.scheduledUserKey)
     throw Error('Queued stage is missing its original assistant/user evidence.');
   const intent={version:1,token,kind,stage,chatUrl:job.chatUrl,tabId:job.tabId,
      assistantKey:job.queuedFromKey,userKey:job.scheduledUserKey,fingerprint:job.queuedFingerprint||'',at,receipt:null};
   job.sendIntent=intent;
   return intent;
 }
 function matches(job,token,kind){
   const intent=job?.sendIntent;
   return Boolean(intent && intent.token===token && intent.kind===kind &&
     intent.stage===job.completed && intent.chatUrl===job.chatUrl &&
     intent.tabId===job.tabId && job.token===token);
 }
 function markReceipt(job,token,userKey,at=now()) {
   if(!matches(job,token,job.sendingKind))return false;
   job.sendIntent.receipt={userKey:String(userKey||'').slice(0,300),at};
   return true;
 }
 function uncertain(job,reason) {
   // Retain a bounded crash-safe receipt trail. An uncertain click is NOT a
   // failed click and must never be automatically attempted again.
   const i=job.sendIntent;
   if(i?.token && !(job.sendHistory||[]).some(x=>x?.token===i.token))
     job.sendHistory=[{...i,result:'uncertain'},...(job.sendHistory||[])].slice(0,30);
   job.status='error';job.pauseKind='uncertain-send';
   job.reason=String(reason||'The send outcome is uncertain; no automatic resend.').slice(0,300);
   job.token=null;job.sendingKind=null;job.sendStartedAt=null;
 }
 globalThis.GACTransactionGuard=Object.freeze({verifyLiveTab,prepare,matches,markReceipt,uncertain});
})();
