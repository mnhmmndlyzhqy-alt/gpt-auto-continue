/* GPT Auto Continue - only monitors the selected tab; does not transmit conversation content. */
(() => {
  'use strict';
  if (window.__GPT_AUTO_CONTINUE_V10_CORE__) return;
  window.__GPT_AUTO_CONTINUE_V10_CORE__ = true;

  let job = null;
  let ownTabId = null;
  let working = false;
  let scheduledActionRunning = false;
  let tickTimer = null;
  let tickDue = Infinity;
  // A late tool-call fragment or slow answer can look idle. Be deliberately conservative.
  // Stabilize the last answer briefly; the user delay is measured from the
  // END of generation/last visible text change, not added after a 5.5s wait.
  const MINIMUM_SEND_INTERVAL = 800;
  let completionState=null;
  let queuedStability=null;
  let replyDetection=null;
  let lastDetectionAt=0;
  let lastDetectionCode='';
  let lastJobRefreshAt=0;
  let refreshPromise=null;
  let refreshSerial=0;
  let lastRepairCheck = 0;
  let lastHealthCheck = 0;
  let lastReplyCheck = 0;
  let unhealthySince = 0;
  let becameVisibleAt = Date.now();
  let lastScheduledHealthAt = 0;
  let lastScheduledHealthCode = '';
  let lastPlanDiscoveryAt = 0;
  let lastPauseReviewAt = 0;
  let consecutiveTickErrors = 0;
  let lastTickOkAt = 0;
  let lastTickStartedAt = 0;
  let manualSubmitGesture=null;
  let planCache=null;
  function scanPlan(s,t){
    const cacheKey=JSON.stringify([normalizedUrl(),s.latestUserKey,s.key,s.fingerprint,t.turns.length,s.isGenerating]);
    if(planCache?.key===cacheKey && Date.now()-planCache.at<15000)return planCache.value;
    // textContent does not trigger synchronous layout for each old message.
    // Limit old-message work; keep the newest messages and the first instructions.
    const bounded=(el,limit=12000)=>{const v=String(el?.textContent||'');return v.length<=limit?v:v.slice(0,limit/2)+'\n'+v.slice(-limit/2);};
    const turns=t.turns;
    const users=turns.filter(el=>roleOfTurn(el)==='user');
    const chosenUsers=users.length<=240?users:[...users.slice(0,20),...users.slice(-220)];
    const recent=turns.slice(-60).map(el=>({role:roleOfTurn(el),text:bounded(el,12000)}));
    const userTexts=chosenUsers.map(el=>bounded(el,4000));
    const assistantTexts=recent.filter(x=>x.role==='assistant').slice(-16).map(x=>x.text);
    const progress=GACStageEngine.inspectProgress({userTexts,assistantTexts,conversationTurns:recent,isGenerating:s.isGenerating});
    // Explicit remaining work is useful even without a numbered historical plan.
    // Never invent a completed stage: if only remaining is known, use a new budget.
    const remaining=GACStageEngine.remainingFromTurns(recent,s.isGenerating);
    if(remaining && (remaining.total===null || remaining.total===progress.total || progress.total===null) &&
       (progress.recommendedCompleted===null || (remaining.index===recent.length-1 && progress.confidence<.9))){
      if(remaining.total && remaining.remaining<=remaining.total){
        progress.total=remaining.total;progress.recommendedCompleted=remaining.total-remaining.remaining;
        progress.confidence=.94;progress.basis='remaining';progress.description=`זוהו ${remaining.remaining} שלבים שנותרו מתוך ${remaining.total}`;
      }else if(progress.total && remaining.remaining<=progress.total && progress.recommendedCompleted===null){
        progress.recommendedCompleted=progress.total-remaining.remaining;progress.confidence=.9;progress.basis='remaining';progress.description=`זוהו ${remaining.remaining} שלבים שנותרו מתוך ${progress.total}`;
      }else if(!progress.total){
        progress.total=remaining.remaining;progress.recommendedCompleted=0;progress.confidence=.9;progress.basis='remaining-budget';progress.description=`זוהתה מכסה של ${remaining.remaining} שלבים שנותרו; המונה מתחיל באפס למכסה זו בלבד`;
      }
    }
    planCache={key:cacheKey,at:Date.now(),value:progress};return progress;
  }

  async function scheduleHealth(currentJob, code, detail='') {
    // A queued stage is an unfinished transaction. A missing send must not look
    // permanently healthy just because status === 'scheduled'.
    const at=Date.now();
    if (code===lastScheduledHealthCode && at-lastScheduledHealthAt<10000) return;
    lastScheduledHealthAt=at;
    lastScheduledHealthCode=code;
    await sendCommand('SCHEDULED_HEALTH', {
      stage:currentJob.completed,code,detail:String(detail).slice(0,220),
      background:document.visibilityState!=='visible'
    });
  }

  const sendCommand = async (command, extra = {}) => {
    try { return await chrome.runtime.sendMessage({ command, ...extra,
        ...(command==='GET_JOB'?{}:{jobId:extra.jobId||job?.id||undefined}) }); }
    catch (e) { return { ok: false, error: e.message }; }
  };

  const normalizedUrl = () => {
    const p = location.pathname.replace(/\/$/, '');
    return `https://chatgpt.com${p}`;
  };

  const { isVisible, roleOfTurn, allTurns, turnKey, latestTurns, rekeyProof, isGenerating, getComposer, readComposer, isStopButton, getSendButton, getText, signature, snapshot, isDialogOpen, lastAssistantShowsUsageError, wait } = window.GACDomAdapter;

  const PLATFORM_PAUSE='זוהתה אזהרת מערכת, שגיאת שירות או מגבלת שימוש ב-ChatGPT. המעקב נעצר; יש לבדוק את ההודעה באתר ולחדש ידנית רק לאחר פתרונה.';
  function platformBlocked(s){return GACDomAdapter.platformWarning() || lastAssistantShowsUsageError(s?.text||'');}
  async function pauseForPlatform(){
    const issue=GACDomAdapter.platformIssue()?.kind;
    if(issue!=='chat-full' && !(job?.run && issue==='transient'))await pause(PLATFORM_PAUSE);
  }
  async function pause(reason, suggestion = null) {
    const result=await sendCommand('PAUSE', { reason, suggestion, expectedUserKey:job?.expectedUserKey });
    if(result?.ok && result.job)acceptJob(result.job);
  }

  function isCorrectChat(currentJob) {
    return Boolean(currentJob && normalizedUrl() === currentJob.chatUrl);
  }

  function recoveryView(currentJob, s = snapshot()) {
    const editor=getComposer();
    const analysis=currentJob?.completed>0 && !currentJob.trustedCount ? GACStageEngine.analyze({
      text:s.text,
      completed:currentJob.completed-1,
      total:currentJob.total,
      mode:currentJob.mode
    }) : null;
    return {
      key:s.key, latestUserKey:s.latestUserKey,
      assistantIsLast:s.assistantIsLast, isGenerating:s.isGenerating,
      hasComposer:Boolean(editor), hasDraft:Boolean(readComposer(editor)),
      dialogOpen:isDialogOpen(), fingerprint:s.fingerprint,
      analysis
    };
  }

  async function repairOrWait(currentJob, s, manual=false) {
    if (!currentJob || currentJob.status!=='watching')
      return {ok:true,recovered:false,reason:'אין מצב מעקב שאפשר לבדוק.'};
    const view=recoveryView(currentJob,s);
    const result=GACRecoveryEngine.evaluate(currentJob,view,Date.now(),manual);
    if(result.safe) {
      const res=await sendCommand('RECONCILE_STALLED',{view,manual});
      if(res?.ok && res?.recovered) return {ok:true,recovered:true,reason:'השלב הושלם והמשלוח תוזמן מחדש באופן בטוח.'};
      return {ok:false,recovered:false,reason:res?.error||res?.decision?.reason||'ההתאוששות לא אושרה.'};
    }
    // A missing answer after a VERIFIED user message may reflect a stale UI.
    // Refresh only once; NEVER attempt another click on an uncertain send.
    if (GACRecoveryEngine.replyWait(currentJob,view,Date.now())) {
      const resp=await sendCommand('RELOAD_STALLED_REPLY',{view});
      if(resp?.ok&&resp.reload) {
        location.reload();
        return {ok:true,recovered:false,reason:'מבצע רענון בטוח ללא הודעה נוספת.'};
      }
    }
    return {ok:true,recovered:false,reason:result.reason,code:result.code};
  }

  async function heartbeat(currentJob,s) {
    if(!currentJob || Date.now()-lastHealthCheck<22000) return;
    lastHealthCheck=Date.now();
    const view=recoveryView(currentJob,s);
    await sendCommand('MONITOR_STATUS',{view:{
      key:view.key, latestUserKey:view.latestUserKey,
      isGenerating:view.isGenerating, assistantIsLast:view.assistantIsLast,
      hasComposer:view.hasComposer, hasDraft:view.hasDraft
    }});
  }

  function recentAssistantProofs(s){
    // Only the assistant turns currently visible in this SAME chat. The final
    // message is supplied separately; do not use project reports from another tab.
    const assistant=allTurns().filter(el=>roleOfTurn(el)==='assistant');
    const previous=assistant.slice(-19,-1).map(getText);
    return previous.map(x=>String(x).slice(-16000));
  }

  async function publishDetection(currentJob,code,detail,s){
    const at=Date.now();
    replyDetection={code,detail,at,stage:currentJob.completed,generationReason:s.generationReason||'',
      assistantKey:s.key||'',latestUserKey:s.latestUserKey||''};
    if(code===lastDetectionCode && at-lastDetectionAt<15000)return;
    lastDetectionCode=code;lastDetectionAt=at;
    await sendCommand('REPLY_DETECTION',{detection:replyDetection});
  }

  async function observeCompletion(currentJob, s) {
    if(platformBlocked(s)){await pauseForPlatform();return;}
    const detection=GACCompletionState.evaluate(completionState,currentJob,s,Date.now(),Boolean(getComposer()));
    completionState=detection.state;
    if(!detection.ready){
      if(detection.code==='settling')scheduleTick(detection.readyAt-Date.now());
      await publishDetection(currentJob,detection.code,detection.detail,s);return;
    }
    const responseSettledAt=detection.settledAt;
    if (window.__GPT_AUTO_CONTINUE_MOBILE__ && document.visibilityState !== 'visible') return;
    // Do not count a ready response against an obsolete job or changed DOM.
    if(job?.id!==currentJob.id || job?.completed!==currentJob.completed || job?.status!=='watching' || job.expectedUserKey!==currentJob.expectedUserKey || job.mode!==currentJob.mode)return;
    const fresh=snapshot();
    if(fresh.key!==s.key||fresh.latestUserKey!==s.latestUserKey||fresh.fingerprint!==s.fingerprint||fresh.isGenerating||!fresh.assistantIsLast)return;
    if(!getComposer()||isDialogOpen()||readComposer(getComposer())){
      await publishDetection(currentJob,'composer-blocked','סיום התשובה זוהה, אבל טיוטה או חלון אישור מונעים המשך.',s);return;
    }
    await publishDetection(currentJob,detection.code,detection.detail,s);
    const verified=snapshot();
    if(verified.key!==s.key||verified.latestUserKey!==s.latestUserKey||verified.fingerprint!==s.fingerprint||verified.isGenerating||!verified.assistantIsLast)return;
    if (platformBlocked(verified)) {
      await pauseForPlatform();
      return;
    }
    const folderHint=currentJob.run && /^\s*\[\[GAC_(?:FOLDER|FILE):/m.test(s.text);
    if(!folderHint)window.__GAC_BACK_UP_OUTPUT__?.(s);
    if(currentJob.checkpoint?.recovery && currentJob.checkpoint.handoffUserKey===s.latestUserKey &&
       s.text.split('\n').some(line=>line.trim()===GACNightEngine.HANDOFF_BAD)){
      await pause('לא ניתן לפתוח את הקובץ המצורף בשיחת ההמשך. השלב טרם נספר.');
      return;
    }
    // A manual request can acquire its stage count from the fresh answer.
    if(!currentJob.trustedCount && currentJob.manualUserKey===s.latestUserKey && await recognizeFollowup(currentJob,s,true))return;
    if(GACGoalEngine.eligible(currentJob,GACGoalEngine.find(s.text)) && !GACStageEngine.responseNeedsUser(s.text)){
      const turns=latestTurns();
      const text=GACDomAdapter.stableAssistantText(turns.assistantEl,true);
      if(turns.assistantKey===s.key && turns.userKey===s.latestUserKey && GACGoalEngine.eligible(currentJob,GACGoalEngine.find(text))){
        const result=await sendCommand('QUEUE_GOAL',{key:s.key,latestUserKey:s.latestUserKey,fingerprint:s.fingerprint,
          assistantIsLast:s.assistantIsLast,isGenerating:s.isGenerating,hasDraft:Boolean(readComposer(getComposer())),
          completedBefore:currentJob.completed,text:text.slice(-16000),responseSettledAt});
        if(result?.queued){acceptJob(result.job);return;}
      }
    }
    if(currentJob.run){
      const turns=latestTurns();
      if(turns.assistantKey!==s.key||turns.userKey!==s.latestUserKey)return;
      const plan=turns.turns.filter(turn=>roleOfTurn(turn)==='user').find(turn=>{
        const value=getText(turn).trim();
        return value.length>25 && !/^(?:GAC HANDOFF|המשך בפרויקט לפי התוכנית המקורית|הכן נקודת שחזור)/.test(value);
      });
      const text=GACDomAdapter.stableAssistantText(turns.assistantEl,true);
      const file=GACDomAdapter.latestOutput(turns.turns,true,true);
      const folder=folderHint?GACFolderPlan.parse(text):null;
      let outputProblem=Boolean(folder?.invalid);
      if(folder && !folder.invalid){
        const reserved=await sendCommand('RESERVE_OUTPUT_FOLDER',{key:s.key,fingerprint:s.fingerprint,latestUserKey:s.latestUserKey,
          text:text.slice(-14000),links:GACDomAdapter.outputLinks(turns.assistantEl).map(({name,href})=>({name,href}))});
        if(!reserved?.ok)return;
        if(reserved.job)acceptJob(reserved.job);
        const task=reserved.job?.folderTask;
        if(reserved.busy || (task?.key===s.key && task.files.some(item=>['waiting','queued'].includes(item.status))))return;
        outputProblem=Boolean(reserved.invalid||task?.files.some(item=>item.status==='failed'));
      }
      const response=await sendCommand('RUN_REPORT',{key:s.key,latestUserKey:s.latestUserKey,fingerprint:s.fingerprint,
        assistantIsLast:s.assistantIsLast,isGenerating:s.isGenerating,hasDraft:Boolean(readComposer(getComposer())),outputProblem,
        completedBefore:currentJob.completed,text:text.slice(-14000),fileKey:file?.fileKey,fileName:file?.name,
        userContext:getText(plan).slice(0,1400),responseSettledAt,
        visibleChars:turns.turns.reduce((size,turn)=>size+Math.min(12000,turn.textContent?.length||0),0)});
      if(response?.ok&&response.job)acceptJob(response.job);
      return;
    }
    // A user-confirmed transfer can request ONE kickoff message after the
    // FIRST reply in the new chat. This is not counted as a completed stage.
    // A genuine stage completion takes precedence over the kickoff.
    if (currentJob.manualTransfer?.kickoffPending && !
        (currentJob.trustedCount ? GACStageEngine.responseNeedsUser(s.text) : GACStageEngine.hasUnfinishedRequest(s.text)) && !isDialogOpen() &&
        !readComposer(getComposer())) {
      const actual=currentJob.trustedCount ? null : GACStageEngine.analyze({text:s.text,
        completed:currentJob.completed,total:currentJob.total,mode:currentJob.mode==='response'?'smart':currentJob.mode});
      if (currentJob.trustedCount || (actual.decision!=='complete' && actual.decision!=='done')) {
        await sendCommand('MANUAL_HANDOFF_READY',{
          key:s.key,latestUserKey:s.latestUserKey,fingerprint:s.fingerprint,
          assistantIsLast:s.assistantIsLast,isGenerating:s.isGenerating,
          hasDraft:Boolean(readComposer(getComposer())),dialogOpen:isDialogOpen()
        });
        return;
      }
    }
    if(!currentJob.trustedCount && currentJob.mode==='response' && currentJob.roundKickoffPending && !GACStageEngine.hasUnfinishedRequest(s.text)){
      const strict=GACStageEngine.analyze({text:s.text,completed:currentJob.completed,total:currentJob.total,mode:'smart'});
      if(strict.decision==='hold'&&!strict.mismatch){
        const started=await sendCommand('ROUND_KICKOFF',{key:s.key,latestUserKey:s.latestUserKey,fingerprint:s.fingerprint,
          isGenerating:false,assistantIsLast:true,hasDraft:false,dialogOpen:false,latestAssistantHasBlocker:false,
          assistantText:s.text.slice(0,7500),responseSettledAt});
        if(started?.queued){acceptJob(started.job);return;}
      }
    }
    // No special instruction/marker is required in smart mode.
    const analysis = GACStageEngine.analyze({
      text: s.text, completed: currentJob.completed, total: currentJob.total, mode: currentJob.mode, trustedCount:currentJob.trustedCount===true
    });
    if(currentJob.mode==='response' && analysis.decision==='hold'){
      await publishDetection(currentJob,'response-blocked',analysis.reason,s);
      await sendCommand('UNCLEAR_STAGE',{key:s.key,reason:analysis.reason});
      return;
    }
    if (analysis.decision === 'hold') {
      const recentProofs=recentAssistantProofs(s);
      const reconciliation=GACStageReconciler.evaluate({
        text:s.text,completed:currentJob.completed,total:currentJob.total,
        mode:currentJob.mode,priorAssistantTexts:recentProofs,
        auditPending:currentJob.autoAudit?.phase==='awaiting'
      });
      // Caught up only after EVERY missing stage has an independent completion
      // statement in this conversation. All evidence is re-evaluated by the
      // service worker before the counter changes; this is not blind skipping.
      if(reconciliation.action==='advance'){
        const fixed=await sendCommand('STAGE_FINISHED', {
          key:s.key,latestUserKey:s.latestUserKey,fingerprint:s.fingerprint,assistantIsLast:true,
          completedBefore:currentJob.completed,responseSettledAt,
          visibleChars:currentJob.night?.enabled?allTurns().reduce((n,el)=>n+Math.min(24000,getText(el).length),0):0,
          report:{decision:reconciliation.advanceTo===currentJob.total?'done':'complete',
            advanceTo:reconciliation.advanceTo,source:'reconcile-chain',
            confidence:reconciliation.confidence,reconciled:true,
            evidence:{finalText:s.text.slice(0,16000),priorAssistantTexts:recentProofs}}
        });
        if(fixed?.ok && fixed.job && fixed.job.completed>currentJob.completed){acceptJob(fixed.job);return;}
      }
      // No autonomous audit messages. An ambiguous answer is a local
      // diagnostic only; later assistant/user messages can still provide proof.
      // The extension may automatically reconcile a FULL chain of completed
      // stages above, but must never inject instructions to inspect project files.
      // "Not enough evidence yet" must not permanently disable overnight
      // tracking. A genuine blocker or a conflicting stage number still stops.
      const hardBlocker = GACStageEngine.hasUnfinishedRequest(s.text) ||
        (analysis.source === 'marker' && currentJob.mode !== 'marker');
      // A stale stage number or short answer is not proof that the user
      // intervened. Keep monitoring without sending; offer reconciliation.
      // A genuine request for a file/approval still pauses safely.
      if (!hardBlocker && currentJob.roundKickoffPending &&
          !s.isGenerating && !isDialogOpen() && !readComposer(getComposer())) {
        const started=await sendCommand('ROUND_KICKOFF',{
          key:s.key,latestUserKey:s.latestUserKey,fingerprint:s.fingerprint,
          isGenerating:s.isGenerating,assistantIsLast:s.assistantIsLast,
          hasDraft:false,dialogOpen:false,
          latestAssistantHasBlocker:GACStageEngine.hasUnfinishedRequest(s.text),
          assistantText:s.text.slice(0,7500),responseSettledAt
        });
        if(started?.queued)return;
      }
      if (hardBlocker) {
        if(currentJob.manualUserKey===s.latestUserKey){
          await sendCommand('UNCLEAR_STAGE',{key:s.key,reason:analysis.reason});
          return;
        }
        if(document.visibilityState!=='visible') {
          // A hidden ChatGPT page can expose only part of a streaming answer.
          // Keep observing; do not permanently suspend this project based on
          // an incomplete background DOM snapshot.
          await sendCommand('UNCLEAR_STAGE',{key:s.key,reason:analysis.reason});
          return;
        }
        const suggestion = analysis.mismatch && Number.isInteger(analysis.suggestedCompleted)
          ? { completed: analysis.suggestedCompleted, confidence: analysis.confidence,
              fromKey: s.key, userKey: s.latestUserKey, fingerprint: s.fingerprint,
              explicit: ['explicit','marker','progress'].includes(analysis.source),
              evidence: `בתשובה מופיע שלב ${analysis.stage}; ציפינו לשלב ${analysis.expected}.` }
          : null;
        await pause(analysis.reason, suggestion);
      } else {
        // The worker reports uncertainty without silently turning tracking off.
        await sendCommand('UNCLEAR_STAGE',{key:s.key,reason:analysis.reason});
      }
      return;
    }
    if (!['complete', 'done'].includes(analysis.decision)) return;
    // A claimed "final stage" is not permission to jump across unfinished
    // stages. Only an explicit *all-project* completion can end early.
    const saysWholeProjectDone=analysis.decision==='done' && (currentJob.mode==='response' ?
      analysis.source==='all-done' : GACStageEngine.hasExplicitAllDone(s.text,currentJob.total));
    if(analysis.decision==='done' && analysis.advanceTo>currentJob.completed+1 &&
       !saysWholeProjectDone){
      await sendCommand('UNCLEAR_STAGE',{key:s.key,
        reason:'The final stage was mentioned, but intervening stages are unverified.'});
      return;
    }
    // V10.13 fail-closed: smart mode is for unattended use, so an unnumbered
    // work claim (.58) or a section merely labelled 'working' (.82) is NOT
    // reliable completion evidence. Response mode remains an explicit, looser
    // user choice. A full-project explicit final statement is also accepted.
    const explicitWholeProjectDone=saysWholeProjectDone;
    const reliableSmartProof=Number(analysis.confidence)>=0.9 &&
      ['explicit','marker','progress','delivery','artifact'].includes(analysis.source);
    if(currentJob.mode==='smart' && !reliableSmartProof && !explicitWholeProjectDone){
      await sendCommand('UNCLEAR_STAGE',{
        key:s.key,reason:'התשובה הסתיימה, אך אין ראיה מפורשת שהשלב הנוכחי בוצע. לא נשלח המשך אוטומטי.'
      });
      return;
    }
    const finished=await sendCommand('STAGE_FINISHED', {
      key: s.key, assistantIsLast:true,
      latestUserKey: s.latestUserKey,
      fingerprint: s.fingerprint,
      completedBefore: currentJob.completed,
      mode:currentJob.mode,
      ...(currentJob.mode==='response'?{responseText:GACStageEngine.clean(s.text).slice(-12000)}:{}),
      responseSettledAt,
      visibleChars: currentJob.night?.enabled ? allTurns().reduce((n,el)=>n+Math.min(24000,getText(el).length),0) : 0,
      report: {
        decision: analysis.decision,
        advanceTo: analysis.advanceTo,
        source: explicitWholeProjectDone?'all-done':analysis.source,
        confidence: analysis.confidence
      }
    });
    if(finished?.ok && finished.job)acceptJob(finished.job);
    if(finished?.ignored && job?.status==='watching')await publishDetection(currentJob,'worker-rejected','סיום התשובה זוהה, אך המנגנון לא אישר תזמון. בודק מחדש.',s);
    else if(!finished?.ok)await publishDetection(currentJob,'worker-rejected',String(finished?.error||'אימות השלב לא נשמר; בודק שוב.'),s);
    completionState=null;
  }

  const transport = window.GACComposerTransport({sendCommand, isCorrectChat, isGenerating,
    isDialogOpen, latestTurns, roleOfTurn, turnKey, snapshot, getComposer, getSendButton, readComposer, getText, wait});
  const { fillEditor, sendSingleContinue, clearUnsentExtensionDraft } = transport;
  async function clearLegacyAuditDraft(currentJob) {
    const exact=String(currentJob?.legacyAuditCleanupText||'');
    if(!GACAuditPolicy.isLegacyAuditPrompt(exact))return;
    const editor=getComposer();
    if(!editor || readComposer(editor)!==exact)return;
    // No click is attempted by this operation. Only the exact previously
    // queued extension-owned prompt is eligible. User edits always survive.
    if(clearUnsentExtensionDraft(editor,exact)) {
      await sendCommand('ACK_LEGACY_AUDIT_DRAFT',{oldText:exact});
    }
  }

  async function handleScheduled(currentJob, s) {
    if (scheduledActionRunning) return;
    if(platformBlocked(s)){await pauseForPlatform();return;}
    const at=Date.now();
    // V10.1 returned silently forever if a persisted queue had no valid dueAt.
    // Repair ONLY a verified, unsent queued transaction, never re-click an
    // uncertain send or infer a stage from the next-stage heading.
    if (!Number.isFinite(currentJob.dueAt) || currentJob.dueAt<=0) {
      await scheduleHealth(currentJob,'missing-timer','מועד השליחה חסר; בודק את רשומת התזמון.');
      const result=await sendCommand('REPAIR_SCHEDULED_TIMER',{
        stage:currentJob.completed, latestUserKey:s.latestUserKey,
        assistantKey:s.key, fingerprint:s.fingerprint
      });
      if (!result?.ok) await scheduleHealth(currentJob,'timer-repair-failed',result?.error||'התזמון אינו ניתן לשחזור בבטחה.');
      return;
    }
    const queueCycle=JSON.stringify([currentJob.id,currentJob.completed,currentJob.scheduledUserKey,s.latestUserKey,s.key,s.fingerprint]);
    if(s.isGenerating || !s.assistantIsLast || !getComposer()){
      queuedStability={cycle:queueCycle,since:at,interrupted:true};
    }else if(queuedStability?.cycle!==queueCycle || queuedStability.interrupted){
      const anchor=Number(currentJob.lastAnswerSettledAt);
      const freshOriginal=!queuedStability && s.key===currentJob.queuedFromKey && s.fingerprint===currentJob.queuedFingerprint &&
        s.latestUserKey===currentJob.scheduledUserKey && Number.isFinite(anchor) && at-anchor>=0 && at-anchor<15000;
      queuedStability={cycle:queueCycle,since:freshOriginal?anchor:at,interrupted:false};
    }
    if (at < currentJob.dueAt) {scheduleTick(currentJob.dueAt-at);return;}
    // Real model/tool output may resume after a first quiet period. Never type
    // while generating, but surface the reason rather than appearing stuck.
    if(s.isGenerating) {await scheduleHealth(currentJob,'generating','ChatGPT עדיין כותב; מחכים לסיום היצירה.');return;}
    if(!s.assistantIsLast) {await scheduleHealth(currentJob,'no-final-answer','התשובה האחרונה אינה תשובת עוזר סופית.');return;}
    if(!getComposer()) {await scheduleHealth(currentJob,'no-composer','שדה ההקלדה אינו זמין כרגע.');return;}
    if(isDialogOpen()) {await scheduleHealth(currentJob,'dialog','חלון אישור פתוח; אין לכתוב מעליו.');return;}
    if (readComposer(getComposer())) {await scheduleHealth(currentJob,'draft','יש טיוטה בשדה ההקלדה; לא נדרוס אותה.');return;}
    if (currentJob.scheduledUserKey && s.latestUserKey!==currentJob.scheduledUserKey) {
      if(document.visibilityState!=='visible') {
        await scheduleHealth(currentJob,'background-identity','ממתין לאימות הודעת המשתמש בלשונית הרקע.');
        return;
      }
      if(Date.now()-becameVisibleAt<2500)return;
      await adoptManualTurn(currentJob,s);return;
    }
    if ((currentJob.queuedFromKey && s.key!==currentJob.queuedFromKey) ||
        (currentJob.queuedFingerprint && s.fingerprint!==currentJob.queuedFingerprint)) {
      if(document.visibilityState!=='visible' && (!s.key || !s.fingerprint)) {
        await scheduleHealth(currentJob,'background-rehydrating','התשובה עדיין נטענת בלשונית הרקע.');
        return;
      }
      if(currentJob.queuedGoal || currentJob.run?.repairPending){
        const dropped=await sendCommand('DROP_QUEUED_GOAL',{latestUserKey:s.latestUserKey,key:s.key,fingerprint:s.fingerprint,
          previousKey:currentJob.queuedFromKey,previousFingerprint:currentJob.queuedFingerprint});
        if(dropped?.ok&&dropped.job)acceptJob(dropped.job);
        return;
      }
      if(currentJob.mode==='response'){
        const required=GACCompletionState.quietMs(currentJob.mode,s);
        const since=queuedStability?.since||at;
        if(at-since<required){
          scheduleTick(since+required-at);
          await scheduleHealth(currentJob,'revalidating','התשובה עודכנה; מאמתים את הגרסה האחרונה.');
          return;
        }
        const kickoff=currentJob.trustedCount && currentJob.manualTransfer?.kickoffQueued===true;
        const a=kickoff && !GACStageEngine.responseNeedsUser(s.text)?{decision:'complete',advanceTo:currentJob.completed,source:'response',confidence:.45,reason:'מונה ידני'}:
          GACStageEngine.analyze({text:s.text,completed:Math.max(0,currentJob.completed-1),total:currentJob.total,mode:'response',trustedCount:currentJob.trustedCount===true});
        if(a.decision!=='complete' || a.source!=='response'){
          await pause('התשובה המעודכנת דורשת בדיקה לפני שליחה: '+a.reason);return;
        }
        const verified=await sendCommand('REVALIDATE_QUEUED',{view:{key:s.key,latestUserKey:s.latestUserKey,
          fingerprint:s.fingerprint,assistantIsLast:true,isGenerating:false,hasDraft:false,dialogOpen:false,
          responseText:GACStageEngine.clean(s.text).slice(-12000),responseSettledAt:since,analysis:a}});
        if(verified?.ok&&verified.job){acceptJob(verified.job);scheduleTick(0);}
        else await scheduleHealth(currentJob,'queue-proof-failure',verified?.error||'אימות תשובה מעודכנת נכשל.');
        return;
      }
      // A download card or report can update after the assistant has finished.
      // Verify the ALREADY COMPLETED stage (N), not N+1, before rebinding.
      const a=GACStageEngine.analyze({text:s.text,
        completed:Math.max(0,currentJob.completed-1),total:currentJob.total,mode:currentJob.mode});
      if(a.decision!=='complete' || a.advanceTo!==currentJob.completed ||
         a.confidence<.9 || !['explicit','marker','progress','delivery','artifact'].includes(a.source)) {
        await pause('התשובה השתנתה אחרי התזמון ולא ניתן להוכיח שוב ששלב '+currentJob.completed+' הושלם.');
        return;
      }
      await scheduleHealth(currentJob,'revalidating','כרטיס הקובץ/התשובה השתנו. מאמת שוב את שלב '+currentJob.completed+'.');
      const revalidated=await sendCommand('REVALIDATE_QUEUED',{
        view:{key:s.key,latestUserKey:s.latestUserKey,fingerprint:s.fingerprint,
          assistantIsLast:s.assistantIsLast,isGenerating:s.isGenerating,analysis:a,
          auditText:null}
      });
      if(!revalidated?.ok) await pause(revalidated?.error||'אימות שינוי בתגובה נכשל.');
      return;
    }
    if(currentJob.mode==='smart' && !currentJob.queuedGoal && !currentJob.run?.repairPending && !currentJob.roundKickoffQueued &&
       !currentJob.manualTransfer?.kickoffQueued &&
       !(Number(currentJob.evidence?.confidence)>=.9 &&
         ['explicit','marker','progress','delivery','artifact','all-done','reconcile-chain'].includes(currentJob.evidence?.source))){
      const a=GACStageEngine.analyze({text:s.text,
        completed:Math.max(0,currentJob.completed-1),total:currentJob.total,mode:currentJob.mode});
      if(a.decision!=='complete' && a.decision!=='done' ||
         a.advanceTo!==currentJob.completed || Number(a.confidence)<.9 ||
         !['explicit','marker','progress','delivery','artifact'].includes(a.source)){
        await scheduleHealth(currentJob,'weak-queued-proof',
          'התור הישן לא הכיל ראיית סיום מספקת. לא אשלח עד שתהיה הוכחה בטוחה.');
        return;
      }
      const verified=await sendCommand('REVALIDATE_QUEUED',{view:{
        key:s.key,latestUserKey:s.latestUserKey,fingerprint:s.fingerprint,
        assistantIsLast:s.assistantIsLast,isGenerating:s.isGenerating,
        hasDraft:false,dialogOpen:false,analysis:a
      }});
      if(!verified?.ok){
        await scheduleHealth(currentJob,'queue-proof-failure','אימות התור נכשל: '+String(verified?.error||''));
      }
      return; // Re-check worker state on the next tick, never click in this round.
    }
    const quietMs=GACCompletionState.quietMs(currentJob.mode,s);
    if(!queuedStability||queuedStability.interrupted||at-queuedStability.since<quietMs){
      if(!queuedStability?.interrupted && queuedStability)scheduleTick(queuedStability.since+quietMs-at);
      await scheduleHealth(currentJob,'revalidating','מחכה שהתשובה תישאר יציבה לאחר העדכון האחרון.');return;
    }
    if (at - transport.lastSendAt() < MINIMUM_SEND_INTERVAL) return;
    if (window.__GPT_AUTO_CONTINUE_MOBILE__ && document.visibilityState!=='visible') return;
    scheduledActionRunning=true;
    const slowAcquire=setTimeout(()=>void scheduleHealth(currentJob,'acquiring','ממתינים לאישור שליחה מהתוסף.'),600);
    try {
      const response=await sendCommand('ACQUIRE_SEND',{currentUserKey:s.latestUserKey,currentAssistantKey:s.key,currentFingerprint:s.fingerprint});
      if (!response?.ok) {
        // Silent return here was another V10.1 failure mode. An unknown worker
        // outcome MUST NOT trigger a second click without explicit verification.
        await scheduleHealth(currentJob,'acquire-error',response?.error||'מנגנון התזמון לא אישר את השליחה.');
        await pause('לא ניתן לאמת הרשאת שליחה. אין ניסיון שליחה חוזר כדי למנוע כפילות.');
        return;
      }
      if (!response.ready) {
        await scheduleHealth(currentJob,'not-ready','מנגנון התזמון לא אישר שליחה עדיין; בודק מצב.');
        return;
      }
      let sentUserKey='',reason='',notClicked=false;
      try {sentUserKey=await sendSingleContinue(response.job,response.token,response.prompt||'המשך');}
      catch(e){reason=e?.message||String(e);notClicked=e?.gacNotClicked===true;}
      const registered=await sendCommand('SEND_RESULT',{
        token:response.token, success:Boolean(sentUserKey), sentUserKey,reason,notClicked
      });
      if(registered?.ok && registered.job)acceptJob(registered.job);
      else console.warn('[GPT Auto Continue] send state could not be committed; no automatic retry',registered?.error);
    } finally {clearTimeout(slowAcquire);scheduledActionRunning=false;}
  }

  async function detectUnknownPlanTotal(currentJob,s) {
    if(currentJob?.trustedCount || currentJob?.autoTotalDiscovery!==true || s.isGenerating ||
       !['watching','scheduled'].includes(currentJob.status) ||
       Date.now()-lastPlanDiscoveryAt<4500) return;
    lastPlanDiscoveryAt=Date.now();
    const result=scanPlan(s,latestTurns());
    result.source=result.totalSource;
    if(!Number.isInteger(result.total) || result.total<=currentJob.completed ||
       result.total>10000)return;
    const adopted=await sendCommand('AUTO_ADOPT_TOTAL',{
      total:result.total,source:result.source,evidenceVerified:true
    });
    if(adopted?.adopted) job=adopted.job;
  }

  async function recognizeFollowup(currentJob,s,boundManual=false){
    // Partial upgrades or old test harnesses can temporarily lack the optional
    // batch detector. Never crash the existing V10 stage monitoring in that case.
    if (currentJob.run || currentJob.trustedCount || typeof GACRoundEngine === 'undefined') return false;
    // The latest USER instruction is authoritative, not an old stage number
    // in an assistant-generated plan. A finished job remains observable.
    if(!['done','watching','paused','scheduled'].includes(currentJob.status))return false;
    // Explicit user changes to the plan can supersede a queued, NOT YET SENT
    // continue; a real in-flight or uncertain send is still protected by worker.
    if(currentJob.status==='paused' && currentJob.pauseKind==='user')return false;
    const userKey=String(s.latestUserKey||'');
    if(!userKey || (!boundManual && userKey===currentJob.expectedUserKey) ||
       userKey===currentJob.latestBatchUserKey || (boundManual && currentJob.manualUserKey!==userKey))return false;
    const last=latestTurns();
    const userText=getText(last.userEl).slice(0,3000);
    const freshAssistant=s.assistantIsLast && !!s.key && s.key!==currentJob.lastHandledKey;
    const plan=GACRoundEngine.inspectUser(userText,{
      assistantText:freshAssistant?s.text:'',currentTotal:currentJob.total});
    if(!plan || (boundManual && plan.reason!=='assistant-confirmed-count'))return false;
    const result=await sendCommand('FOLLOWUP_PLAN',{
      boundManual,
      origin:'auto',latestUserKey:userKey,userText,
      oldAssistantKey:s.key,oldAssistantText:s.text.slice(0,7500),
      freshAssistant,assistantText:freshAssistant?s.text.slice(0,1200):''
    });
    if(result?.restarted && result?.job){
      acceptJob(result.job);
      completionState=null;
      return true;
    }
    return false;
  }

  function rememberManualSubmit(event){
    if(!event.isTrusted||!job||!isCorrectChat(job)||!GACManualTurnState.eligible(job))return;
    const editor=getComposer();
    if(!editor)return;
    if(event.type==='keydown'){
      if(event.key!=='Enter'||event.shiftKey||event.ctrlKey||event.altKey||event.metaKey||event.isComposing||
         !editor.contains(event.target)||!readComposer(editor))return;
    }else{
      const button=getSendButton();if(!button||!button.contains(event.target)||button.disabled)return;
    }
    if(latestTurns().userKey!==job.expectedUserKey)return;
    manualSubmitGesture={jobId:job.id,chatUrl:job.chatUrl,previousKey:job.expectedUserKey,
      completed:job.completed,at:Date.now()};
  }
  document.addEventListener('keydown',rememberManualSubmit,true);
  document.addEventListener('click',rememberManualSubmit,true);
  async function adoptManualTurn(currentJob,s){
    if(!GACManualTurnState.eligible(currentJob)||!isCorrectChat(currentJob)||!s.latestUserKey||
       s.latestUserKey===currentJob.expectedUserKey)return false;
    const t=latestTurns();
    if(t.userKey!==s.latestUserKey)return false;
    const ordered=t.turns.map((el,i)=>({role:roleOfTurn(el),key:turnKey(el,roleOfTurn(el),i)}));
    const proof=GACManualTurnState.proof(currentJob,ordered,manualSubmitGesture,Date.now());
    if(!proof)return false;
    const userText=getText(t.userEl).replace(/\s+/g,' ').trim();
    proof.textHash=userText?signature(userText):null;
    proof.anchorKey=ordered[t.userIndex-1]?.key||null;
    // Explicit stage-count changes keep their existing plan logic. A normal
    // note, correction or question has no such requirement.
    if(await recognizeFollowup(currentJob,s))return true;
    if(job?.id!==currentJob.id||job?.expectedUserKey!==currentJob.expectedUserKey)return false;
    const result=await sendCommand('ADOPT_MANUAL_TURN',{proof});
    if(result?.adopted&&result.job){acceptJob(result.job);manualSubmitGesture=null;return true;}
    return false;
  }

  async function tick() {
    if(working)return;
    working=true;
    lastTickStartedAt=Date.now();
    let tickFailed=false;
    let scanHealthy=false;
    try {
      // Storage events are a fast path, not the only way to see the new cycle.
      if(Date.now()-lastJobRefreshAt>12000)await refreshJob();
      if(!job||!isCorrectChat(job)||(!['watching','scheduled','checkpoint_scheduled','done','paused'].includes(job.status) &&
        !(job.run && ['awaiting_checkpoint','archive_staging','handoff_ready'].includes(job.status))))return;
      if(window.__GPT_AUTO_CONTINUE_MOBILE__ && job.tabId!==chrome.__mobileTabId)return;
      const s=snapshot();
      scanHealthy=Boolean(getComposer() && (s.key || s.isGenerating || job.manualTransfer?.kickoffPending));
      // The handoff monitor owns chat-length alerts, including the disabled composer.
      if(['watching','scheduled','checkpoint_scheduled'].includes(job.status) && platformBlocked(s)){
        await pauseForPlatform();return;
      }
      if(job.status==='paused' && String(job.reason||'').startsWith('זוהתה אזהרת מערכת'))return;
      await clearLegacyAuditDraft(job);
      await detectUnknownPlanTotal(job,s);
      if(job.status==='done'||job.status==='paused'){
        if(job.status==='done' && await recognizeFollowup(job,s))return;
        if(job.status==='paused' && await adoptManualTurn(job,s))return;
        if(job.status==='paused' && !s.isGenerating && Date.now()-lastPauseReviewAt>15000){
          lastPauseReviewAt=Date.now();
          const editor=getComposer();
          const restored=await sendCommand('RESUME_STALE_REVIEW',{view:{
            key:s.key,latestUserKey:s.latestUserKey,assistantIsLast:s.assistantIsLast,
            isGenerating:s.isGenerating,hasComposer:Boolean(editor),
            hasDraft:Boolean(readComposer(editor)),dialogOpen:isDialogOpen()
          }});
          if(restored?.resumed){job=restored.job;return;}
        }
        if(job.status==='done'||job.status==='paused')return;
      }
      // Unknown selectors must not leave a job "green" forever. Allow page loads,
      // temporary composer replacement, and streaming, then pause explicitly.
      const healthy = Boolean(job.status==='scheduled' || (getComposer() && (s.key || job.manualTransfer?.kickoffPending)));
      if (healthy) unhealthySince=0;
      else if (document.visibilityState !== 'visible') {
        // Browser background tabs often temporarily have no conversation DOM.
        // Their absence must never accumulate a timeout that immediately pauses
        // the project when the user switches back to this tab.
        unhealthySince=0;
        if(job.status==='watching')await publishDetection(job,'dom-unavailable','תוכן השיחה או שדה הכתיבה לא נטענו בלשונית הרקע.',s);
        return;
      } else if (!unhealthySince) unhealthySince=Date.now();
      else if (!s.isGenerating && Date.now()-unhealthySince>75000) {
        await pause('ממשק ChatGPT השתנה או ששדה הכתיבה/ההודעות אינם זמינים במשך זמן ממושך. עצרתי במקום להציג מעקב פעיל שאינו עובד.');
        return;
      }
      // A manual user message is not a new automatically completed stage.
      // Check it even when the last turn is a user turn (before any assistant reply).
      if (job.expectedUserKey && s.latestUserKey && s.latestUserKey !== job.expectedUserKey) {
        // A hidden tab may be mid-hydration, showing an incomplete/foreign turn.
        // Do not permanently pause a DIFFERENT project solely because another
        // ChatGPT window was brought to the foreground.
        const background=document.visibilityState!=='visible';
        if(!background && Date.now()-becameVisibleAt<2500)return;
        // ChatGPT sometimes swaps or rekeys an existing user bubble after sending.
        // The V6/V7 monitor treated this as a *new* manual message and paused after
        // its first automatic continue. Permit a limited, content-verified rebind
        // only when the original id is no longer present anywhere in the DOM.
        if(manualSubmitGesture?.jobId===job.id && manualSubmitGesture.previousKey===job.expectedUserKey &&
           await adoptManualTurn(job,s))return;
        const turns = allTurns();
        const priorUserStillVisible = turns.some((el, i) =>
          roleOfTurn(el) === 'user' && turnKey(el, 'user', i) === job.expectedUserKey);
        const currentTurns=latestTurns();
        const latestUserText = getText(currentTurns.userEl).trim();
        if(!priorUserStillVisible && job.manualUserKey===job.expectedUserKey && latestUserText && currentTurns.userIndex>0){
          const before=currentTurns.turns[currentTurns.userIndex-1];
          const replacement=await sendCommand('REKEY_MANUAL_TURN',{proof:{
            previousKey:job.expectedUserKey,newKey:s.latestUserKey,previousKeyStillVisible:false,
            completedBefore:job.completed,textHash:signature(latestUserText.replace(/\s+/g,' ').trim()),
            anchorKey:turnKey(before,roleOfTurn(before),currentTurns.userIndex-1)
          }});
          if(replacement?.rekeyed&&replacement.job){acceptJob(replacement.job);return;}
        }
        if (!priorUserStillVisible && (!background || (s.assistantIsLast && getComposer())) && job.initialUserTextHash &&
            !job.lastSentAt && !job.lastSentUserKey && latestUserText &&
            ['watching','scheduled'].includes(job.status)) {
          const replacement=await sendCommand('REKEY_STABLE_INITIAL',{
            previousKey:job.expectedUserKey,newUserKey:s.latestUserKey,
            previousKeyStillVisible:false,latestUserText:latestUserText.slice(0,3000)
          });
          if(replacement?.ok && replacement.rekeyed){acceptJob(replacement.job);return;}
        }
        const boundary=typeof rekeyProof==='function'?rekeyProof(job):null;
        if (job.status === 'watching' && job.lastSentUserKey && boundary &&
            !priorUserStillVisible && latestUserText === (job.lastAutomatedMessage||'המשך')) {
          const recovery = await sendCommand('REKEY_AUTO_MESSAGE', {
            previousKey: job.expectedUserKey,
            newUserKey: s.latestUserKey,
            previousKeyStillVisible: priorUserStillVisible,
            latestUserText,verifiedBoundary:true, ...boundary
          });
          if (recovery?.ok && recovery.job?.status === 'watching') {
            acceptJob(recovery.job);
            return; // Wait for next polling turn to check the new assistant response.
          }
        }
        if(await adoptManualTurn(job,s))return;
        // A missing/rekeyed bubble is a waiting condition, not a permanent pause.
        // No old queued send can run while the user identity differs.
        if(job.status==='watching')await publishDetection(job,'identity-mismatch','ממתין לאימות הודעת המשתמש החדשה; המעקב נשאר פעיל.',s);
        return;
      }
      if (job.status === 'watching') {
        const observedJob=job;
        await observeCompletion(observedJob, s);
        if(job?.id!==observedJob.id||job?.status!=='watching'||job?.completed!==observedJob.completed)return;
        // This is NOT a re-send of a previous click. Only reconcile a completed
        // stage for which the worker has no recorded/scheduled send.
        if (!observedJob.run && !observedJob.trustedCount && Date.now()-lastRepairCheck>4500) {
          lastRepairCheck=Date.now();
          await repairOrWait(observedJob,s);
        }
      } else if(job.status==='scheduled')await handleScheduled(job, s);
      await heartbeat(job,s);
    } catch (e) {
      tickFailed=true;
      consecutiveTickErrors++;
      console.warn('[GPT Auto Continue] monitor warning:', e);
      if(consecutiveTickErrors>=3 && consecutiveTickErrors%5===3){
        void sendCommand('MONITOR_FAILURE',{count:consecutiveTickErrors,detail:String(e?.message||e).slice(0,220)});
      }
    } finally {
      working=false;
      if(!tickFailed){
        consecutiveTickErrors=0;
        if(scanHealthy)lastTickOkAt=Date.now();
      }
    }
  }

  function scheduleTick(delay = 100) {
    const waitMs=typeof delay==='number'?Math.max(0,delay):100;
    const due=Date.now()+waitMs;
    if(due>=tickDue)return;
    clearTimeout(tickTimer);
    tickDue=due;
    tickTimer=setTimeout(() => {
      tickDue=Infinity;
      if(working)scheduleTick();
      else void tick();
    },waitMs);
  }

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if(message?.command==='REPAIR_PAUSED_FROM_POPUP') {
      (async()=>{
        const current=job;
        if(!current || current.status!=='paused' || !isCorrectChat(current))
          return {ok:false,reason:'אין מעקב מושהה משויך לשיחה הזאת.'};
        const s=snapshot();
        const view={ key:s.key, latestUserKey:s.latestUserKey,
          assistantIsLast:s.assistantIsLast,isGenerating:s.isGenerating,
          hasComposer:Boolean(getComposer()),hasDraft:Boolean(readComposer(getComposer())),
          dialogOpen:isDialogOpen(),fingerprint:s.fingerprint,
          analysis:GACStageEngine.analyze({text:s.text,completed:current.completed,
            total:current.total,mode:current.mode}) };
        const result=await sendCommand('REPAIR_PAUSED_STAGE',{view,userApproved:true});
        return {ok:result?.ok===true && result?.repaired===true,
          repaired:result?.repaired===true,reason:result?.reason||result?.error||'',
          job:result?.job||null};
      })().then(reply,e=>reply({ok:false,error:e?.message||String(e)}));
      return true;
    }
    if(message?.command==='RECHECK_MONITOR') {
      // A worker alarm wakes an inactive tab; run NOW rather than relying on
      // a background setTimeout, which Chrome may heavily throttle.
      if(Date.now()-lastJobRefreshAt>12000)void refreshJob().then(()=>tick());
      else void tick();
      reply({ok:true,jobId:job?.id||null,chatUrl:job?.chatUrl||null,status:job?.status||null,
        monitorOkAt:lastTickOkAt,monitorStartedAt:lastTickStartedAt,
        tickErrorCount:consecutiveTickErrors,monitorBusy:working});
      return;
    }
    if(message?.command==='MONITOR_PREFLIGHT') {
      const current=job;
      const s=snapshot();
      const composer=getComposer();
      reply({ok:true,at:Date.now(),jobId:current?.id||null,
        chatUrl:normalizedUrl(),status:current?.status||null,
        monitorOkAt:lastTickOkAt,monitorStartedAt:lastTickStartedAt,
        tickErrorCount:consecutiveTickErrors,
        composerReady:Boolean(composer),draft:Boolean(readComposer(composer)),
        dialog:isDialogOpen(),generating:s.isGenerating,
        assistantPresent:Boolean(s.key),assistantIsLast:s.assistantIsLast,
        detection:current?.status==='watching'?replyDetection:null,
        assistantKey:s.key,latestUserKey:s.latestUserKey,
        queuedAssistantMatches:['scheduled','checkpoint_scheduled'].includes(current?.status) &&
          s.key===current.queuedFromKey && s.fingerprint===current.queuedFingerprint,
        queuedUserMatches:['scheduled','checkpoint_scheduled'].includes(current?.status) &&
          s.latestUserKey===current.scheduledUserKey});
      return;
    }
    if(message?.command==='CHECK_REPAIR') {
      (async()=>{
        const current=job;
        if(current?.status==='scheduled' && isCorrectChat(current)) {
          const seconds=Number.isFinite(current.dueAt)?Math.ceil((current.dueAt-Date.now())/1000):null;
          if(seconds!==null && seconds>0) {
            reply({ok:true,recovered:false,scheduled:true,reason:`המשך לשלב ${current.completed+1} מתוזמן בעוד ${seconds} שניות.`});
            return;
          }
          await handleScheduled(current,snapshot());
          const latest=await sendCommand('GET_JOB');
          const fresh=latest?.job||current;
          reply({ok:true,recovered:fresh.status==='watching'&&fresh.verifiedAutoSends>current.verifiedAutoSends,
            scheduled:fresh.status==='scheduled',reason:fresh.status==='sending'?'מאמת שליחה אחת.':
              fresh.status==='watching'?'המעקב פועל וממתין לתשובה חדשה.':
              fresh.schedulerHealth?.detail||fresh.reason||'הבדיקה בוצעה; ממתינים לתנאי שליחה תקינים.'});
          return;
        }
        const result=await repairOrWait(current,snapshot(),true);
        reply(result);
      })().catch(e=>reply({ok:false,error:e.message||String(e)}));
      return true;
    }
    if (message?.command === 'DIAGNOSTICS') {
      const s = snapshot();
      const turns = allTurns();
      const editor = getComposer();
      const sendButton = getSendButton();
      const details = {
        activeChat: Boolean(/\/c\/[^/]+/.test(location.pathname)),
        turns: turns.length, userTurns: turns.filter((el) => roleOfTurn(el) === 'user').length,
        assistantTurns: turns.filter((el) => roleOfTurn(el) === 'assistant').length,
        hasComposer: Boolean(editor), hasSendButton: Boolean(sendButton),
        sendButtonHiddenNormally: !sendButton && (s.isGenerating || !readComposer(editor)),
        sendEnabled: Boolean(sendButton && !sendButton.disabled && sendButton.getAttribute('aria-disabled') !== 'true'),
        hasAssistant: Boolean(s.key), isGenerating: s.isGenerating,
        generationReason:s.generationReason, replyDetection:replyDetection,
        assistantIsLast: s.assistantIsLast, chatUrl: normalizedUrl(),
        currentJobStatus: job?.status || 'none', lastAssistantLength: s.text.length,
        lastAssistantKey: s.key || '',
        lastHandled: Boolean(s.key && s.key === job?.lastHandledKey),
        automaticSends: Number(job?.verifiedAutoSends || 0),
        expectingUserKey: job?.expectedUserKey || '',
        latestUserKey: s.latestUserKey || '',
        composerHasDraft: Boolean(readComposer(editor)),
        stageProgress: job?.trustedCount?null:GACStageEngine.inspectProgress({
          userTexts: turns.filter(el => roleOfTurn(el) === 'user').map(getText),
          assistantTexts: turns.filter(el => roleOfTurn(el) === 'assistant').slice(-20).map(getText),
          conversationTurns: turns.slice(-80).map(el=>({role:roleOfTurn(el),text:getText(el)})),
          isGenerating: s.isGenerating
        }),
        // The queued answer is stage N that ALREADY finished. Re-parsing it as
        // the anticipated stage N+1 incorrectly displays "expected N+1" HOLD.
        analysisFor:job?.status==='scheduled' ? `מאמת שוב את שלב ${job.completed} שכבר הסתיים` : 'בודק את השלב הבא',
        stageAnalysis: job && s.key && s.assistantIsLast && !s.isGenerating ? GACStageEngine.analyze({
          text:s.text,completed:job.status==='scheduled'?Math.max(0,job.completed-1):job.completed,
          total:job.total,mode:job.mode,trustedCount:job.trustedCount===true
        }) : null,
        scheduled:job?.status==='scheduled'?{
          stage:job.completed,next:job.completed+1,
          dueAt:job.dueAt,overdueMs:Number.isFinite(job.dueAt)?Math.max(0,Date.now()-job.dueAt):null,
          pending:job.schedulerHealth||null,
          queuedCycle:job.stageCycle?.phase||null
        }:null,
        recovery:job?.status==='watching' ? GACRecoveryEngine.evaluate(job,recoveryView(job,s),Date.now(),true) : null,
        replyWait:job ? GACRecoveryEngine.replyWait(job,recoveryView(job,s),Date.now()) : null,
        latestCyclePhase:job?.stageCycle?.phase||'',
        lastMonitorAt:job?.monitor?.at||null
      };
      const issues = [];
      if (!details.hasAssistant) issues.push('לא זוהו הודעות עוזר. ייתכן שמבנה שיחת ChatGPT השתנה.');
      if (!details.hasComposer) issues.push('לא נמצא שדה כתיבה תקין.');
      // No visible Send button is normal both during generation and with an empty editor.
      if (!details.hasSendButton && !details.isGenerating && details.composerHasDraft) {
        issues.push('יש טקסט בשדה אך כפתור השליחה לא נמצא; ייתכן שמבנה ChatGPT השתנה.');
      }
      if (details.isGenerating) issues.push('ChatGPT עדיין מייצר תשובה; המעקב ימתין אוטומטית לסיום.');
      if (details.composerHasDraft) issues.push('יש טיוטה בשדה ההודעה; אין לשלוח מעליה.');
      if (!details.assistantIsLast) issues.push('ההודעה האחרונה היא של המשתמש; המערכת מחכה לתשובה.');
      if (details.lastHandled && details.currentJobStatus==='watching') issues.push('תשובת העוזר האחרונה כבר טופלה; מחכים לתשובה חדשה.');
      reply({ ok: true, details, issues });
    } else if (message?.command === 'SNAPSHOT') {
      const t=latestTurns();const s=snapshot(t);
      const scan=message.plan!==false;
      const progress=scan?scanPlan(s,t):{};
      reply({ ok:true, snapshot:{
        key:s.key,latestUserKey:s.latestUserKey,fingerprint:s.fingerprint,
        isGenerating:s.isGenerating,hasAssistant:Boolean(s.key),hasComposer:Boolean(getComposer()),
        hasSendButton:Boolean(getSendButton()),assistantIsLast:s.assistantIsLast,chatUrl:normalizedUrl(),
        latestUserText:String(t.userEl?.textContent||'').slice(0,3000),
        latestAssistantText:s.text.slice(0,7500),latestAssistantTail:s.text.slice(-12000),
        latestProjectFile:s.assistantIsLast?GACDomAdapter.latestOutput(t.turns,true,true)?.name:null,
        suggestedTotal:progress.total??null,totalSource:progress.totalSource??null,
        lastReportedStage:progress.reportedStage??null,suggestedCompleted:progress.recommendedCompleted??null,
        stageSource:progress.evidenceSource??null,stageState:progress.state??null,activeStage:progress.activeStage??null,
        latestCompletedStage:progress.lastCompletedStage??null,stageConfidence:progress.confidence??0,
        stageBasis:progress.basis??null,stageDescription:progress.description??null,userDeclaration:progress.userDeclaration??null,
        latestAssistantHasBlocker:scan?GACStageEngine.hasUnfinishedRequest(s.text):GACStageEngine.responseNeedsUser(s.text),
        platformWarning:platformBlocked(s),hasDraft:Boolean(readComposer(getComposer())),dialogOpen:isDialogOpen(),planScanned:scan
      }});
    }
  });

  function acceptJob(next){
    if(next?.id && next.id===job?.id && Number(next.updatedAt)<Number(job.updatedAt))return;
    const previous=job;
    job=next&&isCorrectChat(next)?next:null;
    if(previous?.id!==job?.id||previous?.chatUrl!==job?.chatUrl)manualSubmitGesture=null;
    if(previous?.id!==job?.id || previous?.status!==job?.status ||
       previous?.completed!==job?.completed || previous?.chatUrl!==job?.chatUrl || previous?.mode!==job?.mode ||
       previous?.lastHandledKey!==job?.lastHandledKey || previous?.expectedUserKey!==job?.expectedUserKey){
      completionState=null;queuedStability=null;replyDetection=null;lastDetectionCode='';lastDetectionAt=0;
    }
  }
  async function refreshJob(){
    if(refreshPromise)return refreshPromise;
    const serial=++refreshSerial;
    lastJobRefreshAt=Date.now();
    refreshPromise=(async()=>{
      const resp=await sendCommand('GET_JOB');
      if(serial!==refreshSerial||!resp?.ok)return;
      ownTabId=resp.tabId;
      acceptJob(resp.job);
    })().finally(()=>{refreshPromise=null;});
    return refreshPromise;
  }
  function acceptJobStorageChanges(changes,area){
    if(area!=='local'||!Number.isInteger(ownTabId))return;
    if(!Object.entries(changes).some(([key,c])=>key.startsWith('gac_v10_job_')&&
      (c?.newValue?.tabId===ownTabId||c?.oldValue?.tabId===ownTabId)))return;
    // Re-read after any in-progress GET_JOB; never apply a stale storage event.
    void (async()=>{if(refreshPromise)await refreshPromise;await refreshJob();scheduleTick();})().catch(e=>console.warn('[GAC] refresh failed',e));
  }
  chrome.storage.onChanged.addListener(acceptJobStorageChanges);
  async function initialize(){
    await refreshJob();
    if(job?.status==='sending'&&isCorrectChat(job))await pause('הדף נטען מחדש באמצע שליחה. בדוק אם "המשך" נשלח; אין שליחה חוזרת אוטומטית.');
    scheduleTick();
  }

  // Internal, isolated-world bridge for the new overnight module. The proven V6
  // monitor and send guards are deliberately reused, not reimplemented.
  window.__GAC_V7_CORE__ = {
    snapshot, latestTurns, allTurns, roleOfTurn, getText, getComposer, readComposer, getSendButton,
    isGenerating, isDialogOpen, fillEditor, sendSingleContinue, signature, normalizedUrl,
    isVisible, wait, getJob: () => job
  };

  document.addEventListener('visibilitychange', () => {
    if(document.visibilityState==='visible') {
      becameVisibleAt=Date.now();
      unhealthySince=0;
      completionState=null;
    }
    scheduleTick();
  }, { passive: true });
  window.addEventListener('pageshow', scheduleTick, { passive: true });
  const observer = new MutationObserver(scheduleTick);
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter:['class','data-is-streaming','data-streaming','data-testid','data-message-id','aria-label','aria-disabled','disabled','data-turn-id'] });
  setInterval(() => { void tick(); }, 1100);
  void initialize();
})();
