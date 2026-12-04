#include "writer_owner.h"

#include "server_probe.h"

#include <nodetool/documents/server.h>
#include <nodetool/net/egress.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <stop_token>
#include <string>
#include <string_view>
#include <system_error>
#include <thread>
#include <utility>
#include <variant>
#include <vector>

namespace nodetool::documents::local::internal {
namespace {

using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

constexpr int kMaxFailoverAttempts = 6;
constexpr std::chrono::milliseconds kServerSettleGrace{150};
constexpr std::chrono::milliseconds kDefaultTransitionTimeout{5000};
constexpr std::chrono::milliseconds kLockRetryInitial{10};
constexpr std::chrono::milliseconds kLockRetryMax{50};

std::string pathToUtf8(const std::filesystem::path& path) {
    const auto u8 = path.u8string();
    return {reinterpret_cast<const char*>(u8.data()), u8.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}

template<class T> Op<T> failed(Error error) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}

std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

Bytes bytesOf(const std::string& text) {
    std::vector<std::byte> out(text.size());
    if (!text.empty()) {
        std::memcpy(out.data(), text.data(), text.size());
    }
    return Bytes(std::move(out));
}

// A row's revision, camelCase or, for a workflow row, snake_case.
Revision revisionOf(const Json& row) {
    Revision revision;
    if (row.contains("updatedAt") && row["updatedAt"].is_string()) revision.updatedAt = row["updatedAt"];
    else if (row.contains("updated_at") && row["updated_at"].is_string()) revision.updatedAt = row["updated_at"];
    const char* versionKey = row.contains("schemaVersion") ? "schemaVersion" : "schema_version";
    if (row.contains(versionKey) && row[versionKey].is_number_integer()) revision.schemaVersion = row[versionKey];
    return revision;
}

bool granted(const std::vector<DocumentKind>& kinds, DocumentKind kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

Result<std::string> buildLocalSaveInput(const SaveRequest& request) {
    const Json body = Json::parse(textOf(request.body), nullptr, false);
    if (body.is_discarded() || !body.is_object()) {
        return Error{Errc::Invalid, "save input is not a JSON object", {}};
    }
    Json input = request.kind == DocumentKind::Workflow ? Json{{"body", body}} : body;
    input["kind"] = saveKindName(request.kind);
    input["id"] = request.id;
    input["baseUpdatedAt"] = request.base.updatedAt;
    input["mutationId"] = request.mutationId;
    input["editingInstance"] = request.editingInstance;
    return input.dump();
}

// Returns true when a server failure indicates server loss or an ambiguous mid-flight outcome
// eligible for Server -> Local failover and idempotent replay.
bool isServerFailoverError(const Error& err, bool callerCancelled, bool shuttingDown) noexcept {
    if (callerCancelled || shuttingDown) return false;
    if (err.code == Errc::Offline || err.code == Errc::Timeout || err.code == Errc::WrongServer) {
        return true;
    }
    if (err.code == Errc::Internal && err.retryable) {
        return true;
    }
    // Cancelled when neither caller nor LocalDocuments requested stop means the old server
    // backend was stopped by a live transition while this request was in flight.
    return err.code == Errc::Cancelled;
}

// Non-allocating stop callback functor that cancels an inner operation without
// touching its own storage after cancel() unwinds.
struct CancelInnerOp {
    std::weak_ptr<nodetool::detail::TaskState> inner;
    void operator()() const {
        if (auto state = inner.lock()) state->cancel(false);
    }
};

// Links `op` to `out`, forwarding caller stop requests to `op` while keeping the
// stop callback lifetime TSan-safe (constructed solely on the calling thread, destroyed
// once both `linkOp` and the completion callback release `stopGuard`).
template<class A, class B, class F> void linkOp(Op<A> op, Completion<B> out, F onResult) {
    using Callback = std::stop_callback<CancelInnerOp>;
    // Shared between the calling frame and the forward lambda so the callback lives
    // until both finish without concurrent reads/writes of the optional.
    auto stopGuard = std::make_shared<std::optional<Callback>>();
    auto inner = std::move(op).forward([out, stopGuard, onResult = std::move(onResult)](Result<A> value) mutable {
        onResult(std::move(value), out);
    });
    stopGuard->emplace(out.stopToken(), CancelInnerOp{std::move(inner)});
}

Result<std::shared_ptr<Documents>> openLoopbackServer(std::string baseUrl, std::string expectedInstance,
                                                      std::string token, DocumentGrants grants) {
    const auto route = nodetool::net::EgressPolicy::loopbackOnly()->classify(baseUrl);
    if (route.kind == nodetool::net::EgressRoute::Kind::Refused) {
        return Error{Errc::Invalid, "local server routing refuses non-loopback URL", "localServerBaseUrl"};
    }
    server::ServerOptions opts;
    opts.baseUrl = std::move(baseUrl);
    opts.expectedInstance = std::move(expectedInstance);
    opts.token = std::move(token);
    opts.connections = 4;
    opts.workThreads = 2;
    auto opened = server::open(std::move(opts), std::move(grants));
    if (!opened) return opened.error();
    return std::shared_ptr<Documents>(std::move(opened).value());
}

Result<WriterLock> acquireWriterLockWithRetry(const std::filesystem::path& dataDir, const std::string& instanceId,
                                              Clock::time_point retryDeadline, std::stop_token stop) {
    std::mutex sleepMutex;
    std::condition_variable_any sleepCv;
    auto backoff = kLockRetryInitial;
    for (;;) {
        if (stop.stop_requested()) {
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        auto acquired = WriterLock::acquire(dataDir, instanceId);
        if (acquired) return acquired;
        if (acquired.error().code != Errc::Busy) return acquired.error();
        const auto now = Clock::now();
        if (now >= retryDeadline) return acquired.error();
        const auto nextWake = std::min(retryDeadline, now + backoff);
        {
            std::unique_lock lock(sleepMutex);
            (void)sleepCv.wait_until(lock, stop, nextWake, [] { return false; });
        }
        backoff = std::min(kLockRetryMax, backoff * 2);
    }
}

Result<std::shared_ptr<WriteLane>> openLockedWriteLane(
    const LocalOptions& options, const std::filesystem::path& dataDir, const std::filesystem::path& canonicalDb,
    const std::string& ownerId, const std::string& instanceId,
    std::optional<Clock::time_point> retryDeadline = std::nullopt, std::stop_token stop = {},
    std::function<void(std::string_view, std::stop_token)> beforeJobHook = {}) {
    auto acquired = retryDeadline
                        ? acquireWriterLockWithRetry(dataDir, instanceId, *retryDeadline, std::move(stop))
                        : WriterLock::acquire(dataDir, instanceId);
    if (!acquired) return acquired.error();
    WriteLaneOptions writeOpts{options.writeBytecode, options.writeManifest, canonicalDb,
                               ownerId,               options.writeHeapBytes, options.projectFolders,
                               std::move(beforeJobHook)};
    auto lane = WriteLane::open(std::move(writeOpts), std::move(acquired).value());
    if (!lane) return lane.error();
    return std::shared_ptr<WriteLane>(std::move(lane).value());
}

// Deferred operations held across a transition barrier or Server -> Local replay.
struct PendingSave {
    SaveRequest request;
    Completion<SaveResult> completion;
    int attempt = 0;
};

struct PendingLoad {
    DocumentKind kind = DocumentKind::Timeline;
    std::string id;
    Priority priority = Priority::Interactive;
    Completion<DocumentEnvelope> completion;
    int attempt = 0;
};

struct PendingCreate {
    DocumentKind kind = DocumentKind::Timeline;
    Bytes input;
    Completion<DocumentEnvelope> completion;
};

struct PendingRemove {
    DocumentKind kind = DocumentKind::Timeline;
    std::string id;
    Completion<void> completion;
};

struct PendingWriteCall {
    std::string procedure;
    std::string input;
    Priority priority = Priority::Interactive;
    Completion<Bytes> completion;
};

struct PendingServerTrpc {
    std::string procedure;
    std::string input;
    bool mutation = false;
    Completion<std::string> completion;
};

using PendingOp = std::variant<PendingSave, PendingLoad, PendingCreate, PendingRemove, PendingWriteCall, PendingServerTrpc>;

void failPending(PendingOp& op, Error err) {
    std::visit([&err](auto& item) { item.completion.complete(std::move(err)); }, op);
}

// Tracks one active ServerDocuments backend and its in-flight operation count.
// `inFlight` is guarded by WriterOwner::Core::stateMutex.
struct ServerSlot {
    ServerSlot(std::shared_ptr<Documents> docsPtr, std::uint64_t slotEpoch, std::string url, std::string secret)
        : docs(std::move(docsPtr)), epoch(slotEpoch), baseUrl(std::move(url)), instanceSecret(std::move(secret)) {}

    // Shared with in-flight server continuations (independent lifetimes from WriterOwner).
    std::shared_ptr<Documents> docs;
    const std::uint64_t epoch = 0;
    const std::string baseUrl;
    const std::string instanceSecret;
    std::size_t inFlight = 0;  // guarded by WriterOwner::Core::stateMutex
};

enum class CommandKind : std::uint8_t { Reprobe, SwitchToServer, SwitchToLocal };

// One-shot rendezvous between a synchronous transition caller and the coordinator thread.
// Thread-safe: `mutex` guards `done`, `abandoned`, and `result`.
struct CommandSlot {
    CommandKind kind = CommandKind::Reprobe;
    std::string baseUrl;
    std::string expectedInstance;
    Clock::time_point deadline = Clock::now();

    std::mutex mutex;
    std::condition_variable cv;
    bool done = false;                         // guarded by mutex
    bool abandoned = false;                    // guarded by mutex
    std::optional<Result<BackendMode>> result; // guarded by mutex
};

void completeCommand(CommandSlot& slot, Result<BackendMode> result) {
    {
        std::lock_guard lock(slot.mutex);
        if (slot.done) return;
        slot.result.emplace(std::move(result));
        slot.done = true;
    }
    slot.cv.notify_all();
}

} // namespace

// Thread-safe shared state backing WriterOwner, the coordinator thread, and in-flight
// server continuations.
// Lock hierarchy (strictly acyclic):
//   shutdownMutex -> stateMutex -> WriteLane::State::mutex -> OpState::mutex
// CommandSlot::mutex is a leaf mutex never nested with stateMutex.
// Callbacks (onModeChanged, Completion::complete) and ServerDocuments methods are NEVER
// invoked while holding stateMutex.
struct WriterOwner::Core {
    Core(LocalOptions opts, std::filesystem::path dir, std::filesystem::path dbPath, std::string instId,
         DocumentGrants initialGrants, BackendMode initialMode, std::shared_ptr<WriteLane> initialWrites,
         std::shared_ptr<ServerSlot> initialServer, Error initialRefusal,
         std::function<void(BackendMode)> modeCallback)
        : options(std::move(opts)), dataDir(std::move(dir)), databasePath(std::move(dbPath)),
          instanceId(std::move(instId)), modeAtomic(initialMode), mode(initialMode), writes(std::move(initialWrites)),
          serverSlot(std::move(initialServer)), refusal(std::move(initialRefusal)),
          grants(std::move(initialGrants)), onModeChanged(std::move(modeCallback)) {}

    const LocalOptions options;
    const std::filesystem::path dataDir;
    const std::filesystem::path databasePath;
    const std::string instanceId;

    std::stop_source stopSource;
    std::timed_mutex shutdownMutex;  // serializes shutdown()

    mutable std::mutex stateMutex;
    std::condition_variable coordCv;
    std::condition_variable_any inFlightCv;
    std::condition_variable coordDoneCv;

    std::atomic<BackendMode> modeAtomic{BackendMode::Refused};
    std::atomic<std::uint64_t> epochAtomic{0};

    BackendMode mode = BackendMode::Refused;     // guarded by stateMutex
    std::uint64_t epoch = 0;                     // guarded by stateMutex
    // Shared with in-flight calls and transition drain (independent lifetimes).
    std::shared_ptr<WriteLane> writes;                      // guarded by stateMutex
    std::vector<std::shared_ptr<WriteLane>> retiringWrites; // guarded by stateMutex; tracked until finished & unlocked
    std::shared_ptr<ServerSlot> serverSlot;                 // guarded by stateMutex
    Error refusal;                                          // guarded by stateMutex
    DocumentGrants grants;                                  // guarded by stateMutex
    std::function<void(BackendMode)> onModeChanged;         // guarded by stateMutex

    struct PendingRetireAction {
        CommandKind kind = CommandKind::Reprobe;
        std::string baseUrl;
        std::string expectedInstance;
    };
    std::optional<PendingRetireAction> retiringFollowup;  // guarded by stateMutex

    bool transitioning = false;                  // guarded by stateMutex
    bool failoverRequested = false;              // guarded by stateMutex
    std::uint64_t failoverOriginEpoch = 0;       // guarded by stateMutex
    bool shuttingDown = false;                   // guarded by stateMutex
    Clock::time_point shutdownDeadline = Clock::time_point::max();  // guarded by stateMutex

    std::deque<PendingOp> replayQueue;           // guarded by stateMutex; drains before barrierQueue
    std::deque<PendingOp> barrierQueue;          // guarded by stateMutex; FIFO for ops arriving during transition
    std::deque<std::shared_ptr<CommandSlot>> commands;  // guarded by stateMutex

    std::thread coordinator;                     // guarded by stateMutex; joined by shutdown()
    std::thread::id coordinatorId;               // guarded by stateMutex
    bool coordFinished = true;                   // guarded by stateMutex
    std::function<void(std::string_view, std::stop_token)> localJobHook;  // guarded by stateMutex
};

namespace {

void submitSave(const std::shared_ptr<WriterOwner::Core>& core, PendingSave pending);
void submitLoad(const std::shared_ptr<WriterOwner::Core>& core, PendingLoad pending);
void submitWriteCall(const std::shared_ptr<WriterOwner::Core>& core, PendingWriteCall pending);

bool isDrainRequeueError(const Error& error) noexcept {
    return error.code == Errc::Cancelled && error.subject == WriteLane::kDrainRequeueSubject;
}

void linkLocalSave(const std::shared_ptr<WriterOwner::Core>& core, Op<Bytes> callOp, PendingSave pending) {
    auto out = pending.completion;
    linkOp(std::move(callOp), std::move(out),
           [core, pending = std::move(pending)](Result<Bytes> reply, Completion<SaveResult> done) mutable {
               if (!reply) {
                   if (!done.stopToken().stop_requested() && isDrainRequeueError(reply.error()) &&
                       pending.attempt < kMaxFailoverAttempts) {
                       bool queued = false;
                       std::optional<PendingSave> resubmitOp;
                       {
                           std::lock_guard lock(core->stateMutex);
                           if (!core->shuttingDown) {
                               pending.attempt += 1;
                               if (core->transitioning || !core->retiringWrites.empty()) {
                                   core->replayQueue.emplace_back(std::move(pending));
                                   queued = true;
                               } else {
                                   resubmitOp.emplace(std::move(pending));
                               }
                           }
                       }
                       if (queued) return;
                       if (resubmitOp) {
                           submitSave(core, std::move(*resubmitOp));
                           return;
                       }
                   }
                   done.complete(reply.error());
                   return;
               }
               const Json row = Json::parse(textOf(reply.value()), nullptr, false);
               if (row.is_discarded() || !row.is_object()) {
                   done.complete(Error{Errc::Corrupt, "save reply is not a JSON object", {}});
                   return;
               }
               SaveResult result{revisionOf(row), row.value("projectId", std::string()), row.value("replayed", false)};
               if (result.revision.updatedAt.empty()) {
                   done.complete(Error{Errc::Corrupt, "save reply has no updatedAt", {}});
                   return;
               }
               done.complete(std::move(result));
           });
}

void linkLocalLoad(const std::shared_ptr<WriterOwner::Core>& core, Op<Bytes> callOp, PendingLoad pending) {
    auto out = pending.completion;
    linkOp(std::move(callOp), std::move(out),
           [core, pending = std::move(pending)](Result<Bytes> reply, Completion<DocumentEnvelope> done) mutable {
               if (!reply) {
                   if (!done.stopToken().stop_requested() && isDrainRequeueError(reply.error()) &&
                       pending.attempt < kMaxFailoverAttempts) {
                       bool queued = false;
                       std::optional<PendingLoad> resubmitOp;
                       {
                           std::lock_guard lock(core->stateMutex);
                           if (!core->shuttingDown) {
                               pending.attempt += 1;
                               if (core->transitioning || !core->retiringWrites.empty()) {
                                   core->replayQueue.emplace_back(std::move(pending));
                                   queued = true;
                               } else {
                                   resubmitOp.emplace(std::move(pending));
                               }
                           }
                       }
                       if (queued) return;
                       if (resubmitOp) {
                           submitLoad(core, std::move(*resubmitOp));
                           return;
                       }
                   }
                   done.complete(reply.error());
                   return;
               }
               const std::string text = textOf(reply.value());
               const Json row = Json::parse(text, nullptr, false);
               if (row.is_discarded() || !row.is_object()) {
                   done.complete(Error{Errc::Corrupt, "load reply is not a JSON object", {}});
                   return;
               }
               done.complete(DocumentEnvelope{pending.kind, std::move(pending.id), revisionOf(row), bytesOf(text)});
           });
}

void linkLocalWriteCall(const std::shared_ptr<WriterOwner::Core>& core, Op<Bytes> callOp, PendingWriteCall pending) {
    auto out = pending.completion;
    linkOp(std::move(callOp), std::move(out),
           [core, pending = std::move(pending)](Result<Bytes> reply, Completion<Bytes> done) mutable {
               if (!reply && !done.stopToken().stop_requested() && isDrainRequeueError(reply.error())) {
                   bool queued = false;
                   std::optional<PendingWriteCall> resubmitOp;
                   {
                       std::lock_guard lock(core->stateMutex);
                       if (!core->shuttingDown) {
                           if (core->transitioning || !core->retiringWrites.empty()) {
                               core->replayQueue.emplace_back(std::move(pending));
                               queued = true;
                           } else {
                               resubmitOp.emplace(std::move(pending));
                           }
                       }
                   }
                   if (queued) return;
                   if (resubmitOp) {
                       submitWriteCall(core, std::move(*resubmitOp));
                       return;
                   }
               }
               done.complete(std::move(reply));
           });
}

void notifyServerOpFinished(const std::shared_ptr<WriterOwner::Core>& core, const std::shared_ptr<ServerSlot>& slot) {
    bool becameZero = false;
    {
        std::lock_guard lock(core->stateMutex);
        if (slot->inFlight > 0) {
            --slot->inFlight;
            becameZero = (slot->inFlight == 0);
        }
    }
    if (becameZero) core->inFlightCv.notify_all();
}

// Precondition: caller already incremented slot->inFlight under core->stateMutex.
void dispatchServerSave(const std::shared_ptr<WriterOwner::Core>& core, std::shared_ptr<ServerSlot> slot,
                        PendingSave pending) {
    if (pending.completion.stopToken().stop_requested()) {
        notifyServerOpFinished(core, slot);
        pending.completion.complete(nodetool::detail::cancelled());
        return;
    }
    SaveRequest reqCopy = pending.request;
    auto op = slot->docs->save(std::move(reqCopy));
    auto out = pending.completion;
    linkOp(std::move(op), out,
           [core, slot = std::move(slot), pending = std::move(pending)](Result<SaveResult> result,
                                                                        Completion<SaveResult> done) mutable {
               if (result) {
                   notifyServerOpFinished(core, slot);
                   done.complete(std::move(result));
                   return;
               }
               const bool callerCancelled = done.stopToken().stop_requested();
               bool notifyZero = false;
               bool notifyCoord = false;
               bool queuedForReplay = false;
               std::optional<PendingSave> replayNow;
               {
                   std::lock_guard lock(core->stateMutex);
                   if (slot->inFlight > 0) {
                       --slot->inFlight;
                       notifyZero = (slot->inFlight == 0);
                   }
                   const bool canReplay = !core->shuttingDown && !callerCancelled &&
                                          pending.attempt < kMaxFailoverAttempts &&
                                          isServerFailoverError(result.error(), callerCancelled, core->shuttingDown);
                   if (canReplay) {
                       pending.attempt += 1;
                       if (core->transitioning) {
                           core->replayQueue.emplace_back(std::move(pending));
                           if (slot->epoch == core->epoch) {
                               core->failoverRequested = true;
                               core->failoverOriginEpoch = std::max(core->failoverOriginEpoch, slot->epoch);
                               notifyCoord = true;
                           }
                           queuedForReplay = true;
                       } else if (core->epoch > slot->epoch) {
                           replayNow.emplace(std::move(pending));
                       } else {
                           core->transitioning = true;
                           core->failoverRequested = true;
                           core->failoverOriginEpoch = std::max(core->failoverOriginEpoch, slot->epoch);
                           core->replayQueue.emplace_back(std::move(pending));
                           queuedForReplay = true;
                           notifyCoord = true;
                       }
                   }
               }
               if (notifyZero) core->inFlightCv.notify_all();
               if (notifyCoord) core->coordCv.notify_all();
               if (queuedForReplay) return;
               if (replayNow) {
                   submitSave(core, std::move(*replayNow));
                   return;
               }
               done.complete(callerCancelled ? Result<SaveResult>(nodetool::detail::cancelled()) : std::move(result));
           });
}

// Precondition: caller already incremented slot->inFlight under core->stateMutex.
void dispatchServerLoad(const std::shared_ptr<WriterOwner::Core>& core, std::shared_ptr<ServerSlot> slot,
                        PendingLoad pending) {
    if (pending.completion.stopToken().stop_requested()) {
        notifyServerOpFinished(core, slot);
        pending.completion.complete(nodetool::detail::cancelled());
        return;
    }
    auto op = slot->docs->load(pending.kind, pending.id, pending.priority);
    auto out = pending.completion;
    linkOp(std::move(op), out,
           [core, slot = std::move(slot), pending = std::move(pending)](Result<DocumentEnvelope> result,
                                                                        Completion<DocumentEnvelope> done) mutable {
               if (result) {
                   notifyServerOpFinished(core, slot);
                   done.complete(std::move(result));
                   return;
               }
               const bool callerCancelled = done.stopToken().stop_requested();
               bool notifyZero = false;
               bool notifyCoord = false;
               bool queuedForReplay = false;
               std::optional<PendingLoad> replayNow;
               {
                   std::lock_guard lock(core->stateMutex);
                   if (slot->inFlight > 0) {
                       --slot->inFlight;
                       notifyZero = (slot->inFlight == 0);
                   }
                   const bool canReplay = !core->shuttingDown && !callerCancelled &&
                                          pending.attempt < kMaxFailoverAttempts &&
                                          isServerFailoverError(result.error(), callerCancelled, core->shuttingDown);
                   if (canReplay) {
                       pending.attempt += 1;
                       if (core->transitioning) {
                           core->replayQueue.emplace_back(std::move(pending));
                           if (slot->epoch == core->epoch) {
                               core->failoverRequested = true;
                               core->failoverOriginEpoch = std::max(core->failoverOriginEpoch, slot->epoch);
                               notifyCoord = true;
                           }
                           queuedForReplay = true;
                       } else if (core->epoch > slot->epoch) {
                           replayNow.emplace(std::move(pending));
                       } else {
                           core->transitioning = true;
                           core->failoverRequested = true;
                           core->failoverOriginEpoch = std::max(core->failoverOriginEpoch, slot->epoch);
                           core->replayQueue.emplace_back(std::move(pending));
                           queuedForReplay = true;
                           notifyCoord = true;
                       }
                   }
               }
               if (notifyZero) core->inFlightCv.notify_all();
               if (notifyCoord) core->coordCv.notify_all();
               if (queuedForReplay) return;
               if (replayNow) {
                   submitLoad(core, std::move(*replayNow));
                   return;
               }
               done.complete(callerCancelled ? Result<DocumentEnvelope>(nodetool::detail::cancelled())
                                             : std::move(result));
           });
}

// Precondition: caller already incremented slot->inFlight under core->stateMutex.
void dispatchServerCreate(const std::shared_ptr<WriterOwner::Core>& core, std::shared_ptr<ServerSlot> slot,
                          PendingCreate pending) {
    if (pending.completion.stopToken().stop_requested()) {
        notifyServerOpFinished(core, slot);
        pending.completion.complete(nodetool::detail::cancelled());
        return;
    }
    auto op = slot->docs->create(pending.kind, std::move(pending.input));
    auto out = pending.completion;
    linkOp(std::move(op), out,
           [core, slot = std::move(slot)](Result<DocumentEnvelope> result, Completion<DocumentEnvelope> done) {
               const bool callerCancelled = done.stopToken().stop_requested();
               bool notifyZero = false;
               bool notifyCoord = false;
               {
                   std::lock_guard lock(core->stateMutex);
                   if (slot->inFlight > 0) {
                       --slot->inFlight;
                       notifyZero = (slot->inFlight == 0);
                   }
                   if (!result && !core->shuttingDown && !callerCancelled && slot->epoch == core->epoch &&
                       isServerFailoverError(result.error(), callerCancelled, core->shuttingDown)) {
                       core->transitioning = true;
                       core->failoverRequested = true;
                       core->failoverOriginEpoch = std::max(core->failoverOriginEpoch, slot->epoch);
                       notifyCoord = true;
                   }
               }
               if (notifyZero) core->inFlightCv.notify_all();
               if (notifyCoord) core->coordCv.notify_all();
               done.complete(std::move(result));
           });
}

// Precondition: caller already incremented slot->inFlight under core->stateMutex.
void dispatchServerRemove(const std::shared_ptr<WriterOwner::Core>& core, std::shared_ptr<ServerSlot> slot,
                          PendingRemove pending) {
    if (pending.completion.stopToken().stop_requested()) {
        notifyServerOpFinished(core, slot);
        pending.completion.complete(nodetool::detail::cancelled());
        return;
    }
    auto op = slot->docs->remove(pending.kind, std::move(pending.id));
    auto out = pending.completion;
    linkOp(std::move(op), out,
           [core, slot = std::move(slot)](Result<void> result, Completion<void> done) {
               const bool callerCancelled = done.stopToken().stop_requested();
               bool notifyZero = false;
               bool notifyCoord = false;
               {
                   std::lock_guard lock(core->stateMutex);
                   if (slot->inFlight > 0) {
                       --slot->inFlight;
                       notifyZero = (slot->inFlight == 0);
                   }
                   if (!result && !core->shuttingDown && !callerCancelled && slot->epoch == core->epoch &&
                       isServerFailoverError(result.error(), callerCancelled, core->shuttingDown)) {
                       core->transitioning = true;
                       core->failoverRequested = true;
                       core->failoverOriginEpoch = std::max(core->failoverOriginEpoch, slot->epoch);
                       notifyCoord = true;
                   }
               }
               if (notifyZero) core->inFlightCv.notify_all();
               if (notifyCoord) core->coordCv.notify_all();
               done.complete(std::move(result));
           });
}

// Precondition: caller already incremented slot->inFlight under core->stateMutex.
void dispatchServerTrpc(const std::shared_ptr<WriterOwner::Core>& core, std::shared_ptr<ServerSlot> slot,
                        PendingServerTrpc pending) {
    if (pending.completion.stopToken().stop_requested()) {
        notifyServerOpFinished(core, slot);
        pending.completion.complete(nodetool::detail::cancelled());
        return;
    }
    auto op = server::callTrpc(*slot->docs, std::move(pending.procedure), std::move(pending.input), pending.mutation);
    auto out = pending.completion;
    linkOp(std::move(op), out,
           [core, slot = std::move(slot)](Result<std::string> result, Completion<std::string> done) {
               const bool callerCancelled = done.stopToken().stop_requested();
               bool notifyZero = false;
               bool notifyCoord = false;
               {
                   std::lock_guard lock(core->stateMutex);
                   if (slot->inFlight > 0) {
                       --slot->inFlight;
                       notifyZero = (slot->inFlight == 0);
                   }
                   if (!result && !core->shuttingDown && !callerCancelled && slot->epoch == core->epoch &&
                       isServerFailoverError(result.error(), callerCancelled, core->shuttingDown)) {
                       core->transitioning = true;
                       core->failoverRequested = true;
                       core->failoverOriginEpoch = std::max(core->failoverOriginEpoch, slot->epoch);
                       notifyCoord = true;
                   }
               }
               if (notifyZero) core->inFlightCv.notify_all();
               if (notifyCoord) core->coordCv.notify_all();
               done.complete(std::move(result));
           });
}

void submitSave(const std::shared_ptr<WriterOwner::Core>& core, PendingSave pending) {
    if (pending.completion.stopToken().stop_requested()) {
        pending.completion.complete(nodetool::detail::cancelled());
        return;
    }
    std::optional<std::string> localInputJson;
    for (;;) {
        if (!localInputJson && core->modeAtomic.load(std::memory_order_acquire) == BackendMode::Local) {
            auto built = buildLocalSaveInput(pending.request);
            if (!built) {
                pending.completion.complete(built.error());
                return;
            }
            localInputJson = std::move(built).value();
        }
        std::shared_ptr<ServerSlot> slot;
        std::optional<Op<Bytes>> localCallOp;
        std::optional<Error> immediateError;
        bool needBuildLocal = false;
        {
            std::lock_guard lock(core->stateMutex);
            if (core->shuttingDown) {
                immediateError = Error{Errc::Cancelled, "Documents is shutting down", {}};
            } else if (!granted(core->grants.writeDocuments, pending.request.kind)) {
                immediateError = Error{Errc::NotGranted, "document grant denied", "writeDocuments"};
            } else if (core->transitioning) {
                core->barrierQueue.emplace_back(std::move(pending));
                return;
            } else if (core->mode == BackendMode::Local && core->writes) {
                if (!localInputJson) {
                    needBuildLocal = true;
                } else {
                    localCallOp = core->writes->call("save", std::move(*localInputJson), Priority::Interactive);
                }
            } else if (core->mode == BackendMode::Server && core->serverSlot) {
                slot = core->serverSlot;
                ++slot->inFlight;
            } else {
                immediateError = core->refusal;
            }
        }
        if (needBuildLocal) {
            auto built = buildLocalSaveInput(pending.request);
            if (!built) {
                pending.completion.complete(built.error());
                return;
            }
            localInputJson = std::move(built).value();
            continue;
        }
        if (immediateError) {
            pending.completion.complete(std::move(*immediateError));
            return;
        }
        if (localCallOp) {
            linkLocalSave(core, std::move(*localCallOp), std::move(pending));
            return;
        }
        dispatchServerSave(core, std::move(slot), std::move(pending));
        return;
    }
}

void submitLoad(const std::shared_ptr<WriterOwner::Core>& core, PendingLoad pending) {
    if (pending.completion.stopToken().stop_requested()) {
        pending.completion.complete(nodetool::detail::cancelled());
        return;
    }
    std::optional<std::string> localInputJson;
    for (;;) {
        if (!localInputJson && core->modeAtomic.load(std::memory_order_acquire) == BackendMode::Local) {
            localInputJson = Json{{"kind", documentKindName(pending.kind)}, {"id", pending.id}}.dump();
        }
        std::shared_ptr<ServerSlot> slot;
        std::optional<Op<Bytes>> localCallOp;
        std::optional<Error> immediateError;
        bool needBuildLocal = false;
        {
            std::lock_guard lock(core->stateMutex);
            if (core->shuttingDown) {
                immediateError = Error{Errc::Cancelled, "Documents is shutting down", {}};
            } else if (!granted(core->grants.readDocuments, pending.kind) &&
                       !granted(core->grants.writeDocuments, pending.kind)) {
                immediateError = Error{Errc::NotGranted, "document grant denied", "readDocuments"};
            } else if (core->transitioning) {
                core->barrierQueue.emplace_back(std::move(pending));
                return;
            } else if (core->mode == BackendMode::Local && core->writes) {
                if (!localInputJson) {
                    needBuildLocal = true;
                } else {
                    localCallOp = core->writes->call("load", std::move(*localInputJson), pending.priority);
                }
            } else if (core->mode == BackendMode::Server && core->serverSlot) {
                slot = core->serverSlot;
                ++slot->inFlight;
            } else {
                immediateError = core->refusal;
            }
        }
        if (needBuildLocal) {
            localInputJson = Json{{"kind", documentKindName(pending.kind)}, {"id", pending.id}}.dump();
            continue;
        }
        if (immediateError) {
            pending.completion.complete(std::move(*immediateError));
            return;
        }
        if (localCallOp) {
            linkLocalLoad(core, std::move(*localCallOp), std::move(pending));
            return;
        }
        dispatchServerLoad(core, std::move(slot), std::move(pending));
        return;
    }
}

void submitCreate(const std::shared_ptr<WriterOwner::Core>& core, PendingCreate pending) {
    if (pending.completion.stopToken().stop_requested()) {
        pending.completion.complete(nodetool::detail::cancelled());
        return;
    }
    std::shared_ptr<ServerSlot> slot;
    std::optional<Error> immediateError;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown) {
            immediateError = Error{Errc::Cancelled, "Documents is shutting down", {}};
        } else if (core->transitioning) {
            core->barrierQueue.emplace_back(std::move(pending));
            return;
        } else if (core->mode == BackendMode::Server && core->serverSlot) {
            slot = core->serverSlot;
            ++slot->inFlight;
        } else {
            immediateError = Error{Errc::Unsupported, "create is not in the local backend yet", {}};
        }
    }
    if (immediateError) {
        pending.completion.complete(std::move(*immediateError));
        return;
    }
    dispatchServerCreate(core, std::move(slot), std::move(pending));
}

void submitRemove(const std::shared_ptr<WriterOwner::Core>& core, PendingRemove pending) {
    if (pending.completion.stopToken().stop_requested()) {
        pending.completion.complete(nodetool::detail::cancelled());
        return;
    }
    std::shared_ptr<ServerSlot> slot;
    std::optional<Error> immediateError;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown) {
            immediateError = Error{Errc::Cancelled, "Documents is shutting down", {}};
        } else if (core->transitioning) {
            core->barrierQueue.emplace_back(std::move(pending));
            return;
        } else if (core->mode == BackendMode::Server && core->serverSlot) {
            slot = core->serverSlot;
            ++slot->inFlight;
        } else {
            immediateError = Error{Errc::Unsupported, "remove is not in the local backend yet", {}};
        }
    }
    if (immediateError) {
        pending.completion.complete(std::move(*immediateError));
        return;
    }
    dispatchServerRemove(core, std::move(slot), std::move(pending));
}

