#include "nodetool/realtime/custom_shader_gpu.h"

#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

#include <atomic>
#include <cstring>
#include <mutex>
#include <thread>
#include <type_traits>
#include <vector>

namespace nt::realtime {
namespace {

template <class T, auto release>
struct WgpuRelease {
    void operator()(T value) const noexcept {
        if (value) { release(value); }
    }
};

template <class T, auto release>
using Handle = std::unique_ptr<std::remove_pointer_t<T>, WgpuRelease<T, release>>;

using Instance = Handle<WGPUInstance, wgpuInstanceRelease>;
using Adapter = Handle<WGPUAdapter, wgpuAdapterRelease>;
using Device = Handle<WGPUDevice, wgpuDeviceRelease>;
using ShaderModule = Handle<WGPUShaderModule, wgpuShaderModuleRelease>;
using BindGroupLayout = Handle<WGPUBindGroupLayout, wgpuBindGroupLayoutRelease>;
using PipelineLayout = Handle<WGPUPipelineLayout, wgpuPipelineLayoutRelease>;
using RenderPipeline = Handle<WGPURenderPipeline, wgpuRenderPipelineRelease>;

WGPUStringView toWgpuView(std::string_view value) noexcept {
    return {value.data(), value.size()};
}

std::string fromWgpuView(WGPUStringView value) {
    if (!value.data) { return {}; }
    if (value.length == WGPU_STRLEN) { return std::string(value.data); }
    return std::string(value.data, value.length);
}

WGPUTextureFormat toWgpuFormat(RenderFormat value) noexcept {
    return value == RenderFormat::rgba16float ? WGPUTextureFormat_RGBA16Float : WGPUTextureFormat_RGBA8Unorm;
}

// Callback record outlives the device and instance so spontaneous or teardown
// callbacks never touch freed memory (native rule 13).
struct PrivateDeviceStatus {
    std::atomic<bool> lost{false};
    std::atomic<bool> uncapturedError{false};
    std::atomic<std::uint64_t> uncaptured{0};
    mutable std::mutex mutex; // guards reason and uncapturedMessage
    std::string reason;
    std::string uncapturedMessage;

    void markLost(std::string message) {
        {
            const std::lock_guard lock(mutex);
            if (lost.load(std::memory_order_relaxed)) { return; }
            reason = message.empty() ? std::string("GPU device lost") : std::move(message);
        }
        lost.store(true, std::memory_order_release);
    }

    void recordUncaptured(std::string message) {
        uncaptured.fetch_add(1, std::memory_order_relaxed);
        {
            const std::lock_guard lock(mutex);
            if (!uncapturedError.load(std::memory_order_relaxed)) {
                uncapturedMessage = message.empty() ? std::string("Uncaptured WebGPU error") : std::move(message);
            }
        }
        uncapturedError.store(true, std::memory_order_release);
    }

    std::string lostReason() const {
        if (!lost.load(std::memory_order_acquire)) { return {}; }
        const std::lock_guard lock(mutex);
        return reason;
    }

