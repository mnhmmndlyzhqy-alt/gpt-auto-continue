/* V10.6 multi-chat recovery. Explicitly safe states only: never re-click an uncertain send.
   A previous stage's lastSentAt is not evidence that the CURRENT queued stage was sent. */
(() => {
 'use strict';
 const UPDATE_PAUSE='השדרוג התרחש במצב שליחה/העברה לא ודאי';
 const BACKGROUND_PAUSE='תזמון ההמשך פג אך לא התקבל אות חיים';
 function safeQueue(j) {
   return Boolean(j && j.stageCycle?.phase==='queued' && j.stageCycle?.stage===j.completed &&
     !j.stageCycle?.sentAt && j.queuedFromKey && j.queuedFingerprint &&
     j.scheduledUserKey && !j.token && !j.sendingKind);
 }
 function safeWatch(j) {
   return Boolean(j && !j.token && !j.sendingKind && !j.queuedFromKey &&
     (!j.stageCycle || ['sent','done','manual-superseded'].includes(j.stageCycle.phase)));
 }
 function dormantCause(j) {
   if(!j || j.status!=='paused' || j.pauseKind==='user')return false;
   const reason=String(j.reason||'');
   return reason.includes(UPDATE_PAUSE) || reason.includes(BACKGROUND_PAUSE) ||
     j.pauseKind==='background-sleep' || j.pauseKind==='upgrade-benign' ||
     j.pauseKind==='navigation'; // liveTab() still must confirm the original URL
 }
 function autoRestorable(j) {
   if(!dormantCause(j))return null;
   if(j.pausedFrom==='scheduled' && safeQueue(j))return 'scheduled';
   if(j.pausedFrom==='watching' && safeWatch(j))return 'watching';
   return null;
 }
 async function liveTab(j) {
   try {
     const tab=await chrome.tabs.get(j.tabId);
     return tab && GACJobStore.norm(tab.url)===j.chatUrl ? tab : null;
   }catch(_){return null;}
 }
 function restore(j,to,clock=Date.now()){
   j.status=to;
   j.pausedFrom=null;j.pauseKind=null;j.reason=null;
   j.schedulerHealth=null;
   if(to==='scheduled'){
     j.dueAt=Math.max(Number(j.dueAt)||0,clock+Math.max(5000,Math.min(20000,Number(j.delayMs)||7000)));
     // The corresponding page will still check the assistant key/fingerprint and
     // acquire an exclusive send token before it can click Send.
   }
   return j;
 }
 globalThis.GACMultiChatRecovery=Object.freeze({safeQueue,safeWatch,dormantCause,autoRestorable,liveTab,restore});
})();
