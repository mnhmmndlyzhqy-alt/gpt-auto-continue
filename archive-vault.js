/* Extension-origin IndexedDB for byte-accurate transfer of one archived ZIP.
   Streaming chunks avoid chrome.storage.local's 10 MB quota. No external servers. */
'use strict';
const GACVault = (() => {
  const DB_NAME = 'GACv7ProjectBackups';
  const STORE = 'chunks';
  const META = 'meta';
  const FILES = 'files';
  const CHUNK_BYTES = 512 * 1024;
  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE);
      if (!d.objectStoreNames.contains(META)) d.createObjectStore(META);
      if (!d.objectStoreNames.contains(FILES)) d.createObjectStore(FILES);
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  async function txn(store, mode, action) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tr = db.transaction(store, mode);
      const obj = tr.objectStore(store);
      let request;
      try { request = action(obj); }
      catch(e) { db.close(); reject(e); return; }
      let out;
      if (request) { request.onsuccess = () => {out = request.result;}; request.onerror = () => reject(request.error); }
      tr.oncomplete = () => { db.close(); resolve(out); };
      tr.onerror = () => { db.close(); reject(tr.error); };
      tr.onabort = () => { db.close(); reject(tr.error); };
    });
  }
  const b64decode = s => {
    const raw = atob(s); const arr = new Uint8Array(raw.length);
    for (let i=0;i<raw.length;i++) arr[i] = raw.charCodeAt(i);
    return arr;
  };
  async function init(id, name, size) {
    if (!id || !/^[A-Za-z0-9_-]{6,110}$/.test(id)) throw Error('מזהה הגיבוי אינו תקין.');
    if (!Number.isSafeInteger(size) || size < 100 || size > GACNightEngine.MAX_ARCHIVE_BYTES) throw Error('גודל קובץ ZIP אינו נתמך.');
    const safeName = GACNightEngine.safeZipName(name);
    if (!safeName) throw Error('הגיבוי חייב להיות קובץ ZIP.');
    const old = await info(id);
    if (old && old.status === 'complete') throw Error('הקובץ כבר נשמר; לא נדרוס אותו.');
    const metadata = {name:safeName, size, bytes:0, count:0, status:'writing', createdAt:Date.now()};
    await txn(META, 'readwrite', o => o.put(metadata,id));
    return metadata;
  }
  async function info(id) { return txn(META, 'readonly', o => o.get(id)); }
  async function putChunk(id, index, b64) {
    const m = await info(id);
    if (!m || m.status !== 'writing' || index !== m.count) throw Error('העברת הקובץ אינה רציפה; נעצרתי.');
    if (typeof b64 !== 'string' || b64.length > 4 * CHUNK_BYTES / 3 + 100) throw Error('מקטע גדול מדי.');
    const bytes = b64decode(b64);
    if (!bytes.length || bytes.length > CHUNK_BYTES || m.bytes + bytes.length > m.size) throw Error('מקטע הקובץ אינו תקין.');
    await txn(STORE, 'readwrite', o => o.put(bytes, `${id}:${index}`));
    m.bytes += bytes.length; m.count += 1;
    await txn(META, 'readwrite', o => o.put(m,id));
    return { bytes:m.bytes, count:m.count };
  }
  async function finish(id) {
    const m = await info(id);
    if (!m || m.status !== 'writing' || m.bytes !== m.size || !m.count) throw Error('קובץ הגיבוי אינו מלא; אין לעבור שיחה.');
    m.status = 'complete'; m.finishedAt = Date.now();
    await txn(META, 'readwrite', o => o.put(m,id));
    return m;
  }
  async function inspectZip(blob) {
    const tail=new Uint8Array(await blob.slice(-Math.min(65558,blob.size)).arrayBuffer());
    let p=-1;
    for(let i=tail.length-22;i>=0;i--) {
      if(tail[i]===80&&tail[i+1]===75&&tail[i+2]===5&&tail[i+3]===6) {p=i;break;}
    }
    if(p<0) throw Error('קובץ ה-ZIP חסר רשומת סיום; ייתכן שהוא קטוע.');
    const view=new DataView(tail.buffer,tail.byteOffset,tail.byteLength);
    const entries=view.getUint16(p+10,true), centralSize=view.getUint32(p+12,true), centralOffset=view.getUint32(p+16,true);
    const disk=view.getUint16(p+4,true), diskEnd=view.getUint16(p+6,true);
    if(disk!==0||diskEnd!==0||!entries||entries===65535||centralSize===4294967295||centralOffset===4294967295) {
      throw Error('קובץ ZIP מרובה דיסקים / ZIP64 אינו נתמך בהעברה אוטומטית.');
    }
    if(centralOffset+centralSize>blob.size) throw Error('מפתח קובץ ה-ZIP מצביע מחוץ לקובץ.');
    const central=new Uint8Array(await blob.slice(centralOffset,centralOffset+centralSize).arrayBuffer());
    const dv=new DataView(central.buffer,central.byteOffset,central.byteLength);
    const decoder=new TextDecoder('utf-8',{fatal:false});
    let pos=0, foundSource=false, files=0, sumUnpacked=0, sample=[];
    for(let n=0;n<entries;n++) {
      if(pos+46>central.length||dv.getUint32(pos,true)!==0x02014b50) throw Error('רשימת הקבצים בארכיון פגומה.');
      const nameLen=dv.getUint16(pos+28,true),extLen=dv.getUint16(pos+30,true),commentLen=dv.getUint16(pos+32,true);
      const unpacked=dv.getUint32(pos+24,true),next=pos+46+nameLen+extLen+commentLen;
      if(next>central.length) throw Error('אורך שם קובץ ב-ZIP אינו תקין.');
      const filename=decoder.decode(central.subarray(pos+46,pos+46+nameLen));
      if(filename.includes('..') || filename.startsWith('/') || /^[A-Za-z]:/.test(filename)) throw Error('ארכיון מכיל שם נתיב שאינו בטוח.');
      if(!filename.endsWith('/')) {
        files++;
        sumUnpacked+=unpacked;
        if(/\.(?:js|jsx|ts|tsx|html?|py|json|glb|gltf|blend|cpp|cs|java|rs|css|shader|wasm)$/i.test(filename)) foundSource=true;
        if(sample.length<12) sample.push(filename);
      }
      pos=next;
    }
    if(!files||!foundSource) throw Error('זהו ZIP, אך לא זוהו בו קובצי קוד או פרויקט. לא אעבור שיחה עם דו"ח בלבד.');
    if(sumUnpacked>5*1024*1024*1024) throw Error('הארכיון מצהיר על נפח פתוח חריג. ההעברה נעצרה.');
    return {entries:files, sample};
  }
  async function sha256(blob) {
    // A standard browser SubtleCrypto digest protects the handoff from stale/wrong ZIP.
    const bytes=await blob.arrayBuffer();
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  }
  async function download(id, name, url) {
    const clean=GACNightEngine.safeZipName(name);
    if(!clean) throw Error('קובץ המקור אינו ZIP.');
    const blob=await fetchFile(url);
    if(blob.size<100 || blob.size>GACNightEngine.MAX_ARCHIVE_BYTES) throw Error('גודל ארכיון אינו תקין או גדול מדי.');
    const start=new Uint8Array(await blob.slice(0,4).arrayBuffer());
    if(start[0]!==80||start[1]!==75||start[2]!==3||start[3]!==4) throw Error('הקישור לא החזיר קובץ ZIP אמיתי (חתימת קובץ שגויה).');
    const inspection=await inspectZip(blob);
    return saveFile(id,clean,blob,{filesCount:inspection.entries,sample:inspection.sample});
  }
  async function fetchFile(raw) {
    const url=GACNightEngine.fileUrl(raw);
    if(!url)throw Error('כתובת ההורדה אינה בדומיין קבצים נתמך של ChatGPT.');
    const resp=await fetch(url.href,{credentials:'include',cache:'no-store',redirect:'follow',signal:AbortSignal.timeout(22000)});
    if(!resp.ok)throw Error(`הקובץ לא זמין להורדה (${resp.status}).`);
    if(!GACNightEngine.fileUrl(resp.url))throw Error('ההורדה הופנתה לכתובת שאינה נתמכת.');
    const max=GACNightEngine.MAX_ARCHIVE_BYTES;
    if(Number(resp.headers.get('content-length'))>max)throw Error('הקובץ גדול מ-300MB.');
    const reader=resp.body.getReader();
    const parts=[];
    let size=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>max){await reader.cancel();throw Error('הקובץ גדול מ-300MB.');}
      parts.push(value);
    }
    return new Blob(parts,{type:resp.headers.get('content-type')?.split(';')[0]||''});
  }
  async function downloadRecoveryFile(id,name,url) {
    const clean=GACNightEngine.safeFileName(name);
    if(!clean)throw Error('שם הקובץ אינו תקין.');
    const blob=await fetchFile(url);
    if(!blob.size || (blob.type==='text/html' && !/\.html?$/i.test(clean)) ||
       (blob.type==='application/json' && !/\.json$/i.test(clean)))throw Error('כתובת ההורדה לא החזירה את סוג הקובץ הצפוי.');
    if(/\.zip$/i.test(clean)){
      const head=new Uint8Array(await blob.slice(0,4).arrayBuffer());
      if(head[0]!==80||head[1]!==75||head[2]!==3||head[3]!==4)throw Error('לא התקבל קובץ ZIP תקין.');
    }
    return saveFile(id,clean,blob);
  }
  async function saveFile(id,name,blob,extra={}) {
    const metadata={name,type:blob.type,size:blob.size,bytes:blob.size,count:Math.ceil(blob.size/CHUNK_BYTES),status:'complete',kind:'blob',createdAt:Date.now(),sha256:await sha256(blob),...extra};
    await txn(FILES,'readwrite',o=>o.put(blob,id));
    await txn(META,'readwrite',o=>o.put(metadata,id));
    return metadata;
  }
  async function removeFile(id){
    await txn(META,'readwrite',o=>o.delete(id));
    await txn(FILES,'readwrite',o=>o.delete(id));
  }

  async function browserDownloadUrl({downloadRequestedAt,sourceChatUrl,filename}){
    if(!chrome.downloads?.search)throw Error('מנגנון ההורדה של הדפדפן אינו זמין.');
    const items=await chrome.downloads.search({startedAfter:new Date(downloadRequestedAt).toISOString()});
    const matches=items.filter(item=>{
      if(GACNightEngine.normalizeSourceUrl(item.referrer)!==sourceChatUrl)return false;
      const localName=GACNightEngine.safeFileName(item.filename);
      return localName===filename || localName?.replace(/ \(\d+\)(?=\.[^.]+$)/,'')===filename;
    });
    if(matches.length>1)throw Error('נמצאה יותר מהורדה אחת בשם הקובץ מהשיחה.');
    const item=matches[0];
    if(item?.state!=='complete'){
      if(Date.now()-downloadRequestedAt<30000 && item?.state!=='interrupted')return null;
      throw Error('הורדת הקובץ לא הושלמה בדפדפן.');
    }
    if(!['safe','deepScannedSafe','allowlistedByPolicy'].includes(item.danger))throw Error('הדפדפן לא אימת את ההורדה.');
    return item.finalUrl||item.url;
  }
  async function chunk(id, index) {
    const m=await info(id);
    if (!m || m.status !== 'complete' || !Number.isInteger(index) || index < 0 || index >= m.count) throw Error('קובץ גיבוי אינו זמין או אינו שלם.');
    let arr;
    if(m.kind==='blob') {
      const blob=await txn(FILES,'readonly',o=>o.get(id));
      if(!blob) throw Error('הקובץ השמור אינו זמין.');
      const offset=index*CHUNK_BYTES;
      arr=new Uint8Array(await blob.slice(offset,Math.min(offset+CHUNK_BYTES,m.size)).arrayBuffer());
    } else {
      const bytes = await txn(STORE, 'readonly', o => o.get(`${id}:${index}`));
      if (!bytes) throw Error('מקטע חסר מארכיון הגיבוי.');
      arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    }
    let binary='';
    for (let i=0;i<arr.length;i+=32768) binary += String.fromCharCode(...arr.subarray(i,i+32768));
    return btoa(binary);
  }
  return { init, info, putChunk, finish, chunk, download, downloadRecoveryFile, removeFile, browserDownloadUrl, inspectZip, sha256, CHUNK_BYTES };
})();
