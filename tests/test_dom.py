from playwright.sync_api import sync_playwright
from pathlib import Path
import os
p=Path(__file__).resolve().parents[1]
count=0
def ok(condition,label):
 global count
 assert condition,label
 count+=1;print('PASS',label,flush=True)
with sync_playwright() as sp:
 browser=sp.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
 page=browser.new_page()
 page.set_content('''<main><article data-turn-id="u1"><div data-message-author-role="user">Continue</div></article><section data-turn="assistant" data-turn-id="a1"><div id="reply" data-message-author-role="assistant" data-message-id="a1-body" data-is-streaming="true"><div class="markdown" id="answer">The first answer is complete.</div><span id="timer">Worked for 1 seconds</span></div><button data-testid="copy-turn-action-button" id="copy">Copy</button></section><form><textarea id="prompt-textarea"></textarea><button data-testid="send-button" id="send" disabled>Send</button><button data-testid="stop-button" id="stop" style="display:none">Stop</button></form></main>''')
 page.add_script_tag(path=str(p/'dom-adapter.js'))
 snap=lambda:page.evaluate('GACDomAdapter.snapshot()')
 x=snap();ok(x['generationReason']=='stale-stream-final-idle' and not x['isGenerating'],'Stale streaming attribute with final actions and idle composer')
 ok(x['assistantIsLast'] and x['latestUserKey']=='user:u1' and x['key']=='assistant:a1','Outer turn identity recognized')
 page.evaluate("document.querySelector('#timer').textContent='Worked for 100 seconds'");ok(snap()['fingerprint']==x['fingerprint'],'Changing work timer does not reset fingerprint')
 page.evaluate("document.querySelector('#answer').textContent='New answer content'");ok(snap()['fingerprint']!=x['fingerprint'],'Actual answer content changes fingerprint')
 page.evaluate("document.querySelector('#stop').style.display='block'");ok(snap()['generationReason']=='composer-stop' and snap()['isGenerating'],'Real Stop button overrides all final evidence')
 page.evaluate("document.querySelector('#stop').style.display='none';document.querySelector('#copy').style.display='none'");ok(snap()['isGenerating'],'Streaming attribute without final evidence remains active')
 page.evaluate("document.querySelector('#copy').style.display='block';let x=document.createElement('span');x.id='indicator';x.textContent='Generating';x.dataset.testid='streaming-indicator';document.querySelector('#reply').append(x)");ok(snap()['generationReason']=='explicit-stream' and snap()['isGenerating'],'Visible streaming indicator overrides stale attributes')
 page.evaluate("document.querySelector('#indicator').style.display='none';document.querySelector('#reply').removeAttribute('data-is-streaming')");ok(not snap()['isGenerating'] and snap()['generationReason']=='final-actions','Hidden streaming indicator does not block finished response')
 page.evaluate("document.querySelector('#copy').removeAttribute('data-testid');document.querySelector('#copy').setAttribute('aria-label','Copy response')");ok(snap()['finalActions'],'Alternative aria-label for final action recognized')
 page.evaluate("document.querySelector('#copy').remove();document.querySelector('#answer').insertAdjacentHTML('beforeend','<pre><button aria-label=\"Copy\">Copy code</button></pre>')");ok(not snap()['finalActions'] and snap()['idleComposer'],'Inline code copy is not final action')
 page.evaluate("document.querySelector('#reply').insertAdjacentHTML('afterend','<div data-message-author-role=\"assistant\" data-message-id=\"a1-part2\"><div class=\"markdown\">Second part.</div></div>')");z=snap();ok(z['key']==x['key'] and 'Second part.' in z['text'],'Multi-part streamed answer retains stable outer identity')
 page.evaluate("document.querySelector('main').insertAdjacentHTML('beforeend','<article data-turn-id=\"u2\"><div data-message-author-role=\"user\">Continue</div></article>')");ok(not snap()['assistantIsLast'],'Old response cannot be counted after new user turn')
 browser.close();print('TOTAL',count)
