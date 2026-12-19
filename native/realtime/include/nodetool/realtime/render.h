#pragma once
#include "control.h"
#include <array>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace nt::realtime {
inline constexpr unsigned NO_RENDER_TEXTURE = std::numeric_limits<unsigned>::max();
enum class RenderFormat { rgba8unorm, rgba16float };
enum class RenderColorSpace { linear, srgb, encodedSdr, data };
enum class RenderAlphaMode { premultiplied, straight, opaque };
// Immutable prepare-thread descriptions, transferred with the schedule.
struct RenderTextureSpec {
    unsigned width = 0;
    unsigned height = 0;
    RenderFormat format = RenderFormat::rgba8unorm;
    bool operator==(const RenderTextureSpec&) const = default;
    std::size_t bytes() const noexcept;
};
// State identity for retained render outputs and feedback pairs (section 11.3,
// last paragraph): graph node, module, output contract, and resolved size.
struct RenderPassKey {
    std::string node;
    std::string module;
    RenderTextureSpec output;
    RenderColorSpace colorSpace = RenderColorSpace::linear;
    RenderAlphaMode alpha = RenderAlphaMode::premultiplied;
    bool operator==(const RenderPassKey&) const = default;
};
// Persistent state of one retained render pass across plan swaps (11.3).
// Owned by RenderStateStore and shared by consecutive schedules while the old
// schedule waits for retirement. Only the render thread reads or writes the
// live cache fields, and only through the active schedule. Destroyed on the
// prepare thread once the last schedule and store entry referencing it drop.
class RenderRetainedState {
public:
    RenderRetainedState(std::uint64_t resourceId, std::size_t inputCapacity, std::size_t uniformCapacity);
    ~RenderRetainedState();
    RenderRetainedState(const RenderRetainedState&) = delete;
    RenderRetainedState& operator=(const RenderRetainedState&) = delete;

    // Immutable after prepare-thread creation: persistent texture identity.
    std::uint64_t resourceId() const noexcept;
    // Render thread only.
    bool valid() const noexcept;
    std::uint64_t version() const noexcept;

private:
    friend class RenderSchedule;
    friend class RenderStateStore;
    struct Impl;
    std::unique_ptr<Impl> m_impl;
};
// Persistent double-buffered texture pair for one feedback pass across plan
// swaps (sections 9.4, 9.5, 11.3). Same follow rule as RenderRetainedState:
// follows its graph node when module, output contract and size are equal.
// Owned by RenderStateStore; live ping-pong state mutated only on the render
// thread; destroyed on the prepare thread after retirement.
class RenderFeedbackState {
public:
    RenderFeedbackState(std::uint64_t resourceA, std::uint64_t resourceB);
    ~RenderFeedbackState();
    RenderFeedbackState(const RenderFeedbackState&) = delete;
    RenderFeedbackState& operator=(const RenderFeedbackState&) = delete;

