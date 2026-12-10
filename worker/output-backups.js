(() => {
  'use strict';
  const {getJob,putJob,requireContentTab,addEvent,now,GACJobStore}=GACWorkerState;
  const running=new Set();
  const limit=3;

  async function reserve(msg,sender){
    const job=await getJob(sender,msg);
    if(!job)return {ok:true,ignored:true};
    requireContentTab(sender,job);
    const file=GACNightEngine.outputLink(msg.file);
    const fileKey=String(msg.file?.fileKey||'');
    if(!file || !/^[a-z0-9:-]{2,100}$/i.test(fileKey) || job.autoBackups===false ||
       !['watching','scheduled','checkpoint_scheduled','done'].includes(job.status) ||
       (file.sandbox&&!chrome.downloads?.search) || job.backupAttemptKeys?.includes(fileKey))
      return {ok:true,ignored:true,job};
    const at=now();
    if(job.pendingBackup && at-job.pendingBackup.at<60000)return {ok:true,pending:true,job};
    job.backupAttemptKeys=[fileKey,...(job.backupAttemptKeys||[])].slice(0,12);
    job.pendingBackup={id:crypto.randomUUID(),fileKey,at,sourceChatUrl:job.chatUrl,
      filename:file.name,href:file.sandbox?null:file.href,downloadRequestedAt:file.sandbox?at:null};
    return {ok:true,ready:true,clickDownload:file.sandbox,job:await putJob(job)};
  }

  async function capture(msg,sender,locked){
    const pending=await locked(async()=>{
      const job=await getJob(sender,msg);
      if(!job)return null;
      requireContentTab(sender,job);
      const file=job.pendingBackup;
      if(!file || file.id!==msg.id || file.sourceChatUrl!==job.chatUrl || running.has(file.id))return null;
      running.add(file.id);
      return {...file,jobId:job.id};
    });
    if(!pending)return {ok:true,ignored:true};

    let meta;
    let error;
    try {
      try {
        const href=pending.href||await GACVault.browserDownloadUrl(pending);
        if(!href)return {ok:true,pending:true};
        // The network transfer runs outside the tab's message queue.
        meta=await GACVault.info(pending.id)||await GACVault.downloadRecoveryFile(pending.id,pending.filename,href);
        if(meta?.status!=='complete')throw Error('הקובץ לא נשמר בשלמותו.');
      } catch(e){error=String(e.message||e).slice(0,170);}

      const result=await locked(async()=>{
        const job=await GACJobStore.byId(pending.jobId);
        if(!job || job.tabId!==sender.tab?.id || job.pendingBackup?.id!==pending.id)
          return {ok:true,remove:error?[]:[pending.id]};
        job.pendingBackup=null;
        if(error){
          addEvent(job,`גיבוי ${pending.filename} לא נשמר. ${error}`);
          return {ok:true,job:await putJob(job),remove:[]};
        }
        const backups=job.backups||[];
        const duplicate=backups.find(entry=>entry.sha256===meta.sha256 && entry.name===meta.name);
        if(duplicate){
          // Keep the association to the latest answer so it can be reused after the link expires.
          job.backups=[{...duplicate,fileKey:pending.fileKey,at:now(),sourceChatUrl:pending.sourceChatUrl},
            ...backups.filter(entry=>entry.id!==duplicate.id)];
          return {ok:true,job:await putJob(job),remove:[pending.id]};
        }
        const entry={id:pending.id,name:meta.name,size:meta.size,sha256:meta.sha256,at:now(),
          fileKey:pending.fileKey,sourceChatUrl:pending.sourceChatUrl};
        job.backups=[entry,...backups].slice(0,limit);
        addEvent(job,`נשמר גיבוי מקומי של ${meta.name}.`);
        return {ok:true,job:await putJob(job),remove:backups.slice(limit-1)
          .filter(item=>item.id!==job.checkpoint?.transferId).map(item=>item.id)};
      });
      await Promise.allSettled(result.remove.map(id=>GACVault.removeFile(id)));
      return {ok:true,job:result.job};
    } finally {running.delete(pending.id);}
  }

  async function list(msg,sender){
    if(sender.tab)throw Error('רשימת הגיבויים זמינה בחלונית התוסף.');
    const chat=GACJobStore.norm(msg.url);
    if(!chat)return [];
    const current=await getJob(sender,msg);
    const archived=await GACJobStore.reportByUrl(chat,job=>Boolean(job.backups?.length || job.checkpoint?.transferId));
    const jobs=[current?.chatUrl===chat?current:null,archived].filter(Boolean);
    const entries=[];
    for(const job of jobs){
      entries.push(...(job.backups||[]));
      const cp=job.checkpoint;
      if(cp?.transferId){
        const meta=await GACVault.info(cp.transferId);
        if(meta?.status==='complete')entries.push({id:cp.transferId,name:meta.name,size:meta.size,at:meta.createdAt});
      }
    }
    return [...new Map(entries.map(entry=>[entry.id,entry])).values()].sort((a,b)=>b.at-a.at);
  }

  async function inspect(msg,sender){
    if(sender.tab)throw Error('הגיבוי זמין להורדה מחלונית התוסף.');
    const id=String(msg.backupId);
    const chat=GACJobStore.norm(msg.url);
    const owns=job=>job?.chatUrl===chat && (job.checkpoint?.transferId===id || job.backups?.some(entry=>entry.id===id));
    const current=await getJob(sender,msg);
    if(!chat || (!owns(current) && !await GACJobStore.reportByUrl(chat,owns)))throw Error('הגיבוי שנבחר אינו שייך לשיחה.');
    const meta=await GACVault.info(id);
    if(meta?.status!=='complete')throw Error('הגיבוי אינו זמין עוד.');
    return {ok:true,meta,...(msg.command==='EXPORT_ARCHIVE_CHUNK'?{data:await GACVault.chunk(id,Number(msg.index))}:{})};
  }

  GACWorkerHandlers.push({commands:new Set(['RESERVE_OUTPUT_BACKUP','GET_FILE_BACKUPS']),run:async(msg,sender)=>{
    if(msg.command==='RESERVE_OUTPUT_BACKUP')return reserve(msg,sender);
    return {ok:true,backups:await list(msg,sender)};
  }});
  globalThis.GACOutputBackups=Object.freeze({capture,inspect});
})();