void submitWriteCall(const std::shared_ptr<WriterOwner::Core>& core, PendingWriteCall pending) {
    if (pending.completion.stopToken().stop_requested()) {
        pending.completion.complete(nodetool::detail::cancelled());
        return;
    }
    std::optional<Op<Bytes>> localCallOp;
    std::optional<Error> immediateError;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown) {
            immediateError = Error{Errc::Cancelled, "Documents is shutting down", {}};
        } else if (core->transitioning) {
            core->barrierQueue.emplace_back(std::move(pending));
            return;
        } else if (core->mode == BackendMode::Local && core->writes) {
            localCallOp = core->writes->call(pending.procedure, pending.input, pending.priority);
        } else {
            immediateError = core->refusal;
        }
    }
    if (immediateError) {
        pending.completion.complete(std::move(*immediateError));
        return;
    }
    linkLocalWriteCall(core, std::move(*localCallOp), std::move(pending));
}

void submitServerTrpc(const std::shared_ptr<WriterOwner::Core>& core, PendingServerTrpc pending) {
    if (pending.completion.stopToken().stop_requested()) {
        pending.completion.complete(nodetool::detail::cancelled());
        return;
    }
    std::shared_ptr<ServerSlot> slot;
    std::optional<Error> immediateError;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown) {
            immediateError = Error{Errc::Cancelled, "Documents is shutting down", {}};
        } else if (core->transitioning) {
            core->barrierQueue.emplace_back(std::move(pending));
            return;
        } else if (core->mode == BackendMode::Server && core->serverSlot) {
            slot = core->serverSlot;
            ++slot->inFlight;
        } else if (core->mode == BackendMode::Local) {
            immediateError = Error{Errc::Offline, "local folder is owned by the local writer", {}};
        } else {
            immediateError = core->refusal;
        }
    }
    if (immediateError) {
        pending.completion.complete(std::move(*immediateError));
        return;
    }
    dispatchServerTrpc(core, std::move(slot), std::move(pending));
}

