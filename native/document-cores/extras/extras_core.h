#pragma once

#include "common/save_json.h"

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

// Pure Qt-free, codec-free, zip-free, Blender-free, Jolt-free C++20 document
// reducers for the six Phase 5 document kinds:
//   - image_document (alias: sketch)
//   - application
//   - jsscript
//   - game
//   - model3d
//   - text-document
//
// Uses savejson::Ordered, savejson::stringify, deterministic SHA-256 idSeed
// minting, and common/patch_engine.{h,cpp} (zero ambient RNG or wall-clock).
// Thread affinity: single-threaded handle; callers serialize access externally.
namespace nodetool::document_cores::extras {

constexpr std::size_t kMaxExtraBatchOps = 64;

enum class ExtraDocumentKind : std::uint8_t {
    ImageDocument = 0,
    Application = 1,
    JsScript = 2,
    Game = 3,
    Model3d = 4,
    TextDocument = 5,
};

// Parses canonical kind string ("image_document", "sketch", "application",
// "jsscript", "game", "model3d", "text-document").
std::optional<ExtraDocumentKind> parseExtraDocumentKind(std::string_view kind) noexcept;

// Canonical wire kind name ("image_document", "application", "jsscript",
// "game", "model3d", "text-document").
std::string_view extraDocumentKindName(ExtraDocumentKind kind) noexcept;

struct ExtraOpOutcome {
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

struct ExtraApplyDeltaOutcome {
    bool ok = false;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    std::int64_t revision = 0;
    savejson::Ordered document;
    savejson::Ordered inverseDelta;
};

// Thread affinity: single-threaded document handle; callers serialize access externally.
class ExtraDocumentCore {
public:
    explicit ExtraDocumentCore(ExtraDocumentKind kind);

    ExtraDocumentKind kind() const noexcept { return kind_; }

    // Resets document state from `initialJson` (or kind default if empty).
    ExtraOpOutcome init(std::string_view initialJson);

    // Applies one canonical op for `kind_` with deterministic `idSeed` and `batchOpIndex`.
    // When `includeDocument` is false, `outcome.document` is omitted and not copied.
    ExtraOpOutcome applyOp(
        std::string_view opJson,
        std::string_view idSeed,
        std::uint64_t batchOpIndex,
        bool includeDocument = true);

    // Applies 1..64 ops atomically with deterministic (idSeed, batchOpIndex = 0..n-1).
    // On failure, state is unchanged and `failedIndex` identifies the failing op.
    ExtraOpOutcome applyBatch(
        std::string_view opsJson,
        std::string_view idSeed,
        bool includeDocument = true);

    // Applies a kind-specific delta (e.g. remote ChangeEvent or undo/redo payload)
    // and returns the computed `inverseDelta`.
    ExtraApplyDeltaOutcome applyDelta(
        std::string_view deltaJson,
        bool includeDocument = true);

    // Transactional preparation helpers for C ABI boundaries: `prepareFn` runs
    // against staged state before live `doc_` and `revision_` are committed via
    // noexcept swaps. `prepareFn` may throw (e.g. bad_alloc during JSON stringify)
    // without leaving a committed mutation behind.
    using PrepareOpCallback = void (*)(void* ctx, const ExtraOpOutcome& stagedOutcome, bool includeDocument);
    using PrepareDeltaCallback = void (*)(void* ctx, const ExtraApplyDeltaOutcome& stagedOutcome, bool includeDocument);

    ExtraOpOutcome initWithPrepare(
        std::string_view initialJson,
        PrepareOpCallback prepareFn,
        void* ctx);

    ExtraOpOutcome applyOpWithPrepare(
        std::string_view opJson,
        std::string_view idSeed,
        std::uint64_t batchOpIndex,
        bool includeDocument,
        PrepareOpCallback prepareFn,
        void* ctx);

    ExtraOpOutcome applyBatchWithPrepare(
        std::string_view opsJson,
        std::string_view idSeed,
        bool includeDocument,
        PrepareOpCallback prepareFn,
        void* ctx);

    ExtraApplyDeltaOutcome applyDeltaWithPrepare(
        std::string_view deltaJson,
        bool includeDocument,
        PrepareDeltaCallback prepareFn,
        void* ctx);

    // Current document serialized via savejson::stringify.
    std::string getSnapshot(int indent = 0) const;

    std::int64_t revision() const noexcept { return revision_; }

    const savejson::Ordered& document() const noexcept { return doc_; }

private:
    ExtraDocumentKind kind_;
    bool wrapped_ = false;
    savejson::Ordered doc_;
    std::int64_t revision_ = 0;
};

} // namespace nodetool::document_cores::extras
