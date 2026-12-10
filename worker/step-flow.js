/* V10 isolated domain: step-flow */
(() => {
 'use strict';
 const {getJob,putJob,addEvent,now,requireContentTab,updateBadge,normalizeChatUrl,LAST_REPORT_KEY,JOB_KEY,GACJobStore} = globalThis.GACWorkerState;
 const commands=new Set(["STAGE_FINISHED", "RUN_REPORT", "QUEUE_GOAL", "DROP_QUEUED_GOAL", "QUEUE_STAGE_AUDIT", "ACQUIRE_SEND", "SEND_RESULT", "REKEY_AUTO_MESSAGE", "REKEY_STABLE_INITIAL", "ACK_LEGACY_AUDIT_DRAFT"]);
 function settledAt(msg,at){
   const observed=Number(msg.responseSettledAt);
   return Number.isFinite(observed)&&observed>=at-30000&&observed<=at+1000?observed:at;
 }
 function goalPrompt(job){
   const text=GACGoalEngine.prompt(job.queuedGoal);
   return job.run?`${text}\n${GACRunEngine.statusRules(job.completed+1)}`:text;
 }
 async function run(msg,sender) {
  switch(msg.command) {
    case 'QUEUE_GOAL': {
      const job=await getJob(sender,msg);
      if(!job)return {ok:true,ignored:true};
      requireContentTab(sender,job);
      const goal=GACGoalEngine.find(msg.text);
      if(job.status!=='watching' || job.completed>=job.total || msg.completedBefore!==job.completed ||
         msg.latestUserKey!==job.expectedUserKey || msg.assistantIsLast!==true || msg.isGenerating!==false ||
         msg.hasDraft!==false || !msg.key || !msg.fingerprint || job.token || job.sendingKind ||
         (job.sendIntent?.token && !job.sendIntent.receipt) || GACCompletionState.identity(job,msg)!=='new' ||
         !GACGoalEngine.eligible(job,goal) || GACStageEngine.responseNeedsUser(msg.text))
        return {ok:true,ignored:true,job};
      const clock=now();
      const settled=Number(msg.responseSettledAt);
      const anchor=Number.isFinite(settled)&&settled>=clock-30000&&settled<=clock?settled:clock;
      job.queuedGoal=goal;
      job.lastAnswerSettledAt=anchor;
      job.status='scheduled';
      job.dueAt=Math.max(clock+150,anchor+Number(job.delayMs||1000));
      job.queuedFromKey=String(msg.key).slice(0,300);
      job.queuedFingerprint=String(msg.fingerprint).slice(0,120);
      job.scheduledUserKey=job.expectedUserKey;
      job.stageCycle={stage:job.completed,assistantKey:job.queuedFromKey,phase:'queued',queuedAt:clock,sentAt:null};
      job.schedulerHealth=null;
      addEvent(job,`זוהה יעד פתוח (${goal.label}). מתוזמנת בקשה ממוקדת באותו שלב.`);
      return {ok:true,queued:true,job:await putJob(job)};
    }
    case 'DROP_QUEUED_GOAL': {
      const job=await getJob(sender,msg);
      if(!job)return {ok:true,ignored:true};
      requireContentTab(sender,job);
      if(job.status!=='scheduled'||(!job.queuedGoal&&!job.run?.repairPending)||job.scheduledUserKey!==msg.latestUserKey||
          job.queuedFromKey!==msg.previousKey||job.queuedFingerprint!==msg.previousFingerprint||
          !msg.key||!msg.fingerprint||(msg.key===job.queuedFromKey&&msg.fingerprint===job.queuedFingerprint))
        return {ok:true,ignored:true,job};
      job.status='watching';
      job.queuedGoal=null;job.dueAt=null;job.stageCycle=null;job.schedulerHealth=null;
      if(job.run)job.run.repairPending=null;
      job.queuedFromKey=null;job.queuedFingerprint=null;job.scheduledUserKey=null;
      addEvent(job,'תשובת המקור השתנתה. ממתין לבדוק את היעד בתשובה המעודכנת.');
      return {ok:true,job:await putJob(job)};
    }
    case 'RUN_REPORT':
    case 'STAGE_FINISHED': {
      const job = await getJob(sender, msg);
      if (!job) return { ok: false, error: 'לא נמצא מעקב פעיל.' };
      requireContentTab(sender, job);
      if (job.status !== 'watching') return { ok: true, ignored: true, job };
      if (Number(msg.completedBefore) !== job.completed) return { ok: true, ignored: true, job };
      if(Boolean(job.run)!==(msg.command==='RUN_REPORT'))return {ok:true,ignored:true,job};
      const key = String(msg.key || '');
      if(!key) return {ok:true,ignored:true,job};
      if(key===job.lastHandledKey && !(msg.assistantIsLast===true &&
          (String(msg.latestUserKey||'')===job.lastSentUserKey || String(msg.latestUserKey||'')===job.manualUserKey) &&
          String(msg.latestUserKey||'')!==job.lastHandledUserKey &&
          GACCompletionState.priorFingerprint(job) && msg.fingerprint &&
          String(msg.fingerprint)!==GACCompletionState.priorFingerprint(job)))return {ok:true,ignored:true,job};
      if (job.expectedUserKey && String(msg.latestUserKey || '') !== job.expectedUserKey) {
        return {ok:true,ignored:true,reason:'stale-user-turn',job};
      }
      if (job.lastHandledUserKey && job.lastHandledUserKey === String(msg.latestUserKey || '')) {
        addEvent(job, 'נמצאה תשובה נוספת לאותה הודעת משתמש. לא ספרתי אותה כשלב חדש.');
        job.lastHandledKey = key;
        return { ok: true, ignored: true, job: await putJob(job) };
      }
      let report = msg.report || {};
      if(job.run){
        if(msg.hasDraft!==false || msg.isGenerating!==false || GACCompletionState.identity(job,msg)!=='new' ||
            job.token || job.sendingKind || (job.sendIntent?.token&&!job.sendIntent.receipt))return {ok:true,ignored:true,job};
        const result=msg.outputProblem===true&&GACFolderPlan.parse(msg.text)?'size':GACRunEngine.report(job,msg.text,msg.fileName);
        if(result!=='done')return GACRunHealth.planNextAttempt(job,msg,result);
        report={decision:job.completed+1===job.total?'done':'complete',advanceTo:job.completed+1,confidence:0.98,source:'marker'};
      }
      if(msg.mode && msg.mode!==job.mode)return {ok:true,ignored:true,job};
      if(job.mode==='response' && msg.mode==='response'){
        const a=GACStageEngine.analyze({text:String(msg.responseText||''),completed:job.completed,total:job.total,mode:'response',trustedCount:job.trustedCount===true});
        if(msg.assistantIsLast!==true || !msg.fingerprint || !msg.latestUserKey ||
           !['complete','done'].includes(a.decision) || a.advanceTo!==Number(report.advanceTo) ||
           a.decision!==report.decision || a.source!==report.source){
          return {ok:false,error:'אימות תשובה עצמאית נכשל; לא תוזמנה שליחה.',job};
        }
      }
      // The content script may report a verified final-stage message even if
      // the locally configured counter was behind. This can only stop work,
      // never cause an extra send.
      const advanced = Number(report.advanceTo);
      if(job.trustedCount && (msg.mode!=='response'||report.source!=='response'||advanced!==job.completed+1||report.reconciled||msg.assistantIsLast!==true||!msg.fingerprint||!msg.latestUserKey))
        return {ok:false,error:'מונה ידני: מותר לספור תשובה חדשה אחת בלבד.',job};
      const verifiedGap=report.reconciled===true ? GACStageReconciler.evaluate({
        text:String(report.evidence?.finalText||''),
        priorAssistantTexts:Array.isArray(report.evidence?.priorAssistantTexts)?
          report.evidence.priorAssistantTexts.slice(-18).map(s=>String(s).slice(0,16000)):[],
        completed:job.completed,total:job.total,mode:job.mode
      }) : null;
      const validChain=Boolean(verifiedGap && verifiedGap.action==='advance' &&
        verifiedGap.advanceTo===advanced && Number(verifiedGap.confidence)>=.9 &&
        advanced>job.completed && advanced<=Math.min(job.total,job.completed+3));
      const validSingle = !report.reconciled && advanced === job.completed + 1;
      const validFinal = !report.reconciled && report.decision === 'done' && advanced === job.total &&
        (advanced===job.completed+1 || (report.source==='all-done' && Number(report.confidence)>=.95));
      const reliableSource=['explicit','marker','progress','delivery','artifact'].includes(report.source);
      const reliableDone=validFinal && report.source==='all-done' && Number(report.confidence)>=.95;
      if(job.mode==='smart' && !validChain &&
         !(reliableSource && Number(report.confidence)>=.9) && !reliableDone){
        job.unclearReply={key,at:now(),reason:'Stage completion is not strongly evidenced; no continue was queued.'};
        addEvent(job,'Completion without strong stage evidence was ignored for unattended safety.');
        return {ok:true,ignored:true,job:await putJob(job)};
      }
      if (!validSingle && !validFinal && !validChain) {
        job.status = 'paused';
        job.reason = 'דיווח שלב לא עקבי; נעצרתי כדי לא לשלוח המשך בטעות.';
        addEvent(job, job.reason);
        return { ok: true, job: await putJob(job) };
      }
      job.completed = advanced;
      if(job.run)GACRunEngine.remember(job,msg);
      // A delay of N seconds means N seconds after the final answer settles.
      // Content script must already have observed that answer as stable, and
      // the worker must never accept timestamps from the far past/future.
      const clockAt = now();
      const finalObservedAt = settledAt(msg,clockAt);
      const dueForStage = Math.max(clockAt + 150, finalObservedAt + Number(job.delayMs || 7000));
      job.lastAnswerSettledAt = finalObservedAt;
      job.roundKickoffPending=false;
      job.roundKickoffQueued=false;
      job.lastStageCompletedAt = now();
      if(validChain) addEvent(job,`אומתו שלבים חסרים עד ${advanced} מתוך היסטוריית התשובות של שיחה זו.`);
      job.autoAudit=null;job.queuedMessage=null;
      job.stageCycle = {
        stage: advanced, assistantKey: key, phase: 'queued',
        queuedAt: now(), sentAt: null
      };
      job.evidence = { source: String(report.source || 'unknown').slice(0, 24),
        confidence: Math.max(0, Math.min(1, Number(report.confidence) || 0)),
        decision: String(report.decision || 'complete').slice(0, 16) };
      job.lastHandledKey = key;
      job.lastHandledFingerprint=String(msg.fingerprint||'').slice(0,120);
      job.lastHandledUserKey = String(msg.latestUserKey || '');
      job.lastSentUserKey = null;
      job.lastSentAt = null;
      job.autoMessageRekeys = 0;
      job.syncSuggestion = null;
      job.unclearReply = null;
      job.replyDetection=null;
      job.queuedFromKey = key;
      job.queuedFingerprint = String(msg.fingerprint || '').slice(0, 120);
      job.schedulerHealth = null;
      job.scheduledUserKey = String(msg.latestUserKey || '');
      job.updatedAt = now();
      if (job.night?.enabled) {
        job.night.lastStageAt = now();
        job.night.lastChangeAt = now();
      }
      addEvent(job, job.evidence.source==='response'?`תשובה מלאה נספרה כמחזור ${job.completed}/${job.total}; אין בכך אימות ביצוע שלב.`:`שלב ${job.completed} זוהה כגמור (${job.evidence.source}).`);
      if (job.completed >= job.total) {
        job.status = 'done';
        job.stageCycle.phase = 'done';
        job.dueAt = null;
        job.queuedFromKey = null;
        job.queuedFingerprint = null;
        addEvent(job,job.evidence.source==='response'?'מכסת התשובות הסתיימה. לא תישלח עוד הודעה.':'כל השלבים הסתיימו לפי המונה או לפי דיווח סיום מפורש. לא תישלח עוד הודעה.');
      } else if (job.run ? (job.completed>=job.run.nextCheckpoint || (job.completed-(job.run.chatStartCompleted||0)>=3 &&
        job.completed>=(job.run.checkpointBackoff||0) && Number(msg.visibleChars)>85000)) :
        (GACNightEngine.shouldCheckpoint(job, job.completed) || (job.night?.enabled && job.night?.autoHandoff && Number(msg.visibleChars)>85000) || (job.night?.enabled && job.night?.forceAtNext))) {
        if(job.night) job.night.forceAtNext=false;
        // The normal V6 send is interrupted ONLY at a verified stage boundary.
        job.status = 'checkpoint_scheduled';
        job.stageCycle.phase = 'checkpoint_queued';
        job.dueAt = dueForStage;
        if(job.night)job.night.checkpointRequests=(job.night.checkpointRequests||0)+1;
        addEvent(job,`החלק ${job.completed} אומת. מכינים נקודת שחזור לפני המשך.`);
      } else {
        job.status = 'scheduled';
        job.dueAt = dueForStage;
        addEvent(job, `נקבע המשך אוטומטי לקראת שלב ${job.completed + 1}.`);
      }
      return { ok: true, job: await putJob(job) };
    }
    case 'QUEUE_STAGE_AUDIT': {
      // Backward-compatibility guard: stale content scripts cannot queue
      // unsolicited audit prompts, even when they send this legacy command.
      const job=await getJob(sender,msg);
      if(!job)return {ok:false,error:'אין מעקב.'};
      requireContentTab(sender,job);
      return {ok:true,ignored:true,disabled:true,job};
    }
    case 'ACQUIRE_SEND': {
      const job = await getJob(sender, msg);
      if (!job) return { ok: false, error: 'לא נמצא מעקב.' };
      requireContentTab(sender, job);
      // Defense in depth: a persisted audit from a previous release must
      // NEVER reach the composer. Ordinary stage sends may only type 'המשך'.
      if(!GACAuditPolicy.isSafeStageSend(job)) {
        if(GACAuditPolicy.sanitize(job).changed) await putJob(job);
        return {ok:true,ready:false,ignored:true,reason:'automatic-audit-disabled',job};
      }
      if (job.status !== 'scheduled' || now() < job.dueAt) return { ok: true, ready: false, job };
      await GACTransactionGuard.verifyLiveTab(job,sender);
      const goal=job.queuedGoal;
      const repair=job.run?.repairPending;
      if((goal||job.run) && ((goal&&job.smartGoals===false) || msg.currentAssistantKey!==job.queuedFromKey ||
          msg.currentFingerprint!==job.queuedFingerprint))return {ok:true,ready:false,job};
      const isKickoff=job.roundKickoffQueued===true || job.manualTransfer?.kickoffQueued===true;
      const strongStageEvidence=['explicit','marker','progress','delivery','artifact','all-done','reconcile-chain']
        .includes(job.evidence?.source) && Number(job.evidence?.confidence)>=.9;
      if(job.mode==='smart' && !goal && !repair && !isKickoff && !strongStageEvidence){
        // Persisted 10.12 queues may have been created from speculative parser
        // results. Do not click until content revalidates with stronger proof.
        return {ok:true,ready:false,revalidate:true,reason:'insufficient-queued-proof',job};
      }
      if (String(msg.currentUserKey || '') !== (job.scheduledUserKey || '')) {
        return {ok:true,ready:false,reason:'await-manual-turn',job};
      }
      const tokenForIntent=crypto.randomUUID();
      const kind=goal?'goal':job.run?'run-part':'continue';
      const prompt=goal?goalPrompt(job):job.run?GACRunEngine.partPrompt(job,repair==='kickoff'?false:repair):undefined;
      GACTransactionGuard.prepare(job,kind,tokenForIntent);
      job.status = 'sending';
      job.sendingKind = kind;
      job.sendStartedAt = now();
      job.token = tokenForIntent;
      job.updatedAt = now();
      const token = job.token;
      return { ok: true, ready: true, token, prompt, job: await putJob(job) };
    }
    case 'SEND_RESULT': {
      const job = await getJob(sender, msg);
      if (!job) return { ok: false, error: 'אין מעקב.' };
      requireContentTab(sender, job);
      if(job.sendingKind==='stage-audit') {
        GACAuditPolicy.sanitize(job);
        return {ok:true,ignored:true,disabled:true,job:await putJob(job)};
      }
      if (job.status !== 'sending' || job.token !== msg.token) return { ok: true, ignored: true, job };
      if(job.sendIntent && !GACTransactionGuard.matches(job,msg.token,job.sendingKind)) {
        GACTransactionGuard.uncertain(job,'Persisted send intent does not match the current stage. No retry.');
        addEvent(job,job.reason);
        return {ok:false,error:job.reason,job:await putJob(job)};
      }
      if(msg.success!==true && msg.notClicked===true && GACTransactionGuard.matches(job,msg.token,job.sendingKind)) {
        // The local transport certifies it never invoked click. Keep the queue
        // until fresh DOM evidence either supersedes it or allows a later send.
        job.sendHistory=[{...job.sendIntent,result:'cancelled-before-click'},...(job.sendHistory||[])].slice(0,30);
        job.status=job.sendingKind==='checkpoint'?'checkpoint_scheduled':'scheduled';
        job.token=null;job.sendingKind=null;job.sendStartedAt=null;job.sendIntent=null;
        job.schedulerHealth=null;job.dueAt=now()+Math.max(3000,Number(job.delayMs)||3000);
        addEvent(job,'השליחה בוטלה לפני הלחיצה. המעקב נשאר פעיל וממתין למצב השיחה העדכני.');
        return {ok:true,cancelled:true,job:await putJob(job)};
      }
      if (msg.success === true) {
        // A positive receipt requires a real user-message identifier, not just
        // a UI click or a caller saying success=true.
        const receipt=String(msg.sentUserKey||'').trim();
        if(!receipt || receipt===job.scheduledUserKey || receipt===job.lastHandledUserKey) {
          GACTransactionGuard.uncertain(job,'Send was reported successful without a verified user message. No retry.');
          addEvent(job,job.reason);
          return {ok:false,error:job.reason,job:await putJob(job)};
        }
        if(job.sendIntent){
          GACTransactionGuard.markReceipt(job,msg.token,receipt);
          job.sendHistory=[{...job.sendIntent,result:'confirmed'},...(job.sendHistory||[])].slice(0,30);
        }

        if (job.night?.enabled) job.night.sentMessages = (job.night.sentMessages || 0) + 1;
        if (job.sendingKind === 'checkpoint') {
          job.status = 'awaiting_checkpoint';
          if (job.stageCycle) { job.stageCycle.phase = 'checkpoint_sent'; job.stageCycle.sentAt=now(); }
          job.expectedUserKey = String(msg.sentUserKey || '');
          job.checkpoint = {
            run:Boolean(job.run),
            atCompleted: job.completed,
            sourceChatUrl: job.chatUrl,
            sentUserKey: String(msg.sentUserKey || ''),
            fromAssistantKey: String(job.queuedFromKey || ''),
            requestedAt: now()
          };
          job.queuedFromKey=null; job.queuedFingerprint=null;
          job.scheduledUserKey=null; job.dueAt=null;
          addEvent(job, 'בקשת גיבוי נשלחה; מחכים לקישור ZIP חדש ולתקציר מעבר.');
        } else {
        job.status = 'watching';
        job.schedulerHealth=null;
        if (job.stageCycle) { job.stageCycle.phase='sent'; job.stageCycle.sentAt=now(); job.stageCycle.sentUserKey=receipt; }
        job.lastHandledFingerprint=job.queuedFingerprint||job.lastHandledFingerprint||null;
        job.replyDetection=null;
        job.safeReloadStage = null;
        job.safeReloadAt = null;
        job.lastSentUserKey = String(msg.sentUserKey || '');
        job.expectedUserKey = job.lastSentUserKey;
        job.lastSentAt = now();
        const goal=job.sendingKind==='goal'?job.queuedGoal:null;
        const repair=job.run?.repairPending;
        job.lastAutomatedMessage=goal?goalPrompt(job):job.run?GACRunEngine.partPrompt(job,repair==='kickoff'?false:repair):'המשך';
        if(goal||repair){
          job.lastHandledKey=job.queuedFromKey;
          job.lastHandledUserKey=job.scheduledUserKey;
          if(goal)job.goalAttempts=[...(job.goalAttempts||[]),{key:goal.key,label:goal.label,stage:job.completed,at:now()}];
          job.queuedGoal=null;
        }
        if(job.run){
          job.run.started=true;
          if(repair && repair!=='kickoff')job.run.retryCount=(job.run.retryCount||0)+1;
          if(repair==='drift')job.run.driftCount=(job.run.driftCount||0)+1;
          job.run.repairPending=null;
        }
        job.autoMessageRekeys = 0;
        job.verifiedAutoSends = (job.verifiedAutoSends || 0) + 1;
        if(job.roundKickoffQueued){job.roundKickoffQueued=false;job.roundKickoffSent=true;}
        if(job.manualTransfer)job.manualTransfer.kickoffQueued=false;
        job.reason = null;
        job.queuedFromKey = null;
        job.queuedFingerprint = null;
        job.scheduledUserKey = null;
        job.dueAt = null;
        addEvent(job,goal?`נשלחה בקשה להתקדם ביעד ${goal.label}. ממתינים לתשובה באותו שלב.`:
          job.run?`נשלחה בקשה לחלק ${job.completed+1}. ממתינים לדיווח התוצאה.`:
          `נשלחה הודעת "המשך" מספר ${job.verifiedAutoSends}. המעקב נשאר פעיל וממתין לתשובת השלב הבא.`);
        }
      } else {
        GACTransactionGuard.uncertain(job,String(msg.reason || 'לא ניתן לאמת את השליחה. בדוק את השיחה לפני הפעלה חדשה.'));
        addEvent(job, `נעצר: ${job.reason}`);
      }
      job.token = null;
      job.sendingKind = null;
      job.sendStartedAt = null;
      job.updatedAt = now();
      return { ok: true, job: await putJob(job) };
    }
    case 'ACK_LEGACY_AUDIT_DRAFT': {
      const job=await getJob(sender,msg);
      if(!job)return {ok:true,ignored:true};
      requireContentTab(sender,job);
      if(job.legacyAuditCleanupText && String(msg.oldText||'')===job.legacyAuditCleanupText) {
        job.legacyAuditCleanupText=null;
        addEvent(job,'טיוטת בדיקה ישנה שהתוסף יצר הוסרה בלי לגעת בטקסט שלך.');
        return {ok:true,job:await putJob(job)};
      }
      return {ok:true,ignored:true,job};
    }
    case 'REKEY_STABLE_INITIAL': {
      const job=await getJob(sender,msg);
      if(!job)return {ok:false,error:'אין מעקב משויך ללשונית.'};
      requireContentTab(sender,job);
      const previous=String(msg.previousKey||'');
      const latest=String(msg.newUserKey||'');
      const actual=GACTurnIdentity.fingerprint(msg.latestUserText);
      // A text digest is only an extra guard, never the only proof: this is
      // allowed solely before the FIRST automatic send in the chat.
      if(!['watching','scheduled'].includes(job.status) || !job.initialUserTextHash ||
         !actual || actual!==job.initialUserTextHash || job.verifiedAutoSends>0 ||
         job.lastSentAt || job.lastSentUserKey || job.token || job.sendingKind ||
         job.expectedUserKey!==previous || msg.previousKeyStillVisible!==false ||
         !latest || latest===previous || latest.length>300 ||
         (job.status==='scheduled' && (!GACMultiChatRecovery.safeQueue(job) ||
           job.scheduledUserKey!==previous))) {
        return {ok:false,error:'אין הוכחה שההודעה המקורית רק החליפה מזהה.'};
      }
      job.expectedUserKey=latest;
      if(job.lastHandledUserKey===previous)job.lastHandledUserKey=latest;
      if(job.status==='scheduled')job.scheduledUserKey=latest;
      job.updatedAt=now();
      addEvent(job,'ChatGPT הציג מחדש את אותה הודעת משתמש בלשונית רקע. המזהה סונכרן ללא איפוס או שליחה.');
      return {ok:true,rekeyed:true,job:await putJob(job)};
    }
    case 'REKEY_AUTO_MESSAGE': {
      const job = await getJob(sender, msg);
      if (!job) throw new Error('אין מעקב פעיל.');
      requireContentTab(sender, job);
      if (job.status !== 'watching' || !job.lastSentUserKey ||
          !job.lastSentAt || now() - job.lastSentAt > 30 * 60 * 1000 ||
          (job.autoMessageRekeys || 0) >= 2) {
        throw new Error('לא ניתן לאמת שינוי מזהה של הודעה ישנה.');
      }
      if (String(msg.previousKey || '') !== job.expectedUserKey ||
          msg.previousKeyStillVisible !== false ||
          String(msg.latestUserText || '').trim() !== (job.lastAutomatedMessage||'המשך')) {
        throw new Error('ההודעה האחרונה אינה תואמת להמשך שהמערכת שלחה.');
      }
      if(msg.verifiedBoundary!==true || msg.previousHandledKey!==job.lastHandledKey ||
         msg.previousHandledUserKey!==job.lastHandledUserKey || !job.lastHandledKey || !job.lastHandledUserKey)
        throw Error('No verified preceding turn boundary for the rekey.');
      const newKey = String(msg.newUserKey || '');
      if (!newKey || newKey === job.expectedUserKey || newKey===job.lastHandledUserKey || newKey.length > 300) {
        throw new Error('המזהה החלופי אינו תקין.');
      }
      job.expectedUserKey = newKey;
      if (job.stageCycle?.phase === 'sent') job.stageCycle.sentUserKey=newKey;
      job.lastSentUserKey = newKey;
      job.replyDetection=null;
      job.autoMessageRekeys = (job.autoMessageRekeys || 0) + 1;
      job.updatedAt = now();
      addEvent(job, 'ChatGPT שינה את מזהה הודעת ההמשך בזמן עדכון הממשק. החיבור שוחזר אוטומטית בלי להתחיל מעקב חדש.');
      return {ok:true,job:await putJob(job)};
    }
    default:throw Error('Command routed to wrong module');
  }
 }
 globalThis.GACWorkerHandlers.push({commands,run});
})();
