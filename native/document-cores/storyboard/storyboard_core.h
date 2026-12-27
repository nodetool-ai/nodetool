#pragma once

#include "common/save_json.h"

#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>

// Pure Qt-free C++20 storyboard document reducer (D3 §2, D7 Phase 3).
// Uses savejson::Ordered, savejson::stringify, and deterministic SHA-256 idSeed
// minting (zero ambient RNG or wall-clock calls).
// Thread affinity: single-threaded handle; callers serialize access externally.
namespace nodetool::document_cores::storyboard {

constexpr std::size_t kMaxStoryboardBatchOps = 64;

struct StoryboardOpOutcome {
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

struct StoryboardApplyDeltaOutcome {
    bool ok = false;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    std::int64_t revision = 0;
    savejson::Ordered document;
    savejson::Ordered inverseDelta;
};

// Thread affinity: single-threaded document handle; callers serialize access externally.
class StoryboardDocumentCore {
public:
    StoryboardDocumentCore();

    // Resets document state from `initialJson` (or default empty storyboard if empty).
    // Accepts either a bare StoryboardDocument ({shots, ...}) or a wrapped resource
    // envelope ({name, document: {shots, ...}, ...}), preserving the caller's shape.
    StoryboardOpOutcome init(std::string_view initialJson);

    // Transactional variant allowing callers to prepare serialized outputs from
    // staged state before live state is swapped in.
    using BeforeCommitFn = std::function<void(const StoryboardOpOutcome&)>;

    StoryboardOpOutcome initWithOptions(
        std::string_view initialJson,
        bool includeDocument = true,
        const BeforeCommitFn& beforeCommit = {});

    // Applies one canonical storyboard op with deterministic `idSeed` and `batchOpIndex`.
    StoryboardOpOutcome applyOp(
        std::string_view opJson,
        std::string_view idSeed,
        std::uint64_t batchOpIndex);

    StoryboardOpOutcome applyOpWithOptions(
        std::string_view opJson,
        std::string_view idSeed,
        std::uint64_t batchOpIndex,
        bool includeDocument = true,
        const BeforeCommitFn& beforeCommit = {});

    // Applies 1..64 ops atomically with deterministic (idSeed, batchOpIndex = 0..n-1).
    // On failure, state is unchanged and `failedIndex` identifies the failing op.
    StoryboardOpOutcome applyBatch(
        std::string_view opsJson,
        std::string_view idSeed);

    StoryboardOpOutcome applyBatchWithOptions(
        std::string_view opsJson,
        std::string_view idSeed,
        bool includeDocument = true,
        const BeforeCommitFn& beforeCommit = {});

    // Applies a StoryboardDocumentDelta (e.g. remote ChangeEvent or undo/redo payload)
    // and returns the computed `inverseDelta`.
    StoryboardApplyDeltaOutcome applyDelta(std::string_view deltaJson);

    using BeforeDeltaCommitFn = std::function<void(const StoryboardApplyDeltaOutcome&)>;

    StoryboardApplyDeltaOutcome applyDeltaWithOptions(
        std::string_view deltaJson,
        bool includeDocument = true,
        const BeforeDeltaCommitFn& beforeCommit = {});

    // Current storyboard document serialized via savejson::stringify.
    std::string getSnapshot(int indent = 0) const;

    std::int64_t revision() const noexcept { return revision_; }

    const savejson::Ordered& document() const noexcept { return doc_; }

private:
    static savejson::Ordered makeDefaultDocument();

    savejson::Ordered doc_;
    bool wrapped_ = false;
    std::int64_t revision_ = 0;
};

} // namespace nodetool::document_cores::storyboard
