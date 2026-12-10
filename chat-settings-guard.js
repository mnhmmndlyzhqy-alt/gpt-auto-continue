/* V9: cautious Chat / Extra High guard for automated new-chat handoff.
   The web UI can vary by rollout; only confirm what is visibly proven.
   No force-switch to unavailable thinking levels or account settings. */
(function(root) {
  'use strict';
  const norm = s => String(s || '').replace(/[\u200e\u200f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = el => !!(el && el.isConnected && el.getClientRects().length &&
    getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none');
  const text = el => norm(el?.getAttribute('aria-label') || el?.getAttribute('title') || el?.innerText || el?.textContent || '');
  const exact = (s, options) => options.includes(norm(s));
  const extra = s => /(?:^|\b)extra\s*[\-–]?\s*high(?:\b|$)/i.test(s) || /חשיבה\s*מקסימלית|חשיבה\s*גבוהה\s*במיוחד/i.test(s);
  const work = s => exact(s, ['work', 'מצב עבודה', 'עבודה', 'work mode', 'מצב work']);
  const chat = s => exact(s, ['chat', 'צ׳אט', 'צ\'אט', 'chat mode', 'מצב צ׳אט', 'מצב צ\'אט']);
  const effort = s => exact(s, ['instant','medium','high','fast','חשיבה גבוהה','חשיבה בינונית', 'מיידי']) || extra(s);
  const selected = el => ['true','page'].includes(el?.getAttribute('aria-pressed')) ||
    ['true','page'].includes(el?.getAttribute('aria-selected')) ||
    el?.getAttribute('aria-checked') === 'true' ||
    ['active','checked','selected'].includes(el?.getAttribute('data-state')) ||
    el?.getAttribute('data-selected') === 'true';
  function composer() {
    return [...document.querySelectorAll('#prompt-textarea,textarea[name="prompt-textarea"],form [contenteditable="true"],form .ProseMirror')]
      .find(visible) || null;
  }
  function controls() {
    const editor = composer();
    const form = editor?.closest('form');
    const cands = new Set();
    const select = 'button,[role="tab"],[role="menuitem"],[role="menuitemradio"],[role="option"],[role="radio"],select';
    const scopes = [form, ...document.querySelectorAll('[role="menu"],[role="listbox"],[role="dialog"],header,[role="tablist"],[data-testid*="mode-switch"],[data-testid*="model-switch"],[data-radix-menu-content]')];
    for (const scope of scopes) {
      if (!scope) continue;
      scope.querySelectorAll(select).forEach(x => cands.add(x));
    }
    // ChatGPT may render the model button next to but outside the form.
    document.querySelectorAll('button[data-testid*="model"],button[data-testid*="thinking"],button[data-testid*="mode"],button[aria-haspopup="menu"]')
      .forEach(x => cands.add(x));
    return [...cands].filter(x => visible(x) &&
      !x.closest('[data-message-author-role],[data-turn="user"],[data-turn="assistant"],[data-testid^="conversation-turn-"]') &&
      text(x).length <= 140);
  }
  function isMenu(el) { return !!el.closest('[role="menu"],[role="listbox"],[data-radix-menu-content]') ||
      ['menuitem','menuitemradio','option','radio'].includes(el.getAttribute('role')); }
  function check() {
    const all = controls();
    const chatOptions = all.filter(e => chat(text(e)));
    const workOptions = all.filter(e => work(text(e)));
    const explicitWork = workOptions.find(selected) || all.find(e=>/\bwork\b/i.test(text(e)) &&
      (e.getAttribute('data-mode') === 'work' || e.getAttribute('data-active') === 'true'));
    const explicitChat = chatOptions.find(selected) || all.find(e=>e.getAttribute('data-mode') === 'chat' && selected(e));
    const effortOptions = all.filter(e => extra(text(e)));
    // An active selector label outside a menu, or a selected menu option,
    // provides strong evidence. A merely visible unselected menu option does not.
    const chosenExtra = effortOptions.find(e => !isMenu(e) &&
      (e.closest('form') || e.closest('header') || e.matches('[data-testid*="model"],[data-testid*="thinking"]'))) ||
      effortOptions.find(e=>selected(e));
    const effortSelected = !!chosenExtra;
    const mode = explicitWork ? 'work' : explicitChat ? 'chat' : effortSelected ? 'chat-inferred' : 'unknown';
    const ready = mode !== 'work' && mode !== 'unknown' && effortSelected;
    return {
      ready, mode, effort:effortSelected ? 'extra-high' : 'unverified',
      evidence: ready ? 'Extra High selected; no active Work mode' : explicitWork ? 'Work mode active' : 'Extra High not verified',
      canChooseChat: chatOptions.some(x=>!x.disabled),
      canChooseExtra: effortOptions.some(x=>!x.disabled && x.getAttribute('aria-disabled')!=='true'),
      visibleLabels:all.map(text).filter(s=>extra(s)||chat(s)||work(s)||effort(s)).slice(0,16)
    };
  }
  function attempt() {
    const s = check();
    if (s.ready) return {status:'ready',...s};
    const all = controls();
    if (s.mode === 'work') {
      const choice = all.find(e=>chat(text(e)) && !e.disabled && e.getAttribute('aria-disabled')!=='true');
      if (choice) {choice.click();return {status:'clicked-chat',...s};}
      const button = all.find(e=>work(text(e)) && !isMenu(e) && e.getAttribute('aria-haspopup'));
      if (button) {button.click();return {status:'opened-mode-menu',...s};}
      return {status:'no-chat-option',...s};
    }
    const choice = all.find(e=>extra(text(e)) && isMenu(e) && !e.disabled && e.getAttribute('aria-disabled')!=='true');
    if (choice) {choice.click();return {status:'clicked-extra-high',...s};}
    // Prefer an existing thinking-effort button in the composer or model picker.
    const active = all.find(e=>effort(text(e)) && !extra(text(e)) && !isMenu(e) &&
      (e.closest('form') || e.getAttribute('data-testid')?.includes('model') || e.getAttribute('data-testid')?.includes('thinking')));
    if (active) {active.click();return {status:'opened-effort-menu',...s};}
    const menu = all.find(e=>e.getAttribute('aria-haspopup') &&
      /model|thinking|reasoning|חשיבה|gpt/i.test(`${text(e)} ${e.getAttribute('data-testid')||''}`));
    if (menu) {menu.click();return {status:'opened-model-menu',...s};}
    return {status:'no-effort-control',...s};
  }
  async function ensure(timeoutMs=30000) {
    const deadline=Date.now()+timeoutMs;
    let previousAction='',repeats=0,last;
    while(Date.now()<deadline) {
      last=attempt();
      if(last.ready) return {ok:true,...last};
      if(previousAction===last.status) repeats++; else repeats=0;
      previousAction=last.status;
      // If no safe control is available, do not click arbitrary controls.
      if((last.status==='no-chat-option'||last.status==='no-effort-control') && repeats>=7) break;
      await wait(last.status.startsWith('clicked') ? 700 : 900);
    }
    last = check();
    return {ok:false,...last,reason: last.mode==='work'
      ? 'השיחה החדשה נמצאת במצב Work ולא ניתן היה לאשר מעבר ל-Chat.'
      : 'לא ניתן היה לאמת בחירה של Extra High בממשק ChatGPT החדש. ייתכן שהאפשרות אינה זמינה או שהממשק השתנה.'};
  }
  root.GACChatSettings = Object.freeze({check,attempt,ensure});
})(typeof globalThis !== 'undefined' ? globalThis : this);
