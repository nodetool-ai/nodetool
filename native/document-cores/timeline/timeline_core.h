#pragma once

#include "common/save_json.h"

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

// Pure Qt-free, DSP-free, Yoga-free, miniaudio-free, ClipScene-free C++20
// timeline document reducer (D3 §1-2, D7 Phase 4).
// Uses savejson::Ordered, savejson::stringify, deterministic SHA-256 idSeed
// minting (zero ambient RNG or wall-clock calls), and an immutable compile-time
// CommandRegistry dispatch table (zero static mutable state, native/AGENTS.md Rule 14).
// Thread affinity: single-threaded handle; callers serialize access externally.
namespace nodetool::document_cores::timeline {

constexpr std::size_t kMaxTimelineBatchOps = 64;

enum class MutationDomain : std::uint8_t {
    Markers,
    Clips,
    Tracks,
    Meta,
    Global,
};

std::string_view domainToString(MutationDomain domain) noexcept;

// Disjoint-domain check matching packages/protocol/src/document-ops/timeline.ts:
// returns true ONLY for disjoint Markers <-> Clips.
bool areDomainsIndependent(MutationDomain a, MutationDomain b) noexcept;

// Classifies a canonical timeline op name (or returns Global for unknown ops).
MutationDomain classifyOpDomain(std::string_view opName) noexcept;

// Classifies an emitted TimelineDocumentDelta into its MutationDomain.
MutationDomain classifyDeltaDomain(const savejson::Ordered& delta) noexcept;

// Returns true iff `incomingOpName` is in an independent domain (Markers or Clips)
// and is proven disjoint from every op in `interveningOpNames`.
bool canRebaseIndependent(
    std::string_view incomingOpName,
    std::span<const std::string_view> interveningOpNames) noexcept;

// Classifies a bare op name, a JSON op object {"op": "..."}, or a JSON array of
// ops/names. Returns std::nullopt on malformed JSON or empty/invalid input.
std::optional<MutationDomain> classifyOpSpecDomain(std::string_view opOrJson);

struct OpExecResult {
    bool ok = true;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    savejson::Ordered idMap = savejson::Ordered::object();
};

using OpHandler = OpExecResult (*)(
    savejson::Ordered& doc,
    const savejson::Ordered& op,
    std::string_view idSeed,
    std::uint64_t batchOpIndex);

struct CommandSpec {
    std::string_view name;
    MutationDomain domain;
    OpHandler handler;
};

// Immutable command dispatch table (zero static mutable state, Rule 14).
// Static-lifetime default tables retain their static span without allocation.
// Custom registries constructed from a span own immutable copies of the specs
// and their name strings so the registry can safely outlive caller storage.
// Thread affinity: immutable value type, safe to read concurrently from any thread.
class CommandRegistry {
public:
    struct StaticTag {};

    // Constructs a registry referencing static-lifetime CommandSpec storage.
    constexpr CommandRegistry(StaticTag, std::span<const CommandSpec> specs) noexcept
        : staticSpecs_(specs) {}

    // Constructs an owning immutable registry copying `specs` and their names.
    explicit CommandRegistry(std::span<const CommandSpec> specs);

    const CommandSpec* find(std::string_view opName) const noexcept;

    std::size_t size() const noexcept;

    std::span<const CommandSpec> entries() const noexcept;

private:
    struct OwnedStorage {
        std::vector<std::string> names;
        std::vector<CommandSpec> specs;
    };

    std::span<const CommandSpec> staticSpecs_{};
    std::shared_ptr<const OwnedStorage> owned_{};
};

// Returns a const reference to the immutable default canonical timeline registry.
const CommandRegistry& defaultCommandRegistry() noexcept;

struct TimelineOpOutcome {
    bool ok = false;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    std::optional<std::size_t> failedIndex;
    std::int64_t revision = 0;
    std::string domain;
    savejson::Ordered document;
    savejson::Ordered delta;
    savejson::Ordered inverseDelta;
    savejson::Ordered idMap;
};

struct TimelineApplyDeltaOutcome {
    bool ok = false;
    bool changed = false;
    std::string errorCode;
    std::string errorMessage;
    std::int64_t revision = 0;
    std::string domain;
    savejson::Ordered document;
    savejson::Ordered inverseDelta;
};

// Thread affinity: single-threaded document handle; callers serialize access externally.
class TimelineDocumentCore {
public:
    explicit TimelineDocumentCore(
        const CommandRegistry& registry = defaultCommandRegistry());

    // Resets document state from `initialJson` (or default empty timeline if empty).
    // Accepts either a bare TimelineDocument ({fps, width, height, tracks, clips, markers, ...})
    // or a wrapped resource envelope ({id?, name?, document: {...}}), preserving the caller's shape.
    // When `preSerializedEnvelope` is non-null, serializes the full JSON outcome envelope
    // against staged state before committing `doc_` and `revision_`.
    TimelineOpOutcome init(
        std::string_view initialJson,
        bool includeDocument = true,
        std::string* preSerializedEnvelope = nullptr);

    // Applies one canonical timeline op with deterministic `idSeed` and `batchOpIndex`.
    // When `includeDocument` is false, omits copying/serializing the full document.
    // When `preSerializedEnvelope` is non-null, serializes before commit.
    TimelineOpOutcome applyOp(
        std::string_view opJson,
        std::string_view idSeed,
        std::uint64_t batchOpIndex,
        bool includeDocument = true,
        std::string* preSerializedEnvelope = nullptr);

    // Applies 1..64 ops atomically with deterministic (idSeed, batchOpIndex = 0..n-1).
    // On failure, state is unchanged and `failedIndex` identifies the failing op.
    TimelineOpOutcome applyBatch(
        std::string_view opsJson,
        std::string_view idSeed,
        bool includeDocument = true,
        std::string* preSerializedEnvelope = nullptr);

    // Applies a TimelineDocumentDelta (e.g. remote ChangeEvent or undo/redo payload)
    // and returns the computed `inverseDelta`.
    TimelineApplyDeltaOutcome applyDelta(
        std::string_view deltaJson,
        bool includeDocument = true,
        std::string* preSerializedEnvelope = nullptr);

    // Current timeline document serialized via savejson::stringify.
    std::string getSnapshot(int indent = 0) const;

    std::int64_t revision() const noexcept { return revision_; }

    const savejson::Ordered& document() const noexcept { return doc_; }

    const CommandRegistry& registry() const noexcept { return registry_; }

    // Computes a TimelineDocumentDelta from `before` to `after`.
    static savejson::Ordered computeDelta(
        const savejson::Ordered& before,
        const savejson::Ordered& after,
        bool wrapped = false);

private:
    static savejson::Ordered makeDefaultDocument();

    CommandRegistry registry_;
    savejson::Ordered doc_;
    bool wrapped_ = false;
    std::int64_t revision_ = 0;
};

} // namespace nodetool::document_cores::timeline
