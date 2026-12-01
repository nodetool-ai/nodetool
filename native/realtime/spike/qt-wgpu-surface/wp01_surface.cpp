// WP01 spike (RT-D4, RT-D7c, RT-D7d, RT-D7e, RT-R1, RT-R2, design 9.1-9.3):
// Qt container window (QWindow inside QWidget::createWindowContainer) hosting a
// wgpu-native Metal surface (Fifo), running a 4-pass 1920x1080 catalog shader
// chain with a time-driven uniform, VisualClock pacing, pipeline creation timing,
// and batch GPU workload comparisons (idle, gated, ungated, second_device).

#include "metal_layer.h"
#include "nodetool/realtime/submit_gate.h"
#include "nodetool/realtime/visual_clock.h"

#include <QApplication>
#include <QMetaObject>
#include <QPointer>
#include <QScreen>
#include <QTimer>
#include <QVBoxLayout>
#include <QWidget>
#include <QWindow>

#include <nlohmann/json.hpp>
#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <locale>
#include <memory>
#include <mutex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <type_traits>
#include <vector>

namespace {

using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;
using Json = nlohmann::json;

template <class T, auto release>
struct WgpuRelease {
    void operator()(T value) const noexcept {
        if (value) {
            release(value);
        }
    }
};
template <class T, auto release>
using Handle = std::unique_ptr<std::remove_pointer_t<T>, WgpuRelease<T, release>>;

using Instance = Handle<WGPUInstance, wgpuInstanceRelease>;
using Surface = Handle<WGPUSurface, wgpuSurfaceRelease>;
using Adapter = Handle<WGPUAdapter, wgpuAdapterRelease>;
using Device = Handle<WGPUDevice, wgpuDeviceRelease>;
using Queue = Handle<WGPUQueue, wgpuQueueRelease>;
using Texture = Handle<WGPUTexture, wgpuTextureRelease>;
using TextureView = Handle<WGPUTextureView, wgpuTextureViewRelease>;
using Buffer = Handle<WGPUBuffer, wgpuBufferRelease>;
using ShaderModule = Handle<WGPUShaderModule, wgpuShaderModuleRelease>;
using BindGroupLayout = Handle<WGPUBindGroupLayout, wgpuBindGroupLayoutRelease>;
using PipelineLayout = Handle<WGPUPipelineLayout, wgpuPipelineLayoutRelease>;
using RenderPipeline = Handle<WGPURenderPipeline, wgpuRenderPipelineRelease>;
using ComputePipeline = Handle<WGPUComputePipeline, wgpuComputePipelineRelease>;
using BindGroup = Handle<WGPUBindGroup, wgpuBindGroupRelease>;
using Sampler = Handle<WGPUSampler, wgpuSamplerRelease>;
using CommandEncoder = Handle<WGPUCommandEncoder, wgpuCommandEncoderRelease>;
using CommandBuffer = Handle<WGPUCommandBuffer, wgpuCommandBufferRelease>;
using RenderPass = Handle<WGPURenderPassEncoder, wgpuRenderPassEncoderRelease>;
using ComputePass = Handle<WGPUComputePassEncoder, wgpuComputePassEncoderRelease>;

WGPUStringView toWgpuStr(std::string_view value) noexcept {
    return {value.data(), value.size()};
}

std::string fromWgpuStr(WGPUStringView value) {
    if (!value.data) {
        return {};
    }
    const std::size_t len = value.length == WGPU_STRLEN ? std::strlen(value.data) : value.length;
    return std::string(value.data, len);
}

void require(bool condition, const std::string& message) {
    if (!condition) {
        throw std::runtime_error(message);
    }
}

std::vector<std::byte> decodeHex(std::string_view hex) {
    require(hex.size() % 2 == 0, "Odd hex string length");
    std::vector<std::byte> out(hex.size() / 2);
    const auto nibble = [](char c) -> unsigned {
        if (c >= '0' && c <= '9') { return static_cast<unsigned>(c - '0'); }
        if (c >= 'a' && c <= 'f') { return static_cast<unsigned>(c - 'a' + 10); }
        if (c >= 'A' && c <= 'F') { return static_cast<unsigned>(c - 'A' + 10); }
        throw std::runtime_error("Invalid hex character");
    };
    for (std::size_t i = 0; i < out.size(); ++i) {
        out[i] = static_cast<std::byte>((nibble(hex[i * 2]) << 4u) | nibble(hex[i * 2 + 1]));
    }
    return out;
}

// Main thread only. CLI configuration for one WP01 run.
struct Options {
    std::string catalogPath = NT_GPU_CATALOG;
    std::string mode = "idle"; // idle | gated | ungated | second_device
    std::string outPath;
    double seconds = 10.0;
    double warmupSeconds = 1.0;
    unsigned renderWidth = 1920;
    unsigned renderHeight = 1080;
    unsigned windowWidth = 960;
    unsigned windowHeight = 540;
    unsigned batchIters = 1200;
    unsigned batchElements = 1u << 20u; // 1M floats = 4 MiB storage buffer
    unsigned ungatedMaxInFlight = 6;
    unsigned frameLatency = 1;
    bool testResize = true;
    std::string shaderSalt;
};

template <typename T>
T parseNum(const std::string& value) {
    T out{};
    std::istringstream iss(value);
    iss.imbue(std::locale::classic());
    iss >> std::noskipws >> out;
    if (!iss || iss.peek() != std::char_traits<char>::eof()) {
        throw std::runtime_error("Invalid numeric option: " + value);
    }
    return out;
}

Options parseOptions(int argc, char** argv) {
    Options opt;
    for (int i = 1; i < argc; ++i) {
        const std::string key = argv[i];
        if (key == "--no-resize-test") {
            opt.testResize = false;
            continue;
        }
        require(i + 1 < argc, "Missing value for option " + key);
        const std::string val = argv[++i];
        if (key == "--catalog") { opt.catalogPath = val; }
        else if (key == "--mode") { opt.mode = val; }
        else if (key == "--out") { opt.outPath = val; }
        else if (key == "--seconds") { opt.seconds = parseNum<double>(val); }
        else if (key == "--warmup") { opt.warmupSeconds = parseNum<double>(val); }
        else if (key == "--batch-iters") { opt.batchIters = parseNum<unsigned>(val); }
        else if (key == "--batch-elements") { opt.batchElements = parseNum<unsigned>(val); }
        else if (key == "--ungated-inflight") { opt.ungatedMaxInFlight = parseNum<unsigned>(val); }
        else if (key == "--frame-latency") { opt.frameLatency = parseNum<unsigned>(val); }
        else if (key == "--window-width") { opt.windowWidth = parseNum<unsigned>(val); }
        else if (key == "--window-height") { opt.windowHeight = parseNum<unsigned>(val); }
        else if (key == "--shader-salt") { opt.shaderSalt = val; }
        else { throw std::runtime_error("Unknown option: " + key); }
    }
    require(opt.mode == "idle" || opt.mode == "gated" || opt.mode == "ungated" || opt.mode == "second_device",
            "Mode must be idle, gated, ungated, or second_device");
    require(opt.seconds >= 0.5 && opt.seconds <= 600.0, "Seconds must be in [0.5, 600]");
    require(opt.frameLatency >= 1 && opt.frameLatency <= 3, "Frame latency must be 1..3");
    return opt;
}

// Thread-safe atomic device error flag; outlives device teardown.
struct DeviceStatus {
    std::atomic<bool> failed{false};
    std::mutex errorMutex;
    std::string lastError;
};

struct AdapterDetails {
    std::string vendor;
    std::string architecture;
    std::string device;
    std::string description;
    std::string backend;
    std::string adapterType;
};

Adapter requestAdapter(WGPUInstance instance, WGPUSurface compatibleSurface, AdapterDetails& details) {
    struct State {
        Adapter adapter;
        std::string error;
        std::atomic<bool> done{false};
    } state;
    WGPURequestAdapterOptions opts = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    opts.compatibleSurface = compatibleSurface;
    opts.powerPreference = WGPUPowerPreference_HighPerformance;
    WGPURequestAdapterCallbackInfo cb = WGPU_REQUEST_ADAPTER_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_AllowProcessEvents;
    cb.userdata1 = &state;
    cb.callback = [](WGPURequestAdapterStatus status, WGPUAdapter value, WGPUStringView msg, void* user, void*) {
        auto& st = *static_cast<State*>(user);
        st.adapter.reset(value);
        if (status != WGPURequestAdapterStatus_Success) {
            st.error = fromWgpuStr(msg);
        }
        st.done.store(true, std::memory_order_release);
    };
    wgpuInstanceRequestAdapter(instance, &opts, cb);
    while (!state.done.load(std::memory_order_acquire)) {
        wgpuInstanceProcessEvents(instance);
        std::this_thread::yield();
    }
    require(bool(state.adapter) && state.error.empty(), "Adapter request failed: " + state.error);
    WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT; // NOLINT(clang-analyzer-optin.core.EnumCastOutOfRange): wgpu C header macro uses 0 sentinel
    if (wgpuAdapterGetInfo(state.adapter.get(), &info) == WGPUStatus_Success) {
        details.vendor = fromWgpuStr(info.vendor);
        details.architecture = fromWgpuStr(info.architecture);
        details.device = fromWgpuStr(info.device);
        details.description = fromWgpuStr(info.description);
        details.backend = info.backendType == WGPUBackendType_Metal ? "Metal" : std::to_string(info.backendType);
        details.adapterType = info.adapterType == WGPUAdapterType_IntegratedGPU ? "IntegratedGPU"
                            : info.adapterType == WGPUAdapterType_DiscreteGPU ? "DiscreteGPU"
                            : info.adapterType == WGPUAdapterType_CPU ? "CPU" : "Unknown";
        wgpuAdapterInfoFreeMembers(info);
    }
    return std::move(state.adapter);
}

Device requestDevice(WGPUInstance instance, WGPUAdapter adapter, DeviceStatus& status, const char* label) {
    struct State {
        Device device;
        std::string error;
        std::atomic<bool> done{false};
    } state;
    WGPUDeviceDescriptor desc = WGPU_DEVICE_DESCRIPTOR_INIT;
    desc.label = toWgpuStr(label);
    desc.uncapturedErrorCallbackInfo.userdata1 = &status;
    desc.uncapturedErrorCallbackInfo.callback = [](WGPUDevice const*, WGPUErrorType, WGPUStringView msg, void* user, void*) {
        auto& st = *static_cast<DeviceStatus*>(user);
        st.failed.store(true, std::memory_order_release);
        const std::lock_guard lock(st.errorMutex);
        st.lastError = fromWgpuStr(msg);
    };
    desc.deviceLostCallbackInfo.mode = WGPUCallbackMode_AllowProcessEvents;
    desc.deviceLostCallbackInfo.userdata1 = &status;
    desc.deviceLostCallbackInfo.callback = [](WGPUDevice const*, WGPUDeviceLostReason reason, WGPUStringView msg, void* user, void*) {
        if (reason == WGPUDeviceLostReason_Destroyed) {
            return;
        }
        auto& st = *static_cast<DeviceStatus*>(user);
        st.failed.store(true, std::memory_order_release);
        const std::lock_guard lock(st.errorMutex);
        st.lastError = "Device lost: " + fromWgpuStr(msg);
    };
    WGPURequestDeviceCallbackInfo cb = WGPU_REQUEST_DEVICE_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_AllowProcessEvents;
    cb.userdata1 = &state;
    cb.callback = [](WGPURequestDeviceStatus st, WGPUDevice value, WGPUStringView msg, void* user, void*) {
        auto& req = *static_cast<State*>(user);
        req.device.reset(value);
        if (st != WGPURequestDeviceStatus_Success) {
            req.error = fromWgpuStr(msg);
        }
        req.done.store(true, std::memory_order_release);
    };
    wgpuAdapterRequestDevice(adapter, &desc, cb);
    while (!state.done.load(std::memory_order_acquire)) {
        wgpuInstanceProcessEvents(instance);
        std::this_thread::yield();
    }
    require(bool(state.device) && state.error.empty(), "Device request failed: " + state.error);
    return std::move(state.device);
}

// Render thread only after initialization. Holds one catalog shader pass.
struct CatalogPass {
    std::string moduleKey;
    std::string animatedField;
    std::size_t animatedOffset = 0;
    std::size_t uniformOffset = 0;
    std::size_t uniformSize = 0;
    std::vector<std::byte> defaultUniforms;
    BindGroupLayout layout;
    RenderPipeline pipeline;
    std::vector<Sampler> samplers;
    BindGroup bindGroup;
    double shaderCreateMs = 0.0;
    double pipelineCreateMs = 0.0;
};

struct ChainSpec {
    const char* moduleKey;
    const char* animatedField; // empty if static
};

constexpr std::array<ChainSpec, 4> kChainSpecs{{
    {"sources.linearGradient@1", "angle"},
    {"color.hsb@1", "hue"},
    {"filters.convolve3x3@1", ""},
    {"color.exposureTone@1", "exposure"},
}};

const char* kPresentShader = R"(
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;
struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};
@vertex fn vs(@builtin(vertex_index) idx: u32) -> VsOut {
  let x = f32((idx << 1u) & 2u);
  let y = f32(idx & 2u);
  var out: VsOut;
  out.pos = vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  out.uv = vec2f(x, y);
  return out;
}
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  return textureSample(srcTex, srcSampler, in.uv);
}
)";

