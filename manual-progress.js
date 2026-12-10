/* Optional user-declared progress evidence for MANUAL chat transfers.
   This does not certify project files or that assistant work really happened.
   Only direct user turns are eligible. No network calls. */
(function(root,factory){
  'use strict';
  const api=factory();
  root.GACManualProgress=api;
  if(typeof module==='object' && module.exports)module.exports=api;
})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const clean=s=>String(s||'').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/\u00a0/g,' ').replace(/```[\s\S]*?```/g,' ').replace(/\s+/g,' ').trim();
  const val=n=>{const x=Number(n);return Number.isInteger(x)&&x>=0&&x<=10000?x:null;};
  const completedPatterns=[
    /(?:סיימתי|סיימנו|השלמתי|השלמנו|הושלם|הסתיים|בוצע|completed|finished)\s*(?:את\s*)?(?:השלב|שלב|stage|step)\s*(\d{1,5})(?:\s*(?:\/|מתוך|of)\s*(\d{1,5}))?/gi,
    /(?:השלב|שלב|stage|step)\s*(\d{1,5})(?:\s*(?:\/|מתוך|of)\s*(\d{1,5}))?\s*(?:הושלם|הסתיים|בוצע|completed|finished)/gi,
    /(?:הושלמו|השלמתי|השלמנו|סיימתי|סיימנו|עשיתי|עשינו|ביצעתי|ביצענו|בוצעו|נגמרו|הסתיימו|עברתי)\s*(?:כבר\s*)?(?:את\s*)?(\d{1,5})(?:\s*(?:\/|מתוך)\s*(\d{1,5}))?\s*(?:שלבים|חלקים|שלב|חלק)?/gi,
    /(\d{1,5})\s*(?:שלבים|חלקים)\s*(?:כבר\s*)?(?:הושלמו|הסתיימו|בוצעו|עשיתי|השלמתי|סיימתי|היו|נגמרו)/gi,
    /(?:completed|finished|done|implemented)\s*(\d{1,5})(?:\s*(?:\/|of|out\s+of)\s*(\d{1,5}))?\s*(?:steps|stages|parts)?\b/gi,
    /(\d{1,5})\s*(?:steps|stages|parts)\s*(?:completed|finished|done)\b/gi,
    /(?:השלב\s+האחרון\s+שהושלם|last\s+(?:completed|finished)\s+(?:stage|step)|סיימתי\s+עד\s+(?:שלב|לשלב)|הגעתי\s+עד\s+(?:שלב|לשלב))\s*(\d{1,5})/gi,
    /(?:שלבים|חלקים)\s*1\s*(?:עד|[-–—])\s*(\d{1,5})\s*(?:הושלמו|הסתיימו|בוצעו)/gi,
    /(?:התקדמות\s+(?:העבודה|התוכנית|התכנית|הפרויקט|שלי)|progress\s+(?:so\s+far|of\s+the\s+project))\s*[:\-–—]?\s*(\d{1,5})\s*(?:\/|מתוך|of)\s*(\d{1,5})/gi
  ];
  const remainingPatterns=[
    /(?:נשארו|נותרו|remaining|left)\s*(?:לי\s*)?(?:עוד\s*)?(\d{1,5})(?=\s*(?:מתוך|\/|of)\s*\d{1,5})/gi,
    /(?:נשארו|נותרו|עוד\s+נותרו|נותרו\s+לי|remaining|left\s+to\s+do)\s*(?:לי\s*)?(?:עוד\s*)?(\d{1,5})\s*(?:שלבים|חלקים|steps|stages|parts)/gi,
    /(\d{1,5})\s*(?:שלבים|חלקים|steps|stages|parts)\s*(?:עוד\s*)?(?:נשארו|נותרו|remaining|left)/gi,
    /(?:there\s+are\s+)?(\d{1,5})\s*(?:steps|stages|parts)\s*(?:remaining|left)/gi
  ];
  const totalPatterns=[
    /(?:מתוך|out\s+of|of)\s*(\d{1,5})\s*(?:שלבים|חלקים|steps|stages|parts)?/gi,
    /(?:סה["״']?כ|בסך\s+הכל|בסך\s+הכול|total(?:\s+of)?|פרויקט\s+של|תוכנית\s+של|תכנית\s+של)\s*[:\-–—]?\s*(\d{1,5})\s*(?:שלבים|חלקים|steps|stages|parts)?/gi,
    /(\d{1,5})\s*(?:שלבים|חלקים|steps|stages|parts)\s*(?:בסך\s+הכל|בסך\s+הכול|in\s+total)/gi
  ];
  const nextPatterns=[
    /(?:השלב\s+הבא(?:\s+הוא)?|ממשיכים\s+(?:מ|ל)שלב|עכשיו\s+מתחילים\s+(?:את\s+)?שלב|next\s+(?:stage|step)(?:\s+is)?)\s*[:\-–—]?\s*(\d{1,5})(?:\s*(?:\/|מתוך|of)\s*(\d{1,5}))?/gi
  ];
  function hits(s,patterns){
    const a=[];for(const p of patterns){for(const m of s.matchAll(p)){
      const n=val(m[1]);if(n===null)continue;
      const before=s.slice(Math.max(0,m.index-26),m.index);
      if(/(?:לא|טרם|אולי|דוגמה|למשל|אם\s+|not|never|example|hypothetical)\s*$/i.test(before))continue;
      a.push({n,total:val(m[2]),index:m.index,raw:m[0]});
    }}return a.sort((x,y)=>x.index-y.index);
  }
  function extract(text){
    const s=clean(text).slice(-14000);if(!s)return null;
    const done=hits(s,completedPatterns).at(-1)||null;
    const remain=hits(s,remainingPatterns).at(-1)||null;
    const next=hits(s,nextPatterns).at(-1)||null;
    const totalHit=hits(s,totalPatterns).at(-1)||null;
    // Never infer progress from a vague future-stage mention by itself.
    if(!done&&!remain)return null;
    let total=done?.total??totalHit?.n??next?.total??null;
    let completed=done?.n??null;
    let remaining=remain?.n??null;
    if(total===null && completed!==null && remaining!==null)total=completed+remaining;
    if(completed===null && total!==null && remaining!==null)completed=total-remaining;
    if(completed===null || completed<0 || completed>10000 || (total!==null && (total<1 || total>10000 || completed>total)))return null;
    if(remaining!==null && total!==null && completed+remaining!==total)return null;
    // A next-stage label confirms, but does not invent, the declared progress.
    if(next && completed+1!==next.n)return null;
    const source=done?'user-completed':'user-remaining';
    return {completed,total,remaining:total===null?remaining:total-completed,next:completed+1,
      source,confidence:done?0.97:0.92,raw:done?.raw||remain?.raw||'',userDeclared:true};
  }
  function latestFromTurns(turns){
    if(!Array.isArray(turns))return null;
    for(let i=turns.length-1;i>=Math.max(0,turns.length-30);i--){
      const t=turns[i];if(t?.role!=='user')continue;
      const p=extract(t.text);if(p)return {...p,turnIndex:i};
    }
    return null;
  }
  return Object.freeze({extract,latestFromTurns});
});
