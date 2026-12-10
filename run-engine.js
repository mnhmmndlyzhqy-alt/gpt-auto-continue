(function (root) {
  'use strict';

  const MAX_PART_RETRIES = 2;
  const WAIT_BEFORE_RELOAD = 30000;
  const WAIT_AFTER_RELOAD = 90000;

  function create(settings, completed, at) {
    if (settings?.enabled !== true) return null;
    const interval = Number(settings.interval);
    if (!Number.isInteger(interval) || interval < 5 || interval > 40)
      throw Error('מרווח נקודת השחזור חייב להיות בין 5 ל-40 חלקים.');
    return {interval, fileRequired:settings.requireFile===true, startedAt:at, startedCompleted:completed,
      chatStartCompleted:completed, checkpoints:0, retryCount:0, started:false, nextCheckpoint:completed+interval};
  }

  function plain(text) {
    return String(text||'').replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g,'')
      .replace(/^\s*>.*$/gm,'').trim().slice(-14000);
  }

  function report(job, text, fileName) {
    const step = job.completed+1;
    const prose = plain(text);
    if(isOversize(prose))return 'size';
    const tags = [...prose.matchAll(/^\s*\[\[(STAGE_DONE|GAC_RETRY|GAC_INPUT_REQUIRED):(\d{1,5})\]\]\s*$/gm)];
    const goalTags = new Set(tags.map(tag=>`${tag[1]}:${Number(tag[2])}`));
    if(goalTags.size>1 || (tags.length && Number(tags[0][2])!==step))return 'drift';
    if(goalTags.has(`GAC_INPUT_REQUIRED:${step}`))return 'input';
    if(goalTags.has(`GAC_RETRY:${step}`))return 'retry';
    if(GACStageEngine.responseNeedsUser(prose))return 'retry';
    if(goalTags.has(`STAGE_DONE:${step}`))return prose.replace(tags[0][0],'').trim().length>=28?'done':'retry';
    const details = GACStageEngine.analyze({text:prose,completed:job.completed,total:job.total,mode:'smart'});
    const archive=/\.(?:zip|7z|tar|gz)$/i.test(String(fileName||''));
    const delivery=details.source==='delivery' && archive && details.reportedTotal===job.total;
    if(details.advanceTo===step && ['complete','done'].includes(details.decision) &&
        details.confidence>=0.9 && (delivery||['explicit','marker'].includes(details.source)))return 'done';
    const next=[...prose.matchAll(/^(?:\s*[*#]+\s*)?(?:השלב הבא|החלק הבא|next (?:part|step|stage))\s*[*_]*(?:[—–:-]\s*)?\s*(\d{1,5})\s*(?:\/|מתוך|of)\s*(\d{1,5})/gim)].at(-1);
    const namedPart=new RegExp(`(?:stage|step|part|שלב|חלק)[ _.-]+0*${step}(?!\\d)`,'i');
    if(archive && next && Number(next[1])===step+1 && Number(next[2])===job.total && namedPart.test(fileName) &&
        /(?:download|הורד)/i.test(prose) && !/טרם הושלם|still incomplete|not (?:yet )?completed/i.test(prose))return 'done';
    if(details.mismatch && ['explicit','marker'].includes(details.source) && details.confidence>=0.9)return 'drift';
    return 'retry';
  }

  function statusRules(step) {
    return `סיים בשורת מצב אחת בלבד: [[STAGE_DONE:${step}]] אם החלק בוצע ונבדק; [[GAC_RETRY:${step}]] אם נותרה בו עבודה שאפשר להשלים; [[GAC_INPUT_REQUIRED:${step}]] אם חסרים חומר, גישה או החלטה מהותית שרק המשתמש יכול לספק.`;
  }

  const folderRules='לקובץ גדול מדי להורדה, ספק קבצים נפרדים ושלמים שאפשר לפתוח או להשתמש בהם עצמאית, תוך שמירה על האיכות והרזולוציה. תן לכל קובץ קישור לחיץ. ארגן את כולם בעץ אחד באמצעות שורה [[GAC_FOLDER:שם-התיקייה]] ושורה נפרדת [[GAC_FILE:שם-הקובץ|נתיב/שם-הקובץ]] לכל אחד. השתמש בשמות תואמים בדיוק לקישורים. אל תפצל קובץ לבתים שצריך להרכיב.';

  function partPrompt(job, retry = false) {
    const step = job.completed+1;
    return [
      `המשך בפרויקט לפי התוכנית המקורית. החלק הנוכחי הוא ${step} מתוך ${job.total}.`,
      retry ? 'השלם את מה שעדיין חסר בחלק הזה ובדוק מחדש את התוצאה. השתמש בהתקדמות שכבר קיימת.' :
        'בצע את החלק הזה בפועל והצג את התוצאה ואת הבדיקה שבוצעה. שמור את דרישות המשתמש ואת איכות התוצר.',
      ...((retry==='size'||step===job.total)?[folderRules]:[]),
      'בבחירות שגרתיות והפיכות, בחר ברירת מחדל סבירה לפי התוכנית והמשך. עצור אם נדרש מידע, קובץ, גישה או אישור מהותי שבאמת חסרים.',
      ...(step===job.total?['זה החלק האחרון. מסור תוצר סופי אחד מסודר, עם הקובץ העדכני אם נוצר, תוצאות הבדיקות ומה נשאר פתוח.']:[]),
      statusRules(step)
    ].join('\n');
  }

  function requiresFile(job) {
    return Boolean(job.run?.fileRequired || job.run?.outputSeen || job.backups?.length || job.checkpoint?.transferId);
  }

  function checkpointPrompt(job) {
    return [
      `הכן נקודת שחזור אחרי חלק ${job.completed} מתוך ${job.total}. החלק הבא הוא ${job.completed+1}.`,
      'כתוב תקציר עצמאי וקצר שיאפשר להמשיך בשיחה חדשה: מטרת המשתמש, כללים מחייבים, החלטות, תוצאות מדויקות, מה נשאר פתוח ומה לעשות בחלק הבא.',
      requiresFile(job) ? 'צרף קישור לקובץ העבודה העדכני שנדרש להמשך, כולל המקור או חבילת הפרויקט אם יש כמה קבצים.' :
        'אם יש קובץ עבודה שנדרש להמשך, צרף קישור עדכני אליו. בעבודה טקסטואלית, כלול בתקציר את המידע שצריך כדי להמשיך במדויק.',
      'אל תבצע חלק נוסף בבקשת השחזור. ציין חוסרים אמיתיים וציין רק קובץ שנוצר או קיים בפועל.',
      folderRules,
      `אם נקודת השחזור מוכנה, כתוב בשורה האחרונה [[GAC_CHECKPOINT:${job.completed}]].`
    ].join('\n');
  }

  function readCheckpoint(job, text) {
    const lines=plain(text).split('\n');
    if(lines.at(-1)?.trim()!==`[[GAC_CHECKPOINT:${job.completed}]]`)return null;
    const summary=lines.slice(0,-1).join('\n').trim();
    return summary.length>=100?summary.slice(0,4800):null;
  }

  function remember(job,msg){
    const entry={step:job.completed,text:plain(msg.text).slice(-1050)};
    job.run.recent=[...(job.run.recent||[]),entry].slice(-4);
    if(msg.fileKey && /^[a-z0-9:-]{2,100}$/i.test(msg.fileKey)){
      job.run.outputSeen=true;
      job.run.lastFileKey=msg.fileKey;
    }
    job.run.started=true;
    job.run.repairPending=null;
    job.run.retryCount=0;
    job.run.driftCount=0;
    job.run.siteIssue=null;
    job.run.lastProgressAt=Date.now();
  }

  function handoffText(job,userContext){
    return [job.run?.brief,
      ...(job.run?.recent||[]).map(row=>`חלק ${row.step} אושר לפי דיווח סיום. ${row.text}`),
      String(userContext||'').slice(0,1400)].filter(Boolean).join('\n\n').slice(-6800);
  }

  function isTransient(text) {
    return /\b(?:network error|connection (?:lost|interrupted)|failed to load conversation|temporarily unavailable|service unavailable|something went wrong|error generating (?:a |the )?response)\b|שגיאת רשת|החיבור נותק|שגיאה בטעינת השיחה|השירות אינו זמין זמנית|אירעה שגיאה/i.test(String(text||''));
  }

  function isOversize(text) {
    return String(text||'').split('\n').some(line=>!/\b(?:if|example)\b|(?:^|\s)(?:אם|לדוגמה)\s/i.test(line) &&
      /(?:\bfile (?:is |was )?too large\b|\bfile (?:exceeds?|exceeded) (?:the )?(?:download |file )?(?:size )?limit\b|\btoo large to download\b|הקובץ גדול מדי להורדה|(?:גודל )?הקובץ חורג ממגבלת (?:ה)?(?:גודל|הורדה))/i.test(line));
  }

  function isRestricted(text) {
    return /\b(?:rate limit|usage limit|message limit|too many (?:requests|messages)|unusual (?:activity|traffic)|suspicious activity|verify.{0,35}human|access (?:denied|restricted)|temporarily (?:blocked|restricted)|out of messages|limit (?:reached|exceeded))\b|מגבלת (?:ה)?(?:שימוש|הודעות)|פעילות חריגה|גישה חסומה|יותר מדי בקשות/i.test(String(text||''));
  }

  function transientAction(record, at) {
    if (!record?.since) return 'wait';
    if (!record.reloadAt) return at-record.since>=WAIT_BEFORE_RELOAD?'reload':'wait';
    return at-record.reloadAt>=WAIT_AFTER_RELOAD?'stop':'wait';
  }

  root.GACRunEngine=Object.freeze({create,report,statusRules,partPrompt,requiresFile,checkpointPrompt,readCheckpoint,remember,handoffText,
    isTransient,isRestricted,isOversize,transientAction,MAX_PART_RETRIES});
  if(typeof module==='object' && module.exports)module.exports=root.GACRunEngine;
})(globalThis);
