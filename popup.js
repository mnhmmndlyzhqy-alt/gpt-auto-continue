(() => {
  'use strict';
  const el = (id) => document.getElementById(id);
  let activeTab = null;
  let latestJob = null;
  let userEditedCounts = false;
  let scanSerial=0;
  let scanRunning=false;
  let lastSnapshot = null;
  let nightControlsFor = null;
  let reconnectCandidateId = null;
  let manualActiveJobId=null;
  let manualActiveDirty=false;
  let backupRefresh=0;
  let overdueNudge=null;
  const manualUi=()=>{
    const chosen=el('manualAuthority').checked;
    el('manualKickoffRow').hidden=!chosen;
    el('manualDisclaimer').hidden=!chosen;
    const hint=el('manualTransferHint');
    const declaration=lastSnapshot?.userDeclaration;
    hint.hidden=!declaration;
    if(declaration) hint.textContent=`הודעת ההתקדמות שלך זוהתה: ${declaration.completed} הושלמו${declaration.total?' מתוך '+declaration.total:''}; הבא ${declaration.completed+1}. המקור הוא הודעתך בשיחה החדשה.`;
  };
  function updateCounterPreview() {
    const completed = Number(el('completed').value);
    const total = Number(el('total').value);
    const box = el('counterHint');
    if (!Number.isInteger(completed) || completed < 0 || !Number.isInteger(total) || total < 1) {
      box.hidden = true;
      return;
    }
    const shownNext = completed < total ? completed + 1 : null;
    const recommended = lastSnapshot?.suggestedCompleted;
    const confidence = Number(lastSnapshot?.stageConfidence || 0);
    if (userEditedCounts || el('manualAuthority').checked) {
      box.textContent=`מונה ידני: ${completed}/${total}; נותרו ${Math.max(0,total-completed)}. לא נבדקים מספרי שלבים בתשובות. השלב הבא: ${shownNext??'הכול הושלם'}.`;
      box.hidden=false;
    } else if (Number.isInteger(recommended) && confidence >= 0.8 && recommended !== completed) {
      const next = Math.min(total, recommended + 1);
      box.textContent = `לפי השיחה נראה ש-${recommended} שלבים הושלמו וששלב ${next} הוא הבא או בביצוע. הזנת ${completed}. ` +
        (Math.abs(recommended - completed) === 1 && confidence >= 0.89
          ? 'אם הראיות חד-משמעיות המערכת תסנכרן סטייה של שלב אחד בעת ההפעלה.'
          : 'קיימת אי-התאמה משמעותית. יש לבדוק את המונה לפני שליחה.');
      box.hidden = false;
    } else {
      box.textContent = shownNext ? `הוגדרו ${completed} שלבים שהושלמו. המערכת תעקוב אחרי שלב ${shownNext} מתוך ${total}.`
        : `כבר הושלמו ${total} שלבים. אין צורך בשליחת "המשך".`;
      box.hidden = false;
    }
  }
  function useManualCount(){userEditedCounts=true;scanSerial++;scanRunning=false;el('scan').disabled=false;
    el('stageHint').textContent='מונה ידני פעיל — אין צורך בסריקת התוכנית.';el('stageHint').classList.remove('unknown');
    el('mode').value='response';el('mode').disabled=true;updateCounterPreview();}
  el('total').addEventListener('input',useManualCount);
  el('completed').addEventListener('input',useManualCount);
  el('manualAuthority').addEventListener('change',()=>{manualUi();updateCounterPreview();});
  el('runEnabled').addEventListener('change',()=>{el('runOptions').hidden=!el('runEnabled').checked;});
  el('replaceOldTracker').addEventListener('change',()=>{
    if(el('replaceOldTracker').checked)el('manualAuthority').checked=true;
    manualUi();updateCounterPreview();
  });
  const command = (name, extra = {}) => chrome.runtime.sendMessage({ command: name, tabId: activeTab?.id, url: activeTab?.url, ...extra });
  const norm = (url) => {
    try {
      const u = new URL(url);
      if (!['chatgpt.com', 'chat.openai.com'].includes(u.hostname)) return null;
      if (!/(?:^|\/)c\/[^/]+(?:\/|$)/.test(u.pathname)) return null;
      return `https://chatgpt.com${u.pathname.replace(/\/$/, '')}`;
    } catch (_) { return null; }
  };
  const feedback = (text) => { el('feedback').textContent = text; el('feedback').hidden = !text; };
  const siteWarning = (text) => { el('siteWarning').textContent = text; el('siteWarning').hidden = !text; };

  async function getSnapshot(plan=true) {
    let timer;
    try {
      return await Promise.race([chrome.tabs.sendMessage(activeTab.id,{command:'SNAPSHOT',plan}),
        new Promise(resolve=>{timer=setTimeout(()=>resolve({ok:false,error:plan?'הסריקה לא הסתיימה בזמן. ניתן להקליד את המונה ידנית ולהתחיל.':'לא התקבלה תשובה מהלשונית. רענן את ChatGPT.'}),5000);})]);
    } catch (_) {
      return { ok: false, error: 'לא הצלחתי לתקשר עם שיחת ChatGPT. רענן את העמוד ונסה שוב.' };
    } finally{clearTimeout(timer);}
  }

  el('readinessNow').addEventListener('click',async()=>{
    const box=el('readinessResult');box.hidden=false;
    box.textContent='בודק את כל שיחות המעקב...';
    const btn=el('readinessNow');btn.disabled=true;
    try{
      const res=await command('READINESS_CHECK');
      if(!res?.ok)throw Error(res?.error||'בדיקת המוכנות נכשלה.');
      const summary=res.allReady?'✓ כל המעקבים הפעילים עברו בדיקת מוכנות כרגע (לא ערובה לפעולה רציפה).':
        '⚠ יש מעקבים פעילים שאינם מוכנים להשארה ללא השגחה.';
      const lines=(res.jobs||[]).map(j=>`${j.ignored?'· לא פעיל':j.ready?'✓ תקין':'⚠ לבדיקה'} | ${j.completed}/${j.total} | לשונית ${j.tabId} | ${j.status} | ${j.detail}`);
      box.textContent=[summary,`מעקבים פעילים: ${res.activeCount}; נבדקו: ${res.jobs.length}`,...lines,
        'הבדיקה מקומית לפרופיל הדפדפן הזה בלבד: Chrome ו-Edge אינם חולקים מצב מעקב. אין להפעיל אותה שיחה בשניהם. המחשב חייב להישאר ער, ו-Chrome עשוי להקפיא לשוניות. אין הבטחה לעבודה רציפה ללא השגחה.'].join('\n');
    }catch(e){box.textContent=String(e?.message||e);}
    finally{btn.disabled=false;}
  });
  el('diagnose').addEventListener('click', async () => {
    const box = el('diagnosticResult');
    box.hidden = false;
    box.textContent = 'בודק את ממשק השיחה...';
    if (!activeTab || !norm(activeTab.url)) {
      box.textContent = 'צריך לפתוח שיחה שמורה ב-chatgpt.com/c/... כדי לבדוק אותה.';
      return;
    }
    try {
      const result = await chrome.tabs.sendMessage(activeTab.id, { command: 'DIAGNOSTICS' });
      if (!result?.ok) throw new Error(result?.error || 'אין תשובה ממנגנון הזיהוי.');
      const d = result.details;
      const status = [
        `זוהו ${d.assistantTurns} תשובות ו-${d.userTurns} הודעות שלך.`,
        `שדה כתיבה: ${d.hasComposer ? 'נמצא' : 'לא נמצא'}; כפתור שליחה: ${d.hasSendButton ? 'נמצא' : d.isGenerating ? 'מוחלף בכפתור עצירה (תקין)' : d.sendButtonHiddenNormally ? 'יופיע לאחר הקלדה (תקין)' : 'לא נמצא'}.`,
        `יצירת תשובה: ${d.isGenerating ? 'עדיין מתבצעת; המערכת לא תשלח דבר עד לסיום' : 'לא זוהתה'}.`,
        `מצב מעקב: ${d.currentJobStatus}.`,
        d.stageProgress ? `לפי השיחה: ${d.stageProgress.description}.` : '',
        d.replyDetection ? `זיהוי סיום: ${d.replyDetection.detail} (${d.generationReason||'לא ידוע'})` : '',
        d.stageAnalysis ? `${d.analysisFor||'פענוח תשובה'}: ${d.stageAnalysis.decision} (${d.stageAnalysis.reason})` : '',
        d.scheduled ? `תזמון: שלב ${d.scheduled.stage} הושלם; הבא ${d.scheduled.next}. ${
          d.scheduled.overdueMs>0?'עברו '+Math.round(d.scheduled.overdueMs/1000)+' שניות ממועד השליחה.':
          'ממתין למועד השליחה.'} ${d.scheduled.pending?.detail||''}` : '',
        d.recovery ? `בדיקת התאוששות: ${d.recovery.safe ? 'ניתן לתזמן בבטחה' : d.recovery.reason}` : '',
        d.replyWait ? `תשובה מתעכבת: ${d.replyWait}` : ''
      ].filter(Boolean);
      if (result.issues?.length) status.push('אזהרות: ' + result.issues.join(' '));
      else status.push('הבדיקה המקומית תקינה. לא נשלחה הודעה בפעולת האבחון.');
      box.textContent = status.join('\n');
      box.style.whiteSpace = 'pre-wrap';
    } catch (e) {
      box.textContent = 'לא הצלחתי לתקשר עם הדף: ' + (e?.message || String(e)) + '. נסה לרענן את שיחת ChatGPT.';
    }
  });

  const stateMap = {
    watching: ['עוקב ברציפות', 'מנטר תשובות, מזהה סיום שלב, בודק תקיעות ומתאושש אוטומטית כאשר בטוח לשלוח.'],
    scheduled: ['מתוזמן', 'השלב הסתיים. מתכונן לשליחת "המשך"...'],
    sending: ['שולח', 'מאמת שליחה אחת של "המשך"...'],
    paused: ['מושהה', 'המעקב מושהה, לא נשלחות הודעות.'],
    done: ['הושלם', 'סבב השלבים הנוכחי הושלם. אם תוסיף בשיחה חלקים חדשים, המעקב יזהה ויחזור לפעול.'],
    error: ['נעצר', 'המערכת עצרה מחשש לשליחה כפולה או תקלה.'],
    checkpoint_scheduled: ['גיבוי', 'השלב הסתיים. מתזמן בקשה ל-ZIP עדכני לפני החלפת שיחה...'],
    awaiting_checkpoint: ['מחכה ל-ZIP', 'ChatGPT מכין נקודת שחזור מלאה. לא סופר זאת כשלב חדש.'],
    archive_staging: ['שומר ZIP', 'מוריד ZIP עדכני ומאמת חתימת ארכיון.'],
    handoff_ready: ['מעביר', 'הארכיון נשמר בדפדפן; מעביר לשיחה חדשה.'],
    handoff_navigating: ['מגדיר צ׳אט חדש', 'מגדיר Chat רגיל + Extra High ומאמת את שני המצבים לפני העלאת הגיבוי.'],
    handoff_uploading: ['מעלה ZIP', 'מצרף את ZIP ההמשך לשיחה החדשה ושולח בקשת אימות.'],
    handoff_verifying: ['מאמת', 'מחכה ש-ChatGPT יפתח את קובץ המקור ויאשר אותו לפני המשך.']
  };

  function renderJob(job) {
    latestJob = job;
    el('setup').hidden = Boolean(job);
    el('active').hidden = !job;
    if (!job) {
      el('folderOutput').hidden=true;
      nightControlsFor=null;
      command('GET_LAST_REPORT').then(r=>{el('downloadLastReport').hidden=!r?.job || !(r.job.night?.enabled || r.job.status==='stopped');}).catch(()=>{});
      return;
    }
    el('downloadLastReport').hidden=true;
    if (nightControlsFor !== job.id) {
      el('activeNightEnabled').checked = Boolean(job.night?.enabled);
      el('activeAutoHandoff').checked = Boolean(job.night?.autoHandoff);
      el('activeRecoverFullChat').checked = job.night?.recoverFullChat!==false;
      el('activeSmartGoals').checked = job.smartGoals!==false;
      el('activeAutoBackups').checked = job.autoBackups!==false;
      el('activeEvery').value=String(job.night?.every||10);
      el('activeIdle').value=String(job.night?.idleMinutes||90);
      nightControlsFor=job.id;
    }
    el('nightStatus').textContent = job.night?.enabled ? 'פעיל' : 'כבוי';
    el('nightStats').textContent = job.night?.enabled
      ? `הושלמו ${Math.max(0,job.completed-(job.night.originalCompleted||0))} שלבים מאז ההפעלה. בוצעו ${job.night.handoffs||0} מעברי שיחות ו-${job.night.zipTransfers||0} גיבויי ZIP. ${job.completed>=job.total?'כל השלבים הושלמו.':`השלב הבא: ${job.completed+1} מתוך ${job.total}.`}`
      : 'מעקב V9 רציף פועל. אפשר להפעיל מצב לילה בלי להתחיל מעקב חדש.';
    el('forceHandoff').disabled=!job.night?.enabled || !job.night?.autoHandoff || !['watching','scheduled'].includes(job.status);
    const recoveryStatus=job.checkpoint?.recovery && ({
      archive_staging:['שומר קובץ','שומר את הקובץ האחרון לפני פתיחת שיחה חדשה.'],
      handoff_navigating:['פותח שיחת המשך','מכין שיחה חדשה לצירוף הקובץ ולהמשך.'],
      handoff_uploading:['מצרף קובץ','מצרף את הקובץ ושולח את ההקשר והשלב הבא.']
    })[job.status];
    const goalStatus=job.queuedGoal && job.status==='scheduled'?
      ['מתוזמן','מתכונן לבקש שיפור ממוקד ליעד '+job.queuedGoal.label]:null;
    const st = goalStatus || recoveryStatus || stateMap[job.status] || ['לא ידוע', ''];
    const batchNote=el('batchNote');
    const previous=Number(job.completedAcrossBatches)||0;
    const batchNo=Number(job.batchNumber)||1;
    batchNote.hidden=batchNo<=1&&!previous;
    batchNote.textContent=batchNo>1
      ? `\u05e1\u05d1\u05d1 ${batchNo} \u00b7 ${previous} \u05d7\u05dc\u05e7\u05d9\u05dd \u05d4\u05d5\u05e9\u05dc\u05de\u05d5 \u05d1\u05e1\u05d1\u05d1\u05d9\u05dd \u05e7\u05d5\u05d3\u05de\u05d9\u05dd. \u05de\u05d5\u05e6\u05d2\u05ea \u05d4\u05ea\u05e7\u05d3\u05de\u05d5\u05ea \u05d4\u05e1\u05d1\u05d1 \u05d4\u05e0\u05d5\u05db\u05d7\u05d9.` : '';
    el('doneCount').textContent = job.completed;
    el('totalCount').textContent = job.total;
    const next = job.completed + 1;
    el('currentStage').textContent = job.status === 'done' || job.completed >= job.total
      ? `✓ כל ${job.total} השלבים הושלמו; לא נשלח עוד המשך.`
      : job.status === 'scheduled'
        ? `✓ ${job.completed} הושלמו · עומדים לשלוח "המשך" לשלב ${next} מתוך ${job.total}`
        : `◉ שלב ${next} מתוך ${job.total} הוא השלב הבא / זה שנמצא כרגע בביצוע. ${job.completed} שלבים כבר הושלמו.`;
    if(job.mode==='response'){
      el('currentStage').textContent=job.status==='done' ?
        (job.evidence?.source==='all-done'?'✓ זוהה סיום מפורש של הפרויקט.':'✓ מכסת התשובות הסתיימה; לא יישלח המשך נוסף.') :
        `${job.completed}/${job.total} מחזורים · המונה אינו הוכחה להשלמת שלבים.`;
    }
    const run=job.run;
    el('activeMode').textContent=run?`ריצה לפי חלקים · ${run.checkpoints||0} מעברי שיחה · נותרו ${Math.max(0,job.total-job.completed)} חלקים.`:
      job.trustedCount?`מצב: מונה ידני קובע · נותרו ${Math.max(0,job.total-job.completed)} · אין אימות של מספרי שלבים.`:job.mode==='response'?'מצב: המשך אחרי כל תשובה מלאה. מכסת התשובות מוגבלת.':job.mode==='smart'?'מצב: חכם מחמיר — דורש הוכחת ביצוע שלב.':'מצב: סימון סיום מפורש.';
    const folder=job.folderTask;
    el('folderOutput').hidden=!folder;
    if(folder)el('folderOutput').textContent=`תיקיית תוצרים: ${folder.path} · ${folder.files.filter(file=>file.status==='done').length}/${folder.files.length} קבצים נשמרו`;
    el('progress').style.width = `${Math.min(100, job.completed / job.total * 100)}%`;
    if(manualActiveJobId!==job.id || !manualActiveDirty){
      el('manualActiveTotal').value=String(job.total);
      el('manualActiveCompleted').value=String(job.completed);
      manualActiveJobId=job.id;
      if(!manualActiveDirty){el('manualActiveConfirmed').checked=false;el('manualActiveKickoff').checked=false;}
    }
    el('statePill').textContent = st[0];
    el('statePill').className = `state-pill ${['paused','done','error'].includes(job.status) ? job.status : ''}`;
    let desc = st[1];
    if(job.mode==='response'){
      if(job.status==='watching')desc=job.replyDetection?.detail||'בודק אם התשובה האחרונה מוכנה לספירה.';
      if(job.status==='done')desc=job.evidence?.source==='all-done'?'זוהה דיווח סיום מפורש.':'מכסת מחזורי התשובה הסתיימה; אין בכך הוכחה שכל השלבים בוצעו.';
    }
    if (job.status==='scheduled') {
      const left=Number.isFinite(job.dueAt)?Math.ceil((job.dueAt-Date.now())/1000):null;
      if(left===null) desc='מועד השליחה חסר; המנגנון מנסה לשחזר תזמון שלא נשלח.';
      else if(left>0) desc=`הודעת "המשך" תישלח בעוד כ-${left} שניות, אם התנאים תקינים.`;
      else {
        const stamp=`${job.id}:${job.dueAt}`;
        if(activeTab?.id===job.tabId && overdueNudge?.stamp!==stamp && Date.now()-job.dueAt>1500 &&
            job.schedulerHealth?.stage!==job.completed){
          overdueNudge={stamp,unavailable:false};
          void chrome.tabs.sendMessage(job.tabId,{command:'RECHECK_MONITOR',jobId:job.id}).then(result=>{
            if(overdueNudge?.stamp===stamp)overdueNudge.unavailable=!result?.ok||result.jobId!==job.id;
          }).catch(()=>{if(overdueNudge?.stamp===stamp)overdueNudge.unavailable=true;});
        }
        const unavailable=overdueNudge?.stamp===stamp&&overdueNudge.unavailable;
        desc=job.schedulerHealth?.stage===job.completed&&job.schedulerHealth.detail?job.schedulerHealth.detail:
          unavailable?'לשונית ChatGPT לא השיבה לבדיקת המעקב. פתח את הלשונית כדי לבדוק אם נטענה.':'מועד השליחה הגיע. ממתינים לתשובה מלשונית ChatGPT.';
      }
    }
    if (activeTab?.id !== job.tabId) desc += ' המעקב משויך ללשונית אחרת.';
    if(run?.siteIssue?.active && job.status!=='paused')desc='זוהתה תקלה זמנית ב-ChatGPT. התוסף ממתין לחידוש השירות.';
    if (job.verifiedAutoSends > 0 && job.status === 'watching') desc += ` נשלחו ואומתו ${job.verifiedAutoSends} הודעות „המשך”; המעקב עדיין פועל.`;
    const health=el('healthStatus');
    health.title='';
    const monitorCode=job.monitorWatchdog?.code;
    const monitorMissingFor=Date.now()-Number(job.monitorWatchdog?.since||Date.now());
    if(job.status==='watching'&&job.unclearReply){
      health.textContent='⚠ התשובה הסתיימה אך ההמשך לא תוזמן: '+job.unclearReply.reason;
      health.title=job.unclearReply.reason;
    } else if (['unreachable','discarded','frozen','stale-monitor','out-of-sync','monitor-errors'].includes(monitorCode) && monitorMissingFor>60000) {
      health.textContent='⚠ מנגנון הרקע אינו מאומת כרגע ('+monitorCode+'). המצב נשמר ללא שליחת הודעות כפולות. בדוק לפני יציאה.';
    } else if(job.status==='watching' && job.replyDetection?.stage===job.completed){
      health.textContent='🔎 '+job.replyDetection.detail;
    } else if(['watching','scheduled'].includes(job.status) &&
      (monitorCode!=='responsive' || job.monitorWatchdog?.stable!==true ||
       Date.now()-Number(job.monitorWatchdog?.at||0)>100000)) {
      health.textContent='⏳ בדיקת תקינות הרקע עדיין מתבצעת. זו אינה שגיאת זיהוי סיום תשובה.';
    } else if (job.status==='watching' && job.lastSentAt && job.lastSentUserKey) {
      const elapsed=Math.max(0,Math.round((Date.now()-job.lastSentAt)/1000));
      health.textContent=`✅ הודעת „המשך” אומתה לפני ${elapsed} שניות. מחכה לתשובה הבאה; אם העמוד נתקע יתבצע רענון יחיד ללא שליחה כפולה.`;
    } else if (job.status==='watching' && job.lastHandledKey && job.completed<job.total) {
      health.textContent=`🔎 בודק אם שלב ${job.completed} כבר הסתיים אך לא תוזמן המשך. אם אין תיעוד של שליחה, מתבצע שחזור בטוח אוטומטי.`;
    } else if (job.status==='scheduled') {
      const healthInfo=job.schedulerHealth?.stage===job.completed?job.schedulerHealth:null;
      health.textContent=healthInfo?.detail ? `🔎 ${healthInfo.detail} אין צורך להתחיל מעקב חדש.` :
        '⏳ הודעת המשך מתוזמנת, אך פעולה רציפה ברקע דורשת בדיקת מוכנות ותקינות מתמשכת.';
    } else if (job.status==='paused'||job.status==='error') {
      health.textContent='⚠️ המעקב עצר. אם שלב חדש הושלם בבירור, השתמש בכפתור הסנכרון הבטוח בלי לאפס את הפרויקט.';
    } else health.textContent='🛡️ מנגנון הבטיחות פועל. אין שליחה ללא אימות.';
    el('repairNow').hidden=!['watching','scheduled'].includes(job.status);
    el('repairPaused').hidden=job.status!=='paused' || activeTab?.id!==job.tabId;
    if(job.status==='watching' && job.unclearReply)
      desc+=' ממתין לאימות השלמה; לא נשלח ״המשך״ בתשובה הקודמת.';
    el('stateDescription').textContent = desc;
    el('reason').hidden = !job.reason;
    el('reason').textContent = job.reason || '';
    el('pause').hidden = !['watching', 'scheduled', 'sending', 'checkpoint_scheduled', 'awaiting_checkpoint', 'archive_staging', 'handoff_ready', 'handoff_navigating', 'handoff_uploading', 'handoff_verifying'].includes(job.status);
    const unsafePause = ['sending','checkpoint_scheduled','awaiting_checkpoint','archive_staging','handoff_ready','handoff_navigating','handoff_uploading','handoff_verifying'].includes(job.pausedFrom);
    el('resume').hidden = job.status !== 'paused' || unsafePause;
    el('resume').disabled = activeTab?.id !== job.tabId;
    el('reattach').hidden = !(job.status === 'paused' && activeTab?.id !== job.tabId && norm(activeTab?.url) === job.chatUrl);
    el('syncProgress').hidden = !(job.status === 'paused' && job.syncSuggestion);
    if (job.syncSuggestion) {
      el('syncProgress').textContent = `סנכרן ל-${job.syncSuggestion.completed} שלבים שהושלמו`;
    }
    el('smartMode').hidden = !(job.status === 'paused' && job.mode !== 'smart');
    el('responseMode').hidden=Boolean(job.run)||job.mode==='response'||activeTab?.id!==job.tabId||
      !(job.status==='watching'||(job.status==='paused'&&job.pausedFrom==='watching'))||Boolean(job.token||job.queuedFromKey||job.dueAt);
    el('events').replaceChildren();
    (job.events || []).slice(0, 5).forEach((evt) => {
      const row = document.createElement('div');
      row.className = 'event';
      const time = document.createElement('time');
      time.textContent = new Date(evt.at).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
      const text = document.createElement('span');
      text.textContent = evt.text;
      row.append(time, text);
      el('events').append(row);
    });
  }

  async function renderAllJobs() {
    try {
      const res=await command('GET_ALL_JOBS');
      if(!res?.ok) return;
      const jobs=res.jobs||[];
      const live=jobs.filter(j=>!['done','error'].includes(j.status));
      el('allJobsTitle').textContent=`מעקבים בדפדפן: ${live.length} פעילים / מושהים`;
      const list=el('allJobs');list.replaceChildren();
      for(const j of jobs.slice(0,12)){
        const node=document.createElement('div');node.className='multi-job-row';
        const shortId=(()=>{try{return new URL(j.chatUrl).pathname.slice(-13);}catch(_){return '?';}})();
        const warn=['discarded','unreachable'].includes(j.monitorCode) &&
          Date.now()-Number(j.monitorSince||Date.now())>60000;
        node.textContent=`${warn?'⚠ ':j.tabId===activeTab?.id?'◉ ':'○ '}${j.completed}/${j.total} · ${(stateMap[j.status]||[j.status])[0]} · ${shortId}`;
        node.title=`לשונית ${j.tabId} | ${j.chatUrl}`;
        list.append(node);
      }
      const candidate=jobs.find(j=>j.status==='paused' && j.tabId!==activeTab?.id && norm(activeTab?.url)===j.chatUrl);
      reconnectCandidateId=candidate?.id||null;
      el('reconnectPanel').hidden=!candidate || Boolean(latestJob);
      if(candidate) el('reconnectMessage').textContent=`נמצא מעקב מושהה של ${candidate.completed}/${candidate.total} שלבים בשיחה זו. אפשר לחבר אותו ללשונית הנוכחית.`;
    } catch(_) { /* optional multi-job display never blocks the local tracker */ }
  }
  el('reconnectNow').addEventListener('click',async()=>{
    if(!reconnectCandidateId||!activeTab)return;
    await runAction('REATTACH',{jobId:reconnectCandidateId,data:{tabId:activeTab.id,url:activeTab.url}});
    await refresh();
  });

  async function refresh() {
    try {
      const result = await command('GET_JOB');
      if(result?.ok){
        renderJob(result.job);
        el('sameTabChoice').hidden=!result.displaced;
        if(result.displaced)siteWarning('נמצא מעקב ישן בלשונית זו. כדי להפעיל שיחה עצמאית, התוסף ישמר אותו בלשונית רקע חדשה; אין צורך באישור מעבר ידני.');
        else if(norm(activeTab?.url))siteWarning('');
      }
      await renderAllJobs();
      void renderBackups();
    } catch (_) { feedback('אירעה שגיאה בתקשורת עם ההרחבה.'); }
  }

  async function runAction(action, payload = {}) {
    feedback('');
    try {
      const result = await command(action, payload);
      if (!result?.ok) throw new Error(result?.error || 'הפעולה נכשלה.');
      renderJob(result.job);
      if(result.previousChatTabId!=null) feedback(`✅ המעקב הקודם נשמר בלשונית רקע ${result.previousChatTabId}. המעקב החדש פועל בנפרד.`);
      el('sameTabChoice').hidden=true;
      if(norm(activeTab?.url))siteWarning('');
      await renderAllJobs();
      void renderBackups();
    } catch (e) { feedback(e.message); }
  }

  el('mode').addEventListener('change', () => {
    el('markerInfo').hidden = el('mode').value !== 'marker';
  });

  async function detectPlan(applyToInputs = false) {
    if(userEditedCounts)return;
    const serial=++scanSerial;scanRunning=true;el('scan').disabled=true;
    el('stageHint').textContent='מזהה את התוכנית מהודעות שכבר נטענו...';
    try {
    if (!activeTab || !norm(activeTab.url)) {
      el('stageHint').textContent = 'פתח שיחת ChatGPT שמורה כדי לזהות את התוכנית.';
      el('stageHint').classList.add('unknown');
      return;
    }
    const result = await getSnapshot(true);
    if(serial!==scanSerial||userEditedCounts)return;
    if (!result.ok) {
      el('stageHint').textContent = result.error;
      el('stageHint').classList.add('unknown');
      return;
    }
    const snap = result.snapshot;
    lastSnapshot = snap;
    if(applyToInputs && snap.stageBasis==='user-declared' && snap.userDeclaration){
      el('manualAuthority').checked=true;
      el('manualKickoff').checked=true;
    }
    manualUi();
    const total = snap.suggestedTotal;
    const suggested = snap.suggestedCompleted;
    const confidence = Number(snap.stageConfidence || 0);
    const recognized = snap.stageDescription || 'אין עדיין ראיה מספקת על השלב הנוכחי';
    const prefix = total ? `נמצאה תוכנית של ${total} שלבים${Number.isInteger(suggested)?`; נותרו ${Math.max(0,total-suggested)}`:''}.` :
      'לא נמצא מספר שלבים ברור בשיחה הזאת. אם הוא הופיע בהודעה שלא נטענה בדף, הזן אותו ידנית.';
    el('stageHint').textContent = `${prefix} ${recognized}.` +
      (snap.isGenerating ? ' ChatGPT עדיין כותב; מחכים לסיום התשובה.' : '');
    el('stageHint').classList.toggle('unknown', !total || suggested == null || confidence<.8);
    if (applyToInputs) {
      if (total) el('total').value = String(total);
      else el('total').value='';
      // "Already completed" is the number FINISHED, not the number displayed in a heading.
      // Never subtract one just because the include-last option is enabled.
      if (Number.isInteger(suggested) && confidence >= 0.4) {
        el('completed').value = String(suggested);
      }
    }
    updateCounterPreview();
    }finally{if(serial===scanSerial){scanRunning=false;el('scan').disabled=false;}}
  }
  el('scan').addEventListener('click', () => {userEditedCounts=false;el('mode').disabled=false;void detectPlan(true);});
  el('includeLast').addEventListener('change', updateCounterPreview);

  el('start').addEventListener('click', async () => {
    feedback('');
    if (!activeTab || !norm(activeTab.url)) { siteWarning('פתח שיחת ChatGPT קיימת בדפדפן כדי להתחיל.'); return; }
    const total = Number(el('total').value);
    const completed = Number(el('completed').value);
    if (!Number.isInteger(total) || total < 1 || total > 10000 || !Number.isInteger(completed) || completed < 0 || completed >= total) {
      feedback('בדוק את המספרים: סך השלבים 1–10,000, ושלבים שהושלמו קטן מהסך.'); return;
    }
    const trusted=userEditedCounts || el('manualAuthority').checked;
    const run={enabled:el('runEnabled').checked,interval:Number(el('runInterval').value),requireFile:el('runRequireFile').checked};
    el('start').disabled = true;
    try {
      // No history scan or stage inference on manual start; only verify live tab/turn identity.
      const snap=await getSnapshot(!trusted);
      if(!snap?.ok){feedback(snap?.error||'לא התקבלה תשובה מהלשונית.');return;}
      if(snap.snapshot.platformWarning){feedback('קיימת אזהרה או מגבלת שימוש ב-ChatGPT. טפל בה לפני הפעלת המעקב.');return;}
      await runAction('START', { data: {
        url: activeTab.url, tabId: activeTab.id, total, completed,
        mode: trusted?'response':el('mode').value, trustedCount:trusted, delaySec: Number(el('delay').value),
        includeLast: el('includeLast').checked, snapshot: snap.snapshot,
        autoTotalDiscovery:!trusted && !Number.isInteger(snap.snapshot.suggestedTotal),
        manualAuthority:trusted,manualTransferSelected:el('manualAuthority').checked,
        replaceOldTracker:el('replaceOldTracker').checked,
        manualConfirmed:trusted,
        manualKickoff:el('manualAuthority').checked && el('manualKickoff').checked && el('includeLast').checked,
        smartGoals:el('smartGoals').checked,autoBackups:el('autoBackups').checked,
        run,
        night:{enabled:el('nightEnabled').checked,autoHandoff:el('autoHandoff').checked,recoverFullChat:el('recoverFullChat').checked,
          every:Number(el('nightEvery').value),idleMinutes:Number(el('nightIdle').value)}
      } });
    } finally { el('start').disabled = false; }
  });

  ['manualActiveTotal','manualActiveCompleted','manualActiveConfirmed','manualActiveKickoff'].forEach(id=>{
    el(id).addEventListener('input',()=>{manualActiveDirty=true;});
    el(id).addEventListener('change',()=>{manualActiveDirty=true;});
  });
  el('scanManualActive').addEventListener('click',async()=>{
    const box=el('manualActiveMessage');box.hidden=false;
    try{
      const snap=await getSnapshot();if(!snap.ok)throw Error(snap.error||'לא ניתן לקרוא את השיחה.');
      const declared=snap.snapshot.userDeclaration;
      if(!declared)throw Error('לא נמצאה הצהרת התקדמות מפורשת בהודעות שלך בשיחה הזאת. אפשר להזין את המספרים ידנית.');
      if(declared.total)el('manualActiveTotal').value=String(declared.total);
      el('manualActiveCompleted').value=String(declared.completed);
      el('manualActiveConfirmed').checked=false;
      manualActiveDirty=true;
      box.textContent=`נמצאה הודעתך: ${declared.completed} שלבים הושלמו${declared.total?' מתוך '+declared.total:''}. סמן אישור והפעל סנכרון כדי להחיל אותה.`;
    }catch(e){box.textContent='הסריקה לא הצליחה: '+(e?.message||String(e));}
  });
  el('applyManualSync').addEventListener('click',async()=>{
    const box=el('manualActiveMessage');box.hidden=false;
    if(!activeTab || !latestJob || activeTab.id!==latestJob.tabId){
      box.textContent='המעקב משויך ללשונית אחרת. עבור לשיחה שלו.';return;
    }
    const total=Number(el('manualActiveTotal').value),completed=Number(el('manualActiveCompleted').value);
    if(!Number.isInteger(total)||total<1||total>10000||!Number.isInteger(completed)||completed<0||completed>total){
      box.textContent='בדוק שהמונה בין 0 לסך השלבים ושהסך אינו מעל 10,000.';return;
    }
    el('applyManualSync').disabled=true;box.textContent='שומר את המונה שלך, ללא סריקת התוכנית...';
    try{
      const snap=await getSnapshot(false);if(!snap.ok)throw Error(snap.error||'לא נמצא דף שיחה.');
      const res=await command('MANUAL_SYNC',{data:{total,completed,userConfirmed:true,trustedCount:true,
        kickoff:el('manualActiveKickoff').checked,snapshot:snap.snapshot}});
      if(!res?.ok)throw Error(res?.error||'הסנכרון נדחה.');
      manualActiveDirty=false;
      box.textContent=`✅ אושרו ${completed}/${total} שלבים לפי דיווחך. ${res.job?.status==='scheduled'?'תוזמנה הודעת המשך אחת.':'המעקב ממתין לתשובה חדשה.'}`;
      await refresh();
    }catch(e){box.textContent='הסנכרון לא בוצע: '+(e?.message||String(e));}
    finally{el('applyManualSync').disabled=false;}
  });
  el('extraPartsApply').addEventListener('click',async()=>{
    const note=el('extraPartsMessage');note.hidden=false;
    if(!el('extraPartsConfirmed').checked){
      note.textContent='יש לאשר שכבר נשלחה הנחיה חדשה לאותה שיחה.';return;
    }
    if(!activeTab||!latestJob||activeTab.id!==latestJob.tabId){
      note.textContent='לא נמצא מעקב משויך ללשונית הזאת.';return;
    }
    const count=Number(el('extraPartsCount').value);
    const kind=el('extraPartsKind').value;
    if(!Number.isInteger(count)||count<1||count>10000){
      note.textContent='מספר החלקים חייב להיות בין 1 ל-10,000.';return;
    }
    el('extraPartsApply').disabled=true;
    note.textContent='בודק שיש הנחיית משתמש חדשה אחרי סיום הסבב...';
    try{
      const res=await getSnapshot();
      if(!res?.ok)throw Error(res?.error||'לא ניתן לקרוא את השיחה.');
      const snap=res.snapshot;
      const applied=await command('FOLLOWUP_PLAN',{
        origin:'manual',confirmed:true,latestUserKey:snap.latestUserKey,
        snapshot:snap,oldAssistantText:snap.latestAssistantText||'',
        plan:{kind,count},startIfOnlyPlan:el('extraPartsStartFromPlan').checked
      });
      if(!applied?.ok||!applied.restarted)
        throw Error(applied?.error||applied?.reason||'לא נמצאה תוכנית חדשה שאפשר להפעיל.');
      el('extraPartsConfirmed').checked=false;
      note.textContent=`\u2705 המעקב חודש: ${applied.job.completed}/${applied.job.total}. אין צורך להתקין או לאפס את התוסף.`;
      await refresh();
    }catch(e){note.textContent='לא בוצע שינוי: '+(e?.message||String(e));}
    finally{el('extraPartsApply').disabled=false;}
  });

  el('repairNow').addEventListener('click',async()=>{
    const box=el('repairMessage');box.hidden=false;box.textContent='מבצע בדיקה בטוחה של השלב הנוכחי...';
    if(!activeTab || activeTab.id!==latestJob?.tabId) {
      box.textContent='ההרחבה משויכת ללשונית אחרת. פתח את שיחת הפרויקט שבה התחיל המעקב.';return;
    }
    try {
      const result=await chrome.tabs.sendMessage(activeTab.id,{command:'CHECK_REPAIR'});
      if(result?.recovered) {
        box.textContent='✅ נמצאה תקיעה בטוחה לשחזור. הודעת „המשך” תישלח אוטומטית לאחר ההשהיה שהוגדרה.';
      } else {
        box.textContent=(result?.reason||result?.error||'לא נמצאה פעולת התאוששות בטוחה.')+
          (result?.scheduled?'\nהמערכת נשארה מתוזמנת וממשיכה לבדוק.':'\nלא הוכחה שליחה בפעולת האבחון.');
      }
      await refresh();
    } catch(e) {box.textContent='לא ניתן לבצע את הבדיקה: '+(e?.message||String(e));}
  });
  el('repairPaused').addEventListener('click',async()=>{
    const box=el('repairMessage');
    box.hidden=false;box.textContent='בודק את השלב שהושלם ומוודא שלא תישלח הודעה כפולה...';
    el('repairPaused').disabled=true;
    try {
      const res=await chrome.tabs.sendMessage(activeTab.id,{command:'REPAIR_PAUSED_FROM_POPUP'});
      box.textContent=res?.repaired ? '✅ המונה עודכן והמעקב חודש. אין צורך להתחיל מעקב חדש.' :
        'המעקב נשאר מושהה: '+(res?.reason||res?.error||'לא נמצאה הוכחת השלמה בטוחה.');
    } catch(e) {box.textContent='בדיקת השחזור נכשלה: '+(e.message||String(e));}
    finally {el('repairPaused').disabled=false;await refresh();}
  });
  el('pause').addEventListener('click', () => runAction('PAUSE'));
  el('resume').addEventListener('click', () => runAction('RESUME'));
  el('stop').addEventListener('click', () => runAction('STOP'));
  el('reattach').addEventListener('click', () => runAction('REATTACH', {data:{tabId: activeTab?.id, url: activeTab?.url}}));
  el('smartMode').addEventListener('click', () => runAction('USE_SMART_MODE'));
  el('responseMode').addEventListener('click',()=>{
    if(confirm('לשלוח ״המשך״ לאחר כל תשובה מלאה, גם ללא מספר שלב? כל תשובה תיספר כמחזור אחד במכסה, ללא אימות ביצוע השלב. המונה הקיים יישמר.'))
      void runAction('USE_RESPONSE_MODE',{confirmed:true});
  });
  el('syncProgress').addEventListener('click', () => runAction('SYNC_PROGRESS'));

  el('applyNight').addEventListener('click',async()=>{
    await runAction('ENABLE_NIGHT',{data:{enabled:el('activeNightEnabled').checked,
      smartGoals:el('activeSmartGoals').checked,autoBackups:el('activeAutoBackups').checked,
      autoHandoff:el('activeAutoHandoff').checked,recoverFullChat:el('activeRecoverFullChat').checked,
      every:Number(el('activeEvery').value),idleMinutes:Number(el('activeIdle').value)}});
  });
  el('forceHandoff').addEventListener('click',()=>runAction('REQUEST_HANDOFF_AT_NEXT_STAGE'));

  async function renderBackups(){
    const serial=++backupRefresh;
    try {
      const result=await command('GET_FILE_BACKUPS');
      if(!result?.ok||serial!==backupRefresh)return;
      const select=el('backupVersion');
      const previous=select.value;
      const options=result.backups.map(entry=>{
        const at=new Date(entry.at).toLocaleString('he-IL',{dateStyle:'short',timeStyle:'short'});
        return new Option(`${entry.name} · ${at}`,entry.id);
      });
      select.replaceChildren(...options);
      if(options.some(option=>option.value===previous))select.value=previous;
      el('backupPanel').hidden=!options.length;
    }catch(_){}
  }

  async function exportArchive() {
    const backupId=el('backupVersion').value;
    if(!backupId)return;
    feedback('מכין הורדה של הגיבוי המקומי. לא נשלחת הודעה ל-ChatGPT.');
    try {
      const response=await command('GET_ARCHIVE_INFO',{backupId});
      const m=response?.meta;
      if(!response.ok||!m||m.status!=='complete') throw Error('לא נמצא קובץ גיבוי שלם.');
      const blocks=[];let count=0;
      for(let i=0;i<m.count;i++) {
        const r=await command('EXPORT_ARCHIVE_CHUNK',{backupId,index:i});
        if(!r.ok||typeof r.data!=='string') throw Error(r.error||'מקטע הגיבוי אינו זמין.');
        const binary=atob(r.data),bytes=new Uint8Array(binary.length);
        for(let j=0;j<binary.length;j++)bytes[j]=binary.charCodeAt(j);
        count+=bytes.length;if(count>m.size)throw Error('גודל קובץ הגיבוי אינו תואם.');
        blocks.push(bytes);
      }
      if(count!==m.size)throw Error('קובץ הגיבוי אינו שלם.');
      const url=URL.createObjectURL(new Blob(blocks,{type:m.type||(/\.zip$/i.test(m.name)?'application/zip':'application/octet-stream')}));
      const a=document.createElement('a');a.href=url;a.download=m.name;document.body.appendChild(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      feedback('נשלחה בקשת הורדה של הגיבוי. בדוק שהקובץ נשמר לפני שתסגור את הדפדפן.');
    }catch(e){feedback('ייצוא נכשל: '+(e.message||String(e)));}
  }
  el('downloadArchive').addEventListener('click',()=>void exportArchive());
  function downloadReport(job) {
    if (!job) {feedback('אין נתוני ריצה לדוח.');return;}
    const html=GACNightEngine.displayHtmlReport(job);
    const blob=new Blob([html],{type:'text/html;charset=utf-8'});
    const u=URL.createObjectURL(blob);
    const link=document.createElement('a');link.href=u;link.download=`GPT_AUTO_CONTINUE_NIGHT_REPORT_${new Date().toISOString().slice(0,10)}.html`;
    document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(u),30000);
  }
  el('downloadReport').addEventListener('click',()=>downloadReport(latestJob));
  el('downloadLastReport').addEventListener('click',async()=>{
    try {const r=await command('GET_LAST_REPORT');downloadReport(r.job);} catch(e){feedback(e.message||String(e));}
  });


  chrome.storage.onChanged.addListener((changes, area) => {
    if(area==='local' && Object.keys(changes).some(k=>k.startsWith('gac_v10_job_'))) void refresh();
  });

  async function initialize() {
    try { [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true }); }
    catch (_) { activeTab = null; }
    if (!norm(activeTab?.url)) siteWarning('המערכת פועלת רק בשיחת ChatGPT פתוחה בדפדפן, שכתובתה מכילה /c/.');
    // GET_JOB first, then scan while other popup data loads. Manual editing is never blocked.
    try{const r=await command('GET_JOB');if(r?.ok)renderJob(r.job);}catch(_){}
    if(!latestJob&&!userEditedCounts)void detectPlan(true);
    void refresh();
    updateCounterPreview();
    // The popup stays open only while shown; use a small timer for the countdown display.
    setInterval(() => { if (latestJob && ['scheduled','watching'].includes(latestJob.status)) renderJob(latestJob); }, 1000);
  }
  void initialize();
})();