// Dispatches a single queued PendingOp directly onto the already-installed backend during
// barrier drain (coordinator thread only). Never holds core->stateMutex while invoking
// Completion::complete or ServerDocuments methods.
void dispatchPendingDirect(const std::shared_ptr<WriterOwner::Core>& core, PendingOp op, BackendMode mode,
                           const std::shared_ptr<WriteLane>& writes, const std::shared_ptr<ServerSlot>& serverSlot,
                           const Error& refusal) {
    if (auto* saveOp = std::get_if<PendingSave>(&op)) {
        if (saveOp->completion.stopToken().stop_requested()) {
            saveOp->completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (mode == BackendMode::Local && writes) {
            auto built = buildLocalSaveInput(saveOp->request);
            if (!built) {
                saveOp->completion.complete(built.error());
                return;
            }
            linkLocalSave(core, writes->call("save", std::move(built).value(), Priority::Interactive),
                          std::move(*saveOp));
            return;
        }
        if (mode == BackendMode::Server && serverSlot) {
            {
                std::lock_guard lock(core->stateMutex);
                ++serverSlot->inFlight;
            }
            dispatchServerSave(core, serverSlot, std::move(*saveOp));
            return;
        }
        saveOp->completion.complete(refusal);
        return;
    }

    if (auto* loadOp = std::get_if<PendingLoad>(&op)) {
        if (loadOp->completion.stopToken().stop_requested()) {
            loadOp->completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (mode == BackendMode::Local && writes) {
            const std::string input = Json{{"kind", documentKindName(loadOp->kind)}, {"id", loadOp->id}}.dump();
            linkLocalLoad(core, writes->call("load", input, loadOp->priority), std::move(*loadOp));
            return;
        }
        if (mode == BackendMode::Server && serverSlot) {
            {
                std::lock_guard lock(core->stateMutex);
                ++serverSlot->inFlight;
            }
            dispatchServerLoad(core, serverSlot, std::move(*loadOp));
            return;
        }
        loadOp->completion.complete(refusal);
        return;
    }

    if (auto* createOp = std::get_if<PendingCreate>(&op)) {
        if (createOp->completion.stopToken().stop_requested()) {
            createOp->completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (mode == BackendMode::Server && serverSlot) {
            {
                std::lock_guard lock(core->stateMutex);
                ++serverSlot->inFlight;
            }
            dispatchServerCreate(core, serverSlot, std::move(*createOp));
            return;
        }
        createOp->completion.complete(Error{Errc::Unsupported, "create is not in the local backend yet", {}});
        return;
    }

    if (auto* removeOp = std::get_if<PendingRemove>(&op)) {
        if (removeOp->completion.stopToken().stop_requested()) {
            removeOp->completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (mode == BackendMode::Server && serverSlot) {
            {
                std::lock_guard lock(core->stateMutex);
                ++serverSlot->inFlight;
            }
            dispatchServerRemove(core, serverSlot, std::move(*removeOp));
            return;
        }
        removeOp->completion.complete(Error{Errc::Unsupported, "remove is not in the local backend yet", {}});
        return;
    }

    if (auto* callOp = std::get_if<PendingWriteCall>(&op)) {
        if (callOp->completion.stopToken().stop_requested()) {
            callOp->completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (mode == BackendMode::Local && writes) {
            linkLocalWriteCall(core, writes->call(callOp->procedure, callOp->input, callOp->priority),
                               std::move(*callOp));
            return;
        }
        callOp->completion.complete(refusal);
        return;
    }

    if (auto* trpcOp = std::get_if<PendingServerTrpc>(&op)) {
        if (trpcOp->completion.stopToken().stop_requested()) {
            trpcOp->completion.complete(nodetool::detail::cancelled());
            return;
        }
        if (mode == BackendMode::Server && serverSlot) {
            {
                std::lock_guard lock(core->stateMutex);
                ++serverSlot->inFlight;
            }
            dispatchServerTrpc(core, serverSlot, std::move(*trpcOp));
            return;
        }
        if (mode == BackendMode::Local) {
            trpcOp->completion.complete(Error{Errc::Offline, "local folder is owned by the local writer", {}});
            return;
        }
        trpcOp->completion.complete(refusal);
    }
}

// Drains replayQueue (first) and barrierQueue (second) onto the active backend in FIFO order,
// keeping transitioning = true until both queues are empty or a fresh failover is flagged for
// the current epoch.
void drainQueuesAndReleaseBarrier(const std::shared_ptr<WriterOwner::Core>& core) {
    for (;;) {
        std::deque<PendingOp> batch;
        BackendMode mode = BackendMode::Refused;
        std::shared_ptr<WriteLane> writes;
        std::shared_ptr<ServerSlot> serverSlot;
        Error refusal;
        bool shuttingDown = false;
        {
            std::lock_guard lock(core->stateMutex);
            shuttingDown = core->shuttingDown;
            if (shuttingDown) {
                batch = std::exchange(core->replayQueue, {});
                while (!core->barrierQueue.empty()) {
                    batch.push_back(std::move(core->barrierQueue.front()));
                    core->barrierQueue.pop_front();
                }
                core->transitioning = false;
            } else if (core->failoverRequested && core->failoverOriginEpoch == core->epoch) {
                // Keep barrier raised and queues intact; coordinator loop handles failover immediately.
                return;
            } else if (!core->replayQueue.empty()) {
                batch = std::exchange(core->replayQueue, {});
                mode = core->mode;
                writes = core->writes;
                serverSlot = core->serverSlot;
                refusal = core->refusal;
            } else if (!core->barrierQueue.empty()) {
                batch = std::exchange(core->barrierQueue, {});
                mode = core->mode;
                writes = core->writes;
                serverSlot = core->serverSlot;
                refusal = core->refusal;
            } else {
                core->transitioning = false;
                return;
            }
        }
        if (shuttingDown) {
            const Error err{Errc::Cancelled, "Documents is shutting down", {}};
            for (auto& op : batch) failPending(op, err);
            return;
        }
        const Error cancelErr{Errc::Cancelled, "Documents is shutting down", {}};
        for (auto& op : batch) {
            if (core->stopSource.stop_requested()) {
                failPending(op, cancelErr);
                continue;
            }
            dispatchPendingDirect(core, std::move(op), mode, writes, serverSlot, refusal);
        }
    }
}

Clock::time_point effectiveDeadline(const std::shared_ptr<WriterOwner::Core>& core, Clock::time_point fallback) {
    std::lock_guard lock(core->stateMutex);
    return core->shuttingDown ? std::min(fallback, core->shutdownDeadline) : fallback;
}

ShutdownStatus settleAndShutdownServer(const std::shared_ptr<WriterOwner::Core>& core,
                                       const std::shared_ptr<ServerSlot>& oldSlot, Clock::time_point deadline,
                                       std::stop_token stop) {
    if (!oldSlot || !oldSlot->docs) return ShutdownStatus::Complete;
    const auto graceDeadline = std::min(deadline, Clock::now() + kServerSettleGrace);
    {
        std::unique_lock lock(core->stateMutex);
        (void)core->inFlightCv.wait_until(lock, stop, graceDeadline,
                                          [&] { return oldSlot->inFlight == 0 || core->shuttingDown; });
    }
    // Cancels any hung requests (their callbacks move ambiguous saves/loads to replayQueue)
    // and joins the server backend's network and work threads.
    return oldSlot->docs->shutdown(effectiveDeadline(core, deadline));
}

void notifyModeChangeIfNeeded(const std::shared_ptr<WriterOwner::Core>& core, BackendMode oldMode,
                              BackendMode newMode) {
    if (oldMode == newMode) return;
    std::function<void(BackendMode)> cb;
    {
        std::lock_guard lock(core->stateMutex);
        if (!core->shuttingDown) cb = core->onModeChanged;
    }
    if (cb) {
        try {
            cb(newMode);
        } catch (const std::exception& error) {
            std::fprintf(stderr, "nodetool::documents::local: onModeChanged threw: %s\n", error.what());
        } catch (...) {
            std::fprintf(stderr, "nodetool::documents::local: onModeChanged threw an unknown exception\n");
        }
    }
}

bool reapFinishedRetiringWrites(const std::shared_ptr<WriterOwner::Core>& core) {
    std::vector<std::shared_ptr<WriteLane>> doneLanes;
    {
        std::lock_guard lock(core->stateMutex);
        for (auto it = core->retiringWrites.begin(); it != core->retiringWrites.end();) {
            if (!(*it) || ((*it)->isFinished() && !(*it)->holdsWriterLock())) {
                doneLanes.push_back(std::move(*it));
                it = core->retiringWrites.erase(it);
            } else {
                ++it;
            }
        }
    }
    for (auto& lane : doneLanes) {
        if (lane) lane->joinIfFinished();
    }
    return !doneLanes.empty();
}

// Moves any active WriteLane into core->retiringWrites atomically (so holdsWriterLock() never
// flickers false) and waits up to `deadline` for every retiring WriteLane to finish and release
// writer.lock. Leaves unfinished lanes tracked in core->retiringWrites and registers a wake callback
// on core->coordCv so the coordinator completes `followup` immediately once the slow write exits.
DrainStatus retireWriteLanes(const std::shared_ptr<WriterOwner::Core>& core, Clock::time_point deadline,
                             std::stop_token stop,
                             std::optional<WriterOwner::Core::PendingRetireAction> followup) {
    std::vector<std::shared_ptr<WriteLane>> toRetire;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->writes) {
            core->retiringWrites.push_back(std::exchange(core->writes, nullptr));
        }
        toRetire = core->retiringWrites;
    }
    if (toRetire.empty()) return DrainStatus::Complete;

    DrainStatus overall = DrainStatus::Complete;
    for (auto& lane : toRetire) {
        if (!lane) continue;
        lane->setOnFinished([weakCore = std::weak_ptr<WriterOwner::Core>(core)] {
            if (auto c = weakCore.lock()) {
                {
                    std::lock_guard<std::mutex> lock(c->stateMutex);
                }
                c->coordCv.notify_all();
            }
        });
        const DrainStatus status = lane->drainAndShutdown(effectiveDeadline(core, deadline), stop);
        if (status == DrainStatus::Cancelled || stop.stop_requested()) {
            overall = DrainStatus::Cancelled;
            break;
        }
        if (status == DrainStatus::TimedOut || !lane->isFinished() || lane->holdsWriterLock()) {
            overall = DrainStatus::TimedOut;
        }
    }

    (void)reapFinishedRetiringWrites(core);

    bool stillRetiring = false;
    {
        std::lock_guard lock(core->stateMutex);
        stillRetiring = !core->retiringWrites.empty();
        if (stillRetiring && overall == DrainStatus::TimedOut && followup && !core->shuttingDown) {
            core->retiringFollowup = std::move(followup);
        } else if (!stillRetiring) {
            core->retiringFollowup.reset();
        }
    }
    if (overall == DrainStatus::Cancelled || stop.stop_requested()) return DrainStatus::Cancelled;
    return stillRetiring ? DrainStatus::TimedOut : DrainStatus::Complete;
}

Result<BackendMode> transitionToRefused(const std::shared_ptr<WriterOwner::Core>& core, Error nextRefusal,
                                        Clock::time_point deadline, std::stop_token stop,
                                        bool returnError = false) {
    BackendMode oldMode = BackendMode::Refused;
    std::shared_ptr<ServerSlot> oldServer;
    {
        std::lock_guard lock(core->stateMutex);
        oldMode = core->mode;
        core->transitioning = true;
        oldServer = core->serverSlot;
    }
    (void)retireWriteLanes(core, deadline, stop, std::nullopt);
    if (oldServer) {
        (void)settleAndShutdownServer(core, oldServer, deadline, stop);
        std::lock_guard lock(core->stateMutex);
        if (core->serverSlot == oldServer) core->serverSlot.reset();
    }
    {
        std::lock_guard lock(core->stateMutex);
        if (oldMode != BackendMode::Refused) {
            ++core->epoch;
            core->epochAtomic.store(core->epoch, std::memory_order_release);
        }
        core->mode = BackendMode::Refused;
        core->modeAtomic.store(BackendMode::Refused, std::memory_order_release);
        core->refusal = nextRefusal;
        core->failoverRequested = false;
        core->retiringFollowup.reset();
    }
    drainQueuesAndReleaseBarrier(core);
    notifyModeChangeIfNeeded(core, oldMode, BackendMode::Refused);
    if (returnError) return nextRefusal;
    return BackendMode::Refused;
}

Result<BackendMode> transitionToServer(const std::shared_ptr<WriterOwner::Core>& core, std::string baseUrl,
                                       std::string expectedInstance, Clock::time_point deadline,
                                       std::stop_token stop, bool followupIsReprobe = false) {
    BackendMode oldMode = BackendMode::Refused;
    std::shared_ptr<ServerSlot> oldServer;
    bool alreadyActive = false;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown || stop.stop_requested()) {
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        if (core->mode == BackendMode::Server && core->serverSlot && core->serverSlot->baseUrl == baseUrl &&
            core->serverSlot->instanceSecret == expectedInstance && core->retiringWrites.empty()) {
            core->failoverRequested = false;
            alreadyActive = true;
        } else {
            oldMode = core->mode;
            core->transitioning = true;
            oldServer = core->serverSlot;
        }
    }
    if (alreadyActive) {
        // Already connected to this exact server instance: release any raised barrier/replay queue.
        drainQueuesAndReleaseBarrier(core);
        return BackendMode::Server;
    }

    WriterOwner::Core::PendingRetireAction followup =
        followupIsReprobe ? WriterOwner::Core::PendingRetireAction{CommandKind::Reprobe, {}, {}}
                          : WriterOwner::Core::PendingRetireAction{CommandKind::SwitchToServer, baseUrl, expectedInstance};
    const DrainStatus retireStatus = retireWriteLanes(core, deadline, stop, std::move(followup));
    if (retireStatus == DrainStatus::Cancelled || stop.stop_requested()) {
        return transitionToRefused(core, Error{Errc::Cancelled, "Documents is shutting down", {}}, deadline, stop, true);
    }
    if (retireStatus == DrainStatus::TimedOut) {
        // Keep barrier raised and retiring WriteLane tracked (holdsWriterLock() == true); do NOT
        // activate Server or drop queued saves while the local writer still holds SQLite & writer.lock.
        // Coordinator will automatically resume once WriteLane signals onFinished().
        return Error{Errc::Timeout, "timed out draining local writer before switching to server", "documents", true};
    }

    if (oldServer) {
        const ShutdownStatus serverStopped = settleAndShutdownServer(core, oldServer, deadline, stop);
        {
            std::lock_guard lock(core->stateMutex);
            if (core->serverSlot == oldServer) core->serverSlot.reset();
        }
        if (stop.stop_requested()) {
            drainQueuesAndReleaseBarrier(core);
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        if (serverStopped == ShutdownStatus::TimedOut) {
            return transitionToRefused(
                core, Error{Errc::Timeout, "timed out shutting down server backend before switching to server", "documents", true},
                deadline, stop, true);
        }
    }

    DocumentGrants currentGrants;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown || stop.stop_requested()) {
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        currentGrants = core->grants;
    }
    const std::string openedProjectId = currentGrants.projectId;

    auto opened = openLoopbackServer(baseUrl, expectedInstance, core->options.serverToken, std::move(currentGrants));
    if (!opened) {
        return transitionToRefused(core, opened.error(), deadline, stop, true);
    }
    auto serverDocs = std::move(opened).value();

    bool cancelledAfterOpen = false;
    std::string updatedProjectId;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown || stop.stop_requested()) {
            cancelledAfterOpen = true;
        } else {
            ++core->epoch;
            core->epochAtomic.store(core->epoch, std::memory_order_release);
            core->writes.reset();
            core->serverSlot =
                std::make_shared<ServerSlot>(serverDocs, core->epoch, std::move(baseUrl), std::move(expectedInstance));
            core->mode = BackendMode::Server;
            core->modeAtomic.store(BackendMode::Server, std::memory_order_release);
            core->refusal = Error{Errc::ServerOwnsFolder,
                                  "local server owns this data folder; local SQLite write module is inactive",
                                  "documents"};
            core->failoverRequested = false;
            core->retiringFollowup.reset();
            if (core->grants.projectId != openedProjectId) {
                updatedProjectId = core->grants.projectId;
            }
        }
    }
    if (cancelledAfterOpen) {
        (void)serverDocs->shutdown(effectiveDeadline(core, deadline));
        drainQueuesAndReleaseBarrier(core);
        return Error{Errc::Cancelled, "Documents is shutting down", {}};
    }
    if (!updatedProjectId.empty()) {
        serverDocs->setProject(std::move(updatedProjectId));
    }

    drainQueuesAndReleaseBarrier(core);
    notifyModeChangeIfNeeded(core, oldMode, BackendMode::Server);
    return BackendMode::Server;
}

