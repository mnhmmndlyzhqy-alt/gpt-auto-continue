/* GPT Auto Continue V7: pure, deterministic overnight/handoff rules. */
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GACNightEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  const MARKER = 'GAC_CHECKPOINT_READY_V7';
  const HANDOFF_OK = 'GAC_HANDOFF_OK_V7';
  const HANDOFF_BAD = 'GAC_HANDOFF_FAILED_V7';
  const MAX_ARCHIVE_BYTES = 300 * 1024 * 1024;

  function params(raw = {}, initialCompleted = 0) {
    const enabled = raw.enabled === true;
    const every = Number(raw.every);
    const idleMinutes = Number(raw.idleMinutes);
    if (!Number.isInteger(every) || every < 1 || every > 10000) throw Error('מספר שלבים לשיחה חייב להיות בין 1 ל-10,000.');
    if (!Number.isInteger(idleMinutes) || idleMinutes < 20 || idleMinutes > 240) throw Error('זמן תקיעה חייב להיות בין 20 ל-240 דקות.');
    return {
      enabled,
      autoHandoff: enabled && raw.autoHandoff === true,
      recoverFullChat: raw.recoverFullChat !== false,
      requireZip: enabled ? true : false,
      every,
      idleMinutes,
      originalCompleted: initialCompleted,
      chatStartCompleted: initialCompleted,
      startedAt: Date.now(),
      lastStageAt: Date.now(),
      lastChangeAt: Date.now(),
      handoffs: 0, checkpointRequests: 0, zipTransfers: 0,
      sentMessages: 0,
      events: []
    };
  }
  function shouldCheckpoint(job, completed) {
    const n = job?.night;
    return Boolean(n?.enabled && n?.autoHandoff && completed < job.total &&
      completed - (n.chatStartCompleted || 0) >= n.every);
  }
  function checkpointPrompt(job) {
    const n = job.completed;
    return [
      `הוראת גיבוי של GPT Auto Continue: זו בקשת גיבוי בין שיחות, לא שלב חדש. בוצעו ${n} מתוך ${job.total} שלבים.`,
      'עצור את פיתוח השלבים לרגע. הכֵן נקודת שחזור אמיתית לצורך מעבר לשיחה חדשה.',
      '1. ארוז ZIP *מלא ועדכני* של כל פרויקט העבודה, כולל כל קובצי המקור, הנכסים, ההגדרות, הגיבויים וקובץ מצב השלבים. אל תסתפק בדו"ח או ברשימת שינויים.',
      '2. ודא שאתה משתמש בקבצים של הגרסה האחרונה הקיימת, ולא בגרסה מוקדמת. אל תצהיר שנשמר ZIP אם בפועל לא יצרת אותו.',
      '3. תן קישור לחיץ להורדה של ה-ZIP החדש בתשובה הזאת.',
      '4. כתוב תקציר מעבר: מה בוצע עד עכשיו; מהן ההחלטות החשובות; מה נשאר; אילו קבצים חיוניים; איזה שלב לבצע הלאה; תקלות פתוחות; הוראות שמירת גיבוי ובדיקות.',
      `5. אם ורק אם יצרת ZIP וקישור תקינים כתוב בסוף בשורה נפרדת: ${MARKER}`,
      'אם חסר לך חומר המקור כדי לארוז גרסה מלאה, כתוב בבירור שהגיבוי חסר ואל תוסיף את סימון ההצלחה.',
      'אין לבצע עכשיו שלב נוסף ואין למחוק קבצים.'
    ].join('\n');
  }
  function handoffPrompt(job, filename) {
    const checkpoint = String(job?.checkpoint?.text || '').slice(0, 12500);
    const source = String(job?.checkpoint?.sourceChatUrl || job?.chatUrl || '');
    return [
      `GAC HANDOFF — שיחת המשך אוטומטית לפרויקט קיים. בוצעו ${job.completed} מתוך ${job.total} שלבים. השלב הבא הוא ${job.completed + 1}.`,
      `שיחת מקור: ${source}`,
      `צירפתי להודעה זו את קובץ המקור העדכני: ${filename}.`,
      'לפני ביצוע שלב נוסף, פתח ובדוק בפועל את קובץ ה-ZIP המצורף (עדיף באמצעות כלי קבצים/Python אם קיים).',
      'ודא שהוא מכיל פרויקט מקור אמיתי וקובצי עבודה; מצא את מצב השלבים בתוכו, ואל תסתמך רק על שם השיחה הקודמת או על הזיכרון.',
      'אם אין לך גישה לקובץ או שהוא פגום או מיושן, אל תמשיך בפרויקט. השב רק בשורה: ' + HANDOFF_BAD,
      'אם פתחת אותו ואימתת שיש בו קוד/נכסים אמיתיים, השב: ' + HANDOFF_OK + ' ואז ציין שלושה נתיבי קבצים שמצאת באמת בתוך הארכיון.',
      'חובה: חשב מתוך הבייטים של הקובץ המצורף SHA-256 באמצעות כלי הקבצים/קוד. כתוב בשורה נפרדת: GAC_ZIP_SHA256_V7: <64 hexadecimal digits>. אין להמציא או לנחש טביעת קובץ.',
      'בשום מקרה אל תבצע בשלב התשובה הזה את השלב הבא. לאחר אימות ההעברה תישלח הודעת „המשך”.',
      '\n--- תקציר המעבר מתוך השיחה הקודמת ---\n' + checkpoint
    ].join('\n');
  }
  function recoveryPrompt(job, filename, token) {
    const next=job.completed+1;
    return [
      `GAC HANDOFF ${token} — המשך משיחה שהגיעה למגבלת האורך.`,
      `שיחת המקור: ${job.checkpoint.sourceChatUrl}`,
      `לפי מונה המעקב, הושלמו ${job.completed} מתוך ${job.total}. העבודה הבאה היא שלב ${next}.`,
      `פתח ובדוק את הקובץ המצורף (${filename}) וקרא את קטעי השיחה למטה כדי להבין את המטרה, ההחלטות ומה נשאר פתוח. אם יש לך גישה לשיחת המקור, עיין גם בה.`,
      `המשך בתשובה הזאת מאותה נקודה ובצע את שלב ${next} בלבד. הבא בחשבון עבודה חלקית שכבר נמצאת בקובץ או בקטעי השיחה.`,
      `בסיום אמיתי של השלב, ציין במפורש ששלב ${next} הושלם והוסף בשורה נפרדת [[STAGE_DONE:${next}]]. אם אינך יכול לפתוח את הקובץ, כתוב ${HANDOFF_BAD} בשורה נפרדת ובקש לצרף את הקובץ מחדש.`,
      '', 'קטעים משיחת המקור (לפי סדר הופעה):', job.checkpoint.text
    ].join('\n');
  }
  function isCheckpointReady(text) {
    return new RegExp('(?:^|\\n)\\s*' + MARKER + '\\s*(?:\\n|$)').test(String(text || ''));
  }
  function isHandoffVerified(text) {
    const s = String(text || '');
    if (s.includes(HANDOFF_BAD)) return false;
    return s.includes(HANDOFF_OK) && /(?:\S+[\\/]){0,4}\S+\.(?:js|json|ts|html|py|glb|md|txt)/i.test(s);
  }
  function extractVerificationHash(raw) {
    const m=String(raw||'').match(/(?:^|\n)\s*GAC_ZIP_SHA256_V7:\s*([0-9a-f]{64})\s*(?:\n|$)/i);
    return m ? m[1].toLowerCase() : null;
  }
  function normalizeSourceUrl(raw) {
    try {
      const u = new URL(raw);
      if (!['chatgpt.com','chat.openai.com'].includes(u.hostname) || u.protocol !== 'https:') return null;
      if (!/(?:^|\/)c\/[^/]+(?:\/|$)/.test(u.pathname)) return null;
      return 'https://chatgpt.com' + u.pathname.replace(/\/$/, '');
    } catch (_) { return null; }
  }
  function newChatBase(chatUrl) {
    const src = normalizeSourceUrl(chatUrl);
    if (!src) return null;
    const path = new URL(src).pathname;
    const ix = path.lastIndexOf('/c/');
    const prefix = ix >= 0 ? path.slice(0, ix) : '';
    return 'https://chatgpt.com' + (prefix || '/');
  }
  function isNewChatUrl(current, base) {
    try {
      const a = new URL(current), b = new URL(base);
      return ['chatgpt.com','chat.openai.com'].includes(a.hostname) && a.pathname.replace(/\/$/,'') === b.pathname.replace(/\/$/,'');
    } catch (_) { return false; }
  }
  function isChatFull(text) {
    const s=String(text||'').replace(/\s+/g,' ');
    return /(?:maximum (?:allowed )?length (?:for|of) (?:this|the|your) (?:conversation|chat)|(?:maximum (?:conversation|chat) length) (?:was |has been )?reached|(?:conversation|chat) (?:is (?:too long|full|at its maximum length)|(?:has )?reached (?:its|the) maximum length)|context (?:window (?:is )?full|(?:window|limit) (?:exceeded|reached))|chat memory full|השיחה (?:ארוכה מדי|הגיעה למגבלת האורך|הגיעה לאורך המרבי)|הגעת לאורך (?:המרבי|המקסימלי) של השיחה|מגבלת אורך השיחה|אורך השיחה המרבי|חלון ההקשר (?:מלא|הגיע למגבלה))/i.test(s);
  }
  function detectBlockingBanner(text) {
    const s=String(text||'').toLowerCase().replace(/\s+/g,' ').slice(0,1200);
    if(!s) return null;
    if(isChatFull(s)) return 'השיחה הגיעה למגבלת אורך או הקשר.';
    if(/(?:you(?:'|’)ve (?:reached|hit) (?:your |the )?(?:usage|message|rate) limit|too many requests|rate limit exceeded|הגעת למגבלת שימוש|חרגת ממגבלת ההודעות)/i.test(s)) return 'ChatGPT מציג מגבלת שימוש או קצב. לא ננסה לעקוף אותה; המעקב הושהה.';
    if(/(?:something went wrong|failed to load conversation|network error|connection lost|unexpected error|אירעה שגיאה|שגיאה בטעינת השיחה|החיבור נותק)/i.test(s)) return 'האתר מציג שגיאת טעינה/תקשורת. המערכת הושהתה כדי למנוע שליחה כפולה או דילוג על שלב.';
    return null;
  }
  function safeZipName(name) {
    const base = String(name || '').split(/[\/]/).pop().replace(/[<>:"|?*\u0000-\u001f]/g, '_').slice(0, 150);
    return /\.zip$/i.test(base) ? base : null;
  }
  function safeFileName(name) {
    const base=String(name||'').split(/[/\\]/).pop().trim();
    if(base.length>180||/[<>:"|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(base))return null;
    return /.+\.[a-z0-9]{1,12}$/i.test(base)?base:null;
  }
  function fileUrl(raw) {
    try {
      const url=new URL(raw);
      const chat=['chatgpt.com','chat.openai.com'].includes(url.hostname);
      if(url.protocol==='https:' && !url.username && !url.password && !url.port &&
         (chat||url.hostname.endsWith('.oaiusercontent.com')))return url;
    } catch (_) {}
    return null;
  }
  function outputLink(raw){
    const name=safeFileName(raw?.name);
    const href=String(raw?.href||'');
    if(!name)return null;
    if(href.length<=4096 && /^sandbox:\/mnt\/data\//i.test(href))return {name,href,sandbox:true};
    if(href.length<=8192 && fileUrl(href))return {name,href,sandbox:false};
    return null;
  }
  function displayHtmlReport(job) {
    const escape = x => String(x == null ? '' : x).replace(/[&<>"']/g, ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
    const n = job?.night || {};
    const rows = (n.events || job?.events || []).slice().reverse().map(e => `<tr><td>${escape(new Date(e.at).toLocaleString('he-IL'))}</td><td>${escape(e.text)}</td></tr>`).join('');
    const total = Number(job?.total || 0), completed = Number(job?.completed || 0);
    return `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><title>דוח מעקב — GPT Auto Continue</title><style>body{font:16px system-ui;max-width:900px;margin:35px auto;color:#173046;line-height:1.6;padding:0 15px}h1{color:#1b5c94}table{border-collapse:collapse;width:100%}td,th{padding:10px;border-bottom:1px solid #ddd;text-align:right}article{background:#f1f7fb;padding:20px;border-radius:14px}</style><h1>דוח מעקב — GPT Auto Continue V10.18</h1><article><p><b>מצב:</b> ${escape(job?.status || '—')}</p><p><b>התקדמות:</b> ${completed}/${total} שלבים (נוספו ${Math.max(0, completed - (n.originalCompleted ?? job?.initialCompleted ?? 0))} מאז תחילת ההפעלה)</p><p><b>הודעות אוטומטיות שאומתו:</b> ${Number(job?.verifiedAutoSends??n.sentMessages??0)} · <b>מעברי שיחה שהושלמו:</b> ${Number(n.handoffs||0)} · <b>נקודות גיבוי:</b> ${Number(n.zipTransfers||0)}</p><p><b>סיבה לעצירה:</b> ${escape(job?.reason || 'אין')}</p><p><b>השלב הבא:</b> ${completed >= total ? 'הפרויקט הושלם' : escape(completed+1)}</p><p><b>ZIP אחרון:</b> ${escape(job?.checkpoint?.filename||'לא קיים')} (${Math.round(Number(job?.checkpoint?.zipSize||0)/1048576)} MB; ${escape(job?.checkpoint?.zipFilesCount||0)} קבצים)</p><p><b>SHA-256:</b> <code style="overflow-wrap:anywhere">${escape(job?.checkpoint?.zipSha256||'לא חושב')}</code></p><p><b>שיחה:</b> ${escape(job?.chatUrl||'')}</p><p><b>התחלה:</b> ${escape(new Date(n.startedAt||job?.createdAt||Date.now()).toLocaleString('he-IL'))}</p></article><h2>יומן אירועים</h2><table><thead><tr><th>מתי</th><th>אירוע</th></tr></thead><tbody>${rows}</tbody></table><p>הדוח נוצר מקומית בדפדפן. הוא אינו מוכיח את תקינות קובצי הפרויקט; מומלץ לבדוק את ZIP הגיבוי האחרון.</p></html>`;
  }
  return { MARKER, HANDOFF_OK, HANDOFF_BAD, MAX_ARCHIVE_BYTES, params, shouldCheckpoint,
    checkpointPrompt, handoffPrompt, recoveryPrompt, isCheckpointReady, isHandoffVerified, extractVerificationHash,
    normalizeSourceUrl, newChatBase, isNewChatUrl, safeZipName, safeFileName, fileUrl, outputLink, isChatFull,
    detectBlockingBanner, displayHtmlReport };
});