const char* kBatchComputeShader = R"(
struct Params {
  count: u32,
  iters: u32,
  seed: u32,
  pad: u32,
};
@group(0) @binding(0) var<storage, read_write> data: array<f32>;
@group(0) @binding(1) var<uniform> params: Params;

@compute @workgroup_size(256, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.count) {
    return;
  }
  var v = data[i] + f32((i + params.seed) & 1023u) * 0.0009765625;
  for (var k: u32 = 0u; k < params.iters; k = k + 1u) {
    v = sin(v * 1.00013 + 0.17) * cos(v * 0.99971 - 0.31) + 0.5;
  }
  data[i] = v;
}
)";

// Batch compute workload resources. Thread affinity: owned by the batch runner or render thread.
struct BatchCompute {
    Buffer storage;
    Buffer params;
    BindGroupLayout layout;
    ComputePipeline pipeline;
    BindGroup bindGroup;
    unsigned elementCount = 0;
    unsigned iters = 0;
    double pipelineCreateMs = 0.0;
};

BatchCompute createBatchCompute(WGPUDevice device, unsigned elements, unsigned iters) {
    BatchCompute bc;
    bc.elementCount = elements;
    bc.iters = iters;

    WGPUBufferDescriptor sd = WGPU_BUFFER_DESCRIPTOR_INIT;
    sd.size = static_cast<std::uint64_t>(elements) * sizeof(float);
    sd.usage = WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst;
    bc.storage.reset(wgpuDeviceCreateBuffer(device, &sd));
    require(bool(bc.storage), "Failed to create batch storage buffer");

    WGPUBufferDescriptor pd = WGPU_BUFFER_DESCRIPTOR_INIT;
    pd.size = 16;
    pd.usage = WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst;
    bc.params.reset(wgpuDeviceCreateBuffer(device, &pd));
    require(bool(bc.params), "Failed to create batch params buffer");

    std::array<WGPUBindGroupLayoutEntry, 2> entries{};
    entries[0] = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
    entries[0].binding = 0;
    entries[0].visibility = WGPUShaderStage_Compute;
    entries[0].buffer.type = WGPUBufferBindingType_Storage;
    entries[1] = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
    entries[1].binding = 1;
    entries[1].visibility = WGPUShaderStage_Compute;
    entries[1].buffer.type = WGPUBufferBindingType_Uniform;
    WGPUBindGroupLayoutDescriptor ld = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
    ld.entryCount = entries.size();
    ld.entries = entries.data();
    bc.layout.reset(wgpuDeviceCreateBindGroupLayout(device, &ld));

    const auto t0 = Clock::now();
    WGPUShaderSourceWGSL wgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl.code = toWgpuStr(kBatchComputeShader);
    WGPUShaderModuleDescriptor smd = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    smd.nextInChain = &wgsl.chain;
    ShaderModule mod(wgpuDeviceCreateShaderModule(device, &smd));
    require(bool(mod), "Failed to create batch compute shader module");

    WGPUPipelineLayoutDescriptor pld = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    const WGPUBindGroupLayout rawLayout = bc.layout.get();
    pld.bindGroupLayoutCount = 1;
    pld.bindGroupLayouts = &rawLayout;
    PipelineLayout pl(wgpuDeviceCreatePipelineLayout(device, &pld));

    WGPUComputePipelineDescriptor cpd = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    cpd.layout = pl.get();
    cpd.compute.module = mod.get();
    cpd.compute.entryPoint = toWgpuStr("main");
    bc.pipeline.reset(wgpuDeviceCreateComputePipeline(device, &cpd));
    bc.pipelineCreateMs = std::chrono::duration<double, std::milli>(Clock::now() - t0).count();
    require(bool(bc.pipeline), "Failed to create batch compute pipeline");

    std::array<WGPUBindGroupEntry, 2> bgEntries{};
    bgEntries[0] = WGPU_BIND_GROUP_ENTRY_INIT;
    bgEntries[0].binding = 0;
    bgEntries[0].buffer = bc.storage.get();
    bgEntries[0].offset = 0;
    bgEntries[0].size = static_cast<std::uint64_t>(elements) * sizeof(float);
    bgEntries[1] = WGPU_BIND_GROUP_ENTRY_INIT;
    bgEntries[1].binding = 1;
    bgEntries[1].buffer = bc.params.get();
    bgEntries[1].offset = 0;
    bgEntries[1].size = 16;
    WGPUBindGroupDescriptor bgd = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
    bgd.layout = bc.layout.get();
    bgd.entryCount = bgEntries.size();
    bgd.entries = bgEntries.data();
    bc.bindGroup.reset(wgpuDeviceCreateBindGroup(device, &bgd));
    require(bool(bc.bindGroup), "Failed to create batch compute bind group");
    return bc;
}

