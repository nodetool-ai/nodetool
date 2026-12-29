#pragma once

#include "save_json.h"

#include <cstdint>
#include <string>
#include <string_view>

// Minimal Phase 0 smoke reducer verifying end-to-end equivalence across
// static C++20, N-API, and Emscripten WASM before Phase 1 adds `workflow`.
namespace nodetool::document_cores {

struct SmokeOpOutcome {
    bool ok = false;
    std::string errorCode;
    std::string errorMessage;
    std::int64_t revision = 0;
    savejson::Ordered document;
    savejson::Ordered delta;
    savejson::Ordered idMap;
};

// Thread affinity: single-threaded document handle; callers serialize access externally.
class SmokeDocumentCore {
public:
    SmokeDocumentCore();

    // Resets document state from `initialJson` (or default empty smoke document if empty).
    SmokeOpOutcome init(std::string_view initialJson);

    // Applies one smoke op with deterministic `idSeed` and `batchOpIndex`.
    SmokeOpOutcome applyOp(
        std::string_view opJson,
        std::string_view idSeed,
        std::uint64_t batchOpIndex);

    // Current document serialized via savejson::stringify.
    std::string getSnapshot(int indent = 0) const;

    std::int64_t revision() const noexcept { return revision_; }

    // Pure helpers delegating to common/id_seed and common/save_json.
    static std::string mintId(
        std::string_view idSeed,
        std::uint64_t batchOpIndex,
        std::uint64_t mintOrdinal);

    static std::string formatJson(std::string_view jsonText, int indent = 0);
    static std::string formatJsNumber(double value);

private:
    static savejson::Ordered makeDefaultDocument();

    savejson::Ordered doc_;
    std::int64_t revision_ = 0;
};

} // namespace nodetool::document_cores
