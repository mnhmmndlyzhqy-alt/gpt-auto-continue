/* Scheduled ZIP handoffs and recovery from a conversation-length limit. */
(() => {
  'use strict';
  if (window.__GAC_OVERNIGHT_V7__) return;
  window.__GAC_OVERNIGHT_V7__ = true;
  const core = window.__GAC_V7_CORE__;
  if (!core) return;
  let job = null;
  let ownTabId = null;
  let busy = false;
  let lastStableSignature = '';
  let stableSince = Date.now();
  let localUploadToken = null;
  let lastHeartbeat = 0;
  let lastHeartbeatSignature = null;
  let refreshSerial=0;
  let backupBusy=false;
  let backupSeen=null;
  let lastSitePoll=0;
  let folderBusy=false;
  const KEEP_QUIET_MS = 6500;
  const wait = core.wait;
  const send = async (command, data = {}) => {
    try { return await chrome.runtime.sendMessage({command, ...data,
      ...(command==='GET_JOB'?{}:{jobId:data.jobId||job?.id||undefined})}); }
    catch(e) { return {ok:false,error:e.message || String(e)}; }
  };
  const pause = (reason) => send('PAUSE',{reason});
  const sourceStates=['watching','scheduled','checkpoint_scheduled','awaiting_checkpoint'];
  const inactiveStates=['paused','done','error','stopped'];
  function localJob(next){
    if(next?.chatUrl===core.normalizedUrl())return next;
    if(next && ['handoff_navigating','handoff_uploading'].includes(next.status) &&
       GACNightEngine.isNewChatUrl(location.href,next.checkpoint?.newChatBase))return next;
    return null;
  }

  function conversationContext(turns){
    const bounded=(el,limit)=>{
      const text=(core.roleOfTurn(el)==='assistant'?GACDomAdapter.stableAssistantText(el):String(el.textContent||'')).trim();
      return text.length<=limit?text:`${text.slice(0,Math.floor(limit/2))}\n[… קטע הושמט …]\n${text.slice(-Math.floor(limit/2))}`;
    };
    const recent=turns.slice(-6);
    const first=turns.find(el=>core.roleOfTurn(el)==='user');
    const earlier=first&&!recent.includes(first)?[`[בקשת המשתמש הראשונה שנטענה]\n${bounded(first,1000)}`]:[];
    return [...earlier,...recent.map(el=>`[${core.roleOfTurn(el)==='user'?'משתמש':'ChatGPT'}]\n${bounded(el,840)}`)].join('\n\n');
  }
  const zipLinkFrom = (assistantEl) => {
    if (!assistantEl) return null;
    const entries = [...assistantEl.querySelectorAll('a[href]')];
    for (const a of entries.reverse()) {
      const name = (a.getAttribute('download') || a.textContent || a.getAttribute('title') || '').trim();
      const href = a.href || '';
      const decoded = (()=>{try {return decodeURIComponent(href);}catch(_){return href;}})();
      const byText = name.match(/[\w.\-\u0590-\u05FF ()]+\.zip\b/i);
      const byUrl = decoded.match(/([^/?#]+\.zip)(?:[?#]|$)/i);
      const filename = GACNightEngine.safeZipName(byText?.[0] || byUrl?.[1]);
      if (filename) return {name:filename,href};
    }
    return null;
  };
  const stateReady = (s) => s?.assistantIsLast && s.key && !s.isGenerating && !core.isDialogOpen() && core.getComposer();
  function stable(s, minMs=KEEP_QUIET_MS) {
    const id=(s?.key||'')+'|'+(s?.fingerprint||'')+'|'+Boolean(s?.isGenerating);
    if (id!==lastStableSignature) {lastStableSignature=id;stableSince=Date.now();return false;}
    return Date.now()-stableSince>=minMs;
  }
  const b64ToBytes = (b64) => {
    const binary=atob(b64);
    const bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
    return bytes;
  };
  async function backUpOutput(confirmed){
    if(backupBusy || !job || job.chatUrl!==core.normalizedUrl())return;
    const current=job;
    backupBusy=true;
    try {
      if(current.pendingBackup?.sourceChatUrl===current.chatUrl){
        await send('SAVE_OUTPUT_BACKUP',{jobId:current.id,id:current.pendingBackup.id});
        return;
      }
      if(current.autoBackups===false || !['watching','scheduled','checkpoint_scheduled','done'].includes(current.status) ||
          GACDomAdapter.platformWarning())return;
      const turns=core.latestTurns();
      const snap=core.snapshot(turns);
      if(!snap.assistantIsLast || snap.isGenerating)return;
      if(current.run && /^\s*\[\[GAC_(?:FOLDER|FILE):/m.test(snap.text))return;
      const file=GACDomAdapter.latestOutput(turns.turns,true,Boolean(current.run));
      if(!file || current.backupAttemptKeys?.includes(file.fileKey))return;
      const stableFromCore=confirmed?.key===snap.key && confirmed?.fingerprint===snap.fingerprint;
      if(!stableFromCore){
        if(backupSeen?.fileKey!==file.fileKey || backupSeen.jobId!==current.id){
          backupSeen={jobId:current.id,fileKey:file.fileKey,at:Date.now()};
          return;
        }
        if(Date.now()-backupSeen.at<GACCompletionState.quietMs(current.mode,snap))return;
      }
      const prepared=await send('RESERVE_OUTPUT_BACKUP',{jobId:current.id,file:{name:file.name,href:file.href,fileKey:file.fileKey}});
      if(!prepared?.ok||!prepared.ready)return;
      if(prepared.clickDownload && file.link.isConnected && file.link.href===file.href && current.chatUrl===core.normalizedUrl())
        file.link.click();
      await send('SAVE_OUTPUT_BACKUP',{jobId:current.id,id:prepared.job.pendingBackup.id});
    } finally {backupBusy=false;}
  }
  const collectBackup=confirmed=>void backUpOutput(confirmed).catch(error=>console.warn('[GAC] backup',error));
  window.__GAC_BACK_UP_OUTPUT__=collectBackup;
  async function organizeFolder(){
    if(folderBusy || !job?.run || !job.folderTask?.files.some(file=>file.status==='waiting'||file.status==='queued') ||
       job.chatUrl!==core.normalizedUrl())return;
    folderBusy=true;
    try{
      const current=job;
      const result=await send('OUTPUT_FOLDER_TICK');
      if(!result?.click || current.chatUrl!==core.normalizedUrl())return;
      const turns=core.latestTurns();
      const source=turns.turns.find((turn,index)=>core.roleOfTurn(turn)==='assistant' &&
        GACDomAdapter.turnKey(turn,'assistant',index)===current.folderTask.key);
      const link=source&&GACDomAdapter.outputLinks(source).find(item=>item.name===result.click.name && item.href===result.click.href);
      if(link?.link.isConnected)link.link.click();
    }finally{folderBusy=false;}
  }
  async function getStoredFile(token) {
    const resp=await send('VAULT_INFO');
    if(!resp.ok || !resp.meta || resp.meta.status!=='complete') throw Error(resp.error||'הקובץ לא נמצא בשלמותו.');
    const meta=resp.meta;
    if(!GACNightEngine.safeFileName(meta.name)) throw Error('שם קובץ הגיבוי אינו תקין.');
    if(!Number.isInteger(meta.size)||meta.size<1||meta.size>GACNightEngine.MAX_ARCHIVE_BYTES) throw Error('קובץ הגיבוי גדול מדי או אינו תקין.');
    const blocks=[];
    let total=0;
    for(let i=0;i<meta.count;i++) {
      const r=await send('VAULT_READ',{token,index:i});
      if(!r.ok || typeof r.data!=='string') throw Error(r.error||`לא הצלחתי לקרוא חלק ${i+1} מהקובץ.`);
      const block=b64ToBytes(r.data);
      total+=block.byteLength;
      if(total>meta.size) throw Error('קובץ הגיבוי גדול יותר מהגודל המדווח.');
      blocks.push(block);
      if(i%25===0) await wait(20); // yield without losing state
    }
    if(total!==meta.size) throw Error('קובץ הגיבוי חסר חלקים.');
    return new File(blocks,meta.name,{type:meta.type||(/\.zip$/i.test(meta.name)?'application/zip':'application/octet-stream'),lastModified:Date.now()});
  }
  function getFileInput(file) {
    const els=[...document.querySelectorAll('input[type="file"]')].filter(el=>!el.disabled);
    const accepts=el=>!el.accept || el.accept.toLowerCase().split(',').some(raw=>{
      const type=raw.trim();
      return type==='*/*'||(type.startsWith('.')&&file.name.toLowerCase().endsWith(type))||
        type===file.type||(type.endsWith('/*')&&file.type.startsWith(type.slice(0,-1)));
    });
    return els.find(accepts)||null;
  }
  async function showFileInput(file) {
    let input=getFileInput(file);
    if(input) return input;
    const btnSelectors=[
      'button[data-testid="composer-plus-btn"]',
      'button[aria-label="Add files and more"]',
      'button[aria-label="Attach files"]',
      'button[aria-label="הוסף קבצים"]',
      'button[aria-label="הוסף קבצים ועוד"]'
    ];
    for(const sel of btnSelectors) {
      const btn=[...document.querySelectorAll(sel)].find(core.isVisible);
      if(btn) {btn.click();break;}
    }
    for(let i=0;i<18;i++) {
      await wait(150);
      input=getFileInput(file); if(input) return input;
    }
    throw Error('לא נמצא רכיב צירוף קבצים בשיחה החדשה. ההעברה נעצרה בלי לשלוח הודעה.');
  }
  function attachmentVisible(name) {
    const composer=core.getComposer();
    if(!composer) return false;
    const scope=composer.closest('form') || composer.closest('[data-testid="composer"]') || composer.parentElement?.parentElement;
    if(!scope) return false;
    // The displayed attachment chip must be created by ChatGPT; input.files by itself
    // does NOT prove that the app accepted/uploaded the ZIP.
    const elements=[...scope.querySelectorAll('[data-testid*="attachment"],[data-testid*="file"],[role="listitem"],[data-file-name]')];
    return elements.some(el=>core.isVisible(el) &&
      [el.textContent,el.getAttribute('data-file-name'),el.getAttribute('title'),el.getAttribute('aria-label')]
        .some(value=>String(value||'').includes(name)));
  }
  async function attachFile(file) {
    const composer=core.getComposer();
    if(!composer || core.readComposer(composer)) throw Error('שדה ההודעה אינו ריק; לא אדרוס טיוטה.');
    if(core.isGenerating() || core.isDialogOpen()) throw Error('ChatGPT עסוק או חלון פתוח; לא מצרפים קובץ.');
    const input=await showFileInput(file);
    if(core.readComposer(core.getComposer()) || core.latestTurns().userKey || core.isGenerating())
      throw Error('שיחת היעד השתנתה לפני הצירוף.');
    if(input.files?.length) throw Error('כבר יש קובץ בצירוף. לא החלפתי אותו.');
    const data=new DataTransfer();data.items.add(file);
    input.files=data.files;
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
    for(let i=0;i<180;i++) {
      await wait(250);
      if(attachmentVisible(file.name)) {
        await wait(400);
        const spinner=[...document.querySelectorAll('[data-testid*="upload-progress"],[aria-label*="Uploading"],[data-state="uploading"]')].some(core.isVisible);
        if(!spinner && attachmentVisible(file.name)) return;
      }
    }
    throw Error('לא הצלחתי לאשר שהקובץ צורף לשיחה החדשה.');
  }
  async function sendHandoffPrompt(request, filename) {
    const {prompt,token,job:authorizedJob}=request;
    const cp=authorizedJob.checkpoint;
    if(!GACNightEngine.isNewChatUrl(location.href,cp.newChatBase)) throw Error('כתובת השיחה החדשה השתנתה לפני השליחה.');
    if(filename && !attachmentVisible(filename)) throw Error('הקובץ המצורף נעלם לפני השליחה.');
    const editor=core.getComposer();
    if(!editor || core.readComposer(editor)) throw Error('שדה ההודעה כבר מכיל טקסט. לא נשלחה הודעה.');
    if(core.isGenerating() || core.isDialogOpen()) throw Error('ChatGPT עדיין עסוק.');
    // A mode switch after attachment invalidates the earlier verification.
    if(!cp.recovery && !window.GACChatSettings?.check().ready)
      throw Error('לא ניתן לאמת Chat רגיל ו-Extra High רגע לפני שליחת ההודעה. לא שלחתי דבר.');
    const before=core.latestTurns().userKey;
    if(before)throw Error('כבר הופיעה הודעה בשיחת היעד.');
    await core.fillEditor(editor,prompt);
    let sendButton=null;
    for(let i=0;i<120;i++) {
      const b=core.getSendButton();
      if(b && !b.disabled && b.getAttribute('aria-disabled')!=='true') {sendButton=b;break;}
      await wait(250);
    }
    if(!sendButton) throw Error('כפתור השליחה לא הופעל אחרי צירוף הקובץ.');
    const live=await send('GET_JOB');
    if(!live.ok||live.job?.status!=='handoff_uploading'||live.job.token!==localUploadToken) throw Error('מצב ההעברה השתנה, לא נשלח דבר.');
    if(!GACNightEngine.isNewChatUrl(location.href,cp.newChatBase)||core.latestTurns().userKey!==before||
       core.getComposer()!==editor||core.readComposer(editor)!==prompt||core.isGenerating()||core.isDialogOpen()||
       (filename&&!attachmentVisible(filename))||core.getSendButton()!==sendButton||sendButton.disabled||sendButton.getAttribute('aria-disabled')==='true')
      throw Error('מצב השיחה, ההודעה או הקובץ השתנו לפני השליחה.');
    if(!cp.recovery && !window.GACChatSettings?.check().ready)
      throw Error('הגדרות Chat / Extra High השתנו לפני השליחה. לא נשלחה הודעה.');
    // NEVER click twice, even if receipt is uncertain.
    if(window.GACDomAdapter?.platformWarning?.())throw Error('אזהרת מערכת ב-ChatGPT; לא נשלחה הודעה.');
    sendButton.click();
    for(let i=0;i<160;i++) {
      const t=core.latestTurns();
      const url=GACNightEngine.normalizeSourceUrl(location.href);
      if(url && url!==cp.sourceChatUrl && t.userKey && t.userKey!==before) {
        const body=t.userEl?.querySelector('[data-testid="user-message"], [data-user-message-bubble], .whitespace-pre-wrap');
        const content=core.getText(body||t.userEl);
        if(content.includes(cp.recovery?`GAC HANDOFF ${token} —`:'GAC HANDOFF'))return {userKey:t.userKey,chatUrl:url};
      }
      await wait(200);
    }
    throw Error('נלחץ שלח פעם אחת אך לא התקבל אישור לשיחה החדשה. אסור ניסיון אוטומטי נוסף.');
  }
  async function doHandoffUpload(request) {
    localUploadToken=request.token;
    let result=null;
    try {
      let filename=null;
      if(request.meta){
        const file=await getStoredFile(request.token);
        if(file.name!==request.meta.name) throw Error('שם קובץ שהתקבל אינו תואם את הגיבוי.');
        await attachFile(file);
        filename=file.name;
      }
      result=await sendHandoffPrompt(request,filename);
    } catch(e) {
      result={success:false,reason:e.message||String(e)};
    }
    const payload=result?.userKey ? {success:true, ...result} : {success:false,reason:result?.reason||'ההעברה נכשלה.'};
    await send('HANDOFF_UPLOAD_RESULT',{token:request.token,...payload});
    localUploadToken=null;
  }
  async function step() {
    if(!job || inactiveStates.includes(job.status))return;
    const j=job;
    const inOld=j.chatUrl===core.normalizedUrl();
    const issue=window.GACDomAdapter.platformIssue();
    if(issue?.kind==='chat-full' && inOld && sourceStates.includes(j.status)){
      const turns=core.latestTurns();
      const generation=GACDomAdapter.generationState(turns);
      if(['composer-stop','explicit-stream'].includes(generation.reason))return;
      const file=GACDomAdapter.latestOutput(turns.turns,false,Boolean(j.run));
      const result=await send('RECOVER_FULL_CHAT',{alert:issue.text,context:conversationContext(turns.turns),
        latestUserKey:turns.userKey,hasDraft:Boolean(core.readComposer(core.getComposer())),
        folderSet:Boolean(j.run?.folderSetSeen&&file && /^\[\[GAC_FOLDER:/m.test(GACDomAdapter.stableAssistantText(turns.assistantEl))),
        file:file?{href:file.href,name:file.name,fileKey:file.fileKey}:null});
      if(!result?.ok){await pause(result?.error||'לא ניתן להכין מעבר מהשיחה המלאה.');return;}
      if(result.job)job=localJob(result.job);
      if(result.clickDownload && file?.link.isConnected && file.link.href===file.href && core.normalizedUrl()===j.chatUrl)
        file.link.click();
      return;
    }
    if(j.status==='sending')return; // Let the in-flight single-click send own its receipt.
    if(j.run && inOld && sourceStates.includes(j.status)){
      if(issue?.kind==='transient'){
        if(Date.now()-lastSitePoll>2500){
          lastSitePoll=Date.now();
          const snap=core.snapshot();
          await send('RUN_SITE_STATUS',{text:issue.text,latestUserKey:snap.latestUserKey,isGenerating:snap.isGenerating,
            hasDraft:Boolean(core.readComposer(core.getComposer())),dialogOpen:core.isDialogOpen(),online:navigator.onLine});
        }
        return;
      }
      if(!issue && j.run.siteIssue?.active)await send('RUN_SITE_STATUS',{clear:true});
    }
    const recoverySource=inOld && j.checkpoint?.recovery && ['archive_staging','handoff_ready'].includes(j.status);
    if(issue && !(issue.kind==='chat-full' && recoverySource)){
      await pause('זוהתה אזהרת מערכת, שגיאת שירות או מגבלת שימוש ב-ChatGPT. המעקב נעצר; יש לבדוק את ההודעה באתר ולחדש ידנית רק לאחר פתרונה.');return;
    }
    if(!j.night?.enabled && !j.checkpoint?.recovery && !j.run)return;
    const s=core.snapshot();
    if(j.status==='checkpoint_scheduled' && inOld) {
      if(!j.dueAt || Date.now()<j.dueAt || !stateReady(s) || !stable(s)) return;
      if(s.latestUserKey!==j.scheduledUserKey||core.readComposer(core.getComposer()))return; // Core observes the new manual turn.
      if(s.key!==j.queuedFromKey||s.fingerprint!==j.queuedFingerprint) {await pause('התשובה שונתה לפני יצירת הגיבוי.');return;}
      const r=await send('ACQUIRE_CHECKPOINT_SEND',{currentUserKey:s.latestUserKey});
      if(!r.ok||!r.ready) return;
      let sentUserKey='',reason='',notClicked=false;
      try {sentUserKey=await core.sendSingleContinue(r.job,r.token,r.prompt);}
      catch(e) {reason=e.message||String(e);notClicked=e?.gacNotClicked===true;}
      await send('SEND_RESULT',{token:r.token,success:Boolean(sentUserKey),sentUserKey,reason,notClicked});
      return;
    }
    if(j.status==='awaiting_checkpoint' && inOld) {
      if(!stateReady(s)||!stable(s)) return;
      if(s.latestUserKey!==j.checkpoint?.sentUserKey||s.key===j.checkpoint?.fromAssistantKey) return;
      const latest=core.latestTurns();
      if(j.run){
        const file=GACDomAdapter.latestOutput(latest.turns,true,true);
        const text=GACDomAdapter.stableAssistantText(latest.assistantEl,true);
        const result=await send('RUN_CHECKPOINT_READY',{text,context:conversationContext(latest.turns),
          assistantKey:s.key,fingerprint:s.fingerprint,latestUserKey:s.latestUserKey,
          folderSet:/^\s*\[\[GAC_FOLDER:/m.test(text),file:file?{name:file.name,href:file.href,fileKey:file.fileKey}:null});
        if(result?.clickDownload && file?.link.isConnected && file.link.href===file.href && core.normalizedUrl()===j.chatUrl)
          file.link.click();
        return;
      }
      const zip=zipLinkFrom(latest.assistantScope||latest.assistantEl);
      await send('CHECKPOINT_READY',{
        text:s.text.slice(0,14000), assistantKey:s.key, userKey:s.latestUserKey,
        zipHref:zip?.href||'', zipName:zip?.name||''
      });
      return;
    }
    if(j.status==='archive_staging' && inOld) {
      await send(j.checkpoint?.recovery?'SAVE_RECOVERY_FILE':'VAULT_FETCH',{transferId:j.checkpoint?.transferId});
      return;
    }
    if(j.status==='handoff_ready' && inOld) {
      if(j.checkpoint?.recovery && core.readComposer(core.getComposer())){await pause('נמצאה טיוטה בשיחה המקורית. המעבר הושהה.');return;}
      const result=await send('OPEN_NEW_CHAT',{latestUserKey:s.latestUserKey});
      if(!result?.ok)await pause(result?.error||'פתיחת השיחה החדשה נכשלה.');
      return;
    }
    if(j.status==='handoff_navigating' && GACNightEngine.isNewChatUrl(location.href,j.checkpoint?.newChatBase)) {
      if(!core.getComposer()||core.isGenerating()||core.isDialogOpen()) return;
      if(core.readComposer(core.getComposer())||s.latestUserKey){await pause('שיחת היעד כבר מכילה טיוטה או הודעה.');return;}
      if(!j.checkpoint.recovery){
        const check=await window.GACChatSettings.ensure(24000);
        if(!check.ok) {await pause('לא ניתן להבטיח מצב Chat ברמת Extra High בשיחה החדשה: '+check.reason);return;}
        const verified=await send('CONFIRM_NEW_CHAT_SETTINGS',{mode:check.mode,effort:check.effort,confirmed:true});
        if(!verified?.ok) {await pause('לא ניתן לאשר את הגדרות השיחה החדשה: '+String(verified?.error||''));return;}
      }
      const response=await send('ACQUIRE_HANDOFF');
      if(response?.ok&&response.ready) await doHandoffUpload(response);
      else if(!response?.ok)await pause(response?.error||'לא ניתן לאשר צירוף בשיחת היעד.');
      return;
    }
    if(j.status==='handoff_uploading' && !localUploadToken) {
      // A reload during file attachment / send is ambiguous. The old content
      // script cannot have survived, so there is no safe way to repeat.
      await pause('דף השיחה נטען מחדש בזמן העלאה או שליחה. בדוק את השיחה לפני ניסיון חדש.');
      return;
    }
    if(j.status==='handoff_verifying' && inOld) {
      if(!stateReady(s)||!stable(s)) return;
      if(s.latestUserKey!==j.checkpoint?.handoffUserKey) {await pause('הופיעה הודעה לא צפויה בשיחת היעד.');return;}
      const result=await send('HANDOFF_VERIFIED',{
        text:s.text.slice(0,5000), key:s.key, latestUserKey:s.latestUserKey,
        fingerprint:s.fingerprint
      });
      if(!result.ok) await pause('לא התקבל אישור תקין לאימות קובץ המקור.');
    }
  }
  async function heartbeat() {
    if(!job?.night?.enabled) return;
    if(!['watching','scheduled','checkpoint_scheduled','awaiting_checkpoint','handoff_verifying'].includes(job.status)) return;
    if(job.chatUrl!==core.normalizedUrl()) return;
    if(Date.now()-lastHeartbeat<30000) return;
    lastHeartbeat=Date.now();
    const s=core.snapshot();
    const sign=s.key+'|'+s.fingerprint+'|'+s.isGenerating+'|'+s.latestUserKey;
    const changed=lastHeartbeatSignature!==null&&sign!==lastHeartbeatSignature;
    lastHeartbeatSignature=sign;
    await send('NIGHT_HEARTBEAT',{changed,background:document.visibilityState!=='visible'});
  }
  async function tick() {
    if(busy || !job) return;
    collectBackup();
    void organizeFolder().catch(error=>console.warn('[GAC] folder',error));
    busy=true;
    try {await step();await heartbeat();}
    catch(e) {console.warn('[GAC V7 overnight] exception',e);await pause('שגיאה במהלך מצב לילה: '+(e.message||String(e)));}
    finally {busy=false;}
  }
  chrome.storage.onChanged.addListener((changes,area) => {
    if(area!=='local'||!Number.isInteger(ownTabId)) return;
    const relevant=Object.entries(changes).some(([key,c])=>key.startsWith('gac_v10_job_') &&
      (c?.oldValue?.tabId===ownTabId || c?.newValue?.tabId===ownTabId));
    if(!relevant) return;
    const serial=++refreshSerial;
    // Background and overnight content scripts must select the SAME canonical
    // job. Never bind this tab to the first storage-event entry: on handoff a
    // multi-key event can contain both the old and newly assigned tracker.
    void send('GET_JOB').then(resp=>{
      if(serial!==refreshSerial || !resp?.ok)return;
      const next=localJob(resp.job);
      const prior=job;
      job=next;
      if(prior?.id!==job?.id || prior?.status!==job?.status ||
         prior?.queuedFromKey!==job?.queuedFromKey || prior?.queuedFingerprint!==job?.queuedFingerprint){
        lastStableSignature='';stableSince=Date.now();
      }
      void tick();
    }).catch(e=>console.warn('[GAC overnight] canonical refresh error',e));
  });
  void (async()=>{
    const current=await send('GET_JOB');
    ownTabId=current.tabId;
    if(!Number.isInteger(ownTabId))return;
    const refreshed=await send('GET_JOB');
    job=localJob(refreshed.job);
    setTimeout(()=>void tick(),400);
  })();
  let pending=false;
  const observer=new MutationObserver(()=>{
    if(!job||busy||pending)return;
    pending=true;
    setTimeout(()=>{pending=false;void tick();},150);
  });
  observer.observe(document.documentElement,{childList:true,subtree:true,characterData:true});
  setInterval(()=>void tick(),1300);
})();