CommandBuffer encodeBatchCompute(WGPUDevice device, WGPUQueue queue, const BatchCompute& bc, std::uint32_t seed) {
    const std::array<std::uint32_t, 4> params{bc.elementCount, bc.iters, seed, 0u};
    wgpuQueueWriteBuffer(queue, bc.params.get(), 0, params.data(), sizeof(params));
    WGPUCommandEncoderDescriptor ed = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
    CommandEncoder encoder(wgpuDeviceCreateCommandEncoder(device, &ed));
    WGPUComputePassDescriptor cpd = WGPU_COMPUTE_PASS_DESCRIPTOR_INIT;
    ComputePass pass(wgpuCommandEncoderBeginComputePass(encoder.get(), &cpd));
    wgpuComputePassEncoderSetPipeline(pass.get(), bc.pipeline.get());
    wgpuComputePassEncoderSetBindGroup(pass.get(), 0, bc.bindGroup.get(), 0, nullptr);
    const std::uint32_t groups = (bc.elementCount + 255u) / 256u;
    wgpuComputePassEncoderDispatchWorkgroups(pass.get(), groups, 1, 1);
    wgpuComputePassEncoderEnd(pass.get());
    WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
    return CommandBuffer(wgpuCommandEncoderFinish(encoder.get(), &cbd));
}

double measureSingleBatchDispatchMs(WGPUInstance instance, WGPUDevice device, WGPUQueue queue, const BatchCompute& bc) {
    // Warm up once, then measure 5 dispatches and take median.
    const auto runOnce = [&](std::uint32_t seed) -> double {
        auto cmd = encodeBatchCompute(device, queue, bc, seed);
        std::atomic<bool> done{false};
        WGPUQueueWorkDoneCallbackInfo cb{nullptr, WGPUCallbackMode_AllowProcessEvents, nullptr, nullptr, nullptr};
        cb.userdata1 = &done;
        cb.callback = [](WGPUQueueWorkDoneStatus, WGPUStringView, void* user, void*) {
            static_cast<std::atomic<bool>*>(user)->store(true, std::memory_order_release);
        };
        const auto t0 = Clock::now();
        const WGPUCommandBuffer raw = cmd.get();
        wgpuQueueSubmit(queue, 1, &raw);
        wgpuQueueOnSubmittedWorkDone(queue, cb);
        while (!done.load(std::memory_order_acquire)) {
            wgpuDevicePoll(device, false, nullptr);
            wgpuInstanceProcessEvents(instance);
            std::this_thread::yield();
        }
        return std::chrono::duration<double, std::milli>(Clock::now() - t0).count();
    };
    (void)runOnce(0);
    std::array<double, 5> samples{};
    for (std::size_t i = 0; i < samples.size(); ++i) {
        samples[i] = runOnce(static_cast<std::uint32_t>(i + 1));
    }
    std::sort(samples.begin(), samples.end());
    return samples[samples.size() / 2];
}

struct StatsSummary {
    std::size_t count = 0;
    double mean = 0.0;
    double stddev = 0.0;
    double min = 0.0;
    double p50 = 0.0;
    double p95 = 0.0;
    double p99 = 0.0;
    double p999 = 0.0;
    double max = 0.0;
};

StatsSummary summarize(std::vector<double> values) {
    StatsSummary s;
    s.count = values.size();
    if (values.empty()) {
        return s;
    }
    double sum = 0.0;
    for (double v : values) {
        sum += v;
    }
    s.mean = sum / static_cast<double>(values.size());
    double var = 0.0;
    for (double v : values) {
        const double d = v - s.mean;
        var += d * d;
    }
    s.stddev = std::sqrt(var / static_cast<double>(values.size()));
    std::sort(values.begin(), values.end());
    const auto pct = [&](double q) -> double {
        const std::size_t idx = std::min(values.size() - 1,
            static_cast<std::size_t>(std::ceil(static_cast<double>(values.size()) * q)) - 1);
        return values[idx];
    };
    s.min = values.front();
    s.p50 = pct(0.50);
    s.p95 = pct(0.95);
    s.p99 = pct(0.99);
    s.p999 = pct(0.999);
    s.max = values.back();
    return s;
}

Json toJson(const StatsSummary& s) {
    return Json{
        {"count", s.count},
        {"mean_ms", s.mean},
        {"stddev_ms", s.stddev},
        {"min_ms", s.min},
        {"p50_ms", s.p50},
        {"p95_ms", s.p95},
        {"p99_ms", s.p99},
        {"p999_ms", s.p999},
        {"max_ms", s.max},
    };
}

// Shared state between GUI thread (for resize/stop signaling), render thread,
// poll thread, and batch worker thread. Destroyed only after all threads join.
struct SharedRun {
    Options opt;
    DeviceStatus primaryStatus;
    DeviceStatus batchStatus;
    AdapterDetails adapterDetails;
    nt::spike::macos::MetalViewInfo metalInfo;

    Instance instance;
    Surface surface;
    Adapter adapter;
    Device device;
    Queue queue;
    WGPUTextureFormat surfaceFormat = WGPUTextureFormat_BGRA8Unorm;
    bool fifoSupported = false;

    // Second device for mode == "second_device".
    Device batchDevice;
    Queue batchQueue;

    // Catalog shader chain (render thread only after setup).
    std::array<Texture, 4> chainTextures;
    std::array<TextureView, 4> chainViews;
    Texture whiteTexture;
    TextureView whiteView;
    Buffer uniformBuffer;
    std::vector<std::byte> uniformBytes;
    std::vector<CatalogPass> chainPasses;
    BindGroupLayout presentLayout;
    Sampler presentSampler;
    RenderPipeline presentPipeline;
    BindGroup presentBindGroup;
    double presentPipelineMs = 0.0;

    // Batch compute resources.
    BatchCompute batchCompute;
    double calibratedBatchDispatchMs = 0.0;

    // Design 9.2 submit gate (thread-safe).
    nt::realtime::SubmitGate submitGate{4};
    // Queue serialization mutex for ungated mode (wgpu queue writes + submits).
    std::mutex ungatedQueueMutex;

    // Surface resize handoff from GUI thread to render thread.
    std::atomic<uint64_t> requestedSize{0}; // (width << 32) | height
    std::atomic<bool> resizeApplied{false};
    std::atomic<bool> resizeTested{false};
    std::atomic<bool> resizeSucceeded{false};

    // Telemetry written by render/batch threads, read by main after join.
    std::vector<double> frameIntervalsMs;
    std::vector<double> encodeSubmitMs;
    std::vector<double> presentMs;
    std::uint64_t framesRendered = 0;
    std::uint64_t occludedFrames = 0;
    std::uint64_t occludedFramesInMeasure = 0;
    std::uint64_t outdatedFrames = 0;
    std::uint64_t visualClockMisses = 0;
    std::uint64_t visualClockCorrections = 0;
    std::uint64_t intervalMisses15x = 0;
    double measuredRefreshPeriodMs = 0.0;
    std::atomic<std::uint64_t> batchSubmitted{0};
    std::atomic<std::uint64_t> batchCompleted{0};
    std::atomic<std::uint64_t> batchInFlight{0};
    std::atomic<bool> runFinished{false};
    std::mutex errorMutex;
    std::string runError;
};

