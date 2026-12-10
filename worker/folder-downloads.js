(() => {
  'use strict';
  const {getJob,putJob,requireContentTab,addEvent,now,GACJobStore}=GACWorkerState;
  const commands=new Set(['RESERVE_OUTPUT_FOLDER','OUTPUT_FOLDER_TICK']);
  const eligible=['watching','scheduled','checkpoint_scheduled','awaiting_checkpoint','done'];

  async function reserve(job,msg){
    if(!job.run || !eligible.includes(job.status) || msg.latestUserKey!==job.expectedUserKey || !msg.key || !msg.fingerprint)
      return {ok:true,ignored:true,job};
    const previous=job.folderTask;
    if(previous?.key===msg.key && previous.fingerprint===msg.fingerprint)return {ok:true,job};
    if(previous && previous.files.some(file=>file.status==='waiting'||file.status==='queued'))return {ok:true,busy:true,job};
    const plan=GACFolderPlan.parse(msg.text);
    if(!plan||plan.invalid)return {ok:true,invalid:true,job};
    if(!chrome.downloads?.download)return {ok:true,invalid:true,job};
    const links=Array.isArray(msg.links)?msg.links.slice(0,64).map(GACNightEngine.outputLink).filter(Boolean):[];
    const path=`GPT Auto Continue/${plan.root}-${job.id.slice(0,8)}`;
    const files=[];
    for(const row of plan.files){
      const matching=links.filter(link=>link.name===row.name);
      if(matching.length!==1)return {ok:true,invalid:true,job};
      const {href,sandbox}=matching[0];
      files.push({name:row.name,href,sandbox,destination:`${path}/${row.path}`,status:'queued'});
    }
    job.run.folderSetSeen=true;
    job.run.outputSeen=true;
    job.folderTask={key:String(msg.key).slice(0,300),fingerprint:String(msg.fingerprint).slice(0,120),
      path,chatUrl:job.chatUrl,files};
    addEvent(job,`מכינים ${files.length} קבצים בתיקייה ${path}.`);
    return {ok:true,job:await putJob(job)};
  }

  async function poll(job){
    const task=job.folderTask;
    if(!job.run||!task||task.chatUrl!==job.chatUrl||!eligible.includes(job.status))return {ok:true,ignored:true,job};
    const file=task.files.find(item=>item.status==='waiting'||item.status==='queued');
    if(!file)return {ok:true,job};
    let click;
    try {
      if(file.status==='queued'){
        file.status='waiting';file.startedAt=now();
        if(file.sandbox){
          if(!chrome.downloads?.onDeterminingFilename)throw Error('הדפדפן אינו תומך במיקום קבצים מהקישור הזה.');
          click={name:file.name,href:file.href};
        }else{
          file.downloadId=await chrome.downloads.download({url:file.href,filename:file.destination,conflictAction:'uniquify',saveAs:false});
        }
      }else{
        const downloads=await chrome.downloads.search(file.sandbox?{startedAfter:new Date(file.startedAt).toISOString()}:{id:file.downloadId});
        const matches=file.sandbox?downloads.filter(item=>GACJobStore.norm(item.referrer)===task.chatUrl &&
          GACFolderPlan.destinationMatches(item.filename,file.destination)):downloads;
        if(matches.length>1)throw Error('זוהתה יותר מהורדה אחת לנתיב הזה.');
        const item=matches[0];
        if(item?.state==='complete'){
          if(!GACFolderPlan.destinationMatches(item.filename,file.destination))throw Error('מיקום ההורדה בפועל אינו תואם את הנתיב המבוקש.');
          if(!GACNightEngine.fileUrl(item.finalUrl||item.url))throw Error('הקובץ הופנה לכתובת שאינה נתמכת.');
          if(item.mime==='text/html' && !/\.html?$/i.test(file.destination))throw Error('השרת החזיר דף HTML במקום הקובץ המבוקש.');
          file.status='done';delete file.href;
        }else if(item?.state==='in_progress' && item.bytesReceived>Number(file.bytesReceived||0)){
          file.bytesReceived=item.bytesReceived;file.lastProgressAt=now();
        }else if(item?.state==='interrupted'||now()-(file.lastProgressAt||file.startedAt)>120000)throw Error('ההורדה לא הושלמה.');
        else return {ok:true,pending:true,job};
      }
    }catch(error){
      file.status='failed';file.error=String(error.message||error).slice(0,170);delete file.href;
    }
    if(task.files.every(item=>item.status==='done'||item.status==='failed')){
      const complete=task.files.filter(item=>item.status==='done').length;
      const summary={path:task.path,complete,total:task.files.length,at:now()};
      job.folders=[summary,...(job.folders||[]).filter(item=>item.path!==summary.path)].slice(0,3);
      addEvent(job,`אומתו ${complete} מתוך ${task.files.length} הורדות בתיקייה ${task.path}.`);
    }
    return {ok:true,click,job:await putJob(job)};
  }

  chrome.downloads?.onDeterminingFilename?.addListener((item,suggest)=>{
    const chat=GACJobStore.norm(item.referrer);
    const name=GACNightEngine.safeFileName(item.filename);
    const started=Date.parse(item.startTime);
    if(!chat||!name||!GACNightEngine.fileUrl(item.finalUrl||item.url))return;
    void GACJobStore.all().then(jobs=>{
      const matches=jobs.flatMap(job=>job.chatUrl===chat && job.folderTask?.chatUrl===chat && eligible.includes(job.status)?
        job.folderTask.files.filter(file=>file.sandbox&&file.status==='waiting'&&
          file.name===name&&started>=file.startedAt&&started-file.startedAt<=120000):[]);
      if(matches.length===1)suggest({filename:matches[0].destination,conflictAction:'uniquify'});
      else suggest();
    }).catch(()=>suggest());
    return true;
  });

  GACWorkerHandlers.push({commands,run:async(msg,sender)=>{
    const job=await getJob(sender,msg);
    if(!job)return {ok:true,ignored:true};
    requireContentTab(sender,job);
    return msg.command==='RESERVE_OUTPUT_FOLDER'?reserve(job,msg):poll(job);
  }});
})();
