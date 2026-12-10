/* V10 isolated domain: monitor-health */
(() => {
 'use strict';
 const {getJob,putJob,addEvent,now,requireContentTab,updateBadge,normalizeChatUrl,LAST_REPORT_KEY,JOB_KEY,GACJobStore} = globalThis.GACWorkerState;
  const commands=new Set(["REVALIDATE_QUEUED", "RECONCILE_STALLED", "MONITOR_STATUS", "RELOAD_STALLED_REPLY",
    "SCHEDULED_HEALTH","REPAIR_SCHEDULED_TIMER","MONITOR_FAILURE","REPLY_DETECTION"]);
 async function run(msg,sender) {
  switch(msg.command) {
    case 'REPLY_DETECTION': {
      const job=await getJob(sender,msg);
      if(!job)return {ok:true,ignored:true};
      requireContentTab(sender,job);
      const d=msg.detection||{};
      if(job.status!=='watching'||d.stage!==job.completed)return {ok:true,ignored:true};
      const code=String(d.code||'unknown').slice(0,60),detail=String(d.detail||'').slice(0,240);
      const old=job.replyDetection||{};
      if(old.code===code&&old.detail===detail&&now()-Number(old.at||0)<12000)return {ok:true,ignored:true};
      job.replyDetection={code,detail,at:now(),stage:job.completed,generationReason:String(d.generationReason||'').slice(0,60)};
      return {ok:true,job:await putJob(job)};
    }
    case 'MONITOR_FAILURE': {
      const job=await getJob(sender,msg);
      if(!job)return {ok:true,ignored:true};
      requireContentTab(sender,job);
      if(!['scheduled','watching'].includes(job.status))return {ok:true,ignored:true};
      const count=Number(msg.count)||0;
      if(count<3)return {ok:true,ignored:true};
      job.monitorError={at:now(),count,detail:String(msg.detail||'').slice(0,220)};
      if(count>=15){
        job.pausedFrom=job.status;job.status='paused';job.pauseKind='monitor';
        job.reason='Repeated monitor exceptions; no further automatic messages until review.';
        addEvent(job,job.reason);
      }
      return {ok:true,job:await putJob(job)};
    }
    case 'SCHEDULED_HEALTH': {
      const job=await getJob(sender,msg);
      if(!job)return {ok:false,error:'אין מעקב.'};
      requireContentTab(sender,job);
      if(job.status!=='scheduled'||Number(msg.stage)!==job.completed)return {ok:true,ignored:true};
      const code=String(msg.code||'unknown').slice(0,50);
      const detail=String(msg.detail||'').slice(0,220);
      const previous=job.schedulerHealth||{};
      const background=msg.background===true;
      const previousBackground=previous.background===true; // Older jobs had no background field: they were foreground reports.
      // Transitioning from a hidden to a visible tab starts a NEW verification
      // window. An old background DOM warning must not instantly pause the chat.
      if(previous.code===code && previousBackground===background && now()-Number(previous.at||0)<8000)
        return {ok:true,ignored:true};
      const since=previous.code===code && previous.stage===job.completed && previousBackground===background
        ? Number(previous.since)||now() : now();
      job.schedulerHealth={stage:job.completed,at:now(),since,code,detail,background};
      // A queued message must not silently appear "active" for hours when
      // the DOM/composer has been unavailable. This is never a send retry.
      const blocked=!['generating','revalidating','acquiring','timer-repaired','draft','dialog','no-final-answer','background-identity'].includes(code);
      const backgroundHydration=background;
      if(blocked && !backgroundHydration && now()-since>120000 &&
         (!Number.isFinite(job.dueAt)||now()-job.dueAt>120000)) {
        job.status='paused';job.pausedFrom='scheduled';
        job.reason='השליחה מתעכבת מעל שתי דקות: '+detail+' המעקב הושהה בבטחה כדי לא להציג מצג שווא של פעולה.';
        addEvent(job,job.reason);
      }
      return {ok:true,job:await putJob(job)};
    }
    case 'REPAIR_SCHEDULED_TIMER': {
      const job=await getJob(sender,msg);
      if(!job)return {ok:false,error:'אין מעקב.'};
      requireContentTab(sender,job);
      if(job.status!=='scheduled')return {ok:false,error:'המעקב אינו מתוזמן.'};
      if(Number.isFinite(job.dueAt)&&job.dueAt>0)return {ok:true,ignored:true,job};
      if(job.token||job.sendingKind||job.lastSentAt||job.lastSentUserKey||
         job.stageCycle?.stage!==job.completed || job.stageCycle?.phase!=='queued'||
         !!job.stageCycle?.sentAt || !job.queuedFromKey ||
         job.queuedFromKey!==String(msg.assistantKey||'') ||
         job.queuedFingerprint!==String(msg.fingerprint||'') ||
         job.scheduledUserKey!==String(msg.latestUserKey||'')) {
        return {ok:false,error:'המצב המתוזמן אינו ניתן לשחזור בבטחה; נדרשת בדיקה ידנית.'};
      }
      job.dueAt=now()+Math.max(3000,Math.min(15000,Number(job.delayMs)||7000));
      job.schedulerHealth={stage:job.completed,at:now(),code:'timer-repaired',detail:'מועד שליחה חסר שוחזר מרשומת שלב שלא נשלח.'};
      addEvent(job,'שוחזר מועד תזמון חסר על בסיס שלב מאומת שלא נשלח.');
      return {ok:true,repaired:true,job:await putJob(job)};
    }
    case 'REVALIDATE_QUEUED': {
      const job=await getJob(sender, msg);
      if(!job) return {ok:false,error:'אין מעקב.'};
      requireContentTab(sender,job);
      if(!['scheduled','checkpoint_scheduled'].includes(job.status))
        return {ok:true,ignored:true,job};
      const view=msg.view||{},a=view.analysis||{};
      if(view.latestUserKey!==job.scheduledUserKey)return {ok:true,ignored:true,reason:'await-manual-turn',job};
      const strictProof=Number(a.confidence)>=.9 && ['explicit','marker','progress','delivery','artifact'].includes(a.source);
      const responseProof=job.mode==='response' && job.status==='scheduled' && a.source==='response' &&
        view.hasDraft===false && view.dialogOpen===false && view.isGenerating===false &&
        (()=>{const check=GACStageEngine.analyze({text:String(view.responseText||''),completed:Math.max(0,job.completed-1),total:job.total,mode:'response',trustedCount:job.trustedCount===true});
          const since=Number(view.responseSettledAt);const trustedKickoff=job.trustedCount && job.manualTransfer?.kickoffQueued===true && !GACStageEngine.responseNeedsUser(String(view.responseText||''));return (trustedKickoff || (check.decision==='complete' && check.source==='response' && check.advanceTo===job.completed)) &&
            Number.isFinite(since) && since<=now()+1000 && since>=now()-30000;})() &&
        job.stageCycle?.phase==='queued' && !job.stageCycle.sentAt && !job.token && !job.sendingKind;
      if(!view.key || !view.fingerprint || !view.latestUserKey ||
         view.latestUserKey!==job.scheduledUserKey ||
         a.decision!=='complete' || a.advanceTo!==job.completed ||
         (!strictProof && !responseProof) ||
         view.isGenerating===true || view.assistantIsLast!==true) {
        job.status='paused';job.pausedFrom='scheduled';
        job.reason='תוכן התשובה השתנה והאימות החוזר נכשל. לא נשלחה הודעה.';
        addEvent(job,job.reason);
        return {ok:false,error:job.reason,job:await putJob(job)};
      }
      job.queuedFromKey=String(view.key).slice(0,300);
      job.queuedFingerprint=String(view.fingerprint).slice(0,120);
      job.evidence={source:String(a.source),confidence:Number(a.confidence),decision:String(a.decision)};
      job.schedulerHealth=null;
      if(responseProof){
        job.lastAnswerSettledAt=Number(view.responseSettledAt);
        job.dueAt=Math.max(now(),job.lastAnswerSettledAt+Number(job.delayMs||7000));
      }
      job.lastHandledKey=job.queuedFromKey;
      job.lastHandledFingerprint=job.queuedFingerprint;
      if(job.stageCycle) job.stageCycle.assistantKey=job.queuedFromKey;
      job.updatedAt=now();
      addEvent(job,'התשובה עודכנה אחרי שסומנה כהושלמה. נבדקה מחדש וההמשך נשאר מתוזמן.');
      return {ok:true,job:await putJob(job)};
    }
    case 'RECONCILE_STALLED': {
      const job = await getJob(sender, msg);
      if (!job) return {ok:false,error:'אין מעקב פעיל.'};
      requireContentTab(sender,job);
      const view=msg.view || {};
      if(job.trustedCount)return {ok:true,recovered:false,decision:{reason:"Manual count does not use stage reconciliation."},job};
      const decision=GACRecoveryEngine.evaluate(job,view,now(),msg.manual === true);
      if (!decision.safe) return {ok:true,recovered:false,decision,job};
      // Only a fully verified, UNSENT, explicitly completed stage can be recovered.
      // This does not retry an uncertain click or recreate a user bubble.
      job.queuedFromKey=view.key;
      job.queuedFingerprint=String(view.fingerprint||'').slice(0,120);
      job.scheduledUserKey=view.latestUserKey;
      job.lastSentUserKey=null;
      job.lastSentAt=null;
      job.dueAt=now()+job.delayMs;
      job.recoveredStage=job.completed;
      job.stageCycle={stage:job.completed,assistantKey:view.key,phase:'queued',queuedAt:now(),sentAt:null};
      if(GACNightEngine.shouldCheckpoint(job,job.completed)) {
        job.status='checkpoint_scheduled';job.stageCycle.phase='checkpoint_queued';
      } else job.status='scheduled';
      job.updatedAt=now();
      addEvent(job,`תיקון תקיעה בטוח: שלב ${job.completed} הושלם אך לא הייתה שליחה. תוזמן "המשך" לשלב ${job.completed+1}.`);
      return {ok:true,recovered:true,decision,job:await putJob(job)};
    }
    case 'MONITOR_STATUS': {
      const job = await getJob(sender, msg);
      if (!job) return {ok:true,ignored:true};
      requireContentTab(sender,job);
      const view=msg.view||{};
      const health={
        at:now(),
        status:job.status,
        generating:view.isGenerating===true,
        assistantIsLast:view.assistantIsLast===true,
        composerReady:view.hasComposer===true,
        hasDraft:view.hasDraft===true,
        assistantMatches:!!(view.key && view.key===job.lastHandledKey),
        userMatches:!!(view.latestUserKey && view.latestUserKey===job.expectedUserKey)
      };
      const prior=job.monitor||{};
      if(now()-Number(prior.at||0)<15000) return {ok:true,ignored:true};
      job.monitor=health;
      // Diagnostic only: a health pulse may NEVER count a stage or send messages.
      return {ok:true,job:await putJob(job)};
    }
    case 'RELOAD_STALLED_REPLY': {
      const job = await getJob(sender, msg);
      if (!job) return {ok:false,error:'אין מעקב פעיל.'};
      requireContentTab(sender,job);
      const view=msg.view||{};
      const reason=GACRecoveryEngine.replyWait(job,view,now());
      if (!reason) return {ok:true,reload:false,job};
      if(job.safeReloadStage===job.completed) {
        if(now()-Number(job.safeReloadAt||0)>100000) {
          job.status='paused';job.pausedFrom='watching';
          job.reason='בדיקת תקיעה: בוצע רענון בטוח אחד אך לא הופיעה תשובה להודעת ההמשך. לא נשלחה הודעה כפולה.';
          addEvent(job,job.reason);
          return {ok:true,reload:false,job:await putJob(job)};
        }
        return {ok:true,reload:false,job};
      }
      // A refresh does not send any new message, and may recover a lost DOM update.
      job.safeReloadStage=job.completed;
      job.safeReloadAt=now();
      job.updatedAt=now();
      addEvent(job,'לא התקבלה תשובה להודעת ההמשך במשך שלוש דקות. מבצע רענון בטוח אחד בלי לשלוח שוב.');
      return {ok:true,reload:true,job:await putJob(job)};
    }
    default:throw Error('Command routed to wrong module');
  }
 }
 globalThis.GACWorkerHandlers.push({commands,run});
})();
