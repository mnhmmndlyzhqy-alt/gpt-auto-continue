"""Real Chromium DOM/composer + real worker logic (Chrome API bridge, no live account)."""
from playwright.sync_api import sync_playwright
from pathlib import Path
import json, subprocess, os, time
p=Path(__file__).resolve().parents[1]
proc=subprocess.Popen(['node',str(p/'tests/browser_worker_bridge.cjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,bufsize=1)
count=0
def rpc(obj):
    proc.stdin.write(json.dumps(obj)+'\n');proc.stdin.flush()
    while True:
        line=proc.stdout.readline()
        if not line:raise RuntimeError('Worker bridge exited')
        if line.startswith('RPC '):return json.loads(line[4:])
def check(condition,label):
    global count
    assert condition,label
    count+=1;print('PASS',label,flush=True)
html='''<!doctype html><html><body><main><div id="turns"><article data-turn-id="u0"><div data-message-author-role="user">Start work</div></article><section data-turn="assistant" data-turn-id="a0"><div data-message-author-role="assistant"><div class="markdown">The first answer is complete.</div></div><button data-testid="copy-turn-action-button">Copy</button></section></div><form><textarea id="prompt-textarea"></textarea><button type="button" data-testid="send-button" disabled>Send</button><button type="button" data-testid="stop-button" style="display:none">Stop</button></form></main><script>
window.sent=[];window.n=0;const ed=document.getElementById('prompt-textarea'),send=document.querySelector('[data-testid=send-button]'),stop=document.querySelector('[data-testid=stop-button]'),turns=document.getElementById('turns');
ed.addEventListener('input',()=>send.disabled=!ed.value.trim());
function submit(){if(!ed.value.trim())return;let value=ed.value.trim();window.sent.push(value);window.n++;let a=document.createElement('article');a.dataset.turnId='u'+window.n;let b=document.createElement('div');b.dataset.messageAuthorRole='user';b.textContent=value;a.append(b);turns.append(a);ed.value='';send.disabled=true;stop.style.display='block';send.style.display='none';}
send.addEventListener('click',submit);ed.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();submit();}});
window.answer=(text)=>{let a=document.createElement('section');a.dataset.turn='assistant';a.dataset.turnId='a'+window.n;let b=document.createElement('div');b.dataset.messageAuthorRole='assistant';let m=document.createElement('div');m.className='markdown';m.textContent=text;b.append(m);a.append(b);let c=document.createElement('button');c.dataset.testid='copy-turn-action-button';c.textContent='Copy';a.append(c);turns.append(a);stop.style.display='none';send.style.display='inline-block';};
</script></body></html>'''
try:
 with sync_playwright() as sp:
    browser=sp.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
    page=browser.new_page()
    # No network. Environment blocks external navigation, so provide a local fixture.
    page.set_content(html)
    page.expose_binding('workerRPC',lambda source,msg:rpc({'op':'command','msg':msg}))
    page.evaluate('''()=>{window.commands=[];window.chrome.runtime={sendMessage:async m=>{window.commands.push(m.command);return await window.workerRPC(m)},onMessage:{addListener:f=>{window.contentListener=f}}};window.chrome.storage={onChanged:{addListener:()=>{}}};}''')
    manifest=json.loads((p/'manifest.json').read_text());scripts=manifest['content_scripts'][0]['js'];idx=scripts.index('content.js')
    for script in scripts[:idx]:page.add_script_tag(path=str(p/script))
    snap=page.evaluate('GACDomAdapter.snapshot()')
    now=int(time.time()*1000)
    job=dict(id='fixture',tabId=1,chatUrl='https://chatgpt.com/c/fixture',status='scheduled',completed=1,total=5,mode='response',delayMs=3000,createdAt=now,updatedAt=now,expectedUserKey=snap['latestUserKey'],lastHandledUserKey=snap['latestUserKey'],lastHandledKey=snap['key'],lastHandledFingerprint=snap['fingerprint'],queuedFromKey=snap['key'],queuedFingerprint=snap['fingerprint'],scheduledUserKey=snap['latestUserKey'],dueAt=now+30000,stageCycle=dict(stage=1,assistantKey=snap['key'],phase='queued',sentAt=None),night=dict(enabled=False),events=[])
    assert rpc({'op':'seed','job':job})['ok']
    # Only substitute the fixture URL; exercise the actual content state machine.
    code=(p/'content.js').read_text()
    old="const p = location.pathname.replace(/\\/$/, '');"
    assert old in code
    page.add_script_tag(content=code.replace(old,"const p = '/c/fixture';",1))
    page.wait_for_function("window.__GAC_V7_CORE__?.getJob()?.status==='scheduled'")
    # Trigger a trusted manual message in the very same tracked browser tab.
    page.locator('#prompt-textarea').fill('המשך, בנוסף תתקן גם את התאורה')
    page.locator('[data-testid=send-button]').click()
    page.wait_for_function("window.__GAC_V7_CORE__?.getJob()?.expectedUserKey==='user:u1'",timeout=12000)
    j=rpc({'op':'get'});check(j['status']=='watching' and j['completed']==1 and j['dueAt'] is None,'manual message during countdown: real content adopts without pause')
    page.wait_for_timeout(1600)
    check(page.evaluate('window.sent.length')==1,'no extra send while assistant is generating')
    # The next final response should count and yield precisely one new continuation.
    page.evaluate("window.answer('The lighting and requested changes are ready.')")
    page.wait_for_function("window.sent.length===2",timeout=16000)
    page.wait_for_function("window.__GAC_V7_CORE__?.getJob()?.expectedUserKey==='user:u2'",timeout=10000)
    j=rpc({'op':'get'});check(j['status']=='watching' and j['completed']==2 and j['verifiedAutoSends']==1,'real content + worker complete and verify one continuation')
    check(page.evaluate('window.sent[1]')=='המשך','automatic message remains exactly the configured continuation')
    # Another normal manual message, not a continuation keyword, while watching.
    page.evaluate("window.answer('This stage is complete.')")
    # Type a draft so the automatic send waits even if it becomes scheduled.
    page.locator('#prompt-textarea').fill('תשנה בבקשה את הצבע לכחול')
    page.wait_for_timeout(3700)
    check(page.locator('#prompt-textarea').input_value()=='תשנה בבקשה את הצבע לכחול','manual draft is preserved without any overwrite')
    page.locator('#prompt-textarea').press('Enter')
    page.wait_for_function("window.__GAC_V7_CORE__?.getJob()?.expectedUserKey==='user:u3'",timeout=12000)
    j=rpc({'op':'get'});check(j['status']=='watching' and j['manualTurnCount']==2,'ordinary manual note submitted by Enter is adopted after auto send')
    check(page.evaluate("!window.commands.includes('PAUSE') && window.sent.length===3"),'no automatic pause and no stale duplicate send in full sequence')
    browser.close();print('TOTAL',count,flush=True)
finally:
    proc.stdin.close()
    try:proc.wait(timeout=5)
    except subprocess.TimeoutExpired:proc.kill()
