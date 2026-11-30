// WP14 real-GPU headless checks: WgpuSurfacePresenter validation and
// WgpuHeadlessBackend + RenderLoop + SubmitGate under real compute batch
// contention (no visible window opened).
#include "nodetool/realtime/render_loop.h"
#include "nodetool/realtime/wgpu_surface_presenter.h"

#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

#include <atomic>
#include <chrono>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace {
using namespace nt::realtime;

void require(bool condition, const std::string& message) {
    if (!condition) { throw std::runtime_error(message); }
}

template <typename T, void (*ReleaseFn)(T)>
class Handle {
public:
    Handle() = default;
    explicit Handle(T value) noexcept : m_value(value) {}
    ~Handle() { reset(); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    Handle(Handle&& other) noexcept : m_value(other.m_value) { other.m_value = nullptr; }
    Handle& operator=(Handle&& other) noexcept {
        if (this != &other) {
            reset();
            m_value = other.m_value;
            other.m_value = nullptr;
        }
        return *this;
    }
    T get() const noexcept { return m_value; }
    explicit operator bool() const noexcept { return m_value != nullptr; }
    void reset(T value = nullptr) noexcept {
        if (m_value) { ReleaseFn(m_value); }
        m_value = value;
    }

private:
    T m_value = nullptr;
};

struct TestGpu {
    // Declared first, so it outlives the device's lost callback.
    std::shared_ptr<DeviceLostSignal> lost = std::make_shared<DeviceLostSignal>();
    Handle<WGPUInstance, wgpuInstanceRelease> instance;
    Handle<WGPUAdapter, wgpuAdapterRelease> adapter;
    Handle<WGPUDevice, wgpuDeviceRelease> device;
    Handle<WGPUQueue, wgpuQueueRelease> queue;
    std::string adapterName;

