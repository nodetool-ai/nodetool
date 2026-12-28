import {spawn} from "node:child_process";
import {realpathSync} from "node:fs";
import {dirname,basename,join,resolve} from "node:path";
import {once} from "node:events";
import {connect} from "node:net";
import {createInterface} from "node:readline";
import {
  isSupportedNativeRuntimePlatform,
  nativeRuntimePlatformPackageName,
  resolveDocumentService
} from "@nodetool-ai/native-runtime";
import pkg from "./package.json" with { type: "json" };
const sessions=new Map();
export async function connectDaemon(options) {
  const {DaemonClient}=await import("@nodetool-ai/daemon-client");
  return DaemonClient.connect(options);
}
export function binaryName(platform=process.platform,arch=process.arch) {
  const name=nativeRuntimePlatformPackageName(platform,arch);
  if (!isSupportedNativeRuntimePlatform(platform,arch)) throw Error("Unsupported platform "+name);
  return name;
}
export function resolveDocumentBinary(options={}) {
  const explicit=options?.binary;
  if(explicit!==undefined && (typeof explicit!=="string" || !explicit.trim())) {
    return {
      status:"invalid",
      service:"timeline-document-service",
      source:"explicit",
      executable:typeof explicit==="string"?explicit:undefined,
      assets:{},
      reason:"invalid_override",
      detail:"Explicit timeline-document-service path must be absolute or paired with an absolute invocationDir"
    };
  }
  const resolveOpts={expectedVersion:pkg.version};
  if(options?.invocationDir!==undefined) resolveOpts.invocationDir=options.invocationDir;
  return resolveDocumentService(explicit,resolveOpts);
}
function formatDocumentBinaryError(resolved) {
  if(resolved.status==="invalid") {
    if(resolved.source==="explicit") {
      return Error(`Invalid explicit document service binary (${resolved.reason}): ${resolved.detail}`);
    }
    if(resolved.source==="env") {
      return Error(`Invalid NODETOOL_DOCUMENT_SERVICE_PATH override (${resolved.reason}): ${resolved.detail}`);
    }
    if(resolved.source==="npm-package") {
      return Error(`Incompatible document service package (${resolved.reason}): ${resolved.detail}`);
    }
    return Error(`Invalid document service binary (${resolved.reason}): ${resolved.detail}`);
  }
  if(resolved.reason==="unsupported_target") {
    return Error(`Unsupported platform ${nativeRuntimePlatformPackageName()}`);
  }
  return Error("Incompatible document service package");
}
export function findDocumentBinary(binary,options) {
  const resolveArgs={};
  if(binary!==undefined) resolveArgs.binary=binary;
  if(options?.invocationDir!==undefined) resolveArgs.invocationDir=options.invocationDir;
  const resolved=resolveDocumentBinary(resolveArgs);
  if(resolved.status==="found") return resolved.executable;
  if(
    resolved.status==="invalid" &&
    resolved.source==="npm-package" &&
    (resolved.reason==="protocol_mismatch" || resolved.reason==="version_mismatch")
  ) {
    throw Error("Incompatible document service package");
  }
  return null;
}
export function documentBinary(binary,options) {
  const resolveArgs={};
  if(binary!==undefined) resolveArgs.binary=binary;
  if(options?.invocationDir!==undefined) resolveArgs.invocationDir=options.invocationDir;
  const resolved=resolveDocumentBinary(resolveArgs);
  if(resolved.status==="found") return resolved.executable;
  throw formatDocumentBinaryError(resolved);
}
export function verifyEndpoint(ep,kind) {
  if(ep?.service!=="nodetool-document-service" || ep.protocolVersion!==2 || ep.kind!==kind ||
    !Number.isInteger(ep.port) || ep.port<1 || ep.port>65535 || typeof ep.token!=="string" || !ep.token)
    throw Error("Incompatible document service endpoint");
  return ep;
}
const STDIN_CLOSE_GRACE_MS=1000;
const SIGKILL_ESCALATE_MS=2000;
function deadline(promise,ms=10000) {
  let timer;
  return Promise.race([promise,new Promise((_,fail)=>{timer=setTimeout(()=>fail(Error("Service timeout")),ms)})]).finally(()=>clearTimeout(timer));
}
function terminateChild(child,{waitForStdinClose=false,stdinCloseGraceMs=STDIN_CLOSE_GRACE_MS,sigkillGraceMs=SIGKILL_ESCALATE_MS}={}) {
  if(child.pid===undefined || child.exitCode!==null || child.signalCode!==null) {
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
    return Promise.resolve();
  }
  const exited=once(child,"exit");
  exited.catch(()=>{});
  let graceTimer;
  let escalateTimer;
  let killCheckTimer;
  let rejectKill;
  const killFailed=new Promise((_,reject)=>{rejectKill=reject});
  const tryKill=(sig)=>{
    try {
      const ok=sig===undefined?child.kill():child.kill(sig);
      if(ok===false && child.exitCode===null && child.signalCode===null) {
        return Error(`Failed to send ${sig??"SIGTERM"} to document service child`);
      }
      return null;
    } catch(err) {
      if(err?.code==="ESRCH") return null;
      return err instanceof Error?err:Error(String(err));
    }
  };
  const sendSigkill=()=>{
    if(child.exitCode!==null || child.signalCode!==null) return;
    const killErr=tryKill("SIGKILL");
    if(killErr) {
      killCheckTimer=setTimeout(()=>{
        if(child.exitCode===null && child.signalCode===null) rejectKill(killErr);
      },25);
    }
  };
  const sendKill=()=>{
    if(child.exitCode!==null || child.signalCode!==null) return;
    const termErr=tryKill();
    if(termErr) {
      sendSigkill();
      return;
    }
    escalateTimer=setTimeout(sendSigkill,sigkillGraceMs);
  };
  let closedStdin=false;
  if(child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
    try{
      child.stdin.end();
      closedStdin=true;
    }catch{}
  }
  if(child.exitCode===null && child.signalCode===null) {
    if(waitForStdinClose && closedStdin && stdinCloseGraceMs>0) {
      graceTimer=setTimeout(sendKill,stdinCloseGraceMs);
    } else {
      sendKill();
    }
  }
  const timeoutMs=Math.max(10000,(waitForStdinClose?stdinCloseGraceMs:0)+sigkillGraceMs+5000);
  return deadline(Promise.race([exited,killFailed]),timeoutMs).finally(()=>{
    clearTimeout(graceTimer);
    clearTimeout(escalateTimer);
    clearTimeout(killCheckTimer);
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
  });
}
async function launch(binary,args,kind,onExit) {
  const shared=args.includes("--shared");
  const exitOnStdinClose=args.includes("--exit-on-stdin-close");
  const child=spawn(binary,args,{
    stdio:shared?["ignore","pipe","ignore"]:["pipe","pipe","pipe"],
    windowsHide:true,
    detached:shared
  });
  child.stdin?.on("error",()=>{});
  child.stderr?.resume();
  let resolveDisconnected;
  const disconnected=shared?undefined:new Promise(resolve=>{resolveDisconnected=resolve});
  let resolveExitConfirmed;
  const exitConfirmed=new Promise(resolve=>{resolveExitConfirmed=resolve});
  let exitSettled=false;
  const confirmExit=(code,signal)=>{
    if(exitSettled) return;
    exitSettled=true;
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
    onExit();
    resolveDisconnected?.({code,signal});
    resolveExitConfirmed({code:code??null,signal:signal??null});
  };
  child.once("exit",confirmExit);
  child.once("close",confirmExit);
  const stdout=createInterface({input:child.stdout});
  try {
    const [line]=await deadline(Promise.race([once(stdout,"line"),once(child,"close").then(()=>{throw Error("Service exited during launch")})]));
    const endpoint=verifyEndpoint(JSON.parse(line),kind);
    if(endpoint.persistent!==args.includes("--state")) throw Error("Unexpected persistence mode");
    if(shared){child.stdout.destroy();child.unref()}
    else{child.stdout.resume()}
    return {child,endpoint,disconnected,exitConfirmed,exitOnStdinClose};
  } catch(error) {
    stdout.close();
    child.stdout?.destroy();
    child.stderr?.destroy();
    let terminationError;
    try {
      await terminateChild(child,{waitForStdinClose:exitOnStdinClose});
      if(child.pid!==undefined && child.exitCode===null && child.signalCode===null) {
        terminationError=Error("Document service child exit was not confirmed");
      }
    } catch(err) {
      terminationError=err instanceof Error?err:Error(String(err));
    }
    if(terminationError) {
      if(child.pid===undefined || child.exitCode!==null || child.signalCode!==null) {
        confirmExit(child.exitCode,child.signalCode);
      }
      const startupMsg=error instanceof Error?error.message:String(error);
      const combined=Error(
        `${startupMsg} (child termination unconfirmed: ${terminationError.message})`,
        {cause:error}
      );
      combined.terminationError=terminationError;
      combined.startupError=error;
      combined.terminationUnconfirmed=true;
      combined.exitConfirmed=exitConfirmed;
      throw combined;
    }
    throw error;
  }
  finally {stdout.close()}
}
// The C++ owner publishes its endpoint only inside a private per-user directory.
// A live subscription keeps the shared process alive even after its launcher exits.
export async function openSharedDocument({file,kind="timeline",state,binary,invocationDir}) {
  if(!state || !["timeline","storyboard","script"].includes(kind)) throw Error("Persistent session required");
  const input=realpathSync(file);
  const checkpoint=join(realpathSync(dirname(resolve(state))),basename(resolve(state)));
  if(input===checkpoint) throw Error("Use a separate checkpoint");
  const exe=realpathSync(documentBinary(binary,invocationDir!==undefined?{invocationDir}:undefined));
  const args=["--shared",...(kind==="timeline"?[]:["--"+kind]),input,"--state",checkpoint];
  const {endpoint}=await launch(exe,args,kind,()=>{});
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

// Pool handles locally. The C++ process arbitrates all persistent sessions across hosts
// unless `shared: false` selects a process-owned `--state` child that terminates on release.
export async function openDocument({file,kind="timeline",state,binary,invocationDir,endpoint,shared}) {
  if(!["timeline","storyboard","script"].includes(kind)) throw Error("Unknown document kind");
  if(endpoint) {
    if(file||state||binary||invocationDir!==undefined||shared!==undefined) throw Error("Attach using endpoint only");
    return {endpoint:verifyEndpoint(endpoint,kind),release:async()=>{}};
  }
  if(shared===true && !state) throw Error("Persistent session required");
  const input=realpathSync(file);
  const checkpoint=state?join(realpathSync(dirname(resolve(state))),basename(resolve(state))):null;
  if(input===checkpoint) throw Error("Use a separate checkpoint");
  const useShared=Boolean(checkpoint) && shared!==false;
  const exe=realpathSync(documentBinary(binary,invocationDir!==undefined?{invocationDir}:undefined));
  const key=input;
  let item=sessions.get(key);
  if(item?.closing){await item.closing;return openDocument({file,kind,state,binary,invocationDir,shared})}
  if(item && (item.kind!==kind||item.exe!==exe||item.checkpoint!==checkpoint||item.shared!==useShared)) throw Error("Incompatible active session");
  const remove=()=>{if(sessions.get(key)===item)sessions.delete(key)};
  if(!item){
    item={refs:0,kind,exe,checkpoint,shared:useShared};
    sessions.set(key,item);
    const args=[
      ...(kind==="timeline"?[]:["--"+kind]),
      input,
      ...(checkpoint?["--state",checkpoint]:[]),
      ...(useShared?[]:["--exit-on-stdin-close"])
    ];
    const start=useShared
      ?openSharedDocument({file:input,kind,state:checkpoint,binary:exe})
      :launch(exe,args,kind,remove);
    item.ready=start.then(active=>{
      if(active.disconnected)void active.disconnected.then(remove);
      return active;
    }).catch(err=>{
      if(useShared || (!err?.terminationUnconfirmed && !err?.terminationError))remove();
      throw err;
    });
  }
  item.refs++;
  const active=await item.ready;
  let released=false;
  return {endpoint:Object.freeze(active.endpoint),disconnected:active.disconnected,release:async()=>{
    if(released)return;
    released=true;
    if(--item.refs)return;
    if(useShared){
      item.closing=active.release().finally(remove);
      await item.closing;
      return;
    }
    item.closing=terminateChild(active.child,{waitForStdinClose:active.exitOnStdinClose})
      .then(()=>{
        if(active.child.pid!==undefined && active.child.exitCode===null && active.child.signalCode===null) {
          throw Error("Document service child exit was not confirmed");
        }
        remove();
      })
      .catch(err=>{
        const terminationError=err instanceof Error?err:Error(String(err));
        if(active.child.pid===undefined || active.child.exitCode!==null || active.child.signalCode!==null) {
          remove();
          throw terminationError;
        }
        terminationError.terminationError=terminationError;
        terminationError.terminationUnconfirmed=true;
        terminationError.exitConfirmed=active.exitConfirmed;
        throw terminationError;
      });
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
