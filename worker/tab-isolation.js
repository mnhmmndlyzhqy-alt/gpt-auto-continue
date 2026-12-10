/* Independent-chat isolation for V10.x. One DOM-bound tracker per physical tab.
   When a tab is reused for a NEW project, park the previous conversation in a
   background tab so its job and checkpoint cannot be overwritten. */
(() => {
 'use strict';
 const {GACJobStore,GACWorkerState} = globalThis;
 const {addEvent,now} = GACWorkerState;
 const IN_FLIGHT = new Set([
   'sending','checkpoint_scheduled','awaiting_checkpoint','archive_staging',
   'handoff_ready','handoff_navigating','handoff_uploading','handoff_verifying'
 ]);
 function queuedSafely(job) {
   return job?.stageCycle?.phase === 'queued' && !job.stageCycle.sentAt &&
     job.stageCycle.stage === job.completed && !!job.queuedFromKey &&
     !!job.scheduledUserKey && !!job.queuedFingerprint &&
     !job.token && !job.sendingKind;
 }
 function wasNavigationPause(job) {
   return job.status === 'paused' && (
     job.pauseKind === 'navigation' ||
     /הלשונית עברה לשיחה אחרת|switched chat/.test(job.reason || '')
   );
 }
 function plan(job) {
   if (job.status === 'done' || job.status === 'error') return 'archive';
   if (job.token || job.sendingKind || IN_FLIGHT.has(job.status)) return 'pause_uncertain';
   const state = wasNavigationPause(job) ? job.pausedFrom : job.status;
   if (state === 'watching') return 'watching';
   if (state === 'scheduled' && queuedSafely(job)) return 'scheduled';
   return 'paused';
 }
 function prepareCopy(previous,newTabId) {
   const copy=JSON.parse(JSON.stringify(previous));
   const disposition=plan(previous);
   copy.tabId=newTabId;
   delete copy.autoDiscardablePrior; // The new tab has its own memory policy.
   copy.updatedAt=now();
   if (disposition==='watching' || disposition==='scheduled') {
     copy.status=disposition;
     copy.pausedFrom=null;
     copy.pauseKind=null;
     copy.reason=null;
     copy.monitor={at:now(),event:'background-tab-rebound-awaiting-verification'};
     if (disposition==='scheduled') {
       // Give the reloaded content script time to check the assistant/user keys.
       copy.dueAt=Math.max(Number(copy.dueAt)||0,now()+Math.max(5000,Math.min(15000,Number(copy.delayMs)||7000)));
     }
     addEvent(copy,'השיחה הישנה הועברה ללשונית רקע נפרדת. המעקב ממשיך רק לאחר אימות הדף והשלב שלה.');
   } else if(disposition==='pause_uncertain') {
     copy.pausedFrom=previous.status==='paused'?(previous.pausedFrom||'sending'):previous.status;
     copy.status='paused';
     copy.pauseKind='uncertain-tab-move';
     copy.reason='המעקב נשמר בלשונית רקע, אך שליחה/גיבוי קודמים אינם ודאיים. נדרש אימות ידני לפני חידוש.';
     addEvent(copy,copy.reason);
   } else {
     // A deliberate manual pause stays paused after creating a background tab.
     copy.status='paused';
     addEvent(copy,'הלשונית הקודמת נשמרה בנפרד. מעקב שהיה מושהה נשאר מושהה.');
   }
   return copy;
 }
 async function createBackgroundFor(previous,sourceTabId,newChatUrl) {
   // Recheck the actual source tab. A popup's tabId or URL alone is not proof.
   let source;
   try {source=await chrome.tabs.get(sourceTabId);} catch (_) {}
   if (!source || GACJobStore.norm(source.url)!==newChatUrl)
     throw Error('השיחה הוחלפה לפני שניתן היה לשמור את המעקב הקודם. פתח מחדש את החלונית ונסה שוב.');
   if (!chrome.tabs?.create)
     throw Error('אין אפשרות לפתוח לשונית רקע. פתח שיחות חדשות בלשוניות נפרדות ונסה שוב.');
   const opts={url:previous.chatUrl,active:false};
   if (Number.isInteger(source.windowId)) opts.windowId=source.windowId;
   let tab;
   try { tab=await chrome.tabs.create(opts); }
   catch (e) {throw Error('לא הצלחתי לפתוח את הפרויקט הקודם בלשונית רקע. פתח שיחה חדשה בלשונית נפרדת. '+(e?.message||''));}
   if (!Number.isInteger(tab?.id) || tab.id===sourceTabId) {
     if (Number.isInteger(tab?.id)) try{await chrome.tabs.remove(tab.id);}catch(_){}
     throw Error('Chrome לא החזיר לשונית רקע תקינה. המעקב הקודם נשמר ללא שינוי.');
   }
   return {tabId:tab.id,job:prepareCopy(previous,tab.id)};
 }
 async function discardUncommittedTab(tabId) {
   if(Number.isInteger(tabId))try{await chrome.tabs.remove(tabId);}catch(_){}
 }
 globalThis.GACTabIsolation=Object.freeze({queuedSafely,wasNavigationPause,plan,prepareCopy,createBackgroundFor,discardUncommittedTab});
})();
