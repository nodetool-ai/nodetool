#pragma once

#include "workflow/workflow_core.h"

#include <nodetool/documents/documents.h>

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>

namespace nodetool::node_editor {

// Result of a synchronous 0 ms optimistic local edit or undo/redo preview.
struct OptimisticEditResult {
    bool ok = false;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    std::string deltaJson;
    std::string idMapJson;
    std::string mutationId;
    std::string idSeed;
    bool dispatched = false;
};

// Structured callbacks for UI / model integration. Always invoked on the
// session's owning thread (the thread bound to `receiver`).
struct OptimisticWorkflowCallbacks {
    // Emitted after any 0 ms local edit, remote delta rebase, rollback, or catch-up snapshot.
    std::function<void(std::string_view optimisticDocJson, std::string_view deltaJson, bool fullReplace)> onDocumentChanged;
    // Emitted when a queued op, undo, or redo is dropped due to conflict/validation failure,
    // remote deletion ("deleted"), or exhausted network retries ("network_error").
    std::function<void(std::string_view conflictCode, std::string_view message)> onConflict;
    // Emitted when ephemeral `ui_hint` arrives on the watch stream.
    std::function<void(std::string_view hintJson)> onUiHint;
    // Emitted when saving/pending/history/updatedAt state changes.
    std::function<void()> onStateChanged;
    // Optional deterministic clock override (ms since epoch) for tests.
    std::function<std::int64_t()> nowMs;
};

// In-process C++20 optimistic workflow session (D2 §3, D4 §2–3) wrapping
// `WorkflowDocumentCore` and communicating with `nodetool::documents::Documents`
// whenever `Documents::supportsLiveOps()` is true (both local daemon and Cloud
// `ServerSession`).
//
// Thread affinity: UI / owning thread only (all `Documents` completions and
// watch events are delivered onto the owning thread through `receiver`).
// All asynchronous completions hold a `std::weak_ptr<Impl>` and lock it for
// the full handler so reentrant destruction cannot cause use-after-free.
class OptimisticWorkflowSession final {
public:
    static constexpr std::size_t kMaxPendingMutations = 256;
    static constexpr std::size_t kMaxUndoMirrorEntries = 100;
    static constexpr std::size_t kMaxUndoMirrorBytes = std::size_t{16} * std::size_t{1024} * std::size_t{1024};
    static constexpr std::int64_t kCoalesceWindowMs = 500;
    static constexpr int kMaxNetworkRetries = 3;

    explicit OptimisticWorkflowSession(std::shared_ptr<nodetool::Receiver> receiver,
                                       OptimisticWorkflowCallbacks callbacks = {},
                                       std::string editingInstance = {});
    ~OptimisticWorkflowSession();

    OptimisticWorkflowSession(const OptimisticWorkflowSession&) = delete;
    OptimisticWorkflowSession& operator=(const OptimisticWorkflowSession&) = delete;

    void setDocuments(std::shared_ptr<nodetool::documents::Documents> documents);
    void setEditingInstance(std::string instance);

    // Binds to a loaded live document snapshot and starts watching for remote deltas.
    void open(const nodetool::documents::LiveSnapshotResult& snapshot);
    // Clears the bound document and cancels all pending callbacks/subscriptions.
    void detach();

    // Weak token expired immediately when this session is destroyed (CPP-156).
    std::weak_ptr<const void> lifetimeToken() const noexcept { return lifetime_; }

    bool isOpen() const noexcept;
    bool isDeleted() const noexcept;
    bool hasSyncError() const noexcept;
    const std::string& lastError() const noexcept;
    const std::string& documentId() const noexcept;
    const std::string& projectId() const noexcept;
    const std::string& updatedAt() const noexcept;
    const std::string& editingInstance() const noexcept;
    std::int64_t confirmedRevision() const noexcept;
    std::string confirmedSnapshotJson() const;
    std::string optimisticSnapshotJson() const;
    bool hasInFlight() const noexcept;
    std::size_t pendingCount() const noexcept;
    bool isDirty() const noexcept;
    const nodetool::documents::LiveHistorySummary& confirmedHistory() const noexcept;

    // Virtual undo/redo availability across [confirmedUndoMirror_, inFlight_, pending_].
    bool canUndo() const noexcept;
    bool canRedo() const noexcept;
    int undoDepth() const noexcept;
    int redoDepth() const noexcept;
    std::string undoLabel() const;
    std::string redoLabel() const;

    // 0 ms optimistic local edits (enqueued onto `pending_` and pipelined via single `inFlight_`).
    OptimisticEditResult submitOp(std::string opJson,
                                  std::string contractsJson = {},
                                  std::string label = {},
                                  std::string groupId = {},
                                  std::string explicitIdSeed = {});

    OptimisticEditResult submitBatch(std::string opsJson,
                                     std::string contractsJson = {},
                                     std::string label = {},
                                     std::string groupId = {},
                                     std::string explicitIdSeed = {});

    // 0 ms optimistic Undo / Redo over the single virtual undo cursor (D2 §3 rule 5).
    OptimisticEditResult undo();
    OptimisticEditResult redo();

    // Queues a checkpoint behind pending mutations and catch-up (CPP-148).
    nodetool::Op<nodetool::documents::LiveCheckpointOutcome> checkpoint(std::string name = {},
                                                                         std::string saveType = "checkpoint");

    // Requests catch-up / reconciliation (buffered if catch-up is already in flight, CPP-145).
    void requestResync();

    // Retries retained offline/failed mutations after reconciliation (CPP-80, CPP-81).
    void retryNow();

    // Feeds an incoming `Documents::watch` event (also callable directly in tests).
    void onRemoteEvent(const nodetool::documents::DocumentEvent& event);

    // Exposes an advisory `ui_hint` without mutating document state or undo history.
    // Retains the pending task until completion, detach, or destruction (CPP-171).
    void emitUiHint(std::string hintType, std::string payloadJson);

private:
    struct Impl;
    // Shared with async completion lambdas so reentrant destruction cannot UAF (CPP-84).
    std::shared_ptr<Impl> impl_;
    // Reset in ~OptimisticWorkflowSession() so weak observers detect destruction immediately.
    std::shared_ptr<int> lifetime_;
};

} // namespace nodetool::node_editor
