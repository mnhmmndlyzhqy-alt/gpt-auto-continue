/* GPT Auto Continue SMART V6 - offline, evidence-based stage interpretation.
   A completed stage is NOT the same as the stage currently in progress.
   Only UI text from the open conversation is inspected. No network/API calls. */
(function (root, factory) {
  'use strict';
  const engine = factory();
  root.GACStageEngine = engine;
  if (typeof module === 'object' && module.exports) module.exports = engine;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  function clean(value) {
    return String(value || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
      .replace(/\u00a0/g, ' ').trim();
  }
  const range = (value) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 && n <= 10000 ? n : null;
  };
  function occurrences(s, regex) {
    return [...s.matchAll(regex)].map(m => ({
      stage: range(m[1]), total: range(m[2]), index: m.index, raw: m[0]
    })).filter(m => m.stage);
  }

  function extractPlanCount(text) {
    // "6 stages completed" is a PROGRESS report, NOT a 6-stage plan.
    // Remove only the completed count, preserving e.g. "out of 35 stages".
    const s = clean(text)
      .replace(/(?:נשארו|נותרו|remaining|left)\s*(?:לי\s*)?(?:עוד\s*)?\d{1,5}\s*(?:שלבים|חלקים|משימות|תיקונים|steps|stages|parts|tasks)/gi, ' ')
      .replace(/\d{1,5}\s*(?:שלבים|חלקים|משימות|תיקונים|steps|stages|parts|tasks)\s*(?:נשארו|נותרו|remaining|left)/gi, ' ')
      .replace(/(?:הושלמו|השלמנו|השלמתי|סיימנו|סיימתי|בוצעו|ביצענו|completed|finished)\s*(?:(?:כבר|רק|עד\s+עכשיו|את|בסך\s+הכל)\s*){0,3}\d{1,5}\s*(?:שלבים|חלקים|משימות|תיקונים|steps|stages|tasks)/gi, ' ')
      .replace(/\d{1,5}\s*(?:שלבים|חלקים|משימות|תיקונים|steps|stages|tasks)\s*(?:(?:כבר|עד\s+עכשיו)\s*)?(?:הושלמו|הסתיימו|בוצעו|הושגו|completed|finished|done)/gi, ' ');
    const candidates = [];
    const patterns = [
      /(?:\b|^)\d{1,5}\s*(?:שלבים|חלקים|משימות|תיקונים|steps|stages|parts|tasks)(?![\u0590-\u05ffa-z])/gi,
      /(?:תוכנית|תכנית|עבודה|פרויקט|לחלק|מחולק|נחלק|במשך|לבצע|בנוי|מורכב)\S*(?:\s+\S+){0,6}?\s+(\d{1,5})\s*(?:שלבים|חלקים|משימות|תיקונים|steps|stages|parts|tasks)/gi,
      /(?:שלב|חלק|stage|step)\s*\d{1,5}\s*(?:מתוך|\/|of)\s*(\d{1,5})\b/gi,
      /(?:מתוך|out of)\s*(\d{1,5})\s*(?:שלבים|חלקים|משימות|תיקונים|steps|stages|tasks)?\b/gi,
      /(\d{1,5})\s*(?:שלבים|חלקים|משימות|תיקונים|steps|stages|parts|tasks)(?![\u0590-\u05ffa-z])/gi
    ];
    patterns.forEach((regex, priority) => {
      for (const m of s.matchAll(regex)) {
        const n = range(m[1] || (m[0].match(/\d{1,5}/) || [])[0]);
        if (n) candidates.push({ count: n, index: m.index, strength: priority === 2 ? 4 : priority === 1 ? 3 : 2 });
      }
    });
    candidates.sort((a, b) => b.strength - a.strength || b.index - a.index);
    return candidates[0]?.count || null;
  }

  function inferPlan({ userTexts = [], assistantText = '', assistantTexts = [] } = {}) {
    // The initial project instruction can be many turns behind dozens of
    // automatic "continue" messages. Never evict it based on a 20-turn limit.
    // A command to ADD 12 stages is a delta, not a 12-stage total.
    const user = userTexts.map(clean).filter(Boolean);
    for (let i = user.length - 1; i >= 0; i--) {
      const statement = user[i];
      const isAdditional = /(?:תוסיף|הוסף|להוסיף|מוסיפים|הוספתי|הוספנו|עוד\s+\d{1,5}\s+(?:שלבים|חלקים)|add\s+(?:another|more)|additional\s+\d{1,5}\s+(?:steps|stages))/i.test(statement);
      const declaresAbsolute = /(?:סה["״']?כ|בסך\s+הכ[לו]ל|total(?:\s+of)?|מתוך\s+\d{1,5}|\d{1,5}\s*\/\s*\d{1,5}|עד\s+שלב\s+\d{1,5})/i.test(statement);
      if (isAdditional && !declaresAbsolute) continue;
      const count = extractPlanCount(statement);
      if (count) return {total:count,source:'user',description:'המספר הכולל שזוהה בהוראות המשתמש',turnIndex:i};
    }
    const assistant = [...assistantTexts.map(clean).filter(Boolean), clean(assistantText)].filter(Boolean);
    for(let i=assistant.length-1;i>=0;i--){
      const inspected = inspectMessage(assistant[i]);
      if(inspected.total) return {total:inspected.total,source:'assistant',description:'מספר השלבים שזוהה בדוח העוזר',assistantIndex:i};
    }
    return {total:null,source:'unknown',description:'לא נמצא מספר שלבים מפורש; אין לנחש אותו'};
  }

  function hasWorkEvidence(text) {
    // Actual ChatGPT delivery reports frequently use the passive voice.
    // A future-stage label is NOT itself evidence that any work was done.
    return /(?:ביצעתי|בדקתי|הרצתי|תיקנתי|יצרתי|שדרגתי|הוספתי|החלפתי|מימשתי|בניתי|כתבתי|התקנתי|סידרתי|שמרתי|שולב|נבנה|נוצר|עודכן|בוצע|הושלם|נשמרו|עודכנו|נוספו|נוצרו|נבדקו|אומתה|אומתו|בוצעה|בוצעו|עברו\s+הבדיקות|הושלמו\s+הבדיקות|יישמתי|tested|implemented|fixed|created|built|completed|finished|saved|verified)/i.test(text);
  }

  function hasExplicitAllDone(text, total) {
    const s = clean(text);
    const tail = s.slice(-2400);
    if (/(?:לא|טרם|עדיין לא|not|haven't|hasn't)\s+(?:(?:כל|all)\s+)?(?:השלבים|the stages)\s+(?:הושלמו|completed|finished)/i.test(tail)) return false;
    if (/(?:כל|את כל)\s*(?:\d{1,5}\s*)?(?:השלבים|החלקים)\s*(?:הושלמו|בוצעו|הסתיימו|מוכנים)/i.test(tail)) return true;
    if (/(?:הושלמו|בוצעו|הסתיימו|סיימנו|השלמנו)\s*(?:את\s*)?(?:כל)\s*(?:\d{1,5}\s*)?(?:השלבים|החלקים)/i.test(tail)) return true;
    if (/(?:סיימנו|השלמנו|סיימתי|השלמתי|גמרנו)\s*(?:בהצלחה\s*)?(?:את\s*)?(?:כל|את כל)\s*(?:\d{1,5}\s*)?(?:השלבים|החלקים)/i.test(tail)) return true;
    if (/\b(?:all\s+(?:\d{1,5}\s+)?(?:stages|steps)\s+(?:are\s+)?(?:completed|finished|done)|completed\s+all\s+(?:\d{1,5}\s+)?(?:steps|stages))\b/i.test(tail)) return true;
    if (/(?:זה|זו|זאת|היה)\s*(?:השלב|החלק)\s*(?:האחרון|הסופי)\s*(?:והוא\s*)?(?:הושלם|בוצע|הסתיים)/i.test(tail)) return true;
    if (total && new RegExp('(?:השלמתי|סיימנו|הושלמו|בוצעו|finished|completed)\\s*(?:את\\s*)?' + total + '\\s*(?:מתוך|\\/)\\s*' + total, 'i').test(tail)) return true;
    return false;
  }

  function hasUnfinishedRequest(text) {
    const s = clean(text).slice(-2500);
    const blockers = [
      // A project having remaining stages is NORMAL; only unfinished current work is a blocker.
      /(?:לא\s+(?:הצלחתי|יכולתי|הושלם|סיימתי)|טרם\s+(?:הושלם|הסתיים)|(?:עדיין|כרגע)\s+לא\s+(?:השלמתי|הושלם|סיימתי))/i,
      /(?:נכשלתי\s+ב(?:שמירת|יצירת|ביצוע|בדיקת|הרצת)|הפעולה\s+נכשלה|failed\s+to\s+(?:save|create|build|verify|finish)|error\s+(?:while|saving|building)|שגיאה\s+(?:בעת|בשמירת|בבנייה))/i,
      /(?:לא\s+(?:נמצא|זמין|צורף)\s+(?:הקובץ|קובץ|הפרויקט|המקור)|אין\s+(?:לי\s+)?(?:גישה|אפשרות\s+לגשת)\s+(?:אל|ל)(?:הקובץ|הפרויקט|הקבצים|חשבון))/i,
      /(?:כדי\s+(?:להמשיך|להתקדם|לבצע)|לפני\s+(?:שאמשיך|ההמשך))[^.!?\n]{0,120}(?:שלח|העלה|אישור|אתה\s+צריך|אני\s+צריך|הרשאה|בחר)/i,
      /(?:אני\s+צריך\s+(?:שתשלח|שתעלה|ממך|אישור)|אנא\s+(?:שלח|העלה|צרף|אשר)|מחכה\s+(?:לקובץ|לאישור)|נדרש\s+אישורך)/i,
      /(?:unable to|could not|can't|cannot)\s+(?:access|complete|find|open|finish)\b/i,
      /(?:please\s+(?:upload|attach|provide|confirm)|need\s+(?:your\s+)?(?:approval|permission|file|confirmation))/i,
      /(?:you\s+have\s+(?:reached|hit)\s+(?:your\s+)?(?:message|usage|rate)\s+limit|rate\s+limit\s+exceeded)/i,
      /(?:הגעת\s+למגבלת\s+ה?(?:שימוש|הודעות)|נסה\s+שוב\s+מאוחר\s+יותר)/i
    ];
    return blockers.some(re => re.test(s));
  }

  function isPlanOnly(text, parsed = {}) {
    const s = clean(text);
    const heads = [...s.matchAll(/^(?:\s{0,5}#{1,6}\s*)?(?:שלב|stage)\s*\d{1,5}\b/gim)];
    const plan = /(?:תוכנית\s*(?:השלבים|העבודה)|תכנית\s*(?:השלבים|העבודה)|להלן\s+(?:תוכנית|התוכנית)|outline\s+of\s+(?:all\s+)?(?:steps|stages)|roadmap\s+for\s+the)/i.test(s.slice(0, 750));
    return heads.length >= 3 && (plan || !hasWorkEvidence(s)) && !hasExplicitAllDone(s) && parsed.source !== 'marker' && parsed.source !== 'explicit';
  }

  const completionPatterns = [
    // Explicit save/delivery status is commonly used in short multi-step reports.
    // Require an actual numbered stage and a success phrase, not a future plan.
    /(?:^|[\n\r])\s*(?:[✅✔🟢]\s*)?(?:(?:סטטוס|status)\s*[:—-]\s*)?(?:השלב|שלב|החלק|חלק|stage|step|part)\s*(\d{1,5})(?:\s*(?:מתוך|\/|of)\s*(\d{1,5}))?\s*(?:[—–:|-]\s*)?(?:נשמר\s+בהצלחה|נשמר\s+ואומת|saved\s+successfully|saved\s+and\s+verified)(?=\s|[.!。]|$)/gim,
    /(?:הושלם|הסתיים|סיימתי|סיימנו|השלמתי|השלמנו|בוצע|מוכן)\s*(?:בהצלחה\s*)?(?:את\s*)?(?:השלב|שלב|החלק|חלק|stage|step|part)\s*(\d{1,5})(?:\s*(?:מתוך|\/|of)\s*(\d{1,5}))?/gi,
    /(?:השלב|שלב|החלק|חלק|stage|step|part)\s*(\d{1,5})(?:\s*(?:מתוך|\/|of)\s*(\d{1,5}))?\s*(?:—|-|:|\||✔|✅)?\s*(?:הושלם|בוצע|מוכן|הסתיים|finished|completed|done)/gi,
    /(?:completed|finished)\s*(?:the\s*)?(?:stage|step|part)\s*(\d{1,5})(?:\s*(?:of|\/)\s*(\d{1,5}))?/gi
  ];
  const headingPattern = /^(?:\s{0,8}#{1,6}\s*)?(?:\s{0,8}[✅✔🟢]\s*)?(?:השלב|שלב|החלק|חלק|stage|step|part)\s*(\d{1,5})(?:\s*(?:מתוך|\/|of)\s*(\d{1,5}))?(?:\s*(?:[-—:|.]|$|\n))/gim;
  const nowPattern = /(?:ממשיך|ממשיכים|מתחיל|מתחילים|מבצע|מבצעים|מיישם|עובד|עובדים|ניגש|ניגשים|מתמקד|עובר|עוברים|started|starting|working\s+on|continuing\s+(?:with|to)|implementing)[^.!?\n]{0,65}?(?:השלב|שלב|החלק|חלק|stage|step|part)\s*(\d{1,5})(?:\s*(?:מתוך|\/|of)\s*(\d{1,5}))?/gi;
  const nextPattern = /(?:בשלב\s+הבא|השלב\s+הבא|בחלק\s+הבא|החלק\s+הבא|בפעם\s+הבאה|בהמשך\s+נעבור|next\s+(?:stage|step|part)|in\s+the\s+next\s+stage)[^.!?\n]{0,75}?(?:השלב|שלב|החלק|חלק|stage|step|part)\s*(\d{1,5})(?:\s*(?:מתוך|\/|of)\s*(\d{1,5}))?/gi;
  // Real delivery messages use "השלב הבא — 22/35" with no second "שלב".
  // Require the denominator to avoid mistaking FPS/resolution numbers for stages.
  const directNextPattern = /(?:השלב\s+הבא|החלק\s+הבא|next\s+(?:stage|step|part))\s*(?:[—–:|\-]\s*)?(?:(?:השלב|שלב|החלק|חלק|stage|step|part)\s*)?(\d{1,5})\s*(?:\/|מתוך|of)\s*(\d{1,5})/gi;
  // Progress bars often appear as rendered body text rather than a heading.
  const progressPattern = /(?:התקדמות\s+(?:התוכנית|התכנית|הפרויקט|העבודה)|(?:project|plan|stage|part)\s+progress)\s*(?:[—–:|\-]\s*)?(\d{1,5})\s*(?:\/|מתוך|of)\s*(\d{1,5})/gi;

  function completionIsNegated(s, m) {
    const before = s.slice(Math.max(0, m.index - 22), m.index);
    return /(?:לא|טרם|עדיין|not|never)\s*$/i.test(before) ||
      /(?:לא|טרם|עדיין)\s*(?:הושלם|הסתיים|בוצע)/.test(m.raw);
  }

  // A stage-specific artifact plus past-tense implementation evidence and a
  // *next* stage number is strong enough to recognize common delivery reports
  // that never say 'stage N complete'. A next-stage heading alone is not.
  function hasDeliveredArtifact(text, expected) {
    if (!Number.isInteger(expected) || expected < 1) return false;
    const tag = new RegExp('(?:stage|step|part)[_\\s-]*0*' + expected + '(?=[_\\.\\s-]|$)', 'i');
    const extension = /\.(?:zip|md|txt|json|html|js|ts|py|glb|png|jpg|webp|blend|pdf)\b/i;
    return String(text).split(/[\n\r]/).some(line => tag.test(line) && extension.test(line));
  }

  function inspectMessage(text) {
    const s = clean(text);
    const empty = { stage: null, activeStage: null, completedStage: null, nextMention: null,
      total: null, source: 'none', confidence: 0, state: 'unknown', hasWork: false };
    if (!s) return empty;
    // Stage examples in code or filenames are not trustworthy progress evidence.
    const prose = s.replace(/```[\s\S]*?```/g, '\n');
    const marker = prose.match(/\[\[STAGE_DONE\s*:\s*(\d{1,5})\]\]\s*$/i);
    const completions = completionPatterns.flatMap(re => occurrences(prose, re))
      .filter(m => !completionIsNegated(prose, m))
      .sort((a, b) => a.index - b.index);
    if (marker && range(marker[1])) completions.push({ stage: range(marker[1]), total: null, index: prose.length, raw: marker[0], marker: true });
    const completed = completions.at(-1) || null;

    const headings = occurrences(prose, headingPattern);
    const nowMatches = occurrences(prose, nowPattern).filter(m =>
      !/(?:בשלב\s+הבא|השלב\s+הבא|next\s+stage)[^.!?\n]{0,75}$/i.test(prose.slice(Math.max(0, m.index - 85), m.index)));
    const nextMatches = [...occurrences(prose, nextPattern), ...occurrences(prose, directNextPattern)]
      .sort((a,b)=>a.index-b.index);
    const next = nextMatches.at(-1) || null;
    const progress = occurrences(prose, progressPattern).at(-1) || null;
    const planOnly = isPlanOnly(prose, { source: completed ? 'explicit' : 'none' });

    // An actual progress statement beats an old completion of the preceding stage.
    // One heading may identify the stage under discussion; a 30-heading plan does not.
    let active = !planOnly ? nowMatches.at(-1) : null;
    let activeSource = active ? 'working' : null;
    if (!active && !planOnly && headings.length && headings.length <= 2) {
      // A heading labelled as the NEXT stage is not evidence that it has been performed.
      const candidate = headings[0];
      if (!next || next.stage !== candidate.stage) {
        active = candidate;
        activeSource = 'heading';
      }
    }
    // If a follow-on stage is mentioned only as future work, don't treat it as active.
    if (active && next && active.stage === next.stage && next.index <= active.index) {
      active = null;
      activeSource = null;
    }
    const total = active?.total || completed?.total || next?.total || headings[0]?.total || null;
    // Work on the PREVIOUS stage is not evidence of work on the CURRENT stage.
    // The old code saw "stage 6 completed; starting stage 7" as stage 7 done.
    let activeBody = active ? prose.slice(active.index + active.raw.length) : '';
    if (active) {
      for (const match of completions.filter(c => c.stage !== active.stage && c.index >= active.index)
          .sort((a, b) => b.index - a.index)) {
        const start = match.index - active.index - active.raw.length;
        if (start >= 0) activeBody = activeBody.slice(0, start) + ' '.repeat(match.raw.length) + activeBody.slice(start + match.raw.length);
      }
    }
    const work = active ? hasWorkEvidence(activeBody) : hasWorkEvidence(prose);

    // Strong composite evidence: a delivery report records N/total as progress,
    // advertises stage N+1 as NEXT, and confirms work was performed. This
    // supersedes an incidental mention that files from stage N-1 were retained.
    // Standalone progress counters and proposed future work never suffice.
    if (progress && next && progress.stage + 1 === next.stage &&
        progress.total && progress.total === next.total &&
        hasWorkEvidence(prose) && !planOnly &&
        (!completed || completed.stage <= progress.stage) &&
        (!active || active.stage <= progress.stage)) {
      return {stage:progress.stage, activeStage:null, completedStage:progress.stage,
        nextMention:next.stage, total:progress.total,
        state:'completed', source:'progress', confidence:0.95, hasWork:true};
    }

    if (!completed && !active && !next && !planOnly && hasWorkEvidence(prose) &&
        !hasUnfinishedRequest(prose)) {
      const tags=[...prose.matchAll(/\b(?:STAGE|STEP|PART)[_\s-]*0*(\d{1,5})(?=[_\.\s-]|$)/gi)]
        .filter(m=>/\.(?:zip|md|txt|json|html|js|ts|py|png|glb|pdf)\b/i.test(prose.slice(m.index,m.index+95)))
        .map(m=>range(m[1])).filter(Boolean);
      const unique=[...new Set(tags)];
      if(unique.length===1 && prose.length<7000 && hasDeliveredArtifact(prose,unique[0])){
        return {stage:unique[0],activeStage:null,completedStage:unique[0],
          nextMention:next?.stage||null,total:next?.total||null,
          state:'completed',source:'artifact',confidence:0.91,hasWork:true};
      }
    }

    if (next && next.total && next.stage >= 2 && !completed && !active && !planOnly &&
        hasWorkEvidence(prose) && hasDeliveredArtifact(prose,next.stage-1)) {
      return {stage:next.stage-1, activeStage:null, completedStage:next.stage-1,
        nextMention:next.stage,total:next.total,state:'completed',source:'delivery',
        confidence:0.93,hasWork:true};
    }

    // Explicit completion of the active stage means it is already finished.
    if (completed && (!active || completed.stage === active.stage)) {
      return { stage: completed.stage, activeStage: null, completedStage: completed.stage,
        nextMention: next?.stage || null, total,
        state: 'completed', source: completed.marker ? 'marker' : 'explicit',
        confidence: completed.marker ? 1 : 0.97, hasWork: true };
    }
    if (active) {
      return { stage: active.stage, activeStage: active.stage, completedStage: completed?.stage || null,
        nextMention: next?.stage || null, total,
        state: 'working', source: activeSource, confidence: activeSource === 'working' ? 0.9 : 0.82,
        hasWork: work };
    }
    if (completed) {
      return { stage: completed.stage, activeStage: null, completedStage: completed.stage,
        nextMention: next?.stage || null, total,
        state: 'completed', source: completed.marker ? 'marker' : 'explicit',
        confidence: completed.marker ? 1 : 0.97, hasWork: true };
    }
    return { stage: null, activeStage: null, completedStage: null,
      nextMention: next?.stage || null, total,
      state: next ? 'next' : 'unknown', source: next ? 'next' : 'none',
      confidence: next ? 0.52 : 0, hasWork: work };
  }

  function parseStage(text) {
    const e = inspectMessage(text);
    return { stage: e.stage, total: e.total, source: e.source, confidence: e.confidence,
      state: e.state, completedStage: e.completedStage, activeStage: e.activeStage,
      nextMention: e.nextMention, hasWork: e.hasWork };
  }

  // Reconcile user's completed count against actual stage labels in recent turns.
  // No stage numbers from filenames, next-step promises, or an enumerated PLAN.
  function inspectProgress({ assistantTexts = [], userTexts = [], conversationTurns = [], isGenerating = false } = {}) {
    const texts = assistantTexts.map(clean).filter(Boolean);
    const last = inspectMessage(texts.at(-1) || '');
    const plan = inferPlan({userTexts,assistantText:texts.at(-1)||'',assistantTexts:texts});
    let completed = null;
    let confidence = 0;
    let basis = 'unknown';
    if (last.state === 'completed' && last.completedStage !== null) {
      completed = last.completedStage;
      confidence = last.confidence;
      basis = 'explicit-completed';
    } else if (last.state === 'working' && last.activeStage !== null) {
      completed = last.activeStage - 1;
      confidence = last.confidence;
      basis = isGenerating ? 'currently-generating' : 'current-stage';
      // A report about the PREVIOUS stage must not override a newer active stage.
      if (last.completedStage && last.completedStage !== completed) {
        confidence = 0;
        basis = 'conflicting-evidence';
        completed = null;
      }
    } else {
      // Use recent prior completion when the newest assistant message is only an addendum.
      // Old history alone must not automatically override a count entered by the user.
      for (let i = texts.length - 2; i >= Math.max(0, texts.length - 14); i--) {
        const previous = inspectMessage(texts[i]);
        if (previous.state === 'completed' && previous.completedStage != null) {
          completed = previous.completedStage;
          // An older completion is a useful hint in a chat, but it does not
          // certify the later short/ambiguous assistant replies as stages.
          confidence = Math.max(0.40, 0.67 - (texts.length - 2 - i) * 0.035);
          basis = 'previous-message';
          break;
        }
      }
    }
    // A direct progress declaration in a NEW conversation is useful evidence
    // even if the assistant cannot see the old chat. It is the USER'S claim,
    // not a verification of the source ZIP or of the actual work performed.
    const manual = typeof GACManualProgress !== 'undefined'
      ? GACManualProgress.latestFromTurns(conversationTurns) : null;
    const latestAssistantIndex = conversationTurns.reduce((lastIndex,t,i) =>
      t?.role === 'assistant' ? i : lastIndex, -1);
    // Never let an old manual anchor freeze progress after the new assistant
    // really completes subsequent stages. Use only explicit NEWER evidence.
    let latestProof=null;
    if(manual && latestAssistantIndex>manual.turnIndex){
      for(let i=conversationTurns.length-1;i>manual.turnIndex;i--){
        const turn=conversationTurns[i];if(turn?.role!=='assistant')continue;
        const e=inspectMessage(turn.text);
        const n=e.state==='completed'?e.completedStage:
          e.state==='working' && e.confidence>=.87 ?e.activeStage-1:null;
        if(Number.isInteger(n) && n>manual.completed && e.confidence>=.87){
          latestProof={completed:n,confidence:e.confidence,source:e.source,index:i};
          break;
        }
      }
    }
    if(manual && latestProof){
      const declaredTotal=manual.total||plan.total||last.total;
      return {total:declaredTotal,totalSource:'user-progress',recommendedCompleted:latestProof.completed,
        confidence:latestProof.confidence,basis:'newer-assistant',activeStage:latestProof.completed+1,
        state:'completed',reportedStage:latestProof.completed,lastCompletedStage:latestProof.completed,
        lastActiveStage:null,isGenerating:Boolean(isGenerating),
        description:`לפי דיווח חדש של העוזר אחרי ההעברה: שלב ${latestProof.completed} הושלם; הבא ${latestProof.completed+1}.`,
        evidenceSource:latestProof.source,userDeclaration:manual};
    }
    if (manual) {
      const declaredTotal = manual.total || plan.total || last.total;
      return {total:declaredTotal,totalSource:'user-progress',recommendedCompleted:manual.completed,
        confidence:manual.confidence,basis:'user-declared',activeStage:manual.completed+1,
        state:'user-declared',reportedStage:manual.completed,lastCompletedStage:manual.completed,
        lastActiveStage:null,isGenerating:Boolean(isGenerating),
        description:`לפי ההודעה שלך: ${manual.completed} שלבים הושלמו${declaredTotal?' מתוך '+declaredTotal:''}; השלב הבא ${manual.completed+1}. זו הצהרת המשתמש, לא אימות של קובצי הפרויקט.`,
        evidenceSource:'user-declared',userDeclaration:manual};
    }
    const activeStage = last.activeStage || (completed !== null && completed < 10000 ? completed + 1 : null);
    const label = last.state === 'completed' && last.completedStage != null
      ? `שלב ${last.completedStage} הושלם; השלב הבא הוא ${last.completedStage + 1}`
      : last.state === 'working' && last.activeStage != null
        ? `שלב ${last.activeStage} נמצא בתשובה הנוכחית; ${last.activeStage - 1} שלבים לפניו`
        : completed !== null ? `השלב האחרון שניתן להסיק הוא ${completed}` : 'לא זוהה שלב נוכחי בוודאות';
    return { total: plan.total || last.total, totalSource: plan.source,
      recommendedCompleted: completed, confidence, basis, activeStage,
      state: last.state, reportedStage: last.stage, lastCompletedStage: last.completedStage,
      lastActiveStage: last.activeStage, isGenerating: Boolean(isGenerating), description: label,
      evidenceSource: last.source, userDeclaration:manual };
  }

  // Response mode is a USER-SELECTED response budget, not proof of completed work.
  // Do not use the strict stage parser as a gate for this mode.
  function responseNeedsUser(text) {
    // An instruction to type the exact continuation word is NOT a request
    // for a new file/decision. Remove only that verb+literal pair, never the
    // whole sentence, so a real blocker in the same sentence still stops.
    const s=clean(text).slice(-2500)
      .replace(/(?:שלח|תשלח|כתוב|תכתוב|הקלד|תקליד|הקש|אמור)\s+(?:לי\s+)?["'“”׳״`]*המשך["'“”׳״`]*(?=\s|[.!?,;:]|$)/gi,'המשך')
      .replace(/\b(?:send|type|enter|reply\s+with|say)\s+["'“”`]*continue["'“”`]*(?=\s|[.!?,;:]|$)/gi,'continue');
    return /(?:כדי\s+(?:להמשיך|להתקדם|לבצע)|לפני\s+(?:שאמשיך|ההמשך))[^.!?\n]{0,120}(?:שלח|העלה|צרף|אישור|הרשאה|בחר|עליך|אתה\s+צריך)/i.test(s) ||
      /(?:אני\s+צריך\s+(?:שתשלח|שתעלה|ממך|אישור)|אנא\s+(?:שלח|העלה|צרף|אשר)|מחכה\s+(?:לקובץ|לאישור)|נדרש\s+אישורך)/i.test(s) ||
      /(?:לא\s+(?:נמצא|זמין|צורף)\s+(?:הקובץ|קובץ|הפרויקט|המקור)|אין\s+(?:לי\s+)?(?:גישה|אפשרות\s+לגשת)\s+(?:אל|ל)(?:הקובץ|הפרויקט|הקבצים|חשבון))/i.test(s) ||
      /(?:please\s+(?:upload|attach|provide|confirm)|need\s+(?:your\s+)?(?:approval|permission|file|confirmation)|(?:unable to|could not|can't|cannot)\s+(?:access|open|find)\s+(?:the\s+|your\s+)?(?:file|project|source|attachment))/i.test(s) ||
      /(?:you\s+have\s+(?:reached|hit)\s+(?:your\s+)?(?:message|usage|rate)\s+limit|rate\s+limit\s+exceeded|הגעת\s+למגבלת\s+ה?(?:שימוש|הודעות)|נסה\s+שוב\s+מאוחר\s+יותר)/i.test(s);
  }

  function responseProjectDone(text, cap) {
    // Only an affirmative project-level completion, not a quoted example,
    // completed tests/subtasks, a different total, or a negative statement.
    const s=clean(text).replace(/```[\s\S]*?```/g,' ').replace(/^\s*>.*$/gm,'').slice(-2400);
    if (/(?:לא\s+(?:כל|הושלמו|סיימנו|סיימתי|השלמנו|השלמתי)|טרם\s+(?:כל|הושלמו|הסתיימו)|(?:נשארו|נותרו)\s+(?:עוד\s+)?[1-9]\d*\s*(?:שלבים|חלקים)|(?:השלב|החלק)\s+הבא|\bnot\s+all\b|\b(?:remaining|next)\s+(?:stage|step|part)s?\b|\b[1-9]\d*\s+(?:stages|steps|parts)\s+(?:remain|left)\b)/i.test(s)) return false;
    if (/(?:כל\s*(?:\d{1,5}\s*)?(?:השלבים|החלקים)\s+(?:עדיין\s+)?(?:לא|טרם)|\ball\s+(?:\d+\s+)?(?:stages|steps|parts)\s+(?:are\s+)?(?:not|aren't)\b|\b(?:stages|steps)\s+remain\b)/i.test(s))return false;
    if (/(?:כאשר|אם|כשתסיים|לדוגמה|דוגמה|כגון|when|if|example)\s*[:"“׳']?\s*(?:כל|all|הושלמו|completed)/i.test(s)) return false;
    const numbered=[...s.matchAll(/(?:כל|all)\s+(\d{1,5})\s*(?:השלבים|החלקים|שלבים|חלקים|steps|stages|parts)/gi)];
    if(numbered.some(m=>Number(m[1])!==cap))return false;
    if (hasExplicitAllDone(s,cap)) return true;
    // A direct completion of the last numbered stage with the correct
    // denominator is stronger than a bare mention of that number.
    const parsed=parseStage(s);
    return parsed.state==='completed' && parsed.completedStage===cap && parsed.total===cap &&
      parsed.confidence>=.9 && ['explicit','marker','progress','delivery','artifact'].includes(parsed.source);
  }

  function remainingFromTurns(turns,isGenerating=false){
    for(let i=turns.length-1;i>=Math.max(0,turns.length-12);i--){
      const t=turns[i];if(!t || (isGenerating && i===turns.length-1 && t.role==='assistant'))continue;
      const v=clean(t.text).slice(-8000);
      const re=/(?:נשארו|נותרו|remaining|left to do)\s*(?:לי\s*)?(?:עוד\s*)?(\d{1,5})\s*(?:(?:שלבים|חלקים|משימות|תיקונים|steps|stages|parts|tasks)\s*)?(?:מתוך|out of|of|\/)\s*(\d{1,5})|(?:נשארו|נותרו|remaining|left to do)\s*(?:לי\s*)?(?:עוד\s*)?(\d{1,5})\s*(?:שלבים|חלקים|משימות|תיקונים|steps|stages|parts|tasks)|(\d{1,5})\s*(?:שלבים|חלקים|משימות|תיקונים|steps|stages|parts|tasks)\s*(?:עוד\s*)?(?:נשארו|נותרו|remaining|left)/gi;
      const m=[...v.matchAll(re)].at(-1);if(!m)continue;
      if(/(?:לא|אם|לדוגמה|למשל|if|example)\s*$/i.test(v.slice(Math.max(0,m.index-24),m.index)))continue;
      const remaining=Number(m[1]||m[3]||m[4]),total=m[2]?Number(m[2]):null;
      if(remaining>=1&&remaining<=10000&&(total===null||(total>=remaining&&total<=10000)))return {remaining,total,index:i};
    }return null;
  }
  function analyze({ text = '', total = 30, completed = 0, mode = 'smart', trustedCount=false } = {}) {
    const s = clean(text);
    const cap = range(total) || 30;
    const prior = Number.isInteger(completed) && completed >= 0 ? completed : 0;
    const expected = prior + 1;
    // User-declared budget: no semantic stage parsing, no jump to the end,
    // and no automatic replacement of the chosen total. Safety blockers remain.
    if(trustedCount){
      const base={expected,stage:null,reportedTotal:null,source:'response',confidence:.45};
      if(!s)return {...base,decision:'hold',reason:'התשובה ריקה.'};
      if(responseNeedsUser(s))return {...base,decision:'hold',source:'response-blocker',reason:'נדרשת פעולה או קיימת מגבלת שימוש.'};
      if(prior>=cap)return {...base,decision:'done',advanceTo:cap,reason:'המכסה הידנית הסתיימה.'};
      return {...base,decision:expected===cap?'done':'complete',advanceTo:expected,reason:'תשובה מלאה נספרה לפי המונה הידני.'};
    }
    const parsed = parseStage(s);
    const result = (decision, reason, extra = {}) => ({ decision, reason, expected, stage: parsed.stage,
      reportedTotal: parsed.total, source: parsed.source, confidence: parsed.confidence || 0, ...extra });
    const drift = (stage) => result('hold', `ציפיתי לשלב ${expected}, אך בתשובה זוהה שלב ${stage}. המונה דורש סנכרון, לא אשלח "המשך" בניחוש.`,
      { mismatch: true, suggestedCompleted: parsed.state === 'completed' ? stage : Math.max(0, stage - 1) });

    if (!s) return result('hold', 'התשובה ריקה.');
    if (prior >= cap) return result('done', 'המונה כבר הגיע למספר השלבים שהוגדר.');
    if (mode === 'response') {
      const tail=s.slice(-12000);
      if(responseNeedsUser(tail))return result('hold','נדרשת פעולה שלך או שקיימת מגבלת שימוש.',{source:'response-blocker'});
      if(responseProjectDone(tail,cap))return result('done','זוהתה הודעת סיום מפורשת של הפרויקט.',{advanceTo:cap,source:'all-done',confidence:.97});
      // A final answer may be short, a progress update, a plan, or lack stage
      // numbers altogether. One finished response consumes one cycle only.
      return result(expected===cap?'done':'complete',expected===cap?'הגענו למכסת התשובות שהוגדרה.':'התשובה הסתיימה; תוזמן הודעת המשך.',{advanceTo:expected,source:'response',confidence:.45});
    }
    if (hasUnfinishedRequest(s)) return result('hold', 'התשובה מצביעה על תקלה, שלב לא גמור או פעולה שנדרשת ממך.');
    if (isPlanOnly(s, parsed)) return result('hold', 'נראה שזו תוכנית שלבים, ולא ביצוע של שלב.');
    if (parsed.total && parsed.total !== cap) return result('hold', `בתשובה מופיעים ${parsed.total} שלבים, אבל הוגדרו ${cap}.`);
    if (mode === 'marker') {
      if (parsed.source !== 'marker') return result('hold', `חסר סימון [[STAGE_DONE:${expected}]] בסוף התשובה.`);
      if (parsed.stage !== expected) return drift(parsed.stage);
      return result(expected === cap ? 'done' : 'complete', 'זוהה סימון השלמה מפורש.', { advanceTo: expected });
    }
    if (hasExplicitAllDone(s, cap)) return result('done', 'נאמר במפורש שכל השלבים הסתיימו.', { advanceTo: cap, confidence: 0.97 });
    if (parsed.completedStage === cap) return result('done', `השלב האחרון ${cap} הושלם במפורש.`, { advanceTo: cap });

    // An explicit completion of stage 6 + "now working on stage 7" means stage 7,
    // NOT stage 6. This was the root of the off-by-one bug in V5.
    if (parsed.state === 'working' && parsed.activeStage !== null) {
      if (parsed.activeStage !== expected) return drift(parsed.activeStage);
      if (parsed.completedStage && parsed.completedStage !== expected - 1) {
        return result('hold', 'בתשובה מופיעים סימוני שלבים סותרים. נדרש אימות לפני שליחה.');
      }
      if (!parsed.hasWork) return result('hold', `זוהתה התחלה של שלב ${expected}, אך אין ראיה שהוא בוצע.`);
      return result(expected === cap ? 'done' : 'complete', `התשובה עוסקת בשלב ${expected} ומכילה דיווחי ביצוע.`,
        { advanceTo: expected, confidence: Math.min(parsed.confidence, 0.82) });
    }
    if (parsed.state === 'completed' && parsed.completedStage !== null) {
      if (parsed.completedStage !== expected) return drift(parsed.completedStage);
      return result(expected === cap ? 'done' : 'complete', `זוהתה השלמה של שלב ${expected} (${parsed.source}).`,
        { advanceTo: expected, confidence: parsed.confidence });
    }
    if (parsed.state === 'next') {
      // Even if the response says files were saved, a "next stage" label is
      // not a completion record. The composite progress+next proof above is
      // the only case where the next-stage cue can count a finished stage.
      return result('hold', 'הוזכר שלב עתידי ללא אימות מפורש של השלב הנוכחי.');
    }
    // A generic one-word "done" is NOT proof of work on a particular stage.
    // Explicit stage completion and stage-specific delivered files were already
    // handled above, so short ambiguous messages remain observable, not sent.
    if (s.length < 100 && parsed.stage===null) return result('hold', 'התשובה קצרה מדי ואינה מוכיחה שבוצע שלב.');
    const ending = s.slice(-220).trim();
    if (ending.endsWith('?') && !/(?:אם\s+תרצה|רוצה\s+שאמשיך|נמשיך\s+לשלב|shall\s+i\s+continue)/i.test(ending)) {
      return result('hold', 'התשובה מסתיימת בשאלה; ייתכן שנדרשת החלטתך.');
    }
    if (!hasWorkEvidence(s)) return result('hold', 'אין מספר שלב או ראיות ביצוע ברורות; לא מנחש שהשלב הסתיים.');
    return result(expected === cap ? 'done' : 'complete', 'דווח על ביצוע עבודה ללא מספר שלב.',
      { advanceTo: expected, confidence: 0.58 });
  }

  return Object.freeze({ clean, inferPlan, parseStage, inspectMessage, inspectProgress,
    hasExplicitAllDone, hasUnfinishedRequest, responseNeedsUser, responseProjectDone, hasWorkEvidence, remainingFromTurns, analyze });
});
