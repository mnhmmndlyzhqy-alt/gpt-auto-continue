/* V10 isolated handoff state machine, preserved from V9. */
(() => {
 'use strict';
 const {getJob, putJob, addEvent, now, requireContentTab, updateBadge, normalizeChatUrl, LAST_REPORT_KEY, JOB_KEY, GACJobStore} = globalThis.GACWorkerState;
 const commands = new Set(["CONFIRM_NEW_CHAT_SETTINGS", "ACQUIRE_HANDOFF", "GET_ARCHIVE_INFO", "EXPORT_ARCHIVE_CHUNK", "VAULT_INFO", "VAULT_READ", "HANDOFF_UPLOAD_RESULT", "HANDOFF_VERIFIED"]);
 async function run(msg, sender) {
   switch(msg.command) {
    case 'CONFIRM_NEW_CHAT_SETTINGS': {
      const job=await getJob(sender, msg);
      if(!job || job.status!=='handoff_navigating')
        throw Error('אין מעבר פעיל שממתין לאימות ההגדרות.');
      if(sender.tab?.id!==job.tabId ||
         !GACNightEngine.isNewChatUrl(sender.url||sender.tab?.url,job.checkpoint?.newChatBase))
        throw Error('אימות הגדרות הגיע מלשונית או משיחה לא נכונה.');
      if(msg.confirmed!==true || !['chat','chat-inferred'].includes(msg.mode) || msg.effort!=='extra-high')
        throw Error('לא אומתו Chat רגיל ו-Extra High.');
      job.checkpoint.uiVerifiedAt=now();
      job.checkpoint.uiVerifiedMode=msg.mode;
      job.checkpoint.uiVerifiedEffort='extra-high';
      addEvent(job,'השיחה החדשה: Chat רגיל ו-Extra High אומתו בממשק לפני צירוף ZIP.');
      return {ok:true,job:await putJob(job)};
    }
    case 'ACQUIRE_HANDOFF': {
      const job=await getJob(sender, msg); if(!job) throw Error('אין מעקב.');
      if(sender.tab?.id!==job.tabId || !GACNightEngine.isNewChatUrl(sender.url||sender.tab?.url,job.checkpoint?.newChatBase))
        throw Error('המסך אינו שיחה חדשה צפויה, לא העליתי קובץ.');
      const recovery=job.checkpoint?.recovery===true;
      if(job.status!=='handoff_navigating' || (!recovery && !job.night?.autoHandoff)) return {ok:true,ready:false,job};
      const live=await chrome.tabs.get(job.tabId);
      if(!GACNightEngine.isNewChatUrl(live?.url,job.checkpoint.newChatBase))throw Error('לשונית היעד כבר אינה בשיחה החדשה.');
      if(!recovery && (!job.checkpoint?.uiVerifiedAt || now()-job.checkpoint.uiVerifiedAt>60000 ||
         job.checkpoint.uiVerifiedEffort!=='extra-high' ||
         !['chat','chat-inferred'].includes(job.checkpoint.uiVerifiedMode)))
        throw Error('העברת הפרויקט לא תתחיל לפני אימות Chat רגיל ו-Extra High.');
      const meta=job.checkpoint.textOnly?null:await GACVault.info(job.checkpoint?.transferId);
      if(!job.checkpoint.textOnly && meta?.status!=='complete') throw Error('קובץ הגיבוי אינו זמין.');
      job.status='handoff_uploading';job.token=crypto.randomUUID();job.updatedAt=now();
      const prompt=job.checkpoint.run?[
        `GAC HANDOFF ${job.token} — שיחת המשך לפרויקט קיים.`,
        `שיחת המקור ${job.checkpoint.sourceChatUrl}. הושלמו ${job.completed} מתוך ${job.total}.`,
        meta?`פתח את ${meta.name} המצורף ובדוק שהוא זמין לפני העבודה.`:'השתמש בתקציר השחזור ובהחלטות שלמטה.',
        GACRunEngine.partPrompt(job),job.checkpoint.text
      ].join('\n\n'):recovery?GACNightEngine.recoveryPrompt(job,meta.name,job.token):GACNightEngine.handoffPrompt(job,meta.name);
      return {ok:true,ready:true,token:job.token,meta,job:await putJob(job),prompt};
    }
    case 'GET_ARCHIVE_INFO': {
      if(msg.backupId)return GACOutputBackups.inspect(msg,sender);
      const job=(await getJob(sender, msg)) || (await GACJobStore.reportByUrl(msg.url)) || null;
      if(!job?.checkpoint?.transferId) return {ok:true,meta:null};
      const meta=await GACVault.info(job.checkpoint.transferId);
      return {ok:true,meta:meta?.status==='complete'?meta:null};
    }
    case 'EXPORT_ARCHIVE_CHUNK': {
      if(msg.backupId)return GACOutputBackups.inspect(msg,sender);
      const job=(await getJob(sender, msg)) || (await GACJobStore.reportByUrl(msg.url)) || null;
      if(!job?.checkpoint?.transferId) throw Error('אין ארכיון לייצוא.');
      const meta=await GACVault.info(job.checkpoint.transferId);
      if(meta?.status!=='complete') throw Error('קובץ הגיבוי אינו שמור בשלמותו.');
      if(sender.tab) throw Error('ייצוא גיבוי זמין רק מממשק ההרחבה עצמו.');
      return {ok:true,meta,data:await GACVault.chunk(job.checkpoint.transferId,Number(msg.index))};
    }
    case 'VAULT_INFO': {
      const job=await getJob(sender, msg);if(!job) throw Error('אין מעקב.');
      if(sender.tab?.id!==job.tabId || !['handoff_uploading','handoff_navigating'].includes(job.status)) throw Error('לא ניתן לקרוא קובץ מחוץ להעברת שיחה.');
      return {ok:true,meta:await GACVault.info(job.checkpoint?.transferId)};
    }
    case 'VAULT_READ': {
      const job=await getJob(sender, msg);if(!job) throw Error('אין מעקב.');
      if(sender.tab?.id!==job.tabId || job.status!=='handoff_uploading' || msg.token!==job.token) throw Error('קריאת קובץ לא מורשית.');
      return {ok:true,data:await GACVault.chunk(job.checkpoint.transferId,Number(msg.index))};
    }
    case 'HANDOFF_UPLOAD_RESULT': {
      const job=await getJob(sender, msg);if(!job) throw Error('אין מעקב.');
      if(sender.tab?.id!==job.tabId || job.status!=='handoff_uploading' || msg.token!==job.token) throw Error('תשובת העברת שיחה לא תקינה.');
      const chatUrl=GACNightEngine.normalizeSourceUrl(msg.chatUrl);
      const live=await chrome.tabs.get(job.tabId);
      if(msg.success!==true || !chatUrl || chatUrl!==GACNightEngine.normalizeSourceUrl(live?.url) || chatUrl===job.checkpoint?.sourceChatUrl || !msg.userKey) {
        job.status='paused';job.reason='לא אומתו צירוף הקובץ וקבלת הודעת ההמשך בשיחה החדשה. '+String(msg.reason||'').slice(0,170);
        job.pausedFrom='handoff_uploading';
      } else if(job.checkpoint?.recovery) {
        const receipt=String(msg.userKey).slice(0,300);
        job.chatUrl=chatUrl;
        job.status='watching';
        if(!job.checkpoint.planned&&!job.checkpoint.drift)job.lastContextRecoveryAtStage=job.completed;
        if(job.run){
          job.run.chatStartCompleted=job.completed;
          job.run.nextCheckpoint=job.completed+job.run.interval;
          job.run.checkpoints=(job.run.checkpoints||0)+1;
          job.run.driftCount=0;
          job.run.siteIssue=null;
        }
        job.checkpoint.handoffUserKey=receipt;
        delete job.checkpoint.text;
        job.expectedUserKey=receipt;
        job.lastHandledUserKey=null;
        job.lastHandledKey=null;
        job.lastHandledFingerprint=null;
        job.lastSentUserKey=null;
        job.lastSentAt=null;
        job.scheduledUserKey=null;
        job.queuedFromKey=null;
        job.queuedFingerprint=null;
        job.queuedMessage=null;
        job.manualTransfer=null;
        job.roundKickoffPending=false;
        job.roundKickoffQueued=false;
        job.replyDetection=null;
        job.schedulerHealth=null;
        job.stageCycle=null;
        if(job.night){
          job.night.handoffs=(job.night.handoffs||0)+1;
          job.night.chatStartCompleted=job.completed;
          job.night.lastChangeAt=now();
        }
        addEvent(job,`נקודת השחזור נשלחה בשיחה החדשה. ממתינים לתשובת חלק ${job.completed+1}.`);
      } else {
        job.chatUrl=chatUrl;job.status='handoff_verifying';
        job.checkpoint.handoffUserKey=String(msg.userKey||'');
        job.checkpoint.handoffSentAt=now();
        job.expectedUserKey=job.checkpoint.handoffUserKey;
        job.lastHandledUserKey=job.checkpoint.handoffUserKey;
        job.lastHandledKey=null;
        job.queuedFromKey=null;job.queuedFingerprint=null;
        addEvent(job,'קובץ ZIP נצפה בשיחה החדשה והודעת האימות נשלחה. ממתינים לאישור קריאת הקובץ.');
      }
      job.token=null;job.updatedAt=now();
      if(job.status==='paused') addEvent(job,job.reason);
      return {ok:true,job:await putJob(job)};
    }
    case 'HANDOFF_VERIFIED': {
      const job=await getJob(sender, msg);if(!job) throw Error('אין מעקב.');requireContentTab(sender,job);
      if(job.status!=='handoff_verifying') return {ok:true,ignored:true,job};
      if(String(msg.latestUserKey||'')!==job.checkpoint?.handoffUserKey) throw Error('הודעת אימות אינה מתאימה לשיחה החדשה.');
      if(!GACNightEngine.isHandoffVerified(msg.text) ||
        !job.checkpoint?.zipSha256 ||
        GACNightEngine.extractVerificationHash(msg.text)!==job.checkpoint.zipSha256) {
        job.status='paused';job.reason='השיחה החדשה לא הצליחה לאמת פתיחת קובץ הפרויקט וטביעת SHA-256 תואמת. אין המשך אוטומטי ללא אימות.';
        addEvent(job,job.reason);return {ok:true,job:await putJob(job)};
      }
      job.lastHandledKey=String(msg.key||'');
      job.lastHandledUserKey=job.checkpoint.handoffUserKey;
      job.scheduledUserKey=job.checkpoint.handoffUserKey;
      job.queuedFromKey=String(msg.key||'');
      job.queuedFingerprint=String(msg.fingerprint||'');
      job.status='scheduled';job.dueAt=now()+job.delayMs;
      job.stageCycle = {stage:job.completed, assistantKey:String(msg.key||''),
        phase:'queued',queuedAt:now(),sentAt:null};
      job.night.handoffs++;job.night.chatStartCompleted=job.completed;
      job.night.lastChangeAt=now();job.updatedAt=now();
      addEvent(job,`מעבר שיחה מספר ${job.night.handoffs} הושלם. ממשיכים משלב ${job.completed+1}, עם ZIP מצורף.`);
      return {ok:true,job:await putJob(job)};
    }

     default: throw Error('Command routed to the wrong module');
   }
 }
 globalThis.GACWorkerHandlers.push({commands, run});
})();
