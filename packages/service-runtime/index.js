import {spawn} from "node:child_process";
import {createRequire} from "node:module";
import {realpathSync,readFileSync} from "node:fs";
import {dirname,basename,join,resolve} from "node:path";
import {once} from "node:events";
import {connect} from "node:net";
import {createInterface} from "node:readline";
const pkg=JSON.parse(readFileSync(new URL("./package.json",import.meta.url)));
const sessions=new Map();
export async function connectDaemon(options) {
  const {DaemonClient}=await import("@nodetool-ai/daemon-client");
  return DaemonClient.connect(options);
}
export function binaryName(platform=process.platform,arch=process.arch) {
  const name="@nodetool-ai/document-service-"+platform+"-"+arch;
  if (!Object.hasOwn(pkg.optionalDependencies,name)) throw Error("Unsupported platform "+name);
  return name;
}
export function documentBinary() {
  const name=binaryName();
  const file=createRequire(import.meta.url).resolve(name+"/package.json");
  const metadata=JSON.parse(readFileSync(file));
  if(metadata.name!==name || metadata.version!==pkg.version || metadata.protocolVersion!==2)
    throw Error("Incompatible document service package");
  return join(dirname(file),"bin","timeline-document-service"+(process.platform==="win32"?".exe":""));
}
export function verifyEndpoint(ep,kind) {
  if(ep?.service!=="nodetool-document-service" || ep.protocolVersion!==2 || ep.kind!==kind ||
    !Number.isInteger(ep.port) || ep.port<1 || ep.port>65535 || typeof ep.token!=="string" || !ep.token)
    throw Error("Incompatible document service endpoint");
  return ep;
}
function deadline(promise) {
  let timer;
  return Promise.race([promise,new Promise((_,fail)=>{timer=setTimeout(()=>fail(Error("Service timeout")),10000)})]).finally(()=>clearTimeout(timer));
}
async function launch(binary,args,kind,onExit) {
  const shared=args.includes("--shared");
  const child=spawn(binary,args,{stdio:["ignore","pipe",shared?"ignore":"inherit"],windowsHide:true,detached:shared});
  child.once("exit",onExit);
  const stdout=createInterface({input:child.stdout});
  try {
    const [line]=await deadline(Promise.race([once(stdout,"line"),once(child,"close").then(()=>{throw Error("Service exited during launch")})]));
    const endpoint=verifyEndpoint(JSON.parse(line),kind);
    if(endpoint.persistent!==args.includes("--state")) throw Error("Unexpected persistence mode");
    if(shared){child.stdout.destroy();child.unref()}
    return {child,endpoint};
  } catch(error) {child.kill();throw error}
  finally {stdout.close()}
}
// The C++ owner publishes its endpoint only inside a private per-user directory.
// A live subscription keeps the shared process alive even after its launcher exits.
export async function openSharedDocument({file,kind="timeline",state,binary}) {
  if(!state || !["timeline","storyboard","script"].includes(kind)) throw Error("Persistent session required");
  const input=realpathSync(file);
  const checkpoint=join(realpathSync(dirname(resolve(state))),basename(resolve(state)));
  if(input===checkpoint) throw Error("Use a separate checkpoint");
  const args=["--shared",...(kind==="timeline"?[]:["--"+kind]),input,"--state",checkpoint];
  const {endpoint}=await launch(realpathSync(binary??documentBinary()),args,kind,()=>{});
  const owner=await subscribe(endpoint,kind);
  // Drain broadcasts to avoid retaining changes when no editor is attached.
  let closed=false;
  const disconnected=(async()=>{
    try {while(!closed) await owner.next()}
    catch(error){if(!closed)return error}
    finally {owner.close()}
  })();
  return {endpoint:Object.freeze(endpoint),disconnected,async release(){
    closed=true;
    owner.close();
    await disconnected;
  }};
}

