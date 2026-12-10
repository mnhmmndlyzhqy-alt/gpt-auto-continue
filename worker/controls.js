/* V10 isolated controls state machine, preserved from V9. */
(() => {
 'use strict';
 const {getJob, putJob, addEvent, now, requireContentTab, updateBadge, normalizeChatUrl, LAST_REPORT_KEY, JOB_KEY, GACJobStore} = globalThis.GACWorkerState;
 const commands = new Set(["PAUSE", "RESUME", "SYNC_PROGRESS", "MANUAL_SYNC", "USE_SMART_MODE", "USE_RESPONSE_MODE", "REATTACH", "STOP", "REPAIR_PAUSED_STAGE", "UNCLEAR_STAGE", "RESUME_STALE_REVIEW", "AUTO_ADOPT_TOTAL"]);
 async function run(msg, sender) {
   switch(msg.command) {
    case 'PAUSE': {
      const job = await getJob(sender, msg);
      if (!job) return { ok: true, job: null };
      if(sender.tab){
        const handoffTarget=sender.tab.id===job.tabId && ['handoff_navigating','handoff_uploading'].includes(job.status) &&
          GACNightEngine.isNewChatUrl(sender.url||sender.tab.url,job.checkpoint?.newChatBase);
        if(!handoffTarget)requireContentTab(sender,job);
      }
      if(sender.tab && msg.expectedUserKey!==undefined && msg.expectedUserKey!==job.expectedUserKey)return {ok:true,ignored:true,job};
      if (['done', 'error', 'paused'].includes(job.status)) return { ok: true, job };
      if (job.status === 'sending') {
        job.status = 'error';
        job.reason = 'ההשהיה התרחשה בזמן השליחה. יש לבדוק אם "המשך" נשלח; המערכת לא תנסה שוב אוטומטית.';
      } else {
        job.pausedFrom = job.status;
        job.pauseKind = sender?.tab ? 'monitor' : 'user';
        job.pauseOrigin={tabId:sender?.tab?.id??msg.tabId??null,
          jobId:job.id,at:now(),kind:job.pauseKind};
        job.status = 'paused';
        job.reason = String(msg.reason || 'המשתמש השהה את המעקב.').slice(0, 300);
        const suggested = msg.suggestion;
        const number = Number(suggested?.completed);
        if (suggested && Number.isInteger(number) && number >= 0 && number < job.total &&
            number !== job.completed &&
            Number(suggested.confidence) >= 0.8 && Math.abs(number - job.completed) <= 3 &&
            /^[a-z]+:/.test(String(suggested.fromKey || ''))) {
          job.syncSuggestion = {
            completed: number,
            evidence: String(suggested.evidence || '').slice(0, 200),
            fromKey: String(suggested.fromKey),
            fingerprint: String(suggested.fingerprint || ''),
            userKey: String(suggested.userKey || ''),
            explicit: suggested.explicit === true
          };
        }
      }
      addEvent(job, job.reason);
      return { ok: true, job: await putJob(job) };
    }
    case 'RESUME': {
      const job = await getJob(sender, msg);
      if (!job) throw new Error('אין מעקב שאפשר להמשיך.');
      if (job.status !== 'paused') throw new Error('אפשר לחדש רק מעקב מושהה.');
      if (['sending','checkpoint_scheduled','awaiting_checkpoint','archive_staging','handoff_ready','handoff_navigating','handoff_uploading','handoff_verifying'].includes(job.pausedFrom)) {
        throw new Error('העברה/שליחה נעצרה במצב לא ודאי. אין חידוש אוטומטי שעלול לדרוס קובץ או לשלוח כפול. בדוק את השיחה והתחל מעקב חדש לאחר אימות.');
      }
      job.status = job.queuedFromKey ? 'scheduled' : 'watching';
      job.schedulerHealth=null;
      if (job.queuedFromKey && job.stageCycle) job.stageCycle.phase='queued';
      job.dueAt = job.queuedFromKey ? now() + job.delayMs : null;
      job.reason = null;
      job.pausedFrom = null;
      job.pauseKind = null;
      job.syncSuggestion = null;
      job.unclearReply = null;
      job.updatedAt = now();
      addEvent(job, 'המעקב חודש.');
      return { ok: true, job: await putJob(job) };
    }
    case 'RESUME_STALE_REVIEW': {
      const job=await getJob(sender,msg);
      if(!job)return {ok:true,ignored:true};
      requireContentTab(sender,job);
      const view=msg.view||{};
      const oldParserPause=/(?:ציפיתי לשלב|חוסר התאמה בין|בתשובה מופיעים סימוני שלבים סותרים|התשובה קצרה מדי|לא ניתן להוכיח שוב ששלב)/.test(String(job.reason||''));
      // Never restart user-paused jobs, uncertain sends, changed chats or old
      // pending ZIP handoffs. This only reopens an OLD parser-only monitor pause.
      const safe=job.status==='paused' && job.pauseKind==='monitor' &&
        job.pausedFrom==='watching' && oldParserPause &&
        !job.token && !job.sendingKind && !job.queuedFromKey &&
        !['queued','checkpoint_queued'].includes(job.stageCycle?.phase) &&
        view.latestUserKey===job.expectedUserKey &&
        view.assistantIsLast===true && view.isGenerating===false &&
        view.hasComposer===true && view.hasDraft===false &&
        view.dialogOpen===false;
      if(!safe)return {ok:true,resumed:false,job};
      job.status='watching';job.reason=null;job.pauseKind=null;
      job.pausedFrom=null;job.syncSuggestion=null;job.unclearReply=null;
      addEvent(job,'שוחזר מעקב שהושהה בגלל פענוח שלבים ישן; אין שליחה עד שתאומת השלמת שלב.');
      return {ok:true,resumed:true,job:await putJob(job)};
    }
    case 'AUTO_ADOPT_TOTAL': {
      const job=await getJob(sender,msg);
      if(!job)return {ok:false,error:'אין מעקב.'};
      requireContentTab(sender,job);
      const total=Number(msg.total);
      if(job.trustedCount || job.autoTotalDiscovery!==true || !['watching','scheduled'].includes(job.status) ||
         !Number.isInteger(total) || total<=job.completed || total>10000 ||
         !['user','assistant'].includes(msg.source) || !msg.evidenceVerified ||
         (job.status==='scheduled' && job.stageCycle?.phase!=='queued') ||
         job.token || job.sendingKind) return {ok:true,adopted:false,job};
      if(job.total===total){job.autoTotalDiscovery=false;return {ok:true,adopted:false,job:await putJob(job)};}
      const old=job.total;job.total=total;job.autoTotalDiscovery=false;
      addEvent(job,`זוהה מספר השלבים של שיחה זו: ${total} (במקום ערך ברירת המחדל ${old}).`);
      return {ok:true,adopted:true,job:await putJob(job)};
    }
    case 'UNCLEAR_STAGE': {
      const job=await getJob(sender,msg);
      if(!job) return {ok:true,ignored:true};
      requireContentTab(sender,job);
      if(job.status!=='watching') return {ok:true,ignored:true};
      const key=String(msg.key||'');
      if(!key || (key===job.lastHandledKey && !job.lastSentUserKey)) return {ok:true,ignored:true};
      if(job.unclearReply?.key===key && job.unclearReply?.reason===String(msg.reason||'לא זוהה סיום שלב ודאי.').slice(0,220)) return {ok:true,ignored:true};
      job.unclearReply={key,at:now(),reason:String(msg.reason||'לא זוהה סיום שלב ודאי.').slice(0,220)};
      addEvent(job,'התשובה הסתיימה, אך עדיין אין הוכחת השלמה בטוחה. המעקב נשאר פעיל וממתין; לא נשלחה הודעה.');
      return {ok:true,job:await putJob(job)};
    }
    case 'REPAIR_PAUSED_STAGE': {
      const job=await getJob(sender,msg);
      if(!job) throw Error('לא נמצא מעקב לשיחה זו.');
      requireContentTab(sender,job);
      if(job.status!=='paused' || msg.userApproved!==true)
        throw Error('שחזור דורש מעקב מושהה ואישור מפורש מהחלונית.');
      if(['sending','checkpoint_scheduled','awaiting_checkpoint','archive_staging',
          'handoff_ready','handoff_navigating','handoff_uploading','handoff_verifying']
          .includes(job.pausedFrom) || job.token || job.sendingKind) {
        throw Error('השליחה או מעבר הפרויקט הקודמים אינם ודאיים; אין להמשיך אוטומטית.');
      }
      const view=msg.view||{},a=view.analysis||{};
      if(!view.key || !view.latestUserKey || !view.fingerprint ||
         !view.assistantIsLast || view.isGenerating || !view.hasComposer ||
         view.hasDraft || view.dialogOpen) {
        throw Error('ChatGPT עדיין עסוק, יש טיוטה או לא ניתן לאמת את התשובה.');
      }
      if(a.decision!=='complete' && a.decision!=='done')
        throw Error('לא זוהתה השלמה ודאית של השלב הבא; המעקב נשאר מושהה. '+String(a.reason||''));
      if(a.advanceTo!==job.completed+1 && !(a.decision==='done' && a.advanceTo===job.total))
        throw Error('נמצאה קפיצה של יותר משלב אחד או חוסר התאמה במונה. אין דילוג אוטומטי.');
      if(Number(a.confidence)<.9 || !['marker','explicit','progress','delivery'].includes(a.source))
        throw Error('רמת הוודאות של שלב העבודה אינה מספיקה לשחזור בטוח.');
      if(job.stageCycle?.phase==='sent' && job.stageCycle.stage===a.advanceTo)
        throw Error('כבר נשלחה הודעה אחרי השלב הזה; לא שולחים שוב.');
      const previous=job.completed;
      job.completed=a.advanceTo;
      job.queuedGoal=null;
      job.lastHandledKey=String(view.key).slice(0,300);
      job.lastHandledUserKey=String(view.latestUserKey).slice(0,300);
      job.expectedUserKey=job.lastHandledUserKey;
      job.queuedFromKey=job.lastHandledKey;
      job.queuedFingerprint=String(view.fingerprint).slice(0,120);
      job.scheduledUserKey=job.lastHandledUserKey;
      job.lastSentUserKey=null;job.lastSentAt=null;job.safeReloadStage=null;
      job.lastStageCompletedAt=now();
      job.unclearReply=null;
      job.token=null;job.sendingKind=null;
      job.reason=null;job.pausedFrom=null;job.pauseKind=null;job.syncSuggestion=null;
      job.stageCycle={stage:job.completed,assistantKey:job.lastHandledKey,
        phase:'queued',queuedAt:now(),sentAt:null};
      if(job.completed>=job.total) {
        job.status='done';job.stageCycle.phase='done';
        job.queuedFromKey=null;job.queuedFingerprint=null;job.scheduledUserKey=null;job.dueAt=null;
        addEvent(job,'אומת שהשלב האחרון הושלם. המעקב נסגר ללא הודעת המשך.');
      } else {
        const checkpoint=job.night?.enabled && (GACNightEngine.shouldCheckpoint(job,job.completed) || job.night.forceAtNext);
        job.status=checkpoint?'checkpoint_scheduled':'scheduled';
        if(checkpoint) {job.stageCycle.phase='checkpoint_queued';job.night.checkpointRequests++;job.night.forceAtNext=false;}
        job.dueAt=now()+Math.max(3000,Number(job.delayMs)||7000);
        addEvent(job,`בוצע תיקון בטוח: שלב ${job.completed} אומת (קודם הוצגו ${previous}). המעקב חודש ומתוזמן לשלב ${job.completed+1}.`);
      }
      return {ok:true,repaired:true,reason:job.status==='done'?'כל השלבים הושלמו.':'סונכרן למצב הנכון; נשלח המשך אחד לאחר ההמתנה.',job:await putJob(job)};
    }
    case 'MANUAL_SYNC': {
      const job=await getJob(sender,msg);
      if(!job)throw Error('לא נמצא מעקב בשיחה זו. אפשר להפעיל מעקב חדש ולאשר את המונה הידני.');
      if(sender?.tab)throw Error('סנכרון ידני מותר רק דרך חלונית התוסף.');
      const data=msg.data||{},snap=data.snapshot||{};
      const total=Number(data.total),completed=Number(data.completed);
      if(msg.tabId!==job.tabId || normalizeChatUrl(msg.url)!==job.chatUrl || snap.chatUrl!==job.chatUrl)
        throw Error('סנכרון ידני חסום: הלשונית או כתובת השיחה אינן תואמות.');
      if(data.userConfirmed!==true || !Number.isInteger(total)||total<1||total>10000||
         !Number.isInteger(completed)||completed<0||completed>total)
        throw Error('יש לאשר את המספרים הידניים ולהזין ערכים תקינים.');
      const unsafe=['sending','checkpoint_scheduled','awaiting_checkpoint','archive_staging',
        'handoff_ready','handoff_navigating','handoff_uploading','handoff_verifying'];
      if(unsafe.includes(job.status) || job.status==='error' || job.token || job.sendingKind ||
         (job.status==='paused' && unsafe.includes(job.pausedFrom)))
        throw Error('המערכת נמצאת בתהליך שליחה/העברה לא ודאי. לא ניתן לדרוס מצב זה ידנית.');
      if(job.status==='scheduled' &&
         (!job.stageCycle || job.stageCycle.phase!=='queued' || job.stageCycle.sentAt))
        throw Error('תזמון קודם אינו מאומת כלא-נשלח. לא נסנכרן על גביו.');
      if(snap.hasComposer!==true || (!data.trustedCount && (snap.hasDraft || snap.dialogOpen || snap.isGenerating)))
        throw Error('הדף עדיין כותב, יש טיוטה או חלונית פתוחה. המתן לפני סנכרון.');
      const kickoff=data.kickoff===true && completed<total && (!data.trustedCount || (!snap.isGenerating && !snap.hasDraft && !snap.dialogOpen));
      if(kickoff && job.lastSentAt && job.completed===completed &&
         job.stageCycle?.phase==='sent' && snap.latestUserKey===job.expectedUserKey)
        throw Error('כבר תועדה שליחת המשך אחרי השלב הזה. אין לשלוח אותה שוב.');
      if(snap.platformWarning)
        throw Error('קיימת אזהרת מערכת ב-ChatGPT. יש לטפל בה לפני המשך.');
      if(kickoff && !data.trustedCount && snap.latestAssistantHasBlocker)
        throw Error('התגובה האחרונה דורשת פעולה או קובץ; אין להתחיל שלב נוסף לפני פתרון הבעיה.');
      const evidence=Number(snap.suggestedCompleted);
      if(kickoff && !data.trustedCount && snap.assistantIsLast && snap.stageState==='completed' &&
          Number.isInteger(evidence) && evidence>completed && Number(snap.stageConfidence)>=.9)
        throw Error('נמצאה עדות שהשלב הבא כבר הושלם. סרוק את המונה לפני ההמשך.');
      const before=job.completed;
      job.total=total;job.completed=completed;
      job.queuedGoal=null;
      if(data.trustedCount&&!job.run){job.trustedCount=true;job.mode='response';job.autoTotalDiscovery=false;job.roundKickoffPending=false;job.roundKickoffQueued=false;}
      if(job.run){job.run.repairPending=kickoff?'kickoff':null;job.run.retryCount=0;job.run.driftCount=0;job.run.siteIssue=null;}
      job.status=completed===total?'done':'watching';
      job.reason=null;job.pausedFrom=null;job.pauseKind=null;
      job.syncSuggestion=null;job.unclearReply=null;job.schedulerHealth=null;
      job.token=null;job.sendingKind=null;
      const handled=!data.trustedCount || (snap.assistantIsLast && !snap.isGenerating);
      job.lastHandledKey=handled?String(snap.key||'').slice(0,300)||null:null;
      job.lastHandledFingerprint=handled?String(snap.fingerprint||'').slice(0,120)||null:null;
      job.lastHandledUserKey=handled?String(snap.latestUserKey||'').slice(0,300)||null:null;
      job.expectedUserKey=String(snap.latestUserKey||'').slice(0,300)||null;
      job.lastSentUserKey=null;job.lastSentAt=null;
      job.queuedFromKey=null;job.queuedFingerprint=null;job.scheduledUserKey=null;
      job.dueAt=null;job.safeReloadStage=null;job.safeReloadAt=null;
      job.stageCycle=null;
      job.manualTransfer={from:null,userDeclared:Boolean(snap.userDeclaration),
        confirmedAt:now(),completed,total,kickoffPending:kickoff && !snap.assistantIsLast && !data.trustedCount,
        kickoffQueued:kickoff && snap.assistantIsLast,
        lastUserProgress:snap.userDeclaration?.raw||''};
      if(job.night?.enabled){job.night.chatStartCompleted=completed;job.night.lastStageAt=now();job.night.lastChangeAt=now();}
      if(kickoff && snap.assistantIsLast && snap.key) {
        job.status='scheduled';job.queuedFromKey=job.lastHandledKey;
        job.queuedFingerprint=String(snap.fingerprint||'').slice(0,120);
        job.scheduledUserKey=job.expectedUserKey;
        job.dueAt=now()+Math.max(3000,Number(job.delayMs)||7000);
        job.stageCycle={stage:completed,assistantKey:job.lastHandledKey,
          phase:'queued',queuedAt:now(),sentAt:null};
      }
      if(completed===total)job.manualTransfer.kickoffPending=false;
      addEvent(job,`סנכרון משתמש מאושר: מ-${before}/${job.total} ל-${completed}/${total}. לא בוצע אימות לקבצי המקור.`);
      if(job.status==='scheduled')addEvent(job,'התחלה ידנית נרשמה; נשלח המשך אחד לאחר ההמתנה.');
      else if(job.manualTransfer.kickoffPending)addEvent(job,'ממתין לתשובה ראשונה לפני הודעת ההמשך.');
      else if(job.status==='done')addEvent(job,'כל השלבים סומנו כהושלמו ידנית; לא נשלחת הודעה נוספת.');
      return {ok:true,job:await putJob(job),manual:true};
    }
    case 'SYNC_PROGRESS': {
      const job = await getJob(sender, msg);
      if (!job || job.status !== 'paused' || !job.syncSuggestion) {
        throw new Error('אין הצעת סנכרון שאפשר לאשר.');
      }
      const suggestion = job.syncSuggestion;
      const newCount = suggestion.completed;
      if (!Number.isInteger(newCount) || newCount < 0 || newCount >= job.total) {
        throw new Error('המספר שהוצע אינו תקין.');
      }
      // A correction is never an excuse to retry an uncertain send.
      if (job.pausedFrom === 'sending') throw new Error('לא ניתן לסנכרן אוטומטית לאחר שליחה שלא אומתה.');
      const previous = job.completed;
      job.completed = newCount;
      job.lastHandledKey = suggestion.fromKey;
      job.lastHandledUserKey = suggestion.userKey;
      job.expectedUserKey = suggestion.userKey;
      job.queuedFromKey = null;
      job.queuedFingerprint = null;
      job.scheduledUserKey = null;
      job.dueAt = null;
      job.syncSuggestion = null;
      job.reason = `המונה סונכרן מ-${previous} ל-${newCount}. המערכת עדיין מושהית; בדוק את שלב ${newCount + 1} לפני חידוש.`;
      job.updatedAt = now();
      addEvent(job, job.reason);
      return { ok: true, job: await putJob(job) };
    }
    case 'USE_RESPONSE_MODE': {
      if(sender?.tab)throw Error('יש לבחור שינוי מצב בחלונית התוסף.');
      const job=await getJob(sender,msg);
      if(!job || job.tabId!==Number(msg.tabId) || normalizeChatUrl(msg.url)!==job.chatUrl)
        throw Error('פתח את השיחה המשויכת למעקב.');
      if(job.run)throw Error('בריצה לפי חלקים המונה מתעד חלקים שהושלמו. אפשר לבחור מצב תשובות במעקב חדש.');
      if(msg.confirmed!==true)throw Error('נדרש אישור לספירה לפי תשובות במקום הוכחת שלבים.');
      if(!['watching','paused'].includes(job.status) || (job.status==='paused'&&job.pausedFrom!=='watching') ||
         job.token || job.sendingKind || job.queuedFromKey || job.dueAt)
        throw Error('יש להמתין לסיום פעולה מתוזמנת או שליחה; המצב לא שונה.');
      job.mode='response';job.unclearReply=null;job.replyDetection=null;job.syncSuggestion=null;
      if(job.status==='watching')job.reason=null;
      job.updatedAt=now();
      addEvent(job,'מצב כל תשובה מלאה הופעל לבקשתך. המונה וההיסטוריה נשמרו; אין דרישה למספר שלב בתשובה.');
      return {ok:true,job:await putJob(job)};
    }
    case 'USE_SMART_MODE': {
      const job = await getJob(sender, msg);
      if (!job) throw new Error('אין מעקב פעיל.');
      if (job.status !== 'paused') throw new Error('יש להשהות קודם את המעקב כדי לשנות מצב.');
      job.mode = 'smart';job.trustedCount=false;
      job.reason = 'מצב חכם הופעל. המשך רק אחרי אימות המונה.';
      job.updatedAt = now();
      addEvent(job, 'שונה למצב חכם בלי צורך בהנחיה מיוחדת.');
      return { ok: true, job: await putJob(job) };
    }
    case 'REATTACH': {
      const job = await getJob(sender, msg);
      if (!job) throw new Error('אין מעקב שאפשר לחבר מחדש.');
      const tabId = Number(msg.data?.tabId);
      const url = normalizeChatUrl(msg.data?.url);
      if (!Number.isInteger(tabId) || tabId < 0 || url !== job.chatUrl) {
        throw new Error('יש לפתוח את אותה שיחה בדיוק כדי לחבר אותה מחדש.');
      }
      if (job.status !== 'paused') throw new Error('יש להשהות את המעקב לפני חיבור ללשונית חדשה.');
      const other=await GACJobStore.byTab(tabId);
      if(other && other.id!==job.id) throw Error('כבר פועל מעקב אחר בלשונית היעד.');
      const oldTabId = job.tabId;
      job.tabId = tabId;
      job.updatedAt = now();
      addEvent(job, 'לשונית השיחה חוברה מחדש. אפשר לחדש את המעקב.');
      await updateBadge(null, oldTabId);
      return { ok: true, job: await putJob(job) };
    }
    case 'STOP': {
      const job = await getJob(sender, msg);
      if (job?.night?.enabled) {await GACJobStore.saveReport(job);await chrome.storage.local.set({[LAST_REPORT_KEY]:job});}
      await GACJobStore.remove(job);
      await updateBadge(null, job?.tabId);
      return { ok: true, job: null };
    }

     default: throw Error('Command routed to the wrong module');
   }
 }
 globalThis.GACWorkerHandlers.push({commands, run});
})();
