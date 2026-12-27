import {fork,execFileSync} from "node:child_process";
import {once} from "node:events";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import assert from "node:assert/strict";
import {openDocument,openSharedDocument,subscribe} from "./index.js";

if(process.send){
  const [file,state,binary]=process.argv.slice(2);
  const handle=await openDocument({file,state,binary});
  process.send(handle.endpoint);
  await once(process,"message");
  await handle.release();
  process.disconnect();
}else{
  const home=mkdtempSync(join(tmpdir(),"nt-shared-"));
  const file=join(home,"seed.json"),state=join(home,"state"),binary=resolve(process.argv[2]);
  process.env.HOME=home;
  writeFileSync(file,JSON.stringify({id:"test",tracks:[{id:"v",type:"video"}],
    clips:[{id:"c",trackId:"v",mediaType:"video",startMs:0,durationMs:4000}]}));
  const launch=()=>fork(import.meta.filename,[file,state,binary]);
  const clients=[launch(),launch()];
  const stop=async child=>{
    const exit=once(child,"exit");
    child.send("release");
    assert.equal((await exit)[0],0);
  };
  let reader,other;
  try{
    const [[a],[b]]=await Promise.all(clients.map(child=>Promise.race([
      once(child,"message"),
      once(child,"exit").then(()=>{throw Error("Client exited before attachment")})
    ])));
    assert.deepEqual(a,b);
    await assert.rejects(openSharedDocument({file,state:state+".other",binary}));
    reader=await subscribe(a);
    other=await subscribe(b);
    const marker={op:"edit",name:"markers.add",format:"canonical",payload:{id:"m",timeMs:50},
      mutationId:"marker",expectedRevision:0};
    reader.send(marker);
    const edit=await reader.next();
    assert.equal(edit.type,"changed");
    assert.deepEqual(await other.next(),edit);
    await stop(clients[0]);
    reader.close();
    const cut={op:"split_clip",clipId:"c",atMs:1000,mutationId:"cut",expectedRevision:0};
    other.send(cut);
    assert.equal((await other.next()).code,"revision_conflict");
    other.send({...cut,mutationId:"dependent",expectedRevision:1,requiresMutationId:"cut"});
    assert.equal((await other.next()).code,"dependency_failed");
    other.send({op:"edit_batch",format:"canonical",mutationId:"batch",expectedRevision:1,
      edits:[{name:"markers.add",payload:{id:"extra",timeMs:90}},{name:"invalid",payload:{}}]});
    const rejected=await other.next();
    assert.equal(rejected.failedIndex,1);
    assert.equal(rejected.revision,1);
    cut.allowIndependent=true;
    cut.requiresMutationId="marker";
    other.send(cut);
    const change=await other.next();
    assert.equal(change.rebasedFrom,0);
    assert.equal(change.baseRevision,1);
    assert.equal(change.revision,2);
    other.send({...cut,mutationId:"overlap"});
    assert.equal((await other.next()).code,"revision_conflict");
    other.send({op:"undo",expectedRevision:1,mutationId:"undo",allowIndependent:true});
    assert.equal((await other.next()).code,"revision_conflict");
    other.send({op:"read"});
    const doc=(await other.next()).document;
    assert.equal(doc.markers.length,1);
    assert.equal(doc.markers[0].id,"m");
    assert.equal(doc.clips.length,2);
    if(process.argv[3]){
      execFileSync(resolve(process.argv[3]),[binary,file,state,String(b.port)],{timeout:18000});
      console.log("PASS Qt opened the live Node session after launcher exit and verified revision 2, both clips and the marker");
    }
    other.close();
    await stop(clients[1]);
    await delay(3500);
    const restarted=await openSharedDocument({file,state,binary});
    try{
      assert.notEqual(restarted.endpoint.token,a.token);
      other=await subscribe(restarted.endpoint);
      assert.deepEqual(other.snapshot.document,doc);
      other.send(cut);
      assert.equal((await other.next()).type,"replay");
      other.send({op:"undo",expectedRevision:2,mutationId:"undo"});
      assert.equal((await other.next()).revision,3);
      other.send({op:"read"});
      const restored=(await other.next()).document;
      assert.equal(restored.markers[0].id,"m");
      assert.equal(restored.clips.length,1);
    }finally{other.close();await restarted.release()}
    console.log("PASS concurrent processes, ownership, marker/split conflict rules, restart, replay, global undo");
  }finally{
    reader?.close();other?.close();
    for(const child of clients)if(child.exitCode===null)child.kill();
    await delay(3300);
    rmSync(home,{recursive:true,force:true});
  }
}
