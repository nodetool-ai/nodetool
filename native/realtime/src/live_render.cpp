#include "nodetool/realtime/live_render.h"

#include "playback/AudioClockFeed.h"

#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <cstring>
#include <limits>
#include <map>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>

namespace nt::realtime {
namespace {

template <class T, auto release>
struct Release {
    void operator()(T value) const noexcept {
        if (value) { release(value); }
    }
};
template <class T, auto release>
using Handle = std::unique_ptr<std::remove_pointer_t<T>, Release<T, release>>;

using Texture = Handle<WGPUTexture, wgpuTextureRelease>;
using View = Handle<WGPUTextureView, wgpuTextureViewRelease>;
using Buffer = Handle<WGPUBuffer, wgpuBufferRelease>;
using Shader = Handle<WGPUShaderModule, wgpuShaderModuleRelease>;
using Layout = Handle<WGPUBindGroupLayout, wgpuBindGroupLayoutRelease>;
using PipelineLayout = Handle<WGPUPipelineLayout, wgpuPipelineLayoutRelease>;
using RenderPipeline = Handle<WGPURenderPipeline, wgpuRenderPipelineRelease>;
using ComputePipeline = Handle<WGPUComputePipeline, wgpuComputePipelineRelease>;
using BindGroup = Handle<WGPUBindGroup, wgpuBindGroupRelease>;
using Sampler = Handle<WGPUSampler, wgpuSamplerRelease>;
using Encoder = Handle<WGPUCommandEncoder, wgpuCommandEncoderRelease>;
using Commands = Handle<WGPUCommandBuffer, wgpuCommandBufferRelease>;
using RenderPass = Handle<WGPURenderPassEncoder, wgpuRenderPassEncoderRelease>;
using ComputePass = Handle<WGPUComputePassEncoder, wgpuComputePassEncoderRelease>;

WGPUStringView wgpuView(std::string_view value) { return {value.data(), value.size()}; }
void requireCond(bool condition, const char* reason) {
    if (!condition) { throw std::runtime_error(reason); }
}

WGPUTextureFormat toWgpuFormat(RenderFormat value) {
    return value == RenderFormat::rgba16float ? WGPUTextureFormat_RGBA16Float : WGPUTextureFormat_RGBA8Unorm;
}

std::uint64_t textureBytesForSpec(const RenderTextureSpec& spec) noexcept {
    const std::uint64_t bpp = spec.format == RenderFormat::rgba16float ? 8u : 4u;
    return static_cast<std::uint64_t>(spec.width) * static_cast<std::uint64_t>(spec.height) * bpp;
}

std::string wgpuText(WGPUStringView view) {
    return (view.data && view.length > 0 && view.length != WGPU_STRLEN)
               ? std::string(view.data, view.length)
               : (view.data && view.length == WGPU_STRLEN ? std::string(view.data) : std::string());
}

Shader createShader(WGPUDevice device, std::string_view source) {
    WGPUShaderSourceWGSL wgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl.code = wgpuView(source);
    WGPUShaderModuleDescriptor descriptor = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    descriptor.nextInChain = &wgsl.chain;
    return Shader(wgpuDeviceCreateShaderModule(device, &descriptor));
}

Texture createTexture(WGPUDevice device, const RenderTextureSpec& spec) {
    WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
    descriptor.size = {spec.width, spec.height, 1};
    descriptor.format = toWgpuFormat(spec.format);
    descriptor.usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_StorageBinding |
                       WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst;
    return Texture(wgpuDeviceCreateTexture(device, &descriptor));
}

Buffer createBuffer(WGPUDevice device, std::size_t size, WGPUBufferUsage usage) {
    WGPUBufferDescriptor descriptor = WGPU_BUFFER_DESCRIPTOR_INIT;
    descriptor.size = size;
    descriptor.usage = usage;
    return Buffer(wgpuDeviceCreateBuffer(device, &descriptor));
}

// A3/S12 (RT-F44 / RT-9.2 rule 4):
// wgpu-native v29.0.1.1 panics (unimplemented) on wgpuDeviceCreate*PipelineAsync
// and wgpuShaderModuleGetCompilationInfo, and device-wide error scopes cannot be
// pushed on the shared WGPUDevice while RenderLoop is concurrently submitting
// frames. When no external RenderLoop is running yet (e.g. during create() or
// ungated setup), we validate synchronously with Push/PopErrorScope; while live
// rendering is active, LiveRenderSession gates strictly to vetted format-1
// catalog modules (rejecting untrusted/custom modules, which require WP21's
// private validation device) and verifies non-null handles.
std::string popValidationErrorScope(WGPUInstance instance, WGPUDevice device) {
    struct ScopeState {
        std::mutex mutex;
        bool done = false;
        std::string message;
        std::shared_ptr<ScopeState> inFlightSelf;
    };
    auto state = std::make_shared<ScopeState>();
    {
        std::lock_guard lock(state->mutex);
        state->inFlightSelf = state;
    }
    WGPUPopErrorScopeCallbackInfo cb{
        nullptr,
        WGPUCallbackMode_AllowProcessEvents,
        [](WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView message, void* ud1, void*) {
            std::shared_ptr<ScopeState> self;
            try {
                auto* raw = static_cast<ScopeState*>(ud1);
                if (!raw) { return; }
                std::lock_guard lock(raw->mutex);
                self = std::move(raw->inFlightSelf);
                if (status != WGPUPopErrorScopeStatus_Success) {
                    raw->message = "WebGPU error scope failed: " + wgpuText(message);
                } else if (type != WGPUErrorType_NoError) {
                    raw->message = wgpuText(message);
                }
                raw->done = true;
            } catch (...) {
                // C callback boundary: keep any exception from crossing into wgpu-native.
                self.reset();
            }
        },
        state.get(),
        nullptr,
    };
    wgpuDevicePopErrorScope(device, cb);
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    for (;;) {
        {
            std::lock_guard lock(state->mutex);
            if (state->done) { return state->message; }
        }
        if (std::chrono::steady_clock::now() >= deadline) {
            return "Timed out waiting for WebGPU validation error scope";
        }
        wgpuDevicePoll(device, false, nullptr);
        wgpuInstanceProcessEvents(instance);
    }
}

RenderPipeline createRenderPipelineChecked(WGPUInstance instance,
                                           WGPUDevice device,
                                           WGPUBindGroupLayout layout,
                                           WGPUShaderModule module,
                                           std::string_view vertex,
                                           std::string_view fragment,
                                           WGPUTextureFormat target,
                                           bool externalPoller,
                                           std::string& errorOut) {
    if (!module || vertex.empty() || fragment.empty()) {
        errorOut = "Invalid shader module or entry point";
        return {};
    }
    if (!externalPoller) { wgpuDevicePushErrorScope(device, WGPUErrorFilter_Validation); }
    WGPUPipelineLayoutDescriptor ld = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    ld.bindGroupLayoutCount = 1;
    ld.bindGroupLayouts = &layout;
    PipelineLayout pl(wgpuDeviceCreatePipelineLayout(device, &ld));
    RenderPipeline result;
    if (pl) {
        WGPUColorTargetState color = WGPU_COLOR_TARGET_STATE_INIT;
        color.format = target;
        WGPUFragmentState fs = WGPU_FRAGMENT_STATE_INIT;
        fs.module = module;
        fs.entryPoint = wgpuView(fragment);
        fs.targetCount = 1;
        fs.targets = &color;
        WGPURenderPipelineDescriptor descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
        descriptor.layout = pl.get();
        descriptor.vertex.module = module;
        descriptor.vertex.entryPoint = wgpuView(vertex);
        descriptor.fragment = &fs;
        result.reset(wgpuDeviceCreateRenderPipeline(device, &descriptor));
    }
    if (!externalPoller) {
        const std::string scopeErr = popValidationErrorScope(instance, device);
        if (!scopeErr.empty()) {
            errorOut = scopeErr;
            return {};
        }
    }
    if (!result) {
        errorOut = "Render pipeline creation failed";
    }
    return result;
}

ComputePipeline createComputePipelineChecked(WGPUInstance instance,
                                             WGPUDevice device,
                                             WGPUBindGroupLayout layout,
                                             WGPUShaderModule module,
                                             std::string_view entryPoint,
                                             bool externalPoller,
                                             std::string& errorOut) {
    if (!module || entryPoint.empty()) {
        errorOut = "Invalid compute shader module or entry point";
        return {};
    }
    if (!externalPoller) { wgpuDevicePushErrorScope(device, WGPUErrorFilter_Validation); }
    WGPUPipelineLayoutDescriptor pd = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    pd.bindGroupLayoutCount = 1;
    pd.bindGroupLayouts = &layout;
    PipelineLayout pl(wgpuDeviceCreatePipelineLayout(device, &pd));
    ComputePipeline result;
    if (pl) {
        WGPUComputePipelineDescriptor cd = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
        cd.layout = pl.get();
        cd.compute.module = module;
        cd.compute.entryPoint = wgpuView(entryPoint);
        result.reset(wgpuDeviceCreateComputePipeline(device, &cd));
    }
    if (!externalPoller) {
        const std::string scopeErr = popValidationErrorScope(instance, device);
        if (!scopeErr.empty()) {
            errorOut = scopeErr;
            return {};
        }
    }
    if (!result) {
        errorOut = "Compute pipeline creation failed";
    }
    return result;
}

void encodeRenderPass(WGPUCommandEncoder encoder,
                      WGPURenderPipeline pipeline,
                      WGPUBindGroup group,
                      WGPUTextureView target,
                      const std::uint32_t* offset = nullptr) {
    WGPURenderPassColorAttachment color = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    color.view = target;
    color.loadOp = WGPULoadOp_Clear;
    color.storeOp = WGPUStoreOp_Store;
    color.clearValue = {0.0, 0.0, 0.0, 1.0};
    WGPURenderPassDescriptor descriptor = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    descriptor.colorAttachmentCount = 1;
    descriptor.colorAttachments = &color;
    RenderPass pass(wgpuCommandEncoderBeginRenderPass(encoder, &descriptor));
    wgpuRenderPassEncoderSetPipeline(pass.get(), pipeline);
    wgpuRenderPassEncoderSetBindGroup(pass.get(), 0, group, offset ? 1 : 0, offset);
    wgpuRenderPassEncoderDraw(pass.get(), 3, 1, 0, 0);
    wgpuRenderPassEncoderEnd(pass.get());
}

// Thread-safe byte counter for the session's texture budget (design 9.5).
// Shared between LiveRenderSession and every GpuSlotPayload so texture bytes
// are credited back automatically when payloads drop on the prepare thread.
class SessionTextureAccount {
public:
    explicit SessionTextureAccount(std::uint64_t budgetBytes) noexcept : m_budget(budgetBytes) {}

    bool tryCharge(std::uint64_t bytes) noexcept {
        auto current = m_used.load(std::memory_order_relaxed);
        for (;;) {
            if (bytes > m_budget || current > m_budget - bytes) { return false; }
            if (m_used.compare_exchange_weak(current, current + bytes, std::memory_order_acq_rel,
                                             std::memory_order_relaxed)) {
                return true;
            }
        }
    }
    void release(std::uint64_t bytes) noexcept { m_used.fetch_sub(bytes, std::memory_order_acq_rel); }
    std::uint64_t used() const noexcept { return m_used.load(std::memory_order_acquire); }
    std::uint64_t budget() const noexcept { return m_budget; }

private:
    std::uint64_t m_budget = 0;
    std::atomic<std::uint64_t> m_used{0};
};

// Immutable GPU texture slot value created on the prepare thread and destroyed
// only on the prepare thread when retired/reclaimed (design 5.5, 9.5, 11.4).
struct GpuSlotPayload {
    LiveGpuTextureHandle handle;
    View view;
    BindGroup blitBindGroup;
    // Shared with LiveRenderSession so destructor credits bytes back safely.
    std::shared_ptr<SessionTextureAccount> account;
    std::uint64_t chargedBytes = 0;

