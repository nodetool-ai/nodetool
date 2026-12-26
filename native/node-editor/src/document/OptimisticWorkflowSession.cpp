#include "OptimisticWorkflowSession.h"

#include "common/save_json.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <random>
#include <utility>

namespace nodetool::node_editor {
namespace {

using Json = nlohmann::json;
namespace savejson = nodetool::document_cores::savejson;
namespace wfcore = nodetool::document_cores::workflow;

bool isValidHex32(std::string_view s) noexcept {
    if (s.size() != 32) return false;
    return std::all_of(s.begin(), s.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

std::string stringifyOrdered(const savejson::Ordered& value) {
    return savejson::stringify(value, 0);
}

bool hasDeltaContent(const savejson::Ordered& delta) {
    return !delta.is_null() && !(delta.is_object() && delta.empty());
}

std::string makeBatchFromOpAndOp(std::string_view existingPayload, bool existingIsBatch, std::string_view nextOpJson) {
    savejson::Ordered arr = savejson::Ordered::array();
    if (existingIsBatch) {
        auto parsed = savejson::Ordered::parse(existingPayload, nullptr, false);
        if (parsed.is_array()) {
            arr = std::move(parsed);
        }
    } else {
        auto parsed = savejson::Ordered::parse(existingPayload, nullptr, false);
        if (parsed.is_object()) {
            arr.push_back(std::move(parsed));
        }
    }
    auto next = savejson::Ordered::parse(nextOpJson, nullptr, false);
    if (next.is_object()) {
        arr.push_back(std::move(next));
    }
    return stringifyOrdered(arr);
}

std::size_t batchLength(std::string_view payload, bool isBatch) {
    if (!isBatch) return 1;
    const auto parsed = savejson::Ordered::parse(payload, nullptr, false);
    return parsed.is_array() ? parsed.size() : 0;
}

std::string composeHistoryDelta(const wfcore::WorkflowDocumentCore& beforeCore,
                                const wfcore::WorkflowDocumentCore& afterCore) {
    // Minimal workflow delta between `beforeCore` and `afterCore` computed via JSON diff
    // so Undo/Redo emits incremental node/edge/link/meta patches rather than full reloads.
    const auto& before = beforeCore.document();
    const auto& after = afterCore.document();
    const auto& beforeGraph = before.contains("graph") && before["graph"].is_object()
                                  ? before.at("graph")
                                  : savejson::Ordered::object();
    const auto& afterGraph = after.contains("graph") && after["graph"].is_object()
                                 ? after.at("graph")
                                 : savejson::Ordered::object();

    savejson::Ordered delta = savejson::Ordered::object();
    delta["kind"] = "workflow";

    auto diffById = [](const savejson::Ordered& prevArr, const savejson::Ordered& nextArr) {
        savejson::Ordered out = savejson::Ordered::object();
        savejson::Ordered removed = savejson::Ordered::array();
        savejson::Ordered upserted = savejson::Ordered::array();

        std::vector<std::pair<std::string, const savejson::Ordered*>> prevMap;
        if (prevArr.is_array()) {
            for (const auto& item : prevArr) {
                if (item.is_object() && item.contains("id") && item["id"].is_string()) {
                    prevMap.emplace_back(item["id"].get<std::string>(), &item);
                }
            }
        }
        std::vector<std::pair<std::string, const savejson::Ordered*>> nextMap;
        if (nextArr.is_array()) {
            for (const auto& item : nextArr) {
                if (item.is_object() && item.contains("id") && item["id"].is_string()) {
                    nextMap.emplace_back(item["id"].get<std::string>(), &item);
                }
            }
        }

        for (const auto& [id, ptr] : prevMap) {
            (void)ptr;
            const bool found = std::any_of(nextMap.begin(), nextMap.end(), [&](const auto& p) { return p.first == id; });
            if (!found) removed.push_back(id);
        }
        for (const auto& [id, ptr] : nextMap) {
            const auto it = std::find_if(prevMap.begin(), prevMap.end(), [&](const auto& p) { return p.first == id; });
            if (it == prevMap.end() || stringifyOrdered(*it->second) != stringifyOrdered(*ptr)) {
                upserted.push_back(*ptr);
            }
        }
        out["removed"] = std::move(removed);
        out["upserted"] = std::move(upserted);
        return out;
    };

    const auto emptyArr = savejson::Ordered::array();
    auto arrOrEmpty = [&](const savejson::Ordered& obj, const char* key) -> const savejson::Ordered& {
        auto it = obj.find(key);
        return (it != obj.end() && it->is_array()) ? *it : emptyArr;
    };

    delta["nodes"] = diffById(arrOrEmpty(beforeGraph, "nodes"), arrOrEmpty(afterGraph, "nodes"));
    delta["edges"] = diffById(arrOrEmpty(beforeGraph, "edges"), arrOrEmpty(afterGraph, "edges"));
    delta["links"] = diffById(arrOrEmpty(beforeGraph, "links"), arrOrEmpty(afterGraph, "links"));

    savejson::Ordered meta = savejson::Ordered::object();
    savejson::Ordered setObj = savejson::Ordered::object();
    savejson::Ordered unsetArr = savejson::Ordered::array();
    for (const char* key : {"name", "description", "tags", "settings", "access"}) {
        const auto bIt = before.find(key);
        const auto aIt = after.find(key);
        if (aIt != after.end() && (bIt == before.end() || stringifyOrdered(*bIt) != stringifyOrdered(*aIt))) {
            setObj[key] = *aIt;
        } else if (aIt == after.end() && bIt != before.end()) {
            unsetArr.push_back(key);
        }
    }
    meta["set"] = std::move(setObj);
    meta["unset"] = std::move(unsetArr);
    delta["meta"] = std::move(meta);
    return stringifyOrdered(delta);
}

std::string mergeContracts(std::string_view a, std::string_view b) {
    if (a.empty()) return std::string(b);
    if (b.empty()) return std::string(a);
    Json objA = Json::parse(a, nullptr, false);
    Json objB = Json::parse(b, nullptr, false);
    if (!objA.is_object()) return std::string(b);
    if (!objB.is_object()) return std::string(a);
    for (const auto& [k, v] : objB.items()) {
        objA[k] = v;
    }
    return objA.dump();
}

} // namespace

OptimisticWorkflowSession::OptimisticWorkflowSession(std::shared_ptr<nodetool::Receiver> receiver,
                                                     OptimisticWorkflowCallbacks callbacks,
                                                     std::string editingInstance)
    : receiver_(std::move(receiver)),
      callbacks_(std::move(callbacks)),
      editingInstance_(editingInstance.empty() ? mintHex32() : std::move(editingInstance)) {}

OptimisticWorkflowSession::~OptimisticWorkflowSession() {
    alive_->alive = false;
    watchSub_ = {};
    rpcTask_ = {};
    catchUpTask_ = {};
}

std::int64_t OptimisticWorkflowSession::nowMs() const {
    if (callbacks_.nowMs) return callbacks_.nowMs();
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::steady_clock::now().time_since_epoch())
        .count();
}

std::string OptimisticWorkflowSession::mintHex32() {
    static constexpr char kHex[] = "0123456789abcdef";
    std::random_device rd;
    std::string out;
    out.reserve(32);
    for (int i = 0; i < 32; ++i) {
        out.push_back(kHex[rd() & 0xFU]);
    }
    return out;
}

std::string OptimisticWorkflowSession::computeConflictCode(const nodetool::Error& error) {
    if (error.subject.empty()) return {};
    const Json parsed = Json::parse(error.subject, nullptr, false);
    if (parsed.is_object() && parsed.contains("conflictCode") && parsed["conflictCode"].is_string()) {
        return parsed["conflictCode"].get<std::string>();
    }
    return error.subject;
}

std::optional<std::int64_t> OptimisticWorkflowSession::parseCurrentRevision(const nodetool::Error& error) {
    if (error.subject.empty()) return std::nullopt;
    const Json parsed = Json::parse(error.subject, nullptr, false);
    if (parsed.is_object() && parsed.contains("currentRevision") && parsed["currentRevision"].is_number_integer()) {
        return parsed["currentRevision"].get<std::int64_t>();
    }
    return std::nullopt;
}

void OptimisticWorkflowSession::setDocuments(std::shared_ptr<nodetool::documents::Documents> documents) {
    documents_ = std::move(documents);
    watchSub_ = {};
    if (open_ && documents_ && documents_->supportsLiveOps()) {
        startWatch();
        if (inFlight_ && !catchUpInFlight_) {
            dispatchInFlight(*inFlight_);
        } else {
            pump();
        }
    }
}

void OptimisticWorkflowSession::setEditingInstance(std::string instance) {
    if (!instance.empty()) {
        editingInstance_ = std::move(instance);
    }
}

void OptimisticWorkflowSession::open(const nodetool::documents::LiveSnapshotResult& snapshot) {
    ++epoch_;
    watchSub_ = {};
    rpcTask_ = {};
    catchUpTask_ = {};

    documentId_ = snapshot.id;
    projectId_ = snapshot.projectId;
    confirmedCore_.init(snapshot.documentJson);
    // Align confirmedCore_ revision with snapshot.revision by recording base revision
    // when snapshot differs from 0 via a clean empty-delta marker if needed.
    if (confirmedCore_.revision() != snapshot.revision) {
        savejson::Ordered doc = confirmedCore_.document();
        doc["revision"] = snapshot.revision;
        confirmedCore_.init(stringifyOrdered(doc));
    }
    optimisticCore_.init(confirmedCore_.getSnapshot(0));
    confirmedHistory_ = snapshot.history;
    confirmedUndoMirror_.clear();
    confirmedRedoMirror_.clear();
    undoMirrorBytes_ = 0;
    localRedoBuffer_.clear();
    inFlight_.reset();
    pending_.clear();
    catchUpInFlight_ = false;
    retryInFlightAfterCatchUp_ = false;
    catchUpBuffer_.clear();
    open_ = true;

    startWatch();
    if (callbacks_.onDocumentChanged) {
        callbacks_.onDocumentChanged(optimisticCore_.getSnapshot(0), {}, true);
    }
    notifyState();
}

void OptimisticWorkflowSession::detach() {
    ++epoch_;
    open_ = false;
    documentId_.clear();
    projectId_.clear();
    watchSub_ = {};
    rpcTask_ = {};
    catchUpTask_ = {};
    inFlight_.reset();
    pending_.clear();
    confirmedUndoMirror_.clear();
    confirmedRedoMirror_.clear();
    undoMirrorBytes_ = 0;
    localRedoBuffer_.clear();
    catchUpInFlight_ = false;
    retryInFlightAfterCatchUp_ = false;
    catchUpBuffer_.clear();
    confirmedHistory_ = {};
    notifyState();
}

void OptimisticWorkflowSession::startWatch() {
    if (!documents_ || !open_ || documentId_.empty() || !receiver_) return;
    std::weak_ptr<AliveToken> weakAlive = alive_;
    const std::uint64_t boundEpoch = epoch_;
    watchSub_ = documents_->watch(
        nodetool::documents::DocumentKind::Workflow,
        documentId_,
        receiver_,
        [this, weakAlive = std::move(weakAlive), boundEpoch](const nodetool::documents::DocumentEvent& ev) {
            auto token = weakAlive.lock();
            if (!token || !token->alive || boundEpoch != epoch_) return;
            onRemoteEvent(ev);
        });
}

bool OptimisticWorkflowSession::canUndo() const noexcept {
    if (!pending_.empty() &&
        (pending_.back().kind == MutationKind::Op || pending_.back().kind == MutationKind::Batch)) {
        return true;
    }
    if (inFlight_ &&
        (inFlight_->kind == MutationKind::Op || inFlight_->kind == MutationKind::Batch) &&
        !inFlight_->settledByFeed) {
        return true;
    }
    return !confirmedUndoMirror_.empty() || confirmedHistory_.canUndo || confirmedHistory_.undoDepth > 0;
}

bool OptimisticWorkflowSession::canRedo() const noexcept {
    if (!pending_.empty() && pending_.back().kind == MutationKind::Undo) {
        return true;
    }
    if (!localRedoBuffer_.empty()) {
        return true;
    }
    return !confirmedRedoMirror_.empty() || confirmedHistory_.canRedo || confirmedHistory_.redoDepth > 0;
}

std::string OptimisticWorkflowSession::undoLabel() const {
    if (!pending_.empty() &&
        (pending_.back().kind == MutationKind::Op || pending_.back().kind == MutationKind::Batch)) {
        return pending_.back().label;
    }
    if (inFlight_ && (inFlight_->kind == MutationKind::Op || inFlight_->kind == MutationKind::Batch)) {
        return inFlight_->label;
    }
    if (!confirmedUndoMirror_.empty()) return confirmedUndoMirror_.back().label;
    return confirmedHistory_.undoLabel;
}

std::string OptimisticWorkflowSession::redoLabel() const {
    if (!pending_.empty() && pending_.back().kind == MutationKind::Undo) {
        return pending_.back().label;
    }
    if (!localRedoBuffer_.empty()) return localRedoBuffer_.back().label;
    if (!confirmedRedoMirror_.empty()) return confirmedRedoMirror_.back().label;
    return confirmedHistory_.redoLabel;
}

void OptimisticWorkflowSession::pushUndoMirror(UndoMirrorEntry entry) {
    undoMirrorBytes_ += entry.bytes();
    confirmedUndoMirror_.push_back(std::move(entry));
    trimUndoMirror();
}

void OptimisticWorkflowSession::trimUndoMirror() {
    while (confirmedUndoMirror_.size() > kMaxUndoMirrorEntries ||
           (confirmedUndoMirror_.size() > 1 && undoMirrorBytes_ > kMaxUndoMirrorBytes)) {
        undoMirrorBytes_ -= std::min(undoMirrorBytes_, confirmedUndoMirror_.front().bytes());
        confirmedUndoMirror_.pop_front();
    }
}

OptimisticEditResult OptimisticWorkflowSession::submitOp(std::string opJson,
                                                         std::string contractsJson,
                                                         std::string label,
                                                         std::string groupId,
                                                         std::string explicitIdSeed) {
    OptimisticEditResult out;
    if (!open_) {
        out.errorCode = "not_open";
        out.errorMessage = "workflow session is not open";
        return out;
    }
    if (pending_.size() >= kMaxPendingMutations) {
        out.errorCode = "queue_full";
        out.errorMessage = "pending optimistic mutation queue limit (256) reached";
        return out;
    }

    const std::string mutationId = mintHex32();
    const std::string idSeed = isValidHex32(explicitIdSeed) ? std::move(explicitIdSeed) : mutationId;

    // 0 ms local optimistic apply.
    const auto applied = optimisticCore_.applyOp(opJson, idSeed, 0, contractsJson);
    if (!applied.ok) {
        out.errorCode = applied.errorCode;
        out.errorMessage = applied.errorMessage;
        return out;
    }
    out.ok = true;
    out.changed = applied.changed;
    out.mutationId = mutationId;
    out.idSeed = idSeed;
    out.idMapJson = stringifyOrdered(applied.idMap);
    if (!applied.changed) {
        return out;
    }

    const std::string deltaJson = hasDeltaContent(applied.delta) ? stringifyOrdered(applied.delta) : std::string{};
    const std::string inverseJson =
        hasDeltaContent(applied.inverseDelta) ? stringifyOrdered(applied.inverseDelta) : std::string{};
    out.deltaJson = deltaJson;

    localRedoBuffer_.clear();
    confirmedRedoMirror_.clear();

    const std::int64_t ts = nowMs();
    // Coalesce ONLY while inFlight_ is active AND groupId is non-empty AND within 500 ms.
    // Distinct ungrouped actions are NEVER collapsed (preserves undo granularity across Cloud RTT).
    if (inFlight_.has_value() && !groupId.empty() && !pending_.empty()) {
        auto& tail = pending_.back();
        const bool tailForward = (tail.kind == MutationKind::Op || tail.kind == MutationKind::Batch);
        const bool sameGroup = (tail.groupId == groupId) && (ts - tail.timestampMs <= kCoalesceWindowMs);
        const std::size_t currentSize = batchLength(tail.payloadJson, tail.kind == MutationKind::Batch);
        if (tailForward && sameGroup && currentSize < wfcore::kMaxWorkflowBatchOps) {
            tail.payloadJson = makeBatchFromOpAndOp(tail.payloadJson, tail.kind == MutationKind::Batch, opJson);
            tail.kind = MutationKind::Batch;
            tail.contractsJson = mergeContracts(tail.contractsJson, contractsJson);
            tail.timestampMs = ts;
            if (!label.empty()) tail.label = std::move(label);
            // Keep tail.localInverseDeltaJson (original inverse before the coalesced burst!).
            tail.localDeltaJson = deltaJson;
            out.dispatched = true;
            if (callbacks_.onDocumentChanged) {
                callbacks_.onDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
            }
            notifyState();
            return out;
        }
    }

    QueuedMutation q;
    q.kind = MutationKind::Op;
    q.mutationId = mutationId;
    q.idSeed = idSeed;
    q.payloadJson = std::move(opJson);
    q.contractsJson = std::move(contractsJson);
    q.label = std::move(label);
    q.groupId = std::move(groupId);
    q.timestampMs = ts;
    q.localDeltaJson = deltaJson;
    q.localInverseDeltaJson = inverseJson;
    pending_.push_back(std::move(q));
    out.dispatched = true;

    if (callbacks_.onDocumentChanged) {
        callbacks_.onDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
    }
    pump();
    notifyState();
    return out;
}

OptimisticEditResult OptimisticWorkflowSession::submitBatch(std::string opsJson,
                                                            std::string contractsJson,
                                                            std::string label,
                                                            std::string groupId,
                                                            std::string explicitIdSeed) {
    OptimisticEditResult out;
    if (!open_) {
        out.errorCode = "not_open";
        out.errorMessage = "workflow session is not open";
        return out;
    }
    if (pending_.size() >= kMaxPendingMutations) {
        out.errorCode = "queue_full";
        out.errorMessage = "pending optimistic mutation queue limit (256) reached";
        return out;
    }
    const std::string mutationId = mintHex32();
    const std::string idSeed = isValidHex32(explicitIdSeed) ? std::move(explicitIdSeed) : mutationId;

    const auto applied = optimisticCore_.applyBatch(opsJson, idSeed, contractsJson);
    if (!applied.ok) {
        out.errorCode = applied.errorCode;
        out.errorMessage = applied.errorMessage;
        return out;
    }
    out.ok = true;
    out.changed = applied.changed;
    out.mutationId = mutationId;
    out.idSeed = idSeed;
    out.idMapJson = stringifyOrdered(applied.idMap);
    if (!applied.changed) {
        return out;
    }

    const std::string deltaJson = hasDeltaContent(applied.delta) ? stringifyOrdered(applied.delta) : std::string{};
    const std::string inverseJson =
        hasDeltaContent(applied.inverseDelta) ? stringifyOrdered(applied.inverseDelta) : std::string{};
    out.deltaJson = deltaJson;

    localRedoBuffer_.clear();
    confirmedRedoMirror_.clear();

    QueuedMutation q;
    q.kind = MutationKind::Batch;
    q.mutationId = mutationId;
    q.idSeed = idSeed;
    q.payloadJson = std::move(opsJson);
    q.contractsJson = std::move(contractsJson);
    q.label = std::move(label);
    q.groupId = std::move(groupId);
    q.timestampMs = nowMs();
    q.localDeltaJson = deltaJson;
    q.localInverseDeltaJson = inverseJson;
    pending_.push_back(std::move(q));
    out.dispatched = true;

    if (callbacks_.onDocumentChanged) {
        callbacks_.onDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
    }
    pump();
    notifyState();
    return out;
}

OptimisticEditResult OptimisticWorkflowSession::undo() {
    OptimisticEditResult out;
    if (!open_) {
        out.errorCode = "not_open";
        out.errorMessage = "workflow session is not open";
        return out;
    }

    const std::int64_t ts = nowMs();
    // Case 1: cancel unsent pending forward edit in 0 ms (zero RPCs unless coalesced with inFlight_).
    if (!pending_.empty() &&
        (pending_.back().kind == MutationKind::Op || pending_.back().kind == MutationKind::Batch)) {
        QueuedMutation tail = std::move(pending_.back());
        pending_.pop_back();
        const bool sharesGroupWithInFlight =
            inFlight_.has_value() &&
            !tail.groupId.empty() &&
            tail.groupId == inFlight_->groupId &&
            (ts - inFlight_->timestampMs <= kCoalesceWindowMs) &&
            (inFlight_->kind == MutationKind::Op || inFlight_->kind == MutationKind::Batch);

        std::string deltaJson;
        if (!tail.localInverseDeltaJson.empty()) {
            const auto res = optimisticCore_.applyDelta(tail.localInverseDeltaJson);
            if (res.ok) deltaJson = tail.localInverseDeltaJson;
        }
        localRedoBuffer_.push_back(std::move(tail));

        if (sharesGroupWithInFlight) {
            if (!inFlight_->localInverseDeltaJson.empty()) {
                (void)optimisticCore_.applyDelta(inFlight_->localInverseDeltaJson);
            }
            QueuedMutation u;
            u.kind = MutationKind::Undo;
            u.mutationId = mintHex32();
            u.idSeed = u.mutationId;
            u.targetMutationId = inFlight_->mutationId;
            u.label = inFlight_->label;
            u.timestampMs = ts;
            u.localDeltaJson = inFlight_->localInverseDeltaJson;
            u.localInverseDeltaJson = inFlight_->localDeltaJson;
            pending_.push_back(std::move(u));
            recomputeOptimistic(true, false);
            out.ok = true;
            out.changed = true;
            out.dispatched = true;
            notifyState();
            return out;
        }

        out.ok = true;
        out.changed = true;
        out.deltaJson = deltaJson;
        out.dispatched = false;
        if (callbacks_.onDocumentChanged) {
            callbacks_.onDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
        }
        notifyState();
        return out;
    }

    // Case 2: undo against in-flight forward edit (bound to its mutationId).
    const bool alreadyUndoingInFlight =
        inFlight_.has_value() &&
        std::any_of(pending_.begin(), pending_.end(), [&](const QueuedMutation& m) {
            return m.kind == MutationKind::Undo && m.targetMutationId == inFlight_->mutationId;
        });
    if (inFlight_ && !inFlight_->settledByFeed && !alreadyUndoingInFlight &&
        (inFlight_->kind == MutationKind::Op || inFlight_->kind == MutationKind::Batch)) {
        std::string deltaJson;
        if (!inFlight_->localInverseDeltaJson.empty()) {
            const auto res = optimisticCore_.applyDelta(inFlight_->localInverseDeltaJson);
            if (res.ok) deltaJson = inFlight_->localInverseDeltaJson;
        }
        QueuedMutation u;
        u.kind = MutationKind::Undo;
        u.mutationId = mintHex32();
        u.idSeed = u.mutationId;
        u.targetMutationId = inFlight_->mutationId;
        u.label = inFlight_->label;
        u.timestampMs = ts;
        u.localDeltaJson = inFlight_->localInverseDeltaJson;
        u.localInverseDeltaJson = inFlight_->localDeltaJson;
        pending_.push_back(std::move(u));
        out.ok = true;
        out.changed = true;
        out.deltaJson = deltaJson;
        out.dispatched = true;
        if (callbacks_.onDocumentChanged) {
            callbacks_.onDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
        }
        notifyState();
        return out;
    }

    // Case 3: undo against confirmedUndoMirror_ with 0 ms local preview.
    if (!confirmedUndoMirror_.empty()) {
        UndoMirrorEntry entry = std::move(confirmedUndoMirror_.back());
        confirmedUndoMirror_.pop_back();
        undoMirrorBytes_ -= std::min(undoMirrorBytes_, entry.bytes());

        std::string deltaJson;
        if (!entry.inverseDeltaJson.empty()) {
            const auto res = optimisticCore_.applyDelta(entry.inverseDeltaJson);
            if (res.ok) deltaJson = entry.inverseDeltaJson;
        }
        QueuedMutation u;
        u.kind = MutationKind::Undo;
        u.mutationId = mintHex32();
        u.idSeed = u.mutationId;
        if (entry.seq > 0) u.targetSeq = entry.seq;
        u.targetMutationId = entry.mutationId;
        u.label = entry.label;
        u.timestampMs = ts;
        u.localDeltaJson = entry.inverseDeltaJson;
        u.localInverseDeltaJson = entry.forwardDeltaJson;
        confirmedRedoMirror_.push_back(std::move(entry));
        pending_.push_back(std::move(u));
        out.ok = true;
        out.changed = true;
        out.deltaJson = deltaJson;
        out.dispatched = true;
        if (callbacks_.onDocumentChanged) {
            callbacks_.onDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
        }
        pump();
        notifyState();
        return out;
    }

    // Case 4: pre-open / post-snapshot history (no local mirror yet). Dispatch without blind preview.
    if (confirmedHistory_.canUndo || confirmedHistory_.undoDepth > 0) {
        QueuedMutation u;
        u.kind = MutationKind::Undo;
        u.mutationId = mintHex32();
        u.idSeed = u.mutationId;
        u.targetSeq = confirmedHistory_.topUndoSeq;
        u.targetMutationId = confirmedHistory_.topUndoMutationId;
        u.label = confirmedHistory_.undoLabel;
        u.timestampMs = ts;
        pending_.push_back(std::move(u));
        out.ok = true;
        out.changed = false;
        out.dispatched = true;
        pump();
        notifyState();
        return out;
    }

    out.errorCode = "nothing_to_undo";
    out.errorMessage = "no undo entries available";
    return out;
}

OptimisticEditResult OptimisticWorkflowSession::redo() {
    OptimisticEditResult out;
    if (!open_) {
        out.errorCode = "not_open";
        out.errorMessage = "workflow session is not open";
        return out;
    }

    // Case 1: cancel an unsent pending Undo locally in 0 ms (zero RPCs!).
    if (!pending_.empty() && pending_.back().kind == MutationKind::Undo) {
        QueuedMutation cancelled = std::move(pending_.back());
        pending_.pop_back();
        if (!cancelled.targetMutationId.empty()) {
            // Restore mirrored entry if we popped one.
            if (!confirmedRedoMirror_.empty() &&
                confirmedRedoMirror_.back().mutationId == cancelled.targetMutationId) {
                UndoMirrorEntry restored = std::move(confirmedRedoMirror_.back());
                confirmedRedoMirror_.pop_back();
                pushUndoMirror(std::move(restored));
            }
        }
        std::string deltaJson;
        if (!cancelled.localInverseDeltaJson.empty()) {
            const auto res = optimisticCore_.applyDelta(cancelled.localInverseDeltaJson);
            if (res.ok) deltaJson = cancelled.localInverseDeltaJson;
        }
        out.ok = true;
        out.changed = true;
        out.deltaJson = deltaJson;
        out.dispatched = false;
        if (callbacks_.onDocumentChanged) {
            callbacks_.onDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
        }
        notifyState();
        return out;
    }

    // Case 2: replay cancelled unsent forward edit from localRedoBuffer_.
    if (!localRedoBuffer_.empty()) {
        QueuedMutation restored = std::move(localRedoBuffer_.back());
        localRedoBuffer_.pop_back();
        if (restored.kind == MutationKind::Op) {
            return submitOp(std::move(restored.payloadJson), std::move(restored.contractsJson),
                            std::move(restored.label), std::move(restored.groupId),
                            std::move(restored.idSeed));
        }
        return submitBatch(std::move(restored.payloadJson), std::move(restored.contractsJson),
                           std::move(restored.label), std::move(restored.groupId),
                           std::move(restored.idSeed));
    }

    // Case 3: redo from confirmedRedoMirror_ with 0 ms local preview.
    if (!confirmedRedoMirror_.empty()) {
        UndoMirrorEntry entry = std::move(confirmedRedoMirror_.back());
        confirmedRedoMirror_.pop_back();
        std::string deltaJson;
        if (!entry.forwardDeltaJson.empty()) {
            const auto res = optimisticCore_.applyDelta(entry.forwardDeltaJson);
            if (res.ok) deltaJson = entry.forwardDeltaJson;
        }
        QueuedMutation r;
        r.kind = MutationKind::Redo;
        r.mutationId = mintHex32();
        r.idSeed = r.mutationId;
        if (entry.seq > 0) r.targetSeq = entry.seq;
        r.targetMutationId = entry.mutationId;
        r.label = entry.label;
        r.timestampMs = nowMs();
        r.localDeltaJson = entry.forwardDeltaJson;
        r.localInverseDeltaJson = entry.inverseDeltaJson;
        pushUndoMirror(std::move(entry));
        pending_.push_back(std::move(r));
        out.ok = true;
        out.changed = true;
        out.deltaJson = deltaJson;
        out.dispatched = true;
        if (callbacks_.onDocumentChanged) {
            callbacks_.onDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
        }
        pump();
        notifyState();
        return out;
    }

    // Case 4: server redo when mirror is empty.
    if (confirmedHistory_.canRedo || confirmedHistory_.redoDepth > 0) {
        QueuedMutation r;
        r.kind = MutationKind::Redo;
        r.mutationId = mintHex32();
        r.idSeed = r.mutationId;
        r.targetSeq = confirmedHistory_.topRedoSeq;
        r.targetMutationId = confirmedHistory_.topRedoMutationId;
        r.label = confirmedHistory_.redoLabel;
        r.timestampMs = nowMs();
        pending_.push_back(std::move(r));
        out.ok = true;
        out.changed = false;
        out.dispatched = true;
        pump();
        notifyState();
        return out;
    }

    out.errorCode = "nothing_to_redo";
    out.errorMessage = "no redo entries available";
    return out;
}

nodetool::Op<nodetool::documents::LiveCheckpointOutcome>
OptimisticWorkflowSession::checkpoint(std::string name, std::string saveType) {
    if (!documents_ || !documents_->supportsLiveOps() || !open_) {
        nodetool::Completion<nodetool::documents::LiveCheckpointOutcome> out;
        auto op = out.operation();
        out.complete(nodetool::Error{nodetool::Errc::Unsupported, "live checkpoint unavailable", {}});
        return op;
    }
    nodetool::documents::LiveCheckpointRequest req;
    req.kind = "workflow";
    req.id = documentId_;
    req.expectedRevision = confirmedCore_.revision();
    req.name = std::move(name);
    req.saveType = std::move(saveType);
    req.projectId = projectId_;
    return documents_->checkpoint(std::move(req));
}

void OptimisticWorkflowSession::emitUiHint(std::string hintType, std::string payloadJson) {
    if (!documents_ || !documents_->supportsLiveOps() || !open_) return;
    nodetool::documents::LiveUiHintRequest req;
    req.kind = "workflow";
    req.id = documentId_;
    req.hintType = std::move(hintType);
    req.payloadJson = std::move(payloadJson);
    req.editingInstance = editingInstance_;
    req.projectId = projectId_;
    (void)documents_->emitUiHint(std::move(req));
}

void OptimisticWorkflowSession::pump() {
    if (!open_ || !documents_ || !documents_->supportsLiveOps() || !receiver_) return;
    if (inFlight_.has_value() || catchUpInFlight_ || pending_.empty()) return;
    QueuedMutation next = std::move(pending_.front());
    pending_.pop_front();
    next.baseConfirmedRevision = confirmedCore_.revision();
    next.settledByFeed = false;
    inFlight_ = std::move(next);
    dispatchInFlight(*inFlight_);
}

void OptimisticWorkflowSession::dispatchInFlight(QueuedMutation mutation) {
    const std::uint64_t boundEpoch = epoch_;
    const std::string sentId = mutation.mutationId;
    std::optional<nodetool::Op<nodetool::documents::LiveMutationOutcome>> op;
    switch (mutation.kind) {
    case MutationKind::Op: {
        nodetool::documents::LiveApplyOpRequest req;
        req.kind = "workflow";
        req.id = documentId_;
        req.opJson = mutation.payloadJson;
        req.expectedRevision = confirmedCore_.revision();
        req.mutationId = mutation.mutationId;
        req.idSeed = mutation.idSeed;
        req.label = mutation.label;
        req.groupId = mutation.groupId;
        req.editingInstance = editingInstance_;
        req.nodeTypeContractsJson = mutation.contractsJson;
        req.projectId = projectId_;
        op.emplace(documents_->applyOp(std::move(req)));
        break;
    }
    case MutationKind::Batch: {
        nodetool::documents::LiveApplyBatchRequest req;
        req.kind = "workflow";
        req.id = documentId_;
        req.opsJson = mutation.payloadJson;
        req.expectedRevision = confirmedCore_.revision();
        req.mutationId = mutation.mutationId;
        req.idSeed = mutation.idSeed;
        req.label = mutation.label;
        req.groupId = mutation.groupId;
        req.editingInstance = editingInstance_;
        req.nodeTypeContractsJson = mutation.contractsJson;
        req.projectId = projectId_;
        op.emplace(documents_->applyBatch(std::move(req)));
        break;
    }
    case MutationKind::Undo: {
        nodetool::documents::LiveUndoRequest req;
        req.kind = "workflow";
        req.id = documentId_;
        req.expectedRevision = confirmedCore_.revision();
        req.mutationId = mutation.mutationId;
        req.targetSeq = mutation.targetSeq;
        req.targetMutationId = mutation.targetMutationId;
        req.allowCrossUserUndo = mutation.allowCrossUserUndo;
        req.editingInstance = editingInstance_;
        req.projectId = projectId_;
        op.emplace(documents_->undo(std::move(req)));
        break;
    }
    case MutationKind::Redo: {
        nodetool::documents::LiveUndoRequest req;
        req.kind = "workflow";
        req.id = documentId_;
        req.expectedRevision = confirmedCore_.revision();
        req.mutationId = mutation.mutationId;
        req.targetSeq = mutation.targetSeq;
        req.targetMutationId = mutation.targetMutationId;
        req.allowCrossUserUndo = mutation.allowCrossUserUndo;
        req.editingInstance = editingInstance_;
        req.projectId = projectId_;
        op.emplace(documents_->redo(std::move(req)));
        break;
    }
    }

    std::weak_ptr<AliveToken> weakAlive = alive_;
    rpcTask_ = std::move(*op).then(
        receiver_,
        [this, weakAlive = std::move(weakAlive), boundEpoch, sentId](
            nodetool::Result<nodetool::documents::LiveMutationOutcome> result) mutable {
            auto token = weakAlive.lock();
            if (!token || !token->alive || boundEpoch != epoch_) return;
            handleMutationResponse(boundEpoch, sentId, std::move(result));
        });
}

void OptimisticWorkflowSession::handleMutationResponse(
    std::uint64_t epoch,
    std::string sentMutationId,
    nodetool::Result<nodetool::documents::LiveMutationOutcome> result) {
    if (epoch != epoch_ || !inFlight_ || inFlight_->mutationId != sentMutationId) return;

    if (!result) {
        const auto& err = result.error();
        const std::string conflictCode = computeConflictCode(err);

        if (err.code == nodetool::Errc::Conflict) {
            if (conflictCode == "cross_user_undo_confirmation_required" ||
                conflictCode == "undo_target_changed") {
                inFlight_.reset();
                recomputeOptimistic(true, false);
                if (callbacks_.onConflict) callbacks_.onConflict(conflictCode, err.message);
                startCatchUp();
                notifyState();
                return;
            }
            // Standard revision conflict: catch up, then replay [inFlight_, ...pending_].
            // If inFlight_ replays cleanly, dispatch again with a FRESH mutationId and
            // the SAME immutable idSeed!
            retryInFlightAfterCatchUp_ = true;
            startCatchUp();
            notifyState();
            return;
        }

        if (err.retryable && inFlight_->retryCount < kMaxNetworkRetries) {
            ++inFlight_->retryCount;
            // Preserve exact mutationId and idSeed for server idempotency replay!
            dispatchInFlight(*inFlight_);
            return;
        }

        // Non-retryable failure (e.g. validation error / permission denied):
        // drop inFlight_ AND any queued undo bound to it.
        const std::string droppedId = inFlight_->mutationId;
        inFlight_.reset();
        dropBoundUndos(droppedId);
        recomputeOptimistic(true, false);
        if (callbacks_.onConflict) callbacks_.onConflict(conflictCode.empty() ? "rejected" : conflictCode, err.message);
        pump();
        notifyState();
        return;
    }

    const auto& outcome = result.value();
    QueuedMutation done = std::move(*inFlight_);
    inFlight_.reset();

    if (done.settledByFeed) {
        confirmedHistory_ = outcome.history;
        pump();
        notifyState();
        return;
    }

    if (outcome.baseRevision == confirmedCore_.revision()) {
        const bool isUndo = (done.kind == MutationKind::Undo);
        const bool isRedo = (done.kind == MutationKind::Redo);
        if (outcome.deltaJson && !outcome.deltaJson->empty() && !outcome.deltaOmitted) {
            applyConfirmedDelta(*outcome.deltaJson, outcome.revision, done.mutationId, done.groupId,
                                done.label, isUndo, isRedo);
        } else {
            // outcome.deltaOmitted == true: promote local post-inFlight state directly without an extra RTT.
            wfcore::WorkflowOpOutcome localRes;
            if (done.kind == MutationKind::Op) {
                localRes = confirmedCore_.applyOp(done.payloadJson, done.idSeed, 0, done.contractsJson);
            } else if (done.kind == MutationKind::Batch) {
                localRes = confirmedCore_.applyBatch(done.payloadJson, done.idSeed, done.contractsJson);
            } else if (!done.localDeltaJson.empty()) {
                const auto dr = confirmedCore_.applyDelta(done.localDeltaJson);
                localRes.ok = dr.ok;
                localRes.inverseDelta = dr.inverseDelta;
            }
            if (localRes.ok && (done.kind == MutationKind::Op || done.kind == MutationKind::Batch)) {
                UndoMirrorEntry entry;
                entry.seq = outcome.history.topUndoSeq.value_or(0);
                entry.mutationId = done.mutationId;
                entry.groupId = done.groupId;
                entry.label = done.label;
                entry.timestampMs = done.timestampMs;
                entry.forwardDeltaJson = hasDeltaContent(localRes.delta) ? stringifyOrdered(localRes.delta) : done.localDeltaJson;
                entry.inverseDeltaJson = hasDeltaContent(localRes.inverseDelta) ? stringifyOrdered(localRes.inverseDelta) : done.localInverseDeltaJson;
                pushUndoMirror(std::move(entry));
            } else if (!localRes.ok) {
                confirmedHistory_ = outcome.history;
                startCatchUp();
                notifyState();
                return;
            }
        }
        // Keep seq/mutationId accurate on the newest mirror entry.
        if (!confirmedUndoMirror_.empty() && confirmedUndoMirror_.back().mutationId == done.mutationId &&
            outcome.history.topUndoSeq.has_value()) {
            confirmedUndoMirror_.back().seq = *outcome.history.topUndoSeq;
        }
        confirmedHistory_ = outcome.history;
        recomputeOptimistic(false, false);
        pump();
        notifyState();
        return;
    }

    // Server rebased or jumped ahead (`rebasedFrom` or missed events): catch up cleanly.
    confirmedHistory_ = outcome.history;
    startCatchUp();
    notifyState();
}

void OptimisticWorkflowSession::dropBoundUndos(std::string_view droppedMutationId) {
    if (droppedMutationId.empty()) return;
    std::erase_if(pending_, [&](const QueuedMutation& m) {
        return m.kind == MutationKind::Undo && m.targetMutationId == droppedMutationId;
    });
}

void OptimisticWorkflowSession::applyConfirmedDelta(std::string_view deltaJson,
                                                    std::int64_t newRevision,
                                                    std::string_view mutationId,
                                                    std::string_view groupId,
                                                    std::string_view label,
                                                    bool isUndo,
                                                    bool isRedo) {
    (void)newRevision;
    const auto applied = confirmedCore_.applyDelta(deltaJson);
    if (!applied.ok) return;
    const std::string inverseJson =
        hasDeltaContent(applied.inverseDelta) ? stringifyOrdered(applied.inverseDelta) : std::string{};
    if (!isUndo && !isRedo) {
        UndoMirrorEntry entry;
        entry.mutationId = std::string(mutationId);
        entry.groupId = std::string(groupId);
        entry.label = std::string(label);
        entry.timestampMs = nowMs();
        entry.forwardDeltaJson = std::string(deltaJson);
        entry.inverseDeltaJson = inverseJson;
        pushUndoMirror(std::move(entry));
    }
}

void OptimisticWorkflowSession::onRemoteEvent(const nodetool::documents::DocumentEvent& event) {
    if (!open_) return;
    if (event.isUiHint) {
        if (callbacks_.onUiHint) callbacks_.onUiHint(event.uiHintJson);
        return;
    }
    if (!event.id.empty() && event.id != documentId_) return;
    if (event.event == nodetool::documents::ChangeEvent::Resync) {
        startCatchUp();
        return;
    }
    if (catchUpInFlight_) {
        catchUpBuffer_.push_back(event);
        return;
    }

    const auto evRev = event.revision.rev;
    if (!evRev.has_value()) {
        startCatchUp();
        return;
    }
    // Idempotent ignore for already-applied revisions / duplicate self-echoes.
    if (*evRev <= confirmedCore_.revision()) {
        return;
    }

    // Early WebSocket self-echo: settle `inFlight_` before its HTTP reply arrives.
    if (inFlight_ && !inFlight_->settledByFeed &&
        !event.mutationId.empty() && event.mutationId == inFlight_->mutationId &&
        event.baseRevision.has_value() && *event.baseRevision == confirmedCore_.revision()) {
        if (event.deltaJson && !event.deltaJson->empty() && !event.deltaOmitted) {
            applyConfirmedDelta(*event.deltaJson, *evRev, inFlight_->mutationId, inFlight_->groupId,
                                inFlight_->label, inFlight_->kind == MutationKind::Undo,
                                inFlight_->kind == MutationKind::Redo);
            inFlight_->settledByFeed = true;
            if (!event.historyJson.empty()) {
                // Keep existing history until HTTP reply unless parse succeeds.
            }
            notifyState();
            return;
        }
        startCatchUp();
        return;
    }

    // Contiguous remote delta: apply to confirmedCore_, push inverse for 0 ms local Cmd+Z,
    // then deterministically replay [inFlight? (if !settledByFeed), ...pending_].
    if (!event.deltaOmitted && event.deltaJson && !event.deltaJson->empty() &&
        event.baseRevision.has_value() && *event.baseRevision == confirmedCore_.revision()) {
        const auto applied = confirmedCore_.applyDelta(*event.deltaJson);
        if (!applied.ok) {
            startCatchUp();
            return;
        }
        UndoMirrorEntry entry;
        entry.mutationId = event.mutationId;
        entry.timestampMs = nowMs();
        entry.forwardDeltaJson = *event.deltaJson;
        entry.inverseDeltaJson =
            hasDeltaContent(applied.inverseDelta) ? stringifyOrdered(applied.inverseDelta) : std::string{};
        pushUndoMirror(std::move(entry));
        confirmedRedoMirror_.clear();

        recomputeOptimistic(true, false);
        notifyState();
        return;
    }

    // Gap or deltaOmitted: single-flight catch-up.
    startCatchUp();
}

void OptimisticWorkflowSession::recomputeOptimistic(bool emitChange, bool fullReplace, std::string_view fastDeltaJson) {
    wfcore::WorkflowDocumentCore before;
    before.init(optimisticCore_.getSnapshot(0));

    optimisticCore_.init(confirmedCore_.getSnapshot(0));

    auto replayOne = [&](QueuedMutation& m) -> bool {
        if (m.kind == MutationKind::Op) {
            const auto res = optimisticCore_.applyOp(m.payloadJson, m.idSeed, 0, m.contractsJson);
            if (!res.ok) return false;
            if (hasDeltaContent(res.delta)) m.localDeltaJson = stringifyOrdered(res.delta);
            if (hasDeltaContent(res.inverseDelta)) m.localInverseDeltaJson = stringifyOrdered(res.inverseDelta);
            return true;
        }
        if (m.kind == MutationKind::Batch) {
            const auto res = optimisticCore_.applyBatch(m.payloadJson, m.idSeed, m.contractsJson);
            if (!res.ok) return false;
            if (hasDeltaContent(res.delta)) m.localDeltaJson = stringifyOrdered(res.delta);
            if (hasDeltaContent(res.inverseDelta)) m.localInverseDeltaJson = stringifyOrdered(res.inverseDelta);
            return true;
        }
        if (!m.localDeltaJson.empty()) {
            return optimisticCore_.applyDelta(m.localDeltaJson).ok;
        }
        return true;
    };

    if (inFlight_ && !inFlight_->settledByFeed) {
        if (!replayOne(*inFlight_)) {
            const std::string droppedId = inFlight_->mutationId;
            const std::string droppedLabel = inFlight_->label;
            inFlight_.reset();
            dropBoundUndos(droppedId);
            if (callbacks_.onConflict) {
                callbacks_.onConflict("rebased_drop",
                                      droppedLabel.empty() ? "Queued edit conflicted with remote changes" : droppedLabel);
            }
        }
    }

    std::deque<QueuedMutation> kept;
    std::vector<std::string> droppedIds;
    while (!pending_.empty()) {
        QueuedMutation item = std::move(pending_.front());
        pending_.pop_front();
        if (item.kind == MutationKind::Undo && !item.targetMutationId.empty() &&
            std::find(droppedIds.begin(), droppedIds.end(), item.targetMutationId) != droppedIds.end()) {
            continue;
        }
        if (!replayOne(item)) {
            droppedIds.push_back(item.mutationId);
            if (callbacks_.onConflict) {
                callbacks_.onConflict("rebased_drop",
                                      item.label.empty() ? "Queued edit conflicted with remote changes" : item.label);
            }
            continue;
        }
        kept.push_back(std::move(item));
    }
    pending_ = std::move(kept);

    if (emitChange && callbacks_.onDocumentChanged) {
        const std::string diffDelta =
            (!fullReplace && fastDeltaJson.empty()) ? composeHistoryDelta(before, optimisticCore_) : std::string(fastDeltaJson);
        callbacks_.onDocumentChanged(optimisticCore_.getSnapshot(0), diffDelta, fullReplace);
    }
}

void OptimisticWorkflowSession::startCatchUp() {
    if (catchUpInFlight_ || !documents_ || !documents_->supportsLiveOps() || !open_ || !receiver_) return;
    catchUpInFlight_ = true;
    const std::uint64_t boundEpoch = epoch_;
    std::weak_ptr<AliveToken> weakAlive = alive_;
    catchUpTask_ = documents_->getDeltasSince("workflow", documentId_, confirmedCore_.revision(), projectId_)
                       .then(receiver_, [this, weakAlive = std::move(weakAlive), boundEpoch](
                                            nodetool::Result<nodetool::documents::LiveDeltasSinceResult> result) mutable {
                           auto token = weakAlive.lock();
                           if (!token || !token->alive || boundEpoch != epoch_) return;
                           handleDeltasCaughtUp(boundEpoch, std::move(result));
                       });
}

void OptimisticWorkflowSession::handleDeltasCaughtUp(
    std::uint64_t epoch,
    nodetool::Result<nodetool::documents::LiveDeltasSinceResult> result) {
    if (epoch != epoch_) return;
    if (!result || result.value().fullReloadRequired) {
        std::weak_ptr<AliveToken> weakAlive = alive_;
        catchUpTask_ = documents_->getSnapshot("workflow", documentId_, projectId_)
                           .then(receiver_, [this, weakAlive = std::move(weakAlive), epoch](
                                                nodetool::Result<nodetool::documents::LiveSnapshotResult> snap) mutable {
                               auto token = weakAlive.lock();
                               if (!token || !token->alive || epoch != epoch_) return;
                               handleSnapshotCaughtUp(epoch, std::move(snap));
                           });
        return;
    }

    const auto& data = result.value();
    for (const auto& entry : data.deltas) {
        if (entry.deltaOmitted || !entry.deltaJson) {
            std::weak_ptr<AliveToken> weakAlive = alive_;
            catchUpTask_ = documents_->getSnapshot("workflow", documentId_, projectId_)
                               .then(receiver_, [this, weakAlive = std::move(weakAlive), epoch](
                                                    nodetool::Result<nodetool::documents::LiveSnapshotResult> snap) mutable {
                                   auto token = weakAlive.lock();
                                   if (!token || !token->alive || epoch != epoch_) return;
                                   handleSnapshotCaughtUp(epoch, std::move(snap));
                               });
            return;
        }
        applyConfirmedDelta(*entry.deltaJson, entry.revision, entry.mutationId, {}, {},
                            entry.transitionType == "undo", entry.transitionType == "redo");
    }
    confirmedHistory_ = data.history;
    drainCatchUpBuffer();
}

void OptimisticWorkflowSession::handleSnapshotCaughtUp(
    std::uint64_t epoch,
    nodetool::Result<nodetool::documents::LiveSnapshotResult> result) {
    if (epoch != epoch_) return;
    if (!result) {
        catchUpInFlight_ = false;
        retryInFlightAfterCatchUp_ = false;
        catchUpBuffer_.clear();
        notifyState();
        return;
    }
    const auto& snap = result.value();
    confirmedCore_.init(snap.documentJson);
    if (confirmedCore_.revision() != snap.revision) {
        savejson::Ordered doc = confirmedCore_.document();
        doc["revision"] = snap.revision;
        confirmedCore_.init(stringifyOrdered(doc));
    }
    confirmedHistory_ = snap.history;
    confirmedUndoMirror_.clear();
    confirmedRedoMirror_.clear();
    undoMirrorBytes_ = 0;
    drainCatchUpBuffer();
}

void OptimisticWorkflowSession::drainCatchUpBuffer() {
    catchUpInFlight_ = false;
    auto buffered = std::exchange(catchUpBuffer_, {});
    const std::int64_t caughtUpRev = confirmedCore_.revision();
    for (const auto& ev : buffered) {
        if (ev.revision.rev.has_value() && *ev.revision.rev > caughtUpRev) {
            onRemoteEvent(ev);
        }
    }
    recomputeOptimistic(true, false);

    if (std::exchange(retryInFlightAfterCatchUp_, false) && inFlight_ && !inFlight_->settledByFeed) {
        // Rotate transport mutationId, KEEP immutable idSeed unchanged!
        inFlight_->mutationId = mintHex32();
        inFlight_->retryCount = 0;
        dispatchInFlight(*inFlight_);
    } else {
        pump();
    }
    notifyState();
}

void OptimisticWorkflowSession::notifyState() {
    if (callbacks_.onStateChanged) callbacks_.onStateChanged();
}

} // namespace nodetool::node_editor
