/* Transactional follow-up batches. Old V10 job ID and tab binding are preserved. */
(() => {
 'use strict';
 const {getJob,putJob,addEvent,now,requireContentTab,normalizeChatUrl}=globalThis.GACWorkerState;
 const commands=new Set(['FOLLOWUP_PLAN','ROUND_KICKOFF']);
 const unsafeStates=new Set(['sending','checkpoint_scheduled','awaiting_checkpoint','archive_staging',
   'handoff_ready','handoff_navigating','handoff_uploading','handoff_verifying']);
 function assertSafe(job){
   if(!job||job.token||job.sendingKind||unsafeStates.has(job.status)||
      (job.status==='paused'&&unsafeStates.has(job.pausedFrom)))
     throw Error('Cannot change the plan while a send or ZIP transfer is uncertain.');
 }
 function lastStageWasFinished(job,oldAnswer){
   if(job.status==='done')return true;
   if(!(job.status==='watching'||(job.status==='paused'&&job.pauseKind==='monitor')))return false;
   if(job.completed!==job.total-1||!oldAnswer)return false;
   const proof=GACStageEngine.analyze({text:oldAnswer,completed:job.completed,total:job.total,mode:job.mode});
   return proof.decision==='done'&&proof.advanceTo===job.total&&proof.confidence>=.9;
 }
 function apply(job,plan,userKey,lastAssistantKey,source,executeRequested){
   const prior={batch:Number(job.batchNumber)||1,total:job.total,completed:job.completed,
     endedAt:now(),startedAt:Number(job.batchStartedAt)||job.createdAt};
      const isNew=plan.kind==='new-round';
   let nextTotal=isNew?plan.count:plan.kind==='extend-by'?job.total+plan.count:plan.count;
   if(!Number.isInteger(nextTotal)||nextTotal<1||nextTotal>10000||(!isNew&&nextTotal<=job.total))
     throw Error('Invalid additional stage count (maximum 10,000 per batch).');
   if(isNew){
     job.batchHistory=[...(Array.isArray(job.batchHistory)?job.batchHistory:[]),prior].slice(-120);
     job.completedAcrossBatches=(Number(job.completedAcrossBatches)||0)+prior.completed;
     job.batchNumber=prior.batch+1;
     job.batchStartedAt=now();
     job.completed=0;job.total=nextTotal;
     job.initialCompleted=0;
   } else {
     job.total=nextTotal;
     // Preserve real completed count; added steps have NOT been performed.
     job.completed=prior.completed;
   }
   job.status='watching';job.reason=null;job.pausedFrom=null;job.pauseKind=null;
   job.schedulerHealth=null;job.syncSuggestion=null;job.unclearReply=null;
   job.token=null;job.sendingKind=null;
   job.queuedFromKey=null;job.queuedFingerprint=null;job.scheduledUserKey=null;job.dueAt=null;
   job.lastSentUserKey=null;job.lastSentAt=null;
   job.safeReloadStage=null;job.safeReloadAt=null;job.autoMessageRekeys=0;
   job.stageCycle=null;
   // Retain lastHandledKey from the OLD finished answer so the first answer in
   // the newly requested work can be counted. Do not copy the new user key to
   // lastHandledUserKey: that would suppress the first new stage entirely.
   job.lastHandledUserKey=null;
   job.expectedUserKey=userKey;job.manualUserKey=null;
   job.latestBatchUserKey=userKey;
   job.manualTransfer=null;
   job.roundKickoffPending=Boolean(executeRequested);
   job.roundKickoffQueued=false;
   job.roundKickoffSent=false;
   job.newBatchSource=source;
   job.completedAfterPlanAt=now();
   if(job.night){
     if(isNew)job.night.originalCompleted=0;
     job.night.chatStartCompleted=job.completed;
     job.night.lastStageAt=now();job.night.lastChangeAt=now();
     job.night.forceAtNext=false;
   }
   if(isNew)addEvent(job,`\u05e0\u05e4\u05ea\u05d7 \u05e1\u05d1\u05d1 \u05e2\u05d1\u05d5\u05d3\u05d4 ${job.batchNumber}: ${nextTotal} \u05d7\u05dc\u05e7\u05d9\u05dd \u05d7\u05d3\u05e9\u05d9\u05dd. \u05e0\u05e9\u05de\u05e8\u05d5 ${job.completedAcrossBatches} \u05e9\u05dc\u05d1\u05d9\u05dd \u05de\u05e1\u05d1\u05d1\u05d9\u05dd \u05e7\u05d5\u05d3\u05de\u05d9\u05dd.`);
   else addEvent(job,`\u05d4\u05ea\u05d5\u05db\u05e0\u05d9\u05ea \u05d4\u05d5\u05e8\u05d7\u05d1\u05d4 \u05de-${prior.total} \u05dc-${nextTotal} \u05e9\u05dc\u05d1\u05d9\u05dd; \u05d4\u05d4\u05ea\u05e7\u05d3\u05de\u05d5\u05ea \u05e0\u05e9\u05de\u05e8\u05d4.`);
   return job;
 }
 async function run(msg,sender){
   switch(msg.command){
     case 'FOLLOWUP_PLAN':{
       const job=await getJob(sender,msg);
       if(!job)return {ok:false,error:'No tracking job for this conversation.'};
       if(sender?.tab)requireContentTab(sender,job);
       else if(msg.tabId!==job.tabId||normalizeChatUrl(msg.url)!==job.chatUrl)
         throw Error('Popup is not attached to the tracked conversation.');
       assertSafe(job);
       const automatic=sender?.tab && msg.origin==='auto';
       if(job.trustedCount && automatic)return {ok:true,ignored:true,job};
       if(automatic && job.status==='paused' && job.pauseKind==='user')return {ok:true,ignored:true,job};
       const userKey=String(msg.latestUserKey||msg.snapshot?.latestUserKey||'').slice(0,300);
       const boundManual=automatic && msg.boundManual===true && job.status==='watching' &&
         job.manualUserKey===userKey && job.expectedUserKey===userKey && job.lastHandledUserKey!==userKey && msg.freshAssistant===true;
       if(!userKey||(!boundManual&&userKey===job.expectedUserKey)||userKey===job.latestBatchUserKey)
         return {ok:true,ignored:true,reason:'No new user instruction after the last batch.'};
       let plan=null;
       let executeRequested=false;
       if(automatic){
         const userText=String(msg.userText||'').slice(0,3000);
         const assistantText=msg.freshAssistant===true?String(msg.assistantText||'').slice(0,1200):'';
         plan=GACRoundEngine.inspectUser(userText,{assistantText,currentTotal:job.total});
         if(!plan||(boundManual&&plan.reason!=='assistant-confirmed-count'))return {ok:true,ignored:true,reason:'No explicit new work plan.'};
         // Auto Continue is already running: a definite plan change should
         // continue on its own after the plan reply, unless the user expressly
         // asked to *plan only* and not start execution yet.
         const planOnly=/(?:אל\s+תתחיל|בלי\s+להתחיל|רק\s+(?:תכנן|תתכנן|חלוקה|תוכנית|תכנית)|אל\s+תבצע|don't\s+start|do\s+not\s+start|plan\s+only|outline\s+only)/i.test(userText);
         executeRequested=!planOnly;
       }else{
         if(msg.confirmed!==true||!['new-round','extend-by','extend-to'].includes(msg.plan?.kind))
           throw Error('The new stage count requires explicit confirmation.');
         const count=Number(msg.plan?.count);
         if(!Number.isInteger(count)||count<1||count>10000)throw Error('Invalid stage count.');
         if(msg.snapshot?.chatUrl!==job.chatUrl||msg.snapshot?.hasComposer!==true)
           throw Error('Could not verify the open conversation.');
         plan={kind:msg.plan.kind,count,source:'manual-confirmation'};
         executeRequested=msg.startIfOnlyPlan===true;
       }
       const oldText=String(msg.oldAssistantText||'').slice(0,7500);
       const finished=lastStageWasFinished(job,oldText);
       // 'add another 10 stages' in the middle of a project extends the
       // existing plan. Only an explicit new batch can replace it, and that
       // cannot happen before the current batch has finished.
       const planText=String(msg.userText||'');
       const explicitNew=/(?:סבב\s+(?:חדש|נוסף)|תוכנית\s+חדשה|תכנית\s+חדשה|מחדש|new\s+(?:batch|round|plan)|start\s+over)/i.test(planText);
       if(automatic && !finished && plan.kind==='new-round' &&
          plan.reason==='extra-count' && !explicitNew)
         plan={...plan,kind:'extend-by',reason:'extend-existing-batch'};
       // Explicit additions may extend an unfinished plan. Starting a NEW batch
       // still requires the previous batch to be finished.
       if(!finished && !['extend-by','extend-to'].includes(plan.kind))
         throw Error('The previous batch has not been verified as complete; no stages were skipped.');
       const next=apply(job,plan,userKey,String(msg.oldAssistantKey||''),automatic?'user-message':'manual',executeRequested);
       return {ok:true,restarted:true,batchNumber:next.batchNumber||1,job:await putJob(next)};
     }
     case 'ROUND_KICKOFF':{
       const job=await getJob(sender,msg);
       if(!job)return {ok:true,ignored:true};
       requireContentTab(sender,job);
       if(job.status!=='watching'||job.roundKickoffPending!==true||job.roundKickoffQueued||
          job.token||job.sendingKind||job.lastSentAt||!msg.key||
          !msg.latestUserKey||msg.latestUserKey!==job.expectedUserKey||
          msg.isGenerating||msg.hasDraft||msg.dialogOpen||!msg.assistantIsLast||
          msg.latestAssistantHasBlocker)return {ok:true,ignored:true};
       const parsed=GACStageEngine.analyze({text:String(msg.assistantText||''),total:job.total,
         completed:job.completed,mode:job.mode==='response'?'smart':job.mode});
       if(parsed.decision!=='hold'||parsed.mismatch||!/(?:\u05ea\u05d5\u05db\u05e0\u05d9\u05ea|\u05ea\u05db\u05e0\u05d9\u05ea|\u05e9\u05dc\u05d1|\u05d7\u05dc\u05e7|outline|plan|stage|step|part)/i.test(msg.assistantText||''))
         return {ok:true,ignored:true};
       job.status='scheduled';job.roundKickoffPending=false;job.roundKickoffQueued=true;
       job.queuedFromKey=String(msg.key).slice(0,300);
       job.lastHandledKey=job.queuedFromKey;
       job.lastHandledUserKey=String(msg.latestUserKey).slice(0,300);
       job.queuedFingerprint=String(msg.fingerprint||'').slice(0,120);
       job.scheduledUserKey=String(msg.latestUserKey).slice(0,300);
       const settle=Number(msg.responseSettledAt);
       const clock=now();
       const anchor=Number.isFinite(settle)&&settle>=clock-30000&&settle<=clock+1000 ? settle:clock;
       job.dueAt=Math.max(clock+150,anchor+Math.max(3000,Number(job.delayMs)||7000));
       job.stageCycle={stage:job.completed,assistantKey:job.queuedFromKey,phase:'queued',
         queuedAt:now(),sentAt:null};
       addEvent(job,'\u05d4\u05e2\u05d5\u05d6\u05e8 \u05d4\u05e6\u05d9\u05d2 \u05ea\u05db\u05e0\u05d9\u05ea \u05d7\u05d3\u05e9\u05d4 \u05d1\u05dc\u05d1\u05d3; \u05ea\u05d5\u05d6\u05de\u05df \u05d4\u05de\u05e9\u05da \u05d0\u05d7\u05d3 \u05dc\u05d4\u05ea\u05d7\u05dc\u05ea \u05e9\u05dc\u05d1 1.');
       return {ok:true,queued:true,job:await putJob(job)};
     }
     default:throw Error('Wrong follow-up module.');
   }
 }
 globalThis.GACWorkerHandlers.push({commands,run});
})();