    GpuSlotPayload() = default;
    GpuSlotPayload(const GpuSlotPayload&) = delete;
    GpuSlotPayload& operator=(const GpuSlotPayload&) = delete;
    GpuSlotPayload(GpuSlotPayload&&) = delete;
    GpuSlotPayload& operator=(GpuSlotPayload&&) = delete;

    ~GpuSlotPayload() {
        blitBindGroup.reset();
        view.reset();
        handle.texture.reset();
        if (account && chargedBytes > 0) { account->release(chargedBytes); }
    }
};

// Move-only RAII reservation against SessionTextureAccount (A7/S10, §9.5):
// bytes are reserved BEFORE creating the GPU texture and refunded automatically
// when the reservation drops without being transferred to a long-lived owner.
class TextureBudgetReservation {
public:
    TextureBudgetReservation() = default;
    TextureBudgetReservation(std::shared_ptr<SessionTextureAccount> account, std::uint64_t bytes) noexcept
        : m_account(std::move(account)), m_bytes(bytes) {}
    TextureBudgetReservation(const TextureBudgetReservation&) = delete;
    TextureBudgetReservation& operator=(const TextureBudgetReservation&) = delete;
    TextureBudgetReservation(TextureBudgetReservation&& other) noexcept
        : m_account(std::move(other.m_account)), m_bytes(std::exchange(other.m_bytes, 0)) {}
    TextureBudgetReservation& operator=(TextureBudgetReservation&& other) noexcept {
        if (this != &other) {
            releaseNow();
            m_account = std::move(other.m_account);
            m_bytes = std::exchange(other.m_bytes, 0);
        }
        return *this;
    }
    ~TextureBudgetReservation() { releaseNow(); }

    std::uint64_t bytes() const noexcept { return m_bytes; }
    std::uint64_t detach() noexcept {
        m_account.reset();
        return std::exchange(m_bytes, 0);
    }

private:
    void releaseNow() noexcept {
        if (m_account && m_bytes > 0) {
            m_account->release(m_bytes);
            m_bytes = 0;
        }
        m_account.reset();
    }

    std::shared_ptr<SessionTextureAccount> m_account;
    std::uint64_t m_bytes = 0;
};

// RAII GPU texture paired with its SessionTextureAccount charge (A7/S10).
// Destroys the WGPUTexture handle before refunding bytes to the account.
struct AccountedTexture {
    Texture texture;
    TextureBudgetReservation reservation;

    AccountedTexture() = default;
    AccountedTexture(Texture tex, TextureBudgetReservation res) noexcept
        : texture(std::move(tex)), reservation(std::move(res)) {}
    AccountedTexture(const AccountedTexture&) = delete;
    AccountedTexture& operator=(const AccountedTexture&) = delete;
    AccountedTexture(AccountedTexture&&) noexcept = default;
    AccountedTexture& operator=(AccountedTexture&&) noexcept = default;
    ~AccountedTexture() {
        texture.reset();
        // reservation destructor refunds bytes after GPU handle is released.
    }

    explicit operator bool() const noexcept { return static_cast<bool>(texture); }
    WGPUTexture get() const noexcept { return texture.get(); }
};

AccountedTexture createAccountedTexture(WGPUDevice device,
                                        const std::shared_ptr<SessionTextureAccount>& account,
                                        const RenderTextureSpec& spec,
                                        std::string* error = nullptr) {
    const std::uint64_t bytes = textureBytesForSpec(spec);
    if (!account || !account->tryCharge(bytes)) {
        if (error) { *error = "Session GPU texture budget exceeded"; }
        return {};
    }
    TextureBudgetReservation reservation(account, bytes);
    Texture tex = createTexture(device, spec);
    if (!tex) {
        if (error) { *error = "wgpuDeviceCreateTexture failed"; }
        return {};
    }
    return AccountedTexture(std::move(tex), std::move(reservation));
}

// Persistent retained GPU texture shared across consecutive RenderPlanInstances
// while the old plan awaits retirement (design 11.3). Created and destroyed
// only on the prepare thread.
struct PersistentTexture {
    RenderTextureSpec spec;
    AccountedTexture texture;
    View view;
};

struct UniformField {
    unsigned offset = 0;
    unsigned width = 1;
    unsigned type = 0; // 0 = f32, 1 = i32/u32
};

struct PassVariant {
    std::vector<unsigned> textures;
    BindGroup group;
};

struct PreparedPass {
    Layout layout;
    RenderPipeline render;
    ComputePipeline compute;
    std::vector<Sampler> samplers;
    std::vector<UniformField> fields;
    std::vector<PassVariant> variants;
    std::size_t offset = 0;
    unsigned size = 0;
    std::array<unsigned, 3> workgroup{1, 1, 1};
    RenderTextureSpec output;
};

struct RenderConstantBinding {
    std::uint32_t slot = 0;
    unsigned controlReg = 0;
    std::uint32_t width = 1;
};

// Shared between LiveRenderSession and in-flight wgpuBufferMapAsync callback.
// Thread-safe: `state` atomic allows a lock-free fast-path check on the render
// thread (0 = idle, 1 = requested, 2 = mapped/inflight, 3 = ready, 4 = failed).
// When a capture is armed, `mutex` guards `rgba`, `width`, `height`,
// `rowStride`, `inFlightStaging`, and `inFlightSelf` (a self-owning shared_ptr
// cleared by the map callback, keeping CaptureState alive across shared
// WGPUDevice polling even if LiveRenderSession is destroyed, with zero render-
// thread heap allocations and a TSan-visible happens-before edge across Rust
// wgpu-native).
struct CaptureState {
    std::atomic<unsigned> state{0};
    mutable std::mutex mutex;
    std::condition_variable cv;
    std::vector<std::uint8_t> rgba;
    std::uint32_t width = 0;
    std::uint32_t height = 0;
    std::uint32_t rowStride = 0;
    WGPUBuffer inFlightStaging = nullptr;
    std::shared_ptr<CaptureState> inFlightSelf;
};

// Immutable render plan prepared on the prepare thread, owned by the render
// thread while active, and retired back to the prepare thread for destruction
// (design sections 7, 11.2, 11.4).
class RenderPlanInstance final : public live::Retirable {
public:
    std::uint64_t revision = 0;
    bool synced = false;
    bool hasVolatilePass = false;
    unsigned width = 1;
    unsigned height = 1;
    std::unique_ptr<RenderSchedule> schedule;
    std::unique_ptr<ControlExecutor> control;
    std::shared_ptr<SignalHistoryBank> signals;

    // Texture table parallel to schedule->textures(): either owned locally or
    // shared with persistentTextures for retained outputs across plan swaps.
    std::vector<AccountedTexture> ownedTextures;
    std::vector<std::shared_ptr<PersistentTexture>> sharedTextures;
    std::vector<View> ownedViews;
    std::vector<WGPUTextureView> rawViews; // non-owning borrow into ownedViews/sharedTextures

    std::vector<PreparedPass> passes;
    Buffer uniforms;
    std::vector<std::byte> uniformBytes;

    Layout presentLayout;
    // Pre-built present pipelines for common swapchain/headless formats so the
    // render thread never compiles shaders or creates pipelines.
    struct PresentVariant {
        WGPUTextureFormat format = WGPUTextureFormat_RGBA8Unorm;
        RenderPipeline pipeline;
    };
    std::vector<PresentVariant> presentPipelines;
    std::vector<BindGroup> presentGroups;

    // Optional headless frame capture target/staging (unused in steady state).
    AccountedTexture captureTexture;
    View captureTextureView;
    Buffer captureStaging;
    std::uint32_t captureRowStride = 0;

    // Param bindings (section 11.1): renderConstant registers updated from
    // RenderParamApplier before ControlExecutor::tick.
    std::vector<ParamRead> paramReads;
    std::vector<RenderConstantBinding> constantBindings;

    // Live slot tracking: domainSlotIndices maps schedule slot index -> live::Domain slot index.
    std::vector<std::size_t> domainSlotIndices;
    std::vector<std::uint64_t> slotVersions;
    std::vector<std::string> slotIds;

    WGPURenderPipeline presentPipelineFor(WGPUTextureFormat fmt) const noexcept {
        for (const auto& entry : presentPipelines) {
            if (entry.format == fmt && entry.pipeline) { return entry.pipeline.get(); }
        }
        return !presentPipelines.empty() && presentPipelines[0].pipeline ? presentPipelines[0].pipeline.get() : nullptr;
    }

    RenderPlanInstance() = default;
    RenderPlanInstance(const RenderPlanInstance&) = delete;
    RenderPlanInstance& operator=(const RenderPlanInstance&) = delete;
    RenderPlanInstance(RenderPlanInstance&&) = delete;
    RenderPlanInstance& operator=(RenderPlanInstance&&) = delete;

    // Capture staging unmap/release is owned by CaptureCallbackPayload when a
    // map is in flight; never unconditionally unmap an unmapped/in-flight buffer.
    ~RenderPlanInstance() override = default;
};

constexpr const char* kSlotBlitWgsl = R"(
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSamp: sampler;
struct VsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) idx: u32) -> VsOut {
  let x = f32((idx << 1u) & 2u);
  let y = f32(idx & 2u);
  var o: VsOut;
  o.pos = vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  o.uv = vec2f(x, y);
  return o;
}
@fragment fn fs_premul(in: VsOut) -> @location(0) vec4f {
  return textureSample(srcTex, srcSamp, in.uv);
}
@fragment fn fs_straight(in: VsOut) -> @location(0) vec4f {
  let c = textureSample(srcTex, srcSamp, in.uv);
  return vec4f(c.rgb * c.a, c.a);
}
)";

} // namespace

struct LiveRenderSession::Impl {
    LiveRenderConfig config;
    WGPUInstance instance = nullptr;
    WGPUAdapter adapter = nullptr;
    WGPUDevice device = nullptr;
    WGPUQueue queue = nullptr;
    Plan catalog; // parsed once at create(), read-only on prepare thread
    WGPULimits limits = WGPU_LIMITS_INIT;

    const ParamTable& params;
    const AudioAppliedTable& audioApplied;
    std::function<RenderClockView(double)> clockViewFn;

    // Shared with GpuSlotPayload so texture bytes stay accurate across retires.
    std::shared_ptr<SessionTextureAccount> textureAccount;

    // Prepare thread only: state store and persistent retained textures (11.3).
    RenderStateStore renderStates;
    std::unordered_map<std::uint64_t, std::shared_ptr<PersistentTexture>> persistentTextures;
    std::unordered_map<std::string, std::size_t> slotIndices;
    std::unordered_set<std::string> activePlanSlotIds;
    std::unordered_set<std::string> candidatePlanSlotIds;
    std::vector<std::uint64_t> slotLastUsedPlanRev;
    std::uint64_t nextSlotVersion = 1;
    // Prepare thread only (A8/S6): staged render plan awaiting atomic commit.
    std::unique_ptr<RenderPlanInstance> stagedPlan;
    // True once RenderLoop's poll thread is actively polling this device.
    std::atomic<bool> externalPoller{false};

    // Shared slot blit & fallback white resources (immutable after create(),
    // initialized once before RenderLoop starts so prepare never calls
    // wgpuQueueWriteTexture outside SubmitGate — RT-F44 / section 9.2 rule 1).
    Layout slotBlitLayout;
    Sampler slotBlitSampler;
    RenderPipeline slotBlitPremul8;
    RenderPipeline slotBlitStraight8;
    RenderPipeline slotBlitPremul16F;
    RenderPipeline slotBlitStraight16F;
    AccountedTexture sharedWhite;
    View sharedWhiteView;

    // Staged render domain (section 11.2, 11.4).
    live::Domain<RenderPlanInstance> domain;

    // Render thread only (A17/S17): preallocated scratch sized from maxSlots.
    struct PendingBlit {
        std::size_t scheduleSlot = 0;
        std::uint64_t version = 0;
        const GpuSlotPayload* payload = nullptr;
    };
    RenderParamApplier paramApplier;
    LiveRenderStats renderLocalStats;
    std::uint64_t frameCounter = 0;
    std::uint64_t lastClockGeneration = 0;
    double lastStreamSeconds = 0.0;
    bool hasLastClock = false;
    std::vector<PendingBlit> scratchBlits;
    std::vector<std::uint64_t> scratchCandidateVersions;

