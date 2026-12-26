#pragma once

#include "workflow/workflow_core.h"

#include <nodetool/documents/documents.h>

#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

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
    // Emitted when a queued op, undo, or redo is dropped due to conflict/validation failure.
    std::function<void(std::string_view conflictCode, std::string_view message)> onConflict;
    // Emitted when ephemeral `ui_hint` arrives on the watch stream.
    std::function<void(std::string_view hintJson)> onUiHint;
    // Emitted when saving/pending/history state changes.
    std::function<void()> onStateChanged;
    // Optional deterministic clock override (ms since epoch) for tests.
    std::function<std::int64_t()> nowMs;
};

// In-process C++20 optimistic workflow session (D2 §3, D4 §2–3) wrapping
// `WorkflowDocumentCore` and communicating with `nodetool::documents::Documents`
// whenever `Documents::supportsLiveOps()` is true (both local daemon and Cloud
// `ServerSession`).
//
// Invariants (D2 §3):
// - `confirmedCore_` tracks the last server/daemon-acknowledged revision.
// - At most ONE RPC (`inFlight_`) is ever awaiting acknowledgment per document.
// - Consecutive `pending_` ops sharing a non-empty `groupId` within 500 ms coalesce.
//   Distinct ungrouped actions are NEVER collapsed into one batch.
// - Deterministic 32-hex `idSeed` is preserved unchanged across `409` retries.
// - Early WebSocket self-echo (`settledByFeed`) prevents double-application.
// - Remote contiguous deltas compute and push exact `inverseDelta` onto
//   `confirmedUndoMirror_` so live remote/agent edits support 0 ms local Cmd+Z preview.
// - `pending_` is bounded at 256 entries; undo mirror is bounded at 100 entries / 16 MiB.
//
// Thread affinity: UI / owning thread only (all `Documents` completions and
// watch events are delivered onto the owning thread through `m_receiver`).
class OptimisticWorkflowSession final {
public:
    static constexpr std::size_t kMaxPendingMutations = 256;
    static constexpr std::size_t kMaxUndoMirrorEntries = 100;
    static constexpr std::size_t kMaxUndoMirrorBytes = 16U * 1024U * 1024U;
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

    bool isOpen() const noexcept { return open_; }
    const std::string& documentId() const noexcept { return documentId_; }
    const std::string& projectId() const noexcept { return projectId_; }
    const std::string& editingInstance() const noexcept { return editingInstance_; }
    std::int64_t confirmedRevision() const noexcept { return confirmedCore_.revision(); }
    std::string confirmedSnapshotJson() const { return confirmedCore_.getSnapshot(0); }
    std::string optimisticSnapshotJson() const { return optimisticCore_.getSnapshot(0); }
    bool hasInFlight() const noexcept { return inFlight_.has_value(); }
    std::size_t pendingCount() const noexcept { return pending_.size(); }
    bool isDirty() const noexcept { return inFlight_.has_value() || !pending_.empty(); }
    const nodetool::documents::LiveHistorySummary& confirmedHistory() const noexcept { return confirmedHistory_; }

    // Virtual undo/redo availability across [confirmedUndoMirror_, inFlight_, pending_].
    bool canUndo() const noexcept;
    bool canRedo() const noexcept;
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

    // Flushes a checkpoint synchronously to the backing `Documents` service.
    nodetool::Op<nodetool::documents::LiveCheckpointOutcome> checkpoint(std::string name = {},
                                                                         std::string saveType = "checkpoint");

    // Feeds an incoming `Documents::watch` event (also callable directly in tests).
    void onRemoteEvent(const nodetool::documents::DocumentEvent& event);

    // Exposes an advisory `ui_hint` without mutating document state or undo history.
    void emitUiHint(std::string hintType, std::string payloadJson);

private:
    enum class MutationKind : std::uint8_t { Op, Batch, Undo, Redo };

