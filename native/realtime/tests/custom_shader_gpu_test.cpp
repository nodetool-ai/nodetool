// Real-GPU tests for WP21 custom WGSL fragment shaders (RT-F44, RT-R7):
// 1. Pinned wgpu-native v29.0.1.1 capability reporting (RT-F44).
// 2. Custom WGSL fragment shader frame goldens with time, resolution, params,
//    and bound texture inputs (+ pixel-mutation & shader-mutation negative controls).
// 3. Prepare-thread custom shader error compilation: syntax error on user line 3,
//    type error on user line 4, and missing fragment() epilogue error report mapped
//    line numbers on the exact graph node while the active previous plan keeps
//    running uninterrupted.
// 4. Device-lost recovery (RT-R7): both OfflineGpu recovery after real
//    wgpuDeviceDestroy and live RenderLoop + WgpuHeadlessBackend + LiveSession
//    audio continuity + full device recreation recovery.
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/custom_shader.h"
#include "nodetool/realtime/custom_shader_gpu.h"
#include "nodetool/realtime/live_session.h"
#include "nodetool/realtime/offline_gpu.h"
#include "nodetool/realtime/render_loop.h"
#include "nodetool/realtime/wgpu_surface_presenter.h"

#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace {
using namespace nt::realtime;

void require(bool condition, const std::string& message) {
    if (!condition) { throw std::runtime_error(message); }
}

constexpr const char* kEmptyCatalog = R"({"format":1,"modules":{}})";

std::string wrapSnippet(const std::string& userSource,
                        std::uint32_t& sourceLineOffset,
                        std::uint32_t& sourceLineCount) {
    const std::string preamble =
        "struct CustomVertexOutput {\n"
        "  @builtin(position) position: vec4f,\n"
        "  @location(0) uv: vec2f,\n"
        "};\n"
        "\n"
        "@vertex\n"
        "fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> CustomVertexOutput {\n"
        "  var positions = array<vec2f, 3>(\n"
        "    vec2f(-1.0, -1.0),\n"
        "    vec2f( 3.0, -1.0),\n"
        "    vec2f(-1.0,  3.0),\n"
        "  );\n"
        "  let pos = positions[vertexIndex];\n"
        "  var out: CustomVertexOutput;\n"
        "  out.position = vec4f(pos, 0.0, 1.0);\n"
        "  out.uv = vec2f((pos.x + 1.0) * 0.5, (1.0 - pos.y) * 0.5);\n"
        "  return out;\n"
        "}\n"
        "\n"
        "struct CustomUniforms {\n"
        "  time: f32,\n"
        "  dt: f32,\n"
        "  resolution: vec2f,\n"
        "  beats: f32,\n"
        "  frame: f32,\n"
        "  param0: f32,\n"
        "  param1: f32,\n"
        "  param2: f32,\n"
        "  param3: f32,\n"
        "  color: vec4f,\n"
        "};\n"
        "\n"
        "@group(0) @binding(0) var<uniform> uniforms: CustomUniforms;\n"
        "@group(0) @binding(1) var linearSampler: sampler;\n"
        "@group(0) @binding(2) var image0: texture_2d<f32>;\n"
        "\n";
    sourceLineOffset = countWgslLines(preamble) - 1;
    sourceLineCount = countWgslLines(userSource);
    const std::string epilogue =
        "\n\n@fragment\n"
        "fn fs_main(in: CustomVertexOutput) -> @location(0) vec4f {\n"
        "  return fragment(in.uv);\n"
        "}";
    return preamble + userSource + epilogue;
}

struct CustomFixture {
    Plan plan;
    Registry registry;
    std::vector<ControlValue> registers;
    std::vector<std::uint64_t> slotVersions;

