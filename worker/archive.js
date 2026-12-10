/* V10 isolated archive state machine, preserved from V9. */
(() => {
 'use strict';
 const {getJob, putJob, addEvent, now, requireContentTab, updateBadge, normalizeChatUrl, LAST_REPORT_KEY, JOB_KEY, GACJobStore} = globalThis.GACWorkerState;
 const commands = new Set(["ACQUIRE_CHECKPOINT_SEND", "CHECKPOINT_READY", "VAULT_FETCH", "VAULT_BEGIN", "VAULT_PUT", "VAULT_FINISH", "OPEN_NEW_CHAT"]);
 async function run(msg, sender) {
   switch(msg.command) {
    case 'ACQUIRE_CHECKPOINT_SEND': {
      const job = await getJob(sender, msg);
      if (!job) throw Error('אין מעקב פעיל.');
      requireContentTab(sender,job);
      if (job.status !== 'checkpoint_scheduled' || now() < job.dueAt) return {ok:true,ready:false,job};
      const stageEvidence=['explicit','marker','progress','delivery','artifact','reconcile-chain']
        .includes(job.evidence?.source) && Number(job.evidence?.confidence)>=.9;
      if(job.mode==='smart' && !stageEvidence){
        // A legacy weak stage cannot trigger an unsolicited ZIP checkpoint.
        // Unlike a normal continue, ZIP transfers are not silently retried.
        job.pausedFrom='checkpoint_scheduled';job.status='paused';job.pauseKind='weak-checkpoint-evidence';
        job.reason='The pending ZIP checkpoint lacks verified stage-completion evidence. No automatic message was sent.';
        addEvent(job,job.reason);
        return {ok:true,ready:false,job:await putJob(job)};
      }
      if (String(msg.currentUserKey||'') !== String(job.scheduledUserKey||'')) {
        return {ok:true,ready:false,reason:'await-manual-turn',job};
      }
      await GACTransactionGuard.verifyLiveTab(job,sender);
      const checkpointToken=crypto.randomUUID();
      GACTransactionGuard.prepare(job,'checkpoint',checkpointToken);
      job.status='sending'; job.sendingKind='checkpoint'; job.token=checkpointToken;job.sendStartedAt=now(); job.updatedAt=now();
      return {ok:true,ready:true,token:job.token,prompt:job.run?GACRunEngine.checkpointPrompt(job):GACNightEngine.checkpointPrompt(job),job:await putJob(job)};
    }
    case 'CHECKPOINT_READY': {
      const job=await getJob(sender, msg);
      if (!job) throw Error('אין מעקב.'); requireContentTab(sender,job);
      if (job.status !== 'awaiting_checkpoint') return {ok:true,ignored:true,job};
      if (String(msg.userKey||'') !== String(job.checkpoint?.sentUserKey||'') ||
          String(msg.assistantKey||'') === String(job.checkpoint?.fromAssistantKey||'')) {
        throw Error('תשובת נקודת השחזור אינה שייכת לבקשת הגיבוי.');
      }
      if (!GACNightEngine.isCheckpointReady(msg.text)) {
        job.status='paused'; job.reason='המודל לא אישר שיצר ZIP מלא. אין מעבר אוטומטי בלי גיבוי.';
        addEvent(job,job.reason); return {ok:true,job:await putJob(job)};
      }
      const filename=GACNightEngine.safeZipName(msg.zipName);
      if (!filename || !/^https:\/\//.test(String(msg.zipHref||''))) {
        job.status='paused'; job.reason='אין קישור HTTPS נגיש ל-ZIP החדש בתשובת הגיבוי. לא ניתן לבצע מעבר אוטומטי בטוח.';
        addEvent(job,job.reason); return {ok:true,job:await putJob(job)};
      }
      job.checkpoint.text=String(msg.text||'').slice(0,14000);
      job.checkpoint.filename=filename;
      job.checkpoint.zipHref=String(msg.zipHref||'').slice(0,2000);
      job.checkpoint.replyKey=String(msg.assistantKey||'');
      job.checkpoint.transferId=job.id.replace(/[^A-Za-z0-9_-]/g,'')+'_'+job.completed+'_'+crypto.randomUUID().replace(/-/g,'');
      job.status='archive_staging'; job.updatedAt=now();
      addEvent(job,`גיבוי שלב ${job.completed} דווח כזמין: ${filename}. בודק הורדה ושמירה מקומית.`);
      return {ok:true,job:await putJob(job)};
    }
    case 'VAULT_FETCH': {
      const job=await getJob(sender, msg); if(!job) throw Error('אין מעקב.'); requireContentTab(sender,job);
      if(job.status!=='archive_staging' || msg.transferId !== job.checkpoint?.transferId) throw Error('הורדה לא אושרה.');
      try {
        const m=await GACVault.download(msg.transferId,job.checkpoint.filename,job.checkpoint.zipHref);
        if(job.night?.previousZipSha256===m.sha256 && job.completed>Number(job.night?.previousZipAtStage||0)) {
          job.status='paused';job.pausedFrom='archive_staging';job.reason='קובץ ה-ZIP זהה לגיבוי הקודם למרות שהושלמו שלבים נוספים. ייתכן שזוהתה גרסה ישנה; עצרתי.';
          addEvent(job,job.reason);return {ok:false,error:job.reason,job:await putJob(job)};
        }
        if(Number(job.night?.previousZipFilesCount||0)>=5 &&
           m.filesCount < Math.floor(Number(job.night.previousZipFilesCount)*0.75)) {
          job.status='paused';job.pausedFrom='archive_staging';
          job.reason=`בגיבוי הקודם היו ${job.night.previousZipFilesCount} קבצים ובחדש רק ${m.filesCount}. ייתכן שהגיבוי אינו מלא; אין מעבר אוטומטי.`;
          addEvent(job,job.reason);return {ok:false,error:job.reason,job:await putJob(job)};
        }
        job.status='handoff_ready'; job.checkpoint.zipSize=m.size; job.checkpoint.zipSha256=m.sha256 || ''; job.checkpoint.zipFilesCount=m.filesCount||0; job.night.zipTransfers++;
        job.night.previousZipSha256=m.sha256;job.night.previousZipAtStage=job.completed;job.night.previousZipFilesCount=m.filesCount||0;
        job.night.lastChangeAt=now();job.updatedAt=now();
        addEvent(job,`ZIP מגיבוי שלב ${job.completed} הורד ונשמר מקומית (${Math.round(m.size/1048576)}MB).`);
        return {ok:true,job:await putJob(job)};
      } catch(e) {
        job.status='paused'; job.reason='לא הצלחתי לשמור את קובץ הפרויקט העדכני: '+String(e.message||e).slice(0,240);
        job.pausedFrom='archive_staging';addEvent(job,job.reason);
        return {ok:false,error:job.reason,job:await putJob(job)};
      }
    }
    case 'VAULT_BEGIN': {
      const job=await getJob(sender, msg); if(!job) throw Error('אין מעקב.'); requireContentTab(sender,job);
      if(job.status!=='archive_staging' || msg.transferId !== job.checkpoint?.transferId) throw Error('העברת ZIP לא אושרה.');
      const m=await GACVault.init(msg.transferId,job.checkpoint.filename,Number(msg.size));
      return {ok:true,meta:m};
    }
    case 'VAULT_PUT': {
      const job=await getJob(sender, msg); if(!job) throw Error('אין מעקב.'); requireContentTab(sender,job);
      if(job.status!=='archive_staging' || msg.transferId !== job.checkpoint?.transferId) throw Error('העברת קובץ לא מאושרת.');
      return {ok:true, result:await GACVault.putChunk(msg.transferId,Number(msg.index),msg.data)};
    }
    case 'VAULT_FINISH': {
      const job=await getJob(sender, msg); if(!job) throw Error('אין מעקב.'); requireContentTab(sender,job);
      if(job.status!=='archive_staging' || msg.transferId !== job.checkpoint?.transferId) throw Error('אין גיבוי להעברה.');
      await GACVault.finish(msg.transferId);
      // Chunk staging does not yet independently validate CRC, file list and SHA.
      // Refuse handoff here rather than allowing an unverified transfer path.
      job.status='paused'; job.reason='העברת מקטעים אינה מאומתת; השתמש בהורדה מאובטחת של ZIP.';
      addEvent(job,job.reason); return {ok:false,error:job.reason,job:await putJob(job)};
    }
    case 'OPEN_NEW_CHAT': {
      const job=await getJob(sender, msg); if(!job) throw Error('אין מעקב.'); requireContentTab(sender,job);
      if(job.status!=='handoff_ready') return {ok:true,ignored:true,job};
      if(job.checkpoint?.recovery && msg.latestUserKey!==job.checkpoint.sourceUserKey){
        if(job.run)return {ok:true,ignored:true,reason:'await-manual-turn',job};
        throw Error('ההודעה בשיחת המקור השתנתה לפני המעבר.');
      }
      await GACTransactionGuard.verifyLiveTab(job,sender);
      if(!job.checkpoint?.textOnly && (await GACVault.info(job.checkpoint?.transferId))?.status!=='complete')
        throw Error('קובץ הפרויקט אינו שמור בשלמותו.');
      const newChatBase=GACNightEngine.newChatBase(job.checkpoint.sourceChatUrl);
      if (!newChatBase) throw Error('לא ניתן לזהות שיחת יעד תקינה.');
      job.checkpoint.newChatBase=newChatBase;
      job.checkpoint.uiVerifiedAt=0; job.checkpoint.uiVerifiedMode=null; job.checkpoint.uiVerifiedEffort=null;
      job.status='handoff_navigating'; job.updatedAt=now();
      addEvent(job,'מעביר לשיחה חדשה לאחר שמירת הקובץ במאגר המקומי של התוסף.');
      await putJob(job);
      try { await chrome.tabs.update(job.tabId,{url:newChatBase}); }
      catch(e) { job.status='paused';job.reason='פתיחת שיחה חדשה נכשלה: '+(e.message||e);addEvent(job,job.reason);await putJob(job); }
      return {ok:true,job};
    }

     default: throw Error('Command routed to the wrong module');
   }
 }
 globalThis.GACWorkerHandlers.push({commands, run});
})();
