/* Additional work batches in an existing conversation. Pure, side-effect free. */
(function(root,factory){
  const api=factory();
  if(root) root.GACRoundEngine=api;
  if(typeof module==='object'&&module.exports)module.exports=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const UNIT=String.raw`(?:\u05e9\u05dc\u05d1\u05d9\u05dd|\u05d7\u05dc\u05e7\u05d9\u05dd|\u05de\u05e9\u05d9\u05de\u05d5\u05ea|steps|stages|parts|tasks|phases)`;
  const EXTRA=String.raw`(?:\u05e2\u05d5\u05d3|\u05e0\u05d5\u05e1\u05e4\u05d9\u05dd|\u05e0\u05d5\u05e1\u05e4\u05d5\u05ea|another|extra|additional|more|new)`;
  const n=String.raw`(\d{1,5})`;
  const byExtra=new RegExp(String.raw`${EXTRA}\s*${n}\s*${UNIT}`, 'gi');
  const bySuffix=new RegExp(String.raw`${n}\s*${UNIT}\s*(?:\u05e0\u05d5\u05e1\u05e4\u05d9\u05dd|\u05e0\u05d5\u05e1\u05e4\u05d5\u05ea|\u05d7\u05d3\u05e9\u05d9\u05dd|additional|more|new)`, 'gi');
  const byPrefix=new RegExp(String.raw`${n}\s*(?:new|additional|extra|more)\s*${UNIT}`, 'gi');
  const byCount=new RegExp(String.raw`${n}\s*${UNIT}`, 'gi');
  const targetTo=new RegExp(String.raw`(?:\u05e2\u05d3\s*\u05e9\u05dc\u05d1|\u05dc\u05e9\u05dc\u05d1|until\s+(?:stage|step)|through\s+(?:stage|step))\s*${n}`, 'gi');
  const planIntent=/(?:\u05e0\u05d7\u05dc\u05e7|\u05dc\u05d7\u05dc\u05e7|\u05ea\u05d7\u05dc\u05e7|\u05d7\u05dc\u05d5\u05e7\u05d4|\u05ea\u05d5\u05db\u05e0\u05d9\u05ea|\u05ea\u05db\u05e0\u05d9\u05ea|\u05e1\u05d1\u05d1|\u05e2\u05db\u05e9\u05d9\u05d5|\u05ea\u05ea\u05d7\u05d9\u05dc|\u05ea\u05ea\u05d7\u05d9\u05dc\u05d9|\u05dc\u05d1\u05e6\u05e2|\u05ea\u05d1\u05e6\u05e2|\u05ea\u05e2\u05e9\u05d4|\u05d1\u05d5\u05d0|\u05d0\u05e0\u05d9\s+\u05e8\u05d5\u05e6\u05d4|\u05e0\u05de\u05e9\u05d9\u05da|\u05ea\u05d5\u05e1\u05d9\u05e3|\u05dc\u05d4\u05d5\u05e1\u05d9\u05e3|\u05d4\u05d5\u05e1\u05e3|\u05e0\u05e1\u05d9\u05e3|\u05e2\u05d5\u05d3|new\s+(?:batch|plan|round)|next\s+(?:batch|round)|start|let'?s|make|split|divide|continue|extend|add|do\s+another|more)/i;
  const additiveVerb=/(?:\u05ea\u05d5\u05e1\u05d9\u05e3|\u05d4\u05d5\u05e1\u05e3|\u05dc\u05d4\u05d5\u05e1\u05d9\u05e3|\u05e0\u05e1\u05d9\u05e3|\u05dc\u05ea\u05d5\u05db\u05e0\u05d9\u05ea\s+\u05d4\u05e7\u05d9\u05d9\u05de\u05ea|extend|add\s+(?:another|an\s+extra|more|\d)|increase\s+the\s+total)/i;
  const absoluteVerb=/(?:\u05d4\u05d2\u05d3\u05dc|\u05dc\u05d4\u05d2\u05d3\u05d9\u05dc|\u05e2\u05d3\s*\u05e9\u05dc\u05d1|\u05e1\u05da\s+\u05d4\u05e9\u05dc\u05d1\u05d9\u05dd|\u05d1\u05e1\u05da\s+\u05d4\u05db\u05dc|up\s+to|until\s+stage|total\s+of|increase\s+the\s+total)/i;
  function clean(value){return String(value||'').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/[\u2010-\u2015]/g,'-').trim();}
  function numberFrom(re,text){const matches=[...text.matchAll(new RegExp(re.source,'gi'))];for(let i=matches.length-1;i>=0;i--){const m=matches[i];const x=Number(m[1]);if(Number.isInteger(x)&&x>=1&&x<=10000)return {count:x,at:m.index,raw:m[0]};}return null;}
  function inspectUser(text, {assistantText='',currentTotal=0}={}){
    const raw=clean(text).slice(0,3000);
    if(!raw||raw.length<9||!planIntent.test(raw))return null;
    // Progress statements about remaining tasks must not change the plan.
    const changeRequest=/(?:תוסיף|הוסף|הוסיפי|להוסיף|נוסיף|תוסיפו|תרחיב|להרחיב|תגדיל|להגדיל|תחלק|לחלק|נחלק|תכנן|תתכנן|תעשה|נעשה|תבצע|תתחיל|נתחיל|בוא|אני\s+רוצה\s+עוד|I\s+want\s+another|רוצה\s+שת|תמשיך|נמשיך|סבב\s+(?:חדש|נוסף)|תוכנית\s+חדשה|תכנית\s+חדשה|add|extend|split|divide|make|start|begin|do\s+another|give\s+me\s+another|plan\s+another|new\s+(?:batch|round|plan))/i.test(raw);
    if(!changeRequest)return null;
    // Don't treat tentative questions, progress reports, or quoted old plans as commands.
    if(/(?:\u05d4\u05d0\u05dd|\u05db\u05d3\u05d0\u05d9\s+\u05dc\u05d9|should\s+(?:we|i)|can\s+(?:we|i))[^\n]{0,140}\?/i.test(raw))return null;
    if(raw.endsWith('?')&&!/(?:\u05ea\u05ea\u05d7\u05d9\u05dc|\u05ea\u05d1\u05e6\u05e2|please\s+start)/i.test(raw))return null;
    const countExtra=numberFrom(byExtra,raw)||numberFrom(bySuffix,raw);
    const countTo=numberFrom(targetTo,raw);
    const plain=numberFrom(byCount,raw);
    let candidate=null;
    const prefixed=numberFrom(byPrefix,raw);
    if(prefixed) {candidate={kind:'new-round',count:prefixed.count,reason:'new-count'};}
    else if(countExtra){
      candidate={kind:additiveVerb.test(raw)?'extend-by':'new-round',count:countExtra.count,reason:'extra-count'};
    }else if(countTo&&absoluteVerb.test(raw)){
      candidate={kind:'extend-to',count:countTo.count,reason:'absolute-target'};
    }else if(plain){
      // A bare past progress sentence does not create a new batch.
      if(/(?:\u05d4\u05d5\u05e9\u05dc\u05de\u05d5|\u05e1\u05d9\u05d9\u05de\u05e0\u05d5|\u05e1\u05d9\u05d9\u05de\u05ea\u05d9|finished|completed)\s*(?:\u05db\u05d1\u05e8\s*)?\d+\s*/i.test(raw)&&
         !/(?:\u05e2\u05db\u05e9\u05d9\u05d5|\u05d0\u05d7\u05e8\u05d9\s+\u05d6\u05d4|\u05d1\u05d5\u05d0|\u05ea\u05d7\u05dc\u05e7|\u05d4\u05d1\u05d0|next|now|another|new)/i.test(raw))return null;
      candidate={kind:additiveVerb.test(raw)?'extend-by':(absoluteVerb.test(raw)&&plain.count>Number(currentTotal)?'extend-to':'new-round'),count:plain.count,reason:'explicit-plan'};
    }else{
      // The user can say "split into more stages" while the assistant proposes an
      // explicit count in a fresh response. Never consult an old assistant turn.
      if(!/(?:\u05e2\u05d5\u05d3\s+(?:\u05db\u05de\u05d4\s+)?\u05d7\u05dc\u05e7\u05d9\u05dd|\u05e2\u05d5\u05d3\s+(?:\u05db\u05de\u05d4\s+)?\u05e9\u05dc\u05d1\u05d9\u05dd|\u05d7\u05dc\u05d5\u05e7\u05d4\s+\u05d7\u05d3\u05e9\u05d4|more\s+(?:steps|stages|parts)|new\s+(?:round|batch))/i.test(raw))return null;
      const fromAssistant=numberFrom(byCount,clean(assistantText).slice(0,1000));
      if(!fromAssistant)return null;
      candidate={kind:'new-round',count:fromAssistant.count,reason:'assistant-confirmed-count'};
    }
    if(candidate.kind==='extend-to'&&candidate.count<=Number(currentTotal))return null;
    return Object.freeze({...candidate,source:'user-instruction',preview:raw.slice(0,140)});
  }
  function requestsExecution(text){
    return /(?:\u05ea\u05ea\u05d7\u05d9\u05dc|\u05ea\u05ea\u05d7\u05d9\u05dc\u05d9|\u05ea\u05d1\u05e6\u05e2|\u05ea\u05e2\u05e9\u05d4|\u05d1\u05e6\u05e2|\u05de\u05e2\u05db\u05e9\u05d9\u05d5|\u05d4\u05de\u05e9\u05da|\u05ea\u05de\u05e9\u05d9\u05da|\u05e0\u05ea\u05d7\u05d9\u05dc|start\s+(?:doing|working|stage|step)|begin\s+(?:working|stage|step)|execute|implement|go\s+ahead\s+and\s+do)/i.test(clean(text));
  }
  return Object.freeze({clean,inspectUser,requestsExecution});
});
