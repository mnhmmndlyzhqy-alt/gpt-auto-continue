/* V10.8 per-conversation registry. Each job is persisted by ID; the small
   indexed directory replaces repeated storage.local.get(null) scans. Prior
   releases scanned *every* storage key for every content-script heartbeat,
   which became especially expensive with many concurrent projects/ZIPs. */
(() => {
  'use strict';
  const PREFIX='gac_v10_job_';
  const LEGACY_KEY='autoContinueJobV2';
  const REPORT_PREFIX='gac_v10_report_';
  const INDEX_KEY='gac_v10_index_108';
  const REPORT_INDEX_KEY='gac_v10_report_index_108';
  const TERMINAL=new Set(['done','error']);
  const IN_FLIGHT=new Set(['sending','checkpoint_scheduled','awaiting_checkpoint','archive_staging',
    'handoff_ready','handoff_navigating','handoff_uploading','handoff_verifying']);
  const now=()=>Date.now();
  let migration=null, initialization=null, reportInitialization=null, writer=Promise.resolve();
  function norm(raw){
    try{
      const u=new URL(raw);
      if(u.protocol!=='https:'||!['chatgpt.com','chat.openai.com'].includes(u.hostname))return null;
      if(!/(?:^|\/)c\/[^/]+(?:\/|$)/.test(u.pathname))return null;
      return 'https://chatgpt.com'+u.pathname.replace(/\/$/,'');
    }catch(_){return null;}
  }
  function isIndex(x){return x&&x.version===1&&x.entries&&typeof x.entries==='object'&&!Array.isArray(x.entries);}
  function meta(j){return {tabId:j.tabId,chatUrl:j.chatUrl,updatedAt:Number(j.updatedAt)||0};}
  async function migrate(){
    if(migration)return migration;
    migration=(async()=>{
      const old=(await chrome.storage.local.get(LEGACY_KEY))[LEGACY_KEY];
      if(!old?.id)return;
      const key=PREFIX+old.id;
      const existing=(await chrome.storage.local.get(key))[key];
      if(!existing){
        const moved={...old,version:10,migratedFrom:'V9',updatedAt:now()};
        if(moved.status!=='done'){
          moved.pausedFrom=moved.status;moved.status='paused';
          moved.reason='הנתונים הועברו מ-V9. אמת את המונה לפני חידוש.';
          moved.events=[{at:now(),text:moved.reason},...(old.events||[])].slice(0,12);
        }
        await chrome.storage.local.set({[key]:moved});
      }
      // Rebuild the lightweight directory exactly once if a legacy singleton was moved.
      await chrome.storage.local.remove([LEGACY_KEY,INDEX_KEY]);
    })().catch(e=>{migration=null;throw e;});
    return migration;
  }
  async function ensureIndex(){
    if(initialization)return initialization;
    initialization=(async()=>{
      await migrate();
      const found=(await chrome.storage.local.get(INDEX_KEY))[INDEX_KEY];
      if(isIndex(found))return;
      // ONE-TIME compatibility migration for every V10.x job. Later operations
      // read only the directory and the specific job key(s).
      const values=await chrome.storage.local.get(null);
      const entries={};
      for(const [key,j] of Object.entries(values)){
        if(!key.startsWith(PREFIX)||!j?.id||!Number.isInteger(j.tabId))continue;
        entries[j.id]=meta(j);
      }
      await chrome.storage.local.set({[INDEX_KEY]:{version:1,entries}});
    })().catch(e=>{initialization=null;throw e;});
    return initialization;
  }
  async function index(){
    await ensureIndex();
    const value=(await chrome.storage.local.get(INDEX_KEY))[INDEX_KEY];
    if(!isIndex(value)){
      // Never treat a lost directory as an empty job list. Retry the one-time
      // import instead of pretending other projects disappeared.
      initialization=null;
      await ensureIndex();
      const retried=(await chrome.storage.local.get(INDEX_KEY))[INDEX_KEY];
      if(!isIndex(retried))throw Error('לא ניתן לקרוא את רשימת המעקבים. הנתונים הקיימים נשמרו.');
      return retried;
    }
    return value;
  }
  function serialize(fn){
    const task=writer.then(fn,fn);
    writer=task.catch(()=>{});
    return task;
  }
  async function getMany(ids){
    if(!ids.length)return [];
    const record=await chrome.storage.local.get(ids.map(id=>PREFIX+id));
    return ids.map(id=>record[PREFIX+id]).filter(j=>j?.id);
  }
  async function all(){
    const dir=await index();
    const results=await getMany(Object.keys(dir.entries));
    return results.sort((a,b)=>Number(b.updatedAt||0)-Number(a.updatedAt||0));
  }
  async function byId(id){
    if(typeof id!=='string'||id.length>128)return null;
    await ensureIndex();
    return (await chrome.storage.local.get(PREFIX+id))[PREFIX+id]||null;
  }
  async function byTab(tabId){
    if(!Number.isInteger(tabId)||tabId<0)return null;
    const dir=await index();
    const ids=Object.entries(dir.entries).filter(([,m])=>m?.tabId===tabId).map(([id])=>id);
    const matches=await getMany(ids);
    if(matches.length<2)return matches[0]||null;
    // Defensive recovery for old releases that accidentally assigned two
    // trackers to the same tab: prefer the conversation the tab actually shows.
    let live=null;
    try{live=norm((await chrome.tabs.get(tabId))?.url);}catch(_){}
    return matches.filter(j=>j.chatUrl===live).sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0))[0]
      || matches.sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0))[0]||null;
  }
  async function byUrl(url){
    const normalized=norm(url);if(!normalized)return [];
    const dir=await index();
    const ids=Object.entries(dir.entries).filter(([,m])=>m?.chatUrl===normalized).map(([id])=>id);
    return getMany(ids);
  }
  async function save(job){
    if(!job?.id||!Number.isInteger(job.tabId))throw Error('מעקב ללא מזהה או לשונית.');
    await ensureIndex();
    return serialize(async()=>{
      const dir=await index();
      const entries={...dir.entries,[job.id]:meta(job)};
      // Store job and index in one chrome.storage.local.set transaction.
      await chrome.storage.local.set({[PREFIX+job.id]:job,[INDEX_KEY]:{version:1,entries}});
      return job;
    });
  }
  // One-time integrity reconciliation per boot/update. This is not a heartbeat
  // scan. It repairs jobs written before an interrupted index update and drops
  // directory entries for missing jobs, preserving the durable job values.
  async function repairIndex(){
    await ensureIndex();
    return serialize(async()=>{
      const values=await chrome.storage.local.get(null);
      const entries={};
      for(const [key,record] of Object.entries(values)){
        if(!key.startsWith(PREFIX)||!record?.id||key!==PREFIX+record.id ||
           !Number.isInteger(record.tabId)||!norm(record.chatUrl))continue;
        entries[record.id]=meta(record);
      }
      const old=await index();
      if(JSON.stringify(old.entries)!==JSON.stringify(entries)){
        await chrome.storage.local.set({[INDEX_KEY]:{version:1,entries}});
        return {repaired:true,total:Object.keys(entries).length};
      }
      return {repaired:false,total:Object.keys(entries).length};
    });
  }
  async function remove(job){
    if(!job?.id)return;
    await ensureIndex();
    return serialize(async()=>{
      const dir=await index();const entries={...dir.entries};delete entries[job.id];
      await chrome.storage.local.set({[INDEX_KEY]:{version:1,entries}});
      await chrome.storage.local.remove(PREFIX+job.id);
    });
  }
  async function ensureReportIndex(){
    if(reportInitialization)return reportInitialization;
    reportInitialization=(async()=>{
      const found=(await chrome.storage.local.get(REPORT_INDEX_KEY))[REPORT_INDEX_KEY];
      if(found?.version===1 && found.byUrl)return;
      // One-time import of V10.x reports. Never read all storage on every popup.
      const all=await chrome.storage.local.get(null);
      const byUrl={};
      for(const [k,j] of Object.entries(all)){
        if(!k.startsWith(REPORT_PREFIX)||!j?.id||!j.chatUrl)continue;
        (byUrl[j.chatUrl]??=[]).push(j.id);
      }
      await chrome.storage.local.set({[REPORT_INDEX_KEY]:{version:1,byUrl}});
    })().catch(e=>{reportInitialization=null;throw e;});
    return reportInitialization;
  }
  async function saveReport(job){
    if(!job?.id||!job?.chatUrl)return;
    await ensureReportIndex();
    return serialize(async()=>{
      const existing=(await chrome.storage.local.get(REPORT_INDEX_KEY))[REPORT_INDEX_KEY];
      const byUrl={...(existing?.byUrl||{})};
      byUrl[job.chatUrl]=[job.id,...(byUrl[job.chatUrl]||[]).filter(id=>id!==job.id)];
      await chrome.storage.local.set({[REPORT_PREFIX+job.id]:{...job,reportSavedAt:now()},
        [REPORT_INDEX_KEY]:{version:1,byUrl}});
    });
  }
  async function reportByUrl(raw,include=()=>true){
    const url=norm(raw);if(!url)return null;
    await ensureReportIndex();
    const directory=(await chrome.storage.local.get(REPORT_INDEX_KEY))[REPORT_INDEX_KEY];
    const ids=directory?.byUrl?.[url]||[];
    if(!ids.length)return null;
    const reports=await chrome.storage.local.get(ids.map(id=>REPORT_PREFIX+id));
    return ids.map(id=>reports[REPORT_PREFIX+id]).filter(job=>job && include(job))
      .sort((a,b)=>Number(b.reportSavedAt||0)-Number(a.reportSavedAt||0))[0]||null;
  }
  async function resolve(sender,msg){
    if(sender?.tab){
      const current=await byTab(sender.tab.id);
      if(msg?.command!=='GET_JOB'&&typeof msg?.jobId==='string'&&msg.jobId&&current?.id!==msg.jobId)return null;
      return current;
    }
    if(msg?.command==='REATTACH'&&typeof msg.jobId==='string')return byId(msg.jobId);
    const tabId=Number.isInteger(msg?.tabId)?msg.tabId:(Number.isInteger(msg?.data?.tabId)?msg.data.tabId:null);
    return byTab(tabId);
  }
  function describe(j){return {id:j.id,tabId:j.tabId,chatUrl:j.chatUrl,completed:j.completed,total:j.total,
    next:j.completed+1,status:j.status,night:!!j.night?.enabled,reason:j.reason||null,updatedAt:j.updatedAt,
    monitorCode:j.monitorWatchdog?.code||null,monitorSince:j.monitorWatchdog?.since||null,
    monitorErrorCount:j.monitorError?.count||0,monitorErrorAt:j.monitorError?.at||null};}
  async function badge(job,override){
    const tabId=override??job?.tabId;if(!Number.isInteger(tabId))return;
    let text='',color='#264466',title='GPT Auto Continue — אין מעקב בלשונית זו';
    if(job){
      const label=`${job.completed}/${job.total} ${job.mode==='response'?'מחזורים':'שלבים'}`;
      if(job.status==='done'){text='✓';color='#23795f';title=`GPT Auto Continue — הושלם: ${label}`;}
      else if(job.status==='error'){text='!';color='#a63030';title=`GPT Auto Continue — שגיאה: ${label}`;}
      else if(job.status==='paused'){text='II';color='#b27a23';title=`GPT Auto Continue — מושהה: ${label}`;}
      else if(/^(handoff|checkpoint|archive|awaiting)/.test(job.status)){text='↪';color='#7650bb';title=`GPT Auto Continue — מעבר שיחה / גיבוי: ${label}`;}
      else{text=String(job.completed);if(text.length>4)text='999+';color=job.status==='scheduled'?'#147e94':'#315caa';
        title=`GPT Auto Continue — ${label}; ${job.status==='scheduled'?'ממתין לשליחה':'עוקב ברציפות'}`;
        if(job.status==='watching'&&job.unclearReply){text='!';color='#b27a23';title+=' — לא תוזמן המשך: '+job.unclearReply.reason;}
      }
    }
    try{await chrome.action.setBadgeBackgroundColor({tabId,color});await chrome.action.setBadgeText({tabId,text});
      if(chrome.action.setTitle)await chrome.action.setTitle({tabId,title});}catch(_){}
  }
  async function badgeForTab(tabId){
    const job=await byTab(tabId);
    if(!job){await badge(null,tabId);return;}
    let url=null;
    try{url=(await chrome.tabs.get(tabId))?.url||null;}catch(_){await badge(null,tabId);return;}
    if(url&&norm(url)!==job.chatUrl){
      const handoff=['handoff_navigating','handoff_uploading'].includes(job.status);
      let expected=false;
      if(handoff&&job.checkpoint?.newChatBase)try{
        const a=new URL(url),b=new URL(job.checkpoint.newChatBase);
        expected=a.origin===b.origin&&(a.pathname===b.pathname||a.pathname.startsWith('/c/'));
      }catch(_){}
      if(!expected){await badge(null,tabId);return;}
    }
    await badge(job,tabId);
  }
  async function allBadges(){for(const j of await all())await badge(j);}
  globalThis.GACJobStore=Object.freeze({PREFIX,LEGACY_KEY,REPORT_PREFIX,INDEX_KEY,REPORT_INDEX_KEY,all,byId,byTab,byUrl,save,
    remove,repairIndex,resolve,saveReport,reportByUrl,describe,badge,badgeForTab,allBadges,norm,TERMINAL,IN_FLIGHT,migrate});
})();
