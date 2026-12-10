(() => {
  'use strict';
  const {getJob,putJob,addEvent,now,requireContentTab}=GACWorkerState;
  const commands=new Set(['RECOVER_FULL_CHAT','RUN_CHECKPOINT_READY','SAVE_RECOVERY_FILE']);

  function stop(job,reason){
    job.pausedFrom=job.status;
    job.status='paused';
    job.pauseKind='context-full';
    job.dueAt=null;
    job.reason=reason;
    addEvent(job,reason);
    return putJob(job);
  }

  function defer(job,msg,reason){
    job.status='scheduled';
    job.run.nextCheckpoint=job.completed+3;
    job.run.checkpointBackoff=job.completed+3;
    job.dueAt=now()+job.delayMs;
    job.queuedFromKey=String(msg.assistantKey||'').slice(0,300);
    job.queuedFingerprint=String(msg.fingerprint||'').slice(0,120);
    job.scheduledUserKey=job.expectedUserKey;
    job.stageCycle={stage:job.completed,assistantKey:job.queuedFromKey,phase:'queued',queuedAt:now(),sentAt:null};
    job.schedulerHealth=null;
    addEvent(job,'נקודת השחזור נדחתה: '+reason+' ממשיכים בחלק הבא בשיחה הקיימת.');
    return putJob(job);
  }

  async function run(msg,sender){
    const job=await getJob(sender,msg);
    if(!job)return {ok:true,ignored:true};
    requireContentTab(sender,job);

    if(msg.command==='RECOVER_FULL_CHAT'||msg.command==='RUN_CHECKPOINT_READY'){
      const planned=msg.command==='RUN_CHECKPOINT_READY';
      if(!['watching','scheduled','checkpoint_scheduled','awaiting_checkpoint'].includes(job.status) ||
         job.completed>=job.total || job.token || job.sendingKind || (job.sendIntent && !job.sendIntent.receipt))
        return {ok:true,ignored:true,job};
      if(planned ? (!job.run || job.status!=='awaiting_checkpoint' || !job.checkpoint?.run ||
          msg.latestUserKey!==job.checkpoint.sentUserKey || !msg.assistantKey || !msg.fingerprint ||
          msg.assistantKey===job.checkpoint.fromAssistantKey) : !GACNightEngine.isChatFull(msg.alert))
        return {ok:true,ignored:true,job};
      const prefix='השיחה הגיעה למגבלת האורך. ';
      if(!planned && (job.night?.recoverFullChat===false || msg.hasDraft || job.lastContextRecoveryAtStage===job.completed)){
        const reason=job.night?.recoverFullChat===false?'המעבר האוטומטי כבוי.':
          msg.hasDraft?'יש טיוטה בשיחה המקורית.':'כבר בוצע מעבר בשלב הזה; המעקב הושהה.';
        return {ok:true,job:await stop(job,prefix+reason)};
      }
      if(!msg.latestUserKey || (job.expectedUserKey && msg.latestUserKey!==job.expectedUserKey))
        return {ok:true,job:await stop(job,prefix+'לא ניתן לאמת את ההודעה האחרונה של המעקב.')};
      await GACTransactionGuard.verifyLiveTab(job,sender);
      const summary=planned?GACRunEngine.readCheckpoint(job,msg.text):null;
      if(planned && (!summary || msg.folderSet))return {ok:true,job:await defer(job,msg,
        msg.folderSet?'התוצרים חולקו למספר קבצים. לא מעבירים לשיחה אחרת בלי סט שחזור שלם.':'חסר תקציר שחזור תקין.')};
      const file=GACNightEngine.outputLink(msg.file);
      const name=file?.name;
      const pending=job.pendingBackup;
      if(file && pending && pending.fileKey===msg.file.fileKey && pending.sourceChatUrl===job.chatUrl && now()-pending.at<60000)
        return {ok:true,pending:true};
      const backup=job.backups?.find(entry=>entry.sourceChatUrl===job.chatUrl && entry.fileKey===msg.file?.fileKey && entry.name===name);
      const text=planned?[summary,String(msg.context||'').slice(-1800)].join('\n\n'):
        [job.run?.brief,String(msg.context||'').trim().slice(-5000)].filter(Boolean).join('\n\n').slice(-6800);
      const old=job.checkpoint;
      const cachedId=backup?.id || (!msg.file && old?.transferId && old.atCompleted===job.completed?old.transferId:null);
      const cached=cachedId?await GACVault.info(cachedId):null;
      const reuse=cached?.status==='complete';
      const textOnly=Boolean(job.run && !file && !reuse && !msg.folderSet && !GACRunEngine.requiresFile(job));
      if(planned && !file && !reuse && !textOnly)return {ok:true,job:await defer(job,msg,'חסר קובץ עבודה עדכני.')};
      if(!text || msg.folderSet || (!file && !reuse && !textOnly))
        return {ok:true,job:await stop(job,prefix+'אין קובץ עדכני והקשר זמין להעברה. אפשר לפתוח שיחה חדשה ולצרף את הקובץ ידנית.')};
      if(file?.sandbox && !reuse && !chrome.downloads?.search)return {ok:true,job:planned?
        await defer(job,msg,'מנגנון הורדת הקובץ אינו זמין.'):await stop(job,prefix+'אין גישה למנגנון ההורדה של הדפדפן לקישור הקובץ.')};
      const transferId=textOnly?null:reuse?cachedId:crypto.randomUUID();
      if(planned)job.run.brief=summary;
      job.checkpoint={recovery:true,run:Boolean(job.run),planned,textOnly,atCompleted:job.completed,sourceChatUrl:job.chatUrl,
        sourceUserKey:msg.latestUserKey,text,filename:cached?.name||name,transferId,
        assistantKey:msg.assistantKey,fingerprint:msg.fingerprint,
        fileHref:!reuse&&!file?.sandbox?file?.href:null,downloadRequestedAt:!reuse&&file?.sandbox?now():null,fileSize:cached?.size||0};
      job.status=reuse||textOnly?'handoff_ready':'archive_staging';
      job.queuedGoal=null;
      job.dueAt=null;
      job.reason=null;
      addEvent(job,`מכינים מעבר לשיחה חדשה מחלק ${job.completed+1}${textOnly?' עם תקציר שחזור.':` עם ${job.checkpoint.filename}.`}`);
      return {ok:true,clickDownload:Boolean(!reuse&&file?.sandbox),job:await putJob(job)};
    }

    const cp=job.checkpoint;
    if(job.status!=='archive_staging' || !cp?.recovery || cp.transferId!==msg.transferId)
      return {ok:true,ignored:true,job};
    try {
      let href=cp.fileHref;
      if(cp.downloadRequestedAt){
        href=await GACVault.browserDownloadUrl(cp);
        if(!href)return {ok:true,pending:true};
      }
      const meta=await GACVault.info(cp.transferId)||await GACVault.downloadRecoveryFile(cp.transferId,cp.filename,href);
      if(meta.status!=='complete')throw Error('הקובץ לא נשמר בשלמותו.');
      cp.fileSize=meta.size;
      delete cp.fileHref;
      job.status='handoff_ready';
      addEvent(job,`הקובץ ${meta.name} נשמר ומוכן לצירוף לשיחה החדשה.`);
      return {ok:true,job:await putJob(job)};
    } catch(e) {
      if(cp.planned)return {ok:true,job:await defer(job,cp,'הורדת קובץ השחזור לא הושלמה.')};
      return {ok:true,job:await stop(job,'לא הצלחתי לשמור את הקובץ האחרון. '+String(e.message||e).slice(0,220))};
    }
  }

  GACWorkerHandlers.push({commands,run});
})();
