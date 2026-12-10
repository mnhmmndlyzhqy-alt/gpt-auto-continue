/* No new send is authorized here. Only rebind an observed user turn. */
(() => {
 'use strict';
 const {getJob,putJob,addEvent,now,requireContentTab}=GACWorkerState;
 async function run(msg,sender){
   const job=await getJob(sender,msg);
   if(!job)return {ok:true,ignored:true};
   requireContentTab(sender,job);
   if(msg.command==='REKEY_MANUAL_TURN'){
     const tab=await GACMultiChatRecovery.liveTab(job);
     if(!tab||tab.discarded||tab.frozen||!GACManualTurnState.rekey(job,msg.proof))return {ok:true,rekeyed:false,job};
     addEvent(job,'מזהה הודעת המשתמש הידנית עודכן ללא ספירה או שליחה נוספת.');
     return {ok:true,rekeyed:true,job:await putJob(job)};
   }
   if(!GACManualTurnState.validate(job,msg.proof))return {ok:true,adopted:false,job};
   // Verify the live tab as well as the sender document; same-chat duplicate
   // protection is still enforced separately before every automatic click.
   const tab=await GACMultiChatRecovery.liveTab(job);
   if(!tab||tab.discarded||tab.frozen)return {ok:true,adopted:false,job};
   const changed=GACManualTurnState.adopt(job,msg.proof,now());
   if(!changed)return {ok:true,adopted:false,job};
   addEvent(job,'הודעה ידנית התקבלה. המעקב נשאר פעיל, המונה נשמר וממתינים לתשובה החדשה.'+
     (changed.replaced?' הודעת ההמשך הישנה בוטלה לפני שליחה.':''));
   return {ok:true,adopted:true,job:await putJob(job)};
 }
 GACWorkerHandlers.push({commands:new Set(['ADOPT_MANUAL_TURN','REKEY_MANUAL_TURN']),run});
})();