    static CustomFixture create(const std::string& nodeId,
                                const std::string& moduleName,
                                const std::string& userSource,
                                bool bindImage0,
                                double timeVal,
                                double param0Val,
                                std::array<double, 4> colorVal = {1.0, 1.0, 1.0, 1.0},
                                unsigned width = 4,
                                unsigned height = 4) {
        CustomFixture f;
        registerControlOperations(f.registry);
        std::uint32_t offset = 0;
        std::uint32_t count = 0;
        const std::string wgsl = wrapSnippet(userSource, offset, count);

        auto addReg = [&](const std::string& name, std::vector<double> vals) {
            const unsigned idx = static_cast<unsigned>(f.registers.size());
            ControlValue cv{};
            cv.width = static_cast<unsigned>(vals.size());
            for (unsigned i = 0; i < cv.width; ++i) { cv.lanes[i] = vals[i]; }
            f.registers.push_back(cv);
            return Plan{
                {"node", name}, {"op", "constant"}, {"domain", "render"},
                {"out", idx}, {"in", Plan::array()}, {"values", vals}
            };
        };

        Plan ops = Plan::array();
        ops.push_back(addReg("u_time", {timeVal}));
        ops.push_back(addReg("u_dt", {1.0 / 60.0}));
        ops.push_back(addReg("u_res", {static_cast<double>(width), static_cast<double>(height)}));
        ops.push_back(addReg("u_beats", {timeVal * 2.0}));
        ops.push_back(addReg("u_frame", {0.0}));
        ops.push_back(addReg("u_p0", {param0Val}));
        ops.push_back(addReg("u_p1", {0.0}));
        ops.push_back(addReg("u_p2", {0.0}));
        ops.push_back(addReg("u_p3", {0.0}));
        ops.push_back(addReg("u_color", {colorVal[0], colorVal[1], colorVal[2], colorVal[3]}));

        Plan slots = Plan::array();
        Plan inputs = Plan::object();
        if (bindImage0) {
            slots.push_back({
                {"id", "slot_image0"}, {"kind", "texture"}, {"source", "fixture"},
                {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "session"}}}, {"colorSpace", "linear"}, {"alpha", "premultiplied"}}}
            });
            inputs["image0"] = "slot_image0";
            f.slotVersions.push_back(0);
        }

        f.plan = {
            {"schemaVersion", 1},
            {"revision", 1},
            {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", width}, {"height", height}, {"seed", 7}}},
            {"params", Plan::array()},
            {"slots", slots},
            {"control", {{"registers", f.registers.size()}, {"ops", ops}, {"stateful", Plan::array()}}},
            {"render", {
                {"customShaders", {{
                    {"module", moduleName},
                    {"node", nodeId},
                    {"source", userSource},
                    {"wgsl", wgsl},
                    {"vertexEntryPoint", "vs_main"},
                    {"entryPoint", "fs_main"},
                    {"sourceLineOffset", offset},
                    {"sourceLineCount", count},
                    {"inputs", {{{"name", "image0"}, {"colorSpace", "linear"}, {"alpha", "premultiplied"}, {"optional", true}}}},
                    {"uniforms", {
                        {{"name", "time"}, {"type", "f32"}, {"offset", 0}},
                        {{"name", "dt"}, {"type", "f32"}, {"offset", 4}},
                        {{"name", "resolution"}, {"type", "vec2f"}, {"offset", 8}},
                        {{"name", "beats"}, {"type", "f32"}, {"offset", 16}},
                        {{"name", "frame"}, {"type", "f32"}, {"offset", 20}},
                        {{"name", "param0"}, {"type", "f32"}, {"offset", 24}},
                        {{"name", "param1"}, {"type", "f32"}, {"offset", 28}},
                        {{"name", "param2"}, {"type", "f32"}, {"offset", 32}},
                        {{"name", "param3"}, {"type", "f32"}, {"offset", 36}},
                        {{"name", "color"}, {"type", "vec4f"}, {"offset", 48}}
                    }},
                    {"uniformSize", 64}
                }}},
                {"passes", {{
                    {"node", nodeId},
                    {"module", moduleName},
                    {"inputs", inputs},
                    {"uniforms", {0, 1, 2, 3, 4, 5, 6, 7, 8, 9}},
                    {"retention", "volatile"},
                    {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "session"}}}, {"colorSpace", "linear"}, {"alpha", "premultiplied"}}}
                }}},
                {"present", {{"source", nodeId}, {"colorSpace", "linear"}}}
            }},
            {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}}
        };
        return f;
    }
};

OfflineGpuOptions selectAdapterOptions() {
    // Prefer software adapter (Lavapipe/WARP) when present; fall back to default
    // hardware adapter on platforms without a fallback adapter (macOS Metal).
    std::string err;
    auto probe = CustomShaderCompiler::open({true, false}, &err);
    OfflineGpuOptions opts;
    opts.softwareAdapter = (probe != nullptr);
    return opts;
}

