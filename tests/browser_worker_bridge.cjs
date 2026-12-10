const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const C=require(root+'/completion-state.js'),S=require(root+'/stage-engine.js');
let count=0;function test(name,fn){return Promise.resolve().then(fn).then(()=>{++count;console.log('PASS',name)});}
const job={id:'j',mode:'response',completed:0,expectedUserKey:'u:1',lastHandledUserKey:null,lastHandledKey:null};
const sample={key:'a:1',latestUserKey:'u:1',assistantIsLast:true,text:'done',fingerprint:'abc',isGenerating:false,finalActions:true,idleComposer:true,generationReason:'final-actions'};
const state=(p,s,t,composer=true)=>C.evaluate(p,job,{...sample,...s},t,composer);
function event(){return {listeners:[],addListener(f){this.listeners.push(f)},fire(...a){for(const f of this.listeners)f(...a)}}}
function storage(values){return {async get(key){if(key==null)return structuredClone(values);const keys=Array.isArray(key)?key:[key];return Object.fromEntries(keys.filter(k=>k in values).map(k=>[k,structuredClone(values[k])]));},async set(x){Object.assign(values,structuredClone(x))},async remove(keys){for(const k of [].concat(keys))delete values[k]}}}
const local={},session={},tabs=new Map();let worker;
function boot(sessionData){
 const chrome={storage:{local:storage(local),session:storage(sessionData)},runtime:{onMessage:event(),onStartup:event(),onInstalled:event()},tabs:{onActivated:event(),onUpdated:event(),onRemoved:event(),async get(id){if(!tabs.has(id))throw Error('no tab');return structuredClone(tabs.get(id))},async query(){return [...tabs.values()].map(x=>structuredClone(x))},async update(id,changes){Object.assign(tabs.get(id),changes);return tabs.get(id)}},windows:{onRemoved:event()},alarms:{onAlarm:event(),async get(){return {periodInMinutes:.5}},async create(){}},action:{async setBadgeText(){},async setBadgeBackgroundColor(){},async setTitle(){}}};
 const ctx=vm.createContext({chrome,URL,console,crypto:require('node:crypto').webcrypto,structuredClone,TextEncoder,TextDecoder,setTimeout,clearTimeout,atob,btoa,Blob});
 ctx.importScripts=(...files)=>files.forEach(f=>vm.runInContext(fs.readFileSync(path.join(root,f),'utf8'),ctx,{filename:f}));
 vm.runInContext(fs.readFileSync(root+'/background.js','utf8'),ctx,{filename:'background.js'});
 const command=(msg,sender={})=>new Promise(r=>chrome.runtime.onMessage.listeners[0](msg,sender,r));
 return {chrome,ctx,command};
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));async function until(fn){for(let i=0;i<100;i++){let x=await fn();if(x)return x;await wait(15)}throw Error('timeout')}
function newJob(id,tabId,status='watching'){return {id,tabId,chatUrl:`https://chatgpt.com/c/${id}`,status,completed:1,total:5,mode:'response',updatedAt:Date.now(),night:{enabled:false},events:[],expectedUserKey:'u:1',queuedFromKey:status==='scheduled'?'a:1':null,dueAt:status==='scheduled'?Date.now()+3000:null}}
function putTab(j){tabs.set(j.tabId,{id:j.tabId,url:j.chatUrl,autoDiscardable:true,status:'complete'})}
// Bridge an actual MV3 worker in Node to a Chromium content script fixture.
const rl=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});
(async()=>{
 worker=boot(session);await worker.command({command:'GET_ALL_JOBS'});
 for await(const line of rl){
   try{
     const r=JSON.parse(line);let result;
     if(r.op==='seed'){putTab(r.job);await worker.ctx.GACJobStore.save(r.job);result={ok:true};}
     else if(r.op==='get'){result=await worker.ctx.GACJobStore.byId('fixture');}
     else if(r.op==='command'){result=await worker.command(r.msg,{tab:{id:1,url:'https://chatgpt.com/c/fixture'}});}
     else throw Error('unknown op');
     console.log('RPC '+JSON.stringify(result));
   }catch(e){console.log('RPC '+JSON.stringify({ok:false,error:String(e)}));}
 }
})().catch(e=>{console.error(e);process.exitCode=1});
