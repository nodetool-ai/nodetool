#pragma once

#include "common/save_json.h"

#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>

// Pure Qt-free C++20 workflow document reducer (D4 §1).
// Uses savejson::Ordered, savejson::stringify, deterministic SHA-256 idSeed
// minting, caller-supplied NodeTypeContract enforcement, and zero-dependency
// ECMAScript code_inference.
// Thread affinity: single-threaded handle; callers serialize access externally.
namespace nodetool::document_cores::workflow {

constexpr std::size_t kMaxWorkflowBatchOps = 64;

struct WorkflowOpOutcome {
    bool ok = false;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    std::optional<std::size_t> failedIndex;
    std::int64_t revision = 0;
    savejson::Ordered document;
    savejson::Ordered delta;
    savejson::Ordered inverseDelta;
    savejson::Ordered idMap;
};

struct WorkflowApplyDeltaOutcome {
    bool ok = false;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    std::int64_t revision = 0;
    savejson::Ordered document;
    savejson::Ordered inverseDelta;
};

// Thread affinity: single-threaded document handle; callers serialize access externally.
class WorkflowDocumentCore {
public:
    WorkflowDocumentCore();

    // Resets document state from `initialJson` (or empty workflow if empty).
    // When `includeDocument` is false, `outcome.document` is left empty to avoid copying.
    // When `beforeCommit` is provided, it runs against the staged outcome BEFORE
    // committing `doc_` and `revision_`; if it throws, live state is unchanged.
    WorkflowOpOutcome init(
        std::string_view initialJson,
        bool includeDocument = true,
        const std::function<void(const WorkflowOpOutcome&)>& beforeCommit = {});

    // Applies one canonical workflow op with deterministic `idSeed` and `batchOpIndex`.
    // `contractsJson` may be empty or a JSON object mapping nodeType -> NodeTypeContract.
    WorkflowOpOutcome applyOp(
        std::string_view opJson,
        std::string_view idSeed,
        std::uint64_t batchOpIndex,
        std::string_view contractsJson = {},
        bool includeDocument = true,
        const std::function<void(const WorkflowOpOutcome&)>& beforeCommit = {});

    // Applies 1..64 ops atomically with deterministic (idSeed, batchOpIndex = 0..n-1).
    // On failure, state is unchanged and `failedIndex` identifies the failing op.
    WorkflowOpOutcome applyBatch(
        std::string_view opsJson,
        std::string_view idSeed,
        std::string_view contractsJson = {},
        bool includeDocument = true,
        const std::function<void(const WorkflowOpOutcome&)>& beforeCommit = {});

    // Applies a WorkflowDocumentDelta (e.g. remote ChangeEvent or undo/redo payload)
    // and returns the computed `inverseDelta`.
    WorkflowApplyDeltaOutcome applyDelta(
        std::string_view deltaJson,
        bool includeDocument = true,
        const std::function<void(const WorkflowApplyDeltaOutcome&)>& beforeCommit = {});

    // Current workflow document serialized via savejson::stringify.
    std::string getSnapshot(int indent = 0) const;

    std::int64_t revision() const noexcept { return revision_; }

    const savejson::Ordered& document() const noexcept { return doc_; }

private:
    static savejson::Ordered makeDefaultDocument();

    savejson::Ordered doc_;
    std::int64_t revision_ = 0;
};

} // namespace nodetool::document_cores::workflow
