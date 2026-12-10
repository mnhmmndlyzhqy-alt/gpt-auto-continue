/* V10 composer transport: one click, verification, never retry uncertain sends. */
(() => {
 'use strict';
 window.GACComposerTransport = function ({sendCommand, isCorrectChat, isGenerating, isDialogOpen,
     latestTurns, roleOfTurn, turnKey, snapshot, getComposer, getSendButton, readComposer, getText, wait}) {
   let lastClickAt = 0;
   // Same-stage duplicate prevention is transaction/token based in the worker.
   // Do not silently override a 3-second setting with a 4-second click throttle.
   const MINIMUM_SEND_INTERVAL = 800;
  async function fillEditor(editor, message) {
    if (readComposer(editor)) throw new Error('שדה ההקלדה אינו ריק. לא נוגעים בטקסט שכתבת.');
    editor.focus();
    if ('value' in editor) {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value') ||
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      descriptor.set.call(editor, message);
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: message }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
      const success = document.execCommand('insertText', false, message);
      if (!success && readComposer(editor) !== message) throw new Error('הדפדפן לא אישר כתיבה בשדה ההודעה.');
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: message }));
    }
    if (readComposer(editor) !== message) throw new Error('טקסט ההודעה לא הוקלד כראוי.');
  }

  // Remove only a draft this transport wrote, and only BEFORE any click.
  // Never clear a user-edited draft or a message whose send outcome is unknown.
  function clearUnsentExtensionDraft(editor, message) {
    if (!editor || editor.isConnected === false || getComposer() !== editor || readComposer(editor) !== message) return false;
    if ('value' in editor) {
      const owner = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(owner, 'value');
      if (!descriptor?.set) return false;
      descriptor.set.call(editor, '');
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand('delete', false)) return false;
    }
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward', data: null }));
    editor.dispatchEvent(new Event('change', { bubbles: true }));
    return readComposer(editor) === '';
  }

  async function sendSingleContinue(currentJob, token, message = 'המשך') {
    let ownedEditor = null;
    let fillAttempted = false;
    let clickAttempted = false;
    try {
      if (window.GACDomAdapter?.platformWarning?.()) throw new Error('אזהרת מערכת ב-ChatGPT; לא נשלחה הודעה.');
      if (!isCorrectChat(currentJob)) throw new Error('השיחה הפעילה השתנתה; ההודעה לא נשלחה.');
      if (window.__GPT_AUTO_CONTINUE_MOBILE__ && document.visibilityState !== 'visible') {
        throw new Error('הדפדפן פועל ברקע. פתח את השיחה על המסך לפני שליחה.');
      }
      if (Date.now() - lastClickAt < MINIMUM_SEND_INTERVAL) throw new Error('נחסמה שליחה סמוכה מדי לשליחה קודמת.');
      if (currentJob.queuedFromKey !== latestTurns().assistantKey ||
          (currentJob.queuedFingerprint && snapshot().fingerprint !== currentJob.queuedFingerprint)) {
        throw new Error('תוכן התשובה השתנה מאז תזמון ההמשך. אין שליחה אוטומטית.');
      }
      if (isGenerating()) throw new Error('ChatGPT עדיין מייצר תשובה. לא שלחתי דבר.');
      if (isDialogOpen()) throw new Error('חלון אישור פתוח על המסך. לא נשלחה הודעה.');
      const before = latestTurns();
      if (before.userKey !== (currentJob.scheduledUserKey || '')) {
        throw new Error('הופיעה הודעה ידנית מאז סיום השלב. לא נשלחה הודעה.');
      }
      const editor = getComposer();
      if (!editor) throw new Error('לא נמצא שדה הודעה בשיחת ChatGPT.');
      if (readComposer(editor)) throw new Error('שדה ההודעה לא ריק. השארתי את הטקסט שלך ללא שינוי.');
      ownedEditor = editor;
      fillAttempted = true;
      await fillEditor(editor, message);
      let sendButton = null;
      for (let i = 0; i < 12; i++) {
        const button = getSendButton();
        if (button && !button.disabled && button.getAttribute('aria-disabled') !== 'true') {
          sendButton = button;
          break;
        }
        await wait(180);
      }
      if (!sendButton) throw new Error('כפתור השליחה אינו זמין. ייתכן שמבנה ChatGPT השתנה.');

      // Recheck after the asynchronous editor preparation, in case of pause.
      const latest = await sendCommand('GET_JOB');
      if (!latest.ok || latest.job?.status !== 'sending' || latest.job.token !== token) {
        throw new Error('השליחה בוטלה לפני הלחיצה.');
      }
      if (!isCorrectChat(currentJob) || isGenerating() || latestTurns().userKey !== before.userKey) {
        throw new Error('מצב השיחה השתנה לפני השליחה. לא לחצתי על שלח.');
      }
      if (readComposer(editor) !== message) throw new Error('תוכן שדה ההודעה השתנה; לא נשלחה הודעה.');
      if (currentJob.queuedFromKey !== latestTurns().assistantKey ||
          (currentJob.queuedFingerprint && snapshot().fingerprint !== currentJob.queuedFingerprint) || isDialogOpen()) {
        throw new Error('התגובה או מצב הממשק השתנו לפני השליחה.');
      }
      if(window.GACDomAdapter?.platformWarning?.())throw new Error('אזהרת מערכת ב-ChatGPT; לא נשלחה הודעה.');
      lastClickAt = Date.now();
      // Once click was attempted, its outcome is NEVER assumed to be unsent.
      clickAttempted = true;
      sendButton.click();

      // Fail closed: NEVER click again if the first send cannot be confirmed.
      for (let i = 0; i < 40; i++) {
        const t = latestTurns();
        if (t.userKey && t.userKey !== before.userKey) {
          const previous=t.turns.findIndex((turn,index)=>roleOfTurn(turn)==='user' && turnKey(turn,'user',index)===before.userKey);
          const receiptAt=previous<0?t.userIndex:t.turns.findIndex((turn,index)=>index>previous && roleOfTurn(turn)==='user');
          const receipt=t.turns[receiptAt];
          const body=receipt?.querySelector('[data-testid="user-message"], [data-user-message-bubble], .whitespace-pre-wrap');
          if(receipt && getText(body||receipt).trim()===message)return turnKey(receipt,'user',receiptAt);
        }
        await wait(225);
      }
      throw new Error('הייתה לחיצה אחת על שלח, אבל לא ניתן לאמת שההודעה התקבלה. בדוק את השיחה; לא אנסה שוב אוטומטית.');
    } catch (err) {
      if (fillAttempted && !clickAttempted && ownedEditor) {
        let cleared = false;
        try { cleared = isCorrectChat(currentJob) && clearUnsentExtensionDraft(ownedEditor, message); } catch (_) {}
        // Don't mutate a changed/non-owned draft. The caller records the failure.
        if (cleared) err.message += ' טיוטת התוסף הוסרה בבטחה לפני לחיצה על שלח.';
      }
      if(!clickAttempted && isCorrectChat(currentJob) &&
         (latestTurns().userKey!==currentJob.scheduledUserKey || isGenerating() ||
          Boolean(currentJob.queuedGoal && snapshot().fingerprint!==currentJob.queuedFingerprint) ||
          window.GACDomAdapter?.platformIssue?.()?.kind==='chat-full' ||
          Boolean(readComposer(getComposer())) || isDialogOpen()))err.gacNotClicked=true;
      throw err;
    }
  }

   return Object.freeze({fillEditor, sendSingleContinue, clearUnsentExtensionDraft,
     lastSendAt:()=>lastClickAt});
 };
})();
