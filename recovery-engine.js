/* GPT Auto Continue V9: pure, conservative recovery checks shared by page + worker.
   Never interprets a missing UI element as proof that a previous send did not happen. */
(function(root,factory){
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GACRecoveryEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function(){
  'use strict';
  const WAIT_FOR_ORPHAN_MS = 14000;
  const WAIT_FOR_REPLY_MS = 180000;
  const WAIT_FOR_MONITOR_MS = 90000;
  function asNumber(v, fallback=0) { const n=Number(v); return Number.isFinite(n)?n:fallback; }
  function legacyOwed(job) {
    if (!job || asNumber(job.version, 100) > 8) return false;
    const original = job.night && Number.isInteger(job.night.originalCompleted) ? job.night.originalCompleted : NaN;
    // V8 had no stage-cycle ledger. Reconstruct a missing send from the local
    // chronological event ledger, not from an unreliable sent-count delta
    // (the START "include last" option shifts that count by one).
    const events=Array.isArray(job.events) ? job.events : [];
    const completedPattern=new RegExp('שלב\\s*'+job.completed+'\\s*זוהה כגמור');
    const stageEvent=events.find(e=>completedPattern.test(String(e?.text||'')));
    const latestSend=events.find(e=>/נשלחה הודעת ["„]?המשך|נשלחה הודעת.*מספר/.test(String(e?.text||'')));
    if(stageEvent && (!latestSend || asNumber(latestSend.at)<asNumber(stageEvent.at))) return true;
    return Number.isInteger(original) && job.completed > original &&
      asNumber(job.verifiedAutoSends) < job.completed-original;
  }
  function validFinishedStage(job, view) {
    if (!job || !view || job.completed >= job.total) return false;
    const a = view.analysis || {};
    return a.decision === 'complete' && a.advanceTo === job.completed &&
      Number(a.confidence) >= .9 && ['explicit','marker','progress','delivery'].includes(a.source);
  }
  function evaluate(job, view, nowMs=Date.now(), manual=false) {
    const stop = (reason,code='unsafe')=>({safe:false,reason,code});
    if (!job || job.status !== 'watching') return stop('המערכת אינה במצב מעקב פעיל.');
    if (job.completed >= job.total) return stop('הפרויקט כבר הושלם.','done');
    if (!view || !view.assistantIsLast || view.isGenerating || !view.hasComposer || view.hasDraft || view.dialogOpen)
      return stop('ממתינים לסיום תשובה ולשדה הקלדה פנוי.','busy');
    if (!job.lastHandledKey || job.lastHandledKey !== view.key ||
        !job.lastHandledUserKey || job.lastHandledUserKey !== view.latestUserKey)
      return stop('אין התאמה מלאה בין השלב שטופל לשיחה המוצגת.','identity');
    if (job.expectedUserKey && job.expectedUserKey !== view.latestUserKey)
      return stop('זהות הודעת המשתמש שונה. לא מבצעים שליחה כפולה.','identity');
    if (job.lastSentUserKey || job.lastSentAt)
      return stop('יש דיווח על הודעה שנשלחה. אין לשלוח אותה שוב ללא אימות.','possibly-sent');
    if (job.queuedFromKey || job.scheduledUserKey || job.dueAt || job.token)
      return stop('כבר יש פעולה מתוזמנת או שליחה פעילה.','already-queued');
    const cycle=job.stageCycle || null;
    const fromQueue = cycle && cycle.stage===job.completed && cycle.assistantKey===view.key &&
      cycle.phase === 'queued' && !cycle.sentAt;
    if (!fromQueue && !legacyOwed(job)) return stop('אין ראיה שחסר המשך; לא מנחשים על סמך המונה.','not-owed');
    if (!validFinishedStage(job,view)) return stop('אין השלמה מפורשת של השלב האחרון.','not-complete');
    const since=asNumber(cycle?.queuedAt || job.lastStageCompletedAt || job.updatedAt || job.createdAt,nowMs);
    if (!manual && nowMs-since < WAIT_FOR_ORPHAN_MS) return stop('ממתין לבדיקה יציבה לפני התאוששות.','waiting');
    if (asNumber(job.recoveredStage, -1) === job.completed)
      return stop('כבר הופעלה התאוששות בשלב הזה.','already-recovered');
    return {safe:true,code:'recover',reason:'השלב הושלם, אך אין תיעוד של שליחה או פעולה מתוזמנת.'};
  }
  function replyWait(job,view,nowMs=Date.now()) {
    if (!job || job.status!=='watching' || !job.lastSentUserKey || !job.lastSentAt) return null;
    if (view?.isGenerating) return null;
    if (nowMs-job.lastSentAt<WAIT_FOR_REPLY_MS) return null;
    if (!view?.hasComposer || view.hasDraft) return null;
    if(view?.assistantIsLast && view.key && (view.key!==job.lastHandledKey ||
      (view.latestUserKey===job.lastSentUserKey && (job.lastHandledFingerprint||job.sendIntent?.fingerprint) &&
        view.fingerprint && view.fingerprint!==(job.lastHandledFingerprint||job.sendIntent?.fingerprint))))return null; // a new reply has appeared
    return 'עברו שלוש דקות מאז הודעת ההמשך האחרונה בלי שזוהתה תשובה חדשה. השליחה לא תחזור אוטומטית כדי להימנע מכפילות.';
  }
  return Object.freeze({WAIT_FOR_ORPHAN_MS,WAIT_FOR_REPLY_MS,WAIT_FOR_MONITOR_MS,evaluate,replyWait,legacyOwed});
});