std::vector<std::byte> readFrame(OfflineGpu& gpu, std::uint64_t expectedFrame) {
    std::vector<std::byte> pixels(gpu.readbackBytes());
    std::uint64_t frame = 0;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
    while (std::chrono::steady_clock::now() < deadline) {
        require(gpu.poll(), "GPU poll failed while waiting for readback");
        if (gpu.takeReadback(pixels, frame)) {
            require(frame == expectedFrame, "Unexpected readback frame index");
            return pixels;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    throw std::runtime_error("Timed out waiting for custom shader readback");
}

void assertSolidGolden(const std::vector<std::byte>& pixels, std::array<unsigned, 4> expected, unsigned width = 4, unsigned height = 4) {
    require(pixels.size() == static_cast<std::size_t>(width) * height * 4, "Unexpected readback byte count");
    for (std::size_t i = 0; i < pixels.size(); ++i) {
        const int actual = std::to_integer<int>(pixels[i]);
        const int want = static_cast<int>(expected[i % 4]);
        if (std::abs(actual - want) > 1) {
            throw std::runtime_error("Pixel byte " + std::to_string(i) + ": got " + std::to_string(actual) + ", expected " + std::to_string(want));
        }
    }
}

void testCapabilities() {
    const auto caps = customShaderCapabilities();
    require(caps.strategy == CustomShaderCompileStrategy::PrivateDeviceValidationScope, "Expected private-device validation scope strategy");
    require(!caps.hasShaderCompilationInfo, "Pinned wgpu-native v29.0.1.1 does not implement wgpuShaderModuleGetCompilationInfo");
    require(!caps.hasAsyncRenderPipeline, "Pinned wgpu-native v29.0.1.1 does not implement wgpuDeviceCreateRenderPipelineAsync");
    require(caps.wgpuPinnedVersion == "v29.0.1.1", "Unexpected pinned wgpu-native version");
    require(!caps.limitationNote.empty(), "Limitation note must be documented");
}

void testCustomShaderFrameGoldensAndNegativeControls(const OfflineGpuOptions& gpuOpts) {
    // Custom WGSL fragment shader reading time, resolution, param0, color, and bound image0.
    const std::string shaderSrc =
        "fn fragment(uv: vec2f) -> vec4f {\n"
        "  let tex = textureSample(image0, linearSampler, uv);\n"
        "  let r = clamp(uniforms.time, 0.0, 1.0);\n"
        "  let g = clamp(uniforms.param0 * tex.g, 0.0, 1.0);\n"
        "  let b = clamp(uniforms.resolution.x / 16.0, 0.0, 1.0);\n"
        "  return vec4f(r, g, b, 1.0) * uniforms.color;\n"
        "}";
    auto fixture = CustomFixture::create(
        "custom_fx", "custom:custom_fx@0001000100010001", shaderSrc, true, 0.5, 0.5, {1.0, 1.0, 1.0, 1.0}, 4, 4);

    auto prepared = OfflineGpu::prepare(fixture.plan, fixture.registry, kEmptyCatalog, gpuOpts);
    require(prepared.gpu != nullptr, "Custom shader prepare failed: " + (prepared.error ? prepared.error->detail : ""));

    // Upload a solid green slot image (R=0, G=128/255 ~= 0.502, B=0, A=255).
    std::vector<std::byte> slotPixels(std::size_t{4} * 4 * 4);
    for (std::size_t i = 0; i < 16; ++i) {
        slotPixels[i * 4 + 0] = std::byte{0};
        slotPixels[i * 4 + 1] = std::byte{128};
        slotPixels[i * 4 + 2] = std::byte{0};
        slotPixels[i * 4 + 3] = std::byte{255};
    }
    require(prepared.gpu->uploadSlot(0, slotPixels), "Slot upload failed");
    ++fixture.slotVersions[0];

    // Frame 0: time=0.5 -> R=128, param0*tex.g = 0.5*0.502 ~= 64, res.x/16 = 4/16 = 0.25 -> B=64, A=255.
    require(prepared.gpu->render({fixture.registers, fixture.slotVersions, true, false}, true).readbackQueued, "Frame 0 rejected");
    const auto frame0 = readFrame(*prepared.gpu, 0);
    const std::array<unsigned, 4> expected0{128, 64, 64, 255};
    assertSolidGolden(frame0, expected0);

    // Frame 1: update time=0.25, param0=1.0 -> R=64, G=128, B=64, A=255.
    fixture.registers[0].lanes[0] = 0.25;
    fixture.registers[5].lanes[0] = 1.0;
    require(prepared.gpu->render({fixture.registers, fixture.slotVersions, true, false}, true).readbackQueued, "Frame 1 rejected");
    const auto frame1 = readFrame(*prepared.gpu, 1);
    assertSolidGolden(frame1, {64, 128, 64, 255});

    // Negative control 1: mutated pixel must fail golden comparator.
    {
        auto mutated = frame0;
        mutated[0] = std::byte{0};
        bool rejected = false;
        try { assertSolidGolden(mutated, expected0); } catch (const std::runtime_error&) { rejected = true; }
        require(rejected, "Negative control failed: mutated pixel passed golden comparator");
    }

    // Negative control 2: mutated WGSL shader (swapping R and B) must fail original golden.
    {
        const std::string mutatedSrc =
            "fn fragment(uv: vec2f) -> vec4f {\n"
            "  let tex = textureSample(image0, linearSampler, uv);\n"
            "  let r = clamp(uniforms.resolution.x / 16.0, 0.0, 1.0);\n"
            "  let g = clamp(uniforms.param0 * tex.g, 0.0, 1.0);\n"
            "  let b = clamp(uniforms.time, 0.0, 1.0);\n"
            "  return vec4f(r, g, b, 1.0) * uniforms.color;\n"
            "}";
        auto mutatedFixture = CustomFixture::create(
            "custom_fx", "custom:custom_fx@0002000200020002", mutatedSrc, true, 0.5, 0.5, {1.0, 1.0, 1.0, 1.0}, 4, 4);
        auto mutatedPrep = OfflineGpu::prepare(mutatedFixture.plan, mutatedFixture.registry, kEmptyCatalog, gpuOpts);
        require(mutatedPrep.gpu != nullptr, "Mutated shader prepare failed");
        require(mutatedPrep.gpu->uploadSlot(0, slotPixels), "Mutated slot upload failed");
        ++mutatedFixture.slotVersions[0];
        require(mutatedPrep.gpu->render({mutatedFixture.registers, mutatedFixture.slotVersions, true, false}, true).readbackQueued,
                "Mutated shader frame rejected");
        const auto mutatedPixels = readFrame(*mutatedPrep.gpu, 0);
        bool rejected = false;
        try { assertSolidGolden(mutatedPixels, expected0); } catch (const std::runtime_error&) { rejected = true; }
        require(rejected, "Negative control failed: mutated WGSL output matched original golden");
    }
}

void testErrorKeepsPreviousPlanAndMapsLineNumber(const OfflineGpuOptions& gpuOpts) {
    // Active plan rev 1: solid red.
    const std::string rev1Src =
        "fn fragment(uv: vec2f) -> vec4f {\n"
        "  return vec4f(1.0, 0.0, 0.0, 1.0);\n"
        "}";
    auto rev1 = CustomFixture::create("my_shader", "custom:my_shader@rev1000000000001", rev1Src, false, 0.0, 0.0);
    auto activePrep = OfflineGpu::prepare(rev1.plan, rev1.registry, kEmptyCatalog, gpuOpts);
    require(activePrep.gpu != nullptr, "Rev 1 prepare failed");
    std::unique_ptr<OfflineGpu> activePlan = std::move(activePrep.gpu);

    require(activePlan->render({rev1.registers, rev1.slotVersions, true, false}, true).readbackQueued, "Rev 1 frame 0 failed");
    assertSolidGolden(readFrame(*activePlan, 0), {255, 0, 0, 255});

    // Open dedicated prepare-thread CustomShaderCompiler (RT-F44 private device).
    std::string compilerErr;
    auto compiler = CustomShaderCompiler::open({gpuOpts.softwareAdapter, true}, &compilerErr);
    require(compiler != nullptr, "CustomShaderCompiler::open failed: " + compilerErr);

    // Candidate plan rev 2a: syntax error on user line 3 (missing ';' / bad token).
    const std::string syntaxErrSrc =
        "fn fragment(uv: vec2f) -> vec4f {\n"
        "  let a = 1.0;\n"
        "  let b = @@@;\n"
        "  return vec4f(a, 0.0, 0.0, 1.0);\n"
        "}";
    auto rev2a = CustomFixture::create("my_shader", "custom:my_shader@rev2a00000000001", syntaxErrSrc, false, 0.0, 0.0);
    {
        const auto check = compiler->validatePlan(rev2a.plan, rev2a.registry);
        if (check.ok || !check.error.has_value()) { throw std::runtime_error("Syntax-error shader unexpectedly compiled"); }
        const auto& err = *check.error;
        require(err.node == "my_shader", "Error reported on wrong node: " + err.node);
        require(err.mapped && err.inUserSource, "Syntax error line was not mapped: " + err.message);
        require(err.sourceLine == 3,
                "Expected syntax error on user line 3, got line " + std::to_string(err.sourceLine) + " (" + err.message + ")");

        // OfflineGpu::prepare must reject identically with mapped line 3 on node `my_shader`.
        auto candidate = OfflineGpu::prepare(rev2a.plan, rev2a.registry, kEmptyCatalog, gpuOpts);
        if (candidate.gpu != nullptr || !candidate.error.has_value()) { throw std::runtime_error("OfflineGpu accepted invalid syntax shader"); }
        const auto& candErr = *candidate.error;
        require(candErr.node == "my_shader" && candErr.reason == "custom_shader",
                "OfflineGpu diagnostic node/reason mismatch: " + candErr.node + "/" + candErr.reason);
        require(candErr.detail.find("line 3") != std::string::npos,
                "OfflineGpu diagnostic missing mapped line 3: " + candErr.detail);
    }

    // Active plan rev 1 MUST keep running uninterrupted after rev 2a failed!
    require(activePlan->healthy(), "Active plan lost health after rejected candidate");
    require(activePlan->render({rev1.registers, rev1.slotVersions, true, false}, true).readbackQueued,
            "Active plan rev 1 failed after rejected syntax-error candidate");
    assertSolidGolden(readFrame(*activePlan, 1), {255, 0, 0, 255});

    // Candidate plan rev 2b: WGSL type error on user line 4.
    const std::string typeErrSrc =
        "fn fragment(uv: vec2f) -> vec4f {\n"
        "  let a: f32 = uv.x;\n"
        "  let b: f32 = uv.y;\n"
        "  let bad: f32 = vec2f(a, b);\n"
        "  return vec4f(bad, 0.0, 0.0, 1.0);\n"
        "}";
    auto rev2b = CustomFixture::create("my_shader", "custom:my_shader@rev2b00000000001", typeErrSrc, false, 0.0, 0.0);
    {
        const auto check = compiler->validatePlan(rev2b.plan, rev2b.registry);
        if (check.ok || !check.error.has_value()) { throw std::runtime_error("Type-error shader unexpectedly compiled"); }
        const auto& err = *check.error;
        require(err.node == "my_shader", "Type error reported on wrong node");
        require(err.mapped && err.inUserSource, "Type error line was not mapped: " + err.message);
        require(err.sourceLine == 4,
                "Expected type error on user line 4, got line " + std::to_string(err.sourceLine) + " (" + err.message + ")");
    }

    // Candidate plan rev 2c: missing `fn fragment` lands in wrapper epilogue.
    const std::string missingEntrySrc =
        "fn helper(uv: vec2f) -> vec4f {\n"
        "  return vec4f(0.0, 0.0, 1.0, 1.0);\n"
        "}";
    auto rev2c = CustomFixture::create("my_shader", "custom:my_shader@rev2c00000000001", missingEntrySrc, false, 0.0, 0.0);
    {
        const auto check = compiler->validatePlan(rev2c.plan, rev2c.registry);
        if (check.ok || !check.error.has_value()) { throw std::runtime_error("Missing-fragment shader unexpectedly compiled"); }
        const auto& err = *check.error;
        require(err.node == "my_shader", "Missing-fragment error reported on wrong node");
        require(err.message.find("wrapper epilogue") != std::string::npos || err.mapped,
                "Missing-fragment diagnostic should map cleanly: " + err.message);
    }

    // Active plan rev 1 STILL runs cleanly.
    require(activePlan->render({rev1.registers, rev1.slotVersions, true, false}, true).readbackQueued,
            "Active plan rev 1 failed after rejected candidates");
    assertSolidGolden(readFrame(*activePlan, 2), {255, 0, 0, 255});

    // Candidate plan rev 3: valid green shader swaps in and replaces active plan.
    const std::string rev3Src =
        "fn fragment(uv: vec2f) -> vec4f {\n"
        "  return vec4f(0.0, 1.0, 0.0, 1.0);\n"
        "}";
    auto rev3 = CustomFixture::create("my_shader", "custom:my_shader@rev3000000000001", rev3Src, false, 0.0, 0.0);
    require(compiler->validatePlan(rev3.plan, rev3.registry).ok, "Rev 3 validation failed");
    auto rev3Prep = OfflineGpu::prepare(rev3.plan, rev3.registry, kEmptyCatalog, gpuOpts);
    require(rev3Prep.gpu != nullptr, "Rev 3 prepare failed");
    activePlan = std::move(rev3Prep.gpu);
    require(activePlan->render({rev3.registers, rev3.slotVersions, true, false}, true).readbackQueued, "Rev 3 frame 0 failed");
    assertSolidGolden(readFrame(*activePlan, 0), {0, 255, 0, 255});
}

template <typename T, void (*ReleaseFn)(T)>
class WgpuHandle {
public:
    WgpuHandle() = default;
    explicit WgpuHandle(T v) noexcept : m_v(v) {}
    ~WgpuHandle() { reset(); }
    WgpuHandle(const WgpuHandle&) = delete;
    WgpuHandle& operator=(const WgpuHandle&) = delete;
    WgpuHandle(WgpuHandle&& o) noexcept : m_v(o.m_v) { o.m_v = nullptr; }
    WgpuHandle& operator=(WgpuHandle&& o) noexcept {
        if (this != &o) { reset(); m_v = o.m_v; o.m_v = nullptr; }
        return *this;
    }
    T get() const noexcept { return m_v; }
    explicit operator bool() const noexcept { return m_v != nullptr; }
    void reset(T v = nullptr) noexcept {
        if (m_v) { ReleaseFn(m_v); }
        m_v = v;
    }
private:
    T m_v = nullptr;
};

struct LiveDeviceBundle {
    std::shared_ptr<DeviceLostSignal> lost = std::make_shared<DeviceLostSignal>();
    WgpuHandle<WGPUInstance, wgpuInstanceRelease> instance;
    WgpuHandle<WGPUAdapter, wgpuAdapterRelease> adapter;
    WgpuHandle<WGPUDevice, wgpuDeviceRelease> device;
    WgpuHandle<WGPUQueue, wgpuQueueRelease> queue;
    WgpuHandle<WGPURenderPipeline, wgpuRenderPipelineRelease> pipeline;

    WgpuSharedDeviceContext context() const {
        return {instance.get(), adapter.get(), device.get(), queue.get(), DeviceLostSignal::reasonSource(lost)};
    }
};

LiveDeviceBundle openLiveDeviceWithCustomShader(bool preferSoftware) {
    LiveDeviceBundle b;
    WGPUInstanceDescriptor id = WGPU_INSTANCE_DESCRIPTOR_INIT;
    b.instance.reset(wgpuCreateInstance(&id));
    require(bool(b.instance), "wgpuCreateInstance failed");

    auto tryAdapter = [&](bool fallback) -> WGPUAdapter {
        struct Wait { bool done = false; WGPUAdapter a = nullptr; } w;
        WGPURequestAdapterOptions ao = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
        ao.forceFallbackAdapter = fallback;
        WGPURequestAdapterCallbackInfo cb{
            nullptr,
            WGPUCallbackMode_AllowProcessEvents,
            [](WGPURequestAdapterStatus status, WGPUAdapter a, WGPUStringView, void* ud, void*) {
                auto* s = static_cast<Wait*>(ud);
                s->done = true;
                if (status == WGPURequestAdapterStatus_Success) { s->a = a; }
            },
            &w,
            nullptr,
        };
        wgpuInstanceRequestAdapter(b.instance.get(), &ao, cb);
        while (!w.done) { wgpuInstanceProcessEvents(b.instance.get()); }
        return w.a;
    };

    WGPUAdapter rawAdapter = preferSoftware ? tryAdapter(true) : nullptr;
    if (!rawAdapter) { rawAdapter = tryAdapter(false); }
    require(rawAdapter != nullptr, "No WebGPU adapter available for live device-lost test");
    b.adapter.reset(rawAdapter);

    struct DevWait { bool done = false; WGPUDevice d = nullptr; } dw;
    // NOLINTNEXTLINE(clang-analyzer-optin.core.EnumCastOutOfRange): upstream webgpu.h macro
    WGPUDeviceDescriptor dd = WGPU_DEVICE_DESCRIPTOR_INIT;
    dd.label = {"wp21-device-lost-test", WGPU_STRLEN};
    DeviceLostSignal::attach(&dd, *b.lost);
    WGPURequestDeviceCallbackInfo dcb{
        nullptr,
        WGPUCallbackMode_AllowProcessEvents,
        [](WGPURequestDeviceStatus status, WGPUDevice d, WGPUStringView, void* ud, void*) {
            auto* s = static_cast<DevWait*>(ud);
            s->done = true;
            if (status == WGPURequestDeviceStatus_Success) { s->d = d; }
        },
        &dw,
        nullptr,
    };
    wgpuAdapterRequestDevice(b.adapter.get(), &dd, dcb);
    while (!dw.done) { wgpuInstanceProcessEvents(b.instance.get()); }
    require(dw.d != nullptr, "wgpuAdapterRequestDevice failed");
    b.device.reset(dw.d);
    b.queue.reset(wgpuDeviceGetQueue(b.device.get()));
    require(bool(b.queue), "wgpuDeviceGetQueue failed");

    // Compile a minimal custom WGSL fragment shader pipeline on this device.
    constexpr const char* kLiveWgsl = R"(
@vertex
fn vs_main(@builtin(vertex_index) idx: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[idx], 0.0, 1.0);
}
fn fragment() -> vec4f {
  return vec4f(0.25, 0.5, 0.75, 1.0);
}
@fragment
fn fs_main() -> @location(0) vec4f {
  return fragment();
}
)";
    WGPUShaderSourceWGSL wgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl.code = {kLiveWgsl, WGPU_STRLEN};
    WGPUShaderModuleDescriptor smd = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    smd.nextInChain = &wgsl.chain;
    WgpuHandle<WGPUShaderModule, wgpuShaderModuleRelease> mod(wgpuDeviceCreateShaderModule(b.device.get(), &smd));
    require(bool(mod), "Failed to compile live custom WGSL shader");

    WGPUPipelineLayoutDescriptor pld = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    WgpuHandle<WGPUPipelineLayout, wgpuPipelineLayoutRelease> pl(wgpuDeviceCreatePipelineLayout(b.device.get(), &pld));
    WGPUColorTargetState color = WGPU_COLOR_TARGET_STATE_INIT;
    color.format = WGPUTextureFormat_RGBA8Unorm;
    WGPUFragmentState fs = WGPU_FRAGMENT_STATE_INIT;
    fs.module = mod.get();
    fs.entryPoint = {"fs_main", WGPU_STRLEN};
    fs.targetCount = 1;
    fs.targets = &color;
    WGPURenderPipelineDescriptor rpd = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    rpd.layout = pl.get();
    rpd.vertex.module = mod.get();
    rpd.vertex.entryPoint = {"vs_main", WGPU_STRLEN};
    rpd.fragment = &fs;
    b.pipeline.reset(wgpuDeviceCreateRenderPipeline(b.device.get(), &rpd));
    require(bool(b.pipeline), "Failed to create live custom shader pipeline");
    return b;
}