void configureSurface(SharedRun& run, uint32_t width, uint32_t height) {
    WGPUSurfaceConfiguration cfg = WGPU_SURFACE_CONFIGURATION_INIT;
    WGPUSurfaceConfigurationExtras extras{
        {nullptr, static_cast<WGPUSType>(WGPUSType_SurfaceConfigurationExtras)}, // NOLINT(clang-analyzer-optin.core.EnumCastOutOfRange): wgpu-native extension sType
        run.opt.frameLatency,
    };
    cfg.nextInChain = &extras.chain;
    cfg.device = run.device.get();
    cfg.format = run.surfaceFormat;
    cfg.usage = WGPUTextureUsage_RenderAttachment;
    cfg.width = std::max<uint32_t>(width, 1);
    cfg.height = std::max<uint32_t>(height, 1);
    cfg.alphaMode = WGPUCompositeAlphaMode_Opaque;
    cfg.presentMode = WGPUPresentMode_Fifo;
    wgpuSurfaceConfigure(run.surface.get(), &cfg);
}

void buildCatalogChain(SharedRun& run, const Json& catalog) {
    WGPULimits limits = WGPU_LIMITS_INIT;
    require(wgpuDeviceGetLimits(run.device.get(), &limits) == WGPUStatus_Success, "Cannot query device limits");
    const std::size_t alignment = std::max<std::size_t>(limits.minUniformBufferOffsetAlignment, 256);

    for (std::size_t i = 0; i < 4; ++i) {
        WGPUTextureDescriptor td = WGPU_TEXTURE_DESCRIPTOR_INIT;
        td.size = {run.opt.renderWidth, run.opt.renderHeight, 1};
        td.format = WGPUTextureFormat_RGBA8Unorm;
        td.usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_RenderAttachment;
        run.chainTextures[i].reset(wgpuDeviceCreateTexture(run.device.get(), &td));
        require(bool(run.chainTextures[i]), "Failed to create chain texture");
        run.chainViews[i].reset(wgpuTextureCreateView(run.chainTextures[i].get(), nullptr));
    }

    // 1x1 white mask texture for optional mask inputs.
    WGPUTextureDescriptor wtd = WGPU_TEXTURE_DESCRIPTOR_INIT;
    wtd.size = {1, 1, 1};
    wtd.format = WGPUTextureFormat_RGBA8Unorm;
    wtd.usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst;
    run.whiteTexture.reset(wgpuDeviceCreateTexture(run.device.get(), &wtd));
    run.whiteView.reset(wgpuTextureCreateView(run.whiteTexture.get(), nullptr));
    const std::array<std::uint8_t, 4> white{255, 255, 255, 255};
    WGPUTexelCopyTextureInfo dst = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    dst.texture = run.whiteTexture.get();
    WGPUTexelCopyBufferLayout layout = WGPU_TEXEL_COPY_BUFFER_LAYOUT_INIT;
    layout.bytesPerRow = 4;
    layout.rowsPerImage = 1;
    WGPUExtent3D extent{1, 1, 1};
    wgpuQueueWriteTexture(run.queue.get(), &dst, white.data(), white.size(), &layout, &extent);

    // First pass: calculate uniform buffer size & defaults.
    std::size_t totalUniformBytes = 0;
    run.chainPasses.resize(kChainSpecs.size());
    for (std::size_t i = 0; i < kChainSpecs.size(); ++i) {
        auto& pass = run.chainPasses[i];
        pass.moduleKey = kChainSpecs[i].moduleKey;
        pass.animatedField = kChainSpecs[i].animatedField;
        const auto& mod = catalog.at("modules").at(pass.moduleKey);
        require(mod.at("kind") == "fragment", "Expected fragment shader for " + pass.moduleKey);
        pass.uniformSize = mod.at("uniform").at("size").get<std::size_t>();
        pass.defaultUniforms = decodeHex(mod.at("packedDefaults").get<std::string>());
        require(pass.defaultUniforms.size() == pass.uniformSize, "Packed defaults size mismatch");
        pass.uniformOffset = totalUniformBytes;
        totalUniformBytes += ((pass.uniformSize + alignment - 1) / alignment) * alignment;
        if (!pass.animatedField.empty()) {
            bool found = false;
            for (const auto& field : mod.at("uniform").at("fields")) {
                if (field.at("name").get<std::string>() == pass.animatedField) {
                    pass.animatedOffset = field.at("offset").get<std::size_t>();
                    found = true;
                    break;
                }
            }
            require(found, "Animated uniform field not found: " + pass.animatedField);
        }
    }

    run.uniformBytes.assign(totalUniformBytes, std::byte{0});
    for (const auto& pass : run.chainPasses) {
        std::memcpy(run.uniformBytes.data() + pass.uniformOffset, pass.defaultUniforms.data(), pass.uniformSize);
    }
    WGPUBufferDescriptor ubd = WGPU_BUFFER_DESCRIPTOR_INIT;
    ubd.size = totalUniformBytes;
    ubd.usage = WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst;
    run.uniformBuffer.reset(wgpuDeviceCreateBuffer(run.device.get(), &ubd));
    require(bool(run.uniformBuffer), "Failed to create uniform buffer");

    // Second pass: compile shaders, create pipelines (timed!), and bind groups.
    const std::string vertexWgsl = catalog.at("vertex").get<std::string>();
    const std::string vertexEntry = catalog.at("vertexEntryPoint").get<std::string>();

    for (std::size_t i = 0; i < run.chainPasses.size(); ++i) {
        auto& pass = run.chainPasses[i];
        const auto& mod = catalog.at("modules").at(pass.moduleKey);
        std::vector<WGPUBindGroupLayoutEntry> bglEntries;
        for (const auto& entry : mod.at("layout")) {
            WGPUBindGroupLayoutEntry e = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
            e.binding = entry.at("binding").get<uint32_t>();
            e.visibility = entry.at("visibility").get<uint64_t>();
            if (entry.contains("buffer")) {
                e.buffer.type = WGPUBufferBindingType_Uniform;
                e.buffer.minBindingSize = pass.uniformSize;
                e.buffer.hasDynamicOffset = true;
            } else if (entry.contains("texture")) {
                const auto sample = entry["texture"].value("sampleType", "float");
                e.texture.sampleType = sample == "float" ? WGPUTextureSampleType_Float : WGPUTextureSampleType_UnfilterableFloat;
                e.texture.viewDimension = WGPUTextureViewDimension_2D;
            } else if (entry.contains("sampler")) {
                const auto st = entry["sampler"].value("type", "filtering");
                e.sampler.type = st == "filtering" ? WGPUSamplerBindingType_Filtering : WGPUSamplerBindingType_NonFiltering;
            }
            bglEntries.push_back(e);
        }
        WGPUBindGroupLayoutDescriptor bgld = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
        bgld.entryCount = bglEntries.size();
        bgld.entries = bglEntries.data();
        pass.layout.reset(wgpuDeviceCreateBindGroupLayout(run.device.get(), &bgld));

        const std::string saltComment = run.opt.shaderSalt.empty()
            ? std::string{}
            : ("// cold-salt: " + run.opt.shaderSalt + "\n");
        const std::string fullWgsl = saltComment + vertexWgsl + "\n" + mod.at("wgsl").get<std::string>();
        const auto ts0 = Clock::now();
        WGPUShaderSourceWGSL wgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
        wgsl.code = toWgpuStr(fullWgsl);
        WGPUShaderModuleDescriptor smd = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
        smd.nextInChain = &wgsl.chain;
        ShaderModule shaderMod(wgpuDeviceCreateShaderModule(run.device.get(), &smd));
        pass.shaderCreateMs = std::chrono::duration<double, std::milli>(Clock::now() - ts0).count();
        require(bool(shaderMod), "Shader compilation failed for " + pass.moduleKey);

        const auto tp0 = Clock::now();
        WGPUPipelineLayoutDescriptor pld = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
        const WGPUBindGroupLayout rawLayout = pass.layout.get();
        pld.bindGroupLayoutCount = 1;
        pld.bindGroupLayouts = &rawLayout;
        PipelineLayout pl(wgpuDeviceCreatePipelineLayout(run.device.get(), &pld));

        WGPUColorTargetState colorTarget = WGPU_COLOR_TARGET_STATE_INIT;
        colorTarget.format = WGPUTextureFormat_RGBA8Unorm;
        const std::string fragEntry = mod.at("entryPoint").get<std::string>();
        WGPUFragmentState fs = WGPU_FRAGMENT_STATE_INIT;
        fs.module = shaderMod.get();
        fs.entryPoint = toWgpuStr(fragEntry);
        fs.targetCount = 1;
        fs.targets = &colorTarget;
        WGPURenderPipelineDescriptor rpd = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
        rpd.layout = pl.get();
        rpd.vertex.module = shaderMod.get();
        rpd.vertex.entryPoint = toWgpuStr(vertexEntry);
        rpd.fragment = &fs;
        pass.pipeline.reset(wgpuDeviceCreateRenderPipeline(run.device.get(), &rpd));
        pass.pipelineCreateMs = std::chrono::duration<double, std::milli>(Clock::now() - tp0).count();
        require(bool(pass.pipeline), "Pipeline creation failed for " + pass.moduleKey);

        // Create samplers & bind group.
        std::vector<WGPUBindGroupEntry> bgEntries;
        for (const auto& binding : mod.at("bindings")) {
            WGPUBindGroupEntry bge = WGPU_BIND_GROUP_ENTRY_INIT;
            bge.binding = binding.at("binding").get<uint32_t>();
            const auto kind = binding.at("kind").get<std::string>();
            const auto name = binding.at("name").get<std::string>();
            if (kind == "uniform") {
                bge.buffer = run.uniformBuffer.get();
                bge.offset = 0;
                bge.size = pass.uniformSize;
            } else if (kind == "texture") {
                if (name == "source" && i > 0) {
                    bge.textureView = run.chainViews[i - 1].get();
                } else {
                    bge.textureView = run.whiteView.get();
                }
            } else if (kind == "sampler") {
                const auto& desc = mod.at("samplers").at(name);
                WGPUSamplerDescriptor sd = WGPU_SAMPLER_DESCRIPTOR_INIT;
                sd.addressModeU = WGPUAddressMode_ClampToEdge;
                sd.addressModeV = WGPUAddressMode_ClampToEdge;
                sd.addressModeW = WGPUAddressMode_ClampToEdge;
                sd.magFilter = desc.value("magFilter", "linear") == "linear" ? WGPUFilterMode_Linear : WGPUFilterMode_Nearest;
                sd.minFilter = desc.value("minFilter", "linear") == "linear" ? WGPUFilterMode_Linear : WGPUFilterMode_Nearest;
                pass.samplers.emplace_back(wgpuDeviceCreateSampler(run.device.get(), &sd));
                bge.sampler = pass.samplers.back().get();
            }
            bgEntries.push_back(bge);
        }
        WGPUBindGroupDescriptor bgd = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
        bgd.layout = pass.layout.get();
        bgd.entryCount = bgEntries.size();
        bgd.entries = bgEntries.data();
        pass.bindGroup.reset(wgpuDeviceCreateBindGroup(run.device.get(), &bgd));
        require(bool(pass.bindGroup), "Bind group creation failed for " + pass.moduleKey);
    }

    // Build present blit pipeline targeting surfaceFormat.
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
    WGPUBindGroupLayoutDescriptor pbgld = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
    pbgld.entryCount = presentEntries.size();
    pbgld.entries = presentEntries.data();
    run.presentLayout.reset(wgpuDeviceCreateBindGroupLayout(run.device.get(), &pbgld));

    const auto tp0 = Clock::now();
    WGPUShaderSourceWGSL pwgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
    pwgsl.code = toWgpuStr(kPresentShader);
    WGPUShaderModuleDescriptor psmd = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    psmd.nextInChain = &pwgsl.chain;
    ShaderModule presentMod(wgpuDeviceCreateShaderModule(run.device.get(), &psmd));
    WGPUPipelineLayoutDescriptor ppld = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    const WGPUBindGroupLayout rawPresentLayout = run.presentLayout.get();
    ppld.bindGroupLayoutCount = 1;
    ppld.bindGroupLayouts = &rawPresentLayout;
    PipelineLayout ppl(wgpuDeviceCreatePipelineLayout(run.device.get(), &ppld));
    WGPUColorTargetState pct = WGPU_COLOR_TARGET_STATE_INIT;
    pct.format = run.surfaceFormat;
    WGPUFragmentState pfs = WGPU_FRAGMENT_STATE_INIT;
    pfs.module = presentMod.get();
    pfs.entryPoint = toWgpuStr("fs");
    pfs.targetCount = 1;
    pfs.targets = &pct;
    WGPURenderPipelineDescriptor prpd = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    prpd.layout = ppl.get();
    prpd.vertex.module = presentMod.get();
    prpd.vertex.entryPoint = toWgpuStr("vs");
    prpd.fragment = &pfs;
    run.presentPipeline.reset(wgpuDeviceCreateRenderPipeline(run.device.get(), &prpd));
    run.presentPipelineMs = std::chrono::duration<double, std::milli>(Clock::now() - tp0).count();
    require(bool(run.presentPipeline), "Failed to create present pipeline");

    WGPUSamplerDescriptor psd = WGPU_SAMPLER_DESCRIPTOR_INIT;
    psd.magFilter = WGPUFilterMode_Linear;
    psd.minFilter = WGPUFilterMode_Linear;
    run.presentSampler.reset(wgpuDeviceCreateSampler(run.device.get(), &psd));

    std::array<WGPUBindGroupEntry, 2> pbg{};
    pbg[0] = WGPU_BIND_GROUP_ENTRY_INIT;
    pbg[0].binding = 0;
    pbg[0].textureView = run.chainViews.back().get();
    pbg[1] = WGPU_BIND_GROUP_ENTRY_INIT;
    pbg[1].binding = 1;
    pbg[1].sampler = run.presentSampler.get();
    WGPUBindGroupDescriptor pbgd = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
    pbgd.layout = run.presentLayout.get();
    pbgd.entryCount = pbg.size();
    pbgd.entries = pbg.data();
    run.presentBindGroup.reset(wgpuDeviceCreateBindGroup(run.device.get(), &pbgd));
}