    std::string uncapturedReason() const {
        if (!uncapturedError.load(std::memory_order_acquire)) { return {}; }
        const std::lock_guard lock(mutex);
        return uncapturedMessage;
    }
};

void pushAllErrorScopes(WGPUDevice device) {
    // Pinned wgpu-native v29.0.1.1 panics ("invalid error filter") on
    // WGPUErrorFilter_Internal; Internal errors route to uncapturedErrorCallbackInfo
    // which latches PrivateDeviceStatus::uncapturedError and fails healthy().
    wgpuDevicePushErrorScope(device, WGPUErrorFilter_OutOfMemory);
    wgpuDevicePushErrorScope(device, WGPUErrorFilter_Validation);
}

std::string popSingleErrorScope(WGPUInstance instance, WGPUDevice device) {
    struct ScopeState {
        std::string message;
        std::atomic<bool> done{false};
    } scope;
    WGPUPopErrorScopeCallbackInfo cb{
        nullptr,
        WGPUCallbackMode_AllowProcessEvents,
        [](WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView message, void* user, void*) {
            auto& state = *static_cast<ScopeState*>(user);
            if (status != WGPUPopErrorScopeStatus_Success || type != WGPUErrorType_NoError) {
                state.message = fromWgpuView(message);
                if (state.message.empty()) {
                    state.message = "WebGPU error";
                }
            }
            state.done.store(true, std::memory_order_release);
        },
        &scope,
        nullptr,
    };
    wgpuDevicePopErrorScope(device, cb);
    while (!scope.done.load(std::memory_order_acquire)) {
        wgpuDevicePoll(device, false, nullptr);
        wgpuInstanceProcessEvents(instance);
        std::this_thread::yield();
    }
    return scope.message;
}

std::string popAllErrorScopes(WGPUInstance instance, WGPUDevice device) {
    const std::string validation = popSingleErrorScope(instance, device);
    const std::string oom = popSingleErrorScope(instance, device);
    if (!validation.empty()) { return validation; }
    if (!oom.empty()) { return "Out of memory: " + oom; }
    return {};
}

Adapter requestAdapter(WGPUInstance instance, bool forceFallback, std::string& error) {
    struct AdapterWait {
        Adapter adapter;
        std::string message;
        std::atomic<bool> done{false};
    } wait;
    WGPURequestAdapterOptions opts = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    opts.forceFallbackAdapter = forceFallback;
    WGPURequestAdapterCallbackInfo cb{
        nullptr,
        WGPUCallbackMode_AllowProcessEvents,
        [](WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView message, void* user, void*) {
            auto& state = *static_cast<AdapterWait*>(user);
            state.adapter.reset(adapter);
            if (status != WGPURequestAdapterStatus_Success) {
                state.message = fromWgpuView(message);
            }
            state.done.store(true, std::memory_order_release);
        },
        &wait,
        nullptr,
    };
    wgpuInstanceRequestAdapter(instance, &opts, cb);
    while (!wait.done.load(std::memory_order_acquire)) {
        wgpuInstanceProcessEvents(instance);
        std::this_thread::yield();
    }
    error = wait.message;
    return std::move(wait.adapter);
}

} // namespace

CustomShaderCapabilities customShaderCapabilities() noexcept {
    return CustomShaderCapabilities{
        CustomShaderCompileStrategy::PrivateDeviceValidationScope,
        false,
        false,
        "v29.0.1.1",
        "Pinned wgpu-native v29.0.1.1 stubs wgpuShaderModuleGetCompilationInfo and "
        "wgpuDeviceCreateRenderPipelineAsync with Rust unimplemented!(). Prepare-thread "
        "custom shader validation isolates validation error scopes on a dedicated private "
        "device (RT-F44) so no shared live device ever runs concurrent error scopes."
    };
}

// Prepare thread only. `status` is declared first so it outlives `device` and
// `instance` teardown callbacks (native rule 13).
struct CustomShaderCompiler::Storage {
    PrivateDeviceStatus status;
    Instance instance;
    Adapter adapter;
    Device device;
    bool usedSoftwareAdapter = false;

    Storage() = default;
    Storage(const Storage&) = delete;
    Storage& operator=(const Storage&) = delete;
    Storage(Storage&&) = delete;
    Storage& operator=(Storage&&) = delete;