Result<BackendMode> transitionToLocal(const std::shared_ptr<WriterOwner::Core>& core, Clock::time_point deadline,
                                      std::stop_token stop, bool allowLockRetry) {
    BackendMode oldMode = BackendMode::Refused;
    std::shared_ptr<ServerSlot> oldServer;
    bool alreadyActive = false;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown || stop.stop_requested()) {
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        if (core->mode == BackendMode::Local && core->writes && core->retiringWrites.empty()) {
            core->failoverRequested = false;
            alreadyActive = true;
        } else {
            oldMode = core->mode;
            core->transitioning = true;
            oldServer = core->serverSlot;
        }
    }
    if (alreadyActive) {
        drainQueuesAndReleaseBarrier(core);
        return BackendMode::Local;
    }
    if (oldServer) {
        const ShutdownStatus serverStopped = settleAndShutdownServer(core, oldServer, deadline, stop);
        {
            std::lock_guard lock(core->stateMutex);
            if (core->serverSlot == oldServer) core->serverSlot.reset();
        }
        if (stop.stop_requested()) {
            drainQueuesAndReleaseBarrier(core);
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        if (serverStopped == ShutdownStatus::TimedOut) {
            return transitionToRefused(
                core, Error{Errc::Timeout, "timed out shutting down server backend before switching to local", "documents", true},
                deadline, stop, true);
        }
    }

    const DrainStatus retireStatus =
        retireWriteLanes(core, deadline, stop, WriterOwner::Core::PendingRetireAction{CommandKind::SwitchToLocal, {}, {}});
    if (retireStatus == DrainStatus::Cancelled || stop.stop_requested()) {
        return transitionToRefused(core, Error{Errc::Cancelled, "Documents is shutting down", {}}, deadline, stop, true);
    }
    if (retireStatus == DrainStatus::TimedOut) {
        return Error{Errc::Timeout, "timed out draining previous local writer before reopening local mode", "documents",
                     true};
    }

    DocumentGrants currentGrants;
    std::function<void(std::string_view, std::stop_token)> jobHook;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown || stop.stop_requested()) {
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        currentGrants = core->grants;
        jobHook = core->localJobHook;
    }

    if (core->options.writeBytecode.empty()) {
        return transitionToRefused(core, Error{Errc::Unsupported, "local document writes are not configured", "documents"},
                                   deadline, stop, true);
    }
    if (!hasLocalWriteSchema(core->databasePath)) {
        return transitionToRefused(
            core, Error{Errc::SchemaMismatch, "the database has no compatible document_mutations schema", "database"},
            deadline, stop, true);
    }

    std::optional<Clock::time_point> retryDeadline;
    if (allowLockRetry && core->options.lockRetryTimeout > std::chrono::milliseconds::zero()) {
        retryDeadline = std::min(deadline, Clock::now() + core->options.lockRetryTimeout);
    }
    auto writesRes = openLockedWriteLane(core->options, core->dataDir, core->databasePath, currentGrants.ownerId,
                                         core->instanceId, retryDeadline, stop, std::move(jobHook));
    if (!writesRes) {
        if (writesRes.error().code == Errc::Cancelled || stop.stop_requested()) {
            drainQueuesAndReleaseBarrier(core);
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        return transitionToRefused(core, writesRes.error(), deadline, stop, true);
    }
    auto openedWrites = std::move(writesRes).value();

    bool cancelledAfterOpen = false;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown || stop.stop_requested()) {
            cancelledAfterOpen = true;
        } else {
            ++core->epoch;
            core->epochAtomic.store(core->epoch, std::memory_order_release);
            core->serverSlot.reset();
            core->writes = openedWrites;
            core->mode = BackendMode::Local;
            core->modeAtomic.store(BackendMode::Local, std::memory_order_release);
            core->refusal = Error{Errc::Unsupported, "local document writes are not configured", "documents"};
            core->failoverRequested = false;
        }
    }
    if (cancelledAfterOpen) {
        (void)openedWrites->shutdown(effectiveDeadline(core, deadline));
        drainQueuesAndReleaseBarrier(core);
        return Error{Errc::Cancelled, "Documents is shutting down", {}};
    }

    drainQueuesAndReleaseBarrier(core);
    notifyModeChangeIfNeeded(core, oldMode, BackendMode::Local);
    return BackendMode::Local;
}

