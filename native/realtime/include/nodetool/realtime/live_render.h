#pragma once
// Live GPU render executor for a realtime session (design sections 5.5, 7,
// 9.2, 9.4, 9.5, 11.1, 11.2, 11.3, 11.4, RT-F44).
//
// Thread affinity:
// - Prepare thread: preparePlan(), publishDetachedTextureSlot(),
//   publishUploadedTextureSlot(), drainRetired(), reclaimAll(),
//   reclaimPersistentTextures().
// - Render thread: renderFrame() (invoked inside WgpuFrameDrawCallback or
//   HostTarget renderFrame). Never compiles shaders, parses JSON, or allocates
//   GPU resources in steady state.
// - Any thread: stats(), readLastFrameRgba(), sessionTextureBytes().
#include "control.h"
#include "live.h"
#include "params.h"
#include "plan.h"
#include "render.h"
#include "render_loop.h"
#include "signal_history.h"
#include "wgpu_surface_presenter.h"
#include "wire_telemetry.h"

#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace nt::realtime {

// Populates `registry.modules` from a format-1 GPU shader catalog JSON document.
// Pure JSON, no GPU dependency.
bool populateRegistryFromShaderCatalog(std::string_view catalogJson, Registry& registry, std::string* error = nullptr);

// Immutable GPU texture ownership handed into a live render slot (design 5.5, 9.5).
// Created on the worker (when detached from ContextGpu) or prepare thread (when
// uploaded from decoded pixels). Destroyed ONLY on the prepare thread when all
// SlotRefs referencing it drop after retirement or reclaim.
struct LiveGpuTextureHandle {
    // Owns the underlying WGPUTexture via custom deleter (destroys & releases it).
    // Shared ownership is required because a slot value may be held across a
    // handoff and active slot ref before retirement; the last reference drops on
    // the prepare thread.
    std::shared_ptr<void> texture;
    std::uint32_t width = 0;
    std::uint32_t height = 0;
    std::uint32_t format = 0; // WGPUTextureFormat
    std::uint64_t bytes = 0;
    bool straightAlpha = false;
};

struct LiveRenderConfig {
    WgpuSharedDeviceContext sharedDevice;
    std::string catalogJson;
    std::size_t maxSlots = 16;
    std::size_t textureBudgetBytes = std::size_t{512} * 1024 * 1024;
    std::size_t maxBindGroups = 4096;
    // Optional SubmitGate used to serialize initial texture upload (sharedWhite)
    // when a render loop or HostTarget is active on the shared device (AC2/SC2, A5).
    std::weak_ptr<SubmitGate> initGate;
    // Set when an external completion poller thread (RenderLoop or HostTarget)
    // is already polling wgpuDevicePoll on this shared device during create().
    bool externalPollerActive = false;
};

struct LiveRenderStats {
    std::uint64_t activeRevision = 0;
    std::uint64_t planSwaps = 0;
    std::uint64_t framesDrawn = 0;
    std::uint64_t linkedRetainedOutputs = 0;
    std::uint64_t linkedFeedbackPairs = 0;
    std::uint64_t slotUpdatesApplied = 0;
    std::uint64_t sessionTextureBytes = 0;
    std::uint64_t deferredTakes = 0;
    std::uint64_t paramReadFailures = 0;
    bool hasVolatilePass = false;
};

// Coordinates render-plan preparation (prepare thread) and lock-free frame
// execution (render thread) on the shared wgpu-native device (RT-9.2, RT-F44).
//
// Ownership: uniquely owned by gr::LiveSession. Borrows ParamTable and
// AudioAppliedTable, which must outlive LiveRenderSession (enforced by
// section 7 teardown order: render thread joins before prepare thread, which
// calls reclaimAll() before destruction).
class LiveRenderSession {
    struct Impl;

public:
    static std::unique_ptr<LiveRenderSession> create(const LiveRenderConfig& config,
                                                     const ParamTable& params,
                                                     const AudioAppliedTable& audioApplied,
                                                     std::function<RenderClockView(double)> clockViewFn,
                                                     std::string* error = nullptr);
    explicit LiveRenderSession(std::unique_ptr<Impl> impl);
    ~LiveRenderSession();
    LiveRenderSession(const LiveRenderSession&) = delete;
    LiveRenderSession& operator=(const LiveRenderSession&) = delete;