    // Published from render thread via seqlock, read from any thread.
    playback::SeqLock<LiveRenderStats> statsLock;
    std::atomic<bool> hasVolatile{false};
    std::atomic<bool> pendingSync{false};
    std::atomic<std::uint64_t> linkedRetained{0};

    // Optional one-shot capture state for headless tests. Shared with async map callback.
    std::shared_ptr<CaptureState> capture = std::make_shared<CaptureState>();

    Impl(const LiveRenderConfig& cfg,
         const ParamTable& p,
         const AudioAppliedTable& a,
         std::function<RenderClockView(double)> clk)
        : config(cfg),
          instance(static_cast<WGPUInstance>(cfg.sharedDevice.instance)),
          adapter(static_cast<WGPUAdapter>(cfg.sharedDevice.adapter)),
          device(static_cast<WGPUDevice>(cfg.sharedDevice.device)),
          queue(static_cast<WGPUQueue>(cfg.sharedDevice.queue)),
          params(p),
          audioApplied(a),
          clockViewFn(std::move(clk)),
          textureAccount(std::make_shared<SessionTextureAccount>(cfg.textureBudgetBytes)),
          slotLastUsedPlanRev(cfg.maxSlots, 0),
          domain(cfg.maxSlots, /*staged=*/true),
          paramApplier(p, a),
          scratchBlits(cfg.maxSlots),
          scratchCandidateVersions(cfg.maxSlots, 0) {}

    void recycleUnusedSlots() {
        const auto activeRev = statsLock.load().activeRevision;
        std::vector<std::string> toErase;
        for (const auto& [id, idx] : slotIndices) {
            if (activePlanSlotIds.contains(id) || candidatePlanSlotIds.contains(id)) { continue; }
            if (idx < slotLastUsedPlanRev.size() && activeRev > slotLastUsedPlanRev[idx]) {
                auto empty = std::make_shared<live::SlotValue>();
                empty->id = id;
                empty->version = nextSlotVersion++;
                (void)domain.publishSlot(idx, std::move(empty));
                toErase.push_back(id);
            }
        }
        for (const auto& id : toErase) { slotIndices.erase(id); }
    }

    std::size_t slotIndexFor(const std::string& id, bool trackCandidate = false) {
        if (trackCandidate) { candidatePlanSlotIds.insert(id); }
        const auto found = slotIndices.find(id);
        if (found != slotIndices.end()) { return found->second; }
        if (slotIndices.size() >= config.maxSlots) { recycleUnusedSlots(); }
        std::vector<bool> used(config.maxSlots, false);
        for (const auto& [_, idx] : slotIndices) {
            if (idx < config.maxSlots) { used[idx] = true; }
        }
        for (std::size_t idx = 0; idx < config.maxSlots; ++idx) {
            if (!used[idx]) {
                slotIndices.emplace(id, idx);
                return idx;
            }
        }
        return config.maxSlots;
    }

    WGPURenderPipeline slotBlitPipeline(RenderFormat fmt, bool straight) const noexcept {
        if (fmt == RenderFormat::rgba16float) {
            return straight ? slotBlitStraight16F.get() : slotBlitPremul16F.get();
        }
        return straight ? slotBlitStraight8.get() : slotBlitPremul8.get();
    }

    std::shared_ptr<const live::SlotValue> makeTextureSlotValue(const std::string& slotId,
                                                                LiveGpuTextureHandle handle,
                                                                std::string* error,
                                                                TextureBudgetReservation* existingReservation = nullptr) {
        if (!handle.texture || handle.width == 0 || handle.height == 0) {
            if (error) { *error = "Invalid GPU texture handle for slot " + slotId; }
            return {};
        }
        TextureBudgetReservation localRes;
        if (!(existingReservation && existingReservation->bytes() > 0)) {
            const std::uint64_t bytes =
                handle.bytes > 0 ? handle.bytes : static_cast<std::uint64_t>(handle.width) * handle.height * 4;
            if (!textureAccount->tryCharge(bytes)) {
                if (error) { *error = "Session GPU texture budget exceeded for slot " + slotId; }
                return {};
            }
            localRes = TextureBudgetReservation(textureAccount, bytes);
        }
        auto payload = std::make_shared<GpuSlotPayload>();
        payload->handle = std::move(handle);
        auto* rawTex = static_cast<WGPUTexture>(payload->handle.texture.get());
        payload->view.reset(wgpuTextureCreateView(rawTex, nullptr));
        if (!payload->view) {
            if (error) { *error = "Failed to create WGPUTextureView for slot " + slotId; }
            return {};
        }
        std::array<WGPUBindGroupEntry, 2> entries{};
        entries[0] = WGPU_BIND_GROUP_ENTRY_INIT;
        entries[0].binding = 0;
        entries[0].textureView = payload->view.get();
        entries[1] = WGPU_BIND_GROUP_ENTRY_INIT;
        entries[1].binding = 1;
        entries[1].sampler = slotBlitSampler.get();
        WGPUBindGroupDescriptor bd = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
        bd.layout = slotBlitLayout.get();
        bd.entryCount = entries.size();
        bd.entries = entries.data();
        payload->blitBindGroup.reset(wgpuDeviceCreateBindGroup(device, &bd));
        if (!payload->blitBindGroup) {
            if (error) { *error = "Failed to create blit bind group for slot " + slotId; }
            return {};
        }
        // Transfer budget ownership into GpuSlotPayload only after all GPU
        // objects succeed; any earlier return refunds via RAII reservation.
        payload->account = textureAccount;
        payload->chargedBytes = existingReservation ? existingReservation->detach() : localRes.detach();
        auto val = std::make_shared<live::SlotValue>();
        val->id = slotId;
        val->version = nextSlotVersion;
        val->payload = std::move(payload);
        return val;
    }