Result<BackendMode> runReprobe(const std::shared_ptr<WriterOwner::Core>& core, ProbeClient& probeClient,
                               Clock::time_point deadline, std::stop_token stop,
                               bool retryLockFromRefused = true) {
    BackendMode currentMode = BackendMode::Refused;
    std::string activeServerUrl;
    std::string activeServerSecret;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown || stop.stop_requested()) {
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        currentMode = core->mode;
        if (core->serverSlot) {
            activeServerUrl = core->serverSlot->baseUrl;
            activeServerSecret = core->serverSlot->instanceSecret;
        }
    }

    const auto now = Clock::now();
    const auto remaining =
        deadline > now ? std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now)
                       : std::chrono::milliseconds(1);
    const auto probeTimeout =
        std::max(std::chrono::milliseconds(1), std::min(core->options.probeTimeout, remaining));

    ReadyProbeResult probe =
        probeLocalDataDir(core->dataDir, core->options.localServerPort, core->options.localServerBaseUrl, probeTimeout,
                          stop, &probeClient, core->databasePath);
    // Support explicit switchToServer() targets without server.instance.json while still
    // detecting when that server stops answering /ready.
    if (probe.status == ReadyStatus::NoServer && currentMode == BackendMode::Server && !activeServerUrl.empty() &&
        core->options.localServerPort == 0 && core->options.localServerBaseUrl.empty() &&
        !hasServerInstanceFile(core->dataDir)) {
        ServerInstanceInfo expected;
        expected.dataDir = core->dataDir;
        expected.secret = activeServerSecret;
        probe = probeReady(activeServerUrl, expected, probeTimeout, stop, &probeClient, core->databasePath);
    }

    if (stop.stop_requested()) {
        drainQueuesAndReleaseBarrier(core);
        return Error{Errc::Cancelled, "Documents is shutting down", {}};
    }

    if (probe.status == ReadyStatus::MatchedInstance) {
        return transitionToServer(core, std::move(probe.baseUrl), std::move(probe.instanceSecret), deadline, stop,
                                  /*followupIsReprobe=*/true);
    }

    // No matching server owns the folder.
    bool activeLocalWithoutRetiring = false;
    {
        std::lock_guard lock(core->stateMutex);
        if (core->mode == BackendMode::Local && core->writes && core->retiringWrites.empty()) {
            core->failoverRequested = false;
            activeLocalWithoutRetiring = true;
        }
    }
    if (activeLocalWithoutRetiring) {
        drainQueuesAndReleaseBarrier(core);
        return BackendMode::Local;
    }

    if (currentMode == BackendMode::Server || currentMode == BackendMode::Local) {
        return transitionToLocal(core, deadline, stop, /*allowLockRetry=*/true);
    }

    // Currently Refused: attempt recovery to Local if bytecode and schema permit.
    if (!core->options.writeBytecode.empty() && hasLocalWriteSchema(core->databasePath)) {
        return transitionToLocal(core, deadline, stop, /*allowLockRetry=*/retryLockFromRefused);
    }
    {
        std::lock_guard lock(core->stateMutex);
        core->failoverRequested = false;
    }
    drainQueuesAndReleaseBarrier(core);
    return BackendMode::Refused;
}