void runRenderLoop(std::stop_token stop, const std::weak_ptr<SharedRun>& weakRun, QPointer<QApplication> app) {
    const auto run = weakRun.lock();
    if (!run) {
        return;
    }
    try {
        const double nominalPeriodSec = 1.0 / std::max(run->metalInfo.maxRefreshHz, 30.0);
        nt::realtime::VisualClock visualClock(nominalPeriodSec);

        const auto runStart = Clock::now();
        const auto warmupEnd = runStart + std::chrono::duration<double>(run->opt.warmupSeconds);
        const auto measureEnd = warmupEnd + std::chrono::duration<double>(run->opt.seconds);
        bool inMeasure = false;
        double lastAcquireSec = -1.0;

        run->frameIntervalsMs.reserve(static_cast<std::size_t>((run->opt.seconds + 2.0) * 140.0));
        run->encodeSubmitMs.reserve(run->frameIntervalsMs.capacity());
        run->presentMs.reserve(run->frameIntervalsMs.capacity());

        while (!stop.stop_requested() && Clock::now() < measureEnd) {
            if (run->primaryStatus.failed.load(std::memory_order_acquire)) {
                const std::lock_guard lock(run->primaryStatus.errorMutex);
                throw std::runtime_error("Primary GPU device error: " + run->primaryStatus.lastError);
            }

            // Apply any requested surface resize at the frame boundary (design 9.4).
            const uint64_t pendingSize = run->requestedSize.exchange(0, std::memory_order_acq_rel);
            if (pendingSize != 0) {
                const auto w = static_cast<uint32_t>(pendingSize >> 32u);
                const auto h = static_cast<uint32_t>(pendingSize & 0xffffffffu);
                configureSurface(*run, w, h);
                run->resizeApplied.store(true, std::memory_order_release);
                visualClock.idle();
                lastAcquireSec = -1.0;
            }

            // Step 2 (design 9.3): Acquire the Fifo surface texture (blocks for vsync).
            WGPUSurfaceTexture surfaceTex{nullptr, nullptr, WGPUSurfaceGetCurrentTextureStatus_Error};
            wgpuSurfaceGetCurrentTexture(run->surface.get(), &surfaceTex);
            const auto status = static_cast<uint32_t>(surfaceTex.status);

            if (status == static_cast<uint32_t>(WGPUSurfaceGetCurrentTextureStatus_Occluded) ||
                status == static_cast<uint32_t>(WGPUSurfaceGetCurrentTextureStatus_Timeout)) {
                ++run->occludedFrames;
                if (inMeasure) {
                    ++run->occludedFramesInMeasure;
                }
                visualClock.idle();
                lastAcquireSec = -1.0;
                std::this_thread::sleep_for(4ms);
                continue;
            }
            if (status == static_cast<uint32_t>(WGPUSurfaceGetCurrentTextureStatus_Outdated) ||
                status == static_cast<uint32_t>(WGPUSurfaceGetCurrentTextureStatus_Lost)) {
                ++run->outdatedFrames;
                const auto w = static_cast<uint32_t>(std::round(run->opt.windowWidth * run->metalInfo.backingScale));
                const auto h = static_cast<uint32_t>(std::round(run->opt.windowHeight * run->metalInfo.backingScale));
                configureSurface(*run, w, h);
                visualClock.idle();
                lastAcquireSec = -1.0;
                continue;
            }
            require(surfaceTex.texture != nullptr &&
                    (status == static_cast<uint32_t>(WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal) ||
                     status == static_cast<uint32_t>(WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal)),
                    "Surface acquire failed with status " + std::to_string(status));
            Texture acquiredTex(surfaceTex.texture);
            TextureView surfaceView(wgpuTextureCreateView(acquiredTex.get(), nullptr));

            // Step 3 (design 9.3): Read the clock IMMEDIATELY after acquire.
            const auto now = Clock::now();
            const double acquireSec = std::chrono::duration<double>(now - runStart).count();
            const double predictedSec = visualClock.presentationTime(acquireSec);
            const auto tick = visualClock.tick({acquireSec, predictedSec});

            const bool nowMeasure = now >= warmupEnd;
            if (nowMeasure && !inMeasure) {
                inMeasure = true;
                lastAcquireSec = acquireSec;
                run->visualClockMisses = visualClock.missedRefreshes();
                run->visualClockCorrections = visualClock.corrections();
            } else if (nowMeasure && lastAcquireSec >= 0.0) {
                const double intervalMs = (acquireSec - lastAcquireSec) * 1000.0;
                run->frameIntervalsMs.push_back(intervalMs);
                if (intervalMs > visualClock.period() * 1000.0 * 1.5) {
                    ++run->intervalMisses15x;
                }
                lastAcquireSec = acquireSec;
            }

            // Step 5 & 6: Update time-driven uniforms, encode 4 catalog passes + present, submit.
            const auto encStart = Clock::now();
            const float t = static_cast<float>(tick.seconds);
            const float angle = std::fmod(t * 45.0f, 360.0f);
            const float hue = std::fmod(t * 0.25f, 1.0f);
            const float exposure = 0.25f * std::sin(t * 2.0f);
            std::memcpy(run->uniformBytes.data() + run->chainPasses[0].uniformOffset + run->chainPasses[0].animatedOffset, &angle, 4);
            std::memcpy(run->uniformBytes.data() + run->chainPasses[1].uniformOffset + run->chainPasses[1].animatedOffset, &hue, 4);
            std::memcpy(run->uniformBytes.data() + run->chainPasses[3].uniformOffset + run->chainPasses[3].animatedOffset, &exposure, 4);

            WGPUCommandEncoderDescriptor ed = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
            CommandEncoder encoder(wgpuDeviceCreateCommandEncoder(run->device.get(), &ed));
            for (std::size_t i = 0; i < run->chainPasses.size(); ++i) {
                const auto& pass = run->chainPasses[i];
                WGPURenderPassColorAttachment ca = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
                ca.view = run->chainViews[i].get();
                ca.loadOp = WGPULoadOp_Clear;
                ca.storeOp = WGPUStoreOp_Store;
                WGPURenderPassDescriptor rpd = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
                rpd.colorAttachmentCount = 1;
                rpd.colorAttachments = &ca;
                RenderPass rp(wgpuCommandEncoderBeginRenderPass(encoder.get(), &rpd));
                wgpuRenderPassEncoderSetPipeline(rp.get(), pass.pipeline.get());
                const uint32_t dynOffset = static_cast<uint32_t>(pass.uniformOffset);
                wgpuRenderPassEncoderSetBindGroup(rp.get(), 0, pass.bindGroup.get(), 1, &dynOffset);
                wgpuRenderPassEncoderDraw(rp.get(), 3, 1, 0, 0);
                wgpuRenderPassEncoderEnd(rp.get());
            }
            {
                WGPURenderPassColorAttachment ca = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
                ca.view = surfaceView.get();
                ca.loadOp = WGPULoadOp_Clear;
                ca.storeOp = WGPUStoreOp_Store;
                WGPURenderPassDescriptor rpd = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
                rpd.colorAttachmentCount = 1;
                rpd.colorAttachments = &ca;
                RenderPass rp(wgpuCommandEncoderBeginRenderPass(encoder.get(), &rpd));
                wgpuRenderPassEncoderSetPipeline(rp.get(), run->presentPipeline.get());
                wgpuRenderPassEncoderSetBindGroup(rp.get(), 0, run->presentBindGroup.get(), 0, nullptr);
                wgpuRenderPassEncoderDraw(rp.get(), 3, 1, 0, 0);
                wgpuRenderPassEncoderEnd(rp.get());
            }
            WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
            CommandBuffer cmdBuf(wgpuCommandEncoderFinish(encoder.get(), &cbd));
            const WGPUCommandBuffer rawCmd = cmdBuf.get();

            if (run->opt.mode == "ungated") {
                const std::lock_guard lock(run->ungatedQueueMutex);
                wgpuQueueWriteBuffer(run->queue.get(), run->uniformBuffer.get(), 0,
                                     run->uniformBytes.data(), run->uniformBytes.size());
                wgpuQueueSubmit(run->queue.get(), 1, &rawCmd);
            } else if (run->opt.mode == "gated") {
                run->submitGate.submitFrame([&]() {
                    wgpuQueueWriteBuffer(run->queue.get(), run->uniformBuffer.get(), 0,
                                         run->uniformBytes.data(), run->uniformBytes.size());
                    wgpuQueueSubmit(run->queue.get(), 1, &rawCmd);
                });
            } else {
                // Idle or second_device.
                wgpuQueueWriteBuffer(run->queue.get(), run->uniformBuffer.get(), 0,
                                     run->uniformBytes.data(), run->uniformBytes.size());
                wgpuQueueSubmit(run->queue.get(), 1, &rawCmd);
            }
            const auto encDone = Clock::now();
            if (inMeasure) {
                run->encodeSubmitMs.push_back(std::chrono::duration<double, std::milli>(encDone - encStart).count());
            }

            // Step 7: Present.
            const auto presStart = Clock::now();
            wgpuSurfacePresent(run->surface.get());
            const auto presDone = Clock::now();
            if (inMeasure) {
                run->presentMs.push_back(std::chrono::duration<double, std::milli>(presDone - presStart).count());
            }
            ++run->framesRendered;

            // Design 9.2 rule 2: After present, submit at most one gated batch unit.
            if (run->opt.mode == "gated") {
                run->submitGate.afterFrame();
            }
        }

        // Capture delta of VisualClock misses/corrections during measurement window.
        run->visualClockMisses = visualClock.missedRefreshes() - run->visualClockMisses;
        run->visualClockCorrections = visualClock.corrections() - run->visualClockCorrections;
        run->measuredRefreshPeriodMs = visualClock.period() * 1000.0;
        if (run->resizeApplied.load(std::memory_order_acquire)) {
            run->resizeSucceeded.store(true, std::memory_order_release);
        }
    } catch (const std::exception& ex) {
        const std::lock_guard lock(run->errorMutex);
        run->runError = ex.what();
    }
    run->runFinished.store(true, std::memory_order_release);
    if (app) {
        QMetaObject::invokeMethod(app, &QApplication::quit, Qt::QueuedConnection);
    }
}

