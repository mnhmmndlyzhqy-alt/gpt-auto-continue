/* V10 DOM adapter: all ChatGPT selector assumptions are isolated here.
   Missing UI evidence MUST NEVER lead to an automatic send. */
(() => {
 'use strict';
 if(window.GACDomAdapter) return;
  const isVisible = (el) => Boolean(el && el.isConnected && el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none');

  // ChatGPT has more than one message DOM layout. V3 only recognized
  // data-message-author-role and silently waited forever on newer layouts.
  function roleOfTurn(el) {
    if (!el) return null;
    // Recent ChatGPT variants expose the role on the outer turn container
    // (often <section data-turn="assistant">) rather than on the message body.
    for (const attribute of ['data-message-author-role', 'data-turn', 'data-role', 'data-message-author']) {
      const role = el.getAttribute(attribute);
      if (role === 'user' || role === 'assistant') return role;
    }
    for (const attribute of ['data-content-search-unit-key', 'data-chatgpt-search-unit-key']) {
      const key = el.getAttribute(attribute) || '';
      if (/:user$/i.test(key)) return 'user';
      if (/:assistant$/i.test(key)) return 'assistant';
    }
    return null;
  }

  const roleSelector = [
      '[data-message-author-role="user"]', '[data-message-author-role="assistant"]',
      '[data-turn="user"]', '[data-turn="assistant"]',
      '[data-role="user"]', '[data-role="assistant"]',
      '[data-message-author="user"]', '[data-message-author="assistant"]',
      '[data-content-search-unit-key$=":user"]', '[data-content-search-unit-key$=":assistant"]',
      '[data-chatgpt-search-unit-key$=":user"]', '[data-chatgpt-search-unit-key$=":assistant"]'
  ].join(',');
  const boundarySelector='[data-testid^="conversation-turn-"], [data-turn-id], article, section[data-turn]';
  let groups=new WeakMap();
  function allTurns() {
    const elements=[...document.querySelectorAll(roleSelector)].filter(el=>el.isConnected && roleOfTurn(el));
    const known=new Set(elements), wrappers=new Set();
    for(const el of elements){
      for(let parent=el.parentElement;parent;parent=parent.parentElement){
        if(known.has(parent) && roleOfTurn(parent)===roleOfTurn(el)) wrappers.add(parent);
      }
    }
    const leaves=elements.filter(el=>!wrappers.has(el));
    // Several message bodies can belong to one assistant turn (partial finals,
    // artifacts, streamed submessages). Preserve DOM order and join only within
    // an explicit turn boundary; never join across a user message.
    const records=[];
    for(const el of leaves){
      const role=roleOfTurn(el);
      const outer=el.closest(boundarySelector)||el;
      const previous=records.at(-1);
      if(previous && previous.outer===outer && previous.role===role){
        previous.parts.push(el);
      }else records.push({outer,role,parts:[el]});
    }
    groups=new WeakMap();
    return records.map(record=>{
      const representative=record.parts[0];
      groups.set(representative,record);
      return representative;
    });
  }

  function turnKey(el, kind, position) {
    if (!el) return '';
    const group=groups.get(el);
    const outer = group?.outer || el.closest(boundarySelector) || el;
    const key = outer.getAttribute('data-turn-id') ||
      (/^conversation-turn-/.test(outer.getAttribute('data-testid')||'') ? outer.getAttribute('data-testid') : '') ||
      el.getAttribute('data-message-id') ||
      el.getAttribute('data-content-search-unit-key') ||
      el.getAttribute('data-chatgpt-search-unit-key') ||
      el.getAttribute('data-chatgpt-search-message-ids') ||
      outer.getAttribute('data-turn-id') || outer.getAttribute('data-testid') ||
      el.id || outer.id;
    // Prefer stable ChatGPT DOM identifiers, falling back to ordered turns.
    return `${kind}:${key || `turn-${position}`}`;
  }

  function latestTurns() {
    const turns = allTurns();
    const lastAssistantIndex = turns.findLastIndex((el) => roleOfTurn(el) === 'assistant');
    const lastUserIndex = turns.findLastIndex((el) => roleOfTurn(el) === 'user');
    const lastAssistant = turns[lastAssistantIndex] || null;
    const lastUser = turns[lastUserIndex] || null;
    return {
      assistantEl: lastAssistant,
      assistantScope:groups.get(lastAssistant)?.outer||lastAssistant,
      userEl: lastUser,
      assistantKey: turnKey(lastAssistant, 'assistant', lastAssistantIndex),
      userKey: turnKey(lastUser, 'user', lastUserIndex),
      assistantIsLast: lastAssistantIndex > lastUserIndex && lastUserIndex >= 0,
      assistantIndex:lastAssistantIndex,userIndex:lastUserIndex,turns
    };
  }

  const stopSelectors = [
    '[data-testid="stop-button"]',
    '[data-testid="stop-generating-button"]',
    'button[aria-label="Stop generating"]',
    'button[aria-label="Stop streaming"]',
    'button[aria-label="עצור יצירה"]',
    'button[aria-label="הפסק יצירה"]',
    'button[aria-label="Stop"]',
    'button[title="Stop generating"]'
  ];

  function turnScope(el){return groups.get(el)?.outer||el;}

  function outputLinks(turn){
    return [...turnScope(turn).querySelectorAll('a[href]')].flatMap(link=>{
      if(!isVisible(link))return [];
      const href=link.href;
      const url=GACNightEngine.fileUrl(href);
      const sandbox=/^sandbox:\/mnt\/data\//i.test(href);
      const fileRoute=url && (url.hostname.endsWith('.oaiusercontent.com') ||
        /^\/backend-api\/[^?#]*(?:file|estuary|download)/i.test(url.pathname));
      if(!sandbox && !fileRoute && !(url && link.hasAttribute('download')))return [];
      let pathName;
      try {pathName=decodeURIComponent(url?.pathname||href.split(/[?#]/)[0]);}catch(_){}
      const label=link.textContent.trim().replace(/^(?:download|הורד(?:ה)?)(?:\s*:\s*|\s+)/i,'');
      const name=[link.getAttribute('download'),pathName,label,link.title].map(GACNightEngine.safeFileName).find(Boolean);
      return name?[{name,href,link}]:[];
    });
  }

  function latestOutput(turns,lastAssistantOnly=false,preferArchive=false){
    for(let i=turns.length-1;i>=0;i--){
      const turn=turns[i];
      if(roleOfTurn(turn)!=='assistant')continue;
      const files=outputLinks(turn);
      const file=(preferArchive&&files.findLast(item=>/\.(?:zip|7z|tar|gz)$/i.test(item.name)))||files.at(-1);
      if(file){
          const assistantKey=turnKey(turn,'assistant',i);
          const fingerprint=signature(stableAssistantText(turn).replace(/\s+/g,' ').trim());
          return {...file,fileKey:signature([assistantKey,file.name,fingerprint,file.href].join('\n'))};
      }
      if(lastAssistantOnly)return null;
    }
    return null;
  }

  const idleSelector = [
    'button[data-testid="send-button"]', 'button[data-testid="voice-mode-button"]',
    'button[data-testid="start-voice-button"]', 'button[data-testid="composer-submit-button"]',
    'button[data-testid="composer-voice-button"]', 'button[data-testid="voice-mode-entry-button"]',
    'button#composer-submit-button', 'button[aria-label="Send message"]',
    'button[aria-label="Send prompt"]', 'button[aria-label="שלח הודעה"]',
    'button[aria-label="Start voice mode"]', 'button[aria-label="Start voice chat"]',
    'button[aria-label="התחל שיחה קולית"]', 'button[aria-label="Start voice"]', 'button[aria-label="Voice mode"]',
    'button[aria-label="Use voice mode"]', 'button[aria-label="הפעל מצב קולי"]'
  ].join(',');
  const finalSelector = ['copy','good-response','bad-response','regenerate','read-aloud','share','more'].map(x=>
    'button[data-testid="'+x+'-turn-action-button"]').join(',');
  const visibleIndicator='[data-testid="streaming-indicator"], [data-testid="thinking-indicator"], [data-testid="generating-indicator"]';
  function generationState(turns = null) {
    const t=turns||latestTurns();
    const composer=getComposer(),form=composer?.closest?.('form')||null;
    const inConversation=el=>Boolean(el.closest?.(roleSelector+','+boundarySelector));
    const main=composer?.closest?.('main');
    const composerControl=el=>!inConversation(el) && (form?.contains(el) ||
      (main && el.closest?.('main')===main) || el.matches?.('[data-testid="stop-button"], [data-testid="stop-generating-button"], #composer-submit-button'));
    const candidates=new Set(stopSelectors.flatMap(selector=>[...document.querySelectorAll(selector)]));
    if(form)for(const btn of form.querySelectorAll('button'))if(isStopButton(btn))candidates.add(btn);
    for(const button of candidates){
      if(isVisible(button)&&!inConversation(button)&&(composerControl(button)||isStopButton(button)))
        return {active:true,reason:'composer-stop',finalActions:false,idleComposer:false};
    }
    const idleComposer=Boolean(composer && [...document.querySelectorAll(idleSelector)].some(btn=>
      isVisible(btn)&&!isStopButton(btn)&&(composerControl(btn)||!inConversation(btn))));
    const assistant=t.assistantIsLast?t.assistantEl:null;
    const scope=(assistant&&groups.get(assistant)?.outer)||assistant;
    if(!assistant||!scope)return {active:false,reason:'no-current-assistant',finalActions:false,idleComposer};
    const visibleWithin=selector=>Boolean((scope.matches?.(selector)&&isVisible(scope))||
      [...scope.querySelectorAll(selector)].some(isVisible));
    // A visible live indicator is stronger than any final-actions signal.
    if(visibleWithin(visibleIndicator))return {active:true,reason:'explicit-stream',finalActions:false,idleComposer};
    const finalActions=Boolean(composer && [...scope.querySelectorAll('button')].some(btn=>{
      if(!isVisible(btn)||btn.disabled||btn.getAttribute('aria-disabled')==='true')return false;
      if(btn.matches(finalSelector))return true;
      if(btn.closest('pre, code, .markdown, [data-message-content]'))return false;
      const label=String(btn.getAttribute('aria-label')||btn.getAttribute('title')||'').trim();
      return /^(?:Copy response|Copy answer|Good response|Bad response|Regenerate response|Read aloud|Copy|Try again|העתקת תשובה|העתק תשובה|העתקה|העתק|הקראה|תשובה טובה|תשובה גרועה)$/i.test(label);
    }));
    const streaming=visibleWithin('[data-is-streaming="true"], [data-streaming="true"], .result-streaming');
    if(streaming){
      // React can leave streaming attributes/classes on a completed turn.
      // Override ONLY when final controls AND an idle composer agree, and the
      // completion engine will require a longer quiet window for this case.
      if(finalActions && idleComposer)return {active:false,reason:'stale-stream-final-idle',finalActions,idleComposer};
      return {active:true,reason:'streaming-attribute',finalActions,idleComposer};
    }
    return {active:false,reason:finalActions?'final-actions':idleComposer?'idle-composer':'no-stream-signal',finalActions,idleComposer};
  }
  function isGenerating(turns = null) {return generationState(turns).active;}

  function getComposer() {
    const selectors = [
      '[data-composer-input] [contenteditable="true"]',
      'form[data-chatgpt-composer] .ProseMirror[contenteditable="true"]',
      '#prompt-textarea', 'textarea[name="prompt-textarea"]',
      'textarea#mobile-composer-prompt',
      '[data-testid="composer-input"] [contenteditable="true"]',
      'form [data-lexical-editor="true"][contenteditable="true"]',
      'form .ProseMirror[contenteditable="true"]',
      '.ProseMirror[contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]'
    ];
    for (const selector of selectors) {
      for (const editor of document.querySelectorAll(selector)) {
        if (!isVisible(editor) || !(editor.matches('textarea, input') || editor.isContentEditable)) continue;
        // An editor opened to edit an older message is NOT the composer.
        if (editor.closest('[data-message-author-role], [data-testid^="conversation-turn-"], [data-content-search-unit-key], [data-chatgpt-search-unit-key]')) continue;
        return editor;
      }
    }
    return null;
  }

  function readComposer(editor) {
    if (!editor) return '';
    return ('value' in editor ? editor.value : editor.innerText || editor.textContent || '').trim();
  }

  function isStopButton(btn) {
    if (!btn) return false;
    if (btn.matches('[data-testid="stop-button"], [data-testid="stop-generating-button"]')) return true;
    const label = [btn.getAttribute('aria-label'), btn.getAttribute('title'), btn.textContent]
      .filter(Boolean).join(' ').trim();
    return /(?:^|\s)(?:stop(?:\s+generating|\s+streaming)?|עצור(?:\s+יצירה)?|הפסק(?:\s+יצירה)?)(?:\s|$)/i.test(label);
  }

  function getSendButton() {
    const selectors = [
      'button[data-testid="send-button"]', 'button#composer-submit-button',
      'button[aria-label="Send message"]', 'button[aria-label="Send Message"]',
      'button[aria-label="Send prompt"]', 'button[aria-label="שלח הודעה"]',
      'button[aria-label="שליחה"]', 'button[aria-label="Send"]',
      'button[title="Send message"]', 'button.composer-submit-btn',
      'button[type="submit"]'
    ];
    const editor = getComposer();
    const form = editor?.closest('form');
    // Restrict a generic submit button to the same composer form.
    for (const selector of selectors) {
      if (selector === 'button[type="submit"]' && !form) continue;
      const scope = form || document;
      const btn = [...scope.querySelectorAll(selector)].find((b) => isVisible(b) && !isStopButton(b));
      if (btn) return btn;
      if (selector !== 'button[type="submit"]' && form) {
        const globalMatch = [...document.querySelectorAll(selector)].find((b) => isVisible(b) && !isStopButton(b));
        if (globalMatch) return globalMatch;
      }
    }
    return null;
  }

  function getText(el) {
    if(!el)return '';
    const group=groups.get(el);
    const text=node=>node?.innerText || node?.textContent || '';
    if(group?.role==='user'){
      const body=el.querySelector('[data-testid="user-message"], [data-user-message-bubble], .whitespace-pre-wrap');
      return text(body||el);
    }
    return group?.parts.length>1?group.parts.map(text).join('\n'):text(el);
  }

  // Conservative proof of a rekey: the previous handled assistant/user still
  // appear in order, and exactly ONE user turn follows them. No same-text
  // guessing in a truncated background transcript.
  function rekeyProof(job,t=latestTurns()){
    if(!job?.lastHandledKey||!job?.lastHandledUserKey||!t.userKey)return null;
    const turns=t.turns||allTurns();
    const prevIndex=turns.findLastIndex((el,i)=>roleOfTurn(el)==='user'&&turnKey(el,'user',i)===job.lastHandledUserKey);
    const assistantIndex=turns.findLastIndex((el,i)=>i<t.userIndex&&roleOfTurn(el)==='assistant'&&turnKey(el,'assistant',i)===job.lastHandledKey);
    if(prevIndex<0||assistantIndex<=prevIndex||t.userIndex<=assistantIndex)return null;
    if(turns.slice(prevIndex+1,t.userIndex+1).filter(el=>roleOfTurn(el)==='user').length!==1)return null;
    if(turns.some((el,i)=>roleOfTurn(el)==='user'&&turnKey(el,'user',i)===job.expectedUserKey))return null;
    return {previousHandledKey:job.lastHandledKey,previousHandledUserKey:job.lastHandledUserKey,
      nextUserAfterHandled:true};
  }

  function signature(text) {
    // Full-response signature: the original first+last sampling could miss
    // a changed middle paragraph after a report was marked complete.
    let h = 2166136261, h2 = 0x9e3779b9;
    for (let i = 0; i < text.length; i++) {
      const code=text.charCodeAt(i);
      h = Math.imul(h ^ code, 16777619);
      h2 = Math.imul(h2 ^ (code + (i & 255)), 2246822519);
    }
    return `${text.length}:${h >>> 0}:${h2 >>> 0}`;
  }

  function assistantTextData(el,omitQuotes=false){
    if(!el)return {text:'',identity:''};
    const group=groups.get(el);
    const parts=group?.parts||[el];
    const result=[];
    const prose=[];
    const textOf=node=>{
      let text=node.innerText||node.textContent||'';
      if(omitQuotes){
        for(const excluded of node.querySelectorAll('pre, blockquote')){
          const example=(excluded.innerText||excluded.textContent||'').trim();
          if(example)text=text.replaceAll(example,'');
        }
      }
      return text;
    };
    for(const part of parts){
      // Prefer actual answer bodies, not live tool timers, button captions or
      // elapsed-time labels in the surrounding conversation card.
      const selector='.markdown, [data-message-content], [data-testid="assistant-message-content"], .prose';
      const bodies=part.matches(selector)?[part]:[...part.querySelectorAll(selector)].filter(node=>
        !node.parentElement?.closest(selector));
      if(bodies.length){
        const text=bodies.map(textOf);
        result.push(...text);
        prose.push(...text);
        // Keep file-only cards and download links outside markdown in the
        // identity, without hashing changing progress or tooltip labels.
        for(const link of part.querySelectorAll('a[download],a[href^="sandbox:"],a[href*="/backend-api/files/"], [data-testid="file-attachment"]')){
          if(!bodies.some(body=>body.contains(link)))result.push(link.innerText||link.textContent||link.getAttribute('download')||'');
        }
      }else{
        const raw=textOf(part);
        result.push(raw.split(/\r?\n/).filter(line=>!/^\s*(?:Thought for|Thinking for|Worked for|Reasoned for|חשב במשך|חשיבה במשך|עבד במשך)\s+[\d:.,]+(?:\s*(?:s|m|seconds?|minutes?|שניות|דקות))?\s*$/i.test(line)).join('\n'));
      }
    }
    const text=result.join('\n').trim();
    return {text,identity:prose.join('\n').trim()||text};
  }
  function stableAssistantText(el,omitQuotes=false){return assistantTextData(el,omitQuotes).text;}
  function snapshot(t=latestTurns()) {
    const {text,identity}=assistantTextData(t.assistantEl);
    const generation=generationState(t);
    return {
      key: t.assistantKey,
      latestUserKey: t.userKey,
      assistantIsLast: t.assistantIsLast,
      isGenerating: generation.active, generationReason:generation.reason, finalActions:generation.finalActions,
      idleComposer:generation.idleComposer,
      fingerprint: t.assistantKey && identity ? signature(identity.replace(/\s+/g,' ').trim()) : '',
      text
    };
  }
  function isDialogOpen() {
    return [...document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]')].some(isVisible);
  }

  const warningPattern=/(?:unusual (?:activity|traffic)|suspicious activity|too many (?:requests|messages)|rate limit|usage limit|message limit|(?:reached|hit|exceeded) (?:your |the )?(?:usage |message |rate |daily )?limit|out of messages|temporarily (?:blocked|restricted|unavailable)|access (?:denied|restricted)|verify (?:that )?you(?: are|\u0027re) human|something went wrong|network error|try again later|פעילות חריגה|יותר מדי בקשות|מגבלת (?:ה)?(?:שימוש|הודעות)|גישה חסומה|נסה שוב מאוחר יותר)/i;
  function platformIssue(){
    let chatFull=null;
    let transient=null;
    for(const el of document.querySelectorAll('[role="alert"], [data-testid*="error"], [data-testid*="warning"], [data-testid*="rate-limit"], [data-testid*="conversation-limit"], [data-sonner-toast], [role="dialog"]')){
      if(!isVisible(el))continue;
      if(el.closest('.markdown, .prose, [data-message-author-role="user"]'))continue;
      const text=String(el.textContent||'').slice(0,4000);
      const full=typeof GACNightEngine!=='undefined' && GACNightEngine.isChatFull(text);
      if(full)chatFull={kind:'chat-full',text};
      if(typeof GACRunEngine!=='undefined'){
        if(GACRunEngine.isRestricted(text))return {kind:'platform-warning',text};
        if(GACRunEngine.isTransient(text)){
          transient={kind:'transient',text};
          continue;
        }
      }
      if(warningPattern.test(text) || (!full && typeof GACNightEngine!=='undefined' &&
          GACNightEngine.detectBlockingBanner(text)))return {kind:'platform-warning',text};
    }
    return chatFull||transient;
  }
  function platformWarning(){return Boolean(platformIssue());}
  function lastAssistantShowsUsageError(text) {
    const s = text.slice(-600).toLowerCase();
    return /you(?:'|’)ve (?:hit|reached) (?:your |the )?(?:usage |message |rate )?limit|you are out of messages|rate limit exceeded|unusual activity (?:has been |was )?detected|unusual activity from your device|too many requests|you have reached the maximum number|something went wrong\. please try again|הגעת למגבלת (?:ה)?שימוש|חרגת ממגבלת (?:ה)?הודעות|נסה שוב מאוחר יותר/.test(s);
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

 window.GACDomAdapter = Object.freeze({isVisible, roleOfTurn, allTurns, turnKey, turnScope, outputLinks, latestOutput, latestTurns, isGenerating, generationState, rekeyProof, getComposer, readComposer, isStopButton, getSendButton, getText, signature, stableAssistantText, snapshot, isDialogOpen, lastAssistantShowsUsageError, platformIssue, platformWarning, wait });
})();