    ~Storage() {
        if (device) {
            wgpuDeviceDestroy(device.get());
            wgpuDevicePoll(device.get(), false, nullptr);
        }
        if (instance) {
            wgpuInstanceProcessEvents(instance.get());
        }
    }
};

CustomShaderCompiler::CustomShaderCompiler(Key, std::unique_ptr<Storage> storage)
    : m_storage(std::move(storage)) {}

CustomShaderCompiler::~CustomShaderCompiler() = default;

std::unique_ptr<CustomShaderCompiler> CustomShaderCompiler::open(CustomShaderCompilerOptions options,
                                                                 std::string* error) {
    const auto fail = [error](const std::string& message) {
        if (error) { *error = message; }
        return std::unique_ptr<CustomShaderCompiler>{};
    };

    auto st = std::make_unique<Storage>();
    WGPUInstanceDescriptor id = WGPU_INSTANCE_DESCRIPTOR_INIT;
    st->instance.reset(wgpuCreateInstance(&id));
    if (!st->instance) {
        return fail("Failed to create private WebGPU instance for custom shader compilation");
    }

    std::string adapterErr;
    if (options.softwareAdapter) {
        st->adapter = requestAdapter(st->instance.get(), true, adapterErr);
        if (st->adapter) {
            st->usedSoftwareAdapter = true;
        } else if (options.allowHardwareFallback) {
            st->adapter = requestAdapter(st->instance.get(), false, adapterErr);
        }
    } else {
        st->adapter = requestAdapter(st->instance.get(), false, adapterErr);
    }
    if (!st->adapter) {
        return fail("No WebGPU adapter available for custom shader compilation: " + adapterErr);
    }

    struct DeviceWait {
        Device device;
        std::string message;
        std::atomic<bool> done{false};
    } devWait;

    // NOLINTNEXTLINE(clang-analyzer-optin.core.EnumCastOutOfRange): upstream webgpu.h macro
    WGPUDeviceDescriptor dd = WGPU_DEVICE_DESCRIPTOR_INIT;
    dd.label = toWgpuView("nodetool-custom-shader-prepare");
    dd.deviceLostCallbackInfo.mode = WGPUCallbackMode_AllowProcessEvents;
    dd.deviceLostCallbackInfo.userdata1 = &st->status;
    dd.deviceLostCallbackInfo.callback = [](WGPUDevice const*, WGPUDeviceLostReason reason,
                                            WGPUStringView message, void* user, void*) {
        if (reason == WGPUDeviceLostReason_CallbackCancelled) { return; }
        const std::string detail = fromWgpuView(message);
        static_cast<PrivateDeviceStatus*>(user)->markLost(
            detail.empty() ? "GPU device lost" : "GPU device lost: " + detail);
    };
    dd.uncapturedErrorCallbackInfo.userdata1 = &st->status;
    dd.uncapturedErrorCallbackInfo.callback = [](WGPUDevice const*, WGPUErrorType, WGPUStringView message, void* user, void*) {
        static_cast<PrivateDeviceStatus*>(user)->recordUncaptured(fromWgpuView(message));
    };

    WGPURequestDeviceCallbackInfo dc{
        nullptr,
        WGPUCallbackMode_AllowProcessEvents,
        [](WGPURequestDeviceStatus status, WGPUDevice value, WGPUStringView message, void* user, void*) {
            auto& state = *static_cast<DeviceWait*>(user);
            state.device.reset(value);
            if (status != WGPURequestDeviceStatus_Success) {
                state.message = fromWgpuView(message);
            }
            state.done.store(true, std::memory_order_release);
        },
        &devWait,
        nullptr,
    };

    wgpuAdapterRequestDevice(st->adapter.get(), &dd, dc);
    while (!devWait.done.load(std::memory_order_acquire)) {
        wgpuInstanceProcessEvents(st->instance.get());
        std::this_thread::yield();
    }
    if (!devWait.device) {
        return fail("Failed to create private WebGPU device for custom shader compilation: " + devWait.message);
    }
    st->device = std::move(devWait.device);
    return std::make_unique<CustomShaderCompiler>(Key{}, std::move(st));
}

bool CustomShaderCompiler::healthy() const noexcept {
    return m_storage && m_storage->device &&
           !m_storage->status.lost.load(std::memory_order_acquire) &&
           !m_storage->status.uncapturedError.load(std::memory_order_acquire);
}

bool CustomShaderCompiler::usingSoftwareAdapter() const noexcept {
    return m_storage && m_storage->usedSoftwareAdapter;
}

std::string CustomShaderCompiler::deviceLostReason() const {
    return m_storage ? m_storage->status.lostReason() : std::string{};
}

std::string CustomShaderCompiler::uncapturedErrorReason() const {
    return m_storage ? m_storage->status.uncapturedReason() : std::string{};
}

void CustomShaderCompiler::simulateDeviceLostForTest() {
    if (!m_storage || !m_storage->device) { return; }
    wgpuDeviceDestroy(m_storage->device.get());
    wgpuDevicePoll(m_storage->device.get(), false, nullptr);
    wgpuInstanceProcessEvents(m_storage->instance.get());
    if (!m_storage->status.lost.load(std::memory_order_acquire)) {
        m_storage->status.markLost("GPU device lost: destroyed");
    }
}

void CustomShaderCompiler::triggerUncapturedErrorForTest() {
    if (!m_storage || !m_storage->device) { return; }
    // Deliberately submit invalid WGSL with no error scope pushed so the
    // real wgpu-native uncapturedErrorCallbackInfo fires.
    WGPUShaderSourceWGSL wgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl.code = toWgpuView("fn broken() { let x = @@@; }");
    WGPUShaderModuleDescriptor smDesc = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    smDesc.nextInChain = &wgsl.chain;
    ShaderModule invalid(wgpuDeviceCreateShaderModule(m_storage->device.get(), &smDesc));
    (void)invalid;
    wgpuDevicePoll(m_storage->device.get(), false, nullptr);
    wgpuInstanceProcessEvents(m_storage->instance.get());
}

CustomShaderCompileResult CustomShaderCompiler::validate(const CustomShaderDefinition& definition,
                                                         RenderFormat targetFormat) {
    if (!healthy()) {
        const std::string lost = deviceLostReason();
        const std::string uncaptured = uncapturedErrorReason();
        const std::string reason = !lost.empty() ? lost : !uncaptured.empty() ? uncaptured : "Custom shader compiler device is unhealthy";
        return {false, CustomShaderDiagnostic{
            definition.node, 0, 0, 0, 0, false, false, reason
        }};
    }

    auto* instance = m_storage->instance.get();
    auto* device = m_storage->device.get();

    // RT-F44: private prepare-thread device; no other thread accesses this device
    // or its error scope stack. Push Validation, OutOfMemory, and Internal scopes.
    pushAllErrorScopes(device);

    WGPUShaderSourceWGSL wgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl.code = toWgpuView(definition.wgsl);
    WGPUShaderModuleDescriptor smDesc = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    smDesc.label = toWgpuView(definition.node);
    smDesc.nextInChain = &wgsl.chain;
    ShaderModule shader(wgpuDeviceCreateShaderModule(device, &smDesc));

    const std::string shaderErr = popAllErrorScopes(instance, device);
    if (!shaderErr.empty() || !shader) {
        return {false, mapCustomShaderError(
            definition.node,
            shaderErr.empty() ? "Shader module creation failed" : shaderErr,
            definition.sourceLineOffset,
            definition.sourceLineCount)};
    }

    pushAllErrorScopes(device);

    std::vector<WGPUBindGroupLayoutEntry> entries;
    if (definition.uniformSize > 0) {
        WGPUBindGroupLayoutEntry u = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
        u.binding = 0;
        u.visibility = WGPUShaderStage_Fragment;
        u.buffer.type = WGPUBufferBindingType_Uniform;
        u.buffer.hasDynamicOffset = true;
        u.buffer.minBindingSize = definition.uniformSize;
        entries.push_back(u);
    }
    {
        WGPUBindGroupLayoutEntry s = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
        s.binding = 1;
        s.visibility = WGPUShaderStage_Fragment;
        s.sampler.type = WGPUSamplerBindingType_Filtering;
        entries.push_back(s);
    }
    for (std::size_t i = 0; i < definition.inputs.size(); ++i) {
        WGPUBindGroupLayoutEntry t = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
        t.binding = static_cast<std::uint32_t>(i + 2);
        t.visibility = WGPUShaderStage_Fragment;
        t.texture.sampleType = WGPUTextureSampleType_Float;
        t.texture.viewDimension = WGPUTextureViewDimension_2D;
        entries.push_back(t);
    }

    WGPUBindGroupLayoutDescriptor bglDesc = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
    bglDesc.entryCount = entries.size();
    bglDesc.entries = entries.data();
    BindGroupLayout bgl(wgpuDeviceCreateBindGroupLayout(device, &bglDesc));

    WGPUPipelineLayoutDescriptor plDesc = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    WGPUBindGroupLayout rawBgl = bgl.get();
    plDesc.bindGroupLayoutCount = bgl ? 1u : 0u;
    plDesc.bindGroupLayouts = bgl ? &rawBgl : nullptr;
    PipelineLayout pl(wgpuDeviceCreatePipelineLayout(device, &plDesc));

    WGPUColorTargetState colorTarget = WGPU_COLOR_TARGET_STATE_INIT;
    colorTarget.format = toWgpuFormat(targetFormat);
    WGPUFragmentState fs = WGPU_FRAGMENT_STATE_INIT;
    fs.module = shader.get();
    fs.entryPoint = toWgpuView(definition.entryPoint);
    fs.targetCount = 1;
    fs.targets = &colorTarget;

    WGPURenderPipelineDescriptor rpDesc = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    rpDesc.label = toWgpuView(definition.node);
    rpDesc.layout = pl.get();
    rpDesc.vertex.module = shader.get();
    rpDesc.vertex.entryPoint = toWgpuView(definition.vertexEntryPoint);
    rpDesc.fragment = &fs;
    RenderPipeline rp(wgpuDeviceCreateRenderPipeline(device, &rpDesc));

    const std::string pipelineErr = popAllErrorScopes(instance, device);
    if (!pipelineErr.empty() || !rp) {
        return {false, mapCustomShaderError(
            definition.node,
            pipelineErr.empty() ? "Render pipeline creation failed" : pipelineErr,
            definition.sourceLineOffset,
            definition.sourceLineCount)};
    }

    if (!healthy()) {
        const std::string lost = deviceLostReason();
        const std::string uncaptured = uncapturedErrorReason();
        return {false, CustomShaderDiagnostic{
            definition.node, 0, 0, 0, 0, false, false,
            !lost.empty() ? lost : !uncaptured.empty() ? uncaptured : "Custom shader compiler device failed"
        }};
    }
    return {true, std::nullopt};
}

CustomShaderCompileResult CustomShaderCompiler::validatePlan(const Plan& plan, const Registry& registry) {
    try {
        const auto loaded = loadPlan(plan.dump(), registry);
        if (!loaded.plan) {
            const Diagnostic err = loaded.error.value_or(Diagnostic{"$plan", "structure", "Malformed plan"});
            const std::string detail = err.detail.empty() ? (err.reason + ": invalid plan") : err.detail;
            return {false, CustomShaderDiagnostic{
                err.node, 0, 0, 0, 0, false, false, detail
            }};
        }
        const auto& validated = *loaded.plan;
        std::unordered_map<std::string, ModuleDefinition> customModules;
        std::unordered_map<std::string, CustomShaderDefinition> definitions;
        if (const auto err = extractCustomShaders(validated, registry, customModules, &definitions)) {
            return {false, CustomShaderDiagnostic{
                err->node, 0, 0, 0, 0, false, false, err->detail
            }};
        }
        if (definitions.empty()) {
            return {true, std::nullopt};
        }

        for (const auto& pass : validated["render"]["passes"]) {
            const auto module = pass["module"].get<std::string>();
            const auto found = definitions.find(module);
            if (found == definitions.end()) { continue; }
            const RenderFormat fmt = pass["output"]["format"] == "rgba16float"
                ? RenderFormat::rgba16float
                : RenderFormat::rgba8unorm;
            const auto result = validate(found->second, fmt);
            if (!result.ok) {
                return result;
            }
        }
        return {true, std::nullopt};
    } catch (const std::exception& error) {
        return {false, CustomShaderDiagnostic{
            "$plan", 0, 0, 0, 0, false, false, error.what()
        }};
    }
}

} // namespace nt::realtime