void coordinatorLoop(const std::shared_ptr<WriterOwner::Core>& core) {
    setThreadRole(ThreadRole::HostLane);
    {
        ProbeClient probeClient(core->options.probeTimeout);
        const auto pollInterval = core->options.pollInterval;
        const bool polling = pollInterval > std::chrono::milliseconds::zero();
        auto nextPoll = polling ? Clock::now() + pollInterval : Clock::time_point::max();
        const auto stop = core->stopSource.get_token();

        for (;;) {
            (void)reapFinishedRetiringWrites(core);

            std::shared_ptr<CommandSlot> command;
            std::optional<WriterOwner::Core::PendingRetireAction> followup;
            bool handleFailover = false;
            bool runPeriodicPoll = false;
            {
                std::unique_lock lock(core->stateMutex);
                auto hasFinishedRetiring = [&] {
                    return std::any_of(core->retiringWrites.begin(), core->retiringWrites.end(),
                                       [](const std::shared_ptr<WriteLane>& lane) {
                                           return !lane || (lane->isFinished() && !lane->holdsWriterLock());
                                       });
                };
                auto hasWork = [&] {
                    return core->shuttingDown || !core->commands.empty() || core->failoverRequested ||
                           hasFinishedRetiring() ||
                           (core->retiringFollowup.has_value() && core->retiringWrites.empty()) ||
                           (polling && Clock::now() >= nextPoll);
                };
                if (!hasWork()) {
                    if (polling) {
                        (void)core->coordCv.wait_until(lock, nextPoll, hasWork);
                    } else {
                        core->coordCv.wait(lock, hasWork);
                    }
                }
                if (core->shuttingDown || stop.stop_requested()) {
                    break;
                }
                if (hasFinishedRetiring()) {
                    // Reap and join retired WriteLane outside stateMutex before deciding next action.
                    continue;
                }
                if (!core->commands.empty()) {
                    command = std::move(core->commands.front());
                    core->commands.pop_front();
                    // E-9: do NOT clear core->failoverRequested here; an expired command must
                    // never discard a pending server-loss failover.
                } else if (core->retiringWrites.empty() && core->retiringFollowup.has_value()) {
                    followup = std::exchange(core->retiringFollowup, std::nullopt);
                } else if (core->failoverRequested) {
                    handleFailover = true;
                    core->failoverRequested = false;
                } else if (polling && Clock::now() >= nextPoll) {
                    nextPoll = Clock::now() + pollInterval;
                    runPeriodicPoll = true;
                }
            }

            const auto transitionBudget = core->options.transitionTimeout > std::chrono::milliseconds::zero()
                                              ? core->options.transitionTimeout
                                              : kDefaultTransitionTimeout;

            if (command) {
                bool skipExpired = false;
                {
                    std::lock_guard cmdLock(command->mutex);
                    skipExpired = command->done || command->abandoned || Clock::now() >= command->deadline;
                }
                if (skipExpired) {
                    completeCommand(*command, Error{Errc::Timeout, "timed out waiting for ownership transition", "documents", true});
                    continue;
                }
                // Never abort a shared ownership transition early just because one caller passed a tiny wait timeout;
                // submitCommand still honors the caller's deadline while shutdown() cancels promptly via stop_token.
                const auto execDeadline = std::max(command->deadline, Clock::now() + transitionBudget);
                Result<BackendMode> res = Error{Errc::Cancelled, "Documents is shutting down", {}};
                switch (command->kind) {
                    case CommandKind::Reprobe:
                        res = runReprobe(core, probeClient, execDeadline, stop);
                        break;
                    case CommandKind::SwitchToServer:
                        res = transitionToServer(core, std::move(command->baseUrl), std::move(command->expectedInstance),
                                                 execDeadline, stop);
                        break;
                    case CommandKind::SwitchToLocal:
                        res = transitionToLocal(core, execDeadline, stop, /*allowLockRetry=*/true);
                        break;
                }
                completeCommand(*command, std::move(res));
                continue;
            }

            if (followup) {
                const auto execDeadline = Clock::now() + transitionBudget;
                switch (followup->kind) {
                    case CommandKind::Reprobe:
                        (void)runReprobe(core, probeClient, execDeadline, stop);
                        break;
                    case CommandKind::SwitchToServer:
                        (void)transitionToServer(core, std::move(followup->baseUrl), std::move(followup->expectedInstance),
                                                 execDeadline, stop);
                        break;
                    case CommandKind::SwitchToLocal:
                        (void)transitionToLocal(core, execDeadline, stop, /*allowLockRetry=*/true);
                        break;
                }
                continue;
            }

            if (handleFailover) {
                (void)runReprobe(core, probeClient, Clock::now() + transitionBudget, stop);
                continue;
            }

            if (runPeriodicPoll) {
                BackendMode mode = BackendMode::Refused;
                Error refusal;
                {
                    std::lock_guard lock(core->stateMutex);
                    mode = core->mode;
                    refusal = core->refusal;
                }
                const bool hasConfiguredServer =
                    !core->options.localServerBaseUrl.empty() || core->options.localServerPort != 0;
                const bool needProbe = mode == BackendMode::Server || hasConfiguredServer ||
                                       hasServerInstanceFile(core->dataDir) ||
                                       (mode == BackendMode::Refused &&
                                        (refusal.code == Errc::Busy || refusal.code == Errc::ServerOwnsFolder));
                if (needProbe) {
                    (void)runReprobe(core, probeClient, Clock::now() + transitionBudget, stop,
                                     /*retryLockFromRefused=*/false);
                }
            }
        }
    }  // Destroy ProbeClient before signaling coordFinished so its worker thread is joined first.

    // Complete any commands or queued ops left on exit.
    std::deque<std::shared_ptr<CommandSlot>> leftoverCommands;
    std::deque<PendingOp> leftoverOps;
    {
        std::lock_guard lock(core->stateMutex);
        leftoverCommands = std::exchange(core->commands, {});
        leftoverOps = std::exchange(core->replayQueue, {});
        while (!core->barrierQueue.empty()) {
            leftoverOps.push_back(std::move(core->barrierQueue.front()));
            core->barrierQueue.pop_front();
        }
        core->transitioning = false;
        core->coordFinished = true;
    }
    const Error cancelErr{Errc::Cancelled, "Documents is shutting down", {}};
    for (auto& cmd : leftoverCommands) completeCommand(*cmd, cancelErr);
    for (auto& op : leftoverOps) failPending(op, cancelErr);
    core->coordDoneCv.notify_all();
}

