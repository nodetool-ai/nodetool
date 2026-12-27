import {execFileSync} from "node:child_process";
import {mkdtempSync,writeFileSync,mkdirSync,cpSync,chmodSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve,basename} from "node:path";
import {pathToFileURL} from "node:url";
import {binaryName} from "./index.js";
import assert from "node:assert/strict";
const root=mkdtempSync(join(tmpdir(),"nt-pack-"));
const out=resolve(process.argv[3]??root);
const bin=join(root,"platform","bin","timeline-document-service"+(process.platform==="win32"?".exe":""));
const npm=(...args)=>execFileSync("npm",args,{cwd:root,encoding:"utf8",env:{...process.env,npm_config_offline:"true",npm_config_audit:"false",npm_config_fund:"false"}}).trim();
const pack=dir=>join(root,npm("pack",dir,"--silent","--ignore-scripts","--pack-destination",root));
try {
  mkdirSync(out,{recursive:true});
  mkdirSync(join(root,"platform","bin"),{recursive:true});
  cpSync(resolve(process.argv[2]),bin);
  chmodSync(bin,0o755);
  const pkg=JSON.parse(readFileSync(new URL("./package.json",import.meta.url)));
  writeFileSync(join(root,"platform","package.json"),JSON.stringify({name:binaryName(),version:pkg.version,private:true,os:[process.platform],cpu:[process.arch],protocolVersion:2}));
  writeFileSync(join(root,"package.json"),'{"private":true}');
  const daemonClientDir=resolve(import.meta.dirname,"../daemon-client");
  const nativeRuntimeDir=resolve(import.meta.dirname,"../native-runtime");
  const nativeServicesDir=resolve(import.meta.dirname,"../native-services");
  const archives=[pack(import.meta.dirname),pack(nativeRuntimeDir),pack(daemonClientDir),pack(nativeServicesDir),pack(join(root,"platform"))];
  npm("install","--offline","--ignore-scripts",...archives);
  const api=await import(pathToFileURL(join(root,"node_modules",pkg.name,"index.js")));
  assert.deepEqual(readFileSync(api.documentBinary()),readFileSync(bin));
  const platforms=JSON.parse(readFileSync(join(nativeRuntimeDir,"platforms.json"),"utf8"));
  for(const target of platforms){
    const [platform,arch]=target.split("-");
    assert.equal(api.binaryName(platform,arch),`@nodetool-ai/native-runtime-${target}`);
  }
  assert.throws(()=>api.binaryName("win32","ia32"));
  const file=join(root,"doc.json");
  writeFileSync(file,JSON.stringify({id:"test",tracks:[{id:"v",type:"video"}],clips:[{id:"clip",trackId:"v",mediaType:"video",startMs:0,durationMs:2000}]}));
  const state=join(root,"local.checkpoint");
  const [a,b]=await Promise.all([api.openDocument({file,state}),api.openDocument({file,state})]);
  assert.equal(a.endpoint.port,b.endpoint.port);
  await assert.rejects(api.openDocument({file}),/Incompatible active session/);
  assert.throws(()=>api.verifyEndpoint({...a.endpoint,protocolVersion:9},"timeline"));
  await assert.rejects(api.openDocument({file,state,kind:"script"}));
  const remote=await api.openDocument({endpoint:a.endpoint});
  const x=await api.subscribe(a.endpoint),y=await api.subscribe(remote.endpoint);
  assert.deepEqual(x.snapshot,y.snapshot);
  x.send({op:"split_clip",clipId:"clip",atMs:1000,expectedRevision:0,mutationId:"split-1"});
  const changed=await x.next();
  assert.equal(changed.type,"changed");
  assert.deepEqual(await y.next(),changed);
  x.send({op:"save",expectedRevision:changed.revision,expectedSavedRevision:0,mutationId:"save-1"});
  const receipt=await x.next();
  assert.equal(receipt.type,"saved");
  assert.deepEqual(await y.next(),receipt);
  x.close();await a.release();await remote.release();
  y.send({op:"read"});
  const saved=await y.next();
  assert.equal(saved.document.clips.length,2);
  y.close();await b.release();
  const c=await api.openDocument({file,state});
  const z=await api.subscribe(c.endpoint);
  assert.deepEqual(z.snapshot.document,saved.document);
  assert.equal(z.snapshot.revision,saved.revision);
  assert.equal(z.snapshot.savedRevision,1);
  const writes=[];
  const opts={userId:"1",endpoint:c.endpoint,kind:"timeline",id:"project-timeline",baseUpdatedAt:"2026-12-23T09:00:00Z",
    models:{async updateTimelineSequence(req){writes.push(req);return {id:req.id}}}};
  await assert.rejects(api.saveToProject({...opts,userId:"",revision:1}),/Invalid/);
  await assert.rejects(api.saveToProject({...opts,revision:0}),/Stale/);
  assert.equal(writes.length,0);
  await api.saveToProject({...opts,revision:1});
  assert.deepEqual(writes,[{userId:opts.userId,id:opts.id,baseUpdatedAt:opts.baseUpdatedAt,sequence:{document:saved.document}}]);
  await assert.rejects(api.saveToProject({...opts,revision:1,models:{updateTimelineSequence:async()=>null}}),/not confirmed/);
  z.close();await c.release();
  for(const wrapped of [false,true])for(const [kind,doc] of [["script",{sections:[]}],["storyboard",{shots:[]}]]){
    const input=join(root,kind+wrapped+".json");
    writeFileSync(input,JSON.stringify(wrapped?{id:kind,document:doc}:doc));
    const svc=await api.openDocument({file:input,kind,state:input+".state"});
    try{
      const client=await api.subscribe(svc.endpoint,kind);
      try {
        assert.equal(client.snapshot.kind,kind);
        const capture=async req=>{assert.equal(req.userId,opts.userId);assert.equal(req.id,kind);
          assert.deepEqual(req.document,doc);return {id:req.id}};
        if(wrapped)await assert.rejects(api.saveToProject({...opts,kind,id:"wrong",endpoint:svc.endpoint,revision:0}),/another project row/);
        await api.saveToProject({...opts,kind,id:kind,endpoint:svc.endpoint,revision:0,
          models:kind==="script"?{updateScript:capture}:{updateStoryboard:capture}});
      } finally {client.close()}
    } finally {await svc.release()}
  }
  // Only export archives that were actually launched and exercised.
  assert.deepEqual(readFileSync(bin),readFileSync(resolve(process.argv[2])),"binary changed during packaging");
  if(out!==root)for(const path of archives)cpSync(path,join(out,basename(path)));
  console.log("PASS npm pack, offline install, native launch, shared session, incompatible endpoint, two subscribers, restart, mock project writer, script and storyboard");
} finally {rmSync(root,{recursive:true,force:true})}
