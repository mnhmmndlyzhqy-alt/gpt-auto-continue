(function(root){
  'use strict';

  const units={fps:'FPS','פריימים לשנייה':'FPS',ms:'ms','מ״ש':'ms','מילישניות':'ms',mb:'MB',gb:'GB','%':'%'};
  const metric=/(\d{1,5}(?:[.,]\d{1,3})?)\s*(fps\b|פריימים לשנייה|ms\b|מ״ש|מילישניות|mb\b|gb\b|%)/gi;
  const target=/\b(?:target|goal|budget|threshold|requirement)\b|יעד|סף|תקציב|דרישת/i;
  const failure=/\b(?:not (?:yet )?(?:been )?(?:achieved|met|reached|hit)|unmet|missed|falls? short|(?:failed|unable) to (?:achieve|meet|reach|hit)|(?:did not|didn.t|could not|couldn.t) (?:achieve|meet|reach|hit)|(?:below|over|exceeds?) (?:the |our )?(?:target|goal|budget|threshold))\b|(?:לא|טרם)\s+(?:הושג|מושג|הושגה|הגענו|הגעתי|עמדנו|עמדתי|הצלחתי)|לא עומד(?:ת)? ב|מתחת ליעד|מעל לתקציב/i;
  const hypothetical=/\b(?:if|example|hypothetical|sample|suppose|might|could be|previously|originally)\b|(?:^|\s)(?:אם|לדוגמה|למשל|נניח|אילו|בעבר|בהתחלה)(?:\s|$)/i;
  const success=/\b(?:now (?:meets?|hits?|reaches?|achieved|met)|(?:target|goal) (?:is |was )?(?:met|achieved|reached))\b|(?:כעת|עכשיו)\s+(?:הושג|עומד|הגענו)|(?:היעד|הסף) (?:הושג|הושלמ)/i;
  const outcomes={build:'בנייה תקינה',tests:'מעבר של כל הבדיקות'};
  const labels={FPS:'קצב פריימים',ms:'משך או השהיה',MB:'גודל או צריכת זיכרון',GB:'גודל או צריכת זיכרון','%':'כיסוי בדיקות'};

  function find(text){
    const lines=String(text||'').replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g,'')
      .replace(/^\s*>.*$/gm,'').replace(/[*_`]/g,'').slice(-14000)
      .split(/\n|(?<=[.!?])\s+/).map(line=>line.trim().replace(/^[-•]\s+/,'')).filter(Boolean);
    let laterSuccess=false;
    for(let index=lines.length-1;index>=0;index--){
      const line=lines[index];
      if(line.length>520 || line.endsWith('?') || hypothetical.test(line))continue;
      if(success.test(line) && !failure.test(line))laterSuccess=true;
      if(laterSuccess)continue;
      if(target.test(line) && failure.test(line)){
        const matches=[...line.matchAll(metric)];
        // Without a unique number next to the target, the report may be quoting a measurement instead.
        const selected=matches.find(m=>{
          const left=line.slice(0,m.index);
          const right=line.slice(m.index+m[0].length);
          return /(?:target|goal|budget|threshold|requirement|יעד|סף|תקציב|דרישה)(?:\s+(?:of|is|at|של|הוא))?\s*[:=<>≤≥(-]?\s*$/i.test(left)||
            /^\s+(?:target|goal|budget|threshold|requirement)\b|^\s*(?:היעד|הסף)(?:\s|$)/i.test(right);
        });
        if(!selected)continue;
        const unit=units[selected[2].toLowerCase()];
        if(!unit || (unit==='%' && !/coverage|כיסוי/i.test(line)))continue;
        const value=Number(selected[1].replace(',','.'));
        if(value<=0 || (unit==='%' && value>100))continue;
        return {key:`${unit}:${value}`,label:`${value}${unit==='%'?'':' '}${unit}`,metric:labels[unit]};
      }
      if(/^(?:build(?: status)?\s*[:|–-]\s*(?:failed|failure)\b|(?:the )?build failed\b|(?:הבנייה|הבילד) נכשל(?:ה)?(?:\s|$|[.!:]))/i.test(line))
        return {key:'build',label:outcomes.build,metric:null};
      if(/^(?:tests?\s*[:|–-]\s*(?:[1-9]\d*\s+failed|failed\b)|[1-9]\d* tests? failed\b|[1-9]\d* בדיקות? נכשל(?:ה|ו))/i.test(line))
        return {key:'tests',label:outcomes.tests,metric:null};
    }
    return null;
  }

  function eligible(job,goal){
    const attempts=job.goalAttempts||[];
    return Boolean(goal && job.smartGoals!==false && !job.queuedGoal && attempts.length<3 &&
      !attempts.some(attempt=>attempt.key===goal.key || attempt.stage===job.completed));
  }

  function prompt(goal){
    const target=goal.metric?`${goal.label} (${goal.metric})`:goal.label;
    return `המשך בשלב הנוכחי וטפל ביעד שלא הושג: ${target}. שמור עותק של הגרסה הקיימת לפני שינוי. בצע שיפורים ממוקדים ככל שהכלים והקבצים מאפשרים, תוך שמירה על האיכות, הנראות וההתנהגות הקיימת. בדוק שוב באותם תנאים ודווח מה נמדד או נבדק לפני ואחרי. אם היעד עדיין לא הושג, ציין את התוצאה הטובה ביותר ואת מה שמגביל אותה. דווח גם אם השלב הנוכחי הושלם לפי התוכנית המקורית, עם סימון השלמה רק אם הוא באמת הסתיים.`;
  }

  root.GACGoalEngine=Object.freeze({find,eligible,prompt});
  if(typeof module==='object'&&module.exports)module.exports=root.GACGoalEngine;
})(globalThis);