    // Immutable after prepare-thread creation.
    std::array<std::uint64_t, 2> resourceIds() const noexcept;
    // Render thread only.
    std::uint64_t readResourceId() const noexcept;
    std::uint64_t writeResourceId() const noexcept;
    unsigned frontIndex() const noexcept;
    // Texture index read on paused redraws (reproduces last presented frame, §9.4).
    unsigned pausedReadIndex() const noexcept;
    bool initialized() const noexcept;
    // True after a post-submit failure or device loss until the backend clears
    // or recreates the pair's backing textures and calls markCleared().
    bool needsReset() const noexcept;
    std::uint64_t advances() const noexcept;
    // Advances the feedback pair by one frame while transport runs (9.4, 9.5).
    void advance() noexcept;
    // Marks the pair uninitialized and dirty (post-submit failure or GPU device loss).
    void invalidate() noexcept;
    // Clears the dirty-reset latch after the backend zeroes or recreates both textures.
    // No-op when needsReset() is false so healthy pairs preserve their front index.
    void markCleared() noexcept;

private:
    std::array<std::uint64_t, 2> m_resourceIds{};
    unsigned m_front = 0;
    unsigned m_lastRead = 0;
    bool m_initialized = false;
    bool m_needsReset = false;
    std::uint64_t m_advances = 0;
};
// The session's render state store (section 11.3, last paragraph). Prepare
// thread only. Links retained outputs and feedback pairs by RenderPassKey
// (node, module, output contract, size). Schedule preparation stages candidate
// feedback pairs atomically without mutating committed active entries until
// `commit()` is called on activation; `discard()` drops an uncommitted
// candidate while keeping active history intact. `collect` preserves pending
// uncommitted staging and removes unreferenced committed/retired entries,
// optionally reporting freed resource IDs so a GPU backend can release their
// textures on the prepare thread.
class RenderStateStore {
public:
    bool hasRetained(const RenderPassKey& key) const;
    std::shared_ptr<RenderRetainedState> acquireRetained(
        const RenderPassKey& key, std::size_t inputCount, std::size_t uniformCount, bool& created);
    // Immediate active feedback acquisition for direct store callers.
    std::shared_ptr<RenderFeedbackState> acquireFeedback(const RenderPassKey& key, bool& created);
    // Atomically stages all feedback pairs for a candidate schedule against
    // committed active state (strong exception guarantee: on throw, committed,
    // staged, and retired state are unchanged). Discards any prior uncommitted
    // staging only at the noexcept commit point.
    void stageFeedbackPlan(
        std::span<const RenderPassKey> keys,
        std::vector<std::shared_ptr<RenderFeedbackState>>& outStates,
        std::size_t& linkedCount);
    // Activates the staged feedback set, retiring replaced/omitted active pairs
    // so later plans cannot resurrect stale history while old schedules retire (§11.3).
    void commit();
    // Drops uncommitted staged feedback pairs (queuing newly allocated ones for
    // resource reclamation) while leaving committed active feedback intact.
    void discard();
    // Removes committed and retired entries referenced only by the store while
    // preserving pending uncommitted staging. Returns dropped entry count.
    std::size_t collect(std::vector<std::uint64_t>* reclaimedResourceIds = nullptr);
    std::size_t retainedCount() const noexcept { return m_retained.size(); }
    std::size_t feedbackCount() const noexcept { return m_feedback.size() + m_retiredFeedback.size(); }
    std::size_t size() const noexcept { return m_retained.size() + feedbackCount(); }

private:
    struct ActiveFeedback {
        std::string encodedKey;
        std::shared_ptr<RenderFeedbackState> state;
    };
    static std::string encodeKey(const RenderPassKey& key);
    std::uint64_t m_nextResourceId = 1;
    std::unordered_map<std::string, std::shared_ptr<RenderRetainedState>> m_retained;
    std::unordered_map<std::string, ActiveFeedback> m_feedback;
    std::unordered_map<std::string, ActiveFeedback> m_stagedFeedback;
    bool m_hasStagedFeedback = false;
    std::vector<std::shared_ptr<RenderFeedbackState>> m_retiredFeedback;
};
struct RenderSlotSpec {
    std::string id;
    RenderTextureSpec texture;
    RenderColorSpace colorSpace = RenderColorSpace::linear;
    bool premultiplied = true;
};
struct RenderPassSpec {
    std::string node;
    std::string module;
    std::vector<std::string> inputs;
    unsigned uniformCount = 0;
    RenderTextureSpec output;
    RenderColorSpace colorSpace = RenderColorSpace::linear;
    bool retained = true;
    bool premultiplied = true;
    bool feedback = false;
};
struct RenderOptions {
    std::size_t textureBudget = 512ull * 1024 * 1024;
    // Other session textures, including a present target, share the budget.
    std::size_t reservedTextureBytes = 0;
    // Borrowed for the prepare() call. When set, retained outputs and feedback
    // pairs link their persistent state across plan swaps by (node, module, contract, size).
    RenderStateStore* states = nullptr;
};
// Render-thread snapshots. Textures use slot indices followed by pool indices.
// Versions must change whenever a slot's pixels or backing texture change.
struct RenderFrameInput {
    std::span<const ControlValue> registers;
    std::span<const std::uint64_t> slotVersions;
    bool running = false;
    bool targetChanged = false;
};
struct RenderCommand {
    unsigned pass = 0;
    unsigned output = NO_RENDER_TEXTURE;
    std::span<const unsigned> inputs;
    std::span<const ControlValue> uniforms;
};
struct RenderFramePlan {
    bool accepted = false;
    bool present = false;
    unsigned source = NO_RENDER_TEXTURE;
    std::size_t evictions = 0;
    std::span<const RenderCommand> commands;
};
enum class RenderFrameOutcome {
    // All commands submitted and presented; advances feedback pairs.
    succeeded,
    // Frame aborted before GPU submission (no capture writes ran); preserves feedback indices.
    failedBeforeSubmit,
    // Failure after GPU submission or device loss (capture target may have been written);
    // invalidates feedback pairs until the backend re-clears/recreates them.
    failedAfterSubmit
};