    struct QueuedMutation {
        MutationKind kind = MutationKind::Op;
        std::string mutationId;
        std::string idSeed;
        std::string payloadJson;       // single op object (Op) or array of ops (Batch)
        std::string contractsJson;
        std::string label;
        std::string groupId;
        std::int64_t timestampMs = 0;
        std::string localDeltaJson;
        std::string localInverseDeltaJson;
        std::optional<std::int64_t> targetSeq;
        std::string targetMutationId;  // for Undo/Redo CAS or bound to inFlight_
        bool allowCrossUserUndo = false;
        std::int64_t baseConfirmedRevision = 0;
        bool settledByFeed = false;
        int retryCount = 0;
    };

    struct UndoMirrorEntry {
        std::int64_t seq = 0;
        std::string mutationId;
        std::string groupId;
        std::string label;
        std::int64_t timestampMs = 0;
        std::string forwardDeltaJson;
        std::string inverseDeltaJson;
        std::size_t bytes() const noexcept { return forwardDeltaJson.size() + inverseDeltaJson.size(); }
    };

    // Alive flag shared with async completions to prevent dangling `this` (Rule 12/13).
    struct AliveToken {
        bool alive = true;
    };

    std::int64_t nowMs() const;
    static std::string mintHex32();
    static std::string computeConflictCode(const nodetool::Error& error);
    static std::optional<std::int64_t> parseCurrentRevision(const nodetool::Error& error);
    void pushUndoMirror(UndoMirrorEntry entry);
    void trimUndoMirror();
    void startWatch();
    void pump();
    void dispatchInFlight(QueuedMutation mutation);
    void handleMutationResponse(std::uint64_t epoch, std::string sentMutationId,
                                nodetool::Result<nodetool::documents::LiveMutationOutcome> result);
    void dropBoundUndos(std::string_view droppedMutationId);
    void recomputeOptimistic(bool emitChange, bool fullReplace, std::string_view fastDeltaJson = {});
    void startCatchUp();
    void handleDeltasCaughtUp(std::uint64_t epoch,
                              nodetool::Result<nodetool::documents::LiveDeltasSinceResult> result);
    void handleSnapshotCaughtUp(std::uint64_t epoch,
                                nodetool::Result<nodetool::documents::LiveSnapshotResult> result);
    void drainCatchUpBuffer();
    void applyConfirmedDelta(std::string_view deltaJson, std::int64_t newRevision,
                             std::string_view mutationId, std::string_view groupId,
                             std::string_view label, bool isUndo, bool isRedo);
    void notifyState();

    std::shared_ptr<nodetool::Receiver> receiver_;
    OptimisticWorkflowCallbacks callbacks_;
    std::shared_ptr<nodetool::documents::Documents> documents_;
    std::string editingInstance_;

    bool open_ = false;
    std::string documentId_;
    std::string projectId_;
    std::uint64_t epoch_ = 0;

    nodetool::document_cores::workflow::WorkflowDocumentCore confirmedCore_;
    nodetool::document_cores::workflow::WorkflowDocumentCore optimisticCore_;
    nodetool::documents::LiveHistorySummary confirmedHistory_;

    std::deque<UndoMirrorEntry> confirmedUndoMirror_;
    std::deque<UndoMirrorEntry> confirmedRedoMirror_;
    std::size_t undoMirrorBytes_ = 0;
    std::deque<QueuedMutation> localRedoBuffer_;

    std::optional<QueuedMutation> inFlight_;
    std::deque<QueuedMutation> pending_;

    bool catchUpInFlight_ = false;
    bool retryInFlightAfterCatchUp_ = false;
    std::vector<nodetool::documents::DocumentEvent> catchUpBuffer_;

    // Shared exclusively with async completion lambdas so destruction cancels callbacks cleanly.
    std::shared_ptr<AliveToken> alive_ = std::make_shared<AliveToken>();
    nodetool::Task rpcTask_;
    nodetool::Task catchUpTask_;
    nodetool::Subscription watchSub_;
};

} // namespace nodetool::node_editor
