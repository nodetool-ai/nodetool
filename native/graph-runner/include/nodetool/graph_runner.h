// In-process NodeTool graph runner. One worker thread owns the JavaScript
// engine and the loaded guest bundle, and runs submitted graphs one at a time
// in that context. Every method is thread-safe.
#pragma once

#include "nodetool/context_options.h"
#include "nodetool/host_lanes.h"
#include "nodetool/live_session.h"
#include "nodetool/provider_jobs.h"
#include "nodetool/sqlite_connections.h"
#include "nodetool/sqlite_schema_guard.h"
#include "nodetool/supervisor_options.h"

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace nodetool::jobs {
// The counters that bound host jobs across runners
// (native/jobs/include/nodetool/jobs/admission.h). Opaque to embedders.
class AdmissionLedger;
}  // namespace nodetool::jobs

namespace nodetool {
// nodetool/core/folder_roots.h: a folder set the embedder replaces at run time.
class FolderRoots;
}  // namespace nodetool

namespace gr {

// The alias of nodetool/module_runtime.h.
using FolderRoots = nodetool::FolderRoots;

// The GPU the WebGPU image nodes run their shader modules on
// (src/host/gpu.cpp, through wgpu-native). Without it, or in a build with
// NODETOOL_GRAPH_RUNNER_GPU off, those nodes fail with "WebGPU is not
// available" and the reason.
// A GPU-texture output read back for an embedder that shows it in its own
// process: straight-alpha RGBA8, width * height * 4 bytes.
struct OutputImage {
  // The run label the texture belongs to, the guest's job id.
  std::string run;
  uint32_t width = 0;
  uint32_t height = 0;
  std::vector<uint8_t> rgba;
};

struct GpuOptions {
  bool enabled = false;
  // wgpu-native backends: "primary" (Vulkan, Metal, DX12), "vulkan",
  // "metal", "dx12", "gl" or "all".
  std::string backends = "primary";
  // Use only a software adapter, such as lavapipe or WARP. Otherwise a
  // hardware adapter is preferred and a software one is the fallback.
  bool softwareOnly = false;
  // Takes a GPU-texture output as pixels and returns the URI messages carry
  // in its place, such as a key into the embedder's own image store. Called
  // on the runner thread, once per texture. Unset, or returning "", the
  // output leaves the runner as base64 PNG data.
  std::function<std::string(OutputImage)> outputImages;
  // When false (default) and `outputImages` is unset, only terminal output
  // messages (output_update, job_update/summary) trigger GPU->CPU readback and
  // PNG encoding; intermediate node_update / generation_complete messages strip
  // the host texture handle without stalling the GPU pipeline. Set true (or
  // provide `outputImages`) to read back every intermediate GPU node's pixels.
  bool readbackIntermediate = false;
};

// Admission limits of native host jobs (docs/plans/graph-runner-async-host.md,
// section 4.7). Every job, its copied inputs, its worst-case output and its
// undrained result count against its run and its admission ledger until the
// result is disposed. A job that exceeds a byte limit fails. One that waits
// for capacity starts later, in submission order. Bytes handed to JavaScript
// without a copy count against the JavaScript limits until the garbage
// collector frees their buffer. 0 keeps a default, and a larger value is
// clamped to it: configuration may only lower a limit.
struct HostJobLimits {
  // Per run: 1 GiB and 64 operations.
  uint64_t runBytes = 0;
  size_t runOperations = 0;
  // Per runner, across its runs: 1 GiB.
  uint64_t runnerJavaScriptBytes = 0;
};

// The limits shared by every runner given the same admission ledger:
// 4 GiB, 256 operations and 4 GiB in JavaScript by default. 0 keeps a
// default, and a larger value is clamped to it.
struct AdmissionLimits {
  uint64_t bytes = 0;
  size_t operations = 0;
  uint64_t javaScriptBytes = 0;
};

// A new admission ledger with `limits`. Give it to every runner that should
// share them through HostOptions::admissionLedger.
std::shared_ptr<nodetool::jobs::AdmissionLedger> newAdmissionLedger(AdmissionLimits limits = {});

// What the embedder lets node code reach: storage, files, secrets and
// devices. Each host capability (src/host/) reads its own fields. The
// defaults grant nothing.
struct HostOptions {
  host::ContextOptions context;
  // The run's workspace directory. Node code reads and writes files here
  // through context.workspace and node:fs, context.workspaceDir names it,
  // and relative paths resolve against it. Empty: the run has no workspace
  // and relative file operations are unavailable. Must exist.
  std::string workspaceDir;
  // Directory where node code may keep SQLite database files
  // (better-sqlite3, sqlite-vec). Relative database paths resolve inside it,
  // and a path that leaves it, through `..` or a symbolic link, is refused.
  // Also writable through node:fs. Empty grants in-memory databases only.
  std::string sqliteDirectory;
  // Optional schema version guard for shared SQLite databases (Decision D4).
  // When `expectedVersion` is non-empty, opening a matching file-backed
  // database refuses any existing database whose applied schema version differs
  // or lacks migration tracking, while allowing a fresh empty or matching DB.
  SqliteSchemaGuard sqliteSchemaGuard;
  // Every database file the guest opens runs with PRAGMA query_only on, and
  // the guest cannot turn it off. In-memory databases stay writable. For read-only service instances.
  bool sqliteQueryOnly = false;
  // The process that holds `writer.lock` for the database and started this
  // process to open it (docs/plans/native-apps/daemon.md, section 8). The
  // managed database exclusion of section 10 treats that holder as this
  // process. 0: no such process, so every other live holder excludes the
  // database. Only nodetool-migrate sets it, to its parent, after it has
  // compared the holder record with that parent.
  long long sqliteOwnerPid = 0;
  // When set, the sqlite capability registers each open connection here, so
  // the embedder can interrupt a running statement from another thread.
  // Shared: the embedder keeps it to interrupt, the capability to register.
  std::shared_ptr<SqliteConnections> sqliteConnections;
  // Directories node code may read but not write: absolute paths and
  // file:// media refs below them load. Paths outside the workspace and
  // these directories are refused, symlinks included.
  std::vector<std::string> readRoots;
  // Directories node code may read and write, with no reserved `.nodetool/`:
  // the project folders that a service module's folders need is granted.
  std::vector<std::string> writeRoots;
  // Folders beside readRoots and writeRoots that the embedder replaces while
  // the guest runs (docs/plans/native-apps/daemon.md, D13). The `files` and
  // `folders` capabilities read the current set at every operation and
  // confine to it, as they do to the fixed roots. Null: the roots are fixed.
  // Shared: the embedder replaces the set, the capabilities read it.
  std::shared_ptr<FolderRoots> dynamicReadRoots;
  std::shared_ptr<FolderRoots> dynamicWriteRoots;
  // The asset store: `asset://<id>` and `/api/storage/<key>` refs read from
  // it, and context.createAsset writes `<id>.<ext>` into it. Empty: those
  // refs do not resolve and createAsset fails as it does without a database.
  std::string assetDir;
  // Shipped sample media: `package://<pkg>/<path>` refs read <dir>/<pkg>/<path>,
  // read-only. A path with `..`, a leading `/` or a symlink below the
  // directory is refused. Empty: package:// refs fail with an error.
  std::string packageAssetsDir;
  // Optional offline package-media cache directory holding content-addressed
  // objects named `<sha256><ext>` referenced by `<packageAssetsDir>/<pkg>.media.json`.
  // Used read-only when `<packageAssetsDir>/<pkg>/<path>` is absent, with the
  // same symlink, hardlink, confinement, and byte-size checks.
  std::string packageMediaCacheDir;
  // Read-only resources the guest build keeps out of the bundle: fonts,
  // tokenizer ranks, encoding tables and WebAssembly modules, which the
  // guest reads on first use through `__host.bundleAssets`. Empty: the
  // runner uses defaultBundleAssetsDir(bundlePath) when that directory
  // exists, and grants none otherwise.
  std::string bundleAssetsDir;
  // After the load, write the node type snapshot of a bundle with lazy node
  // modules to <bundleAssetsDir>/types.json. A later load of the same build
  // then evaluates those modules on first use. Set by the compile command,
  // on a load that must evaluate every module, so remove types.json first.
  bool writeTypeSnapshot = false;
  // Keep a second loaded context while the runner is idle, so a run after a
  // discarded context starts at once instead of after a bundle load. Costs
  // one idle JavaScript heap.
  bool spareContext = true;
  // Every provider id resolves to the runtime's FakeProvider in the guest, one
  // instance per id, and the context's provider:* and prediction:* grants are
  // dropped from both grant maps. Provider calls then reach no grant, secret
  // or network. For running example workflows offline.
  bool fakeProviders = false;
  // Provider endpoint jobs (nodetool/provider_jobs.h). When set, the runner
  // grants provider:<id>:jobs:put, start, next and close for each id in
  // providerJobProviders, next on the asynchronous transport. Each job and
  // upload belongs to the run in progress: the runner creates a RunIdentity
  // for each run, stamps jobs and uploads with it, refuses a request that
  // names another run, and calls retireRun with it after the run's terminal
  // job_update, before the next run starts. Runs with the same job id, in
  // this runner or another sharing the object, stay apart. A ProviderJobs
  // built without a lane runs its jobs on the process network lane, also
  // with inlineHostJobs. Not granted with fakeProviders. Shared: the
  // embedder may keep it to stop jobs or read stats(), share it between
  // runners, and the runner holds it until it is destroyed.
  std::shared_ptr<host::ProviderJobs> providerJobs;
  std::vector<std::string> providerJobProviders;
  // The model service of a NodeTool daemon (docs/plans/native-apps/daemon.md,
  // section 10). When set, the guest opens no model database: every model
  // method of the context is a daemon request through this function, as the
  // host function `models.call` on the asynchronous context transport, so it
  // counts against ContextOptions::maxCalls and maxPayloadBytes. The context's
  // modelOptionsJson is replaced, and a databasePath in it is dropped.
  // `paramsJson` is the request params, `payload` the request payload, empty
  // for none. `done` gets {"result": ..., "payload": ...} of the response, or
  // with ok false {"code": ..., "message": ...} of the refusal. It may run on
  // any thread, once. The signature holds standard types only, and
  // nodetool::daemon::modelCall(client) makes a function of it, so the app
  // passes its own connection and the run gets the app's grants.
  // The function and what it captures live until the last call has ended,
  // which can be after the runner is destroyed, so it must own what it uses.
  using ModelCallDone = std::function<void(bool ok, std::string body)>;
  using ModelCall =
      std::function<void(std::string method, std::string paramsJson, std::string payload, ModelCallDone done)>;
  ModelCall modelCall;
  // The local file of an asset, for a run with modelCall: the host function
  // `assets.localPath`. `done` gets the absolute path, or an empty string when
  // the asset has no local file. The app answers from its MediaStore leases
  // and keeps the lease while the run reads the file. The path must lie in
  // readRoots, assetDir or the workspace, because the files capability
  // confines the read. Unset: asset refs resolve through assetDir only.
  // Lifetime as for modelCall.
  using AssetLocalPath = std::function<void(std::string uri, std::function<void(std::string path)> done)>;
  AssetLocalPath assetLocalPath;
  // What context.getSecret(key) returns. Keys not listed read as null.
  std::map<std::string, std::string> secrets;
  // Let media refs load http(s) URLs. Only https to a public address is
  // fetched, every redirect and connected address is checked, as
  // safeFetch does in @nodetool-ai/runtime. Off: such refs load no bytes.
  bool allowHttpFetch = false;
  GpuOptions gpu;
  // Native media requires explicit file and encoder grants.
  bool allowMedia = false;
  std::vector<std::string> mediaEncoders;
  // Allowlisted external executables for the `exec` capability
  // (src/host/exec.cpp): maps a logical program id (for example "blender",
  // "yt-dlp", "nodetool-timeline") to a verified absolute binary path.
  // Empty grants no subprocess execution.
  std::unordered_map<std::string, std::string> execPrograms;
  // Optional scratch directory the `exec` capability permits as a working
  // directory (in addition to workspaceDir, writeRoots and readRoots).
  std::string execScratchDir;
  // Kernel result cache and durable deliveries. Empty keeps state in memory.
  // Persistence grants access only to execution-state.sqlite in this directory.
  std::string executionStateDirectory;
  std::vector<std::string> cacheNodeTypes;
  bool durableInboxes = false;
  // No decide callback grants no supervision. Effects are unknown by default.
  SupervisorOptions supervisor;
  // Threads of the process-wide lanes that run native host jobs: CPU work,
  // file I/O and network calls. 0 picks the default: min(4, cores - 1) and
  // at least 1 for CPU, 8 for I/O, and ProviderJobs::Limits::maxJobs for the
  // network. The first threaded runner of the process sets the sizes, and
  // later runners share those lanes as they are. A lane starts its threads
  // when it gets jobs. shutdownHostLanes() (nodetool/host_lanes.h) ends them.
  size_t cpuThreads = 0;
  size_t ioThreads = 0;
  size_t networkThreads = 0;
  // Runs native host jobs on the runner thread as they are submitted,
  // instead of on the lanes. Results still settle as macrotasks, but a
  // cancelled run cannot end at its deadline while a job runs.
  bool inlineHostJobs = false;
  // Admission limits of host jobs, threaded and inline alike.
  HostJobLimits hostJobLimits;
  // The guest engine's heap limit in bytes. A guest allocation past it
  // raises an out-of-memory error. 0: the engine default (4 GiB).
  size_t javaScriptHeapBytes = 0;
  // The ledger whose limits this runner shares with every other runner given
  // the same one (newAdmissionLedger). Unset: the runner creates a private
  // ledger with the default limits. Shared: every runner given it, and every
  // reservation and JavaScript buffer charged to it, which can outlive the
  // runner, keep it alive.
  std::shared_ptr<nodetool::jobs::AdmissionLedger> admissionLedger;
};

// Structured outcome of GraphRunner::call() / GraphRunner::callAsync().
//
// Thread affinity: none. A plain value moved across threads.
struct ServiceCallResult {
  enum class Status {
    // The guest service handler resolved with a JSON value.
    Ok,
    // The runner is stopping or was destroyed before the call finished.
    Stopped,
    // The call was cancelled (or timed out) before finishing.
    Cancelled,
    // The runner failed to load, has no service dispatcher, or the handler
    // threw/rejected/stalled.
    Error,
  };

