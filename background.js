/* V10 slim service worker. Per-tab jobs, transaction-safe routing, no focus stealing. */
'use strict';
importScripts('night-engine.js','archive-vault.js','recovery-engine.js','round-engine.js','stage-engine.js','stage-reconciler.js','audit-policy.js',
  'worker/job-registry.js','worker/turn-identity.js','worker/worker-state.js','worker/tab-isolation.js','worker/multi-chat-recovery.js',
  'worker/transaction-guard.js','worker/browser-session.js','worker/monitor-supervisor.js','completion-state.js','goal-engine.js','run-engine.js','folder-plan.js',
  'manual-turn-state.js','worker/manual-turn-flow.js','worker/start-flow.js','worker/step-flow.js','worker/followup-flow.js','worker/monitor-health.js','worker/controls.js','worker/archive.js',
  'worker/output-backups.js','worker/handoff.js','worker/context-recovery.js','worker/night.js','worker/readiness.js','worker/run-health.js','worker/folder-downloads.js');
(() => {
const {GACJobStore,GACWorkerState}=globalThis;
const {getJob,putJob,addEvent,updateBadge,LAST_REPORT_KEY}=GACWorkerState;
const LIVE=new Set(['watching','scheduled','sending','checkpoint_scheduled','awaiting_checkpoint',
  'archive_staging','handoff_ready','handoff_navigating','handoff_uploading','handoff_verifying']);
// Keep ONLY tracked conversations from Chrome's optional Memory Saver tab
// discarding. This does not bypass OS sleep, freezing or memory exhaustion.
// Save the user's previous autoDiscardable setting and restore it on STOP.
async function setTabProtection(job,enable){
  if(!job || !Number.isInteger(job.tabId))return;
  try{
    const tab=await chrome.tabs.get(job.tabId);
    if(enable){
      if(GACJobStore.norm(tab.url)!==job.chatUrl)return;
      if(job.autoDiscardablePrior===undefined && typeof tab.autoDiscardable==='boolean'){
        job.autoDiscardablePrior=tab.autoDiscardable;
        await GACJobStore.save(job);
      }
      if(tab.autoDiscardable!==false)await chrome.tabs.update(job.tabId,{autoDiscardable:false});
    }else if(job.autoDiscardablePrior===true && tab.autoDiscardable===false){
      const next=await GACJobStore.byTab(job.tabId);
      if(next && next.id!==job.id && LIVE.has(next.status))return;
      await chrome.tabs.update(job.tabId,{autoDiscardable:true});
    }
  }catch(e){console.warn('[GAC] tab memory protection not available',e?.message||e);}
}
const closedTabs=new Set();
const ensureSession=()=>GACBrowserSession.ensure(setTabProtection);
async function handle(msg,sender){
  await ensureSession();
  const target=sender?.tab?.id??msg?.tabId??msg?.data?.tabId;
  if(closedTabs.has(target)){
    if(msg?.command==='GET_JOB')return {ok:true,job:null,tabId:target};
    if(!['GET_ALL_JOBS','GET_LAST_REPORT','READINESS_CHECK'].includes(msg?.command))return {ok:false,error:'לשונית המעקב נסגרה.'};
  }
  if(!msg||typeof msg.command!=='string') throw Error('פקודה לא מוכרת.');
  if(msg.command==='GET_JOB'){
    const job=await getJob(sender,msg);
    // Popup uses its currently viewed URL. A tab that navigated elsewhere must
    // not show another conversation's stale progress as if it belonged here.
    const mismatch=!sender?.tab && job && msg.url &&
      GACJobStore.norm(msg.url)!==job.chatUrl &&
      !['handoff_navigating','handoff_uploading'].includes(job.status);
    return {ok:true,job:mismatch?null:job,displaced:mismatch?GACJobStore.describe(job):null,
      tabId:sender?.tab?.id??msg.tabId??null};
  }
  if(msg.command==='GET_ALL_JOBS'){
    const jobs=await GACJobStore.all();
    let live=null;try{live=new Set((await chrome.tabs.query({})).map(t=>t.id));}catch(_){}
    return {ok:true,jobs:jobs.filter(j=>!closedTabs.has(j.tabId)&&(!live||live.has(j.tabId))).map(GACJobStore.describe)};
  }
  if(msg.command==='GET_LAST_REPORT'){
    const local=await getJob(sender,msg);
    const byUrl=await GACJobStore.reportByUrl(msg.url);
    const old=(await chrome.storage.local.get(LAST_REPORT_KEY))[LAST_REPORT_KEY];
    const fallback=msg.url && GACJobStore.norm(msg.url)!==old?.chatUrl ? null : old;
    return {ok:true,job:local||byUrl||fallback||null};
  }
  for(const entry of GACWorkerHandlers){
    if(entry.commands.has(msg.command)){
      // Run state mutations in the same per-tab worker lane, then apply the
      // relevant browser tab setting without touching unrelated projects.
      const before=msg.command==='STOP' ? await GACJobStore.byTab(msg.tabId) : null;
      const response=await entry.run(msg,sender);
      if(response?.ok && msg.command==='START'){
        await setTabProtection(response.job,true);
        if(Number.isInteger(response.previousChatTabId)){
          const parked=await GACJobStore.byTab(response.previousChatTabId);
          if(parked)await setTabProtection(parked,true);
        }
      }
      if(response?.ok && msg.command==='STOP')await setTabProtection(before,false);
      return response;
    }
  }
  throw Error('פקודה לא מוכרת.');
}
// One queue per tab and conversation: a slow archive in one tab must not
// prevent timers and monitoring in all other active chats.
const lanes=new Map();
function enqueueKeys(keys,fn){
  const unique=[...new Set(keys.filter(Boolean))];
  if(!unique.length)unique.push('global');
  const predecessors=unique.map(k=>lanes.get(k)||Promise.resolve());
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  unique.forEach(k=>lanes.set(k,held));
  const work=Promise.allSettled(predecessors).then(fn);
  void work.then(()=>release(),()=>release()).then(()=>{
    unique.forEach(k=>{if(lanes.get(k)===held)lanes.delete(k);});
  });
  return work;
}
function enqueueTab(tabId,fn,jobId=null){return enqueueKeys([
  Number.isInteger(tabId)?`tab:${tabId}`:null,
  typeof jobId==='string'?'job:'+jobId:null
],fn);}
function messageKeys(msg,sender){
  const id=sender?.tab?.id??msg?.tabId??msg?.data?.tabId;
  const keys=Number.isInteger(id)?[`tab:${id}`]:[];
  if(typeof msg?.jobId==='string')keys.push('job:'+msg.jobId);
  if(msg?.command==='START'){
    const chat=GACJobStore.norm(msg?.data?.url);
    if(chat)keys.push('chat:'+chat);
  }
  return keys;
}
chrome.runtime.onMessage.addListener((msg,sender,sendResponse)=>{
  const locked=fn=>enqueueKeys(messageKeys(msg,sender),fn);
  const work=msg?.command==='SAVE_OUTPUT_BACKUP' && Number.isInteger(sender?.tab?.id)?
    ensureSession().then(()=>GACOutputBackups.capture(msg,sender,locked)):
    locked(()=>handle(msg,sender));
  work
    .then(sendResponse,e=>sendResponse({ok:false,error:e?.message||String(e)}));
  return true;
});
const HEALTH_ALARM='gac-v10-health';
async function ensureHealthAlarm(){
  if(!chrome.alarms?.create)return;
  try {
    const old=await chrome.alarms.get(HEALTH_ALARM);
    // Do not reset a pending alarm when an MV3 worker restarts. Chrome
    // delivers background callbacks at >=30s, subject to OS throttling.
    if(old && Number(old.periodInMinutes)===0.5)return;
    await chrome.alarms.create(HEALTH_ALARM,{periodInMinutes:0.5});
  }catch(e){console.warn('[GAC] health alarm unavailable',e);}
}
chrome.alarms?.onAlarm?.addListener(async alarm=>{
  if(alarm?.name!==HEALTH_ALARM)return;
  await ensureSession();
  await pruneClosedTabs();
  const jobs=await GACJobStore.all();
  await Promise.allSettled(jobs.map(candidate=>enqueueTab(candidate.tabId,async()=>{
    const job=await GACJobStore.byId(candidate.id);
    if(!job)return;
    // Recover only confirmed benign pauses created by older versions. A user
    // pause, a pending ZIP transfer and an uncertain send stay stopped.
    const kind=GACMultiChatRecovery.autoRestorable(job);
    if(kind && await GACMultiChatRecovery.liveTab(job)){
      GACMultiChatRecovery.restore(job,kind);
      addEvent(job,'המעקב חובר מחדש לאחר השהיה טכנית קודמת. כל שיחה ממשיכה באופן עצמאי.');
      await putJob(job);
    }
    if(job.checkpoint?.recovery && ['archive_staging','handoff_ready','handoff_navigating','handoff_uploading'].includes(job.status)){
      if(Date.now()-job.updatedAt>150000){
        job.pausedFrom=job.status;job.status='paused';job.pauseKind='context-full';job.token=null;
        job.reason='העברת הקובץ לא הושלמה. בדוק את השיחה המקורית ואת שיחת היעד לפני חידוש המעקב.';
        addEvent(job,job.reason);await putJob(job);
      }
      return;
    }
    if(!['watching','scheduled','sending','checkpoint_scheduled','awaiting_checkpoint','handoff_verifying'].includes(job.status))return;
    const tab=await GACMultiChatRecovery.liveTab(job);
    if(!tab){
      // A missing/misrouted tab must never strand a 'sending' transaction.
      // Its click may already have happened; a retry is forbidden.
      let raw=null;
      try{raw=await GACMonitorSupervisor.deadline(chrome.tabs.get(job.tabId),3500);}catch(_){}
      const transitional=raw && !GACJobStore.norm(raw.url) &&
        (raw.status==='loading' || !raw.url || raw.pendingUrl===job.chatUrl);
      if(!transitional){
        if(job.status==='sending'){
          GACTransactionGuard.uncertain(job,'The tracked tab disappeared or changed conversation during a send. No automatic retry.');
        }else{
          job.pausedFrom=job.status;job.status='paused';job.pauseKind='navigation';
          job.reason='The monitored tab is closed or displaying a different conversation. No message was sent.';
        }
        addEvent(job,job.reason);await putJob(job);
      }else{
        const at=Date.now();
        const previous=job.monitorWatchdog||{};
        const since=previous.code==='loading'?Number(previous.since||at):at;
        if(at-since>GACMonitorSupervisor.MAX_UNRESPONSIVE_MS){
          job.pausedFrom=job.status;job.status='paused';job.pauseKind='unattended-watchdog';
          job.reason='The page did not finish loading for 12 minutes. Tracking was paused safely.';
          addEvent(job,job.reason);
        }
        if(previous.code!=='loading' || at-Number(previous.at||0)>=60000 || job.status==='paused'){
          job.monitorWatchdog={code:'loading',at,since,stable:false};await putJob(job);
        }
      }
      return;
    }
    if(!tab.discarded && tab.autoDiscardable!==false)await setTabProtection(job,true);
    let response=null;
    if(!tab.discarded && !tab.frozen){
      try{response=await GACMonitorSupervisor.deadline(chrome.tabs.sendMessage(
        job.tabId,{command:'RECHECK_MONITOR',jobId:job.id}));}catch(_){}
    }
    // A reply is proof of process connectivity, NOT proof that the monitor
    // actually completed a successful scan. Its last successful scan is checked.
    const sample=GACMonitorSupervisor.advance(job,tab,response,Date.now());
    const ok=sample.healthy;
    const oldSendStartedAt=job.status==='sending' ? Number(job.sendStartedAt||job.updatedAt||0) : 0;
    if(sample.shouldPersist) {
      job.monitorWatchdog=sample.next;
      if(sample.shouldPause && ['watching','scheduled'].includes(job.status)) {
        job.pausedFrom=job.status;job.status='paused';job.pauseKind='unattended-watchdog';
        job.reason='The monitored page did not complete a successful scan for 12 minutes. Paused without retrying any send.';
        addEvent(job,job.reason);
      }
      await putJob(job);
    }
    if(job.status==='sending'){
      if(oldSendStartedAt>0 && Date.now()-oldSendStartedAt>240000){
        GACTransactionGuard.uncertain(job,'Send acknowledgment missing for four minutes. No automatic retry was attempted.');
        addEvent(job,job.reason);await putJob(job);
      }
      return;
    }
    if(job.status==='paused')return;
    if(job.status!=='scheduled'||!Number.isFinite(job.dueAt)||Date.now()-job.dueAt<180000)return;
    const pulse=Math.max(Number(job.monitor?.at||0),Number(job.schedulerHealth?.at||0));
    if(pulse && Date.now()-pulse<120000)return;
    if(ok){
      if(job.schedulerHealth?.code==='background-waiting'){job.schedulerHealth=null;await putJob(job);}
      return;
    }
    // Chrome can throttle or discard an INACTIVE tab. That is not a user pause
    // or proof that a Continue was sent. Keep the queue, and recheck when the
    // tab becomes runnable. Do not steal focus or synthesize a click.
    if(job.schedulerHealth?.code!=='background-waiting' || Date.now()-Number(job.schedulerHealth?.at||0)>240000){
      job.schedulerHealth={stage:job.completed,at:Date.now(),since:Date.now(),
        code:'background-waiting',detail:tab.discarded?
          'Chrome פרק את לשונית הרקע מהזיכרון. התזמון נשמר; ההמשך ייבדק לאחר טעינת השיחה מחדש.':
          'לשונית הרקע לא השיבה לאות הבדיקה. ההמשך נשמר בהמתנה ולא הושהה.'};
      await putJob(job);
    }
  })));
});
chrome.tabs.onActivated?.addListener(async info=>{
  // Chrome badges are per tab. This refresh is cosmetic only; it never navigates.
  await ensureSession();
  await GACJobStore.badgeForTab(info.tabId);
});
chrome.tabs.onUpdated?.addListener((tabId,info)=>{
  if(!info?.url)return;
  void enqueueTab(tabId,async()=>{
    await ensureSession();
    if(closedTabs.has(tabId))return;
    const job=await GACJobStore.byTab(tabId);
    if(!job){await GACJobStore.badgeForTab(tabId);return;}
    // Chrome can briefly report a new route while a ChatGPT window is
    // hydrating. Confirm the LIVE URL before pausing the original tracker.
    const nextChat=GACJobStore.norm(info.url);
    let external=false;
    try{external=!['chatgpt.com','chat.openai.com'].includes(new URL(info.url).hostname);}catch(_){}
    if(['watching','scheduled'].includes(job.status) && (external || (nextChat && nextChat!==job.chatUrl))){
      await new Promise(resolve=>setTimeout(resolve,850));
      let liveUrl=null;
      try{liveUrl=(await chrome.tabs.get(tabId))?.url||null;}catch(_){}
      const liveChat=GACJobStore.norm(liveUrl);
      let stillExternal=false;
      try{stillExternal=Boolean(liveUrl && !['chatgpt.com','chat.openai.com'].includes(new URL(liveUrl).hostname));}catch(_){}
      // Blank pages / loading / redirects are not proven navigation to a new
      // conversation. Never freeze all window trackers on this weak evidence.
      if(stillExternal || (liveChat && liveChat!==job.chatUrl)){
        job.pausedFrom=job.status;job.status='paused';job.pauseKind='navigation';
        job.reason='הלשונית עברה לשיחה אחרת. המעקב הישן נשמר כדי למנוע ערבוב בין פרויקטים.';
        addEvent(job,job.reason);await putJob(job);
      }
    }
    await GACJobStore.badgeForTab(tabId);
  });
});
// Close is STOP, not PAUSE. Mark immediately before entering the lane so a
// pending command cannot acquire a new send token while the tab is closing.
async function stopClosedTab(tabId){
  await ensureSession();
  for(const job of (await GACJobStore.all()).filter(j=>j.tabId===tabId)){
    await GACBrowserSession.stop(job,'לשונית המעקב נסגרה. המעקב הופסק; לא יופעל מחדש אוטומטית.');
  }
}
async function pruneClosedTabs(){
  // Covers missed onRemoved events (e.g. abrupt window closure). A failed
  // query is not evidence of a closed tab: do not touch unrelated jobs.
  let tabs;try{tabs=await chrome.tabs.query({});}catch(_){return;}
  const live=new Set(tabs.map(t=>t.id));
  const jobs=await GACJobStore.all();
  await Promise.allSettled([...new Set(jobs.filter(j=>!live.has(j.tabId)).map(j=>j.tabId))].map(tabId=>
    enqueueTab(tabId,async()=>{
      // Recheck after waiting in the per-tab lane.
      try{if(await chrome.tabs.get(tabId))return;}catch(_){}
      closedTabs.add(tabId);await stopClosedTab(tabId);
    })));
}
chrome.tabs.onRemoved.addListener(tabId=>{
  closedTabs.add(tabId);
  void enqueueTab(tabId,()=>stopClosedTab(tabId)).catch(e=>console.warn('[GAC] close cleanup',e));
});
chrome.windows?.onRemoved?.addListener(()=>void ensureSession().then(pruneClosedTabs).catch(e=>console.warn('[GAC] window cleanup',e)));
chrome.runtime.onInstalled.addListener(()=>void ensureSession().then(()=>GACJobStore.allBadges()).catch(e=>console.warn('[GAC] install cleanup',e)));
chrome.runtime.onStartup?.addListener(()=>void ensureSession().then(()=>GACJobStore.allBadges()).catch(e=>console.warn('[GAC] startup cleanup',e)));
// Session gate runs before any handler and before watchdog activation. It is
// safe even when Chrome starts the worker for a content message before startup.
void ensureSession().then(pruneClosedTabs).catch(e=>console.warn('[GAC] session cleanup',e));
void ensureHealthAlarm();

})();
