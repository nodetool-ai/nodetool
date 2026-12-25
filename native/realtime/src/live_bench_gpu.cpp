#include "live_bench_gpu.h"
#include "nodetool/realtime/wgpu_surface_presenter.h"

#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

#include <chrono>
#include <cstdint>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>

namespace nt::realtime {
namespace {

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

constexpr const char* kHardwareComputeWgsl = R"(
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

constexpr const char* kSoftwareComputeWgsl = R"(
@group(0) @binding(0) var<storage, read_write> buf: array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    let idx = gid.x;
    if (idx >= arrayLength(&buf)) { return; }
    var v: u32 = buf[idx] ^ idx;
    for (var i: u32 = 0u; i < 64u; i = i + 1u) {
        v = v * 1664525u + 1013904223u;
    }
    buf[idx] = v;
}
)";

} // namespace

struct LiveBenchGpuRig::Storage {
    struct BatchCb {
        Storage* owner = nullptr;
        RenderLoop* loop = nullptr;
        std::shared_ptr<std::atomic<std::uint64_t>> completed;
    };

    // Declared before the device, so it outlives the device's lost callback.
    std::shared_ptr<DeviceLostSignal> lost = std::make_shared<DeviceLostSignal>();
    Handle<WGPUInstance, wgpuInstanceRelease> instance;
    Handle<WGPUAdapter, wgpuAdapterRelease> adapter;
    Handle<WGPUDevice, wgpuDeviceRelease> device;
    Handle<WGPUQueue, wgpuQueueRelease> queue;
    Handle<WGPUComputePipeline, wgpuComputePipelineRelease> pipeline;
    Handle<WGPUBuffer, wgpuBufferRelease> storageBuf;
    Handle<WGPUBindGroup, wgpuBindGroupRelease> bindGroup;
    std::uint32_t workgroups = 0;
    std::string adapterName;
    bool softwareAdapter = false;

    std::mutex cbMutex;
    std::unordered_map<std::uintptr_t, std::shared_ptr<BatchCb>> inFlight;

    WgpuSharedDeviceContext context() const {
        return {instance.get(), adapter.get(), device.get(), queue.get(), DeviceLostSignal::reasonSource(lost)};
    }
};

LiveBenchGpuRig::LiveBenchGpuRig(Key, std::unique_ptr<Storage> storage) : m_storage(std::move(storage)) {}

LiveBenchGpuRig::~LiveBenchGpuRig() {
    drain();
}