  Status status = Status::Error;
  // JSON payload returned by the guest service when ok().
  std::string json;
  // Machine-readable error code when !ok() (for example "runner_stopped",
  // "runner_unavailable", "call_cancelled", "call_timeout",
  // "service_not_supported", "service_error", "reentrant_call", or the JS
  // Error's `.code` property such as "not_granted" or "SQLITE_SCHEMA").
  std::string errorCode;
  // Human-readable error message when !ok().
  std::string errorMessage;

  bool ok() const noexcept { return status == Status::Ok; }
  explicit operator bool() const noexcept { return ok(); }
};

namespace detail {
struct GraphRunnerAccess;
}

class GraphRunner {
public:
  // One ProcessingMessage as a JSON object. While the runner is active, called
  // on the worker thread. If a job is rejected after shutdown has begun or
  // cancelled while still queued, the terminal cancelled message is delivered
  // synchronously on the calling thread instead of dispatching to a stopped or
  // non-active worker.
  // Every submitted job gets one job_update whose status is completed,
  // failed or cancelled. When the run collected outputs, a second job_update
  // with the same status follows it, as from the server: the job summary,
  // whose `result.outputs` lists the values of every node without outgoing
  // data edges, keyed by node name.
  // `last` is true on the job's final message, after which the handler is
  // not called again.
  using MessageHandler = std::function<void(const std::string& message, bool last)>;
  // Called once when a callAsync() request finishes. Runs on the worker thread
  // for accepted calls; if callAsync() is invoked after shutdown has begun,
  // runs synchronously on the calling thread with Status::Stopped.
  using ServiceCallHandler = std::function<void(ServiceCallResult result)>;

