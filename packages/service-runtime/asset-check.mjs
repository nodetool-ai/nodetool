// Run with the native tst_daemon_asset_references executable as the argument.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {createNativeAssetService} from "../daemon-store/src/native-assets.ts";
import {openAssetDraft} from "./index.js";

const child=spawn(process.argv[2],["--stdio"],{stdio:["pipe","pipe","inherit"]});
const exit=once(child,"exit");
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
const daemon={
  welcome:{},connected:true,onReconnect(){return ()=>{}},
  async call(method,params,payload,options){
    options?.assertWelcome(this.welcome);
    child.stdin.write(JSON.stringify({method,params,payload:payload?.toString()})+"\n");
    const line=await lines.next();
    if(line.done)throw Error("Fixture stopped");
    const reply=JSON.parse(line.value);
    if(reply.error)throw Error(reply.error);
    if(reply.payload)reply.payload=Buffer.from(reply.payload);
    return reply;
  }
};
try{
  const service=createNativeAssetService(daemon);
  const image="a".repeat(32),entity="b".repeat(32),other="c".repeat(32);
  const page=await service.search("image",{project_id:"project"});
  assert.deepEqual(page.assets.map(asset=>asset.id),[image]);
  const before=await service.get(entity);
  assert.equal(before.metadata.nodetool_entity.reference_asset_id,image);
  assert.equal((await service.replaceFile(image,{bytes:Buffer.from("new pixels")})).id,image);
  await assert.rejects(service.remove(image),/entity/i);
  const updated=await service.removeEntityMarker(entity,before.metadata);
  assert.equal(updated.id,entity);
  assert.equal(updated.metadata?.nodetool_entity,undefined);
  await assert.rejects(service.removeEntityMarker(entity,before.metadata));
  const shot=id=>({shots:[{image_asset_id:id}]});
  const draft=await openAssetDraft({daemon,draftId:"board",kind:"storyboard",document:shot(image),onError:assert.fail});
  await assert.rejects(service.remove(image),/draft/i);
  await assert.rejects(draft.update(shot("d".repeat(32))));
  await assert.rejects(service.remove(image),/draft/i);
  await draft.update(shot(other));
  await assert.rejects(service.remove(other),/draft/i);
  await service.remove(image);
  await draft.release();
  await service.remove(other);
  assert.equal((await service.get(entity)).id,entity);
  console.log("PASS TypeScript ↔ native SQLite stores: search, replace, marker CAS, draft handover, delete");
}finally{
  child.stdin.end();
  assert.equal((await exit)[0],0);
}
