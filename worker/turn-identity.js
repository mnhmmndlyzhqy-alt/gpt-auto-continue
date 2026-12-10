/* Only a short digest of the initial user turn is persisted. Re-rendered DOM
   keys may change; the text, chat URL and user-visible key checks must agree. */
(() => {
  'use strict';
  function fingerprint(input) {
    const normalized=String(input||'').normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g,'')
      .replace(/\s+/g,' ').trim();
    if(!normalized)return null;
    let value=2166136261;
    for(let i=0;i<normalized.length;i++){
      value=Math.imul(value^normalized.charCodeAt(i),16777619)>>>0;
    }
    return normalized.length.toString(36)+':'+value.toString(16).padStart(8,'0');
  }
  globalThis.GACTurnIdentity=Object.freeze({fingerprint});
})();
