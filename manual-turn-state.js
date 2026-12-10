/* Manual messages supersede unsent automatic continuations. Shared policy. */
(function(root){
 'use strict';
 const active=new Set(['watching','scheduled','checkpoint_scheduled']);
 const legacyIdentity=/^(?:זוהתה הודעה ידנית או שינוי מזהה|הופיעה הודעת משתמש חדשה מאז תזמון|מזהה הודעת המשתמש השתנה לפני אימות|נשלחה הודעה ידנית בשיחה מאז סיום השלב|נשלחה הודעה ידנית לפני גיבוי|המשתמש שינה את השיחה\/הקליד טיוטה בזמן הגיבוי|התשובה שונתה לפני יצירת הגיבוי)/;
 const oldBlocker=/^התשובה מצביעה על תקלה, שלב לא גמור או פעולה שנדרשת ממך/;
 function eligible(job){
   if(!job || job.completed>=job.total || job.token || job.sendingKind || job.pauseKind==='user' || job.pauseKind==='uncertain-send')return false;
   if(job.sendIntent?.token && !job.sendIntent.receipt)return false;
   if(job.run && (['awaiting_checkpoint','archive_staging','handoff_ready'].includes(job.status) ||
      (job.status==='paused' && ['run-needs-input','run-stalled'].includes(job.pauseKind))))return true;
   if(active.has(job.status))return true;
   return job.status==='paused' && (!job.pausedFrom||active.has(job.pausedFrom)) &&
     (legacyIdentity.test(String(job.reason||'')) || (job.pauseKind==='monitor'&&job.pausedFrom==='watching'&&oldBlocker.test(String(job.reason||''))));
 }
 function proof(job,turns,gesture,at=Date.now()){
   if(!eligible(job)||!Array.isArray(turns)||!job.expectedUserKey)return null;
   const latest=turns.findLastIndex(t=>t.role==='user');
   const latestKey=turns[latest]?.key;
   if(!latestKey||latestKey===job.expectedUserKey||latestKey===job.lastHandledUserKey)return null;
   const prior=turns.findLastIndex(t=>t.role==='user'&&t.key===job.expectedUserKey);
   const p={previousKey:job.expectedUserKey,newKey:latestKey,completedBefore:job.completed};
   if(prior>=0&&prior<latest)return {...p,kind:'ordered-user-turns'};
   // If a transcript is virtualized, a trusted local composer submission
   // observed while the expected user turn was current can establish a boundary.
   // Merely seeing a different key or equal message text is insufficient.
   if(prior<0&&gesture?.jobId===job.id&&gesture.chatUrl===job.chatUrl&&
      gesture.previousKey===job.expectedUserKey&&gesture.completed===job.completed&&
      at-gesture.at>=0&&at-gesture.at<=120000)return {...p,kind:'trusted-submit'};
   // When the prior user bubble is gone but its ALREADY HANDLED assistant
   // remains, a new user turn after that assistant is independent evidence.
   if(prior<0&&job.expectedUserKey===job.lastHandledUserKey&&job.lastHandledKey&&
      turns.findLastIndex(t=>t.role==='assistant'&&t.key===job.lastHandledKey)>=0&&
      turns.findLastIndex(t=>t.role==='assistant'&&t.key===job.lastHandledKey)<latest)
     return {...p,kind:'handled-answer-boundary',assistantKey:job.lastHandledKey};
   return null;
 }
 function validate(job,p){
   return Boolean(eligible(job)&&p&&p.previousKey===job.expectedUserKey&&
     p.completedBefore===job.completed&&typeof p.newKey==='string'&&p.newKey.startsWith('user:')&&p.newKey.length<=300&&
     p.newKey!==job.expectedUserKey&&p.newKey!==job.lastHandledUserKey&&
     (['ordered-user-turns','trusted-submit'].includes(p.kind)||
      (p.kind==='handled-answer-boundary'&&job.expectedUserKey===job.lastHandledUserKey&&job.lastHandledKey&&p.assistantKey===job.lastHandledKey)));
 }
 function adopt(job,p,at=Date.now()){
   if(!validate(job,p))return false;
   const checkpoint=job.status==='checkpoint_scheduled'||job.pausedFrom==='checkpoint_scheduled'||job.stageCycle?.phase==='checkpoint_queued';
   const replaced=Boolean(job.queuedFromKey);
   if(job.stageCycle&&!job.stageCycle.sentAt){job.stageCycle.phase='manual-superseded';job.stageCycle.supersededAt=at;}
   job.status='watching';job.expectedUserKey=p.newKey;job.manualUserKey=p.newKey;
   job.manualTurnCount=(Number(job.manualTurnCount)||0)+1;job.manualTurnAt=at;
   job.manualUserTextHash=typeof p.textHash==='string'&&p.textHash.length<=120?p.textHash:null;
   job.manualAnchorKey=typeof p.anchorKey==='string'&&p.anchorKey.length<=300?p.anchorKey:null;
   job.reason=null;job.pausedFrom=null;job.pauseKind=null;job.pauseOrigin=null;
   job.queuedFromKey=null;job.queuedFingerprint=null;job.scheduledUserKey=null;job.dueAt=null;
   job.queuedGoal=null;
   if(job.run){
     job.run.repairPending=null;job.run.retryCount=0;job.run.driftCount=0;job.run.siteIssue=null;
     if(['checkpoint_scheduled','awaiting_checkpoint','archive_staging','handoff_ready'].includes(job.pausedFrom)||checkpoint)
       job.run.nextCheckpoint=Math.max(job.run.nextCheckpoint,job.completed+1);
   }
   job.schedulerHealth=null;job.replyDetection=null;job.unclearReply=null;job.syncSuggestion=null;
   job.lastSentAt=null;job.lastSentUserKey=null;job.initialUserTextHash=null;job.autoMessageRekeys=0;
   job.safeReloadStage=null;job.safeReloadAt=null;job.roundKickoffPending=false;job.roundKickoffQueued=false;
   if(job.manualTransfer){job.manualTransfer.kickoffPending=false;job.manualTransfer.kickoffQueued=false;}
   if(job.night){job.night.lastChangeAt=at;job.night.backgroundIdle=false;if(checkpoint)job.night.forceAtNext=true;}
   return {replaced,checkpoint};
 }
 function rekey(job,p){
   if(!eligible(job)||!active.has(job.status)||!p||job.manualUserKey!==job.expectedUserKey||
      p.previousKey!==job.expectedUserKey||p.previousKeyStillVisible!==false||p.completedBefore!==job.completed||
      !job.manualUserTextHash||p.textHash!==job.manualUserTextHash||!job.manualAnchorKey||p.anchorKey!==job.manualAnchorKey||
      typeof p.newKey!=='string'||!p.newKey.startsWith('user:')||p.newKey.length>300||p.newKey===p.previousKey||
      (job.lastHandledUserKey===p.newKey&&job.lastHandledUserKey!==p.previousKey))return false;
   if(job.status!=='watching'&&(job.scheduledUserKey!==p.previousKey||job.stageCycle?.sentAt||
      !['queued','checkpoint_queued'].includes(job.stageCycle?.phase)))return false;
   job.expectedUserKey=p.newKey;job.manualUserKey=p.newKey;
   if(job.lastHandledUserKey===p.previousKey)job.lastHandledUserKey=p.newKey;
   if(job.scheduledUserKey===p.previousKey)job.scheduledUserKey=p.newKey;
   job.replyDetection=null;
   return true;
 }
 root.GACManualTurnState=Object.freeze({eligible,proof,validate,adopt,rekey});
 if(typeof module==='object'&&module.exports)module.exports=root.GACManualTurnState;
})(globalThis);