    WgpuSharedDeviceContext context() const {
        return {instance.get(), adapter.get(), device.get(), queue.get(), DeviceLostSignal::reasonSource(lost)};
    }
};

TestGpu createDevice() {
    TestGpu gpu;
    WGPUInstanceDescriptor desc = WGPU_INSTANCE_DESCRIPTOR_INIT;
    gpu.instance.reset(wgpuCreateInstance(&desc));
    require(static_cast<bool>(gpu.instance), "wgpuCreateInstance failed");

    struct AdapterWait {
        bool done = false;
        WGPUAdapter adapter = nullptr;
    } adapterWait;
    WGPURequestAdapterOptions opts = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    WGPURequestAdapterCallbackInfo adapterCb{
        nullptr,
        WGPUCallbackMode_AllowProcessEvents,
        [](WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView, void* ud, void*) {
            auto* w = static_cast<AdapterWait*>(ud);
            w->done = true;
            if (status == WGPURequestAdapterStatus_Success) { w->adapter = adapter; }
        },
        &adapterWait,
        nullptr,
    };
    wgpuInstanceRequestAdapter(gpu.instance.get(), &opts, adapterCb);
    while (!adapterWait.done) { wgpuInstanceProcessEvents(gpu.instance.get()); }
    require(adapterWait.adapter != nullptr, "No WebGPU adapter available");
    gpu.adapter.reset(adapterWait.adapter);

    WGPUAdapterInfo info{}; // NOLINT(bugprone-invalid-enum-default-initialization): filled by wgpuAdapterGetInfo
    wgpuAdapterGetInfo(gpu.adapter.get(), &info);
    if (info.device.data && info.device.length > 0) {
        gpu.adapterName.assign(info.device.data, info.device.length);
    }
    wgpuAdapterInfoFreeMembers(info);

    struct DeviceWait {
        bool done = false;
        WGPUDevice device = nullptr;
    } deviceWait;
    // NOLINTNEXTLINE(clang-analyzer-optin.core.EnumCastOutOfRange): upstream webgpu.h macro
    WGPUDeviceDescriptor devDesc = WGPU_DEVICE_DESCRIPTOR_INIT;
    devDesc.label = {"wp14-headless-test", WGPU_STRLEN};
    DeviceLostSignal::attach(&devDesc, *gpu.lost);
    WGPURequestDeviceCallbackInfo devCb{
        nullptr,
        WGPUCallbackMode_AllowProcessEvents,
        [](WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView, void* ud, void*) {
            auto* w = static_cast<DeviceWait*>(ud);
            w->done = true;
            if (status == WGPURequestDeviceStatus_Success) { w->device = device; }
        },
        &deviceWait,
        nullptr,
    };
    wgpuAdapterRequestDevice(gpu.adapter.get(), &devDesc, devCb);
    while (!deviceWait.done) { wgpuInstanceProcessEvents(gpu.instance.get()); }
    require(deviceWait.device != nullptr, "wgpuAdapterRequestDevice failed");
    gpu.device.reset(deviceWait.device);
    gpu.queue.reset(wgpuDeviceGetQueue(gpu.device.get()));
    require(static_cast<bool>(gpu.queue), "wgpuDeviceGetQueue failed");
    return gpu;
}

void presenterValidationRejectsInvalidInputs(const TestGpu& gpu) {
    std::string err;
    WgpuSharedDeviceContext emptyCtx;
    int dummy = 1;
    require(WgpuSurfacePresenter::open(emptyCtx, SurfaceDescriptor::metal(&dummy, 640, 360), {}, &err) == nullptr,
            "open should reject invalid shared device context");
    require(!err.empty(), "expected diagnostic on invalid context");

    err.clear();
    require(WgpuSurfacePresenter::open(gpu.context(), SurfaceDescriptor{}, {}, &err) == nullptr,
            "open should reject SurfaceKind::None");
    require(!err.empty(), "expected diagnostic on SurfaceKind::None");

    err.clear();
    require(WgpuSurfacePresenter::open(gpu.context(), SurfaceDescriptor::metal(nullptr, 640, 360), {}, &err) == nullptr,
            "open should reject null Metal layer");

    err.clear();
    require(WgpuHeadlessBackend::open(emptyCtx, 320, 180, 1.0 / 60.0, {}, &err) == nullptr,
            "headless open should reject invalid context");
    err.clear();
    require(WgpuHeadlessBackend::open(gpu.context(), 0, 180, 1.0 / 60.0, {}, &err) == nullptr,
            "headless open should reject zero width");
}

void headlessGpuLoopWithComputeBatchContention(const TestGpu& gpu) {
    // Real WGSL compute shader matching WP01's contention workload (~5-12 ms per
    // dispatch on integrated/desktop GPUs) to verify SubmitGate pacing under
    // RenderLoop + WgpuHeadlessBackend without opening any visible window.
    constexpr const char* kComputeWgsl = R"(
@group(0) @binding(0) var<storage, read_write> buf: array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    let idx = gid.x;
    if (idx >= arrayLength(&buf)) { return; }
    var v: u32 = buf[idx] ^ idx;
    for (var i: u32 = 0u; i < 6000u; i = i + 1u) {
        v = v * 1664525u + 1013904223u;
    }
    buf[idx] = v;
}
)";
    WGPUShaderSourceWGSL wgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl.code = {kComputeWgsl, WGPU_STRLEN};
    WGPUShaderModuleDescriptor smDesc = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    smDesc.nextInChain = &wgsl.chain;
    Handle<WGPUShaderModule, wgpuShaderModuleRelease> shader(wgpuDeviceCreateShaderModule(gpu.device.get(), &smDesc));
    require(static_cast<bool>(shader), "failed to compile WP14 compute shader");

    WGPUBindGroupLayoutEntry bglEntry = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
    bglEntry.binding = 0;
    bglEntry.visibility = WGPUShaderStage_Compute;
    bglEntry.buffer.type = WGPUBufferBindingType_Storage;
    WGPUBindGroupLayoutDescriptor bglDesc = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
    bglDesc.entryCount = 1;
    bglDesc.entries = &bglEntry;
    Handle<WGPUBindGroupLayout, wgpuBindGroupLayoutRelease> bgl(wgpuDeviceCreateBindGroupLayout(gpu.device.get(), &bglDesc));
    require(static_cast<bool>(bgl), "failed to create compute bind group layout");

    WGPUPipelineLayoutDescriptor plDesc = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    plDesc.bindGroupLayoutCount = 1;
    WGPUBindGroupLayout rawBgl = bgl.get();
    plDesc.bindGroupLayouts = &rawBgl;
    Handle<WGPUPipelineLayout, wgpuPipelineLayoutRelease> pl(wgpuDeviceCreatePipelineLayout(gpu.device.get(), &plDesc));
    require(static_cast<bool>(pl), "failed to create compute pipeline layout");

    WGPUComputePipelineDescriptor cpDesc = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    cpDesc.layout = pl.get();
    cpDesc.compute.module = shader.get();
    cpDesc.compute.entryPoint = {"main", WGPU_STRLEN};
    Handle<WGPUComputePipeline, wgpuComputePipelineRelease> pipeline(wgpuDeviceCreateComputePipeline(gpu.device.get(), &cpDesc));
    require(static_cast<bool>(pipeline), "failed to create compute pipeline");

    constexpr std::uint32_t kElements = 65536;
    WGPUBufferDescriptor bufDesc = WGPU_BUFFER_DESCRIPTOR_INIT;
    bufDesc.size = static_cast<std::uint64_t>(kElements) * sizeof(std::uint32_t);
    bufDesc.usage = WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst;
    Handle<WGPUBuffer, wgpuBufferRelease> storageBuf(wgpuDeviceCreateBuffer(gpu.device.get(), &bufDesc));
    require(static_cast<bool>(storageBuf), "failed to create compute buffer");

    WGPUBindGroupEntry bgEntry = WGPU_BIND_GROUP_ENTRY_INIT;
    bgEntry.binding = 0;
    bgEntry.buffer = storageBuf.get();
    bgEntry.size = bufDesc.size;
    WGPUBindGroupDescriptor bgDesc = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
    bgDesc.layout = bgl.get();
    bgDesc.entryCount = 1;
    bgDesc.entries = &bgEntry;
    Handle<WGPUBindGroup, wgpuBindGroupRelease> bindGroup(wgpuDeviceCreateBindGroup(gpu.device.get(), &bgDesc));
    require(static_cast<bool>(bindGroup), "failed to create compute bind group");

    std::string err;
    constexpr double kTargetPeriod = 1.0 / 120.0; // 120 Hz pacing matching WP01 Apple M4 Pro
    auto backend = WgpuHeadlessBackend::open(gpu.context(), 320, 180, kTargetPeriod, {}, &err);
    require(backend != nullptr, "WgpuHeadlessBackend::open failed: " + err);

    RenderLoopConfig cfg;
    cfg.modePeriodSeconds = kTargetPeriod;
    cfg.width = 320;
    cfg.height = 180;
    cfg.submitGateCapacity = 8;
    cfg.pollInterval = std::chrono::microseconds{250};

    auto loop = RenderLoop::open(std::move(backend), cfg, &err);
    require(loop != nullptr, "RenderLoop::open(WgpuHeadlessBackend) failed: " + err);

    // Run 24 real GPU compute batches concurrently with 120 Hz live frames.
    constexpr int kBatches = 24;
    std::atomic<int> completed{0};
    struct CallbackCtx {
        RenderLoop* loop = nullptr;
        std::atomic<int>* completed = nullptr;
    } cbCtx{loop.get(), &completed};

    WGPUDevice rawDev = gpu.device.get();
    WGPUQueue rawQueue = gpu.queue.get();
    WGPUComputePipeline rawPipe = pipeline.get();
    WGPUBindGroup rawBg = bindGroup.get();

    std::thread batchProducer([&] {
        for (int i = 0; i < kBatches; ++i) {
            if (i == 12) { loop->resizeSurface(640, 360); }
            const bool accepted = loop->submitBatch([rawDev, rawQueue, rawPipe, rawBg, &cbCtx] {
                WGPUCommandEncoderDescriptor ceDesc = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
                Handle<WGPUCommandEncoder, wgpuCommandEncoderRelease> enc(wgpuDeviceCreateCommandEncoder(rawDev, &ceDesc));
                WGPUComputePassDescriptor passDesc = WGPU_COMPUTE_PASS_DESCRIPTOR_INIT;
                Handle<WGPUComputePassEncoder, wgpuComputePassEncoderRelease> pass(
                    wgpuCommandEncoderBeginComputePass(enc.get(), &passDesc));
                wgpuComputePassEncoderSetPipeline(pass.get(), rawPipe);
                wgpuComputePassEncoderSetBindGroup(pass.get(), 0, rawBg, 0, nullptr);
                wgpuComputePassEncoderDispatchWorkgroups(pass.get(), kElements / 64u, 1u, 1u);
                wgpuComputePassEncoderEnd(pass.get());
                pass.reset();
                WGPUCommandBufferDescriptor cbDesc = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
                Handle<WGPUCommandBuffer, wgpuCommandBufferRelease> cmd(wgpuCommandEncoderFinish(enc.get(), &cbDesc));
                WGPUCommandBuffer rawCmd = cmd.get();
                wgpuQueueSubmit(rawQueue, 1, &rawCmd);
                WGPUQueueWorkDoneCallbackInfo doneCb{
                    nullptr,
                    WGPUCallbackMode_AllowProcessEvents,
                    [](WGPUQueueWorkDoneStatus, WGPUStringView, void* ud, void*) {
                        auto* ctx = static_cast<CallbackCtx*>(ud);
                        ctx->loop->batchDone();
                        ctx->completed->fetch_add(1, std::memory_order_release);
                    },
                    &cbCtx,
                    nullptr,
                };
                wgpuQueueOnSubmittedWorkDone(rawQueue, doneCb);
            });
            require(accepted, "submitBatch failed while headless RenderLoop active");
        }
    });
    batchProducer.join();

    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(60);
    while ((completed.load(std::memory_order_acquire) < kBatches || loop->stats().framesRendered < 60) &&
           std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds{5});
    }

    const auto s = loop->stats();
    loop->detachSurface();

    require(completed.load(std::memory_order_acquire) == kBatches,
            "not all real-GPU compute batches completed: " + std::to_string(completed.load()));
    require(s.framesRendered >= 60, "expected >= 60 headless frames, got " + std::to_string(s.framesRendered));
    require(s.maxBatchesAheadOfFrame == 1,
            "expected maxBatchesAheadOfFrame == 1, got " + std::to_string(s.maxBatchesAheadOfFrame));
    require(s.pollCycles > 0, "prepare/poll thread did not poll device");
    require(s.surfaceReconfigures >= 1, "resizeSurface did not reconfigure headless offscreen texture");
    require(!s.deviceLost, "unexpected device lost during headless GPU test");

    std::cout << std::fixed << std::setprecision(3)
              << "WP14 headless GPU check (" << (gpu.adapterName.empty() ? "unknown" : gpu.adapterName) << "): "
              << "frames=" << s.framesRendered
              << " mean_ms=" << static_cast<double>(s.frameIntervalMeanNs) / 1e6
              << " p999_ms=" << static_cast<double>(s.frameIntervalP999Ns) / 1e6
              << " max_ms=" << static_cast<double>(s.frameIntervalMaxNs) / 1e6
              << " batches=" << s.batchUnitsCompleted
              << " maxAhead=" << s.maxBatchesAheadOfFrame
              << " pollCycles=" << s.pollCycles
              << " reconfigs=" << s.surfaceReconfigures << '\n';
}

