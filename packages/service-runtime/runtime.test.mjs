import {test} from "node:test";
import assert from "node:assert/strict";
import {draftRegistration,verifyEndpoint,binaryName} from "./index.js";
test("draft updates stay ordered even when one fails",async()=>{
 const events=[];
 const daemon={welcome:{},async call(method,params,payload,options){
   assert.deepEqual(options.requireCapabilities,["documents.draft-assets.v1"]);
   assert.equal(params.draftId,"one");
   if(method==="documents.draft.release"){events.push("released");return}
   assert.equal(method,"documents.draft.register");
   const value=JSON.parse(payload).ref;
   if(value===1)await new Promise(r=>setTimeout(r,10));
   events.push(value);
   if(value===2)throw Error("NOT_FOUND");
 }};
 const draft=draftRegistration(daemon,"one","storyboard");
 const doc={ref:1};
 const one=draft.register(doc);doc.ref=2;
 const two=assert.rejects(draft.register(doc),/NOT_FOUND/);
 const three=draft.register({ref:3}),end=draft.release();
 await assert.rejects(draft.register({}),/closed/);
 await Promise.all([one,two,three,end]);
 assert.deepEqual(events,[1,2,3,"released"]);
});
test("reject unknown packages and malformed endpoints",()=>{
 assert.throws(()=>binaryName("linux","x86"));
 const valid={service:"nodetool-document-service",protocolVersion:2,port:1122,token:"test",kind:"timeline"};
 for(const change of [{kind:"script"},{service:"other"},{port:0},{protocolVersion:9},{token:""}]){
   assert.throws(()=>verifyEndpoint({...valid,...change},"timeline"));
 }
});
test("an old draft cannot delete its replacement on reconnect",async()=>{
 const daemon={welcome:{},async call(method,params,payload,options){
   options.assertWelcome(this.welcome);
 }};
 const original=draftRegistration(daemon,"one","storyboard");
 await original.register({shots:[]});
 daemon.welcome={};
 const current=draftRegistration(daemon,"one","storyboard");
 await current.register({shots:[]});
 await assert.rejects(original.release(),/reconnected/);
 await current.release();
});

test("a reconnect restores the last accepted draft and release stops recovery",async()=>{
 const {openAssetDraft}=await import("./index.js");
 let notify;
 const seen=[];
 const errors=[];
 const daemon={welcome:{},onReconnect(fn){notify=fn;return ()=>{notify=null}},
   async call(method,params,payload,options){
     options.assertWelcome(this.welcome);
     if(!payload){seen.push("release");return}
     const id=JSON.parse(payload).id;
     if(id==="missing")throw Error("missing");
     seen.push(id);
   }};
 const draft=await openAssetDraft({daemon,draftId:"a",kind:"timeline",document:{id:1},onError:e=>errors.push(e)});
 await draft.update({id:2});
 await assert.rejects(draft.update({id:"missing"}),/missing/);
 daemon.welcome={};
 assert.equal(draft.protected,false);
 notify();
 await draft.update({id:3});
 assert.equal(draft.protected,true);
 await draft.release();
 assert.equal(notify,null);
 assert.deepEqual(errors,[]);
 assert.deepEqual(seen,[1,2,2,3,"release"]);
});
