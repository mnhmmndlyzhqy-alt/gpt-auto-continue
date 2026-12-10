/* V10 isolated night state machine, preserved from V9. */
(() => {
 'use strict';
 const {getJob, putJob, addEvent, now, requireContentTab, updateBadge, normalizeChatUrl, LAST_REPORT_KEY, JOB_KEY, GACJobStore} = globalThis.GACWorkerState;
 const commands = new Set(["NIGHT_HEARTBEAT", "ENABLE_NIGHT", "REQUEST_HANDOFF_AT_NEXT_STAGE"]);
 async function run(msg, sender) {
   switch(msg.command) {
    case 'NIGHT_HEARTBEAT': {
      const job=await getJob(sender, msg);if(!job || !job.night?.enabled) return {ok:true,ignored:true};
      if(sender.tab?.id!==job.tabId) throw Error('דיווח פעילות מלשונית לא מוכרת.');
      if(!['watching','scheduled','checkpoint_scheduled','awaiting_checkpoint','handoff_verifying'].includes(job.status)) return {ok:true,ignored:true};
      // The chat can be mid-answer for a long time; track actual DOM changes, not only our stage count.
      if(msg.changed === true) {
        job.night.lastChangeAt=now();job.night.backgroundIdle=false;
        job.updatedAt=now();await putJob(job);
      } else if(msg.background===true) {
        // A background tab can be throttled or discarded by Chrome. Missing a
        // DOM pulse is not a reason to pause it when another chat is active.
        if(!job.night.backgroundIdle){job.night.backgroundIdle=true;await putJob(job);}
        return {ok:true,backgroundWaiting:true};
      } else if(job.night.backgroundIdle===true) {
        // Give a reactivated tab a fresh idle window to hydrate its DOM.
        job.night.backgroundIdle=false;job.night.lastChangeAt=now();
        await putJob(job);
      } else if(now()-(job.night.lastChangeAt||job.createdAt)>job.night.idleMinutes*60000) {
        job.pausedFrom=job.status;job.status='paused';job.reason=`לא זוהה שינוי בתשובה במשך ${job.night.idleMinutes} דקות. עצרתי כדי לא להיתקע בלילה.`;
        addEvent(job,job.reason);await putJob(job);
      }
      return {ok:true};
    }
    case 'ENABLE_NIGHT': {
      const job=await getJob(sender, msg);if(!job) throw Error('אין מעקב פעיל.');
      if(sender.tab || !['watching','scheduled','paused','done'].includes(job.status))
        throw Error('אפשר לשמור הגדרות דרך חלונית התוסף כשהמעקב לא נמצא באמצע שליחה או העברה.');
      const was=job.night;
      const settings=GACNightEngine.params(msg.data||{},job.completed);
      if(was?.enabled&&settings.enabled) {
        Object.assign(settings, {
          originalCompleted:was.originalCompleted, chatStartCompleted:was.chatStartCompleted,
          startedAt:was.startedAt, lastStageAt:was.lastStageAt,lastChangeAt:was.lastChangeAt,
          handoffs:was.handoffs,checkpointRequests:was.checkpointRequests,
          zipTransfers:was.zipTransfers,sentMessages:was.sentMessages,
          events:was.events||[],forceAtNext:was.forceAtNext||false,
          previousZipSha256:was.previousZipSha256||'',previousZipAtStage:was.previousZipAtStage||0,
          previousZipFilesCount:was.previousZipFilesCount||0
        });
      }
      job.night=settings;
      if(typeof msg.data?.smartGoals==='boolean')job.smartGoals=msg.data.smartGoals;
      if(typeof msg.data?.autoBackups==='boolean')job.autoBackups=msg.data.autoBackups;
      if(job.smartGoals===false && job.queuedGoal){
        job.queuedGoal=null;job.queuedFromKey=null;job.queuedFingerprint=null;job.scheduledUserKey=null;
        job.stageCycle=null;job.dueAt=null;
        if(job.status==='scheduled')job.status='watching';
      }
      job.updatedAt=now();addEvent(job,'הגדרות האוטומציה נשמרו.');
      return {ok:true,job:await putJob(job)};
    }
    case 'REQUEST_HANDOFF_AT_NEXT_STAGE': {
      const job=await getJob(sender, msg);if(!job) throw Error('אין מעקב פעיל.');
      if (!job.night?.enabled) throw Error('יש להפעיל מצב לילה קודם.');
      if (job.status!=='watching' && job.status!=='scheduled') throw Error('העברה תתבצע רק בגבול שלב.');
      job.night.forceAtNext=true;
      addEvent(job,'העברת שיחה תתבצע אוטומטית לאחר השלב הבא שיזוהה כגמור.');
      return {ok:true,job:await putJob(job)};
    }

     default: throw Error('Command routed to the wrong module');
   }
 }
 globalThis.GACWorkerHandlers.push({commands, run});
})();