  // Starts the worker, which loads the bundle (guest.js source or guest.bin
  // bytecode) in the background.
  explicit GraphRunner(std::string bundlePath, HostOptions options = {});
  // Cancels queued and running jobs, whose handlers receive their cancelled
  // job_update, and joins the worker.
  ~GraphRunner();
  GraphRunner(const GraphRunner&) = delete;
  GraphRunner& operator=(const GraphRunner&) = delete;

  // True once the bundle is loaded. False while loading, after a failed
  // load, and while a discarded context reloads.
  bool ready() const;
  // Why the last load failed, or empty.
  std::string loadError() const;
  // Waits until the first load finishes or `timeoutMs` passes. Returns ready().
  bool waitUntilLoaded(int timeoutMs) const;
  // Node types the loaded guest runs. Empty until the first load succeeds.
  // A type whose code reaches an export the native runner lacks (the
  // bundle's node requirements) is not among them.
  std::vector<std::string> supportedNodeTypes() const;
  // Empty when the runner is ready and can run every node and edge of
  // `graphJson` ({nodes, edges}). Otherwise the reason it cannot.
  std::string unsupportedReason(const std::string& graphJson) const;
  bool canRun(const std::string& graphJson) const { return unsupportedReason(graphJson).empty(); }

  // Queues a run. paramsJson and triggerEventJson may be empty.
  // triggerEventJson carries {node_id, payload} for one delivered event.
  // Jobs run in submission order.
  void submit(std::string jobId, std::string workflowId, std::string graphJson,
              std::string paramsJson, MessageHandler onMessage, std::string triggerEventJson = {});
  // Cancels a queued or running job. Returns false for an unknown or
  // finished job.
  bool cancel(const std::string& jobId);
  // Hands a live property change to the running job: node `nodeId` takes
  // the values of the JSON object `propertiesJson`, as from the server's
  // update_node_properties command. A node whose run() reads its properties
  // for each block uses them from its next block. The worker applies the
  // change between two steps of the run. Returns true when the change was
  // queued for the running job. Returns false, and changes nothing, for a
  // job that is not running, a cancelled job, an empty node id, and JSON
  // that is not an object. A node that is unknown or takes no live change
  // drops it: the caller's graph holds the value for the next run.
  bool updateNodeProperties(const std::string& jobId, const std::string& nodeId,
                            const std::string& propertiesJson);

