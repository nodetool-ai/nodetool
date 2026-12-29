#pragma once

#include "common/save_json.h"

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

// Pure Qt-free C++20 script document reducer (D3 §2, D7 Phase 3).
// Uses savejson::Ordered, savejson::stringify, and deterministic SHA-256 idSeed
// minting (zero ambient RNG or wall-clock calls).
// Thread affinity: single-threaded handle; callers serialize access externally.
namespace nodetool::document_cores::script {

constexpr std::size_t kMaxScriptBatchOps = 64;

struct ScriptOpOutcome {
    bool ok = false;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    std::optional<std::size_t> failedIndex;
    std::int64_t revision = 0;
    savejson::Ordered document = savejson::Ordered::object();
    savejson::Ordered delta = savejson::Ordered::object();
    savejson::Ordered inverseDelta = savejson::Ordered::object();
    savejson::Ordered idMap = savejson::Ordered::object();
};

struct ScriptApplyDeltaOutcome {
    bool ok = false;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    std::int64_t revision = 0;
    savejson::Ordered document = savejson::Ordered::object();
    savejson::Ordered inverseDelta = savejson::Ordered::object();
};

// Thread affinity: single-threaded document handle; callers serialize access externally.
class ScriptDocumentCore {
public:
    using PrepareOpFn = void (*)(const ScriptOpOutcome& staged, void* ctx);
    using PrepareDeltaFn = void (*)(const ScriptApplyDeltaOutcome& staged, void* ctx);

    ScriptDocumentCore();

    // Resets document state from `initialJson` (or default empty script if empty).
    // Accepts either a bare ScriptDocument ({cast, sections, ...}) or a wrapped
    // resource envelope ({name, document: {cast, sections, ...}, ...}), preserving
    // the caller's envelope shape on output.
    // When `includeDocument` is false, skips copying `doc_` into `outcome.document`.
    ScriptOpOutcome init(std::string_view initialJson, bool includeDocument = true);

    // Applies one canonical script op with deterministic `idSeed` and `batchOpIndex`.
    ScriptOpOutcome applyOp(
        std::string_view opJson,
        std::string_view idSeed,
        std::uint64_t batchOpIndex,
        bool includeDocument = true);

    // Applies 1..64 ops atomically with deterministic (idSeed, batchOpIndex = 0..n-1).
    // On failure, state is unchanged and `failedIndex` identifies the failing op.
    ScriptOpOutcome applyBatch(
        std::string_view opsJson,
        std::string_view idSeed,
        bool includeDocument = true);

    // Applies a ScriptDocumentDelta (e.g. remote ChangeEvent or undo/redo payload)
    // and returns the computed `inverseDelta`.
    ScriptApplyDeltaOutcome applyDelta(
        std::string_view deltaJson,
        bool includeDocument = true);

    // Transactional variants: invoke `prepare` with the staged outcome BEFORE
    // committing `doc_`, `wrapped_`, and `revision_` via noexcept swaps. If
    // `prepare` throws, live state remains unchanged. Returns `staged.ok`.
    bool initPrepared(
        std::string_view initialJson,
        bool includeDocument,
        PrepareOpFn prepare,
        void* ctx);

    bool applyOpPrepared(
        std::string_view opJson,
        std::string_view idSeed,
        std::uint64_t batchOpIndex,
        bool includeDocument,
        PrepareOpFn prepare,
        void* ctx);

    bool applyBatchPrepared(
        std::string_view opsJson,
        std::string_view idSeed,
        bool includeDocument,
        PrepareOpFn prepare,
        void* ctx);

    bool applyDeltaPrepared(
        std::string_view deltaJson,
        bool includeDocument,
        PrepareDeltaFn prepare,
        void* ctx);

    // Current script document serialized via savejson::stringify.
    std::string getSnapshot(int indent = 0) const;

    std::int64_t revision() const noexcept { return revision_; }

    const savejson::Ordered& document() const noexcept { return doc_; }

private:
    static savejson::Ordered makeDefaultDocument();

    savejson::Ordered doc_;
    bool wrapped_ = false;
    std::int64_t revision_ = 0;
};

} // namespace nodetool::document_cores::script
