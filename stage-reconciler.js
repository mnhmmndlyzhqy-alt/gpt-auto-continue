/* Evidence reconciliation for one conversation. This module never writes or sends.
   An off-by-one report is NOT itself proof that a missing stage was performed.
   We may catch up only with concrete stage-by-stage completion statements from
   accessible assistant turns; otherwise report uncertainty without composing a message. */
(function(root, factory){
  'use strict';
  const api=factory(root.GACStageEngine);
  root.GACStageReconciler=api;
  if(typeof module==='object' && module.exports) module.exports=api;
})(typeof globalThis==='object'?globalThis:this, function(engine){
  'use strict';
  const positive=(n)=>Number.isInteger(n)&&n>=1&&n<=10000;
  const cleaned=(text)=>engine.clean(text).replace(/```[\s\S]*?```/g,'\n');
  const stageTerm='(?:שלב|השלב|חלק|החלק|stage|step|part)';
  const doneTerm='(?:הושלם|הסתיים|בוצע|מוכן|completed|finished|done)';
  const excludes=(text)=>engine.hasUnfinishedRequest(text);
  function explicitProof(text,stage){
    if(!positive(stage))return false;
    const s=cleaned(text);
    const n=String(stage);
    const suffix='(?:\\s*(?:מתוך|/|of)\\s*\\d{1,5})?';
    const after=new RegExp(stageTerm+'\\s*0*'+n+suffix+'\\s*(?:[—–:|.\\-✔✅]\\s*)?'+doneTerm,'gi');
    const before=new RegExp(doneTerm+'\\s*(?:בהצלחה\\s*)?(?:את\\s*)?'+stageTerm+'\\s*0*'+n+suffix,'gi');
    for(const re of [after,before])for(const m of s.matchAll(re)){
      const prefix=s.slice(Math.max(0,m.index-24),m.index);
      if(/(?:לא|טרם|עדיין|not|never)\s*$/i.test(prefix))continue;
      const token=s.slice(m.index,m.index+m[0].length);
      if(/(?:לא|טרם|עדיין)\s*(?:הושלם|הסתיים|בוצע)/.test(token))continue;
      return true;
    }
    return false;
  }
  function stageProof(text,stage,total){
    if(!positive(stage)||!text||excludes(text))return null;
    if(explicitProof(text,stage))return {stage,source:'explicit',confidence:.97};
    const inspected=engine.inspectMessage(text);
    if(inspected.state==='completed'&&inspected.completedStage===stage &&
       inspected.confidence>=.9 && ['explicit','marker','progress','delivery','artifact'].includes(inspected.source) &&
       (!inspected.total || !total || inspected.total===total)) {
      return {stage,source:inspected.source,confidence:inspected.confidence};
    }
    return null;
  }
  function evaluate({text='',completed=0,total=30,mode='smart',priorAssistantTexts=[]}={}){
    const baseline=engine.analyze({text,completed,total,mode});
    const base={analysis:baseline,action:'hold',reportedStage:baseline.stage||null,
      reason:baseline.reason,proofs:[]};
    if(['complete','done'].includes(baseline.decision))return {...base,action:'normal'};
    if(mode!=='smart' || !text || excludes(text))return base;
    const current=engine.inspectMessage(text);
    const expected=completed+1;
    // A final "done" or a stage number in a heading is NOT a license to skip
    // unverified intermediate steps. If the evidence does not cover every
    // missing stage, ask the model to inspect/fix the actual work first.
    const reported=current.state==='completed' ? current.completedStage :
      current.state==='next' ? current.nextMention : current.activeStage;
    const drift=positive(reported) ? reported-expected : null;
    const slightForward=drift!==null&&drift>=0&&drift<=2;
    const slightBackward=positive(reported)&&reported===completed&&current.state==='completed';
    const nextCue=current.state==='next'&&positive(reported)&&reported>=expected&&reported<=expected+2;
    const smallAmbiguous=!positive(reported) && cleaned(text).length<450 &&
      (cleaned(text).length<100 || !engine.hasWorkEvidence(text)) &&
      !/(?:תוכנית|תכנית|roadmap|outline|רשימת\s+שלבים)/i.test(text);
    if(slightForward && current.state==='completed' &&
       ['explicit','marker','progress','delivery','artifact'].includes(current.source) &&
       current.confidence>=.9 && (!current.total||current.total===total)) {
      const all=[...priorAssistantTexts.slice(-18),text];
      const proofs=[];
      for(let stage=expected;stage<=reported;stage++){
        let proof=null;
        // Newer completions win; explicit proof in the current report may
        // cover multiple stages, especially after a verification request.
        for(let i=all.length-1;i>=0;i--){
          proof=stageProof(all[i],stage,total);
          if(proof){proof.turnIndex=i;break;}
        }
        if(!proof){proofs.length=0;break;}
        proofs.push(proof);
      }
      if(proofs.length===reported-expected+1){
        return {...base,action:'advance',advanceTo:reported,reportedStage:reported,
          proofs,confidence:Math.min(...proofs.map(p=>p.confidence)),
          reason:`הושלמו שלבים ${expected}–${reported} לפי דיווחי השלמה מפורשים בשיחה.`};
      }
    }
    // When the evidence is incomplete, do not invent a completion or create
    // unsolicited audit prompts. UI can show a local status and wait for proof.
    if ((slightForward && drift>0) || (slightForward && baseline.decision==='hold') ||
        slightBackward || nextCue || smallAmbiguous) {
      return {...base,action:'hold',reportedStage:reported||null,
        reason:positive(reported)?`מספר השלב המדווח (${reported}) אינו מוכיח שכל השלבים החסרים הושלמו.`:
          'בתשובה לא זוהתה השלמת שלב בוודאות.'};
    }
    return base;
  }
  return Object.freeze({evaluate,explicitProof,stageProof});
});