// Pool handles locally. The C++ process arbitrates all persistent sessions across hosts.
export async function openDocument({file,kind="timeline",state,binary,endpoint}) {
  if(!["timeline","storyboard","script"].includes(kind)) throw Error("Unknown document kind");
  if(endpoint) {
    if(file||state||binary) throw Error("Attach using endpoint only");
    return {endpoint:verifyEndpoint(endpoint,kind),release:async()=>{}};
  }
  const input=realpathSync(file);
  const checkpoint=state?join(realpathSync(dirname(resolve(state))),basename(resolve(state))):null;
  if(input===checkpoint) throw Error("Use a separate checkpoint");
  const exe=realpathSync(binary??documentBinary());
  const key=input;
  let item=sessions.get(key);
  if(item?.closing){await item.closing;return openDocument({file,kind,state,binary})}
  if(item && (item.kind!==kind||item.exe!==exe||item.checkpoint!==checkpoint)) throw Error("Incompatible active session");
  if(!item){
    item={refs:0,kind,exe,checkpoint};
    sessions.set(key,item);
    const remove=()=>{if(sessions.get(key)===item)sessions.delete(key)};
    const args=[...(kind==="timeline"?[]:["--"+kind]),input];
    const start=checkpoint
      ?openSharedDocument({file:input,kind,state:checkpoint,binary:exe})
      :launch(exe,args,kind,remove);
    item.ready=start.then(active=>{
      if(active.disconnected)void active.disconnected.then(remove);
      return active;
    }).catch(err=>{remove();throw err});
  }
  item.refs++;
  const active=await item.ready;
  let released=false;
  return {endpoint:Object.freeze(active.endpoint),disconnected:active.disconnected,release:async()=>{
    if(released)return;
    released=true;
    if(--item.refs)return;
    if(checkpoint){
      item.closing=active.release();
      await item.closing;
      return;
    }
    if(active.child.exitCode!==null || active.child.signalCode!==null)return;
    item.closing=deadline(once(active.child,"exit"));
    active.child.kill();
    await item.closing;
  }};
}
// Separate TCP connection per reader. Consumers retain ordered changes following the snapshot.
export async function subscribe(endpoint,kind="timeline") {
  verifyEndpoint(endpoint,kind);
  const socket=connect({host:"127.0.0.1",port:endpoint.port});
  const lines=createInterface({input:socket});
  const events=lines[Symbol.asyncIterator]();
  // Forward connection resets to pending readers even after the initial handshake.
  let failure;
  socket.on("error",err=>{failure=err;lines.close()});
  const close=()=>{lines.close();socket.destroy()};
  const send=req=>{
    const frame=JSON.stringify(req)+"\n";
    if(socket.destroyed || Buffer.byteLength(frame)>1048576)throw Error("Closed connection or oversized request");
    socket.write(frame);
  };
  async function next(){
    const row=await events.next();
    if(failure) throw failure;
    if(row.done)throw Error("Document service disconnected");
    return JSON.parse(row.value);
  }
  try{
    await deadline(once(socket,"connect"));
    send({op:"open",token:endpoint.token});
    const snapshot=await deadline(next());
    if(snapshot.type!=="snapshot" || (snapshot.kind??"timeline")!==kind)throw Error("Unexpected snapshot");
    return {snapshot,send,next,close};
  }catch(err){close();throw err}
}

// Register the complete intended document before permitting new references.
// Keep the daemon connection open until the caller has persisted or closed the draft.
export function draftRegistration(daemon, draftId, kind) {
  if(typeof draftId!=="string" || !draftId.trim() || typeof kind!=="string" || !kind)throw Error("Invalid draft");
  const connection=daemon.welcome;
  if(!connection) throw Error("No active daemon connection");
  const options={requireCapabilities:["documents.draft-assets.v1"],assertWelcome(welcome){
    if(welcome!==connection) throw Error("Daemon reconnected, re-register the complete draft");
  }};
  let tail=Promise.resolve(), closed=false;
  function enqueue(fn) {
    const result=tail.then(fn);
    tail=result.catch(()=>{});
    return result;
  }
  return {
    register(document) {
      if(closed)return Promise.reject(Error("Draft already closed"));
      const bytes=Buffer.from(JSON.stringify(document));
      return enqueue(()=>daemon.call("documents.draft.register",{draftId,kind},bytes,options));
    },
    release(){
      closed=true;
      return enqueue(()=>daemon.call("documents.draft.release",{draftId},undefined,options));
    }
  };
}