// Design 17: a loss the device owner records reaches the render loop through
// the shared context, and the loop stops and reports it. wgpu-native does not
// call the lost callback for wgpuDeviceDestroy, so the owner's record is
// marked directly, as its lost callback would.
void lostSharedDeviceStopsTheLoop(const TestGpu& gpu) {
    auto signal = std::make_shared<DeviceLostSignal>();
    auto context = gpu.context();
    context.lostReason = DeviceLostSignal::reasonSource(signal);
    std::string err;
    auto backend = WgpuHeadlessBackend::open(context, 64, 64, 1.0 / 120.0, {}, &err);
    require(backend != nullptr, "headless backend open failed: " + err);
    require(!backend->deviceLost() && backend->deviceLostReason().empty(), "a working device reported lost");
    std::atomic<int> lostCalls{0};
    RenderLoopConfig cfg;
    cfg.width = 64;
    cfg.height = 64;
    cfg.modePeriodSeconds = 1.0 / 120.0;
    cfg.onDeviceLost = [&lostCalls](const std::string&) { lostCalls.fetch_add(1); };
    auto loop = RenderLoop::open(std::move(backend), cfg, &err);
    require(loop != nullptr, "render loop open failed: " + err);
    const auto frameDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
    while (loop->stats().framesRendered < 3 && std::chrono::steady_clock::now() < frameDeadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    signal->mark("GPU device lost: test");
    signal->mark("a second mark keeps the first reason");
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
    while (!loop->stats().deviceLost && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    require(loop->stats().deviceLost && lostCalls.load() == 1, "the render loop did not see the lost device");
    require(loop->deviceLostReason() == "GPU device lost: test", "unexpected reason: " + loop->deviceLostReason());
    loop->detachSurface();
}

} // namespace

int main() {
    try {
        const TestGpu gpu = createDevice();
        presenterValidationRejectsInvalidInputs(gpu);
        headlessGpuLoopWithComputeBatchContention(gpu);
        lostSharedDeviceStopsTheLoop(gpu);
    } catch (const std::exception& error) {
        std::cerr << "FAIL: " << error.what() << '\n';
        return 1;
    }
    std::cout << "realtime wgpu surface presenter headless tests passed\n";
    return 0;
}