    // ---- Prepare thread only ----
    // Cross-domain atomic prepare/commit/discard (A8/S6): `preparePlan` builds
    // and validates the render plan (including pipelines, uniform bounds, param
    // slots, and unified SessionTextureAccount budget) into staging without
    // modifying the running render domain; `commitPreparedPlan` publishes it;
    // `discardPreparedPlan` refunds all staged texture bytes immediately.
    bool preparePlan(const Plan& plan,
                     const Registry& registry,
                     ControlStateStore& controlStates,
                     bool synced,
                     Diagnostic* error = nullptr,
                     std::shared_ptr<SignalHistoryBank> signals = nullptr);
    void commitPreparedPlan();
    void discardPreparedPlan();

    // Convenience single-domain wrapper calling preparePlan + commit/discard.
    bool prepareAndPublishPlan(const Plan& plan,
                               const Registry& registry,
                               ControlStateStore& controlStates,
                               bool synced,
                               Diagnostic* error = nullptr,
                               std::shared_ptr<SignalHistoryBank> signals = nullptr);

    // Notifies LiveRenderSession whether an external RenderLoop poll thread is
    // actively polling `wgpuDevicePoll` / `wgpuInstanceProcessEvents` on this
    // device (so prepare-thread async WebGPU waits do not double-poll).
    void setExternalPollerActive(bool active) noexcept;

    // Publishes an already-on-device GPU texture (detached from ContextGpu before
    // releaseRunResources, design 5.5 rule 2) into `slotId`. Charges the session
    // texture account; returns false if budget would be exceeded.
    bool publishDetachedTextureSlot(const std::string& slotId,
                                    LiveGpuTextureHandle handle,
                                    std::uint64_t* outVersion = nullptr,
                                    std::string* error = nullptr);

    // Uploads premultiplied RGBA8 pixels to a new WGPUTexture on the shared
    // device through `loop`'s SubmitGate (or `hostGate` for HostTarget, A5 /
    // section 9.2 rules 1-3), submits + awaits `wgpuQueueOnSubmittedWorkDone`
    // before calling `batchDone()` and publishing into `slotId`. Reserves
    // SessionTextureAccount bytes BEFORE creating the GPU texture (A7/S10).
    bool publishUploadedTextureSlot(const std::string& slotId,
                                    std::span<const std::uint8_t> premulRgba,
                                    std::uint32_t width,
                                    std::uint32_t height,
                                    const std::shared_ptr<RenderLoop>& loop,
                                    std::uint64_t* outVersion = nullptr,
                                    std::string* error = nullptr,
                                    const std::shared_ptr<SubmitGate>& hostGate = nullptr);

    // Drains the render retire queue and frees reclaimed retained GPU textures.
    std::size_t drainRetired();
    // Called on the prepare thread AFTER the render thread has joined: destroys
    // active, staged, pending plans, slot values, and persistent textures.
    void reclaimAll();

    // ---- Render thread only ----
    // Matches WgpuFrameDrawCallback signature so RenderLoop invokes it directly
    // inside SubmitGate::submitFrame(), and HostTarget invokes it from
    // LiveSession::renderFrame(HostFrame).
    bool renderFrame(void* device,
                     void* queue,
                     void* targetView,
                     std::uint32_t surfaceFormat,
                     const RenderFrameContext& frame) noexcept;

    // ---- Any thread ----
    // Signals a post-submit failure or device-loss recovery so the next
    // renderFrame() invalidates and clears all feedback pair textures before
    // resuming via acknowledgeFeedbackReset().
    void requestFeedbackReset() noexcept;
    LiveRenderStats stats() const noexcept;
    // Thread-safe snapshot of latest render-domain control wire values.
    std::vector<WireTelemetrySample> wireValues() const;
    std::uint64_t sessionTextureBytes() const noexcept;
    bool hasVolatilePass() const noexcept;
    // Lock-free: true while a pending/staged plan or a synced param awaits its
    // audible audio time, so RenderLoop must keep ticking past idle skips.
    bool hasPendingSync() const noexcept;
    // Requests a one-shot RGBA8 capture of the next presented frame and waits
    // up to `timeout` for the poll thread to complete the readback. Used by
    // headless offscreen tests (PresentTargetKind::Texture).
    bool readLastFrameRgba(std::vector<std::uint8_t>& outRgba,
                           std::uint32_t& outWidth,
                           std::uint32_t& outHeight,
                           std::chrono::milliseconds timeout = std::chrono::milliseconds(2000),
                           std::function<void()> wakeRender = {}) const;

private:
    std::unique_ptr<Impl> m_impl;
};

} // namespace nt::realtime