// Use a separate subscriber for the saved snapshot. Never drain the UI event stream.
export async function saveToProject({endpoint,kind,userId,id,baseUpdatedAt,revision,models}) {
  if(typeof userId!=="string" || !userId.trim() || typeof id!=="string" || !id.trim() || typeof baseUpdatedAt!=="string" || !baseUpdatedAt.trim()
     || !Number.isSafeInteger(revision) || revision<0 || endpoint?.persistent!==true
     || !["timeline","storyboard","script"].includes(kind)) throw Error("Invalid project save");
  const client=await subscribe(endpoint,kind);
  let snapshot;
  try {
    client.send({op:"read_saved"});
    snapshot=await deadline((async()=>{
      for(;;){
        const msg=await client.next();
        if(msg.type==="saved_snapshot")return msg;
        if(!["changed","saved"].includes(msg.type))throw Error("Unexpected checkpoint response");
      }
    })());
  } finally {client.close()}
  if(snapshot.revision!==revision || !snapshot.document || typeof snapshot.document!=="object"
     || Array.isArray(snapshot.document))throw Error("Stale or invalid checkpoint");
  let document=snapshot.document;
  // Match the native parsers. A project writer expects the inner document.
  if(kind!=="timeline"){
    const rows=kind==="script"?"sections":"shots";
    if(!Array.isArray(document[rows])){
      if(document.id!==undefined && document.id!==id)throw Error("Checkpoint belongs to another project row");
      document=document.document;
    }
    if(!Array.isArray(document?.[rows]))throw Error("Malformed project document");
  }
  const args={userId,id,baseUpdatedAt,document};
  const row=kind==="timeline"?await models.updateTimelineSequence({userId,id,baseUpdatedAt,sequence:{document}}):
    kind==="script"?await models.updateScript(args):await models.updateStoryboard(args);
  if(!row || row.id!==id)throw Error("Project write not confirmed");
  return {row,revision};
}

// Register before exposing a draft to a host. Call update with a complete
// candidate and publish only after it resolves. The old draft remains protected
// if the daemon rejects a missing asset. Use one unique id per live draft.
export async function openAssetDraft({daemon,draftId,kind,document,onError}) {
  if(typeof onError!=="function") throw Error("A draft recovery error handler is required");
  let current=structuredClone(document), active, connection, closed=false;
  let queue=Promise.resolve();
  function enqueue(task){
    const result=queue.then(task);
    queue=result.catch(()=>{});
    return result;
  }
  async function restore(){
    if(connection===daemon.welcome && active)return;
    const welcome=daemon.welcome;
    const registration=draftRegistration(daemon,draftId,kind);
    await registration.register(current);
    if(daemon.welcome!==welcome)throw Error("Connection changed during draft registration");
    active=registration;
    connection=welcome;
  }
  const unsubscribe=daemon.onReconnect(()=>{
    if(!closed)void enqueue(restore).catch(onError);
  });
  async function release(){
    if(closed)return queue;
    closed=true;
    unsubscribe();
    return enqueue(async()=>{
      if(active && connection===daemon.welcome)await active.release();
    });
  }
  try{await enqueue(restore)}catch(error){await release();throw error}
  return {
    get protected(){return !closed && daemon.connected!==false && !!active && connection===daemon.welcome},
    update(next){
      if(closed)return Promise.reject(Error("Draft already closed"));
      const candidate=structuredClone(next);
      return enqueue(async()=>{
        await restore();
        await active.register(candidate);
        if(connection!==daemon.welcome)throw Error("Connection changed during draft update");
        current=candidate;
      });
    },
    release
  };
}