  // Invokes a registered guest service handler (`__nodetool.callService`)
  // outside a workflow job on the runner's worker thread, with the runner's
  // I/O and network host lanes bound. `service` names the service (for example
  // "db.assets.list") and `requestJson` is the JSON payload (empty becomes
  // "null"). For accepted calls, `onResult` is called once on the worker
  // thread and a non-zero call id is returned for cancelCall(). If shutdown
  // has already begun, the request is rejected immediately without enqueuing:
  // `onResult` is invoked synchronously on the calling thread with
  // Status::Stopped ("runner_stopped") and 0 is returned.
  uint64_t callAsync(std::string service, std::string requestJson,
                     ServiceCallHandler onResult);
  // Synchronous form of callAsync(): blocks the calling thread until the
  // service call completes, or until `timeoutMs` elapses when timeoutMs >= 0
  // (in which case it cancels the call and returns Cancelled with code
  // "call_timeout"). Must not be called on the runner's own worker thread.
  ServiceCallResult call(std::string service, std::string requestJson = {},
                         int timeoutMs = -1);
  // Cancels a queued or running service call started by callAsync(). Returns
  // false for an unknown or already finished call.
  bool cancelCall(uint64_t callId);

  // Opens a realtime LiveSession sharing this runner's worker thread and GPU
  // device (design section 14.1, RT-F50). This GraphRunner must outlive the
  // returned LiveSession. Returns nullptr and sets `error` if the session
  // cannot be opened.
  std::unique_ptr<LiveSession> openLive(LiveOptions options, std::string* error = nullptr);