void startCoordinator(const std::shared_ptr<WriterOwner::Core>& core) {
    std::lock_guard lock(core->stateMutex);
    core->coordFinished = false;
    core->coordinator = std::thread([core] { coordinatorLoop(core); });
    core->coordinatorId = core->coordinator.get_id();
}

Result<BackendMode> submitCommand(const std::shared_ptr<WriterOwner::Core>& core, CommandKind kind,
                                  std::string baseUrl, std::string expectedInstance, Clock::time_point deadline) {
    auto slot = std::make_shared<CommandSlot>();
    slot->kind = kind;
    slot->baseUrl = std::move(baseUrl);
    slot->expectedInstance = std::move(expectedInstance);
    slot->deadline = deadline;

    {
        std::lock_guard lock(core->stateMutex);
        if (core->shuttingDown) {
            return Error{Errc::Cancelled, "Documents is shutting down", {}};
        }
        if (core->coordinator.joinable() && core->coordinatorId == std::this_thread::get_id()) {
            return Error{Errc::WrongThread, "transition API cannot be called synchronously from onModeChanged", {}};
        }
        if (core->coordFinished) {
            // Constructed via fromExisting() without a dataDir/coordinator.
            return core->mode;
        }
        core->commands.push_back(slot);
    }
    core->coordCv.notify_all();

    std::unique_lock slotLock(slot->mutex);
    const bool ready = slot->cv.wait_until(slotLock, deadline, [&] { return slot->done; });
    if (!ready || !slot->result) {
        slot->abandoned = true;
        slot->done = true;
        return Error{Errc::Timeout, "timed out waiting for ownership transition", "documents", true};
    }
    return std::move(*slot->result);
}

} // namespace

WriterOwner::WriterOwner(std::shared_ptr<Core> core) : m_core(std::move(core)) {}

WriterOwner::~WriterOwner() {
    try {
        (void)shutdown(Clock::now() + std::chrono::seconds(2));
    } catch (...) {
        if (m_core) {
            (void)m_core->stopSource.request_stop();
        }
    }
}

Result<std::shared_ptr<WriterOwner>> WriterOwner::open(LocalOptions options, DocumentGrants grants,
                                                       std::string instanceId) {
    if (grants.ownerId.empty()) {
        return Error{Errc::Invalid, "local Documents needs DocumentGrants::ownerId", "ownerId"};
    }
    std::error_code fsError;
    if (!std::filesystem::is_regular_file(options.database, fsError)) {
        return Error{Errc::NotFound, "no NodeTool database at " + pathToUtf8(options.database), "database"};
    }
    const std::filesystem::path canonicalDb = canonicalDatabasePath(options.database);
    const std::filesystem::path dataDir = canonicalDb.parent_path();
    auto modeCallback = std::exchange(options.onModeChanged, {});

    // Probe for a live local server BEFORE acquiring writer.lock or touching SQLite.
    const auto probe = probeLocalDataDir(dataDir, options.localServerPort, options.localServerBaseUrl,
                                         options.probeTimeout, {}, nullptr, canonicalDb);
    if (probe.status == ReadyStatus::MatchedInstance) {
        auto serverDocs = openLoopbackServer(probe.baseUrl, probe.instanceSecret, options.serverToken, grants);
        if (!serverDocs) return serverDocs.error();
        Error serverRefusal{Errc::ServerOwnsFolder,
                            "local server owns this data folder; local SQLite write module is inactive", "documents"};
        auto slot = std::make_shared<ServerSlot>(std::move(serverDocs).value(), 0, probe.baseUrl, probe.instanceSecret);
        auto core = std::make_shared<Core>(std::move(options), dataDir, canonicalDb, std::move(instanceId),
                                           std::move(grants), BackendMode::Server, nullptr, std::move(slot),
                                           std::move(serverRefusal), std::move(modeCallback));
        startCoordinator(core);
        return std::make_shared<WriterOwner>(std::move(core));
    }
    if (options.requireInitialServer) {
        const Errc code = probe.status == ReadyStatus::NoServer ? Errc::Offline : Errc::WrongServer;
        return Error{code, "local server did not verify for this data folder", "documents"};
    }

    Error refusal{Errc::Unsupported, "local document writes are not configured", "documents"};
    if (options.writeBytecode.empty()) {
        auto core = std::make_shared<Core>(std::move(options), dataDir, canonicalDb, std::move(instanceId),
                                           std::move(grants), BackendMode::Refused, nullptr, nullptr,
                                           std::move(refusal), std::move(modeCallback));
        startCoordinator(core);
        return std::make_shared<WriterOwner>(std::move(core));
    }
    if (!hasLocalWriteSchema(canonicalDb)) {
        refusal = Error{Errc::SchemaMismatch, "the database has no compatible document_mutations schema", "database"};
        auto core = std::make_shared<Core>(std::move(options), dataDir, canonicalDb, std::move(instanceId),
                                           std::move(grants), BackendMode::Refused, nullptr, nullptr,
                                           std::move(refusal), std::move(modeCallback));
        startCoordinator(core);
        return std::make_shared<WriterOwner>(std::move(core));
    }

    auto writes = openLockedWriteLane(options, dataDir, canonicalDb, grants.ownerId, instanceId);
    if (!writes) return writes.error();
    auto core = std::make_shared<Core>(std::move(options), dataDir, canonicalDb, std::move(instanceId),
                                       std::move(grants), BackendMode::Local, std::move(writes).value(), nullptr,
                                       std::move(refusal), std::move(modeCallback));
    startCoordinator(core);
    return std::make_shared<WriterOwner>(std::move(core));
}

std::shared_ptr<WriterOwner> WriterOwner::fromExisting(std::shared_ptr<WriteLane> writes, Error refusal,
                                                       DocumentGrants grants, std::string instanceId) {
    const BackendMode mode = writes ? BackendMode::Local : BackendMode::Refused;
    LocalOptions opts;
    opts.pollInterval = std::chrono::milliseconds::zero();
    auto core = std::make_shared<Core>(std::move(opts), std::filesystem::path{}, std::filesystem::path{},
                                       std::move(instanceId), std::move(grants), mode, std::move(writes), nullptr,
                                       std::move(refusal), std::function<void(BackendMode)>{});
    return std::make_shared<WriterOwner>(std::move(core));
}

