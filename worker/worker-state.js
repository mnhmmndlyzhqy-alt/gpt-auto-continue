/* Shared worker primitives. Domain handlers don't manipulate global job state. */
(() => {
  'use strict';
  const JOB_KEY=GACJobStore.LEGACY_KEY;
  const LAST_REPORT_KEY='gacNightLastReportV7';
  const now=()=>Date.now();
  const normalizeChatUrl=GACJobStore.norm;
  const getJob=async(sender,msg)=>{
    const job=await GACJobStore.resolve(sender,msg);
    if(job && GACAuditPolicy.sanitize(job).changed){
      await GACJobStore.save(job);
      await GACJobStore.badge(job);
    }
    return job;
  };
  const addEvent=(job,message)=>{
    const evt={at:now(),text:message};
    job.events=[evt,...(job.events||[])].slice(0,12);
    if(job.night?.enabled) job.night.events=[...(job.night.events||[]),evt].slice(-220);
  };
  const updateBadge=(job,tabIdOverride)=>GACJobStore.badge(job,tabIdOverride);
  const putJob=async job=>{job.updatedAt=now();await GACJobStore.save(job);await updateBadge(job);return job;};
  const requireContentTab=(sender,job)=>{
    if(!sender?.tab || sender.tab.id!==job.tabId) throw Error('הבקשה הגיעה מלשונית אחרת.');
    if(normalizeChatUrl(sender.url||sender.tab.url)!==job.chatUrl) throw Error('זו אינה שיחת היעד.');
  };
  globalThis.GACWorkerState=Object.freeze({JOB_KEY,LAST_REPORT_KEY,now,normalizeChatUrl,
    getJob,putJob,addEvent,updateBadge,requireContentTab,GACJobStore});
  globalThis.GACWorkerHandlers=[];
})();
