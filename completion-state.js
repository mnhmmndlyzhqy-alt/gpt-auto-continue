/* V10.15 response lifecycle: new user/answer pair, independent per job. */
(function(root){
  'use strict';
  const quiet={marker:2300,smart:3300,response:2800};
  const labels={
    'no-user':'לא זוהתה הודעת המשתמש שאליה שייכת התשובה.',
    'identity-mismatch':'מזהה הודעת המשתמש השתנה; מחכה לאימות בטוח של השיחה.',
    'waiting-answer':'מחכה לתשובה חדשה להודעת ההמשך.',
    'already-handled':'התשובה לאותה הודעת משתמש כבר טופלה.',
    'reused-key':'מזהה תשובה ישן הופיע שוב, ללא ראיה לתוכן חדש.',
    'generating':'ChatGPT עדיין מציג יצירה פעילה.',
    'settling':'התשובה השתנתה או שסימון היצירה התעדכן; ממתין ליציבות.',
    'no-composer':'שדה הכתיבה אינו זמין.',
    'empty-answer':'גוף התשובה עדיין ריק.',
    'ready':'סיום התשובה זוהה; בודק אם נדרש המשך.'
  };
  function priorFingerprint(job){return job.lastHandledFingerprint||job.sendIntent?.fingerprint||'';}
  function identity(job,s){
    if(!s.latestUserKey)return 'no-user';
    if(job.expectedUserKey && s.latestUserKey!==job.expectedUserKey)return 'identity-mismatch';
    if(!s.key || !s.assistantIsLast)return 'waiting-answer';
    if(job.lastHandledUserKey && s.latestUserKey===job.lastHandledUserKey)return 'already-handled';
    if(s.key===job.lastHandledKey && !((job.lastSentUserKey===s.latestUserKey || job.manualUserKey===s.latestUserKey) &&
       priorFingerprint(job) && s.fingerprint && s.fingerprint!==priorFingerprint(job)))return 'reused-key';
    if(!s.fingerprint || !String(s.text||'').trim())return 'empty-answer';
    return 'new';
  }
  function quietMs(mode,s){
    if(s.generationReason==='stale-class-final-actions'||s.generationReason==='stale-stream-final-idle')return 5000;
    if(s.finalActions && s.idleComposer)return 650;
    return !s.finalActions&&!s.idleComposer?6000:quiet[mode]||quiet.response;
  }
  function evaluate(previous,job,s,at,composer){
    const code=identity(job,s);
    const cycle=JSON.stringify([job.id,job.mode,job.completed,job.expectedUserKey,s.latestUserKey,s.key]);
    const fingerprint=JSON.stringify([s.fingerprint,Boolean(s.isGenerating),Boolean(composer)]);
    const same=previous?.cycle===cycle && previous?.fingerprint===fingerprint;
    const stableSince=same?previous.stableSince:at;
    const state={cycle,fingerprint,stableSince};
    const readyAt=stableSince+quietMs(job.mode,s);
    let status=code;
    if(code==='new'){
      if(s.isGenerating)status='generating';
      else if(!composer)status='no-composer';
      else if(at<readyAt)status='settling';
      else status='ready';
    }else if((code==='waiting-answer'||code==='empty-answer')&&s.isGenerating)status='generating';
    return {state,code:status,detail:labels[status]||status,ready:status==='ready',settledAt:stableSince,readyAt};
  }
  root.GACCompletionState=Object.freeze({evaluate,identity,priorFingerprint,quietMs});
  if(typeof module==='object'&&module.exports)module.exports=root.GACCompletionState;
})(typeof globalThis!=='undefined'?globalThis:this);