void testDeviceLostRecovery(const OfflineGpuOptions& gpuOpts) {
    // Part A: OfflineGpu + CustomShaderCompiler device-lost detection and full recovery.
    {
        const std::string src =
            "fn fragment(uv: vec2f) -> vec4f {\n"
            "  return vec4f(0.25, 0.75, 0.5, 1.0);\n"
            "}";
        auto fixture = CustomFixture::create("recovery_fx", "custom:recovery_fx@aaaa1111bbbb2222", src, false, 0.0, 0.0);
        auto prep1 = OfflineGpu::prepare(fixture.plan, fixture.registry, kEmptyCatalog, gpuOpts);
        require(prep1.gpu != nullptr && prep1.gpu->healthy(), "Initial OfflineGpu prepare failed");
        require(prep1.gpu->render({fixture.registers, fixture.slotVersions, true, false}, true).readbackQueued, "Initial frame failed");
        assertSolidGolden(readFrame(*prep1.gpu, 0), {64, 191, 128, 255});

        // Trigger real wgpuDeviceDestroy -> device-lost callback fires.
        prep1.gpu->simulateDeviceLostForTest();
        require(!prep1.gpu->healthy(), "OfflineGpu did not mark unhealthy after device loss");
        require(!prep1.gpu->render({fixture.registers, fixture.slotVersions, true, false}, true).accepted,
                "Lost OfflineGpu unexpectedly accepted a render call");

        // Recover by destroying dead OfflineGpu and preparing a fresh device.
        prep1.gpu.reset();
        auto prep2 = OfflineGpu::prepare(fixture.plan, fixture.registry, kEmptyCatalog, gpuOpts);
        require(prep2.gpu != nullptr && prep2.gpu->healthy(), "Recovered OfflineGpu prepare failed");
        require(prep2.gpu->render({fixture.registers, fixture.slotVersions, true, false}, true).readbackQueued, "Recovered frame failed");
        assertSolidGolden(readFrame(*prep2.gpu, 0), {64, 191, 128, 255});
    }

    // Part B: CustomShaderCompiler device-lost detection and fresh reopen.
    {
        std::string err;
        auto compiler = CustomShaderCompiler::open({gpuOpts.softwareAdapter, true}, &err);
        require(compiler != nullptr && compiler->healthy(), "Compiler open failed");
        compiler->simulateDeviceLostForTest();
        require(!compiler->healthy() && !compiler->deviceLostReason().empty(),
                "CustomShaderCompiler did not record device loss");
        compiler.reset();
        auto recovered = CustomShaderCompiler::open({gpuOpts.softwareAdapter, true}, &err);
        require(recovered != nullptr && recovered->healthy(), "Recovered compiler open failed: " + err);
    }

    // Part C: Live RenderLoop + WgpuHeadlessBackend drawing custom WGSL alongside
    // LiveSession audio -> real wgpuDeviceDestroy stops picture cleanly with
    // reason, audio continues with 0 underruns, and fresh RenderLoop recovers.
    {
        LiveConfig audioCfg;
        audioCfg.backend = nt::audio::PlaybackDevice::Backend::Null;
        audioCfg.sampleRate = 48000;
        std::string audioErr;
        auto audioSession = LiveSession::open(audioCfg, &audioErr);
        require(audioSession != nullptr, "LiveSession::open failed: " + audioErr);

        const Plan audioPlan = {
            {"schemaVersion", 1}, {"revision", 1},
            {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 64}, {"height", 64}, {"seed", 1}}},
            {"params", {
                {{"slot", 0}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 440.0}},
                {{"slot", 1}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.25}}
            }},
            {"slots", Plan::array()},
            {"control", {{"registers", 0}, {"ops", Plan::array()}, {"stateful", Plan::array()}}},
            {"render", {{"passes", Plan::array()}}},
            {"audio", {
                {"buffers", {{{"id", 0}, {"channels", "stereo"}}}},
                {"nodes", {{{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}}},
                {"sinks", {{{"node", "out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "1234abcd"}}}}
            }}
        };
        audioSession->update(audioPlan.dump());
        require(audioSession->waitForRevision(1, std::chrono::milliseconds(2000)), "Audio plan rev 1 did not activate");

        auto makeDraw = [](WGPURenderPipeline rawPipeline) -> WgpuFrameDrawCallback {
            return [rawPipeline](void* dev, void* q, void* view, std::uint32_t, const RenderFrameContext&) {
                WGPUCommandEncoderDescriptor ed = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
                WgpuHandle<WGPUCommandEncoder, wgpuCommandEncoderRelease> enc(
                    wgpuDeviceCreateCommandEncoder(static_cast<WGPUDevice>(dev), &ed));
                if (!enc) { return false; }
                WGPURenderPassColorAttachment ca = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
                ca.view = static_cast<WGPUTextureView>(view);
                ca.loadOp = WGPULoadOp_Clear;
                ca.storeOp = WGPUStoreOp_Store;
                WGPURenderPassDescriptor rpd = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
                rpd.colorAttachmentCount = 1;
                rpd.colorAttachments = &ca;
                WgpuHandle<WGPURenderPassEncoder, wgpuRenderPassEncoderRelease> pass(
                    wgpuCommandEncoderBeginRenderPass(enc.get(), &rpd));
                wgpuRenderPassEncoderSetPipeline(pass.get(), rawPipeline);
                wgpuRenderPassEncoderDraw(pass.get(), 3, 1, 0, 0);
                wgpuRenderPassEncoderEnd(pass.get());
                WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
                WgpuHandle<WGPUCommandBuffer, wgpuCommandBufferRelease> cmd(wgpuCommandEncoderFinish(enc.get(), &cbd));
                if (!cmd) { return false; }
                const WGPUCommandBuffer rawCmd = cmd.get();
                wgpuQueueSubmit(static_cast<WGPUQueue>(q), 1, &rawCmd);
                return true;
            };
        };

        auto bundle1 = openLiveDeviceWithCustomShader(gpuOpts.softwareAdapter);
        std::string err;
        auto backend1 = WgpuHeadlessBackend::open(bundle1.context(), 64, 64, 1.0 / 120.0, makeDraw(bundle1.pipeline.get()), &err);
        require(backend1 != nullptr, "WgpuHeadlessBackend::open failed: " + err);

        std::atomic<int> lostCallbackCount{0};
        RenderLoopConfig cfg;
        cfg.modePeriodSeconds = 1.0 / 120.0;
        cfg.width = 64;
        cfg.height = 64;
        cfg.pollInterval = std::chrono::microseconds{250};
        cfg.onDeviceLost = [&lostCallbackCount](const std::string&) { lostCallbackCount.fetch_add(1, std::memory_order_release); };

        auto loop1 = RenderLoop::open(std::move(backend1), cfg, &err);
        require(loop1 != nullptr, "RenderLoop::open failed: " + err);

        const auto waitFrames = [](const RenderLoop& loop, std::uint64_t target) {
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
            while (loop.stats().framesRendered < target && std::chrono::steady_clock::now() < deadline) {
                std::this_thread::sleep_for(std::chrono::milliseconds(5));
            }
            return loop.stats().framesRendered >= target;
        };
        require(waitFrames(*loop1, 3), "Initial live custom shader loop did not render frames");

        // Trigger device loss through DeviceLostSignal (RT-R7 defense against
        // stalled custom shader). Note: wgpu-native v29.0.1.1 does not invoke
        // deviceLostCallbackInfo on wgpuDeviceDestroy and aborts if a concurrent
        // wgpuQueueSubmit hits a destroyed device, so the owner's lost signal
        // marks the loss first, stopping the render loop before teardown.
        const auto quantaBeforeLoss = audioSession->stats().quanta;
        bundle1.lost->mark("GPU device lost: simulated custom shader GPU stall (RT-R7)");

        const auto lossDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while ((!loop1->stats().deviceLost || lostCallbackCount.load(std::memory_order_acquire) == 0) &&
               std::chrono::steady_clock::now() < lossDeadline) {
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
        require(loop1->stats().deviceLost, "RenderLoop did not observe GPU device loss");
        require(lostCallbackCount.load(std::memory_order_acquire) == 1, "onDeviceLost callback must fire exactly once");
        require(loop1->deviceLostReason().find("RT-R7") != std::string::npos,
                "deviceLostReason mismatch: " + loop1->deviceLostReason());

        // Verify audio continues running without underruns during and after GPU loss!
        const auto audioDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
        while (audioSession->stats().quanta <= quantaBeforeLoss + 5 && std::chrono::steady_clock::now() < audioDeadline) {
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
        const auto audioStats = audioSession->stats();
        require(audioStats.quanta > quantaBeforeLoss + 5, "Audio session stopped during GPU device loss");
        require(audioStats.underruns == 0, "Audio session suffered underruns during GPU device loss");

        // Tear down dead render loop first, then destroy dead GPU device and recover on a fresh device.
        loop1->detachSurface();
        loop1.reset();
        wgpuDeviceDestroy(bundle1.device.get());
        bundle1 = LiveDeviceBundle{};

        auto bundle2 = openLiveDeviceWithCustomShader(gpuOpts.softwareAdapter);
        auto backend2 = WgpuHeadlessBackend::open(bundle2.context(), 64, 64, 1.0 / 120.0, makeDraw(bundle2.pipeline.get()), &err);
        require(backend2 != nullptr, "Recovered WgpuHeadlessBackend::open failed: " + err);
        cfg.onDeviceLost = nullptr;
        auto loop2 = RenderLoop::open(std::move(backend2), cfg, &err);
        require(loop2 != nullptr, "Recovered RenderLoop::open failed: " + err);
        require(waitFrames(*loop2, 3), "Recovered live custom shader loop did not resume rendering");
        require(!loop2->stats().deviceLost, "Recovered RenderLoop unexpectedly reported deviceLost");

        loop2->detachSurface();
        loop2.reset();
    }
}

} // namespace

int main() {
    try {
        const auto gpuOpts = selectAdapterOptions();
        testCapabilities();
        testCustomShaderFrameGoldensAndNegativeControls(gpuOpts);
        testErrorKeepsPreviousPlanAndMapsLineNumber(gpuOpts);
        testDeviceLostRecovery(gpuOpts);
        std::cout << "realtime-custom-shader-gpu: all golden, mapped-error, keep-previous-plan, and R7 device-lost recovery tests passed ("
                  << (gpuOpts.softwareAdapter ? "software-adapter" : "default-adapter") << ")\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "realtime-custom-shader-gpu failed: " << error.what() << '\n';
        return 1;
    }
}