std::unique_ptr<LiveBenchGpuRig> LiveBenchGpuRig::open(std::string* error) {
    const auto fail = [error](const std::string& msg) {
        if (error) { *error = msg; }
        return std::unique_ptr<LiveBenchGpuRig>{};
    };

    auto st = std::make_unique<Storage>();
    WGPUInstanceDescriptor desc = WGPU_INSTANCE_DESCRIPTOR_INIT;
    st->instance.reset(wgpuCreateInstance(&desc));
    if (!st->instance) { return fail("wgpuCreateInstance failed"); }

    // Thread-safe (all mutable fields guarded by mutex): shared via
    // std::shared_ptr between the requesting thread and the async WebGPU
    // adapter callback so a timeout never causes a stack UAF or leaks the
    // returned handle when wgpuInstanceRelease cancels it (native rules 1, 9).
    struct AdapterWait {
        std::mutex mutex; // guards done, abandoned, adapter, and inFlightSelf
        bool done = false;
        bool abandoned = false;
        WGPUAdapter adapter = nullptr;
        std::shared_ptr<AdapterWait> inFlightSelf;
    };
    auto adapterWait = std::make_shared<AdapterWait>();
    adapterWait->inFlightSelf = adapterWait;
    WGPURequestAdapterOptions opts = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    WGPURequestAdapterCallbackInfo adapterCb{
        nullptr,
        WGPUCallbackMode_AllowProcessEvents,
        [](WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView, void* ud, void*) {
            std::shared_ptr<AdapterWait> self;
            auto* w = static_cast<AdapterWait*>(ud);
            if (!w) {
                if (adapter) { wgpuAdapterRelease(adapter); }
                return;
            }
            bool shouldRelease = false;
            {
                const std::lock_guard lock(w->mutex);
                self = std::move(w->inFlightSelf);
                w->done = true;
                if (status == WGPURequestAdapterStatus_Success && adapter) {
                    if (w->abandoned) {
                        shouldRelease = true;
                    } else {
                        w->adapter = adapter;
                    }
                } else if (adapter) {
                    shouldRelease = true;
                }
            }
            if (shouldRelease) { wgpuAdapterRelease(adapter); }
        },
        adapterWait.get(),
        nullptr,
    };
    wgpuInstanceRequestAdapter(st->instance.get(), &opts, adapterCb);
    {
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
        for (;;) {
            wgpuInstanceProcessEvents(st->instance.get());
            {
                const std::lock_guard lock(adapterWait->mutex);
                if (adapterWait->done) { break; }
            }
            if (std::chrono::steady_clock::now() >= deadline) {
                WGPUAdapter lateAdapter = nullptr;
                {
                    const std::lock_guard lock(adapterWait->mutex);
                    adapterWait->abandoned = true;
                    lateAdapter = std::exchange(adapterWait->adapter, nullptr);
                }
                if (lateAdapter) { wgpuAdapterRelease(lateAdapter); }
                return fail("Timed out waiting for WebGPU adapter");
            }
            std::this_thread::sleep_for(std::chrono::microseconds(100));
        }
    }
    WGPUAdapter acquiredAdapter = nullptr;
    {
        const std::lock_guard lock(adapterWait->mutex);
        acquiredAdapter = std::exchange(adapterWait->adapter, nullptr);
    }
    if (!acquiredAdapter) { return fail("No WebGPU adapter available"); }
    st->adapter.reset(acquiredAdapter);

    WGPUAdapterInfo info{}; // NOLINT(bugprone-invalid-enum-default-initialization): filled by wgpuAdapterGetInfo
    wgpuAdapterGetInfo(st->adapter.get(), &info);
    if (info.device.data && info.device.length > 0) {
        st->adapterName.assign(info.device.data, info.device.length);
    }
    st->softwareAdapter = (info.adapterType == WGPUAdapterType_CPU);
    wgpuAdapterInfoFreeMembers(info);

    // Thread-safe (all mutable fields guarded by mutex): shared via
    // std::shared_ptr between the requesting thread and the async WebGPU
    // device callback so a timeout never causes a stack UAF or leaks the
    // returned handle when wgpuInstanceRelease cancels it (native rules 1, 9).
    struct DeviceWait {
        std::mutex mutex; // guards done, abandoned, device, and inFlightSelf
        bool done = false;
        bool abandoned = false;
        WGPUDevice device = nullptr;
        std::shared_ptr<DeviceWait> inFlightSelf;
    };
    auto deviceWait = std::make_shared<DeviceWait>();
    deviceWait->inFlightSelf = deviceWait;
    // NOLINTNEXTLINE(clang-analyzer-optin.core.EnumCastOutOfRange): upstream webgpu.h macro
    WGPUDeviceDescriptor devDesc = WGPU_DEVICE_DESCRIPTOR_INIT;
    devDesc.label = {"nodetool-live-bench-gpu", WGPU_STRLEN};
    // Design 17: a lost device reaches the render loop through the context.
    DeviceLostSignal::attach(&devDesc, *st->lost);
    WGPURequestDeviceCallbackInfo devCb{
        nullptr,
        WGPUCallbackMode_AllowProcessEvents,
        [](WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView, void* ud, void*) {
            std::shared_ptr<DeviceWait> self;
            auto* w = static_cast<DeviceWait*>(ud);
            if (!w) {
                if (device) { wgpuDeviceRelease(device); }
                return;
            }
            bool shouldRelease = false;
            {
                const std::lock_guard lock(w->mutex);
                self = std::move(w->inFlightSelf);
                w->done = true;
                if (status == WGPURequestDeviceStatus_Success && device) {
                    if (w->abandoned) {
                        shouldRelease = true;
                    } else {
                        w->device = device;
                    }
                } else if (device) {
                    shouldRelease = true;
                }
            }
            if (shouldRelease) { wgpuDeviceRelease(device); }
        },
        deviceWait.get(),
        nullptr,
    };
    wgpuAdapterRequestDevice(st->adapter.get(), &devDesc, devCb);
    {
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
        for (;;) {
            wgpuInstanceProcessEvents(st->instance.get());
            {
                const std::lock_guard lock(deviceWait->mutex);
                if (deviceWait->done) { break; }
            }
            if (std::chrono::steady_clock::now() >= deadline) {
                WGPUDevice lateDevice = nullptr;
                {
                    const std::lock_guard lock(deviceWait->mutex);
                    deviceWait->abandoned = true;
                    lateDevice = std::exchange(deviceWait->device, nullptr);
                }
                if (lateDevice) { wgpuDeviceRelease(lateDevice); }
                return fail("Timed out waiting for WebGPU device");
            }
            std::this_thread::sleep_for(std::chrono::microseconds(100));
        }
    }
    WGPUDevice acquiredDevice = nullptr;
    {
        const std::lock_guard lock(deviceWait->mutex);
        acquiredDevice = std::exchange(deviceWait->device, nullptr);
    }
    if (!acquiredDevice) { return fail("wgpuAdapterRequestDevice failed"); }
    st->device.reset(acquiredDevice);
    st->queue.reset(wgpuDeviceGetQueue(st->device.get()));
    if (!st->queue) { return fail("wgpuDeviceGetQueue failed"); }

    WGPUShaderSourceWGSL wgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl.code = {st->softwareAdapter ? kSoftwareComputeWgsl : kHardwareComputeWgsl, WGPU_STRLEN};
    WGPUShaderModuleDescriptor smDesc = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    smDesc.nextInChain = &wgsl.chain;
    Handle<WGPUShaderModule, wgpuShaderModuleRelease> shader(wgpuDeviceCreateShaderModule(st->device.get(), &smDesc));
    if (!shader) { return fail("Failed to compile live bench compute shader"); }

    WGPUBindGroupLayoutEntry bglEntry = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
    bglEntry.binding = 0;
    bglEntry.visibility = WGPUShaderStage_Compute;
    bglEntry.buffer.type = WGPUBufferBindingType_Storage;
    WGPUBindGroupLayoutDescriptor bglDesc = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
    bglDesc.entryCount = 1;
    bglDesc.entries = &bglEntry;
    Handle<WGPUBindGroupLayout, wgpuBindGroupLayoutRelease> bgl(wgpuDeviceCreateBindGroupLayout(st->device.get(), &bglDesc));
    if (!bgl) { return fail("Failed to create live bench bind group layout"); }

    WGPUPipelineLayoutDescriptor plDesc = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    plDesc.bindGroupLayoutCount = 1;
    WGPUBindGroupLayout rawBgl = bgl.get();
    plDesc.bindGroupLayouts = &rawBgl;
    Handle<WGPUPipelineLayout, wgpuPipelineLayoutRelease> pl(wgpuDeviceCreatePipelineLayout(st->device.get(), &plDesc));
    if (!pl) { return fail("Failed to create live bench pipeline layout"); }

    WGPUComputePipelineDescriptor cpDesc = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    cpDesc.layout = pl.get();
    cpDesc.compute.module = shader.get();
    cpDesc.compute.entryPoint = {"main", WGPU_STRLEN};
    st->pipeline.reset(wgpuDeviceCreateComputePipeline(st->device.get(), &cpDesc));
    if (!st->pipeline) { return fail("Failed to create live bench compute pipeline"); }

    const std::uint32_t elements = st->softwareAdapter ? 4096u : 65536u;
    st->workgroups = elements / 64u;
    WGPUBufferDescriptor bufDesc = WGPU_BUFFER_DESCRIPTOR_INIT;
    bufDesc.size = static_cast<std::uint64_t>(elements) * sizeof(std::uint32_t);
    bufDesc.usage = WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst;
    st->storageBuf.reset(wgpuDeviceCreateBuffer(st->device.get(), &bufDesc));
    if (!st->storageBuf) { return fail("Failed to create live bench compute buffer"); }

    WGPUBindGroupEntry bgEntry = WGPU_BIND_GROUP_ENTRY_INIT;
    bgEntry.binding = 0;
    bgEntry.buffer = st->storageBuf.get();
    bgEntry.size = bufDesc.size;
    WGPUBindGroupDescriptor bgDesc = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
    bgDesc.layout = bgl.get();
    bgDesc.entryCount = 1;
    bgDesc.entries = &bgEntry;
    st->bindGroup.reset(wgpuDeviceCreateBindGroup(st->device.get(), &bgDesc));
    if (!st->bindGroup) { return fail("Failed to create live bench compute bind group"); }

    return std::make_unique<LiveBenchGpuRig>(Key{}, std::move(st));
}

