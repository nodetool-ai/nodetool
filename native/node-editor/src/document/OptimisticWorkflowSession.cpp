#include "OptimisticWorkflowSession.h"

#include "common/save_json.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <deque>
#include <optional>
#include <random>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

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
    return savejson::stringifyExact(value, 0);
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

bool hasStableUniqueIds(const savejson::Ordered& arr) {
    if (!arr.is_array()) return true;
    std::unordered_set<std::string_view> seen;
    seen.reserve(arr.size());
    for (const auto& item : arr) {
        if (!item.is_object()) return false;
        const auto it = item.find("id");
        if (it == item.end() || !it->is_string()) return false;
        const std::string_view id = it->get_ref<const std::string&>();
        if (id.empty() || !seen.insert(id).second) return false;
    }
    return true;
}

// O(N) workflow delta computation using hash-indexed lookups while preserving
// array iteration order and optional `links` presence (CPP-160, CARBON-CRIT-3).
// Returns std::nullopt when any entity array lacks stable unique IDs (requiring
// a full `"replace"` delta rather than an ID-keyed patch).
std::optional<std::string> composeHistoryDelta(const wfcore::WorkflowDocumentCore& beforeCore,
                                               const wfcore::WorkflowDocumentCore& afterCore) {
    const auto& before = beforeCore.document();
    const auto& after = afterCore.document();
    const auto emptyObj = savejson::Ordered::object();
    const auto& beforeGraph = (before.contains("graph") && before["graph"].is_object())
                                  ? before.at("graph")
                                  : emptyObj;
    const auto& afterGraph = (after.contains("graph") && after["graph"].is_object())
                                 ? after.at("graph")
                                 : emptyObj;

    const auto emptyArr = savejson::Ordered::array();
    auto arrOrEmpty = [&](const savejson::Ordered& obj, const char* key) -> const savejson::Ordered& {
        auto it = obj.find(key);
        return (it != obj.end() && it->is_array()) ? *it : emptyArr;
    };

    const auto& beforeNodes = arrOrEmpty(beforeGraph, "nodes");
    const auto& afterNodes = arrOrEmpty(afterGraph, "nodes");
    const auto& beforeEdges = arrOrEmpty(beforeGraph, "edges");
    const auto& afterEdges = arrOrEmpty(afterGraph, "edges");
    const auto& beforeLinks = arrOrEmpty(beforeGraph, "links");
    const auto& afterLinks = arrOrEmpty(afterGraph, "links");

    if (!hasStableUniqueIds(beforeNodes) || !hasStableUniqueIds(afterNodes) ||
        !hasStableUniqueIds(beforeEdges) || !hasStableUniqueIds(afterEdges) ||
        !hasStableUniqueIds(beforeLinks) || !hasStableUniqueIds(afterLinks)) {
        return std::nullopt;
    }

    savejson::Ordered delta = savejson::Ordered::object();
    delta["kind"] = "workflow";

    auto diffById = [](const savejson::Ordered& prevArr, const savejson::Ordered& nextArr) {
        savejson::Ordered out = savejson::Ordered::object();
        savejson::Ordered removed = savejson::Ordered::array();
        savejson::Ordered upserted = savejson::Ordered::array();

        std::unordered_map<std::string_view, const savejson::Ordered*> prevMap;
        std::vector<std::string_view> prevOrder;
        if (prevArr.is_array()) {
            prevMap.reserve(prevArr.size());
            prevOrder.reserve(prevArr.size());
            for (const auto& item : prevArr) {
                const std::string_view id = item.at("id").get_ref<const std::string&>();
                prevMap.emplace(id, &item);
                prevOrder.push_back(id);
            }
        }
        std::unordered_map<std::string_view, const savejson::Ordered*> nextMap;
        std::vector<std::string_view> nextOrder;
        if (nextArr.is_array()) {
            nextMap.reserve(nextArr.size());
            nextOrder.reserve(nextArr.size());
            for (const auto& item : nextArr) {
                const std::string_view id = item.at("id").get_ref<const std::string&>();
                nextMap.emplace(id, &item);
                nextOrder.push_back(id);
            }
        }

        for (const std::string_view id : prevOrder) {
            if (!nextMap.contains(id)) {
                removed.push_back(std::string(id));
            }
        }
        for (const std::string_view id : nextOrder) {
            const auto nextIt = nextMap.find(id);
            if (nextIt == nextMap.end()) continue;
            const auto prevIt = prevMap.find(id);
            if (prevIt == prevMap.end() || *prevIt->second != *nextIt->second) {
                upserted.push_back(*nextIt->second);
            }
        }
        const bool orderChanged = (prevOrder != nextOrder);
        const bool changed = !removed.empty() || !upserted.empty() || orderChanged;
        out["removed"] = std::move(removed);
        out["upserted"] = std::move(upserted);
        if (changed) {
            savejson::Ordered order = savejson::Ordered::array();
            for (const std::string_view id : nextOrder) {
                order.push_back(std::string(id));
            }
            out["order"] = std::move(order);
        }
        return out;
    };

    delta["nodes"] = diffById(beforeNodes, afterNodes);
    delta["edges"] = diffById(beforeEdges, afterEdges);
    savejson::Ordered linksDelta = diffById(beforeLinks, afterLinks);
    const bool hasAfterLinks = afterGraph.contains("links") && afterGraph["links"].is_array();
    linksDelta["present"] = hasAfterLinks;
    delta["links"] = std::move(linksDelta);

    savejson::Ordered meta = savejson::Ordered::object();
    savejson::Ordered setObj = savejson::Ordered::object();
    savejson::Ordered unsetArr = savejson::Ordered::array();
    for (const char* key : {"name", "description", "tags", "settings", "access"}) {
        const auto bIt = before.find(key);
        const auto aIt = after.find(key);
        if (aIt != after.end() && (bIt == before.end() || *bIt != *aIt)) {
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

std::string mintHex32() {
    static constexpr char kHex[] = "0123456789abcdef";
    std::random_device rd;
    std::string out;
    out.reserve(32);
    for (int i = 0; i < 32; ++i) {
        out.push_back(kHex[rd() & 0xFU]);
    }
    return out;
}

std::string computeConflictCode(const nodetool::Error& error) {
    if (error.subject.empty()) return {};
    const Json parsed = Json::parse(error.subject, nullptr, false);
    if (parsed.is_object() && parsed.contains("conflictCode") && parsed["conflictCode"].is_string()) {
        return parsed["conflictCode"].get<std::string>();
    }
    return error.subject;
}

std::optional<nodetool::documents::LiveHistorySummary> parseHistoryJson(std::string_view raw) {
    if (raw.empty()) return std::nullopt;
    const Json parsed = Json::parse(raw, nullptr, false);
    if (!parsed.is_object()) return std::nullopt;
    nodetool::documents::LiveHistorySummary out;
    if (auto it = parsed.find("canUndo"); it != parsed.end() && it->is_boolean()) out.canUndo = it->get<bool>();
    if (auto it = parsed.find("canRedo"); it != parsed.end() && it->is_boolean()) out.canRedo = it->get<bool>();
    if (auto it = parsed.find("undoLabel"); it != parsed.end() && it->is_string()) out.undoLabel = it->get<std::string>();
    if (auto it = parsed.find("redoLabel"); it != parsed.end() && it->is_string()) out.redoLabel = it->get<std::string>();
    if (auto it = parsed.find("undoDepth"); it != parsed.end() && it->is_number_integer()) out.undoDepth = it->get<std::int64_t>();
    if (auto it = parsed.find("redoDepth"); it != parsed.end() && it->is_number_integer()) out.redoDepth = it->get<std::int64_t>();
    if (auto it = parsed.find("topUndoSeq"); it != parsed.end() && it->is_number_integer()) out.topUndoSeq = it->get<std::int64_t>();
    if (auto it = parsed.find("topRedoSeq"); it != parsed.end() && it->is_number_integer()) out.topRedoSeq = it->get<std::int64_t>();
    if (auto it = parsed.find("topUndoMutationId"); it != parsed.end() && it->is_string()) out.topUndoMutationId = it->get<std::string>();
    if (auto it = parsed.find("topRedoMutationId"); it != parsed.end() && it->is_string()) out.topRedoMutationId = it->get<std::string>();
    return out;
}

void alignCoreRevision(wfcore::WorkflowDocumentCore& core, std::int64_t revision) {
    if (core.revision() != revision) {
        savejson::Ordered doc = core.document();
        doc["revision"] = revision;
        core.init(stringifyOrdered(doc));
    }
}

} // namespace

// Shared ownership with async completion lambdas (CPP-84): every deferred
// callback captures `std::weak_ptr<Impl>` and locks it for its full execution,
// eliminating raw `this` captures and reentrant destruction UAF.
// Thread affinity: UI / owning thread only.
struct OptimisticWorkflowSession::Impl final : std::enable_shared_from_this<Impl> {
    enum class MutationKind : std::uint8_t { Op, Batch, Undo, Redo };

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
        // Original snapshot before the first op in a coalesced group (CPP-153).
        std::string preBatchSnapshotJson;
        std::optional<std::int64_t> targetSeq;
        std::string targetMutationId;  // for Undo/Redo CAS or bound to inFlight_
        bool allowCrossUserUndo = false;
        std::int64_t baseConfirmedRevision = 0;
        bool settledByFeed = false;
        int retryCount = 0;
        // Speculative mirror entry held until server accepts or rejects Undo/Redo (CPP-152).
        std::optional<UndoMirrorEntry> borrowedMirror;
    };

    struct PendingCheckpoint {
        std::string name;
        std::string saveType;
        nodetool::Completion<nodetool::documents::LiveCheckpointOutcome> completion;
        std::uint64_t epoch = 0;
    };

    Impl(std::shared_ptr<nodetool::Receiver> receiver,
         OptimisticWorkflowCallbacks callbacks,
         std::string editingInstance)
        : receiver_(std::move(receiver)),
          callbacks_(std::move(callbacks)),
          editingInstance_(editingInstance.empty() ? mintHex32() : std::move(editingInstance)) {}

    std::int64_t nowMs() const {
        if (callbacks_.nowMs) return callbacks_.nowMs();
        return std::chrono::duration_cast<std::chrono::milliseconds>(
                   std::chrono::steady_clock::now().time_since_epoch())
            .count();
    }

    void destroy() {
        destroyed_ = true;
        ++epoch_;
        open_ = false;
        watchSub_ = {};
        rpcTask_ = {};
        catchUpTask_ = {};
        checkpointTask_ = {};
        hintTasks_.clear();
        for (auto& cp : checkpointQueue_) {
            cp.completion.complete(nodetool::Error{nodetool::Errc::Cancelled, "workflow session destroyed", {}});
        }
        checkpointQueue_.clear();
        callbacks_ = {};
    }

    void notifyState() {
        if (destroyed_) return;
        auto cb = callbacks_.onStateChanged;
        if (cb) cb();
    }

    void emitConflict(std::string_view code, std::string_view msg) {
        if (destroyed_) return;
        auto cb = callbacks_.onConflict;
        if (cb) cb(code, msg);
    }

    void emitDocumentChanged(std::string_view docJson, std::string_view deltaJson, bool fullReplace) {
        if (destroyed_) return;
        auto cb = callbacks_.onDocumentChanged;
        if (cb) cb(docJson, deltaJson, fullReplace);
    }

    void pushUndoMirror(UndoMirrorEntry entry) {
        undoMirrorBytes_ += entry.bytes();
        confirmedUndoMirror_.push_back(std::move(entry));
        trimUndoMirror();
    }

    void trimUndoMirror() {
        while (confirmedUndoMirror_.size() > kMaxUndoMirrorEntries ||
               (confirmedUndoMirror_.size() > 1 && undoMirrorBytes_ > kMaxUndoMirrorBytes)) {
            undoMirrorBytes_ -= std::min(undoMirrorBytes_, confirmedUndoMirror_.front().bytes());
            confirmedUndoMirror_.pop_front();
        }
    }

    void invalidateMirrors() {
        confirmedUndoMirror_.clear();
        confirmedRedoMirror_.clear();
        undoMirrorBytes_ = 0;
    }

    void restoreBorrowedMirror(QueuedMutation& mut) {
        if (!mut.borrowedMirror) return;
        if (mut.kind == MutationKind::Undo) {
            pushUndoMirror(std::move(*mut.borrowedMirror));
        } else if (mut.kind == MutationKind::Redo) {
            confirmedRedoMirror_.push_back(std::move(*mut.borrowedMirror));
        }
        mut.borrowedMirror.reset();
    }

    void commitBorrowedMirror(QueuedMutation& mut) {
        if (!mut.borrowedMirror) return;
        if (mut.kind == MutationKind::Undo) {
            confirmedRedoMirror_.push_back(std::move(*mut.borrowedMirror));
        } else if (mut.kind == MutationKind::Redo) {
            pushUndoMirror(std::move(*mut.borrowedMirror));
        }
        mut.borrowedMirror.reset();
    }

    void rewriteTargetMutationId(std::string_view oldId, std::string_view newId) {
        if (oldId.empty() || newId.empty() || oldId == newId) return;
        for (auto& m : pending_) {
            if (m.targetMutationId == oldId) {
                m.targetMutationId = std::string(newId);
            }
        }
    }

    void dropBoundUndos(std::string_view droppedMutationId) {
        if (droppedMutationId.empty()) return;
        for (auto it = pending_.begin(); it != pending_.end();) {
            if (it->kind == MutationKind::Undo && it->targetMutationId == droppedMutationId) {
                restoreBorrowedMirror(*it);
                it = pending_.erase(it);
            } else {
                ++it;
            }
        }
    }

    void failCheckpointsForBindingChange(const char* message) {
        checkpointTask_ = {};
        checkpointInFlight_ = false;
        auto q = std::exchange(checkpointQueue_, {});
        for (auto& cp : q) {
            cp.completion.complete(nodetool::Error{nodetool::Errc::Cancelled, message, {}});
        }
    }

    void enterDeletedState(std::string_view message) {
        deleted_ = true;
        offlineError_ = false;
        lastError_ = std::string(message);
        watchSub_ = {};
        rpcTask_ = {};
        catchUpTask_ = {};
        catchUpInFlight_ = false;
        pendingResync_ = false;
        retryInFlightAfterCatchUp_ = false;
        catchUpBuffer_.clear();
        failCheckpointsForBindingChange(lastError_.c_str());
        emitConflict("deleted", lastError_);
        if (!destroyed_) notifyState();
    }

    void setDocuments(std::shared_ptr<nodetool::documents::Documents> documents) {
        if (destroyed_) return;
        // Increment epoch and cancel all backend-specific tasks before switching (CPP-83).
        ++epoch_;
        watchSub_ = {};
        rpcTask_ = {};
        catchUpTask_ = {};
        checkpointTask_ = {};
        checkpointInFlight_ = false;
        hintTasks_.clear();
        catchUpInFlight_ = false;
        pendingResync_ = false;
        catchUpBuffer_.clear();
        offlineError_ = false;
        lastError_.clear();

        if (inFlight_) {
            inFlight_->settledByFeed = false;
            inFlight_->retryCount = 0;
        }

        documents_ = std::move(documents);
        if (open_ && !deleted_ && documents_ && documents_->supportsLiveOps()) {
            startWatch();
            if (inFlight_) {
                retryInFlightAfterCatchUp_ = true;
            }
            startCatchUp();
        }
    }

    void open(const nodetool::documents::LiveSnapshotResult& snapshot) {
        if (destroyed_) return;
        ++epoch_;
        watchSub_ = {};
        rpcTask_ = {};
        catchUpTask_ = {};
        hintTasks_.clear();
        failCheckpointsForBindingChange("workflow binding replaced");

        documentId_ = snapshot.id;
        projectId_ = snapshot.projectId;
        updatedAt_ = snapshot.updatedAt;
        deleted_ = false;
        offlineError_ = false;
        lastError_.clear();
        confirmedCore_.init(snapshot.documentJson);
        alignCoreRevision(confirmedCore_, snapshot.revision);
        ++confirmedGen_;
        optimisticCore_.init(confirmedCore_.getSnapshot(0));
        confirmedHistory_ = snapshot.history;
        invalidateMirrors();
        localRedoBuffer_.clear();
        inFlight_.reset();
        pending_.clear();
        catchUpInFlight_ = false;
        pendingResync_ = false;
        retryInFlightAfterCatchUp_ = false;
        catchUpBuffer_.clear();
        open_ = true;

        startWatch();
        emitDocumentChanged(optimisticCore_.getSnapshot(0), {}, true);
        notifyState();
    }

    void detach() {
        if (destroyed_) return;
        const bool wasOpen = open_;
        ++epoch_;
        open_ = false;
        deleted_ = false;
        offlineError_ = false;
        lastError_.clear();
        documentId_.clear();
        projectId_.clear();
        updatedAt_.clear();
        watchSub_ = {};
        rpcTask_ = {};
        catchUpTask_ = {};
        hintTasks_.clear();
        failCheckpointsForBindingChange("workflow session detached");
        inFlight_.reset();
        pending_.clear();
        invalidateMirrors();
        localRedoBuffer_.clear();
        catchUpInFlight_ = false;
        pendingResync_ = false;
        retryInFlightAfterCatchUp_ = false;
        catchUpBuffer_.clear();
        confirmedHistory_ = {};
        if (wasOpen) {
            notifyState();
        }
    }

    void startWatch() {
        if (destroyed_ || !documents_ || !open_ || deleted_ || documentId_.empty() || !receiver_) return;
        std::weak_ptr<Impl> weak = shared_from_this();
        const std::uint64_t boundEpoch = epoch_;
        watchSub_ = documents_->watch(
            nodetool::documents::DocumentKind::Workflow,
            documentId_,
            receiver_,
            [weak = std::move(weak), boundEpoch](const nodetool::documents::DocumentEvent& ev) {
                auto self = weak.lock();
                if (!self || self->destroyed_ || boundEpoch != self->epoch_) return;
                self->onRemoteEvent(ev);
            });
    }

    bool canUndo() const noexcept {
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

    bool canRedo() const noexcept {
        if (!pending_.empty() && pending_.back().kind == MutationKind::Undo) {
            return true;
        }
        if (!localRedoBuffer_.empty()) {
            return true;
        }
        return !confirmedRedoMirror_.empty() || confirmedHistory_.canRedo || confirmedHistory_.redoDepth > 0;
    }

    int undoDepth() const noexcept {
        int confirmed = std::max(static_cast<int>(confirmedUndoMirror_.size()),
                                 confirmedHistory_.undoDepth > 0 ? static_cast<int>(confirmedHistory_.undoDepth) : 0);
        int delta = 0;
        if (inFlight_) {
            const bool addsUndo =
                ((inFlight_->kind == MutationKind::Op || inFlight_->kind == MutationKind::Batch) &&
                 !inFlight_->settledByFeed) ||
                (inFlight_->kind == MutationKind::Redo && !inFlight_->borrowedMirror);
            if (addsUndo) {
                ++delta;
            } else if (inFlight_->kind == MutationKind::Undo && !inFlight_->borrowedMirror) {
                --delta;
            }
        }
        for (const auto& m : pending_) {
            const bool addsUndo =
                (m.kind == MutationKind::Op || m.kind == MutationKind::Batch) ||
                (m.kind == MutationKind::Redo && !m.borrowedMirror);
            if (addsUndo) {
                ++delta;
            } else if (m.kind == MutationKind::Undo && !m.borrowedMirror) {
                --delta;
            }
        }
        return std::max(0, confirmed + delta);
    }

    int redoDepth() const noexcept {
        int total = static_cast<int>(localRedoBuffer_.size());
        total += std::max(static_cast<int>(confirmedRedoMirror_.size()),
                          confirmedHistory_.redoDepth > 0 ? static_cast<int>(confirmedHistory_.redoDepth) : 0);
        if (inFlight_ && inFlight_->kind == MutationKind::Undo) ++total;
        for (const auto& m : pending_) {
            if (m.kind == MutationKind::Undo) ++total;
        }
        return std::max(0, total);
    }

    OptimisticEditResult submitOp(std::string opJson,
                                  std::string contractsJson,
                                  std::string label,
                                  std::string groupId,
                                  std::string explicitIdSeed,
                                  bool preserveRedo) {
        OptimisticEditResult out;
        if (destroyed_ || !open_) {
            out.errorCode = "not_open";
            out.errorMessage = "workflow session is not open";
            return out;
        }
        if (deleted_) {
            out.errorCode = "deleted";
            out.errorMessage = "workflow was deleted on the server";
            return out;
        }
        if (pending_.size() >= kMaxPendingMutations) {
            out.errorCode = "queue_full";
            out.errorMessage = "pending optimistic mutation queue limit (256) reached";
            return out;
        }

        const std::string mutationId = mintHex32();
        const std::string idSeed = isValidHex32(explicitIdSeed) ? std::move(explicitIdSeed) : mutationId;
        const std::string beforeOpSnap = optimisticCore_.getSnapshot(0);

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

        if (!preserveRedo) {
            localRedoBuffer_.clear();
            confirmedRedoMirror_.clear();
        }

        const std::int64_t ts = nowMs();
        // Coalesce ONLY while inFlight_ is active AND groupId is non-empty AND within 500 ms.
        if (inFlight_.has_value() && !groupId.empty() && !pending_.empty()) {
            auto& tail = pending_.back();
            const bool tailForward = (tail.kind == MutationKind::Op || tail.kind == MutationKind::Batch);
            const bool sameGroup = (tail.groupId == groupId) && (ts - tail.timestampMs <= kCoalesceWindowMs);
            const std::size_t currentSize = batchLength(tail.payloadJson, tail.kind == MutationKind::Batch);
            if (tailForward && sameGroup && currentSize < wfcore::kMaxWorkflowBatchOps) {
                std::string preSnap = tail.preBatchSnapshotJson;
                bool havePreSnap = !preSnap.empty();
                if (!havePreSnap) {
                    // Back up the first op's inverse to obtain the true pre-batch snapshot (CPP-153).
                    wfcore::WorkflowDocumentCore preCore;
                    if (preCore.init(beforeOpSnap).ok && !tail.localInverseDeltaJson.empty() &&
                        preCore.applyDelta(tail.localInverseDeltaJson).ok) {
                        preSnap = preCore.getSnapshot(0);
                        havePreSnap = true;
                    }
                }
                if (havePreSnap) {
                    wfcore::WorkflowDocumentCore preBatchCore;
                    if (preBatchCore.init(preSnap).ok) {
                        auto composedFwd = composeHistoryDelta(preBatchCore, optimisticCore_);
                        auto composedInv = composeHistoryDelta(optimisticCore_, preBatchCore);
                        if (composedFwd && composedInv) {
                            tail.preBatchSnapshotJson = std::move(preSnap);
                            tail.payloadJson =
                                makeBatchFromOpAndOp(tail.payloadJson, tail.kind == MutationKind::Batch, opJson);
                            tail.kind = MutationKind::Batch;
                            tail.contractsJson = mergeContracts(tail.contractsJson, contractsJson);
                            tail.timestampMs = ts;
                            if (!label.empty()) tail.label = std::move(label);
                            tail.localDeltaJson = std::move(*composedFwd);
                            tail.localInverseDeltaJson = std::move(*composedInv);

                            out.dispatched = true;
                            emitDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
                            if (!destroyed_) notifyState();
                            return out;
                        }
                    }
                }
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

        emitDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
        if (!destroyed_) {
            pump();
            notifyState();
        }
        return out;
    }

    OptimisticEditResult submitBatch(std::string opsJson,
                                     std::string contractsJson,
                                     std::string label,
                                     std::string groupId,
                                     std::string explicitIdSeed,
                                     bool preserveRedo) {
        OptimisticEditResult out;
        if (destroyed_ || !open_) {
            out.errorCode = "not_open";
            out.errorMessage = "workflow session is not open";
            return out;
        }
        if (deleted_) {
            out.errorCode = "deleted";
            out.errorMessage = "workflow was deleted on the server";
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

        if (!preserveRedo) {
            localRedoBuffer_.clear();
            confirmedRedoMirror_.clear();
        }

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

        emitDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
        if (!destroyed_) {
            pump();
            notifyState();
        }
        return out;
    }

    OptimisticEditResult undo() {
        OptimisticEditResult out;
        if (destroyed_ || !open_) {
            out.errorCode = "not_open";
            out.errorMessage = "workflow session is not open";
            return out;
        }
        if (deleted_) {
            out.errorCode = "deleted";
            out.errorMessage = "workflow was deleted on the server";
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

            if (sharesGroupWithInFlight) {
                // Capture visible state BEFORE applying any inverse so the emitted delta
                // covers the entire cancelled burst (CPP-153).
                wfcore::WorkflowDocumentCore beforeUndo;
                beforeUndo.init(optimisticCore_.getSnapshot(0));

                if (!tail.localInverseDeltaJson.empty()) {
                    (void)optimisticCore_.applyDelta(tail.localInverseDeltaJson);
                }
                localRedoBuffer_.push_back(std::move(tail));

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

                recomputeOptimistic(false, false);
                const auto fullDiffOpt = composeHistoryDelta(beforeUndo, optimisticCore_);
                out.ok = true;
                out.changed = true;
                out.deltaJson = fullDiffOpt.value_or(std::string{});
                out.dispatched = true;
                emitDocumentChanged(optimisticCore_.getSnapshot(0), out.deltaJson, !fullDiffOpt.has_value());
                if (!destroyed_) notifyState();
                return out;
            }

            std::string deltaJson;
            if (!tail.localInverseDeltaJson.empty()) {
                const auto res = optimisticCore_.applyDelta(tail.localInverseDeltaJson);
                if (res.ok) deltaJson = tail.localInverseDeltaJson;
            }
            localRedoBuffer_.push_back(std::move(tail));

            out.ok = true;
            out.changed = true;
            out.deltaJson = deltaJson;
            out.dispatched = false;
            emitDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
            if (!destroyed_) notifyState();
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
            emitDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
            if (!destroyed_) notifyState();
            return out;
        }

        // Case 3: undo against confirmedUndoMirror_ with 0 ms local preview.
        // Hold the borrowed entry inside `u.borrowedMirror` until the server accepts or rejects (CPP-152).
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
            u.borrowedMirror = std::move(entry);
            pending_.push_back(std::move(u));
            out.ok = true;
            out.changed = true;
            out.deltaJson = deltaJson;
            out.dispatched = true;
            emitDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
            if (!destroyed_) {
                pump();
                notifyState();
            }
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

    OptimisticEditResult redo() {
        OptimisticEditResult out;
        if (destroyed_ || !open_) {
            out.errorCode = "not_open";
            out.errorMessage = "workflow session is not open";
            return out;
        }
        if (deleted_) {
            out.errorCode = "deleted";
            out.errorMessage = "workflow was deleted on the server";
            return out;
        }

        // Case 1: cancel an unsent pending Undo locally in 0 ms (zero RPCs!).
        if (!pending_.empty() && pending_.back().kind == MutationKind::Undo) {
            QueuedMutation cancelled = std::move(pending_.back());
            pending_.pop_back();
            restoreBorrowedMirror(cancelled);

            std::string deltaJson;
            if (!cancelled.localInverseDeltaJson.empty()) {
                const auto res = optimisticCore_.applyDelta(cancelled.localInverseDeltaJson);
                if (res.ok) deltaJson = cancelled.localInverseDeltaJson;
            }
            out.ok = true;
            out.changed = true;
            out.deltaJson = deltaJson;
            out.dispatched = false;
            emitDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
            if (!destroyed_) notifyState();
            return out;
        }

        // Case 2: replay cancelled unsent forward edit from localRedoBuffer_ without
        // clearing remaining redo entries (CPP-154).
        if (!localRedoBuffer_.empty()) {
            QueuedMutation restored = localRedoBuffer_.back();
            const std::string restoredId = restored.mutationId;
            OptimisticEditResult replayed =
                (restored.kind == MutationKind::Op)
                    ? submitOp(std::move(restored.payloadJson), std::move(restored.contractsJson),
                               std::move(restored.label), std::move(restored.groupId),
                               std::move(restored.idSeed), /*preserveRedo=*/true)
                    : submitBatch(std::move(restored.payloadJson), std::move(restored.contractsJson),
                                  std::move(restored.label), std::move(restored.groupId),
                                  std::move(restored.idSeed), /*preserveRedo=*/true);
            if (replayed.ok && !destroyed_ && !localRedoBuffer_.empty() &&
                localRedoBuffer_.back().mutationId == restoredId) {
                localRedoBuffer_.pop_back();
            }
            return replayed;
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
            r.borrowedMirror = std::move(entry);
            pending_.push_back(std::move(r));
            out.ok = true;
            out.changed = true;
            out.deltaJson = deltaJson;
            out.dispatched = true;
            emitDocumentChanged(optimisticCore_.getSnapshot(0), deltaJson, false);
            if (!destroyed_) {
                pump();
                notifyState();
            }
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

    nodetool::Op<nodetool::documents::LiveCheckpointOutcome> checkpoint(std::string name, std::string saveType) {
        nodetool::Completion<nodetool::documents::LiveCheckpointOutcome> completion;
        auto op = completion.operation();
        if (destroyed_ || !documents_ || !documents_->supportsLiveOps() || !open_ || deleted_) {
            completion.complete(nodetool::Error{nodetool::Errc::Unsupported, "live checkpoint unavailable", {}});
            return op;
        }
        checkpointQueue_.push_back(PendingCheckpoint{std::move(name), std::move(saveType), std::move(completion), epoch_});
        drainCheckpoints();
        return op;
    }

    void drainCheckpoints() {
        if (destroyed_ || !open_ || deleted_ || !documents_ || !documents_->supportsLiveOps() || !receiver_) return;
        if (checkpointInFlight_ || checkpointQueue_.empty()) return;
        // Wait for pending mutations, in-flight RPCs, and catch-up to settle before checkpointing (CPP-148).
        if (inFlight_.has_value() || !pending_.empty() || catchUpInFlight_) return;

        PendingCheckpoint next = std::move(checkpointQueue_.front());
        checkpointQueue_.pop_front();
        if (next.epoch != epoch_) {
            next.completion.complete(nodetool::Error{nodetool::Errc::Cancelled, "workflow binding changed", {}});
            drainCheckpoints();
            return;
        }
        checkpointInFlight_ = true;
        nodetool::documents::LiveCheckpointRequest req;
        req.kind = "workflow";
        req.id = documentId_;
        req.expectedRevision = confirmedCore_.revision();
        req.name = std::move(next.name);
        req.saveType = std::move(next.saveType);
        req.projectId = projectId_;

        std::weak_ptr<Impl> weak = shared_from_this();
        const std::uint64_t boundEpoch = epoch_;
        checkpointTask_ = documents_->checkpoint(std::move(req)).then(
            receiver_,
            [weak = std::move(weak), boundEpoch, completion = std::move(next.completion)](
                nodetool::Result<nodetool::documents::LiveCheckpointOutcome> res) mutable {
                auto self = weak.lock();
                if (!self || self->destroyed_ || boundEpoch != self->epoch_) {
                    completion.complete(nodetool::Error{nodetool::Errc::Cancelled, "workflow binding changed", {}});
                    return;
                }
                self->checkpointInFlight_ = false;
                if (res && !res.value().updatedAt.empty()) {
                    self->updatedAt_ = res.value().updatedAt;
                }
                completion.complete(std::move(res));
                if (!self->destroyed_) {
                    self->drainCheckpoints();
                    self->notifyState();
                }
            });
    }

    void emitUiHint(std::string hintType, std::string payloadJson) {
        if (destroyed_ || !documents_ || !documents_->supportsLiveOps() || !open_ || deleted_ || !receiver_) return;
        std::erase_if(hintTasks_, [](const nodetool::Task& t) { return !t.pending(); });
        nodetool::documents::LiveUiHintRequest req;
        req.kind = "workflow";
        req.id = documentId_;
        req.hintType = std::move(hintType);
        req.payloadJson = std::move(payloadJson);
        req.editingInstance = editingInstance_;
        req.projectId = projectId_;
        // Retain the task until completion, detach, or destruction (CPP-171).
        std::weak_ptr<Impl> weak = shared_from_this();
        hintTasks_.push_back(documents_->emitUiHint(std::move(req)).then(
            receiver_,
            [weak = std::move(weak)](nodetool::Result<void>) {
                auto self = weak.lock();
                if (!self || self->destroyed_) return;
                std::erase_if(self->hintTasks_, [](const nodetool::Task& t) { return !t.pending(); });
            }));
    }

    void requestResync() {
        if (destroyed_ || !open_ || deleted_) return;
        startCatchUp();
    }

    void retryNow() {
        if (destroyed_ || !open_ || deleted_) return;
        offlineError_ = false;
        lastError_.clear();
        if (inFlight_ && !inFlight_->settledByFeed) {
            inFlight_->retryCount = 0;
            if (retryInFlightAfterCatchUp_) {
                startCatchUp();
            } else {
                dispatchInFlight(*inFlight_);
            }
            notifyState();
            return;
        }
        if (inFlight_ && inFlight_->settledByFeed) {
            inFlight_.reset();
            retryInFlightAfterCatchUp_ = false;
        }
        startCatchUp();
        pump();
        notifyState();
    }

    void pump() {
        if (destroyed_ || !open_ || deleted_ || !documents_ || !documents_->supportsLiveOps() || !receiver_) return;
        if (inFlight_.has_value() || catchUpInFlight_ || offlineError_) {
            drainCheckpoints();
            return;
        }
        if (pending_.empty()) {
            drainCheckpoints();
            return;
        }
        QueuedMutation next = std::move(pending_.front());
        pending_.pop_front();
        next.baseConfirmedRevision = confirmedCore_.revision();
        next.settledByFeed = false;
        inFlight_ = std::move(next);
        dispatchInFlight(*inFlight_);
    }

    void dispatchInFlight(QueuedMutation mutation) {
        if (destroyed_ || !documents_ || !documents_->supportsLiveOps() || !receiver_) return;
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

        std::weak_ptr<Impl> weak = shared_from_this();
        rpcTask_ = std::move(*op).then(
            receiver_,
            [weak = std::move(weak), boundEpoch, sentId = std::move(sentId)](
                nodetool::Result<nodetool::documents::LiveMutationOutcome> result) mutable {
                auto self = weak.lock();
                if (!self || self->destroyed_ || boundEpoch != self->epoch_) return;
                self->handleMutationResponse(boundEpoch, std::move(sentId), std::move(result));
            });
    }

    void handleMutationResponse(std::uint64_t epoch,
                                std::string sentMutationId,
                                nodetool::Result<nodetool::documents::LiveMutationOutcome> result) {
        if (destroyed_ || epoch != epoch_ || !inFlight_ || inFlight_->mutationId != sentMutationId) return;

        if (!result) {
            const auto& err = result.error();
            const std::string conflictCode = computeConflictCode(err);

            if (err.code == nodetool::Errc::NotFound) {
                enterDeletedState(err.message.empty() ? "The workflow was deleted on the server. Local edits are preserved."
                                                      : err.message);
                return;
            }

            if (inFlight_->settledByFeed) {
                // Feed self-echo already confirmed this mutation and committed its mirror.
                // Release inFlight_, reconcile authoritative history via catch-up, and resume.
                inFlight_.reset();
                retryInFlightAfterCatchUp_ = false;
                offlineError_ = false;
                lastError_.clear();
                startCatchUp();
                if (!destroyed_) {
                    notifyState();
                }
                return;
            }

            if (err.code == nodetool::Errc::Conflict) {
                if (conflictCode == "cross_user_undo_confirmation_required" ||
                    conflictCode == "undo_target_changed") {
                    if (inFlight_->borrowedMirror) {
                        // Invalidate mirrors when server history diverged (CPP-152).
                        inFlight_->borrowedMirror.reset();
                        invalidateMirrors();
                    }
                    inFlight_.reset();
                    recomputeOptimistic(true, false);
                    emitConflict(conflictCode, err.message);
                    if (!destroyed_) {
                        startCatchUp();
                        notifyState();
                    }
                    return;
                }
                retryInFlightAfterCatchUp_ = true;
                startCatchUp();
                notifyState();
                return;
            }

            if (err.retryable || err.code == nodetool::Errc::Offline || err.code == nodetool::Errc::Timeout) {
                if (inFlight_->retryCount < kMaxNetworkRetries) {
                    ++inFlight_->retryCount;
                    dispatchInFlight(*inFlight_);
                    return;
                }
                // Retain unresolved mutation and its original mutationId/idSeed so edits
                // are never silently discarded on offline/exhausted retries (CPP-80).
                offlineError_ = true;
                lastError_ = err.message;
                emitConflict("network_error", err.message);
                if (!destroyed_) notifyState();
                return;
            }

            // Definitive non-retryable rejection: restore mirror / drop bound undos.
            const std::string droppedId = inFlight_->mutationId;
            QueuedMutation dropped = std::move(*inFlight_);
            inFlight_.reset();
            restoreBorrowedMirror(dropped);
            dropBoundUndos(droppedId);
            recomputeOptimistic(true, false);
            emitConflict(conflictCode.empty() ? "rejected" : conflictCode, err.message);
            if (!destroyed_) {
                pump();
                notifyState();
            }
            return;
        }

        const auto& outcome = result.value();
        QueuedMutation done = std::move(*inFlight_);
        inFlight_.reset();
        offlineError_ = false;
        lastError_.clear();
        if (!outcome.updatedAt.empty()) {
            updatedAt_ = outcome.updatedAt;
        }

        if (done.settledByFeed) {
            commitBorrowedMirror(done);
            confirmedHistory_ = outcome.history;
            pump();
            notifyState();
            return;
        }

        if (outcome.baseRevision == confirmedCore_.revision()) {
            const bool isUndo = (done.kind == MutationKind::Undo);
            const bool isRedo = (done.kind == MutationKind::Redo);
            bool appliedOk = true;
            if (outcome.deltaJson && !outcome.deltaJson->empty() && !outcome.deltaOmitted) {
                appliedOk = applyConfirmedDelta(*outcome.deltaJson, outcome.revision, done.mutationId,
                                                done.groupId, done.label, isUndo, isRedo);
            } else {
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
                if (localRes.ok) {
                    ++confirmedGen_;
                    if (done.kind == MutationKind::Op || done.kind == MutationKind::Batch) {
                        UndoMirrorEntry entry;
                        entry.seq = outcome.history.topUndoSeq.value_or(0);
                        entry.mutationId = done.mutationId;
                        entry.groupId = done.groupId;
                        entry.label = done.label;
                        entry.timestampMs = done.timestampMs;
                        entry.forwardDeltaJson = hasDeltaContent(localRes.delta) ? stringifyOrdered(localRes.delta) : done.localDeltaJson;
                        entry.inverseDeltaJson = hasDeltaContent(localRes.inverseDelta) ? stringifyOrdered(localRes.inverseDelta) : done.localInverseDeltaJson;
                        pushUndoMirror(std::move(entry));
                    }
                } else {
                    appliedOk = false;
                }
            }
            if (!appliedOk) {
                confirmedHistory_ = outcome.history;
                startCatchUp();
                notifyState();
                return;
            }
            commitBorrowedMirror(done);
            if (!confirmedUndoMirror_.empty() && confirmedUndoMirror_.back().mutationId == done.mutationId &&
                outcome.history.topUndoSeq.has_value()) {
                confirmedUndoMirror_.back().seq = *outcome.history.topUndoSeq;
            }
            confirmedHistory_ = outcome.history;
            // Recompute and emit if visible state changed (e.g. undo of pre-existing server
            // history that had no local preview, CPP-150).
            recomputeOptimistic(/*emitChange=*/true, /*fullReplace=*/false, {}, /*onlyIfChanged=*/true);
            if (!destroyed_) {
                pump();
                notifyState();
            }
            return;
        }

        // Server rebased or jumped ahead: catch up cleanly.
        confirmedHistory_ = outcome.history;
        startCatchUp();
        notifyState();
    }

    bool applyConfirmedDelta(std::string_view deltaJson,
                             std::int64_t newRevision,
                             std::string_view mutationId,
                             std::string_view groupId,
                             std::string_view label,
                             bool isUndo,
                             bool isRedo) {
        const auto applied = confirmedCore_.applyDelta(deltaJson);
        if (!applied.ok) return false;
        alignCoreRevision(confirmedCore_, newRevision);
        ++confirmedGen_;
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
        return true;
    }

    void onRemoteEvent(const nodetool::documents::DocumentEvent& event) {
        if (destroyed_ || !open_) return;
        if (event.isUiHint) {
            auto cb = callbacks_.onUiHint;
            if (cb) cb(event.uiHintJson);
            return;
        }
        if (!event.id.empty() && event.id != documentId_) return;
        if (event.event == nodetool::documents::ChangeEvent::Deleted) {
            enterDeletedState("The workflow was deleted on the server. Local edits are preserved.");
            return;
        }
        if (deleted_) return;
        if (event.event == nodetool::documents::ChangeEvent::Resync) {
            if (offlineError_) {
                offlineError_ = false;
                if (inFlight_) retryInFlightAfterCatchUp_ = true;
            }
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
        if (*evRev <= confirmedCore_.revision()) {
            return;
        }
        if (!event.revision.updatedAt.empty()) {
            updatedAt_ = event.revision.updatedAt;
        }

        // Early WebSocket self-echo: settle `inFlight_` before its HTTP reply arrives.
        if (inFlight_ && !inFlight_->settledByFeed &&
            !event.mutationId.empty() && event.mutationId == inFlight_->mutationId &&
            event.baseRevision.has_value() && *event.baseRevision == confirmedCore_.revision()) {
            if (event.deltaJson && !event.deltaJson->empty() && !event.deltaOmitted) {
                const bool isUndo = (inFlight_->kind == MutationKind::Undo);
                const bool isRedo = (inFlight_->kind == MutationKind::Redo);
                if (!applyConfirmedDelta(*event.deltaJson, *evRev, inFlight_->mutationId,
                                         inFlight_->groupId, inFlight_->label, isUndo, isRedo)) {
                    startCatchUp();
                    return;
                }
                if (inFlight_) {
                    inFlight_->settledByFeed = true;
                    commitBorrowedMirror(*inFlight_);
                }
                if (auto parsedHist = parseHistoryJson(event.historyJson)) {
                    confirmedHistory_ = std::move(*parsedHist);
                }
                // Publish visible change when settling an un-previewed undo/redo (CPP-150).
                recomputeOptimistic(true, false, {}, /*onlyIfChanged=*/true);
                if (!destroyed_) notifyState();
                return;
            }
            startCatchUp();
            return;
        }

        // Contiguous remote delta: apply to confirmedCore_, push inverse for 0 ms local Cmd+Z.
        if (!event.deltaOmitted && event.deltaJson && !event.deltaJson->empty() &&
            event.baseRevision.has_value() && *event.baseRevision == confirmedCore_.revision()) {
            const auto applied = confirmedCore_.applyDelta(*event.deltaJson);
            if (!applied.ok) {
                startCatchUp();
                return;
            }
            alignCoreRevision(confirmedCore_, *evRev);
            ++confirmedGen_;

            if (auto parsedHist = parseHistoryJson(event.historyJson)) {
                // Reconcile mirror against authoritative remote history summary (CPP-152).
                const bool historyChangedUndo =
                    parsedHist->undoDepth != confirmedHistory_.undoDepth ||
                    parsedHist->topUndoMutationId != confirmedHistory_.topUndoMutationId;
                const bool remoteUndoOrRedo =
                    parsedHist->redoDepth > confirmedHistory_.redoDepth ||
                    (parsedHist->redoDepth < confirmedHistory_.redoDepth &&
                     parsedHist->undoDepth == confirmedHistory_.undoDepth + 1);
                confirmedHistory_ = std::move(*parsedHist);
                if (remoteUndoOrRedo) {
                    invalidateMirrors();
                } else if (historyChangedUndo) {
                    UndoMirrorEntry entry;
                    entry.mutationId = event.mutationId;
                    entry.timestampMs = nowMs();
                    entry.forwardDeltaJson = *event.deltaJson;
                    entry.inverseDeltaJson =
                        hasDeltaContent(applied.inverseDelta) ? stringifyOrdered(applied.inverseDelta) : std::string{};
                    pushUndoMirror(std::move(entry));
                    confirmedRedoMirror_.clear();
                }
            } else {
                UndoMirrorEntry entry;
                entry.mutationId = event.mutationId;
                entry.timestampMs = nowMs();
                entry.forwardDeltaJson = *event.deltaJson;
                entry.inverseDeltaJson =
                    hasDeltaContent(applied.inverseDelta) ? stringifyOrdered(applied.inverseDelta) : std::string{};
                pushUndoMirror(std::move(entry));
                confirmedRedoMirror_.clear();
            }

            recomputeOptimistic(true, false);
            if (!destroyed_) notifyState();
            return;
        }

        // Gap or deltaOmitted: single-flight catch-up.
        startCatchUp();
    }

    void recomputeOptimistic(bool emitChange, bool fullReplace,
                             std::string_view fastDeltaJson = {}, bool onlyIfChanged = false) {
        wfcore::WorkflowDocumentCore before;
        before.init(optimisticCore_.getSnapshot(0));
        const std::string beforeSnap = emitChange && onlyIfChanged ? before.getSnapshot(0) : std::string{};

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
                QueuedMutation dropped = std::move(*inFlight_);
                inFlight_.reset();
                restoreBorrowedMirror(dropped);
                dropBoundUndos(droppedId);
                emitConflict("rebased_drop",
                             droppedLabel.empty() ? "Queued edit conflicted with remote changes" : droppedLabel);
                if (destroyed_) return;
            }
        }

        std::deque<QueuedMutation> kept;
        std::vector<std::string> droppedIds;
        while (!pending_.empty()) {
            QueuedMutation item = std::move(pending_.front());
            pending_.pop_front();
            if (item.kind == MutationKind::Undo && !item.targetMutationId.empty() &&
                std::find(droppedIds.begin(), droppedIds.end(), item.targetMutationId) != droppedIds.end()) {
                restoreBorrowedMirror(item);
                continue;
            }
            if (!replayOne(item)) {
                droppedIds.push_back(item.mutationId);
                restoreBorrowedMirror(item);
                emitConflict("rebased_drop",
                             item.label.empty() ? "Queued edit conflicted with remote changes" : item.label);
                if (destroyed_) return;
                continue;
            }
            kept.push_back(std::move(item));
        }
        pending_ = std::move(kept);

        if (emitChange && !destroyed_) {
            const std::string afterSnap = optimisticCore_.getSnapshot(0);
            if (onlyIfChanged && afterSnap == beforeSnap) {
                return;
            }
            bool emitFullReplace = fullReplace;
            std::string diffDelta;
            if (!emitFullReplace) {
                if (!fastDeltaJson.empty()) {
                    diffDelta = std::string(fastDeltaJson);
                } else if (auto diffOpt = composeHistoryDelta(before, optimisticCore_)) {
                    diffDelta = std::move(*diffOpt);
                } else {
                    emitFullReplace = true;
                }
            }
            emitDocumentChanged(afterSnap, diffDelta, emitFullReplace);
        }
    }

    void requestSnapshotCatchUp(std::uint64_t epoch) {
        if (destroyed_ || !documents_ || !receiver_) return;
        catchUpBaseGen_ = confirmedGen_;
        catchUpStartRev_ = confirmedCore_.revision();
        std::weak_ptr<Impl> weak = shared_from_this();
        catchUpTask_ = documents_->getSnapshot("workflow", documentId_, projectId_)
                           .then(receiver_, [weak = std::move(weak), epoch](
                                                nodetool::Result<nodetool::documents::LiveSnapshotResult> snap) mutable {
                               auto self = weak.lock();
                               if (!self || self->destroyed_ || epoch != self->epoch_) return;
                               self->handleSnapshotCaughtUp(epoch, std::move(snap));
                           });
    }

    void startCatchUp() {
        if (destroyed_ || !documents_ || !documents_->supportsLiveOps() || !open_ || deleted_ || !receiver_) return;
        if (catchUpInFlight_) {
            // Buffer resync so another pass runs before resuming writes (CPP-145).
            pendingResync_ = true;
            return;
        }
        catchUpInFlight_ = true;
        catchUpBaseGen_ = confirmedGen_;
        catchUpStartRev_ = confirmedCore_.revision();
        const std::uint64_t boundEpoch = epoch_;
        std::weak_ptr<Impl> weak = shared_from_this();
        catchUpTask_ = documents_->getDeltasSince("workflow", documentId_, confirmedCore_.revision(), projectId_)
                           .then(receiver_, [weak = std::move(weak), boundEpoch](
                                                nodetool::Result<nodetool::documents::LiveDeltasSinceResult> result) mutable {
                               auto self = weak.lock();
                               if (!self || self->destroyed_ || boundEpoch != self->epoch_) return;
                               self->handleDeltasCaughtUp(boundEpoch, std::move(result));
                           });
    }

    void handleDeltasCaughtUp(std::uint64_t epoch,
                              nodetool::Result<nodetool::documents::LiveDeltasSinceResult> result) {
        if (destroyed_ || epoch != epoch_) return;
        if (!result || result.value().fullReloadRequired) {
            requestSnapshotCatchUp(epoch);
            return;
        }

        const auto& data = result.value();
        std::int64_t expectedRev = confirmedCore_.revision();
        // Validate strict continuity across the delta sequence (CPP-146).
        for (const auto& entry : data.deltas) {
            if (entry.revision <= expectedRev) {
                continue;
            }
            if (entry.deltaOmitted || !entry.deltaJson ||
                entry.baseRevision != expectedRev || entry.revision != expectedRev + 1) {
                requestSnapshotCatchUp(epoch);
                return;
            }
            if (!applyConfirmedDelta(*entry.deltaJson, entry.revision, entry.mutationId, {}, {},
                                     entry.transitionType == "undo", entry.transitionType == "redo")) {
                requestSnapshotCatchUp(epoch);
                return;
            }
            expectedRev = entry.revision;
        }
        if (data.currentRevision > expectedRev) {
            requestSnapshotCatchUp(epoch);
            return;
        }
        if (!data.updatedAt.empty()) {
            updatedAt_ = data.updatedAt;
        }
        confirmedHistory_ = data.history;
        drainCatchUpBuffer();
    }

    void handleSnapshotCaughtUp(std::uint64_t epoch,
                                nodetool::Result<nodetool::documents::LiveSnapshotResult> result) {
        if (destroyed_ || epoch != epoch_) return;
        if (!result) {
            if (result.error().code == nodetool::Errc::NotFound) {
                enterDeletedState(result.error().message.empty()
                                      ? "The workflow was deleted on the server. Local edits are preserved."
                                      : result.error().message);
                return;
            }
            // Keep retryInFlightAfterCatchUp_ intact so a subsequent successful catch-up
            // does not permanently wedge `inFlight_` (CPP-81).
            catchUpInFlight_ = false;
            pendingResync_ = false;
            offlineError_ = true;
            lastError_ = result.error().message;
            catchUpBuffer_.clear();
            emitConflict("catch_up_failed", lastError_);
            if (!destroyed_) notifyState();
            return;
        }
        const auto& snap = result.value();
        // Reject delayed snapshots older than the current confirmed revision or overtaken
        // by a newer confirmed transition during catch-up (CPP-82).
        if (snap.revision < confirmedCore_.revision() ||
            (snap.revision == confirmedCore_.revision() && catchUpBaseGen_ != confirmedGen_)) {
            drainCatchUpBuffer();
            return;
        }
        offlineError_ = false;
        lastError_.clear();
        confirmedCore_.init(snap.documentJson);
        alignCoreRevision(confirmedCore_, snap.revision);
        ++confirmedGen_;
        if (!snap.updatedAt.empty()) {
            updatedAt_ = snap.updatedAt;
        }
        confirmedHistory_ = snap.history;
        invalidateMirrors();
        drainCatchUpBuffer();
    }

    void drainCatchUpBuffer() {
        catchUpInFlight_ = false;
        auto buffered = std::exchange(catchUpBuffer_, {});
        const std::int64_t caughtUpRev = confirmedCore_.revision();
        for (const auto& ev : buffered) {
            if (destroyed_ || deleted_) return;
            if (ev.event == nodetool::documents::ChangeEvent::Deleted) {
                enterDeletedState("The workflow was deleted on the server. Local edits are preserved.");
                return;
            }
            if (ev.revision.rev.has_value() && *ev.revision.rev > caughtUpRev) {
                onRemoteEvent(ev);
            }
        }
        if (destroyed_ || deleted_) return;

        // If another resync arrived while catch-up ran, reconcile again before resuming writes (CPP-145).
        if (std::exchange(pendingResync_, false)) {
            recomputeOptimistic(true, false);
            if (!destroyed_) {
                startCatchUp();
                notifyState();
            }
            return;
        }

        recomputeOptimistic(true, false);
        if (destroyed_) return;

        if (std::exchange(retryInFlightAfterCatchUp_, false) && inFlight_ && !inFlight_->settledByFeed) {
            // Rotate transport mutationId, rewrite queued undo targets (CPP-151),
            // and KEEP immutable idSeed unchanged!
            const std::string oldId = inFlight_->mutationId;
            const std::string newId = mintHex32();
            inFlight_->mutationId = newId;
            inFlight_->retryCount = 0;
            rewriteTargetMutationId(oldId, newId);
            if (inFlight_) {
                dispatchInFlight(*inFlight_);
            }
        } else {
            pump();
        }
        notifyState();
    }

    std::shared_ptr<nodetool::Receiver> receiver_;
    OptimisticWorkflowCallbacks callbacks_;
    std::shared_ptr<nodetool::documents::Documents> documents_;
    std::string editingInstance_;

    bool destroyed_ = false;
    bool open_ = false;
    bool deleted_ = false;
    bool offlineError_ = false;
    std::string lastError_;
    std::string documentId_;
    std::string projectId_;
    std::string updatedAt_;
    std::uint64_t epoch_ = 0;
    std::uint64_t confirmedGen_ = 0;
    std::uint64_t catchUpBaseGen_ = 0;
    std::int64_t catchUpStartRev_ = 0;

    wfcore::WorkflowDocumentCore confirmedCore_;
    wfcore::WorkflowDocumentCore optimisticCore_;
    nodetool::documents::LiveHistorySummary confirmedHistory_;

    std::deque<UndoMirrorEntry> confirmedUndoMirror_;
    std::deque<UndoMirrorEntry> confirmedRedoMirror_;
    std::size_t undoMirrorBytes_ = 0;
    std::deque<QueuedMutation> localRedoBuffer_;

    std::optional<QueuedMutation> inFlight_;
    std::deque<QueuedMutation> pending_;

    bool catchUpInFlight_ = false;
    bool pendingResync_ = false;
    bool retryInFlightAfterCatchUp_ = false;
    std::vector<nodetool::documents::DocumentEvent> catchUpBuffer_;

    bool checkpointInFlight_ = false;
    std::deque<PendingCheckpoint> checkpointQueue_;

    nodetool::Task rpcTask_;
    nodetool::Task catchUpTask_;
    nodetool::Task checkpointTask_;
    std::vector<nodetool::Task> hintTasks_;
    nodetool::Subscription watchSub_;
};

OptimisticWorkflowSession::OptimisticWorkflowSession(std::shared_ptr<nodetool::Receiver> receiver,
                                                     OptimisticWorkflowCallbacks callbacks,
                                                     std::string editingInstance)
    : impl_(std::make_shared<Impl>(std::move(receiver), std::move(callbacks), std::move(editingInstance))),
      lifetime_(std::make_shared<int>(1)) {}

OptimisticWorkflowSession::~OptimisticWorkflowSession() {
    lifetime_.reset();
    try {
        if (impl_) {
            impl_->destroy();
        }
    } catch (...) {
        impl_.reset();
    }
}

void OptimisticWorkflowSession::setDocuments(std::shared_ptr<nodetool::documents::Documents> documents) {
    impl_->setDocuments(std::move(documents));
}
void OptimisticWorkflowSession::setEditingInstance(std::string instance) {
    if (!instance.empty()) impl_->editingInstance_ = std::move(instance);
}
void OptimisticWorkflowSession::open(const nodetool::documents::LiveSnapshotResult& snapshot) {
    impl_->open(snapshot);
}
void OptimisticWorkflowSession::detach() { impl_->detach(); }

bool OptimisticWorkflowSession::isOpen() const noexcept { return impl_->open_; }
bool OptimisticWorkflowSession::isDeleted() const noexcept { return impl_->deleted_; }
bool OptimisticWorkflowSession::hasSyncError() const noexcept { return impl_->offlineError_; }
const std::string& OptimisticWorkflowSession::lastError() const noexcept { return impl_->lastError_; }
const std::string& OptimisticWorkflowSession::documentId() const noexcept { return impl_->documentId_; }
const std::string& OptimisticWorkflowSession::projectId() const noexcept { return impl_->projectId_; }
const std::string& OptimisticWorkflowSession::updatedAt() const noexcept { return impl_->updatedAt_; }
const std::string& OptimisticWorkflowSession::editingInstance() const noexcept { return impl_->editingInstance_; }
std::int64_t OptimisticWorkflowSession::confirmedRevision() const noexcept { return impl_->confirmedCore_.revision(); }
std::string OptimisticWorkflowSession::confirmedSnapshotJson() const { return impl_->confirmedCore_.getSnapshot(0); }
std::string OptimisticWorkflowSession::optimisticSnapshotJson() const { return impl_->optimisticCore_.getSnapshot(0); }
bool OptimisticWorkflowSession::hasInFlight() const noexcept { return impl_->inFlight_.has_value(); }
std::size_t OptimisticWorkflowSession::pendingCount() const noexcept { return impl_->pending_.size(); }
bool OptimisticWorkflowSession::isDirty() const noexcept { return impl_->inFlight_.has_value() || !impl_->pending_.empty(); }
const nodetool::documents::LiveHistorySummary& OptimisticWorkflowSession::confirmedHistory() const noexcept {
    return impl_->confirmedHistory_;
}

bool OptimisticWorkflowSession::canUndo() const noexcept { return impl_->canUndo(); }
bool OptimisticWorkflowSession::canRedo() const noexcept { return impl_->canRedo(); }
int OptimisticWorkflowSession::undoDepth() const noexcept { return impl_->undoDepth(); }
int OptimisticWorkflowSession::redoDepth() const noexcept { return impl_->redoDepth(); }

std::string OptimisticWorkflowSession::undoLabel() const {
    if (!impl_->pending_.empty() &&
        (impl_->pending_.back().kind == Impl::MutationKind::Op || impl_->pending_.back().kind == Impl::MutationKind::Batch)) {
        return impl_->pending_.back().label;
    }
    if (const auto& inFlight = impl_->inFlight_;
        inFlight.has_value() &&
        (inFlight->kind == Impl::MutationKind::Op || inFlight->kind == Impl::MutationKind::Batch)) {
        return inFlight->label;
    }
    if (!impl_->confirmedUndoMirror_.empty()) return impl_->confirmedUndoMirror_.back().label;
    return impl_->confirmedHistory_.undoLabel;
}

std::string OptimisticWorkflowSession::redoLabel() const {
    if (!impl_->pending_.empty() && impl_->pending_.back().kind == Impl::MutationKind::Undo) {
        return impl_->pending_.back().label;
    }
    if (!impl_->localRedoBuffer_.empty()) return impl_->localRedoBuffer_.back().label;
    if (!impl_->confirmedRedoMirror_.empty()) return impl_->confirmedRedoMirror_.back().label;
    return impl_->confirmedHistory_.redoLabel;
}

OptimisticEditResult OptimisticWorkflowSession::submitOp(std::string opJson,
                                                         std::string contractsJson,
                                                         std::string label,
                                                         std::string groupId,
                                                         std::string explicitIdSeed) {
    return impl_->submitOp(std::move(opJson), std::move(contractsJson), std::move(label),
                           std::move(groupId), std::move(explicitIdSeed), /*preserveRedo=*/false);
}

OptimisticEditResult OptimisticWorkflowSession::submitBatch(std::string opsJson,
                                                            std::string contractsJson,
                                                            std::string label,
                                                            std::string groupId,
                                                            std::string explicitIdSeed) {
    return impl_->submitBatch(std::move(opsJson), std::move(contractsJson), std::move(label),
                              std::move(groupId), std::move(explicitIdSeed), /*preserveRedo=*/false);
}

OptimisticEditResult OptimisticWorkflowSession::undo() { return impl_->undo(); }
OptimisticEditResult OptimisticWorkflowSession::redo() { return impl_->redo(); }

nodetool::Op<nodetool::documents::LiveCheckpointOutcome>
OptimisticWorkflowSession::checkpoint(std::string name, std::string saveType) {
    return impl_->checkpoint(std::move(name), std::move(saveType));
}

void OptimisticWorkflowSession::requestResync() { impl_->requestResync(); }
void OptimisticWorkflowSession::retryNow() { impl_->retryNow(); }
void OptimisticWorkflowSession::onRemoteEvent(const nodetool::documents::DocumentEvent& event) {
    impl_->onRemoteEvent(event);
}
void OptimisticWorkflowSession::emitUiHint(std::string hintType, std::string payloadJson) {
    impl_->emitUiHint(std::move(hintType), std::move(payloadJson));
}

} // namespace nodetool::node_editor
