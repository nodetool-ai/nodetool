#pragma once
// Prepare-thread GPU compilation and validation of custom WGSL fragment shaders
// (realtime design sections 9.2, 9.6, 18 R7, RT-F44). Built only when
// NT_REALTIME_OFFLINE_GPU=ON so core builds stay free of GPU SDK dependencies.
#include "custom_shader.h"
#include "render.h"

#include <memory>
#include <optional>
#include <string>
#include <string_view>

namespace nt::realtime {

// Compilation strategy chosen for the pinned wgpu-native release (RT-F44).
enum class CustomShaderCompileStrategy {
    // Pinned wgpu-native v29.0.1.1 exports wgpuShaderModuleGetCompilationInfo
    // and wgpuDeviceCreateRenderPipelineAsync only as Rust `unimplemented!()`
    // stubs (src/unimplemented.rs). Calling them aborts. Prepare-thread
    // validation therefore runs on a dedicated private device with synchronous
    // validation error scopes so no shared live device ever sees concurrent
    // device-wide error scopes (design 9.2 rule 4, RT-F44).
    PrivateDeviceValidationScope,
};

struct CustomShaderCapabilities {
    CustomShaderCompileStrategy strategy = CustomShaderCompileStrategy::PrivateDeviceValidationScope;
    bool hasShaderCompilationInfo = false;
    bool hasAsyncRenderPipeline = false;
    std::string_view wgpuPinnedVersion = "v29.0.1.1";
    std::string_view limitationNote;
};

// Pure query describing the active wgpu-native compilation capabilities.
CustomShaderCapabilities customShaderCapabilities() noexcept;

struct CustomShaderCompilerOptions {
    bool softwareAdapter = true;
    // When true and no software fallback adapter exists on this platform (for
    // example macOS Metal), fall back to the default adapter.
    bool allowHardwareFallback = false;
};

struct CustomShaderCompileResult {
    bool ok = false;
    std::optional<CustomShaderDiagnostic> error;
};

// Prepare-thread-only custom WGSL fragment shader compiler and validator.
// Owns a dedicated private WGPUInstance/WGPUAdapter/WGPUDevice and its
// DeviceLostSignal so validation error scopes never touch a shared live device
// (RT-F44) and device loss on the validation device is isolated (RT-R7).
// Destroyed on the prepare thread after all validation calls complete.
class CustomShaderCompiler {
    struct Storage;
    struct Key { explicit Key() = default; };

public:
    static std::unique_ptr<CustomShaderCompiler> open(CustomShaderCompilerOptions options = {},
                                                      std::string* error = nullptr);
    CustomShaderCompiler(Key, std::unique_ptr<Storage> storage);
    ~CustomShaderCompiler();
    CustomShaderCompiler(const CustomShaderCompiler&) = delete;
    CustomShaderCompiler& operator=(const CustomShaderCompiler&) = delete;

    // Validate and compile one custom WGSL fragment shader definition into a
    // render pipeline targeting `targetFormat`. Errors map back to user source
    // line/column via `mapCustomShaderError`.
    CustomShaderCompileResult validate(const CustomShaderDefinition& definition,
                                       RenderFormat targetFormat = RenderFormat::rgba8unorm);

    // Validate all custom shader passes declared in `plan`. Defensively runs
    // canonical `loadPlan` validation first so malformed plans return a
    // structured diagnostic instead of throwing.
    CustomShaderCompileResult validatePlan(const Plan& plan, const Registry& registry);

    bool healthy() const noexcept;
    bool usingSoftwareAdapter() const noexcept;
    std::string deviceLostReason() const;
    std::string uncapturedErrorReason() const;

    // Tests only (RT-R7): destroys the private device via wgpuDeviceDestroy and
    // polls events. Note: pinned wgpu-native v29.0.1.1 does not invoke
    // deviceLostCallbackInfo on wgpuDeviceDestroy, so the status record is
    // marked lost after polling.
    void simulateDeviceLostForTest();

    // Tests only (A10): triggers a real uncaptured WebGPU error on the private
    // device outside any error scope so uncapturedErrorCallbackInfo runs.
    void triggerUncapturedErrorForTest();

private:
    std::unique_ptr<Storage> m_storage;
};

} // namespace nt::realtime