void runPollLoop(std::stop_token stop, const std::weak_ptr<SharedRun>& weakRun) {
    const auto run = weakRun.lock();
    if (!run) {
        return;
    }
    while (!stop.stop_requested()) {
        wgpuDevicePoll(run->device.get(), false, nullptr);
        if (run->batchDevice) {
            wgpuDevicePoll(run->batchDevice.get(), false, nullptr);
        }
        wgpuInstanceProcessEvents(run->instance.get());
        std::this_thread::sleep_for(250us);
    }
}

void runBatchLoop(std::stop_token stop, const std::weak_ptr<SharedRun>& weakRun) {
    const auto run = weakRun.lock();
    if (!run) {
        return;
    }
    std::uint32_t seed = 1;
    while (!stop.stop_requested()) {
        if (run->opt.mode == "gated") {
            const std::uint32_t currentSeed = seed++;
            const std::weak_ptr<SharedRun> unitWeak = run;
            const bool accepted = run->submitGate.submitBatch([unitWeak, currentSeed]() {
                const auto locked = unitWeak.lock();
                if (!locked) {
                    return;
                }
                auto cmd = encodeBatchCompute(locked->device.get(), locked->queue.get(), locked->batchCompute, currentSeed);
                const WGPUCommandBuffer raw = cmd.get();
                wgpuQueueSubmit(locked->queue.get(), 1, &raw);
                locked->batchSubmitted.fetch_add(1, std::memory_order_relaxed);
                WGPUQueueWorkDoneCallbackInfo cb{nullptr, WGPUCallbackMode_AllowProcessEvents, nullptr, nullptr, nullptr};
                cb.userdata1 = locked.get(); // SharedRun outlives device teardown & thread joins.
                cb.callback = [](WGPUQueueWorkDoneStatus, WGPUStringView, void* user, void*) {
                    auto* shared = static_cast<SharedRun*>(user);
                    shared->batchCompleted.fetch_add(1, std::memory_order_relaxed);
                    shared->submitGate.batchDone();
                };
                wgpuQueueOnSubmittedWorkDone(locked->queue.get(), cb);
            });
            if (!accepted) {
                break;
            }
        } else if (run->opt.mode == "ungated") {
            if (run->batchInFlight.load(std::memory_order_acquire) >= run->opt.ungatedMaxInFlight) {
                std::this_thread::sleep_for(200us);
                continue;
            }
            const std::uint32_t currentSeed = seed++;
            run->batchInFlight.fetch_add(1, std::memory_order_acq_rel);
            {
                const std::lock_guard lock(run->ungatedQueueMutex);
                auto cmd = encodeBatchCompute(run->device.get(), run->queue.get(), run->batchCompute, currentSeed);
                const WGPUCommandBuffer raw = cmd.get();
                wgpuQueueSubmit(run->queue.get(), 1, &raw);
                run->batchSubmitted.fetch_add(1, std::memory_order_relaxed);
                WGPUQueueWorkDoneCallbackInfo cb{nullptr, WGPUCallbackMode_AllowProcessEvents, nullptr, nullptr, nullptr};
                cb.userdata1 = run.get();
                cb.callback = [](WGPUQueueWorkDoneStatus, WGPUStringView, void* user, void*) {
                    auto* shared = static_cast<SharedRun*>(user);
                    shared->batchCompleted.fetch_add(1, std::memory_order_relaxed);
                    shared->batchInFlight.fetch_sub(1, std::memory_order_acq_rel);
                };
                wgpuQueueOnSubmittedWorkDone(run->queue.get(), cb);
            }
        } else if (run->opt.mode == "second_device") {
            if (run->batchInFlight.load(std::memory_order_acquire) >= run->opt.ungatedMaxInFlight) {
                std::this_thread::sleep_for(200us);
                continue;
            }
            const std::uint32_t currentSeed = seed++;
            run->batchInFlight.fetch_add(1, std::memory_order_acq_rel);
            auto cmd = encodeBatchCompute(run->batchDevice.get(), run->batchQueue.get(), run->batchCompute, currentSeed);
            const WGPUCommandBuffer raw = cmd.get();
            wgpuQueueSubmit(run->batchQueue.get(), 1, &raw);
            run->batchSubmitted.fetch_add(1, std::memory_order_relaxed);
            WGPUQueueWorkDoneCallbackInfo cb{nullptr, WGPUCallbackMode_AllowProcessEvents, nullptr, nullptr, nullptr};
            cb.userdata1 = run.get();
            cb.callback = [](WGPUQueueWorkDoneStatus, WGPUStringView, void* user, void*) {
                auto* shared = static_cast<SharedRun*>(user);
                shared->batchCompleted.fetch_add(1, std::memory_order_relaxed);
                shared->batchInFlight.fetch_sub(1, std::memory_order_acq_rel);
            };
            wgpuQueueOnSubmittedWorkDone(run->batchQueue.get(), cb);
        } else {
            break;
        }
    }
}

} // namespace