// Prepared on the host, then exclusively owned by one render thread.
// Owns scheduling metadata and command storage, not GPU handles. A GPU backend
// must own textures matching textures(), pipelines matching passes(), and the
// target. Destroy this object only after the render thread stops accessing it.
class RenderSchedule {
    struct Storage;
public:
    explicit RenderSchedule(std::unique_ptr<Storage> storage);
    ~RenderSchedule();
    RenderSchedule(const RenderSchedule&) = delete;
    RenderSchedule& operator=(const RenderSchedule&) = delete;
    struct Prepared;
    static Prepared prepare(const Plan& plan, const Registry& registry, RenderOptions options = {});
    std::span<const RenderSlotSpec> slots() const noexcept;
    std::span<const RenderPassSpec> passes() const noexcept;
    // Slot textures first, then separate volatile and retained pools. Allocate
    // these once before activating the schedule. Retained pool cells use LRU.
    std::span<const RenderTextureSpec> textures() const noexcept;
    // Parallel to textures(): non-zero persistent resourceId for cells bound
    // to a RenderStateStore retained or feedback entry, 0 for transient or slot cells.
    std::span<const std::uint64_t> textureIds() const noexcept;
    // Reachable retained passes whose state linked from an earlier plan.
    std::size_t linkedRetainedOutputs() const noexcept;
    // Reachable feedback passes whose texture pair linked from an earlier plan.
    std::size_t linkedFeedbackPairs() const noexcept;
    // Fixed possible output indices, for prepare-time GPU bind-group caching.
    // Unreachable passes have no candidates. Span lasts for this schedule.
    std::span<const unsigned> outputCandidates(unsigned pass) const noexcept;
    std::size_t textureBytes() const noexcept;
    RenderColorSpace presentationColorSpace() const noexcept;
    // No allocation, JSON, I/O or GPU calls. An accepted frame with present=true
    // must be completed before another frame. Returned spans last until then.
    RenderFramePlan beginFrame(const RenderFrameInput& input) noexcept;
    // Reports frame execution outcome. `failedBeforeSubmit` preserves committed
    // feedback pair indices; `failedAfterSubmit` (and `completeFrame(false)`)
    // invalidates feedback pairs until `acknowledgeFeedbackReset()` is called
    // after re-clearing/recreating their textures.
    void completeFrame(RenderFrameOutcome outcome) noexcept;
    void completeFrame(bool success) noexcept;
    // Clears post-submit feedback invalidation latches after the backend clears
    // or recreates feedback pair textures.
    void acknowledgeFeedbackReset() noexcept;
    // Render thread: true if any reachable feedback pass was invalidated by a
    // post-submit failure and requires a clear before the next frame runs.
    bool needsFeedbackReset() const noexcept;
private:
    std::unique_ptr<Storage> storage_;
};
struct RenderSchedule::Prepared {
    std::unique_ptr<RenderSchedule> schedule;
    std::optional<Diagnostic> error;
};
}