std::string LiveBenchGpuRig::adapterName() const {
    return m_storage ? m_storage->adapterName : std::string{};
}

bool LiveBenchGpuRig::isSoftwareAdapter() const noexcept {
    return m_storage && m_storage->softwareAdapter;
}

std::unique_ptr<RenderTargetBackend> LiveBenchGpuRig::createBackend(std::uint32_t width,
                                                                    std::uint32_t height,
                                                                    double pacedPeriodSeconds,
                                                                    std::string* error) {
    return WgpuHeadlessBackend::open(m_storage->context(), width, height, pacedPeriodSeconds, {}, error);
}

bool LiveBenchGpuRig::submitComputeBatch(RenderLoop& loop,
                                         const std::shared_ptr<std::atomic<std::uint64_t>>& completed) {
    Storage* st = m_storage.get();
    WGPUDevice rawDev = st->device.get();
    WGPUQueue rawQueue = st->queue.get();
    WGPUComputePipeline rawPipe = st->pipeline.get();
    WGPUBindGroup rawBg = st->bindGroup.get();
    const std::uint32_t workgroups = st->workgroups;

    // The callback record is allocated and registered here, on the batch
    // thread, so the unit the render thread runs allocates nothing of its own
    // (design 9.2, SubmitGate). The unit keeps the record alive until the
    // gate's collect destroys the unit.
    auto cb = std::make_shared<Storage::BatchCb>();
    cb->owner = st;
    cb->loop = &loop;
    cb->completed = completed;
    const auto key = reinterpret_cast<std::uintptr_t>(cb.get());
    {
        const std::lock_guard lk(st->cbMutex);
        st->inFlight.emplace(key, cb);
    }
    const bool queued = loop.submitBatch([st, rawDev, rawQueue, rawPipe, rawBg, workgroups, cb] {
        WGPUCommandEncoderDescriptor ceDesc = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
        Handle<WGPUCommandEncoder, wgpuCommandEncoderRelease> enc(wgpuDeviceCreateCommandEncoder(rawDev, &ceDesc));
        WGPUComputePassDescriptor passDesc = WGPU_COMPUTE_PASS_DESCRIPTOR_INIT;
        Handle<WGPUComputePassEncoder, wgpuComputePassEncoderRelease> pass(
            wgpuCommandEncoderBeginComputePass(enc.get(), &passDesc));
        wgpuComputePassEncoderSetPipeline(pass.get(), rawPipe);
        wgpuComputePassEncoderSetBindGroup(pass.get(), 0, rawBg, 0, nullptr);
        wgpuComputePassEncoderDispatchWorkgroups(pass.get(), workgroups, 1u, 1u);
        wgpuComputePassEncoderEnd(pass.get());
        pass.reset();
        WGPUCommandBufferDescriptor cbDesc = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
        Handle<WGPUCommandBuffer, wgpuCommandBufferRelease> cmd(wgpuCommandEncoderFinish(enc.get(), &cbDesc));
        WGPUCommandBuffer rawCmd = cmd.get();
        wgpuQueueSubmit(rawQueue, 1, &rawCmd);

        WGPUQueueWorkDoneCallbackInfo doneCb{
            nullptr,
            WGPUCallbackMode_AllowProcessEvents,
            [](WGPUQueueWorkDoneStatus, WGPUStringView, void* ud1, void* ud2) {
                auto* owner = static_cast<Storage*>(ud1);
                std::shared_ptr<Storage::BatchCb> record;
                {
                    const std::lock_guard lk(owner->cbMutex);
                    auto it = owner->inFlight.find(reinterpret_cast<std::uintptr_t>(ud2));
                    if (it != owner->inFlight.end()) {
                        record = std::move(it->second);
                        owner->inFlight.erase(it);
                    }
                }
                if (!record) { return; }
                if (record->loop) { record->loop->batchDone(); }
                if (record->completed) { record->completed->fetch_add(1, std::memory_order_release); }
            },
            st,
            cb.get(),
        };
        wgpuQueueOnSubmittedWorkDone(rawQueue, doneCb);
    });
    if (!queued) {
        const std::lock_guard lk(st->cbMutex);
        st->inFlight.erase(key);
    }
    return queued;
}

void LiveBenchGpuRig::drain() {
    if (!m_storage || !m_storage->device || !m_storage->instance) { return; }
    wgpuDevicePoll(m_storage->device.get(), true, nullptr);
    wgpuInstanceProcessEvents(m_storage->instance.get());
    const std::lock_guard lk(m_storage->cbMutex);
    m_storage->inFlight.clear();
}

} // namespace nt::realtime