    std::unique_ptr<RenderPlanInstance> buildPlan(const Plan& plan,
                                                  const Registry& registry,
                                                  ControlStateStore& controlStates,
                                                  bool synced,
                                                  Diagnostic& error) {
        std::string current = "$render";
        try {
            auto inst = std::make_unique<RenderPlanInstance>();
            inst->revision = plan.at("revision").get<std::uint64_t>();
            inst->synced = synced;
            inst->width = plan.at("session").at("width").get<unsigned>();
            inst->height = plan.at("session").at("height").get<unsigned>();
            requireCond(inst->width > 0 && inst->width <= 16384 && inst->height > 0 && inst->height <= 16384,
                        "Invalid render session dimensions");

            // Render-only control executor (linked to shared ControlStateStore).
            ControlPrepareOptions ctrlOpts;
            ctrlOpts.states = &controlStates;
            auto ctrlPrepared = ControlExecutor::prepare(plan, ControlDomain::render, ctrlOpts);
            if (!ctrlPrepared.executor) {
                error = ctrlPrepared.error.value_or(Diagnostic{"$control", "structure", "Control prepare failed"});
                return {};
            }
            inst->control = std::move(ctrlPrepared.executor);

            // Collect and validate renderConstant param bindings (section 11.1, A2/S4).
            std::unordered_set<std::uint32_t> readSlots;
            for (const auto& p : plan.at("params")) {
                if (!p.contains("renderConstant")) { continue; }
                const auto slot = p.at("slot").get<std::uint32_t>();
                if (slot >= params.size()) {
                    error = {p.value("node", std::string("$render")), "param_slot",
                             "Render param slot exceeds session ParamTable capacity"};
                    return {};
                }
                const auto reg = p.at("renderConstant").get<unsigned>();
                const auto& val = p.at("value");
                const std::uint32_t w = val.is_array() ? static_cast<std::uint32_t>(val.size()) : 1u;
                inst->constantBindings.push_back({slot, reg, w});
                if (readSlots.insert(slot).second) {
                    const auto syncStr = p.at("sync").get<std::string>();
                    const SyncPolicy policy = syncStr == "synced" ? SyncPolicy::synced : SyncPolicy::immediate;
                    inst->paramReads.push_back({slot, policy});
                }
            }

            // Audio-only plan (no render.present, A9/S7): publish a valid empty
            // no-op render plan so prior picture & volatile GPU redraws stop.
            if (!plan.at("render").contains("present")) {
                return inst;
            }

            const std::size_t targetBytes = static_cast<std::size_t>(inst->width) * inst->height * 4;
            RenderOptions renderOpts;
            renderOpts.textureBudget = config.textureBudgetBytes;
            renderOpts.reservedTextureBytes = targetBytes + 4;
            renderOpts.states = &renderStates;
            auto schedPrepared = RenderSchedule::prepare(plan, registry, renderOpts);
            if (!schedPrepared.schedule) {
                error = schedPrepared.error.value_or(Diagnostic{"$render", "structure", "Render schedule prepare failed"});
                return {};
            }
            inst->schedule = std::move(schedPrepared.schedule);
            for (const auto& pass : inst->schedule->passes()) {
                if (!pass.retained) { inst->hasVolatilePass = true; break; }
            }

            // Allocate or link textures through the unified SessionTextureAccount
            // (A7/S10, §9.5): bytes are reserved BEFORE calling wgpuDeviceCreateTexture.
            const auto texSpecs = inst->schedule->textures();
            const auto texIds = inst->schedule->textureIds();
            inst->rawViews.reserve(texSpecs.size());
            std::vector<std::pair<std::uint64_t, std::shared_ptr<PersistentTexture>>> newPersistent;
            for (std::size_t i = 0; i < texSpecs.size(); ++i) {
                const auto& spec = texSpecs[i];
                requireCond(spec.width <= limits.maxTextureDimension2D && spec.height <= limits.maxTextureDimension2D,
                            "Texture exceeds device limits");
                const auto resId = i < texIds.size() ? texIds[i] : 0;
                if (resId != 0) {
                    auto found = persistentTextures.find(resId);
                    std::shared_ptr<PersistentTexture> pt;
                    if (found != persistentTextures.end() && found->second && found->second->spec == spec) {
                        pt = found->second;
                    } else {
                        pt = std::make_shared<PersistentTexture>();
                        pt->spec = spec;
                        std::string texErr;
                        pt->texture = createAccountedTexture(device, textureAccount, spec, &texErr);
                        requireCond(bool(pt->texture), texErr.empty() ? "Persistent retained texture creation failed" : texErr.c_str());
                        pt->view.reset(wgpuTextureCreateView(pt->texture.get(), nullptr));
                        requireCond(bool(pt->view), "Persistent retained texture view failed");
                        newPersistent.emplace_back(resId, pt);
                    }
                    inst->sharedTextures.push_back(pt);
                    inst->rawViews.push_back(pt->view.get());
                } else {
                    std::string texErr;
                    auto tex = createAccountedTexture(device, textureAccount, spec, &texErr);
                    requireCond(bool(tex), texErr.empty() ? "Pool/slot texture creation failed" : texErr.c_str());
                    View vw(wgpuTextureCreateView(tex.get(), nullptr));
                    requireCond(bool(vw), "Pool/slot texture view failed");
                    inst->rawViews.push_back(vw.get());
                    inst->ownedTextures.push_back(std::move(tex));
                    inst->ownedViews.push_back(std::move(vw));
                }
            }

            // Uniform buffer layout across passes (S5: validate field type, alignment, full byte range).
            const auto alignment = std::max<std::uint32_t>(limits.minUniformBufferOffsetAlignment, 256u);
            inst->passes.resize(inst->schedule->passes().size());
            std::size_t uniformSize = 0;
            for (unsigned i = 0; i < inst->passes.size(); ++i) {
                if (inst->schedule->outputCandidates(i).empty()) { continue; }
                const auto& spec = inst->schedule->passes()[i];
                current = spec.node;
                requireCond(spec.module.rfind("custom:", 0) != 0 && catalog.at("modules").contains(spec.module),
                            "Module is not a vetted format-1 catalog shader (custom shaders require WP21 private validation)");
                const auto& mod = catalog.at("modules").at(spec.module);
                auto& pass = inst->passes[i];
                pass.output = spec.output;
                requireCond(mod.at("kind") == "fragment" || mod.at("kind") == "compute",
                            "Recipes must be lowered to shader passes");
                if (mod.contains("uniform") && mod["uniform"].is_object()) {
                    pass.size = mod["uniform"].at("size").get<unsigned>();
                    requireCond(pass.size > 0 && pass.size <= limits.maxUniformBufferBindingSize && pass.size % 4 == 0,
                                "Invalid uniform block size");
                    for (const auto& field : mod["uniform"].at("fields")) {
                        const auto type = field.at("type").get<std::string>();
                        unsigned width = 0;
                        unsigned kindCode = 0;
                        if (type == "f32") {
                            width = 1;
                        } else if (type == "vec2f") {
                            width = 2;
                        } else if (type == "vec3f") {
                            width = 3;
                        } else if (type == "vec4f") {
                            width = 4;
                        } else if (type == "i32" || type == "u32") {
                            width = 1;
                            kindCode = 1;
                        } else {
                            requireCond(false, "Unsupported catalog uniform field type");
                        }
                        const unsigned offset = field.at("offset").get<unsigned>();
                        const std::size_t byteEnd =
                            static_cast<std::size_t>(offset) + static_cast<std::size_t>(width) * 4u;
                        requireCond(offset % 4u == 0u && byteEnd <= static_cast<std::size_t>(pass.size),
                                    "Catalog uniform field offset/size exceeds uniform block bounds");
                        pass.fields.push_back({offset, width, kindCode});
                    }
                }
                requireCond(pass.fields.size() == spec.uniformCount, "IR uniforms must match catalog field order");
                pass.offset = uniformSize;
                uniformSize += ((static_cast<std::size_t>(pass.size) + alignment - 1) / alignment) * alignment;
            }
            inst->uniformBytes.resize(uniformSize);
            if (uniformSize > 0) {
                inst->uniforms = createBuffer(device, uniformSize, WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst);
                requireCond(bool(inst->uniforms), "Uniform buffer creation failed");
            }

            // Build pipelines and cached bind-group variants on the prepare thread.
            std::map<std::string, unsigned> slotIds, passIds;
            for (unsigned i = 0; i < inst->schedule->slots().size(); ++i) {
                const auto& sid = inst->schedule->slots()[i].id;
                slotIds.emplace(sid, i);
                const auto domIdx = slotIndexFor(sid, /*trackCandidate=*/true);
                if (domIdx >= config.maxSlots) {
                    error = {current, "slot_limit", "Render slot limit exceeded"};
                    return {};
                }
                inst->domainSlotIndices.push_back(domIdx);
                inst->slotVersions.push_back(0);
                inst->slotIds.push_back(sid);
            }
            for (unsigned i = 0; i < inst->schedule->passes().size(); ++i) {
                passIds.emplace(inst->schedule->passes()[i].node, i);
            }
            unsigned groupCount = 0;
            for (unsigned i = 0; i < inst->passes.size(); ++i) {
                if (inst->schedule->outputCandidates(i).empty()) { continue; }
                const auto& spec = inst->schedule->passes()[i];
                current = spec.node;
                auto& pass = inst->passes[i];
                const auto& mod = catalog.at("modules").at(spec.module);
                const bool floatStorage = mod.at("kind") == "compute" && spec.output.format == RenderFormat::rgba16float;
                const auto& source = floatStorage ? mod.at("working") : mod;
                const auto& contracts = mod.at("io").at("inputs");

                std::vector<WGPUBindGroupLayoutEntry> entries;
                for (const auto& entry : source.at("layout")) {
                    WGPUBindGroupLayoutEntry v = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
                    v.binding = entry.at("binding").get<std::uint32_t>();
                    v.visibility = entry.at("visibility").get<WGPUShaderStage>();
                    if (entry.contains("buffer")) {
                        v.buffer.type = WGPUBufferBindingType_Uniform;
                        v.buffer.minBindingSize = pass.size;
                        v.buffer.hasDynamicOffset = true;
                    } else if (entry.contains("texture")) {
                        const auto sample = entry["texture"].value("sampleType", std::string("float"));
                        v.texture.sampleType = sample == "float" ? WGPUTextureSampleType_Float
                                                                 : WGPUTextureSampleType_UnfilterableFloat;
                        v.texture.viewDimension = WGPUTextureViewDimension_2D;
                    } else if (entry.contains("storageTexture")) {
                        v.storageTexture.access = WGPUStorageTextureAccess_WriteOnly;
                        v.storageTexture.format = toWgpuFormat(spec.output.format);
                        v.storageTexture.viewDimension = WGPUTextureViewDimension_2D;
                    } else if (entry.contains("sampler")) {
                        const auto type = entry["sampler"].value("type", std::string("filtering"));
                        v.sampler.type = type == "filtering" ? WGPUSamplerBindingType_Filtering
                                                             : WGPUSamplerBindingType_NonFiltering;
                    }
                    entries.push_back(v);
                }
                WGPUBindGroupLayoutDescriptor ld = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
                ld.entryCount = entries.size();
                ld.entries = entries.data();
                pass.layout.reset(wgpuDeviceCreateBindGroupLayout(device, &ld));
                requireCond(bool(pass.layout), "BindGroupLayout creation failed");

                const auto code = mod.at("kind") == "fragment"
                                      ? catalog.at("vertex").get<std::string>() + "\n" + mod.at("wgsl").get<std::string>()
                                      : source.at("wgsl").get<std::string>();
                auto compiled = createShader(device, code);
                requireCond(bool(compiled), "Shader module creation failed");

                const bool extPoll = externalPoller.load(std::memory_order_acquire);
                std::string pipeErr;
                if (mod.at("kind") == "fragment") {
                    pass.render = createRenderPipelineChecked(
                        instance, device, pass.layout.get(), compiled.get(),
                        catalog.at("vertexEntryPoint").get<std::string>(), mod.at("entryPoint").get<std::string>(),
                        toWgpuFormat(spec.output.format), extPoll, pipeErr);
                    if (!pass.render) {
                        throw std::runtime_error(pipeErr.empty() ? "Fragment pipeline creation failed" : pipeErr);
                    }
                } else {
                    for (unsigned axis = 0; axis < 3; ++axis) {
                        pass.workgroup[axis] = mod.at("workgroupSize").at(axis).get<unsigned>();
                    }
                    const auto ep = mod.at("entryPoint").get<std::string>();
                    pass.compute = createComputePipelineChecked(instance, device, pass.layout.get(), compiled.get(), ep,
                                                                extPoll, pipeErr);
                    if (!pass.compute) {
                        throw std::runtime_error(pipeErr.empty() ? "Compute pipeline creation failed" : pipeErr);
                    }
                }

                std::vector<std::vector<unsigned>> candidates;
                for (const auto& name : spec.inputs) {
                    const auto srcName = plan["render"]["passes"][i]["inputs"][name].get<std::string>();
                    if (slotIds.contains(srcName)) {
                        candidates.push_back({slotIds.at(srcName)});
                    } else {
                        const auto possible = inst->schedule->outputCandidates(passIds.at(srcName));
                        candidates.emplace_back(possible.begin(), possible.end());
                    }
                }
                const auto possible = inst->schedule->outputCandidates(i);
                candidates.emplace_back(possible.begin(), possible.end());
                std::size_t combinations = 1;
                for (const auto& set : candidates) {
                    requireCond(!set.empty() && combinations <= config.maxBindGroups / set.size(),
                                "Bind-group combinations exceed limit");
                    combinations *= set.size();
                }
                requireCond(combinations <= config.maxBindGroups - groupCount, "Bind-group cache limit exceeded");

                std::map<std::string, unsigned> samplerIds;
                for (const auto& binding : mod.at("bindings")) {
                    if (binding.at("kind") != "sampler") { continue; }
                    const auto name = binding.at("name").get<std::string>();
                    const auto& desc = mod.at("samplers").at(name);
                    WGPUSamplerDescriptor sd = WGPU_SAMPLER_DESCRIPTOR_INIT;
                    const auto addr = [](const std::string& v) {
                        if (v == "repeat") { return WGPUAddressMode_Repeat; }
                        if (v == "mirror-repeat") { return WGPUAddressMode_MirrorRepeat; }
                        return WGPUAddressMode_ClampToEdge;
                    };
                    sd.addressModeU = addr(desc.value("addressModeU", std::string("clamp-to-edge")));
                    sd.addressModeV = addr(desc.value("addressModeV", std::string("clamp-to-edge")));
                    sd.addressModeW = addr(desc.value("addressModeW", std::string("clamp-to-edge")));
                    sd.magFilter = desc.value("magFilter", std::string("nearest")) == "linear" ? WGPUFilterMode_Linear
                                                                                                : WGPUFilterMode_Nearest;
                    sd.minFilter = desc.value("minFilter", std::string("nearest")) == "linear" ? WGPUFilterMode_Linear
                                                                                                : WGPUFilterMode_Nearest;
                    sd.mipmapFilter = desc.value("mipmapFilter", std::string("nearest")) == "linear"
                                          ? WGPUMipmapFilterMode_Linear
                                          : WGPUMipmapFilterMode_Nearest;
                    sd.lodMinClamp = desc.value("lodMinClamp", 0.0f);
                    sd.lodMaxClamp = desc.value("lodMaxClamp", 32.0f);
                    sd.maxAnisotropy = desc.value("maxAnisotropy", std::uint16_t(1));
                    samplerIds.emplace(name, static_cast<unsigned>(pass.samplers.size()));
                    pass.samplers.emplace_back(wgpuDeviceCreateSampler(device, &sd));
                }

                for (std::size_t variant = 0; variant < combinations; ++variant) {
                    PassVariant cached;
                    cached.textures.resize(candidates.size());
                    auto remainder = variant;
                    for (std::size_t axis = candidates.size(); axis-- > 0;) {
                        cached.textures[axis] = candidates[axis][remainder % candidates[axis].size()];
                        remainder /= candidates[axis].size();
                    }
                    if (std::find(cached.textures.begin(), cached.textures.end() - 1, cached.textures.back()) !=
                        cached.textures.end() - 1) {
                        continue;
                    }
                    std::vector<WGPUBindGroupEntry> bound;
                    for (const auto& binding : mod.at("bindings")) {
                        WGPUBindGroupEntry entry = WGPU_BIND_GROUP_ENTRY_INIT;
                        entry.binding = binding.at("binding").get<std::uint32_t>();
                        const auto kind = binding.at("kind").get<std::string>();
                        const auto name = binding.at("name").get<std::string>();
                        if (kind == "uniform") {
                            entry.buffer = inst->uniforms.get();
                            entry.offset = 0;
                            entry.size = pass.size;
                        } else if (kind == "texture") {
                            const auto found = std::find(spec.inputs.begin(), spec.inputs.end(), name);
                            if (found == spec.inputs.end()) {
                                requireCond(contracts.contains(name) && contracts[name].value("optional", false),
                                            "Missing declared texture input");
                                entry.textureView = sharedWhiteView.get();
                            } else {
                                entry.textureView = inst->rawViews[cached.textures[found - spec.inputs.begin()]];
                            }
                        } else if (kind == "storageTexture") {
                            entry.textureView = inst->rawViews[cached.textures.back()];
                        } else if (kind == "sampler") {
                            entry.sampler = pass.samplers[samplerIds.at(name)].get();
                        }
                        bound.push_back(entry);
                    }
                    WGPUBindGroupDescriptor bd = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
                    bd.layout = pass.layout.get();
                    bd.entryCount = bound.size();
                    bd.entries = bound.data();
                    cached.group.reset(wgpuDeviceCreateBindGroup(device, &bd));
                    requireCond(bool(cached.group), "Pass bind-group creation failed");
                    pass.variants.push_back(std::move(cached));
                    ++groupCount;
                }
            }

            // Build present shader & pipelines for common surface/headless formats.
            current = "$present";
            const auto sourceName = plan["render"]["present"]["source"].get<std::string>();
            const auto from = slotIds.contains(sourceName)
                                  ? inst->schedule->slots()[slotIds.at(sourceName)].colorSpace
                                  : inst->schedule->passes()[passIds.at(sourceName)].colorSpace;
            const auto to = inst->schedule->presentationColorSpace();
            const bool straight = slotIds.contains(sourceName) && !inst->schedule->slots()[slotIds.at(sourceName)].premultiplied;
            std::string conversion;
            if (from == RenderColorSpace::linear && to != RenderColorSpace::linear && to != RenderColorSpace::data) {
                conversion = "rgb = select(1.055 * pow(max(rgb, vec3f(0)), vec3f(1.0/2.4)) - 0.055, 12.92 * rgb, rgb <= vec3f(0.0031308));";
            }
            if (from != RenderColorSpace::linear && from != RenderColorSpace::data && to == RenderColorSpace::linear) {
                conversion = "rgb = select(pow(max((rgb + 0.055)/1.055, vec3f(0)), vec3f(2.4)), rgb/12.92, rgb <= vec3f(0.04045));";
            }
            const std::string presentCode = std::string(R"(
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
struct VsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vertex(@builtin(vertex_index) index: u32) -> VsOut {
  let x = f32((index << 1u) & 2u); let y = f32(index & 2u);
  var o: VsOut;
  o.pos = vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  o.uv = vec2f(x, y);
  return o;
}
@fragment fn fragment(in: VsOut) -> @location(0) vec4f {
  let c = textureSample(source, samp, in.uv);
  var rgb = )") + (straight ? "c.rgb;" : "select(vec3f(0), c.rgb / max(c.a, 1e-20), c.a > 0.0);") + conversion + R"(
  return vec4f(rgb * c.a, c.a);
})";
            std::array<WGPUBindGroupLayoutEntry, 2> presentEntries{};
            presentEntries[0] = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
            presentEntries[0].binding = 0;
            presentEntries[0].visibility = WGPUShaderStage_Fragment;
            presentEntries[0].texture.sampleType = WGPUTextureSampleType_Float;
            presentEntries[0].texture.viewDimension = WGPUTextureViewDimension_2D;
            presentEntries[1] = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
            presentEntries[1].binding = 1;
            presentEntries[1].visibility = WGPUShaderStage_Fragment;
            presentEntries[1].sampler.type = WGPUSamplerBindingType_Filtering;
            WGPUBindGroupLayoutDescriptor pld = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
            pld.entryCount = presentEntries.size();
            pld.entries = presentEntries.data();
            inst->presentLayout.reset(wgpuDeviceCreateBindGroupLayout(device, &pld));
            requireCond(bool(inst->presentLayout), "Present layout creation failed");
            auto presentMod = createShader(device, presentCode);
            requireCond(bool(presentMod), "Present shader creation failed");
            const bool extPoll = externalPoller.load(std::memory_order_acquire);
            for (WGPUTextureFormat fmt : {WGPUTextureFormat_RGBA8Unorm, WGPUTextureFormat_BGRA8Unorm,
                                          WGPUTextureFormat_BGRA8UnormSrgb, WGPUTextureFormat_RGBA8UnormSrgb}) {
                std::string pipeErr;
                auto p = createRenderPipelineChecked(instance, device, inst->presentLayout.get(), presentMod.get(),
                                                     "vertex", "fragment", fmt, extPoll, pipeErr);
                if (p) { inst->presentPipelines.push_back({fmt, std::move(p)}); }
            }
            requireCond(!inst->presentPipelines.empty(), "Present pipeline creation failed");

            for (WGPUTextureView vw : inst->rawViews) {
                std::array<WGPUBindGroupEntry, 2> b{};
                b[0] = WGPU_BIND_GROUP_ENTRY_INIT;
                b[0].binding = 0;
                b[0].textureView = vw;
                b[1] = WGPU_BIND_GROUP_ENTRY_INIT;
                b[1].binding = 1;
                b[1].sampler = slotBlitSampler.get();
                WGPUBindGroupDescriptor bd = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
                bd.layout = inst->presentLayout.get();
                bd.entryCount = b.size();
                bd.entries = b.data();
                inst->presentGroups.emplace_back(wgpuDeviceCreateBindGroup(device, &bd));
                requireCond(bool(inst->presentGroups.back()), "Present bind-group creation failed");
            }

            // Pre-allocate optional capture target & staging buffer through the
            // unified SessionTextureAccount (A7/S10). If tight budget leaves no
            // room for the optional capture target, capture stays disabled cleanly.
            {
                std::string capErr;
                inst->captureTexture =
                    createAccountedTexture(device, textureAccount, {inst->width, inst->height, RenderFormat::rgba8unorm},
                                           &capErr);
                if (inst->captureTexture) {
                    inst->captureTextureView.reset(wgpuTextureCreateView(inst->captureTexture.get(), nullptr));
                    inst->captureRowStride = (inst->width * 4u + 255u) & ~255u;
                    inst->captureStaging = createBuffer(
                        device, static_cast<std::size_t>(inst->captureRowStride) * inst->height,
                        WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
                }
            }

            // Register newly created persistent textures only after all build
            // steps succeeded, so a failed prepare leaves persistentTextures untouched.
            for (auto& [resId, pt] : newPersistent) {
                persistentTextures[resId] = std::move(pt);
            }

            return inst;
        } catch (const std::exception& e) {
            error = {current, "live_render", e.what()};
            return {};
        }
    }
};

LiveRenderSession::LiveRenderSession(std::unique_ptr<Impl> impl) : m_impl(std::move(impl)) {}
LiveRenderSession::~LiveRenderSession() = default;

std::unique_ptr<LiveRenderSession> LiveRenderSession::create(const LiveRenderConfig& config,
                                                             const ParamTable& params,
                                                             const AudioAppliedTable& audioApplied,
                                                             std::function<RenderClockView(double)> clockViewFn,
                                                             std::string* error) {
    const auto fail = [error](const std::string& msg) {
        if (error) { *error = msg; }
        return std::unique_ptr<LiveRenderSession>{};
    };
    if (!config.sharedDevice.valid()) {
        return fail("LiveRenderSession requires a valid shared WgpuSharedDeviceContext");
    }
    try {
        auto impl = std::make_unique<Impl>(config, params, audioApplied, std::move(clockViewFn));
        impl->catalog = Plan::parse(config.catalogJson);
        if (!impl->catalog.is_object() || impl->catalog.value("format", 0) != 1 ||
            !impl->catalog.contains("modules") || !impl->catalog["modules"].is_object()) {
            return fail("LiveRenderSession requires a format-1 shader catalog");
        }
        if (wgpuDeviceGetLimits(impl->device, &impl->limits) != WGPUStatus_Success) {
            return fail("Cannot query WebGPU device limits");
        }
        // Build shared slot blit pipelines once at session open.
        std::array<WGPUBindGroupLayoutEntry, 2> entries{};
        entries[0] = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
        entries[0].binding = 0;
        entries[0].visibility = WGPUShaderStage_Fragment;
        entries[0].texture.sampleType = WGPUTextureSampleType_Float;
        entries[0].texture.viewDimension = WGPUTextureViewDimension_2D;
        entries[1] = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
        entries[1].binding = 1;
        entries[1].visibility = WGPUShaderStage_Fragment;
        entries[1].sampler.type = WGPUSamplerBindingType_Filtering;
        WGPUBindGroupLayoutDescriptor ld = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
        ld.entryCount = entries.size();
        ld.entries = entries.data();
        impl->slotBlitLayout.reset(wgpuDeviceCreateBindGroupLayout(impl->device, &ld));
        if (!impl->slotBlitLayout) { return fail("Failed to create slot blit bind group layout"); }

        WGPUSamplerDescriptor sd = WGPU_SAMPLER_DESCRIPTOR_INIT;
        sd.addressModeU = WGPUAddressMode_ClampToEdge;
        sd.addressModeV = WGPUAddressMode_ClampToEdge;
        sd.addressModeW = WGPUAddressMode_ClampToEdge;
        sd.magFilter = WGPUFilterMode_Linear;
        sd.minFilter = WGPUFilterMode_Linear;
        sd.mipmapFilter = WGPUMipmapFilterMode_Linear;
        sd.maxAnisotropy = 1;
        impl->slotBlitSampler.reset(wgpuDeviceCreateSampler(impl->device, &sd));
        if (!impl->slotBlitSampler) { return fail("Failed to create slot blit sampler"); }

        auto blitShader = createShader(impl->device, kSlotBlitWgsl);
        if (!blitShader) { return fail("Failed to create slot blit shader"); }
        const auto lockedInitGate = config.initGate.lock();
        const bool hasExtPoller = (lockedInitGate != nullptr) || config.externalPollerActive;
        impl->externalPoller.store(hasExtPoller, std::memory_order_release);
        std::string pipeErr;
        impl->slotBlitPremul8 = createRenderPipelineChecked(
            impl->instance, impl->device, impl->slotBlitLayout.get(), blitShader.get(), "vs", "fs_premul",
            WGPUTextureFormat_RGBA8Unorm, hasExtPoller, pipeErr);
        impl->slotBlitStraight8 = createRenderPipelineChecked(
            impl->instance, impl->device, impl->slotBlitLayout.get(), blitShader.get(), "vs", "fs_straight",
            WGPUTextureFormat_RGBA8Unorm, hasExtPoller, pipeErr);
        impl->slotBlitPremul16F = createRenderPipelineChecked(
            impl->instance, impl->device, impl->slotBlitLayout.get(), blitShader.get(), "vs", "fs_premul",
            WGPUTextureFormat_RGBA16Float, hasExtPoller, pipeErr);
        impl->slotBlitStraight16F = createRenderPipelineChecked(
            impl->instance, impl->device, impl->slotBlitLayout.get(), blitShader.get(), "vs", "fs_straight",
            WGPUTextureFormat_RGBA16Float, hasExtPoller, pipeErr);
        if (!impl->slotBlitPremul8 || !impl->slotBlitStraight8) {
            return fail(pipeErr.empty() ? "Failed to create slot blit pipelines" : pipeErr);
        }
        // Immutable 1x1 opaque white texture initialized once at session open
        // via unified SessionTextureAccount + SubmitGate/work-done completion (AC2/SC2, A5/A7).
        std::string whiteErr;
        auto whiteTex =
            createAccountedTexture(impl->device, impl->textureAccount, {1, 1, RenderFormat::rgba8unorm}, &whiteErr);
        if (!whiteTex) {
            return fail(whiteErr.empty() ? "Failed to create shared white texture" : whiteErr);
        }
        {
            struct WhiteUploadSync {
                std::mutex mutex;
                std::condition_variable cv;
                bool started = false;
                bool cancelled = false;
                bool done = false;
                bool ok = false;
                // Owns the texture + SessionTextureAccount reservation until GPU work
                // completes, preventing timeout UAF and premature budget release (AC2/SC2).
                AccountedTexture whiteTex;
                std::weak_ptr<SubmitGate> gate;
                std::shared_ptr<WhiteUploadSync> inFlightSelf;
            };
            auto sync = std::make_shared<WhiteUploadSync>();
            sync->whiteTex = std::move(whiteTex);
            sync->gate = config.initGate;
            auto runWhiteUpload = [device = impl->device, queue = impl->queue, sync]() {
                WGPUTexture rawTex = nullptr;
                {
                    std::lock_guard lock(sync->mutex);
                    if (sync->cancelled) {
                        sync->done = true;
                        sync->ok = false;
                    } else {
                        sync->started = true;
                        sync->inFlightSelf = sync;
                        rawTex = sync->whiteTex.get();
                    }
                }
                if (!rawTex) {
                    if (auto g = sync->gate.lock()) { g->batchDone(); }
                    sync->cv.notify_all();
                    return;
                }
                const std::array<std::uint8_t, 4> whitePx{255, 255, 255, 255};
                WGPUTexelCopyTextureInfo dst = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
                dst.texture = rawTex;
                WGPUTexelCopyBufferLayout lay = WGPU_TEXEL_COPY_BUFFER_LAYOUT_INIT;
                lay.bytesPerRow = 4;
                lay.rowsPerImage = 1;
                WGPUExtent3D ext{1, 1, 1};
                wgpuQueueWriteTexture(queue, &dst, whitePx.data(), whitePx.size(), &lay, &ext);
                WGPUCommandEncoderDescriptor ced = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
                Encoder enc(wgpuDeviceCreateCommandEncoder(device, &ced));
                WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
                Commands cmd(enc ? wgpuCommandEncoderFinish(enc.get(), &cbd) : nullptr);
                if (cmd) {
                    const auto rawCmd = cmd.get();
                    wgpuQueueSubmit(queue, 1, &rawCmd);
                }
                WGPUQueueWorkDoneCallbackInfo cb{
                    nullptr,
                    WGPUCallbackMode_AllowProcessEvents,
                    [](WGPUQueueWorkDoneStatus status, WGPUStringView, void* ud1, void*) {
                        std::shared_ptr<WhiteUploadSync> self;
                        std::weak_ptr<SubmitGate> gateWeak;
                        try {
                            auto* raw = static_cast<WhiteUploadSync*>(ud1);
                            if (!raw) { return; }
                            {
                                std::lock_guard lock(raw->mutex);
                                self = std::move(raw->inFlightSelf);
                                gateWeak = raw->gate;
                                raw->ok = (status == WGPUQueueWorkDoneStatus_Success) && !raw->cancelled;
                                raw->done = true;
                            }
                            if (auto g = gateWeak.lock()) { g->batchDone(); }
                            raw->cv.notify_all();
                        } catch (...) {
                            // C callback boundary: keep any exception from crossing into wgpu-native.
                            self.reset();
                        }
                    },
                    sync.get(),
                    nullptr,
                };
                wgpuQueueOnSubmittedWorkDone(queue, cb);
            };
            bool uploadOk = false;
            if (lockedInitGate) {
                if (!lockedInitGate->submitBatch(std::move(runWhiteUpload))) {
                    return fail("SubmitGate rejected shared white texture initialization");
                }
                std::unique_lock lock(sync->mutex);
                sync->cv.wait_for(lock, std::chrono::seconds(5), [&] { return sync->done; });
                if (!sync->done) { sync->cancelled = true; }
                uploadOk = sync->done && sync->ok;
                if (uploadOk) { impl->sharedWhite = std::move(sync->whiteTex); }
            } else {
                runWhiteUpload();
                const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
                std::unique_lock lock(sync->mutex);
                while (!sync->done && std::chrono::steady_clock::now() < deadline) {
                    if (!hasExtPoller) {
                        lock.unlock();
                        wgpuDevicePoll(impl->device, false, nullptr);
                        wgpuInstanceProcessEvents(impl->instance);
                        lock.lock();
                        if (!sync->done) { sync->cv.wait_for(lock, std::chrono::milliseconds(1), [&] { return sync->done; }); }
                    } else {
                        sync->cv.wait_for(lock, std::chrono::milliseconds(5), [&] { return sync->done; });
                    }
                }
                if (!sync->done) { sync->cancelled = true; }
                uploadOk = sync->done && sync->ok;
                if (uploadOk) { impl->sharedWhite = std::move(sync->whiteTex); }
            }
            if (!uploadOk) {
                return fail("Shared white texture GPU upload failed");
            }
        }
        impl->sharedWhiteView.reset(wgpuTextureCreateView(impl->sharedWhite.get(), nullptr));
        if (!impl->sharedWhiteView) { return fail("Failed to create shared white texture view"); }
        return std::make_unique<LiveRenderSession>(std::move(impl));
    } catch (const std::exception& e) {
        return fail(e.what());
    }
}

bool LiveRenderSession::preparePlan(const Plan& plan,
                                    const Registry& registry,
                                    ControlStateStore& controlStates,
                                    bool synced,
                                    Diagnostic* error,
                                    std::shared_ptr<SignalHistoryBank> signals) {
    m_impl->stagedPlan.reset();
    m_impl->renderStates.discard();
    m_impl->candidatePlanSlotIds.clear();
    Diagnostic diag;
    auto built = m_impl->buildPlan(plan, registry, controlStates, synced, diag);
    if (!built) {
        m_impl->renderStates.discard();
        m_impl->candidatePlanSlotIds.clear();
        if (error) { *error = std::move(diag); }
        return false;
    }
    built->signals = std::move(signals);
    m_impl->stagedPlan = std::move(built);
    return true;
}

void LiveRenderSession::commitPreparedPlan() {
    if (!m_impl->stagedPlan) { return; }
    auto built = std::move(m_impl->stagedPlan);
    const auto rev = built->revision;
    m_impl->renderStates.commit();
    m_impl->hasVolatile.store(built->hasVolatilePass, std::memory_order_release);
    if (built->schedule) {
        m_impl->linkedRetained.store(built->schedule->linkedRetainedOutputs(), std::memory_order_relaxed);
    } else {
        m_impl->linkedRetained.store(0, std::memory_order_relaxed);
    }
    m_impl->activePlanSlotIds.clear();
    m_impl->candidatePlanSlotIds.clear();
    for (std::size_t i = 0; i < built->slotIds.size(); ++i) {
        m_impl->activePlanSlotIds.insert(built->slotIds[i]);
        const auto domIdx = built->domainSlotIndices[i];
        if (domIdx < m_impl->slotLastUsedPlanRev.size()) {
            m_impl->slotLastUsedPlanRev[domIdx] = rev;
        }
    }
    (void)m_impl->domain.publishPlan(std::move(built));
    m_impl->recycleUnusedSlots();
}

void LiveRenderSession::discardPreparedPlan() {
    m_impl->stagedPlan.reset();
    m_impl->renderStates.discard();
    m_impl->candidatePlanSlotIds.clear();
}

bool LiveRenderSession::prepareAndPublishPlan(const Plan& plan,
                                              const Registry& registry,
                                              ControlStateStore& controlStates,
                                              bool synced,
                                              Diagnostic* error,
                                              std::shared_ptr<SignalHistoryBank> signals) {
    if (!preparePlan(plan, registry, controlStates, synced, error, std::move(signals))) {
        discardPreparedPlan();
        return false;
    }
    commitPreparedPlan();
    return true;
}

void LiveRenderSession::setExternalPollerActive(bool active) noexcept {
    m_impl->externalPoller.store(active, std::memory_order_release);
}

bool LiveRenderSession::publishDetachedTextureSlot(const std::string& slotId,
                                                   LiveGpuTextureHandle handle,
                                                   std::uint64_t* outVersion,
                                                   std::string* error) {
    const auto idx = m_impl->slotIndexFor(slotId);
    if (idx >= m_impl->config.maxSlots) {
        if (error) { *error = "Render slot limit exceeded for " + slotId; }
        return false;
    }
    auto val = m_impl->makeTextureSlotValue(slotId, std::move(handle), error);
    if (!val) { return false; }
    const auto version = val->version;
    (void)m_impl->domain.publishSlot(idx, std::move(val));
    ++m_impl->nextSlotVersion;
    if (outVersion) { *outVersion = version; }
    return true;
}

bool LiveRenderSession::publishUploadedTextureSlot(const std::string& slotId,
                                                   std::span<const std::uint8_t> premulRgba,
                                                   std::uint32_t width,
                                                   std::uint32_t height,
                                                   const std::shared_ptr<RenderLoop>& loop,
                                                   std::uint64_t* outVersion,
                                                   std::string* error,
                                                   const std::shared_ptr<SubmitGate>& hostGate) {
    const auto expected = static_cast<std::size_t>(width) * height * 4;
    if (width == 0 || height == 0 || premulRgba.size() != expected) {
        if (error) { *error = "Uploaded texture dimensions do not match pixel byte count"; }
        return false;
    }
    const auto idx = m_impl->slotIndexFor(slotId);
    if (idx >= m_impl->config.maxSlots) {
        if (error) { *error = "Render slot limit exceeded for " + slotId; }
        return false;
    }
    // A7/S10 (§9.5): reserve texture budget BEFORE allocating the GPU texture.
    const std::uint64_t bytes = static_cast<std::uint64_t>(width) * height * 4;
    if (!m_impl->textureAccount->tryCharge(bytes)) {
        if (error) { *error = "Session GPU texture budget exceeded for slot " + slotId; }
        return false;
    }
    TextureBudgetReservation reservation(m_impl->textureAccount, bytes);

    WGPUTextureDescriptor td = WGPU_TEXTURE_DESCRIPTOR_INIT;
    td.size = {width, height, 1};
    td.format = WGPUTextureFormat_RGBA8Unorm;
    td.usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst | WGPUTextureUsage_CopySrc;
    WGPUTexture raw = wgpuDeviceCreateTexture(m_impl->device, &td);
    if (!raw) {
        if (error) { *error = "wgpuDeviceCreateTexture failed for slot " + slotId; }
        return false;
    }
    // Shared with the queued SubmitGate + wgpuQueueOnSubmittedWorkDone unit so
    // the texture AND its budget reservation stay alive until GPU upload work
    // finishes (AC3/AC4/SC3, A4/S11, RT-9.2).
    auto texHandle = std::shared_ptr<void>(raw, [](void* p) {
        if (p) {
            auto* t = static_cast<WGPUTexture>(p);
            wgpuTextureDestroy(t);
            wgpuTextureRelease(t);
        }
    });

    auto pixels = std::make_shared<std::vector<std::uint8_t>>(premulRgba.begin(), premulRgba.end());

    // AC3/AC4/SC3 & A4/S11 (§9.2 rules 1-3): upload through SubmitGate, submit an
    // empty command buffer, await wgpuQueueOnSubmittedWorkDone, hold weak gate
    // refs (never raw SubmitGate*), retain TextureBudgetReservation alongside
    // keepTex, and synchronize started/cancelled/done/ran under one mutex.
    struct UploadSync {
        std::mutex mutex;
        std::condition_variable cv;
        bool started = false;
        bool cancelled = false;
        bool done = false;
        bool ran = false;
        std::shared_ptr<void> keepTex;
        TextureBudgetReservation keepReservation;
        std::shared_ptr<std::vector<std::uint8_t>> keepPixels;
        std::weak_ptr<RenderLoop> weakLoop;
        std::weak_ptr<SubmitGate> hostGate;
        std::shared_ptr<UploadSync> inFlightSelf;
    };
    auto sync = std::make_shared<UploadSync>();
    sync->keepTex = std::move(texHandle);
    sync->keepReservation = std::move(reservation);
    sync->keepPixels = std::move(pixels);
    sync->weakLoop = loop;
    if (!loop && hostGate) { sync->hostGate = hostGate; }

    auto submitUnit = [device = m_impl->device, queue = m_impl->queue, width, height, sync]() {
        WGPUTexture rawTex = nullptr;
        std::shared_ptr<std::vector<std::uint8_t>> keepPx;
        {
            const std::lock_guard lock(sync->mutex);
            if (sync->cancelled) {
                sync->ran = false;
                sync->done = true;
            } else {
                sync->started = true;
                sync->inFlightSelf = sync;
                rawTex = static_cast<WGPUTexture>(sync->keepTex.get());
                keepPx = sync->keepPixels;
            }
        }
        if (!rawTex) {
            if (auto ll = sync->weakLoop.lock()) {
                ll->submitGate().batchDone();
            } else if (auto hg = sync->hostGate.lock()) {
                hg->batchDone();
            }
            sync->cv.notify_all();
            return;
        }
        WGPUTexelCopyTextureInfo dst = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
        dst.texture = rawTex;
        WGPUTexelCopyBufferLayout lay = WGPU_TEXEL_COPY_BUFFER_LAYOUT_INIT;
        lay.bytesPerRow = width * 4;
        lay.rowsPerImage = height;
        WGPUExtent3D ext{width, height, 1};
        wgpuQueueWriteTexture(queue, &dst, keepPx->data(), keepPx->size(), &lay, &ext);
        WGPUCommandEncoderDescriptor ced = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
        Encoder enc(wgpuDeviceCreateCommandEncoder(device, &ced));
        WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
        Commands cmd(enc ? wgpuCommandEncoderFinish(enc.get(), &cbd) : nullptr);
        if (cmd) {
            const auto rawCmd = cmd.get();
            wgpuQueueSubmit(queue, 1, &rawCmd);
        }
        WGPUQueueWorkDoneCallbackInfo cb{
            nullptr,
            WGPUCallbackMode_AllowProcessEvents,
            [](WGPUQueueWorkDoneStatus status, WGPUStringView, void* ud1, void*) {
                std::shared_ptr<UploadSync> self;
                std::weak_ptr<RenderLoop> weakLoop;
                std::weak_ptr<SubmitGate> weakHostGate;
                try {
                    auto* raw = static_cast<UploadSync*>(ud1);
                    if (!raw) { return; }
                    {
                        const std::lock_guard lock(raw->mutex);
                        self = std::move(raw->inFlightSelf);
                        weakLoop = raw->weakLoop;
                        weakHostGate = raw->hostGate;
                        raw->ran = (status == WGPUQueueWorkDoneStatus_Success) && !raw->cancelled;
                        raw->done = true;
                    }
                    if (auto ll = weakLoop.lock()) {
                        ll->submitGate().batchDone();
                    } else if (auto hg = weakHostGate.lock()) {
                        hg->batchDone();
                    }
                    raw->cv.notify_all();
                } catch (...) {
                    // C callback boundary: keep any exception from crossing into wgpu-native.
                    self.reset();
                }
            },
            sync.get(),
            nullptr,
        };
        wgpuQueueOnSubmittedWorkDone(queue, cb);
    };

    const bool hasExternalPoll = m_impl->externalPoller.load(std::memory_order_acquire);
    if (loop) {
        if (!loop->submitGate().submitBatch(std::move(submitUnit))) {
            if (error) { *error = "SubmitGate rejected texture upload for slot " + slotId; }
            return false;
        }
    } else if (hostGate) {
        if (!hostGate->submitBatch(std::move(submitUnit))) {
            if (error) { *error = "Host SubmitGate rejected texture upload for slot " + slotId; }
            return false;
        }
    } else {
        submitUnit();
    }

    bool uploadRan = false;
    std::shared_ptr<void> finishedTex;
    TextureBudgetReservation finishedReservation;
    {
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        std::unique_lock lock(sync->mutex);
        if (loop) {
            sync->cv.wait_for(lock, std::chrono::seconds(5), [&] { return sync->done; });
        } else {
            while (!sync->done && std::chrono::steady_clock::now() < deadline) {
                if (!hasExternalPoll) {
                    lock.unlock();
                    wgpuDevicePoll(m_impl->device, false, nullptr);
                    wgpuInstanceProcessEvents(m_impl->instance);
                    lock.lock();
                    if (!sync->done) { sync->cv.wait_for(lock, std::chrono::milliseconds(1), [&] { return sync->done; }); }
                } else {
                    sync->cv.wait_for(lock, std::chrono::milliseconds(5), [&] { return sync->done; });
                }
            }
        }
        if (!sync->done) {
            sync->cancelled = true;
            if (error) { *error = "Timed out waiting for GPU texture upload for slot " + slotId; }
            return false;
        }
        uploadRan = sync->ran;
        if (uploadRan) {
            finishedTex = std::move(sync->keepTex);
            finishedReservation = std::move(sync->keepReservation);
        }
    }

    if (!uploadRan) {
        if (error) { *error = "Failed waiting for GPU texture upload for slot " + slotId; }
        return false;
    }

    LiveGpuTextureHandle handle;
    handle.texture = std::move(finishedTex);
    handle.width = width;
    handle.height = height;
    handle.format = static_cast<std::uint32_t>(WGPUTextureFormat_RGBA8Unorm);
    handle.bytes = bytes;
    handle.straightAlpha = false;
    auto val = m_impl->makeTextureSlotValue(slotId, std::move(handle), error, &finishedReservation);
    if (!val) { return false; }
    const auto version = val->version;
    (void)m_impl->domain.publishSlot(idx, std::move(val));
    ++m_impl->nextSlotVersion;
    if (outVersion) { *outVersion = version; }
    return true;
}

std::size_t LiveRenderSession::drainRetired() {
    const auto drained = m_impl->domain.drain();
    std::vector<std::uint64_t> reclaimed;
    m_impl->renderStates.collect(&reclaimed);
    for (std::uint64_t id : reclaimed) { m_impl->persistentTextures.erase(id); }
    return drained;
}

void LiveRenderSession::reclaimAll() {
    m_impl->domain.reclaim();
    m_impl->renderStates.collect();
    m_impl->persistentTextures.clear();
}

bool LiveRenderSession::renderFrame(void* /*rawDevice*/,
                                    void* rawQueue,
                                    void* rawTargetView,
                                    std::uint32_t surfaceFormat,
                                    const RenderFrameContext& frame) noexcept {
    auto& impl = *m_impl;
    auto* targetView = static_cast<WGPUTextureView>(rawTargetView);
    auto* queue = static_cast<WGPUQueue>(rawQueue);
    if (!targetView || !queue) { return false; }

    // 1. Compute audio-synced RenderClockView and take any staged plan + slot updates.
    RenderClockView clockView{0, 0, false};
    if (impl.clockViewFn) {
        try {
            clockView = impl.clockViewFn(frame.presentationSeconds);
        } catch (...) {
            clockView = {0, 0, false};
        }
    }
    AppliedPlans appliedPlans{};
    (void)impl.audioApplied.tryLoadPlans(appliedPlans);
    const auto swapClock = stagedSwapClock(appliedPlans, clockView);
    if (impl.domain.takePendingStaged(swapClock)) {
        ++impl.renderLocalStats.planSwaps;
    }
    impl.renderLocalStats.deferredTakes = impl.domain.deferredTakes();

    auto* plan = impl.domain.plan();
    if (!plan || !plan->schedule) {
        // No render plan yet (or audio-only graph): clear target cleanly.
        WGPUCommandEncoderDescriptor ed = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
        Encoder enc(wgpuDeviceCreateCommandEncoder(impl.device, &ed));
        if (!enc) { return false; }
        WGPURenderPassColorAttachment ca = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
        ca.view = targetView;
        ca.loadOp = WGPULoadOp_Clear;
        ca.storeOp = WGPUStoreOp_Store;
        ca.clearValue = {0.0, 0.0, 0.0, 1.0};
        WGPURenderPassDescriptor rpd = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
        rpd.colorAttachmentCount = 1;
        rpd.colorAttachments = &ca;
        RenderPass pass(wgpuCommandEncoderBeginRenderPass(enc.get(), &rpd));
        wgpuRenderPassEncoderEnd(pass.get());
        WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
        Commands cmd(wgpuCommandEncoderFinish(enc.get(), &cbd));
        if (!cmd) { return false; }
        const auto rawCmd = cmd.get();
        wgpuQueueSubmit(queue, 1, &rawCmd);
        ++impl.renderLocalStats.framesDrawn;
        if (plan) { impl.renderLocalStats.activeRevision = plan->revision; }
        impl.renderLocalStats.sessionTextureBytes = impl.textureAccount->used();
        impl.statsLock.store(impl.renderLocalStats);
        impl.pendingSync.store(impl.domain.stagedPlans() > 0 || impl.domain.hasPendingPlan(),
                               std::memory_order_release);
        return true;
    }

    // 2. Apply render-side param table values (immediate & audio-applied synced) to ControlExecutor.
    (void)impl.paramApplier.beginFrame(plan->paramReads, clockView);
    impl.renderLocalStats.paramReadFailures = impl.paramApplier.failedReads();
    for (const auto& cb : plan->constantBindings) {
        const auto& pv = impl.paramApplier.value(cb.slot);
        if (pv.revision != 0 && pv.width == cb.width) {
            ControlValue cv;
            cv.lanes = pv.lanes;
            cv.width = pv.width;
            (void)plan->control->setConstant(cb.controlReg, cv);
        }
    }

    // 3. Tick render control executor with the frame's visual clock and revision-matched SignalHistory.
    const double clampedStreamSeconds = std::max(0.0, frame.streamSeconds);
    if (impl.hasLastClock &&
        (clockView.clockGeneration != impl.lastClockGeneration || clampedStreamSeconds + 1e-6 < impl.lastStreamSeconds)) {
        plan->control->reposition(clampedStreamSeconds);
    }
    impl.lastClockGeneration = clockView.clockGeneration;
    impl.lastStreamSeconds = clampedStreamSeconds;
    impl.hasLastClock = true;
    const TickContext tickCtx{
        clampedStreamSeconds,
        clampedStreamSeconds * 2.0,
        std::max(0.0, frame.dtSeconds),
        2.0,
        ++impl.frameCounter,
        plan->width,
        plan->height,
    };
    (void)plan->control->tick(tickCtx, plan->signals.get(), /*recordSignalStats=*/true, /*autoCommitSignals=*/false);

    // 4. Detect newly arrived texture slots into preallocated scratch sized from
    //    maxSlots (A17/S17). Candidate versions are passed to schedule->beginFrame
    //    and committed to plan->slotVersions ONLY after wgpuQueueSubmit succeeds!
    const std::size_t slotCount = std::min(plan->domainSlotIndices.size(), impl.scratchCandidateVersions.size());
    std::size_t blitCount = 0;
    for (std::size_t i = 0; i < slotCount; ++i) {
        impl.scratchCandidateVersions[i] = plan->slotVersions[i];
        const auto domIdx = plan->domainSlotIndices[i];
        if (domIdx >= impl.domain.maxSlots()) { continue; }
        const auto* ref = impl.domain.slot(domIdx);
        if (!ref || ref->value().version == plan->slotVersions[i]) { continue; }
        impl.scratchCandidateVersions[i] = ref->value().version;
        if (ref->value().payload && blitCount < impl.scratchBlits.size()) {
            impl.scratchBlits[blitCount++] = {
                i, ref->value().version, static_cast<const GpuSlotPayload*>(ref->value().payload.get())};
        }
    }

    // 5. Schedule dirty passes. Always present onto the newly acquired swapchain/target view.
    const bool wantCapture =
        impl.capture->state.load(std::memory_order_acquire) == 1 && plan->captureTextureView && plan->captureStaging;
    const RenderFrameInput frameInput{
        plan->control->registers(),
        std::span<const std::uint64_t>(impl.scratchCandidateVersions.data(), slotCount),
        frame.running,
        true, // Always re-present into the freshly acquired targetView.
    };
    const auto framePlan = plan->schedule->beginFrame(frameInput);
    if (!framePlan.accepted || !framePlan.present) { return false; }

    const auto reject = [&]() noexcept {
        plan->schedule->completeFrame(false);
        return false;
    };

    // Pack uniforms for dirty passes.
    for (const auto& command : framePlan.commands) {
        auto& pass = plan->passes[command.pass];
        for (unsigned i = 0; i < pass.fields.size(); ++i) {
            const auto& field = pass.fields[i];
            const auto& value = command.uniforms[i];
            if (value.width != field.width) { return reject(); }
            for (unsigned lane = 0; lane < field.width; ++lane) {
                const double number = value.lanes[lane];
                auto* out = plan->uniformBytes.data() + pass.offset + field.offset + static_cast<std::size_t>(lane) * 4;
                if (field.type == 0) {
                    if (std::abs(number) > std::numeric_limits<float>::max()) { return reject(); }
                    const float packed = static_cast<float>(number);
                    std::memcpy(out, &packed, 4);
                } else {
                    double modulo = std::fmod(std::trunc(number), 4294967296.0);
                    if (modulo < 0) { modulo += 4294967296.0; }
                    const auto packed = static_cast<std::uint32_t>(modulo);
                    std::memcpy(out, &packed, 4);
                }
            }
        }
    }

    // 6. Encode slot blits, dirty shader passes, present pass, and optional test capture.
    WGPUCommandEncoderDescriptor ed = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
    Encoder encoder(wgpuDeviceCreateCommandEncoder(impl.device, &ed));
    if (!encoder) { return reject(); }

    for (std::size_t b = 0; b < blitCount; ++b) {
        const auto slotIdx = impl.scratchBlits[b].scheduleSlot;
        const auto* payload = impl.scratchBlits[b].payload;
        if (!payload || !payload->blitBindGroup) { continue; }
        const auto& slotSpec = plan->schedule->slots()[slotIdx].texture;
        auto* blitPipe = impl.slotBlitPipeline(slotSpec.format, payload->handle.straightAlpha);
        if (blitPipe) {
            encodeRenderPass(encoder.get(), blitPipe, payload->blitBindGroup.get(), plan->rawViews[slotIdx]);
        }
    }

    for (const auto& command : framePlan.commands) {
        auto& pass = plan->passes[command.pass];
        const auto variant = std::lower_bound(
            pass.variants.begin(), pass.variants.end(), command,
            [](const PassVariant& cached, const RenderCommand& requested) {
                for (unsigned i = 0; i < requested.inputs.size(); ++i) {
                    if (cached.textures[i] != requested.inputs[i]) { return cached.textures[i] < requested.inputs[i]; }
                }
                return cached.textures.back() < requested.output;
            });
        if (variant == pass.variants.end() || variant->textures.back() != command.output ||
            !std::equal(command.inputs.begin(), command.inputs.end(), variant->textures.begin())) {
            return reject();
        }
        const auto offset = static_cast<std::uint32_t>(pass.offset);
        if (pass.render) {
            encodeRenderPass(encoder.get(), pass.render.get(), variant->group.get(), plan->rawViews[command.output],
                             pass.size ? &offset : nullptr);
        } else {
            WGPUComputePassDescriptor pd = WGPU_COMPUTE_PASS_DESCRIPTOR_INIT;
            ComputePass encoded(wgpuCommandEncoderBeginComputePass(encoder.get(), &pd));
            wgpuComputePassEncoderSetPipeline(encoded.get(), pass.compute.get());
            wgpuComputePassEncoderSetBindGroup(encoded.get(), 0, variant->group.get(), pass.size ? 1 : 0,
                                               pass.size ? &offset : nullptr);
            wgpuComputePassEncoderDispatchWorkgroups(encoded.get(), 1 + (pass.output.width - 1) / pass.workgroup[0],
                                                     1 + (pass.output.height - 1) / pass.workgroup[1], 1);
            wgpuComputePassEncoderEnd(encoded.get());
        }
    }

    // A18/S14: resolve surfaceFormat == 0 via the named WebGPU constant.
    const WGPUTextureFormat resolvedFormat =
        surfaceFormat != 0 ? static_cast<WGPUTextureFormat>(surfaceFormat) : WGPUTextureFormat_RGBA8Unorm;
    auto* presentPipe = plan->presentPipelineFor(resolvedFormat);
    if (!presentPipe || framePlan.source >= plan->presentGroups.size()) { return reject(); }
    encodeRenderPass(encoder.get(), presentPipe, plan->presentGroups[framePlan.source].get(), targetView);

    WGPUBuffer captureBufRef = nullptr;
    if (wantCapture) {
        auto* rgbaPipe = plan->presentPipelineFor(WGPUTextureFormat_RGBA8Unorm);
        unsigned expectedState = 1;
        if (rgbaPipe && impl.capture->state.compare_exchange_strong(expectedState, 2, std::memory_order_acq_rel)) {
            encodeRenderPass(encoder.get(), rgbaPipe, plan->presentGroups[framePlan.source].get(),
                             plan->captureTextureView.get());
            WGPUTexelCopyTextureInfo src = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
            src.texture = plan->captureTexture.get();
            WGPUTexelCopyBufferInfo dst = WGPU_TEXEL_COPY_BUFFER_INFO_INIT;
            dst.buffer = plan->captureStaging.get();
            dst.layout.bytesPerRow = plan->captureRowStride;
            dst.layout.rowsPerImage = plan->height;
            WGPUExtent3D ext{plan->width, plan->height, 1};
            wgpuCommandEncoderCopyTextureToBuffer(encoder.get(), &src, &dst, &ext);
            // Retain a ref until the async map callback finishes so a plan
            // swap retiring this RenderPlanInstance cannot free staging early.
            wgpuBufferAddRef(plan->captureStaging.get());
            captureBufRef = plan->captureStaging.get();
        }
    }

    const auto failCapture = [&]() noexcept {
        if (!captureBufRef) { return; }
        WGPUBuffer toRelease = captureBufRef;
        captureBufRef = nullptr;
        std::shared_ptr<CaptureState> dropSelf;
        try {
            std::lock_guard lock(impl.capture->mutex);
            if (impl.capture->inFlightStaging == toRelease) {
                impl.capture->inFlightStaging = nullptr;
            }
            dropSelf = std::move(impl.capture->inFlightSelf);
            impl.capture->state.store(4, std::memory_order_release);
            impl.capture->cv.notify_all();
        } catch (...) {
            impl.capture->state.store(4, std::memory_order_release);
            impl.capture->cv.notify_all();
        }
        wgpuBufferRelease(toRelease);
    };

    WGPUCommandBufferDescriptor cd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
    Commands commands(wgpuCommandEncoderFinish(encoder.get(), &cd));
    if (!commands) {
        failCapture();
        return reject();
    }
    if (!framePlan.commands.empty() && !plan->uniformBytes.empty()) {
        wgpuQueueWriteBuffer(queue, plan->uniforms.get(), 0, plan->uniformBytes.data(), plan->uniformBytes.size());
    }
    const auto rawCmd = commands.get();
    wgpuQueueSubmit(queue, 1, &rawCmd);

    // Commit slot versions only AFTER wgpuQueueSubmit succeeds (A17/S17).
    for (std::size_t i = 0; i < slotCount; ++i) {
        plan->slotVersions[i] = impl.scratchCandidateVersions[i];
    }
    impl.renderLocalStats.slotUpdatesApplied += blitCount;

    if (captureBufRef) {
        bool armed = false;
        try {
            std::lock_guard lock(impl.capture->mutex);
            impl.capture->width = plan->width;
            impl.capture->height = plan->height;
            impl.capture->rowStride = plan->captureRowStride;
            // A25: preallocate capture buffer BEFORE wgpuBufferMapAsync so the
            // WebGPU C callback never allocates or throws across FFI.
            impl.capture->rgba.resize(static_cast<std::size_t>(plan->width) * plan->height * 4);
            impl.capture->inFlightStaging = captureBufRef;
            impl.capture->inFlightSelf = impl.capture;
            armed = true;
        } catch (...) {
            failCapture();
        }
        if (armed) {
            WGPUBufferMapCallbackInfo cb = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
            cb.mode = WGPUCallbackMode_AllowProcessEvents;
            cb.userdata1 = impl.capture.get();
            cb.callback = [](WGPUMapAsyncStatus status, WGPUStringView, void* user, void*) {
                struct MappedBufferGuard {
                    WGPUBuffer buf = nullptr;
                    bool mapped = false;
                    MappedBufferGuard() = default;
                    MappedBufferGuard(const MappedBufferGuard&) = delete;
                    MappedBufferGuard& operator=(const MappedBufferGuard&) = delete;
                    MappedBufferGuard(MappedBufferGuard&&) = delete;
                    MappedBufferGuard& operator=(MappedBufferGuard&&) = delete;
                    ~MappedBufferGuard() {
                        if (buf) {
                            if (mapped) { wgpuBufferUnmap(buf); }
                            wgpuBufferRelease(buf);
                        }
                    }
                };
                std::shared_ptr<CaptureState> self;
                MappedBufferGuard guard;
                try {
                    auto* rawState = static_cast<CaptureState*>(user);
                    if (!rawState) { return; }
                    std::uint32_t w = 0;
                    std::uint32_t h = 0;
                    std::uint32_t stride = 0;
                    {
                        std::lock_guard lock(rawState->mutex);
                        self = std::move(rawState->inFlightSelf);
                        guard.buf = std::exchange(rawState->inFlightStaging, nullptr);
                        w = rawState->width;
                        h = rawState->height;
                        stride = rawState->rowStride;
                    }
                    if (!self) { return; }
                    auto& st = *self;
                    bool copied = false;
                    if (status == WGPUMapAsyncStatus_Success && guard.buf) {
                        guard.mapped = true;
                        const std::size_t mappedSize = static_cast<std::size_t>(stride) * h;
                        const std::size_t expectedBytes = static_cast<std::size_t>(w) * h * 4;
                        const auto* mapped =
                            static_cast<const std::uint8_t*>(wgpuBufferGetConstMappedRange(guard.buf, 0, mappedSize));
                        if (mapped) {
                            std::lock_guard lock(st.mutex);
                            if (st.rgba.size() >= expectedBytes) {
                                for (std::uint32_t row = 0; row < h; ++row) {
                                    std::memcpy(st.rgba.data() + static_cast<std::size_t>(row) * w * 4,
                                                mapped + static_cast<std::size_t>(row) * stride,
                                                static_cast<std::size_t>(w) * 4);
                                }
                                copied = true;
                            }
                        }
                    }
                    // Release mapped buffer before notifying waiter.
                    if (guard.buf) {
                        if (guard.mapped) {
                            wgpuBufferUnmap(guard.buf);
                            guard.mapped = false;
                        }
                        wgpuBufferRelease(guard.buf);
                        guard.buf = nullptr;
                    }
                    {
                        std::lock_guard lock(st.mutex);
                        st.state.store(copied ? 3 : 4, std::memory_order_release);
                    }
                    st.cv.notify_all();
                } catch (...) {
                    if (self) {
                        self->state.store(4, std::memory_order_release);
                        self->cv.notify_all();
                    }
                }
            };
            wgpuBufferMapAsync(captureBufRef, WGPUMapMode_Read, 0,
                               static_cast<std::size_t>(plan->captureRowStride) * plan->height, cb);
        }
    }

    plan->schedule->completeFrame(true);
    plan->control->commitSignalReads();
    impl.renderLocalStats.activeRevision = plan->revision;
    ++impl.renderLocalStats.framesDrawn;
    impl.renderLocalStats.linkedRetainedOutputs = impl.linkedRetained.load(std::memory_order_relaxed);
    impl.renderLocalStats.sessionTextureBytes = impl.textureAccount->used();
    impl.renderLocalStats.hasVolatilePass = plan->hasVolatilePass;
    impl.statsLock.store(impl.renderLocalStats);
    impl.pendingSync.store(impl.domain.stagedPlans() > 0 || impl.domain.hasPendingPlan() ||
                               impl.paramApplier.hasPendingSynced(),
                           std::memory_order_release);
    return true;
}

LiveRenderStats LiveRenderSession::stats() const noexcept {
    auto s = m_impl->statsLock.load();
    s.sessionTextureBytes = m_impl->textureAccount->used();
    s.linkedRetainedOutputs = m_impl->linkedRetained.load(std::memory_order_relaxed);
    return s;
}

std::uint64_t LiveRenderSession::sessionTextureBytes() const noexcept {
    return m_impl->textureAccount->used();
}

bool LiveRenderSession::hasVolatilePass() const noexcept {
    return m_impl->hasVolatile.load(std::memory_order_acquire);
}

bool LiveRenderSession::hasPendingSync() const noexcept {
    return m_impl->pendingSync.load(std::memory_order_acquire) || m_impl->domain.hasPendingPlan();
}

bool LiveRenderSession::readLastFrameRgba(std::vector<std::uint8_t>& outRgba,
                                          std::uint32_t& outWidth,
                                          std::uint32_t& outHeight,
                                          std::chrono::milliseconds timeout,
                                          std::function<void()> wakeRender) const {
    auto& st = *m_impl->capture;
    {
        std::lock_guard lock(st.mutex);
        const auto cur = st.state.load(std::memory_order_acquire);
        if (cur == 1 || cur == 2) { return false; }
        st.state.store(1, std::memory_order_release);
    }
    if (wakeRender) { wakeRender(); }
    std::unique_lock lock(st.mutex);
    const bool finished = st.cv.wait_for(lock, timeout, [&] {
        const auto s = st.state.load(std::memory_order_acquire);
        return s == 3 || s == 4;
    });
    const auto finalState = st.state.load(std::memory_order_acquire);
    if (finished && finalState == 3) {
        outRgba = st.rgba;
        outWidth = st.width;
        outHeight = st.height;
        st.state.store(0, std::memory_order_release);
        return true;
    }
    if (finalState == 1 || finalState == 4) { st.state.store(0, std::memory_order_release); }
    return false;
}

} // namespace nt::realtime