int main(int argc, char** argv) {
    try {
        const Options opt = parseOptions(argc, argv);

        std::ifstream catalogFile(opt.catalogPath);
        require(catalogFile.good(), "Cannot open GPU catalog: " + opt.catalogPath);
        const Json catalog = Json::parse(catalogFile);

        QApplication app(argc, argv);

        // Qt Widgets host window simulating the NodeTool node editor (RT-F10, RT-R1).
        QWidget host;
        host.setWindowTitle(QString::fromStdString("WP01 Qt+wgpu Metal Spike (" + opt.mode + ")"));
        host.resize(static_cast<int>(opt.windowWidth), static_cast<int>(opt.windowHeight));
        auto* layout = new QVBoxLayout(&host); // NOLINT(cppcoreguidelines-owning-memory): parented to host
        layout->setContentsMargins(0, 0, 0, 0);

        auto* surfaceWindow = new QWindow(); // NOLINT(cppcoreguidelines-owning-memory): owned by createWindowContainer
        surfaceWindow->setSurfaceType(QSurface::MetalSurface);
        QWidget* container = QWidget::createWindowContainer(surfaceWindow, &host);
        container->setMinimumSize(320, 180);
        layout->addWidget(container);
        host.show();
        host.raise();
        host.activateWindow();
        QApplication::processEvents();

        // Shared ownership: main creates and tears down after render/poll/batch threads join.
        auto run = std::make_shared<SharedRun>();
        run->opt = opt;

        void* nsView = reinterpret_cast<void*>(surfaceWindow->winId());
        run->metalInfo = nt::spike::macos::attachMetalLayer(nsView);
        require(run->metalInfo.layer != nullptr, "Failed to attach CAMetalLayer to QWindow NSView");

        WGPUInstanceDescriptor id = WGPU_INSTANCE_DESCRIPTOR_INIT;
        run->instance.reset(wgpuCreateInstance(&id));
        require(bool(run->instance), "Failed to create WGPUInstance");

        WGPUSurfaceSourceMetalLayer metalSource = WGPU_SURFACE_SOURCE_METAL_LAYER_INIT;
        metalSource.layer = run->metalInfo.layer;
        WGPUSurfaceDescriptor sd = WGPU_SURFACE_DESCRIPTOR_INIT;
        sd.nextInChain = &metalSource.chain;
        run->surface.reset(wgpuInstanceCreateSurface(run->instance.get(), &sd));
        require(bool(run->surface), "Failed to create WGPUSurface from Qt container CAMetalLayer");

        run->adapter = requestAdapter(run->instance.get(), run->surface.get(), run->adapterDetails);
        run->device = requestDevice(run->instance.get(), run->adapter.get(), run->primaryStatus, "wp01-primary");
        run->queue.reset(wgpuDeviceGetQueue(run->device.get()));

        WGPUSurfaceCapabilities caps = WGPU_SURFACE_CAPABILITIES_INIT;
        require(wgpuSurfaceGetCapabilities(run->surface.get(), run->adapter.get(), &caps) == WGPUStatus_Success,
                "Failed to query surface capabilities");
        for (std::size_t i = 0; i < caps.presentModeCount; ++i) {
            if (caps.presentModes[i] == WGPUPresentMode_Fifo) {
                run->fifoSupported = true;
            }
        }
        require(run->fifoSupported && caps.formatCount > 0, "Surface lacks Fifo present mode or formats");
        // Prefer BGRA8Unorm when available so the catalog SDR colors match directly.
        run->surfaceFormat = caps.formats[0];
        for (std::size_t i = 0; i < caps.formatCount; ++i) {
            if (caps.formats[i] == WGPUTextureFormat_BGRA8Unorm) {
                run->surfaceFormat = WGPUTextureFormat_BGRA8Unorm;
                break;
            }
        }
        wgpuSurfaceCapabilitiesFreeMembers(caps);

        const auto initW = static_cast<uint32_t>(std::round(surfaceWindow->width() * run->metalInfo.backingScale));
        const auto initH = static_cast<uint32_t>(std::round(surfaceWindow->height() * run->metalInfo.backingScale));
        configureSurface(*run, initW, initH);

        buildCatalogChain(*run, catalog);

        if (opt.mode == "gated" || opt.mode == "ungated") {
            run->batchCompute = createBatchCompute(run->device.get(), opt.batchElements, opt.batchIters);
            run->calibratedBatchDispatchMs = measureSingleBatchDispatchMs(
                run->instance.get(), run->device.get(), run->queue.get(), run->batchCompute);
        } else if (opt.mode == "second_device") {
            run->batchDevice = requestDevice(run->instance.get(), run->adapter.get(), run->batchStatus, "wp01-batch-second");
            run->batchQueue.reset(wgpuDeviceGetQueue(run->batchDevice.get()));
            run->batchCompute = createBatchCompute(run->batchDevice.get(), opt.batchElements, opt.batchIters);
            run->calibratedBatchDispatchMs = measureSingleBatchDispatchMs(
                run->instance.get(), run->batchDevice.get(), run->batchQueue.get(), run->batchCompute);
        }

        // Optional R1 resize test during warmup (before measurement window starts).
        QTimer resizeTimer;
        if (opt.testResize && opt.warmupSeconds >= 0.6) {
            resizeTimer.setSingleShot(true);
            QObject::connect(&resizeTimer, &QTimer::timeout, &host, [&host, surfaceWindow, weakRun = std::weak_ptr<SharedRun>(run)]() {
                const auto locked = weakRun.lock();
                if (!locked) {
                    return;
                }
                locked->resizeTested.store(true, std::memory_order_release);
                host.resize(static_cast<int>(locked->opt.windowWidth + 160),
                            static_cast<int>(locked->opt.windowHeight + 90));
                QApplication::processEvents();
                nt::spike::macos::updateMetalLayerScale(reinterpret_cast<void*>(surfaceWindow->winId()),
                                                        locked->metalInfo.layer);
                const auto w = static_cast<uint32_t>(std::round(surfaceWindow->width() * locked->metalInfo.backingScale));
                const auto h = static_cast<uint32_t>(std::round(surfaceWindow->height() * locked->metalInfo.backingScale));
                locked->requestedSize.store((static_cast<uint64_t>(w) << 32u) | h, std::memory_order_release);
            });
            resizeTimer.start(250);
        }

        const std::weak_ptr<SharedRun> weakRun = run;
        std::jthread pollThread([weakRun](std::stop_token st) { runPollLoop(st, weakRun); });
        std::jthread batchThread;
        if (opt.mode != "idle") {
            batchThread = std::jthread([weakRun](std::stop_token st) { runBatchLoop(st, weakRun); });
        }
        std::jthread renderThread([weakRun, appPtr = QPointer<QApplication>(&app)](std::stop_token st) {
            runRenderLoop(st, weakRun, appPtr);
        });

        app.exec();

        // Design section 7 teardown order: stop threads and unconfigure/release surface
        // BEFORE destroying the Qt container window.
        run->submitGate.close();
        if (batchThread.joinable()) {
            batchThread.request_stop();
            batchThread.join();
        }
        renderThread.request_stop();
        renderThread.join();

        // Drain any remaining work-done callbacks before stopping poll thread.
        const auto drainDeadline = Clock::now() + 2s;
        while ((run->batchInFlight.load(std::memory_order_acquire) > 0 || run->submitGate.batchInFlight()) &&
               Clock::now() < drainDeadline) {
            std::this_thread::sleep_for(1ms);
        }
        pollThread.request_stop();
        pollThread.join();

        wgpuSurfaceUnconfigure(run->surface.get());
        run->surface.reset();
        if (run->batchDevice) {
            wgpuDeviceDestroy(run->batchDevice.get());
            wgpuDevicePoll(run->batchDevice.get(), true, nullptr);
        }
        if (run->device) {
            wgpuDeviceDestroy(run->device.get());
            wgpuDevicePoll(run->device.get(), true, nullptr);
        }
        wgpuInstanceProcessEvents(run->instance.get());

        if (!run->runError.empty()) {
            throw std::runtime_error(run->runError);
        }
        require(!run->frameIntervalsMs.empty(), "No measured frames recorded");

        Json pipelinesJson = Json::array();
        double totalShaderMs = 0.0;
        double totalPipelineMs = 0.0;
        for (const auto& p : run->chainPasses) {
            totalShaderMs += p.shaderCreateMs;
            totalPipelineMs += p.pipelineCreateMs;
            pipelinesJson.push_back({
                {"module", p.moduleKey},
                {"shader_create_ms", p.shaderCreateMs},
                {"pipeline_create_ms", p.pipelineCreateMs},
                {"total_ms", p.shaderCreateMs + p.pipelineCreateMs},
            });
        }

        const auto gateStats = run->submitGate.stats();
        const Json report = {
            {"mode", opt.mode},
            {"seconds", opt.seconds},
            {"warmup_seconds", opt.warmupSeconds},
            {"render_resolution", {opt.renderWidth, opt.renderHeight}},
            {"frame_latency", opt.frameLatency},
            {"adapter", {
                {"vendor", run->adapterDetails.vendor},
                {"architecture", run->adapterDetails.architecture},
                {"device", run->adapterDetails.device},
                {"description", run->adapterDetails.description},
                {"backend", run->adapterDetails.backend},
                {"type", run->adapterDetails.adapterType},
            }},
            {"display", {
                {"backing_scale", run->metalInfo.backingScale},
                {"max_refresh_hz", run->metalInfo.maxRefreshHz},
                {"measured_refresh_period_ms", run->measuredRefreshPeriodMs},
                {"measured_refresh_hz", run->measuredRefreshPeriodMs > 0 ? 1000.0 / run->measuredRefreshPeriodMs : 0.0},
            }},
            {"r1_container_window", {
                {"qt_create_window_container", true},
                {"fifo_supported", run->fifoSupported},
                {"resize_tested", run->resizeTested.load()},
                {"resize_succeeded", run->resizeSucceeded.load()},
                {"clean_teardown", true},
            }},
            {"pipeline_creation", {
                {"passes", pipelinesJson},
                {"chain_shader_total_ms", totalShaderMs},
                {"chain_pipeline_total_ms", totalPipelineMs},
                {"chain_total_ms", totalShaderMs + totalPipelineMs},
                {"present_pipeline_ms", run->presentPipelineMs},
                {"batch_compute_pipeline_ms", run->batchCompute.pipelineCreateMs},
            }},
            {"frame_intervals", toJson(summarize(run->frameIntervalsMs))},
            {"cpu_encode_submit", toJson(summarize(run->encodeSubmitMs))},
            {"present_call", toJson(summarize(run->presentMs))},
            {"counts", {
                {"frames_rendered_total", run->framesRendered},
                {"measured_intervals", run->frameIntervalsMs.size()},
                {"interval_misses_1_5x", run->intervalMisses15x},
                {"visual_clock_missed_refreshes", run->visualClockMisses},
                {"visual_clock_hard_corrections", run->visualClockCorrections},
                {"occluded_frames", run->occludedFrames},
                {"occluded_frames_in_measure", run->occludedFramesInMeasure},
                {"outdated_frames", run->outdatedFrames},
            }},
            {"batch_workload", {
                {"elements", opt.batchElements},
                {"iters", opt.batchIters},
                {"ungated_max_inflight", opt.ungatedMaxInFlight},
                {"calibrated_single_dispatch_ms", run->calibratedBatchDispatchMs},
                {"submitted", run->batchSubmitted.load()},
                {"completed", run->batchCompleted.load()},
                {"gate_batches_submitted", gateStats.batches},
                {"gate_batches_completed", gateStats.completed},
                {"gate_max_batches_ahead_of_frame", gateStats.maxBatchesAheadOfFrame},
            }},
        };

        const std::string output = report.dump(2) + "\n";
        if (!opt.outPath.empty()) {
            std::ofstream out(opt.outPath);
            require(out.good(), "Cannot write report to " + opt.outPath);
            out << output;
        }
        std::cout << output;
        return 0;
    } catch (const std::exception& ex) {
        std::cerr << "WP01 spike error: " << ex.what() << '\n';
        return 1;
    }
}
