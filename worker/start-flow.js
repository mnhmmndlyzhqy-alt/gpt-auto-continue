/* V10 isolated domain: start-flow */
(() => {
 'use strict';
 const {getJob,putJob,addEvent,now,requireContentTab,updateBadge,normalizeChatUrl,LAST_REPORT_KEY,JOB_KEY,GACJobStore} = globalThis.GACWorkerState;
 const commands=new Set(["START","MANUAL_HANDOFF_READY"]);
 async function run(msg,sender) {
  switch(msg.command) {
    case 'START': {
      if(sender?.tab && Number(msg.data?.tabId)!==sender.tab.id) throw Error('התחלת מעקב בלשונית אחרת נחסמה.');
      const active = await getJob(sender, msg);
      const duplicates = await GACJobStore.byUrl(msg.data?.url);
      if (duplicates.some(j=>j.tabId!==Number(msg.data?.tabId)&&!['done','error'].includes(j.status)))
        throw Error('כבר קיים מעקב לשיחה זו בלשונית אחרת. פתח שיחה נפרדת או חבר מחדש את המעקב הקיים.');
      const movingFromOldChat=!!(active && normalizeChatUrl(msg.data?.url)!==active.chatUrl);
      // A fresh, independent project is NOT a manual transfer of the old one.
      // If the user reused a tab, preserve the original job in a background tab
      // instead of blocking all further chats or silently replacing its state.
      const replaceOldTracker=msg.data?.replaceOldTracker===true;
      if(replaceOldTracker && msg.data?.manualAuthority!==true)
        throw Error('כדי להעביר את אותו הפרויקט ולא להפעיל מעקב נפרד, יש לאשר גם את מונה ההתקדמות הידני.');
      const independentFork=movingFromOldChat && !replaceOldTracker;
      if(movingFromOldChat && !independentFork) {
        // Explicit manual SAME-PROJECT handoffs retain the V10.3 confirmation
        // and cannot silently destroy an in-flight send or archive.
        const safeOld=active.status==='paused' &&
          !['sending','checkpoint_scheduled','awaiting_checkpoint','archive_staging',
            'handoff_ready','handoff_navigating','handoff_uploading','handoff_verifying']
            .includes(active.pausedFrom) && !active.token && !active.sendingKind;
        if(!safeOld)
          throw Error('זו העברה של אותו פרויקט. יש להשהות בבטחה את המעקב הישן ולאשר את המונה; לחלופין, פתח פרויקט עצמאי בלי לסמן העברה ידנית.');
      }
      if (active && !independentFork && !['paused','done','error'].includes(active.status)) {
        throw new Error('כבר קיים מעקב פעיל בשיחה זו. לא אחליף אותו כדי לא לאבד את מונה השלבים.');
      }
      const data = msg.data || {};
      const url = normalizeChatUrl(data.url);
      const total = Number(data.total);
      let completed = Number(data.completed);
      const tabId = Number(data.tabId);
      const delaySec = Number(data.delaySec);
      if (!url) throw new Error('פתח שיחת ChatGPT שמורה (כתובת שמכילה /c/).');
      let liveTab;
      try {liveTab=await chrome.tabs.get(tabId);}catch(_) {throw Error('לשונית המעקב כבר נסגרה.');}
      if(normalizeChatUrl(liveTab?.url)!==url || liveTab.discarded || liveTab.frozen)
        throw Error('השיחה בלשונית השתנתה או הלשונית אינה זמינה; אין להתחיל מעקב על דף שגוי.');
      if (!Number.isInteger(tabId) || tabId < 0) throw new Error('לא זוהתה לשונית.');
      if (!Number.isInteger(total) || total < 1 || total > 10000) throw new Error('מספר השלבים חייב להיות בין 1 ל-10,000.');
      if (!Number.isInteger(completed) || completed < 0 || completed >= total) throw new Error('מספר השלבים שהושלמו אינו תקין.');
      if (!Number.isInteger(delaySec) || delaySec < 1 || delaySec > 60) throw new Error('השהייה חייבת להיות בין שנייה אחת ל-60 שניות.');
      if (!['smart', 'response', 'marker'].includes(data.mode)) throw new Error('מצב הפעלה לא מוכר.');
      const snapshot = data.snapshot || {};
      if(snapshot.chatUrl && normalizeChatUrl(snapshot.chatUrl)!==url)
        throw Error('צילום מצב השיחה אינו תואם לדף הפתוח. רענן את החלונית.');
      const run=GACRunEngine.create(data.run,completed,now());
      const trustedCount=!run && data.trustedCount===true;
      const manualAuthority = data.manualAuthority === true || data.trustedCount===true;
      if(snapshot.platformWarning)throw Error('קיימת אזהרת מערכת או מגבלת שימוש ב-ChatGPT. יש לטפל בה לפני הפעלת המעקב.');
      if (manualAuthority && !trustedCount && data.manualConfirmed !== true)
        throw new Error('אישור התקדמות ידנית חסר. סמן שאתה מאשר את המונה שהזנת.');
      if (manualAuthority && snapshot.chatUrl !== url)
        throw new Error('ההצהרה הידנית אינה שייכת לשיחה הפתוחה. רענן אותה.');
      if (manualAuthority && !snapshot.latestUserKey)
        throw new Error('לא נמצאה הודעה שלך בשיחה החדשה. כתוב קודם את פרטי ההתקדמות וצירף את קובץ הפרויקט.');
      if (!snapshot.hasAssistant && !snapshot.isGenerating && !manualAuthority && !snapshot.latestUserKey) {
        throw new Error('עדיין לא נמצאה הודעת פרויקט בשיחה החדשה. שלח את הבקשה הראשונה ונסה שוב; אין צורך להמתין לכל התשובה.');
      }
      // A blank ChatGPT composer frequently has no Send button. During generation,
      // the Send control is replaced with Stop. Neither means the connection is broken.
      // Check for Send only AFTER we have filled the composer and confirmed generation ended.
      if (snapshot.hasComposer === false) {
        throw new Error('שדה הכתיבה של ChatGPT לא נמצא. פתח את בדיקת החיבור ורענן את השיחה.');
      }
      const includeLast = data.includeLast === true;
      const responseTail=String(snapshot.latestAssistantTail||snapshot.latestAssistantText||'');
      const readyDelivery=!run && includeLast && snapshot.assistantIsLast &&
        GACRunEngine.report({completed,total},responseTail,snapshot.latestProjectFile)==='done';
      const evidenceStage = Number(snapshot.suggestedCompleted);
      const reliable = !run && data.mode === 'smart' && snapshot.suggestedCompleted !== null && snapshot.suggestedCompleted !== undefined &&
        Number.isInteger(evidenceStage) && Number(snapshot.stageConfidence) >= 0.89 &&
        ['completed', 'working'].includes(snapshot.stageState) &&
        (!snapshot.suggestedTotal || Number(snapshot.suggestedTotal) === total) &&
        snapshot.assistantIsLast === true;
      const originalCompleted = completed;
      // A one-stage error with strong stage evidence can be corrected without
      // skipping multiple steps. Larger discrepancies require a manual review.
      if (!manualAuthority && reliable && Math.abs(evidenceStage - completed) > 1) {
        throw new Error(`בשיחה יש ראיה ל-${evidenceStage} שלבים שהושלמו, אך הוזנו ${completed}. סרוק שוב ואמת את המונה לפני ההפעלה.`);
      }
      if (!manualAuthority && reliable && Math.abs(evidenceStage - completed) === 1) completed = evidenceStage;
      if (completed >= total) {
        throw new Error('לפי העדכון האחרון כל השלבים הושלמו. אין צורך לשלוח "המשך".');
      }
      const manualKickoff = !run && !readyDelivery && (trustedCount ? (data.manualTransferSelected ? data.manualKickoff===true : includeLast) : manualAuthority && data.manualKickoff === true);
      // If the first assistant message is still generating, wait; the content
      // monitor queues a single kickoff only after the response is final.
      if (manualKickoff && !trustedCount && (snapshot.hasDraft || snapshot.dialogOpen))
        throw new Error('קיימת טיוטה או חלונית אישור. לא ניתן לתזמן המשך מעליהן.');
      if (manualKickoff && !trustedCount && snapshot.latestAssistantHasBlocker)
        throw new Error('התשובה האחרונה מבקשת פעולה או מדווחת על תקלה; לא נשלח המשך לפני שתטפל בה.');
      if (manualKickoff && !trustedCount && snapshot.assistantIsLast && snapshot.stageState==='completed' &&
          evidenceStage > completed && Number(snapshot.stageConfidence) >= .9)
        throw new Error('התשובה כבר מדווחת על סיום שלב מתקדם יותר. סרוק את המונה לפני חידוש כדי לא לדלג עליו.');
      const kickoffNow=manualKickoff && snapshot.assistantIsLast && !!snapshot.key && !snapshot.isGenerating && (trustedCount || (!snapshot.hasDraft && !snapshot.dialogOpen));
      const responseShortcutSafe=data.mode!=='response'||(!GACStageEngine.responseNeedsUser(responseTail)&&!GACStageEngine.responseProjectDone(responseTail,total));
      const lastComplete = !run && responseShortcutSafe && !manualAuthority && !snapshot.isGenerating && includeLast && snapshot.assistantIsLast &&
        (data.mode !== 'marker' || snapshot.stageSource === 'marker') &&
        snapshot.stageState === 'completed' && Number(snapshot.stageConfidence) >= 0.9 &&
        evidenceStage === completed;
      const ignoreLast = Boolean(!readyDelivery && snapshot.key && !snapshot.isGenerating &&
        (!includeLast || lastComplete || (!run && manualAuthority)));
      const job = {
        id: crypto.randomUUID(), version: 10, tabId, chatUrl: url,
        total, completed, mode: run?'smart':trustedCount?'response':data.mode, trustedCount, delayMs: delaySec * 1000,
        run,
        smartGoals:data.smartGoals!==false, autoBackups:data.autoBackups!==false,
        autoTotalDiscovery:!run && !trustedCount && data.autoTotalDiscovery===true,
        status: (lastComplete || kickoffNow) ? 'scheduled' : 'watching',
        schedulerHealth:null,
        lastHandledKey: ignoreLast ? String(snapshot.key) : null,
        lastHandledFingerprint: ignoreLast ? String(snapshot.fingerprint||'') : null,
        lastHandledUserKey: ignoreLast ? String(snapshot.latestUserKey || '') : null,
        lastSentUserKey: null, expectedUserKey: String(snapshot.latestUserKey || ''),
        initialUserTextHash: GACTurnIdentity.fingerprint(snapshot.latestUserText),
        queuedFromKey: (lastComplete || kickoffNow) ? String(snapshot.key) : null,
        queuedFingerprint: (lastComplete || kickoffNow) ? String(snapshot.fingerprint || '') : null,
        scheduledUserKey: (lastComplete || kickoffNow) ? String(snapshot.latestUserKey || '') : null,
        dueAt: (lastComplete || kickoffNow) ? now() + delaySec * 1000 : null,
        token: null, reason: null, pausedFrom: null, syncSuggestion: null,
        createdAt: now(), updatedAt: now(), events: [],
        night: GACNightEngine.params(data.night || {enabled:false, every:10, idleMinutes:90}, completed),
        checkpoint: null, sendingKind: null, lastSentAt: null, autoMessageRekeys: 0, verifiedAutoSends: 0,
        initialCompleted: completed, lastStageCompletedAt: null, recoveredStage: null,
        evidence:lastComplete?{source:String(snapshot.stageSource||'unknown'),
          confidence:Number(snapshot.stageConfidence)||0,decision:'complete'}:null,
        stageCycle: (lastComplete || kickoffNow) ? { stage: completed, assistantKey: String(snapshot.key),
          phase: 'queued', queuedAt: now(), sentAt: null } : null,
        manualTransfer:manualAuthority?{
          from: movingFromOldChat && replaceOldTracker ? active.chatUrl : null,
          userDeclared:Boolean(snapshot.userDeclaration),
          confirmedAt:now(),completed,total,
          kickoffPending:manualKickoff && !kickoffNow && !trustedCount,
          kickoffQueued:kickoffNow,
          lastUserProgress:snapshot.userDeclaration?.raw||''
        }:null,
        monitor: {at: now(), event: 'start'}, safeReloadStage: null, safeReloadAt: null
      };
      if (originalCompleted !== completed) {
        addEvent(job, `השלבים שהושלמו סונכרנו אוטומטית מ-${originalCompleted} ל-${completed} על סמך התשובה האחרונה.`);
      }
      addEvent(job, `המעקב התחיל: ${completed} הושלמו. ${completed + 1} הוא השלב הבא מתוך ${total}.`);
      if (lastComplete) addEvent(job, `שלב ${completed} כבר הסתיים. נקבעה שליחה יחידה של "המשך" לשלב ${completed + 1}.`);
      if(manualAuthority) addEvent(job,`התקדמות משתמש אושרה ידנית: ${completed}/${total}. לא בוצע אימות לקבצי הפרויקט.`);
      if(kickoffNow) addEvent(job,`מעבר ידני: תוזמן "המשך" אחד לאחר שהמשתמש אישר את המונה.`);
      if(manualKickoff && !kickoffNow) addEvent(job,'המעקב ממתין לתשובה הראשונה בשיחה החדשה לפני שליחת הודעת התחלה אחת.');
      // All numbers, DOM snapshot and user declarations were validated BEFORE
      // opening a background tab or modifying any persisted tracking record.
      // Terminal jobs are archived and replaced without allocating a tab.
      let parked=null;
      if(independentFork && active && !['done','error'].includes(active.status))
        parked=await GACTabIsolation.createBackgroundFor(active,tabId,url);
      if(parked) addEvent(job,`שיחה עצמאית נפתחה. המעקב הקודם נשמר בלשונית רקע ${parked.tabId}.`);
      try {
        if(parked){
          await GACJobStore.save(parked.job);
          await updateBadge(parked.job);
        }else if(active){
          if(movingFromOldChat || ['done','error'].includes(active.status))
            await GACJobStore.saveReport(active);
          await GACJobStore.remove(active);
        }
        const saved=await putJob(job);
        return {ok:true,job:saved,previousChatTabId:parked?.tabId??null,
          separateTracking:!!independentFork};
      }catch(e){
        // Storage or badge failures must not silently lose the previous job.
        // Roll back the second job and the old binding, whether this was an
        // independent fork or an explicitly approved same-project transfer.
        try{await GACJobStore.remove(job);}catch(_){}
        if(active)try{await GACJobStore.save(active);}catch(_){}
        if(parked)await GACTabIsolation.discardUncommittedTab(parked.tabId);
        try{await GACJobStore.badgeForTab(tabId);}catch(_){}
        throw e;
      }
    }
    case 'MANUAL_HANDOFF_READY': {
      const job=await getJob(sender,msg);
      if(!job)return {ok:false,error:'אין מעקב.'};
      requireContentTab(sender,job);
      if(job.status!=='watching' || !job.manualTransfer?.kickoffPending ||
         job.token || job.sendingKind || job.lastSentAt ||
         msg.isGenerating || !msg.assistantIsLast || msg.hasDraft || msg.dialogOpen ||
         !msg.key || !msg.latestUserKey || msg.latestUserKey!==job.expectedUserKey)
        return {ok:true,ready:false,job};
      job.lastHandledKey=String(msg.key).slice(0,300);
      job.lastHandledUserKey=String(msg.latestUserKey).slice(0,300);
      job.queuedFromKey=job.lastHandledKey;
      job.queuedFingerprint=String(msg.fingerprint||'').slice(0,120);
      job.scheduledUserKey=job.lastHandledUserKey;
      job.status='scheduled';job.dueAt=now()+job.delayMs;
      job.stageCycle={stage:job.completed,assistantKey:job.lastHandledKey,phase:'queued',queuedAt:now(),sentAt:null};
      job.manualTransfer.kickoffPending=false;
      job.manualTransfer.kickoffQueued=true;
      addEvent(job,'התשובה הראשונה של שיחת ההעברה הסתיימה. תוזמן המשך ראשון ללא ספירת שלב נוסף.');
      return {ok:true,ready:true,job:await putJob(job)};
    }
    default:throw Error('Command routed to wrong module');
  }
 }
 globalThis.GACWorkerHandlers.push({commands,run});
})();
