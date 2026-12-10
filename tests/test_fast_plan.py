"""Chromium fixture: real content snapshot, real popup, and system-alert stop."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import json, time, os, subprocess
p=Path(__file__).resolve().parents[1]
proc=subprocess.Popen(['node',str(p/'tests/browser_worker_bridge.cjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,bufsize=1)
def rpc(obj):
    proc.stdin.write(json.dumps(obj)+'\n');proc.stdin.flush()
    while True:
        line=proc.stdout.readline()
        if not line:raise RuntimeError('Worker bridge exited')
        if line.startswith('RPC '):return json.loads(line[4:])
count=0
def check(c,label):
    global count
    assert c,label
    count+=1;print('PASS',label,flush=True)
try:
 with sync_playwright() as sp:
    b=sp.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
    page=b.new_page();page.set_content('<main><div id="turns"></div><form><textarea id="prompt-textarea"></textarea><button data-testid="send-button" type="button" disabled>Send</button></form></main>')
    page.evaluate('''()=>{let t=document.querySelector('#turns');window.add=(role,id,text)=>{let a=document.createElement('article');a.dataset.turnId=id;let d=document.createElement('div');d.dataset.messageAuthorRole=role;let m=document.createElement('div');m.className=role==='assistant'?'markdown':'user-message';m.textContent=text;d.append(m);a.append(d);if(role==='assistant'){let c=document.createElement('button');c.dataset.testid='copy-turn-action-button';c.textContent='Copy';a.append(c)}t.append(a)};add('user','u0','Build the project in 80 stages.');for(let i=1;i<=300;i++){add('assistant','a'+i,'Work update. '+('Details and technical information. '.repeat(260)));add('user','u'+i,'Continue.')}add('assistant','a301','Stage 63 of 80 completed.');}''')
    page.expose_binding('workerRPC',lambda source,msg:rpc({'op':'command','msg':msg}))
    page.evaluate('''()=>{window.commands=[];window.chrome.runtime={sendMessage:async m=>{window.commands.push(m.command);return await window.workerRPC(m)},onMessage:{addListener:f=>{window.contentListener=f}}};window.chrome.storage={onChanged:{addListener:()=>{}}};}''')
    scripts=json.loads((p/'manifest.json').read_text())['content_scripts'][0]['js'];idx=scripts.index('content.js')
    for script in scripts[:idx]:page.add_script_tag(path=str(p/script))
    code=(p/'content.js').read_text().replace("const p = location.pathname.replace(/\\/$/, '');","const p = '/c/fixture';",1)
    initial=page.evaluate('GACDomAdapter.snapshot()')
    now=int(time.time()*1000)
    job=dict(id='fixture',tabId=1,chatUrl='https://chatgpt.com/c/fixture',status='scheduled',completed=63,total=80,mode='response',trustedCount=True,delayMs=3000,createdAt=now,updatedAt=now,expectedUserKey=initial['latestUserKey'],lastHandledUserKey=initial['latestUserKey'],lastHandledKey=initial['key'],lastHandledFingerprint=initial['fingerprint'],queuedFromKey=initial['key'],queuedFingerprint=initial['fingerprint'],scheduledUserKey=initial['latestUserKey'],dueAt=now+60000,stageCycle=dict(stage=63,assistantKey=initial['key'],phase='queued',sentAt=None),night=dict(enabled=False),events=[])
    assert rpc({'op':'seed','job':job})['ok']
    page.add_script_tag(content=code)
    page.wait_for_function("window.__GAC_V7_CORE__?.getJob()?.status==='scheduled'")
    snap=lambda plan:page.evaluate('''plan=>new Promise(resolve=>window.contentListener({command:'SNAPSHOT',plan},null,resolve))''',plan)['snapshot']
    t=time.perf_counter();fast=snap(True);elapsed=(time.perf_counter()-t)*1000
    check(fast['suggestedTotal']==80 and fast['suggestedCompleted']==63,f'long chat auto-detected 63/80 in {elapsed:.0f}ms (602 turns)')
    check(elapsed<5000,'long-chat scan completed within 5-second UI deadline')
    # A manual request must not invoke the historical parser at all. The
    # original object is frozen; replace global with an instrumented proxy.
    page.evaluate('''()=>{const original=window.GACStageEngine;window.GACStageEngine={...original,inspectProgress:()=>{throw Error('history scan must not run')}};}''')
    manual=snap(False);check(manual['planScanned']==False and manual['suggestedTotal'] is None and manual['hasComposer'],'manual snapshot bypasses historical parser entirely')
    page.evaluate("document.querySelector('main').insertAdjacentHTML('beforeend','<div role=alert>Unusual activity has been detected from your device.</div>')")
    check(snap(False)['platformWarning'],'visible English unusual-activity alert recognized')
    page.wait_for_function("window.__GAC_V7_CORE__?.getJob()?.status==='paused'",timeout=10000)
    stopped=rpc({'op':'get'});check(stopped['status']=='paused' and stopped['completed']==63 and not stopped.get('token'),'visible alert pauses active queue without counting or acquiring a send')
    page.evaluate("document.querySelector('[role=alert]').remove();document.querySelector('.markdown').insertAdjacentHTML('beforeend','<div role=alert>rate limit</div>')")
    check(not snap(False)['platformWarning'],'quoted alert inside assistant prose does not trigger UI warning detector')
    page.wait_for_timeout(1300);check(rpc({'op':'get'})['status']=='paused','removing warning does not automatically resume the queue')
    # Popup: defer automatic scan result until after user starts manual count.
    pop=b.new_page();html=(p/'popup.html').read_text();pop.set_content(html)
    pop.evaluate('''()=>{window.requests=[];window.startData=null;window.resolveScan=null;window.chrome={tabs:{query:async()=>[{id:1,url:'https://chatgpt.com/c/fixture'}],sendMessage:async(id,m)=>{requests.push(m);if(m.plan)return new Promise(r=>{window.resolveScan=r});return {ok:true,snapshot:{chatUrl:'https://chatgpt.com/c/fixture',key:'assistant:a1',latestUserKey:'user:u1',hasComposer:true,hasAssistant:true,assistantIsLast:true,isGenerating:false,planScanned:false}}}},runtime:{sendMessage:async m=>{if(m.command==='START')window.startData=m.data;return {ok:true,job:null,jobs:[]}}},storage:{onChanged:{addListener:()=>{}}}};}''')
    pop.add_script_tag(path=str(p/'popup.js'))
    pop.wait_for_function('window.resolveScan!==null',timeout=5000)
    check(pop.evaluate('requests[0].plan===true'),'popup starts auto scan without user clicking scan')
    pop.locator('#total').fill('80');pop.locator('#completed').fill('63')
    pop.evaluate("window.resolveScan({ok:true,snapshot:{suggestedTotal:999,suggestedCompleted:777,stageConfidence:1}})")
    pop.wait_for_timeout(150)
    check(pop.locator('#total').input_value()=='80' and pop.locator('#completed').input_value()=='63','late auto result cannot overwrite manually entered count')
    pop.locator('#start').click();pop.wait_for_function('window.startData!==null',timeout=5000)
    result=pop.evaluate('window.startData');check(result['trustedCount'] and result['total']==80 and result['completed']==63 and result['mode']=='response','manual popup start submits exact count and response-only mode')
    check(pop.evaluate('requests.filter(x=>x.plan===true).length===1 && requests.at(-1).plan===false'),'manual Start requests only lightweight snapshot, no second plan scan')
    b.close();print('TOTAL',count,flush=True)
finally:
 proc.stdin.close()
 try:proc.wait(timeout=5)
 except subprocess.TimeoutExpired:proc.kill()