  // How many times a context was loaded. A run that leaves the context in an
  // unknown state replaces it, which increments this.
  int contextLoads() const;

  // How many garbage collections ran after service calls.
  int idleCollections() const;

private:
  friend struct detail::GraphRunnerAccess;
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

// Compiles guest bundle source to bytecode for this build's engine. The
// result is valid only for the same engine build. Throws std::runtime_error.
std::vector<uint8_t> compileBundle(const std::string& source, const std::string& filename);

// The resource directory guest/build.mjs writes next to a bundle:
// <dir>/<stem>.assets for <dir>/<stem>.js and <dir>/<stem>.bin alike.
std::string defaultBundleAssetsDir(const std::string& bundlePath);

// Whether `bundle` is bytecode written by compileBundle().
bool isBundleBytecode(const std::vector<uint8_t>& bundle);

// Installs the default public-HTTPS `http:request` binary async operation on
// `options.context`, backed by nodetool_net under the safeFetch egress policy
// (HTTPS to public hosts only, every redirect hop and connected socket address
// verified). Supports GET, HEAD, POST, PUT, PATCH, DELETE and OPTIONS with
// custom headers and text or binary bodies. Returns false when libcurl is
// unavailable or `http:request` is already granted.
bool installSafeHttpRequest(HostOptions& options);

}  // namespace gr
