/* V10.12 safety policy: NEVER compose or queue unsolicited stage-audit prompts.
   A previous release could persist an audit in storage; cancel it before any
   send is acquired. Existing already-sent messages cannot be unsent. */
(function(root, factory) {
  'use strict';
  const api = factory();
  root.GACAuditPolicy = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis === 'object' ? globalThis : this, function() {
  'use strict';
  const INTRO = 'בדיקת רציפות אוטומטית של הפרויקט';
  const ALLOWED_STAGE_MESSAGE = 'המשך';
  function isLegacyAuditPrompt(value) {
    const text = String(value || '').trim().replace(/\r\n/g, '\n');
    return text.startsWith(INTRO + ' — זו אינה משימה חדשה') &&
      /התוסף הצליח לאמת עד שלב\s+\d+\s+מתוך\s+\d+/.test(text) &&
      /בדוק בפועל את קובצי המקור והתוצרים של שלבים\s+\d+\s+עד\s+\d+/.test(text) &&
      /אל תתחיל בשלב\s+\d+\s+בהודעה הזאת/.test(text);
  }
  function isObsoleteQueue(job) {
    if (!job || typeof job !== 'object') return false;
    return job.autoAudit?.phase === 'queued' ||
      job.stageCycle?.auditing === true && job.stageCycle?.phase === 'queued' ||
      job.status === 'scheduled' && Boolean(job.queuedMessage) &&
      String(job.queuedMessage).trim() !== ALLOWED_STAGE_MESSAGE;
  }
  function isSafeStageSend(job) {
    return Boolean(job && job.status === 'scheduled' &&
      !job.autoAudit?.phase && !job.stageCycle?.auditing &&
      (!job.queuedMessage || String(job.queuedMessage).trim() === ALLOWED_STAGE_MESSAGE));
  }
  function sanitize(job) {
    if (!job || typeof job !== 'object') return {changed:false};
    const obsoleteQueue = isObsoleteQueue(job);
    const inFlight = job.status === 'sending' && job.sendingKind === 'stage-audit';
    const oldState = Boolean(job.autoAudit || job.queuedMessage || job.stageCycle?.auditing);
    const oldAuditPause = job.status === 'paused' && job.pauseKind !== 'user' &&
      job.pausedFrom === 'watching' &&
      /בדיק(?:ות|ת|ה)\s+רציפות|לא ניתן לאמת את ההשלמה/.test(String(job.reason || ''));
    if (!obsoleteQueue && !inFlight && !oldState && !oldAuditPause) return {changed:false};

    // Exact match allows removing an unsent extension-owned draft, but NEVER
    // removes user-edited text or assumes an already-clicked message is unsent.
    const oldMessage = String(job.queuedMessage || '');
    if ((obsoleteQueue || inFlight) && isLegacyAuditPrompt(oldMessage)) {
      job.legacyAuditCleanupText = oldMessage;
    }
    const last = job.autoAudit?.phase;
    job.autoAudit = null;
    job.queuedMessage = null;
    if (job.stageCycle?.auditing) job.stageCycle = null;

    if (inFlight) {
      job.status = 'paused';
      job.pausedFrom = 'sending';
      job.pauseKind = 'audit-send-uncertain';
      job.reason = 'הודעת בדיקה ישנה הייתה בתהליך שליחה. בוטלה שליחה נוספת; יש לבדוק אם כבר נשלחה הודעה בשיחה.';
      job.token = null;
      job.sendingKind = null;
      job.dueAt = null;
      job.queuedFromKey = null;
      job.queuedFingerprint = null;
      job.scheduledUserKey = null;
    } else if (obsoleteQueue && job.status === 'scheduled') {
      // No click has been attempted; discard the obsolete queue, re-examine
      // the LAST actual assistant answer in passive monitoring mode.
      job.status = 'watching';
      job.dueAt = null;
      job.queuedFromKey = null;
      job.queuedFingerprint = null;
      job.scheduledUserKey = null;
      job.lastHandledKey = null;
      job.lastHandledUserKey = null;
      job.schedulerHealth = null;
      job.unclearReply = null;
      job.reason = null;
    } else if (oldAuditPause && !job.token && !job.sendingKind) {
      job.status = 'watching';
      job.pausedFrom = null;
      job.pauseKind = null;
      job.reason = null;
      job.unclearReply = null;
      job.lastHandledKey = null;
      job.lastHandledUserKey = null;
      job.queuedFromKey = null;
      job.queuedFingerprint = null;
      job.scheduledUserKey = null;
      job.dueAt = null;
    }
    // Awaiting an already-SENT audit reply is not a new queue. Preserve its
    // expected user bubble and lastAutomatedMessage until a new stage is proven.
    if (last === 'awaiting' && job.status === 'watching') job.unclearReply = null;
    job.updatedAt = Date.now();
    const evt = {at:job.updatedAt, text: inFlight ?
      'לא ניתן לדעת אם הודעת הבדיקה הישנה נשלחה; לא תבוצע שליחה חוזרת.' :
      'בוטל מנגנון בדיקות הרציפות האוטומטיות. התוסף ישלח רק „המשך” במחזור שלבים רגיל.'};
    job.events = [evt, ...(job.events || [])].slice(0, 12);
    return {changed:true, cancelledQueue:obsoleteQueue, uncertain:inFlight};
  }
  return Object.freeze({isLegacyAuditPrompt, isObsoleteQueue, isSafeStageSend, sanitize,
    ALLOWED_STAGE_MESSAGE});
});
