(() => {
  'use strict';
  const {getJob,putJob,addEvent,now,requireContentTab}=GACWorkerState;
  const monitored=['watching','scheduled','checkpoint_scheduled','awaiting_checkpoint'];

  async function stop(job,kind,reason){
    job.pausedFrom=job.status;
    job.status='paused';job.pauseKind=kind;job.reason=reason;
    addEvent(job,reason);
    return {ok:true,job:await putJob(job)};
  }

  async function recoverDrift(job,msg){
    const run=job.run;
    if(run.driftAt===job.completed)return stop(job,'run-stalled','הדיווח על מספר החלק סותר שוב את ההתקדמות גם אחרי מעבר שיחה.');
    const backup=job.backups?.find(item=>item.fileKey===run.lastFileKey);
    if(GACRunEngine.requiresFile(job) && !backup){
      if(run.lastFileKey && job.pendingBackup?.fileKey===run.lastFileKey && now()-job.pendingBackup.at<65000)
        return {ok:true,pending:true,job};
      return stop(job,'run-needs-input','דיווחי החלק סותרים שוב את המונה, וקובץ השחזור מהחלק המאומת האחרון עדיין חסר.');
    }
    const text=GACRunEngine.handoffText(job,msg.userContext);
    if(!text)return stop(job,'run-needs-input','התקדמות החלקים אינה עקבית וההנחיות המקוריות אינן זמינות להעברה.');
    run.driftAt=job.completed;
    job.checkpoint={recovery:true,run:true,drift:true,textOnly:!backup,atCompleted:job.completed,
      sourceChatUrl:job.chatUrl,sourceUserKey:job.expectedUserKey,text,
      transferId:backup?.id||null,filename:backup?.name||null,fileSize:backup?.size||0};
    job.status='handoff_ready';job.dueAt=null;job.queuedGoal=null;run.repairPending=null;
    addEvent(job,`שני דיווחים סתרו את המונה. ממשיכים בשיחה חדשה מחלק ${job.completed+1} לפי מצב השחזור השמור.`);
    return {ok:true,job:await putJob(job)};
  }

  async function planNextAttempt(job,msg,result){
    const run=job.run;
    if(result==='input')return stop(job,'run-needs-input',`חלק ${job.completed+1} מחכה לקובץ, מידע או אישור מהותי שצוין בשיחה.`);
    if(result==='drift' && run.driftCount>=1)return recoverDrift(job,msg);
    if(run.retryCount>=GACRunEngine.MAX_PART_RETRIES)
      return stop(job,'run-stalled',`חלק ${job.completed+1} עדיין חסר דיווח סיום תקין לאחר שני ניסיונות ממוקדים.`);
    const at=now();
    const ts=Number(msg.responseSettledAt);
    const anchor=Number.isFinite(ts)&&ts>=at-30000&&ts<=at?ts:at;
    run.repairPending=result==='drift'||result==='size'?result:run.started?'retry':'kickoff';
    job.status='scheduled';job.lastAnswerSettledAt=anchor;
    job.dueAt=Math.max(at+150,anchor+Number(job.delayMs||1000));
    job.queuedFromKey=String(msg.key).slice(0,300);
    job.queuedFingerprint=String(msg.fingerprint).slice(0,120);
    job.scheduledUserKey=job.expectedUserKey;
    job.stageCycle={stage:job.completed,assistantKey:job.queuedFromKey,phase:'queued',queuedAt:at,sentAt:null};
    job.schedulerHealth=null;
    addEvent(job,result==='drift'?`דיווח החלק אינו תואם לחלק ${job.completed+1}. מבקשים תיקון לפי המונה.`:
      `מתוזמנת בקשה ממוקדת לחלק ${job.completed+1}.`);
    return {ok:true,job:await putJob(job)};
  }

  async function siteStatus(msg,sender){
    const job=await getJob(sender,msg);
    if(!job?.run)return {ok:true,ignored:true};
    requireContentTab(sender,job);
    if(!monitored.includes(job.status) || job.token || job.sendingKind || (job.sendIntent?.token&&!job.sendIntent.receipt))
      return {ok:true,ignored:true,job};
    const record=job.run.siteIssue;
    if(msg.clear===true){
      if(!record?.active)return {ok:true,ignored:true,job};
      record.active=false;
      addEvent(job,'השירות חזר לפעול. המעקב ממשיך מהחלק הנוכחי.');
      return {ok:true,job:await putJob(job)};
    }
    if(msg.latestUserKey!==job.expectedUserKey || !GACRunEngine.isTransient(msg.text) || GACRunEngine.isRestricted(msg.text))
      return {ok:true,ignored:true,job};
    const at=now();
    if(!record){
      job.run.siteIssue={active:true,since:at,reloadAt:null};
      addEvent(job,'זוהתה תקלה זמנית. ממתינים לחידוש השירות.');
      return {ok:true,job:await putJob(job)};
    }
    if(!record.active){
      record.active=true;record.since=at;
      if(record.reloadAt)record.reloadAt=at;
      return {ok:true,job:await putJob(job)};
    }
    const action=GACRunEngine.transientAction(record,at);
    if(action==='stop')return stop(job,'run-stalled','התקלה הזמנית נשארה אחרי המתנה ורענון אחד. אפשר להמשיך לאחר שהשירות חוזר.');
    if(action==='reload' && !msg.hasDraft && !msg.dialogOpen && !msg.isGenerating && msg.online!==false){
      await GACTransactionGuard.verifyLiveTab(job,sender);
      record.reloadAt=at;
      addEvent(job,'מרעננים את הדף פעם אחת כדי לשחזר את החיבור.');
      await putJob(job);
      try{await chrome.tabs.reload(job.tabId);}
      catch(error){return stop(job,'run-stalled','הרענון לא הושלם. '+String(error.message||error).slice(0,150));}
    }
    return {ok:true,job};
  }

  GACWorkerHandlers.push({commands:new Set(['RUN_SITE_STATUS']),run:siteStatus});
  globalThis.GACRunHealth=Object.freeze({planNextAttempt});
})();