Op<DocumentEnvelope> WriterOwner::load(DocumentKind kind, std::string id, Priority p) {
    Completion<DocumentEnvelope> out;
    auto op = out.operation();
    submitLoad(m_core, PendingLoad{kind, std::move(id), p, std::move(out), 0});
    return op;
}

Op<DocumentEnvelope> WriterOwner::create(DocumentKind kind, Bytes input) {
    Completion<DocumentEnvelope> out;
    auto op = out.operation();
    submitCreate(m_core, PendingCreate{kind, std::move(input), std::move(out)});
    return op;
}

Op<SaveResult> WriterOwner::save(SaveRequest request) {
    if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty()) {
        return failed<SaveResult>(Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}});
    }
    if (request.editingInstance.empty()) {
        request.editingInstance = m_core->instanceId;
    }
    Completion<SaveResult> out;
    auto op = out.operation();
    submitSave(m_core, PendingSave{std::move(request), std::move(out), 0});
    return op;
}

Op<void> WriterOwner::remove(DocumentKind kind, std::string id) {
    Completion<void> out;
    auto op = out.operation();
    submitRemove(m_core, PendingRemove{kind, std::move(id), std::move(out)});
    return op;
}

Op<Bytes> WriterOwner::callWriteModule(std::string procedure, std::string input, Priority priority) {
    Completion<Bytes> out;
    auto op = out.operation();
    submitWriteCall(m_core, PendingWriteCall{std::move(procedure), std::move(input), priority, std::move(out)});
    return op;
}

Op<std::string> WriterOwner::callServerTrpc(std::string procedure, std::string input, bool mutation) {
    Completion<std::string> out;
    auto op = out.operation();
    submitServerTrpc(m_core, PendingServerTrpc{std::move(procedure), std::move(input), mutation, std::move(out)});
    return op;
}

ActiveBackend WriterOwner::snapshot() const {
    std::lock_guard lock(m_core->stateMutex);
    return ActiveBackend{m_core->mode, m_core->writes, m_core->serverSlot ? m_core->serverSlot->docs : nullptr,
                         m_core->refusal};
}

BackendMode WriterOwner::mode() const noexcept { return m_core->modeAtomic.load(std::memory_order_acquire); }

bool WriterOwner::holdsWriterLock() const {
    std::shared_ptr<WriteLane> writes;
    std::vector<std::shared_ptr<WriteLane>> retiring;
    {
        std::lock_guard lock(m_core->stateMutex);
        writes = m_core->writes;
        retiring = m_core->retiringWrites;
    }
    if (writes && writes->holdsWriterLock()) return true;
    for (const auto& lane : retiring) {
        if (lane && lane->holdsWriterLock()) return true;
    }
    return false;
}

std::uint64_t WriterOwner::transitionEpoch() const noexcept {
    return m_core->epochAtomic.load(std::memory_order_acquire);
}

const std::string& WriterOwner::instanceId() const noexcept { return m_core->instanceId; }

DocumentGrants WriterOwner::grants() const {
    std::lock_guard lock(m_core->stateMutex);
    return m_core->grants;
}

void WriterOwner::setProject(std::string projectId) {
    std::shared_ptr<Documents> serverDocs;
    {
        std::lock_guard lock(m_core->stateMutex);
        m_core->grants.projectId = projectId;
        if (m_core->serverSlot) serverDocs = m_core->serverSlot->docs;
    }
    if (serverDocs) serverDocs->setProject(std::move(projectId));
}

Result<BackendMode> WriterOwner::reprobe(Clock::time_point deadline) {
    return submitCommand(m_core, CommandKind::Reprobe, {}, {}, deadline);
}

Result<BackendMode> WriterOwner::reprobe() {
    const auto budget = m_core->options.transitionTimeout > std::chrono::milliseconds::zero()
                            ? m_core->options.transitionTimeout
                            : kDefaultTransitionTimeout;
    return reprobe(Clock::now() + budget);
}

Result<void> WriterOwner::switchToServer(std::string baseUrl, std::string expectedInstance,
                                         Clock::time_point deadline) {
    auto res =
        submitCommand(m_core, CommandKind::SwitchToServer, std::move(baseUrl), std::move(expectedInstance), deadline);
    if (!res) return res.error();
    return {};
}

Result<void> WriterOwner::switchToLocal(Clock::time_point deadline) {
    auto res = submitCommand(m_core, CommandKind::SwitchToLocal, {}, {}, deadline);
    if (!res) return res.error();
    return {};
}

ShutdownStatus WriterOwner::releaseActive(Clock::time_point deadline, Error nextRefusal) {
    std::vector<std::shared_ptr<WriteLane>> allWrites;
    std::shared_ptr<ServerSlot> serverSlot;
    {
        std::lock_guard lock(m_core->stateMutex);
        if (m_core->writes) {
            m_core->retiringWrites.push_back(std::exchange(m_core->writes, nullptr));
        }
        allWrites = m_core->retiringWrites;
        serverSlot = std::exchange(m_core->serverSlot, nullptr);
        m_core->mode = BackendMode::Refused;
        m_core->modeAtomic.store(BackendMode::Refused, std::memory_order_release);
        m_core->refusal = std::move(nextRefusal);
        m_core->retiringFollowup.reset();
    }
    ShutdownStatus writeStatus = ShutdownStatus::Complete;
    for (auto& lane : allWrites) {
        if (lane && lane->shutdown(deadline) != ShutdownStatus::Complete) {
            writeStatus = ShutdownStatus::TimedOut;
        }
    }
    (void)reapFinishedRetiringWrites(m_core);
    const auto serverStatus =
        (serverSlot && serverSlot->docs) ? serverSlot->docs->shutdown(deadline) : ShutdownStatus::Complete;
    return (writeStatus == ShutdownStatus::Complete && serverStatus == ShutdownStatus::Complete)
               ? ShutdownStatus::Complete
               : ShutdownStatus::TimedOut;
}

ShutdownStatus WriterOwner::shutdown(Clock::time_point deadline) {
    std::shared_ptr<WriteLane> activeWrites;
    std::vector<std::shared_ptr<WriteLane>> retiringWrites;
    std::shared_ptr<ServerSlot> activeServer;
    std::deque<PendingOp> droppedOps;
    std::deque<std::shared_ptr<CommandSlot>> droppedCommands;
    std::function<void(BackendMode)> droppedCallback;
    {
        std::lock_guard lock(m_core->stateMutex);
        m_core->shuttingDown = true;
        if (deadline < m_core->shutdownDeadline) {
            m_core->shutdownDeadline = deadline;
        }
        droppedCallback = std::exchange(m_core->onModeChanged, {});
        m_core->retiringFollowup.reset();
        activeWrites = m_core->writes;
        retiringWrites = m_core->retiringWrites;
        activeServer = m_core->serverSlot;
        droppedOps = std::exchange(m_core->replayQueue, {});
        while (!m_core->barrierQueue.empty()) {
            droppedOps.push_back(std::move(m_core->barrierQueue.front()));
            m_core->barrierQueue.pop_front();
        }
        droppedCommands = std::exchange(m_core->commands, {});
    }
    m_core->stopSource.request_stop();
    m_core->coordCv.notify_all();
    m_core->inFlightCv.notify_all();

    // Release callback outside stateMutex before joining coordinator.
    droppedCallback = {};

    const Error shuttingDownErr{Errc::Cancelled, "Documents is shutting down", {}};
    for (auto& op : droppedOps) failPending(op, shuttingDownErr);
    for (auto& cmd : droppedCommands) completeCommand(*cmd, shuttingDownErr);
    if (activeWrites) activeWrites->requestAbort();
    for (auto& lane : retiringWrites) {
        if (lane) lane->requestAbort();
    }
    if (activeServer && activeServer->docs) server::requestStop(*activeServer->docs);

    std::unique_lock shutdownLock(m_core->shutdownMutex, std::defer_lock);
    if (deadline == Clock::time_point::max()) {
        shutdownLock.lock();
    } else if (!shutdownLock.try_lock_until(deadline)) {
        return ShutdownStatus::TimedOut;
    }

    std::thread coordToJoin;
    bool coordEnded = false;
    {
        std::unique_lock lock(m_core->stateMutex);
        if (m_core->coordinator.joinable() && m_core->coordinatorId == std::this_thread::get_id()) {
            m_core->coordinator.detach();
            coordEnded = true;
        } else {
            coordEnded = m_core->coordDoneCv.wait_until(lock, deadline, [this] { return m_core->coordFinished; });
            if (coordEnded && m_core->coordinator.joinable()) {
                coordToJoin = std::move(m_core->coordinator);
            } else if (!coordEnded && m_core->coordinator.joinable()) {
                // Coordinator lambda holds shared_ptr<Core>, keeping Core alive safely until exit.
                m_core->coordinator.detach();
            }
        }
    }
    if (coordToJoin.joinable()) coordToJoin.join();

    const auto backendStatus = releaseActive(deadline, shuttingDownErr);

    std::deque<PendingOp> stragglers;
    {
        std::lock_guard lock(m_core->stateMutex);
        stragglers = std::exchange(m_core->replayQueue, {});
        while (!m_core->barrierQueue.empty()) {
            stragglers.push_back(std::move(m_core->barrierQueue.front()));
            m_core->barrierQueue.pop_front();
        }
        m_core->transitioning = false;
    }
    for (auto& op : stragglers) failPending(op, shuttingDownErr);

    return (coordEnded && backendStatus == ShutdownStatus::Complete) ? ShutdownStatus::Complete
                                                                     : ShutdownStatus::TimedOut;
}

bool WriterOwner::isTransitioning() const {
    std::lock_guard lock(m_core->stateMutex);
    return m_core->transitioning;
}

std::size_t WriterOwner::barrierQueueSize() const {
    std::lock_guard lock(m_core->stateMutex);
    return m_core->barrierQueue.size();
}

void WriterOwner::setLocalJobHookForTesting(std::function<void(std::string_view, std::stop_token)> hook) {
    std::shared_ptr<WriteLane> activeWrites;
    {
        std::lock_guard lock(m_core->stateMutex);
        m_core->localJobHook = hook;
        activeWrites = m_core->writes;
    }
    if (activeWrites) {
        activeWrites->setBeforeJobHookForTesting(std::move(hook));
    }
}

} // namespace nodetool::documents::local::internal
