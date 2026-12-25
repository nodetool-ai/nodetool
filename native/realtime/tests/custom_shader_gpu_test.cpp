// Real-GPU tests for WP21 custom WGSL fragment shaders (RT-F44, RT-R7):
// 1. Pinned wgpu-native v29.0.1.1 capability reporting (RT-F44).
// 2. Custom WGSL fragment shader frame goldens with time, resolution, params,
//    bound textures, and premultiplied default shader alpha (S8) (+ pixel &
//    shader mutation negative controls).
// 3. Prepare-thread custom shader error compilation: syntax error on user line 3,
//    type error on user line 4, missing fragment() epilogue error (strict region
//    check), malformed unvalidated Plan safety (A6/S4), uncaptured GPU error
//    detection (A10), and real LiveSession::update() mixed audio+shader plan
//    publication rejecting rev 2 while keeping active rev 1 running (A3/S1).
// 4. Device-lost recovery (RT-R7): direct DeviceLostSignal::attach callback
//    contract check, OfflineGpu + CustomShaderCompiler recovery, and live
//    RenderLoop + WgpuHeadlessBackend + LiveSession audio continuity + safe
//    teardown (A7/S7) and full device recreation recovery.
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/custom_shader.h"
#include "nodetool/realtime/custom_shader_gpu.h"
#include "nodetool/realtime/feedback.h"
#include "nodetool/realtime/live_render.h"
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

struct CustomFixture {
    Plan plan;
    Registry registry;
    std::vector<ControlValue> registers;
    std::vector<std::uint64_t> slotVersions;

    static CustomFixture create(const std::string& nodeId,
                                const std::string& userSource,
                                bool bindImage0,
                                double timeVal,
                                double param0Val,
                                std::array<double, 4> colorVal = {1.0, 1.0, 1.0, 1.0},
                                unsigned width = 4,
                                unsigned height = 4,
                                std::uint64_t revision = 1,
                                bool withAudio = false) {
        CustomFixture f;
        registerControlOperations(f.registry);
        registerAudioKernels(f.registry);

        const std::vector<CustomShaderInputBinding> inputSpecs = {
            {"image0", "linear", "premultiplied", true}
        };
        const std::vector<CustomShaderUniformSpec> uniformSpecs = {
            {"time", "f32", 0, 1, false},
            {"dt", "f32", 4, 1, false},
            {"resolution", "vec2f", 8, 2, false},
            {"beats", "f32", 16, 1, false},
            {"frame", "f32", 20, 1, false},
            {"param0", "f32", 24, 1, false},
            {"param1", "f32", 28, 1, false},
            {"param2", "f32", 32, 1, false},
            {"param3", "f32", 36, 1, false},
            {"color", "vec4f", 48, 4, false}
        };
        const auto canonical = buildCanonicalCustomShader(nodeId, userSource, inputSpecs, uniformSpecs, 64);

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

        Plan params = Plan::array();
        Plan audio = {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}};
        if (withAudio) {
            params = {
                {{"slot", 0}, {"node", "osc"}, {"field", "frequency"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 440.0}},
                {{"slot", 1}, {"node", "osc"}, {"field", "amplitude"}, {"smooth", "none"}, {"sync", "audio"}, {"value", 0.25}}
            };
            audio = {
                {"buffers", {{{"id", 0}, {"channels", "stereo"}}}},
                {"nodes", {{{"node", "osc"}, {"kernel", "oscillator"}, {"stateVersion", 1}, {"in", Plan::array()}, {"out", {0}}, {"params", {0, 1}}}}},
                {"sinks", {{{"node", "audio_out"}, {"buffer", 0}, {"kind", "device"}, {"subgraphHash", "1234abcd"}}}}
            };
        }

        f.plan = {
            {"schemaVersion", 1},
            {"revision", revision},
            {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", width}, {"height", height}, {"seed", 7}}},
            {"params", params},
            {"slots", slots},
            {"control", {{"registers", f.registers.size()}, {"ops", ops}, {"stateful", Plan::array()}}},
            {"render", {
                {"customShaders", {{
                    {"module", canonical.module},
                    {"node", nodeId},
                    {"source", userSource},
                    {"wgsl", canonical.wgsl},
                    {"vertexEntryPoint", canonical.vertexEntryPoint},
                    {"entryPoint", canonical.entryPoint},
                    {"sourceLineOffset", canonical.sourceLineOffset},
                    {"sourceLineCount", canonical.sourceLineCount},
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
                    {"module", canonical.module},
                    {"inputs", inputs},
                    {"uniforms", {0, 1, 2, 3, 4, 5, 6, 7, 8, 9}},
                    {"retention", "volatile"},
                    {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "session"}}}, {"colorSpace", "linear"}, {"alpha", "premultiplied"}}}
                }}},
                {"present", {{"source", nodeId}, {"colorSpace", "linear"}}}
            }},
            {"audio", audio}
        };
        return f;
    }
};

OfflineGpuOptions selectAdapterOptions() {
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
    // 1. Custom WGSL fragment shader reading time, resolution, param0, color, and bound image0.
    const std::string shaderSrc =
        "fn fragment(uv: vec2f) -> vec4f {\n"
        "  let tex = textureSample(image0, linearSampler, uv);\n"
        "  let r = clamp(uniforms.time, 0.0, 1.0);\n"
        "  let g = clamp(uniforms.param0 * tex.g, 0.0, 1.0);\n"
        "  let b = clamp(uniforms.resolution.x / 16.0, 0.0, 1.0);\n"
        "  return vec4f(r, g, b, 1.0) * uniforms.color;\n"
        "}";
    auto fixture = CustomFixture::create(
        "custom_fx", shaderSrc, true, 0.5, 0.5, {1.0, 1.0, 1.0, 1.0}, 4, 4);

    auto prepared = OfflineGpu::prepare(fixture.plan, fixture.registry, kEmptyCatalog, gpuOpts);
    require(prepared.gpu != nullptr, "Custom shader prepare failed: " + (prepared.error ? prepared.error->detail : ""));

    std::vector<std::byte> slotPixels(std::size_t{4} * 4 * 4);
    for (std::size_t i = 0; i < 16; ++i) {
        slotPixels[i * 4 + 0] = std::byte{0};
        slotPixels[i * 4 + 1] = std::byte{128};
        slotPixels[i * 4 + 2] = std::byte{0};
        slotPixels[i * 4 + 3] = std::byte{255};
    }
    require(prepared.gpu->uploadSlot(0, slotPixels), "Slot upload failed");
    ++fixture.slotVersions[0];

    require(prepared.gpu->render({fixture.registers, fixture.slotVersions, true, false}, true).readbackQueued, "Frame 0 rejected");
    const auto frame0 = readFrame(*prepared.gpu, 0);
    const std::array<unsigned, 4> expected0{128, 64, 64, 255};
    assertSolidGolden(frame0, expected0);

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
            "custom_fx", mutatedSrc, true, 0.5, 0.5, {1.0, 1.0, 1.0, 1.0}, 4, 4);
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

    // S8: default custom shader premultiplied alpha check (zero alpha -> [0,0,0,0], fractional alpha -> rgb <= a).
    {
        const std::string defaultSrc =
            "fn fragment(uv: vec2f) -> vec4f {\n"
            "  let pulse = 0.5 + 0.5 * sin(uniforms.time);\n"
            "  let alpha = clamp(uniforms.color.a, 0.0, 1.0);\n"
            "  let rgb = vec3f(uv.x, uv.y, pulse) * uniforms.color.rgb * alpha;\n"
            "  return vec4f(rgb, alpha);\n"
            "}";
        auto zeroAlpha = CustomFixture::create("default_fx", defaultSrc, false, 0.0, 0.0, {1.0, 1.0, 1.0, 0.0}, 4, 4);
        auto prepZero = OfflineGpu::prepare(zeroAlpha.plan, zeroAlpha.registry, kEmptyCatalog, gpuOpts);
        require(prepZero.gpu != nullptr, "Default shader prepare failed");
        require(prepZero.gpu->render({zeroAlpha.registers, zeroAlpha.slotVersions, true, false}, true).readbackQueued,
                "Default shader zero-alpha frame failed");
        assertSolidGolden(readFrame(*prepZero.gpu, 0), {0, 0, 0, 0});

        // Fractional alpha (0.5): every pixel must obey premultiplied invariant rgb <= alpha.
        zeroAlpha.registers[9].lanes = {1.0, 1.0, 1.0, 0.5};
        require(prepZero.gpu->render({zeroAlpha.registers, zeroAlpha.slotVersions, true, false}, true).readbackQueued,
                "Default shader half-alpha frame failed");
        const auto halfPixels = readFrame(*prepZero.gpu, 1);
        for (std::size_t i = 0; i < halfPixels.size(); i += 4) {
            const int r = std::to_integer<int>(halfPixels[i + 0]);
            const int g = std::to_integer<int>(halfPixels[i + 1]);
            const int b = std::to_integer<int>(halfPixels[i + 2]);
            const int a = std::to_integer<int>(halfPixels[i + 3]);
            require(std::abs(a - 128) <= 1, "Expected half alpha (~128), got " + std::to_string(a));
            require(r <= a + 1 && g <= a + 1 && b <= a + 1,
                    "S8: premultiplied invariant violated (rgb > alpha)");
        }
    }
}

void testErrorKeepsPreviousPlanAndMapsLineNumber(const OfflineGpuOptions& gpuOpts) {
    // 1. OfflineGpu + CustomShaderCompiler line-mapping checks + malformed/uncaptured checks.
    const std::string rev1Src =
        "fn fragment(uv: vec2f) -> vec4f {\n"
        "  return vec4f(1.0, 0.0, 0.0, 1.0);\n"
        "}";
    auto rev1 = CustomFixture::create("my_shader", rev1Src, false, 0.0, 0.0);
    auto activePrep = OfflineGpu::prepare(rev1.plan, rev1.registry, kEmptyCatalog, gpuOpts);
    require(activePrep.gpu != nullptr, "Rev 1 prepare failed");
    std::unique_ptr<OfflineGpu> activePlan = std::move(activePrep.gpu);

    require(activePlan->render({rev1.registers, rev1.slotVersions, true, false}, true).readbackQueued, "Rev 1 frame 0 failed");
    assertSolidGolden(readFrame(*activePlan, 0), {255, 0, 0, 255});

    std::string compilerErr;
    auto compiler = CustomShaderCompiler::open({gpuOpts.softwareAdapter, true}, &compilerErr);
    require(compiler != nullptr, "CustomShaderCompiler::open failed: " + compilerErr);

    // A6/S4: validatePlan on malformed unvalidated Plan must return structured diagnostic, never throw.
    {
        const Plan malformed = {{"render", {{"customShaders", {{{"node", "bad_node"}}}}, {"passes", Plan::array()}}}};
        const auto check = compiler->validatePlan(malformed, rev1.registry);
        if (check.ok || !check.error.has_value()) { throw std::runtime_error("A6/S4: malformed plan accepted"); }
        require(!check.error->message.empty(), "A6/S4: malformed plan returned empty error");
    }

    // Candidate plan rev 2a: syntax error on user line 3.
    const std::string syntaxErrSrc =
        "fn fragment(uv: vec2f) -> vec4f {\n"
        "  let a = 1.0;\n"
        "  let b = @@@;\n"
        "  return vec4f(a, 0.0, 0.0, 1.0);\n"
        "}";
    auto rev2a = CustomFixture::create("my_shader", syntaxErrSrc, false, 0.0, 0.0);
    {
        const auto check = compiler->validatePlan(rev2a.plan, rev2a.registry);
        if (check.ok || !check.error.has_value()) { throw std::runtime_error("Syntax-error shader unexpectedly compiled"); }
        const auto& err = *check.error;
        require(err.node == "my_shader", "Error reported on wrong node: " + err.node);
        require(err.mapped && err.inUserSource, "Syntax error line was not mapped: " + err.message);
        require(err.sourceLine == 3,
                "Expected syntax error on user line 3, got line " + std::to_string(err.sourceLine) + " (" + err.message + ")");

        auto candidate = OfflineGpu::prepare(rev2a.plan, rev2a.registry, kEmptyCatalog, gpuOpts);
        if (candidate.gpu != nullptr || !candidate.error.has_value()) { throw std::runtime_error("OfflineGpu accepted invalid syntax shader"); }
        const auto& candErr = *candidate.error;
        require(candErr.node == "my_shader" && candErr.reason == "custom_shader",
                "OfflineGpu diagnostic node/reason mismatch: " + candErr.node + "/" + candErr.reason);
        require(candErr.detail.find("line 3") != std::string::npos,
                "OfflineGpu diagnostic missing mapped line 3: " + candErr.detail);
    }

    // Active plan rev 1 keeps running uninterrupted.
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
    auto rev2b = CustomFixture::create("my_shader", typeErrSrc, false, 0.0, 0.0);
    {
        const auto check = compiler->validatePlan(rev2b.plan, rev2b.registry);
        if (check.ok || !check.error.has_value()) { throw std::runtime_error("Type-error shader unexpectedly compiled"); }
        const auto& err = *check.error;
        require(err.node == "my_shader", "Type error reported on wrong node");
        require(err.mapped && err.inUserSource, "Type error line was not mapped: " + err.message);
        require(err.sourceLine == 4,
                "Expected type error on user line 4, got line " + std::to_string(err.sourceLine) + " (" + err.message + ")");
    }

    // Candidate plan rev 2c (A13/S6 strict region check): missing `fn fragment` lands in wrapper epilogue.
    const std::string missingEntrySrc =
        "fn helper(uv: vec2f) -> vec4f {\n"
        "  return vec4f(0.0, 0.0, 1.0, 1.0);\n"
        "}";
    auto rev2c = CustomFixture::create("my_shader", missingEntrySrc, false, 0.0, 0.0);
    {
        const auto check = compiler->validatePlan(rev2c.plan, rev2c.registry);
        if (check.ok || !check.error.has_value()) { throw std::runtime_error("Missing-fragment shader unexpectedly compiled"); }
        const auto& err = *check.error;
        require(err.node == "my_shader", "Missing-fragment error reported on wrong node");
        require(err.mapped && !err.inUserSource,
                "A13/S6: missing-fragment error must map outside user source into epilogue: " + err.message);
        require(err.message.find("wrapper epilogue") != std::string::npos,
                "A13/S6: missing-fragment diagnostic must identify wrapper epilogue: " + err.message);
    }

    // A10: real uncaptured WebGPU error must flip healthy() to false and fail validation.
    {
        std::string err;
        auto uncapCompiler = CustomShaderCompiler::open({gpuOpts.softwareAdapter, true}, &err);
        require(uncapCompiler != nullptr && uncapCompiler->healthy(), "Uncaptured-error compiler open failed");
        uncapCompiler->triggerUncapturedErrorForTest();
        require(!uncapCompiler->healthy(), "A10: real uncaptured WebGPU error did not mark compiler unhealthy");
        require(!uncapCompiler->uncapturedErrorReason().empty(), "A10: uncapturedErrorReason should be populated");
        const auto afterUncap = uncapCompiler->validatePlan(rev1.plan, rev1.registry);
        require(!afterUncap.ok, "A10: unhealthy compiler unexpectedly reported validatePlan ok");
    }

    // 2. A3/S1 + A13/S6: REAL LiveSession::update() mixed audio+custom-shader publication!
    // Rev 1 activates -> Rev 2 (broken WGSL on user line 3) is rejected by the prepare thread
    // with mapped line 3 on node `my_shader` while LiveSession keeps Rev 1 running -> Rev 3 activates.
    {
        LiveConfig liveCfg;
        liveCfg.backend = nt::audio::PlaybackDevice::Backend::Null;
        liveCfg.sampleRate = 48000;
        std::string liveErr;
        auto session = LiveSession::open(liveCfg, &liveErr);
        require(session != nullptr, "LiveSession::open failed: " + liveErr);

        auto mixedRev1 = CustomFixture::create("my_shader", rev1Src, false, 0.0, 0.0, {1, 1, 1, 1}, 4, 4, 1, true);
        session->update(mixedRev1.plan.dump());
        require(session->waitForRevision(1, std::chrono::milliseconds(5000)),
                "A3/S1: LiveSession did not activate valid mixed custom-shader rev 1");

        auto mixedRev2Bad = CustomFixture::create("my_shader", syntaxErrSrc, false, 0.0, 0.0, {1, 1, 1, 1}, 4, 4, 2, true);
        session->update(mixedRev2Bad.plan.dump());
        const auto rejDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (session->stats().rejectedPlans == 0 && std::chrono::steady_clock::now() < rejDeadline) {
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
        require(session->stats().rejectedPlans == 1, "A3/S1: LiveSession did not reject broken custom shader rev 2");
        require(session->stats().planRevision == 1, "A3/S1: LiveSession failed to keep active rev 1 running");
        const auto rej = session->lastRejection();
        if (!rej.has_value()) { throw std::runtime_error("A3/S1: LiveSession missing lastRejection diagnostic"); }
        require(rej->node == "my_shader" && rej->reason == "custom_shader",
                "A3/S1: unexpected LiveSession rejection: " + rej->node + "/" + rej->reason);
        require(rej->detail.find("line 3") != std::string::npos,
                "A3/S1: LiveSession rejection missing mapped line 3: " + rej->detail);

        const std::string rev3Src =
            "fn fragment(uv: vec2f) -> vec4f {\n"
            "  return vec4f(0.0, 1.0, 0.0, 1.0);\n"
            "}";
        auto mixedRev3Good = CustomFixture::create("my_shader", rev3Src, false, 0.0, 0.0, {1, 1, 1, 1}, 4, 4, 3, true);
        session->update(mixedRev3Good.plan.dump());
        require(session->waitForRevision(3, std::chrono::milliseconds(5000)),
                "A3/S1: LiveSession did not activate fixed custom-shader rev 3");

        // AC1: LiveSession::update() must accept a mixed CustomShader -> color.invert@1 -> present plan.
        auto chainedRev4 = CustomFixture::create("my_shader", rev3Src, false, 0.0, 0.0, {1, 1, 1, 1}, 4, 4, 4, true);
        chainedRev4.plan["render"]["passes"].push_back({
            {"node", "inv_pass"},
            {"module", "color.invert@1"},
            {"inputs", {{"source", "my_shader"}}},
            {"uniforms", {5}},
            {"retention", "volatile"},
            {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "input"}, {"input", "source"}, {"scale", 1.0}}},
                        {"colorSpace", "linear"}, {"alpha", "premultiplied"}}}
        });
        chainedRev4.plan["render"]["present"] = {{"source", "inv_pass"}, {"colorSpace", "linear"}};
        session->update(chainedRev4.plan.dump());
        require(session->waitForRevision(4, std::chrono::milliseconds(5000)),
                "AC1: LiveSession rejected mixed CustomShader -> color.invert@1 plan: " +
                    (session->lastRejection() ? session->lastRejection()->reason + "/" + session->lastRejection()->detail : "timeout"));

        // AC2/SC1 + AC4/SC3: invalid render control on a non-custom-shader pass must be rejected in LiveSession
        // and lastRejection() must be visible immediately once rejectedPlans increments.
        Plan badRenderCtrl = {
            {"schemaVersion", 1},
            {"revision", 5},
            {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
            {"params", Plan::array()},
            {"slots", Plan::array()},
            {"control", {
                {"registers", 3},
                {"ops", {
                    {{"node", "v2"}, {"op", "constant"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", {1.0, 2.0}}},
                    {{"node", "v3"}, {"op", "constant"}, {"domain", "render"}, {"out", 1}, {"in", Plan::array()}, {"values", {1.0, 2.0, 3.0}}},
                    {{"node", "bad_add"}, {"op", "add"}, {"domain", "render"}, {"out", 2}, {"in", {0, 1}}, {"values", Plan::array()}}
                }},
                {"stateful", Plan::array()}
            }},
            {"render", {{"passes", Plan::array()}}},
            {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}}
        };
        const auto prevRejCount = session->stats().rejectedPlans;
        session->update(badRenderCtrl.dump());
        const auto ctrlRejDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (session->stats().rejectedPlans == prevRejCount && std::chrono::steady_clock::now() < ctrlRejDeadline) {
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        require(session->stats().rejectedPlans == prevRejCount + 1,
                "AC2/SC1: LiveSession failed to reject invalid render control add(vec2, vec3)");
        const auto ctrlRej = session->lastRejection();
        require(ctrlRej.has_value() && ctrlRej->node == "bad_add" && ctrlRej->reason == "control_width",
                "AC2/SC1 + AC4/SC3: unexpected or missing rejection for invalid render control");
        require(session->stats().planRevision == 4,
                "AC2/SC1: LiveSession did not preserve active rev 4 after invalid render control rejection");
    }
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

// A7/S7: non-copyable, non-movable owner so `lost` is ALWAYS destroyed last
// (after pipeline, queue, device, adapter, and instance).
struct LiveDeviceBundle {
    std::shared_ptr<DeviceLostSignal> lost = std::make_shared<DeviceLostSignal>();
    WgpuHandle<WGPUInstance, wgpuInstanceRelease> instance;
    WgpuHandle<WGPUAdapter, wgpuAdapterRelease> adapter;
    WgpuHandle<WGPUDevice, wgpuDeviceRelease> device;
    WgpuHandle<WGPUQueue, wgpuQueueRelease> queue;
    WgpuHandle<WGPURenderPipeline, wgpuRenderPipelineRelease> pipeline;

    LiveDeviceBundle() = default;
    ~LiveDeviceBundle() {
        pipeline.reset();
        queue.reset();
        device.reset();
        adapter.reset();
        instance.reset();
    }
    LiveDeviceBundle(const LiveDeviceBundle&) = delete;
    LiveDeviceBundle& operator=(const LiveDeviceBundle&) = delete;
    LiveDeviceBundle(LiveDeviceBundle&&) = delete;
    LiveDeviceBundle& operator=(LiveDeviceBundle&&) = delete;

    WgpuSharedDeviceContext context() const {
        return {instance.get(), adapter.get(), device.get(), queue.get(), DeviceLostSignal::reasonSource(lost)};
    }
};

std::unique_ptr<LiveDeviceBundle> openLiveDeviceWithCustomShader(bool preferSoftware) {
    auto b = std::make_unique<LiveDeviceBundle>();
    WGPUInstanceDescriptor id = WGPU_INSTANCE_DESCRIPTOR_INIT;
    b->instance.reset(wgpuCreateInstance(&id));
    require(bool(b->instance), "wgpuCreateInstance failed");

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
        wgpuInstanceRequestAdapter(b->instance.get(), &ao, cb);
        while (!w.done) { wgpuInstanceProcessEvents(b->instance.get()); }
        return w.a;
    };

    WGPUAdapter rawAdapter = preferSoftware ? tryAdapter(true) : nullptr;
    if (!rawAdapter) { rawAdapter = tryAdapter(false); }
    require(rawAdapter != nullptr, "No WebGPU adapter available for live device-lost test");
    b->adapter.reset(rawAdapter);

    struct DevWait { bool done = false; WGPUDevice d = nullptr; } dw;
    // NOLINTNEXTLINE(clang-analyzer-optin.core.EnumCastOutOfRange): upstream webgpu.h macro
    WGPUDeviceDescriptor dd = WGPU_DEVICE_DESCRIPTOR_INIT;
    dd.label = {"wp21-device-lost-test", WGPU_STRLEN};
    DeviceLostSignal::attach(&dd, *b->lost);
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
    wgpuAdapterRequestDevice(b->adapter.get(), &dd, dcb);
    while (!dw.done) { wgpuInstanceProcessEvents(b->instance.get()); }
    require(dw.d != nullptr, "wgpuAdapterRequestDevice failed");
    b->device.reset(dw.d);
    b->queue.reset(wgpuDeviceGetQueue(b->device.get()));
    require(bool(b->queue), "wgpuDeviceGetQueue failed");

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
    WgpuHandle<WGPUShaderModule, wgpuShaderModuleRelease> mod(wgpuDeviceCreateShaderModule(b->device.get(), &smd));
    require(bool(mod), "Failed to compile live custom WGSL shader");

    WGPUPipelineLayoutDescriptor pld = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    WgpuHandle<WGPUPipelineLayout, wgpuPipelineLayoutRelease> pl(wgpuDeviceCreatePipelineLayout(b->device.get(), &pld));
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
    b->pipeline.reset(wgpuDeviceCreateRenderPipeline(b->device.get(), &rpd));
    require(bool(b->pipeline), "Failed to create live custom shader pipeline");
    return b;
}

void testDeviceLostRecovery(const OfflineGpuOptions& gpuOpts) {
    // Part 0 (A13/S6): verify DeviceLostSignal::attach callback registration directly.
    {
        DeviceLostSignal signal;
        // NOLINTNEXTLINE(clang-analyzer-optin.core.EnumCastOutOfRange): upstream webgpu.h macro
        WGPUDeviceDescriptor dd = WGPU_DEVICE_DESCRIPTOR_INIT;
        DeviceLostSignal::attach(&dd, signal);
        require(dd.deviceLostCallbackInfo.callback != nullptr, "DeviceLostSignal::attach did not register lost callback");
        require(dd.uncapturedErrorCallbackInfo.callback != nullptr, "DeviceLostSignal::attach did not register uncaptured callback");

        // CallbackCancelled at teardown must NOT mark device lost.
        dd.deviceLostCallbackInfo.callback(nullptr, WGPUDeviceLostReason_CallbackCancelled, {"teardown", 8},
                                           dd.deviceLostCallbackInfo.userdata1, nullptr);
        require(!signal.lost(), "CallbackCancelled must not mark DeviceLostSignal lost");

        // Real driver TDR / Unknown reason MUST mark lost with reason.
        dd.deviceLostCallbackInfo.callback(nullptr, WGPUDeviceLostReason_Unknown, {"driver TDR", 10},
                                           dd.deviceLostCallbackInfo.userdata1, nullptr);
        require(signal.lost() && signal.reason().find("driver TDR") != std::string::npos,
                "Attached lost callback did not latch driver TDR reason");

        dd.uncapturedErrorCallbackInfo.callback(nullptr, WGPUErrorType_Validation, {"val", 3},
                                                dd.uncapturedErrorCallbackInfo.userdata1, nullptr);
        require(signal.uncapturedErrors() == 1, "Attached uncaptured callback did not count error");
    }

    // Part A: OfflineGpu device-lost detection and full recovery.
    {
        const std::string src =
            "fn fragment(uv: vec2f) -> vec4f {\n"
            "  return vec4f(0.25, 0.75, 0.5, 1.0);\n"
            "}";
        auto fixture = CustomFixture::create("recovery_fx", src, false, 0.0, 0.0);
        auto prep1 = OfflineGpu::prepare(fixture.plan, fixture.registry, kEmptyCatalog, gpuOpts);
        require(prep1.gpu != nullptr && prep1.gpu->healthy(), "Initial OfflineGpu prepare failed");
        require(prep1.gpu->render({fixture.registers, fixture.slotVersions, true, false}, true).readbackQueued, "Initial frame failed");
        assertSolidGolden(readFrame(*prep1.gpu, 0), {64, 191, 128, 255});

        prep1.gpu->simulateDeviceLostForTest();
        require(!prep1.gpu->healthy(), "OfflineGpu did not mark unhealthy after device loss");
        require(!prep1.gpu->render({fixture.registers, fixture.slotVersions, true, false}, true).accepted,
                "Lost OfflineGpu unexpectedly accepted a render call");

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
    // LiveSession audio -> DeviceLostSignal stops picture cleanly with reason,
    // audio continues with 0 underruns, safe teardown (A7/S7), and fresh recovery.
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
        auto backend1 = WgpuHeadlessBackend::open(bundle1->context(), 64, 64, 1.0 / 120.0, makeDraw(bundle1->pipeline.get()), &err);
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

        const auto quantaBeforeLoss = audioSession->stats().quanta;
        bundle1->lost->mark("GPU device lost: simulated custom shader GPU stall (RT-R7)");

        const auto lossDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while ((!loop1->stats().deviceLost || lostCallbackCount.load(std::memory_order_acquire) == 0) &&
               std::chrono::steady_clock::now() < lossDeadline) {
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
        require(loop1->stats().deviceLost, "RenderLoop did not observe GPU device loss");
        require(lostCallbackCount.load(std::memory_order_acquire) == 1, "onDeviceLost callback must fire exactly once");
        require(loop1->deviceLostReason().find("RT-R7") != std::string::npos,
                "deviceLostReason mismatch: " + loop1->deviceLostReason());

        const auto audioDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
        while (audioSession->stats().quanta <= quantaBeforeLoss + 5 && std::chrono::steady_clock::now() < audioDeadline) {
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
        const auto audioStats = audioSession->stats();
        require(audioStats.quanta > quantaBeforeLoss + 5, "Audio session stopped during GPU device loss");
        require(audioStats.underruns == 0, "Audio session suffered underruns during GPU device loss");

        // A7/S7: stop render loop first, destroy GPU device, then reset unique_ptr
        // so `bundle1->lost` outlives device & instance teardown.
        loop1->detachSurface();
        loop1.reset();
        wgpuDeviceDestroy(bundle1->device.get());
        bundle1.reset();

        auto bundle2 = openLiveDeviceWithCustomShader(gpuOpts.softwareAdapter);
        auto backend2 = WgpuHeadlessBackend::open(bundle2->context(), 64, 64, 1.0 / 120.0, makeDraw(bundle2->pipeline.get()), &err);
        require(backend2 != nullptr, "Recovered WgpuHeadlessBackend::open failed: " + err);
        cfg.onDeviceLost = nullptr;
        auto loop2 = RenderLoop::open(std::move(backend2), cfg, &err);
        require(loop2 != nullptr, "Recovered RenderLoop::open failed: " + err);
        require(waitFrames(*loop2, 3), "Recovered live custom shader loop did not resume rendering");
        require(!loop2->stats().deviceLost, "Recovered RenderLoop unexpectedly reported deviceLost");

        loop2->detachSurface();
        loop2.reset();
        bundle2.reset();
    }
}

void testLiveRenderSessionCustomShaderAndFeedback(const OfflineGpuOptions& gpuOpts) {
    auto bundle = openLiveDeviceWithCustomShader(gpuOpts.softwareAdapter);
    ParamTable params(16);
    AudioAppliedTable applied(16);
    applied.setDeviceRunning(true);

    LiveRenderConfig cfg;
    cfg.sharedDevice = bundle->context();
    cfg.catalogJson = kEmptyCatalog;
    cfg.maxSlots = 8;
    cfg.textureBudgetBytes = std::size_t{16} * 1024 * 1024;

    std::string err;
    // Shared with concurrent readLastFrameRgba test threads via std::weak_ptr
    // so cross-thread test lambdas never capture raw pointers (native rules 1, 12).
    // Test thread destroys the last reference after all test threads join.
    std::shared_ptr<LiveRenderSession> session = LiveRenderSession::create(
        cfg, params, applied, [](double) -> RenderClockView { return {0, 0, true}; }, &err);
    require(session != nullptr, "LiveRenderSession::create failed: " + err);

    // Offscreen present target texture (4x4 RGBA8).
    WGPUTextureDescriptor td = WGPU_TEXTURE_DESCRIPTOR_INIT;
    td.size = {4, 4, 1};
    td.format = WGPUTextureFormat_RGBA8Unorm;
    td.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc;
    WgpuHandle<WGPUTexture, wgpuTextureRelease> targetTex(wgpuDeviceCreateTexture(bundle->device.get(), &td));
    WgpuHandle<WGPUTextureView, wgpuTextureViewRelease> targetView(wgpuTextureCreateView(targetTex.get(), nullptr));
    require(bool(targetTex) && bool(targetView), "Failed to create offscreen present target");

    Registry reg;
    registerControlOperations(reg);
    registerAudioKernels(reg);
    registerFeedbackModules(reg);
    ControlStateStore controlStates;

    const auto makeFeedbackCustomPlan = [&](std::uint64_t revision, const std::string& userSource) {
        const std::vector<CustomShaderInputBinding> inputs = {
            {"image0", "linear", "premultiplied", false}
        };
        const std::vector<CustomShaderUniformSpec> uniforms = {
            {"time", "f32", 0, 1, false},
            {"dt", "f32", 4, 1, false},
            {"resolution", "vec2f", 8, 2, false},
            {"beats", "f32", 16, 1, false},
            {"frame", "f32", 20, 1, false},
            {"param0", "f32", 24, 1, false}
        };
        const auto canonical = buildCanonicalCustomShader("scope", userSource, inputs, uniforms, 32);
        return Plan{
            {"schemaVersion", 1},
            {"revision", revision},
            {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 4}, {"height", 4}, {"seed", 1}}},
            {"params", Plan::array()},
            {"slots", Plan::array()},
            {"control", {
                {"registers", 6},
                {"ops", {
                    {{"node", "u_time"}, {"op", "time.seconds"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", Plan::array()}},
                    {{"node", "u_dt"}, {"op", "time.dt"}, {"domain", "render"}, {"out", 1}, {"in", Plan::array()}, {"values", Plan::array()}},
                    {{"node", "u_res"}, {"op", "constant"}, {"domain", "render"}, {"out", 2}, {"in", Plan::array()}, {"values", {4.0, 4.0}}},
                    {{"node", "u_beats"}, {"op", "time.beats"}, {"domain", "render"}, {"out", 3}, {"in", Plan::array()}, {"values", Plan::array()}},
                    {{"node", "u_frame"}, {"op", "time.frame"}, {"domain", "render"}, {"out", 4}, {"in", Plan::array()}, {"values", Plan::array()}},
                    {{"node", "u_p0"}, {"op", "constant"}, {"domain", "render"}, {"out", 5}, {"in", Plan::array()}, {"values", {0.25}}}
                }},
                {"stateful", Plan::array()}
            }},
            {"render", {
                {"customShaders", {{
                    {"module", canonical.module},
                    {"node", "scope"},
                    {"source", userSource},
                    {"wgsl", canonical.wgsl},
                    {"vertexEntryPoint", canonical.vertexEntryPoint},
                    {"entryPoint", canonical.entryPoint},
                    {"sourceLineOffset", canonical.sourceLineOffset},
                    {"sourceLineCount", canonical.sourceLineCount},
                    {"inputs", {{{"name", "image0"}, {"colorSpace", "linear"}, {"alpha", "premultiplied"}, {"optional", false}}}},
                    {"uniforms", {
                        {{"name", "time"}, {"type", "f32"}, {"offset", 0}},
                        {{"name", "dt"}, {"type", "f32"}, {"offset", 4}},
                        {{"name", "resolution"}, {"type", "vec2f"}, {"offset", 8}},
                        {{"name", "beats"}, {"type", "f32"}, {"offset", 16}},
                        {{"name", "frame"}, {"type", "f32"}, {"offset", 20}},
                        {{"name", "param0"}, {"type", "f32"}, {"offset", 24}}
                    }},
                    {"uniformSize", 32}
                }}},
                {"passes", {
                    {
                        {"node", "fb"},
                        {"module", std::string(FRAME_DELAY_MODULE)},
                        {"inputs", {{"source", "scope"}}},
                        {"uniforms", Plan::array()},
                        {"retention", "volatile"},
                        {"output", {{"format", "rgba16float"}, {"size", {{"kind", "session"}}}, {"colorSpace", "linear"}, {"alpha", "premultiplied"}}}
                    },
                    {
                        {"node", "scope"},
                        {"module", canonical.module},
                        {"inputs", {{"image0", "fb"}}},
                        {"uniforms", {0, 1, 2, 3, 4, 5}},
                        {"retention", "volatile"},
                        {"output", {{"format", "rgba16float"}, {"size", {{"kind", "session"}}}, {"colorSpace", "linear"}, {"alpha", "premultiplied"}}}
                    }
                }},
                {"present", {{"source", "scope"}, {"colorSpace", "linear"}}}
            }},
            {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}}
        };
    };

    const std::string accumWgsl =
        "fn fragment(uv: vec2f) -> vec4f {\n"
        "  let prev = textureSample(image0, linearSampler, uv).r;\n"
        "  let r = clamp(prev * 0.5 + uniforms.param0, 0.0, 1.0);\n"
        "  return vec4f(r, 0.0, 0.0, 1.0);\n"
        "}";

    Diagnostic diag;
    require(session->prepareAndPublishPlan(makeFeedbackCustomPlan(1, accumWgsl), reg, controlStates, false, &diag),
            "LiveRenderSession rev 1 prepare failed: " + diag.detail);

    std::uint64_t frameIdx = 0;
    const auto renderAndCaptureRed = [&](bool running) -> int {
        std::vector<std::uint8_t> rgba;
        std::uint32_t w = 0, h = 0;
        std::atomic<bool> stopPoll{false};
        std::thread poller([&] {
            while (!stopPoll.load(std::memory_order_acquire)) {
                wgpuDevicePoll(bundle->device.get(), false, nullptr);
                wgpuInstanceProcessEvents(bundle->instance.get());
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
        });
        const bool ok = session->readLastFrameRgba(
            rgba, w, h, std::chrono::milliseconds(5000), [&] {
                RenderFrameContext ctx;
                ctx.streamSeconds = static_cast<double>(frameIdx) / 60.0;
                ctx.dtSeconds = 1.0 / 60.0;
                ctx.presentationSeconds = ctx.streamSeconds;
                ctx.surfaceWidth = 4;
                ctx.surfaceHeight = 4;
                ctx.scaledWidth = 4;
                ctx.scaledHeight = 4;
                ctx.frameIndex = frameIdx++;
                ctx.running = running;
                require(session->renderFrame(bundle->device.get(), bundle->queue.get(), targetView.get(),
                                             static_cast<std::uint32_t>(WGPUTextureFormat_RGBA8Unorm), ctx),
                        "LiveRenderSession::renderFrame failed");
            });
        stopPoll.store(true, std::memory_order_release);
        poller.join();
        require(ok && w == 4 && h == 4 && rgba.size() == 64, "Failed to capture live render frame");
        return static_cast<int>(rgba[0]);
    };

    const auto expectRed = [](int actual, int expected, const char* label) {
        require(std::abs(actual - expected) <= 2,
                std::string(label) + ": got R=" + std::to_string(actual) + ", expected ~" + std::to_string(expected));
    };

    // Frames 0, 1, 2 (running=true): geometric series 0.25 -> 0.375 -> 0.4375 (64 -> 96 -> 112).
    expectRed(renderAndCaptureRed(true), 64, "Live feedback frame 0 (post-clear)");
    expectRed(renderAndCaptureRed(true), 96, "Live feedback frame 1");
    expectRed(renderAndCaptureRed(true), 112, "Live feedback frame 2");

    // Pause hold (running=false): must reproduce frame 2 (112) without advancing!
    expectRed(renderAndCaptureRed(false), 112, "Live feedback paused redraw 1");
    expectRed(renderAndCaptureRed(false), 112, "Live feedback paused redraw 2");

    // Compatible plan swap (rev 2): links feedback pair via RenderStateStore and preserves history!
    const std::string accumWgslRev2 =
        "fn fragment(uv: vec2f) -> vec4f {\n"
        "  // rev 2 comment triggers fresh custom shader module digest\n"
        "  let prev = textureSample(image0, linearSampler, uv).r;\n"
        "  let r = clamp(prev * 0.5 + uniforms.param0, 0.0, 1.0);\n"
        "  return vec4f(r, 0.0, 0.0, 1.0);\n"
        "}";
    require(session->prepareAndPublishPlan(makeFeedbackCustomPlan(2, accumWgslRev2), reg, controlStates, false, &diag),
            "LiveRenderSession rev 2 swap failed: " + diag.detail);
    require(session->stats().linkedFeedbackPairs == 1, "Expected rev 2 to link existing feedback pair");
    // Resuming after swap continues from frame 2's captured 0.4375 -> 0.46875 (120)!
    expectRed(renderAndCaptureRed(true), 120, "Live feedback frame after compatible plan swap");
    (void)session->drainRetired();

    // Post-submit feedback reset clears textures and resets sequence back to 64.
    session->requestFeedbackReset();
    expectRed(renderAndCaptureRed(true), 64, "Live feedback frame after post-submit reset");

    // Direct preparePlan outside LiveSession with broken WGSL MUST fail closed with mapped line error
    // via private CustomShaderCompiler, refund staged texture bytes, and preserve active rev 2!
    const auto bytesBeforeReject = session->sessionTextureBytes();
    const std::string brokenWgsl =
        "fn fragment(uv: vec2f) -> vec4f {\n"
        "  let ok = uv.x;\n"
        "  let bad = unknown_live_ident + 1.0;\n"
        "  return vec4f(ok, bad, 0.0, 1.0);\n"
        "}";
    Diagnostic badDiag;
    require(!session->preparePlan(makeFeedbackCustomPlan(3, brokenWgsl), reg, controlStates, false, &badDiag),
            "Expected broken custom WGSL to fail direct LiveRenderSession::preparePlan");
    session->discardPreparedPlan();
    require(badDiag.reason == "custom_shader" && badDiag.node == "scope",
            "Expected custom_shader diagnostic on node scope, got: " + badDiag.reason + " / " + badDiag.node);
    require(badDiag.detail.find("line 3") != std::string::npos,
            "Expected mapped line 3 in direct LiveRenderSession diagnostic, got: " + badDiag.detail);
    require(session->sessionTextureBytes() == bytesBeforeReject,
            "Expected discardPreparedPlan to refund all staged texture bytes");
    // Active rev 2 continues accumulating from 64 -> 96!
    expectRed(renderAndCaptureRed(true), 96, "Active rev 2 continued after broken rev 3 rejection");

    // SVC-LOCK-6: Bounded readLastFrameRgba timeout when no render occurs recovers cleanly
    // so subsequent double-buffered captures still succeed, including across a resolution change.
    {
        std::vector<std::uint8_t> timeoutRgba;
        std::uint32_t tw = 0, th = 0;
        const auto t0 = std::chrono::steady_clock::now();
        const bool timedOutOk = session->readLastFrameRgba(timeoutRgba, tw, th, std::chrono::milliseconds(20));
        const auto dt = std::chrono::steady_clock::now() - t0;
        require(!timedOutOk, "Expected readLastFrameRgba to return false when no frame renders");
        require(dt < std::chrono::milliseconds(500), "readLastFrameRgba timeout was not bounded");
    }
    // Subsequent capture after timeout works cleanly (rev 2 accumulates 96 -> 112).
    expectRed(renderAndCaptureRed(true), 112, "Capture recovered cleanly after timeout");

    // ASTRA-R2-SVC-11: Terminal Ready capture ownership & concurrent generation isolation.
    // 1. Deterministic Ready-window anti-stealing: render + poll to completion inside
    //    Caller A's wakeRender so state is Ready BEFORE Caller A enters its wait loop,
    //    then have concurrent Caller B invoke readLastFrameRgba(). Caller B must be
    //    rejected without stealing or cancelling Caller A's frame, and Caller A must
    //    receive its own frame (rev 2 accumulates 112 -> 120).
    {
        // Thread-safe (lock-free atomics): shared via std::shared_ptr between
        // the test thread and concurrent Caller B jthread so no raw stack
        // pointers are captured across threads (native rules 1, 9, 12).
        struct ConcurrentProbeResult {
            std::atomic<bool> ok{true};
            std::atomic<bool> done{false};
            std::atomic<int> wakeCalls{0};
        };
        auto probeResult = std::make_shared<ConcurrentProbeResult>();
        std::weak_ptr<LiveRenderSession> weakSession = session;
        std::vector<std::uint8_t> rgbaA;
        std::uint32_t wA = 0, hA = 0;
        const bool okA = session->readLastFrameRgba(
            rgbaA, wA, hA, std::chrono::milliseconds(500), [&] {
                RenderFrameContext ctx;
                ctx.streamSeconds = static_cast<double>(frameIdx) / 60.0;
                ctx.dtSeconds = 1.0 / 60.0;
                ctx.presentationSeconds = ctx.streamSeconds;
                ctx.surfaceWidth = 4;
                ctx.surfaceHeight = 4;
                ctx.scaledWidth = 4;
                ctx.scaledHeight = 4;
                ctx.frameIndex = frameIdx++;
                ctx.running = true;
                require(session->renderFrame(bundle->device.get(), bundle->queue.get(), targetView.get(),
                                             static_cast<std::uint32_t>(WGPUTextureFormat_RGBA8Unorm), ctx),
                        "ASTRA-R2-SVC-11 anti-steal renderFrame failed");
                // Drive the map callback to Ready synchronously before Caller A waits.
                wgpuDevicePoll(bundle->device.get(), true, nullptr);
                wgpuInstanceProcessEvents(bundle->instance.get());

                // Caller B arrives while state == Ready still belongs to Caller A.
                std::jthread callerB([weakSession, probeResult] {
                    std::vector<std::uint8_t> rgbaB;
                    std::uint32_t wB = 0, hB = 0;
                    const auto locked = weakSession.lock();
                    const bool bOk = locked
                        ? locked->readLastFrameRgba(
                              rgbaB, wB, hB, std::chrono::milliseconds(50),
                              [probeResult] { probeResult->wakeCalls.fetch_add(1, std::memory_order_relaxed); })
                        : true;
                    probeResult->ok.store(bOk, std::memory_order_release);
                    probeResult->done.store(true, std::memory_order_release);
                });
                callerB.join();
            });
        require(probeResult->done.load(std::memory_order_acquire), "ASTRA-R2-SVC-11 Caller B did not finish");
        require(!probeResult->ok.load(std::memory_order_acquire),
                "ASTRA-R2-SVC-11: concurrent Caller B unexpectedly accepted during Caller A's Ready state");
        require(probeResult->wakeCalls.load(std::memory_order_acquire) == 0,
                "ASTRA-R3-CORE-25: Caller B wakeRender was invoked while Caller A owned Ready state");
        require(okA && wA == 4 && hA == 4 && rgbaA.size() == 64,
                "ASTRA-R2-SVC-11: Caller A failed to consume its Ready frame after concurrent Caller B");
        expectRed(static_cast<int>(rgbaA[0]), 120, "ASTRA-R2-SVC-11 Caller A Ready frame");
    }

    // 2. Abandoned InFlight capture generation isolation: Caller A arms GPU capture
    //    (Requested -> InFlight) and times out BEFORE WebGPU events are polled.
    //    While the abandoned map callback is still in flight, Caller B must be
    //    rejected; once polled, the late callback returns state directly to Idle
    //    and a fresh Caller C capture succeeds with the next frame (124 -> 126).
    {
        std::vector<std::uint8_t> rgbaAbandon;
        std::uint32_t wAb = 0, hAb = 0;
        const bool okAbandon = session->readLastFrameRgba(
            rgbaAbandon, wAb, hAb, std::chrono::milliseconds(15), [&] {
                RenderFrameContext ctx;
                ctx.streamSeconds = static_cast<double>(frameIdx) / 60.0;
                ctx.dtSeconds = 1.0 / 60.0;
                ctx.presentationSeconds = ctx.streamSeconds;
                ctx.surfaceWidth = 4;
                ctx.surfaceHeight = 4;
                ctx.scaledWidth = 4;
                ctx.scaledHeight = 4;
                ctx.frameIndex = frameIdx++;
                ctx.running = true;
                require(session->renderFrame(bundle->device.get(), bundle->queue.get(), targetView.get(),
                                             static_cast<std::uint32_t>(WGPUTextureFormat_RGBA8Unorm), ctx),
                        "ASTRA-R2-SVC-11 abandoned capture renderFrame failed");
                // Intentionally do NOT poll yet so wgpuBufferMapAsync stays InFlight.
            });
        require(!okAbandon, "ASTRA-R2-SVC-11: unpolled capture unexpectedly succeeded before poll");

        // While abandoned capture is still InFlight, Caller B must be rejected
        // before admission (wakeRender callback must NEVER be invoked).
        std::vector<std::uint8_t> rgbaBusy;
        std::uint32_t wBusy = 0, hBusy = 0;
        int busyWakeCalls = 0;
        require(!session->readLastFrameRgba(
                    rgbaBusy, wBusy, hBusy, std::chrono::milliseconds(50),
                    [&] { ++busyWakeCalls; }),
                "ASTRA-R2-SVC-11: Caller B unexpectedly succeeded while abandoned capture was InFlight");
        require(busyWakeCalls == 0,
                "ASTRA-R3-CORE-25: Caller B was admitted (wakeRender invoked) while abandoned capture was still InFlight");

        // Now complete the abandoned map callback; it must unmap/release and return to Idle.
        wgpuDevicePoll(bundle->device.get(), true, nullptr);
        wgpuInstanceProcessEvents(bundle->instance.get());

        // Subsequent fresh capture is genuinely admitted (wakeRender invoked once)
        // and succeeds with the newly rendered frame (126).
        int freshWakeCalls = 0;
        std::vector<std::uint8_t> rgbaFresh;
        std::uint32_t wFresh = 0, hFresh = 0;
        const bool okFresh = session->readLastFrameRgba(
            rgbaFresh, wFresh, hFresh, std::chrono::milliseconds(500), [&] {
                ++freshWakeCalls;
                RenderFrameContext ctx;
                ctx.streamSeconds = static_cast<double>(frameIdx) / 60.0;
                ctx.dtSeconds = 1.0 / 60.0;
                ctx.presentationSeconds = ctx.streamSeconds;
                ctx.surfaceWidth = 4;
                ctx.surfaceHeight = 4;
                ctx.scaledWidth = 4;
                ctx.scaledHeight = 4;
                ctx.frameIndex = frameIdx++;
                ctx.running = true;
                require(session->renderFrame(bundle->device.get(), bundle->queue.get(), targetView.get(),
                                             static_cast<std::uint32_t>(WGPUTextureFormat_RGBA8Unorm), ctx),
                        "ASTRA-R3-CORE-25 fresh capture renderFrame failed");
                wgpuDevicePoll(bundle->device.get(), true, nullptr);
                wgpuInstanceProcessEvents(bundle->instance.get());
            });
        require(freshWakeCalls == 1,
                "ASTRA-R3-CORE-25: fresh capture after abandoned InFlight completion was not admitted");
        require(okFresh && wFresh == 4 && hFresh == 4 && rgbaFresh.size() == 64,
                "ASTRA-R2-SVC-11 fresh capture after abandoned InFlight failed");
        expectRed(static_cast<int>(rgbaFresh[0]), 126, "ASTRA-R2-SVC-11 fresh capture after abandoned InFlight");
    }

    // Resolution change (4x4 -> 8x6): double-buffered capture adjusts cleanly off the render thread.
    auto resizedPlan = makeFeedbackCustomPlan(4, accumWgsl);
    resizedPlan["session"]["width"] = 8;
    resizedPlan["session"]["height"] = 6;
    resizedPlan["control"]["ops"][2]["values"] = {8.0, 6.0};
    require(session->prepareAndPublishPlan(resizedPlan, reg, controlStates, false, &diag),
            "LiveRenderSession resized rev 4 prepare failed: " + diag.detail);
    {
        WGPUTextureDescriptor td8 = WGPU_TEXTURE_DESCRIPTOR_INIT;
        td8.size = {8, 6, 1};
        td8.format = WGPUTextureFormat_RGBA8Unorm;
        td8.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc;
        WgpuHandle<WGPUTexture, wgpuTextureRelease> resizedTex(wgpuDeviceCreateTexture(bundle->device.get(), &td8));
        WgpuHandle<WGPUTextureView, wgpuTextureViewRelease> resizedView(wgpuTextureCreateView(resizedTex.get(), nullptr));
        require(bool(resizedTex) && bool(resizedView), "Failed to create resized present target");
        std::vector<std::uint8_t> rgba8;
        std::uint32_t w8 = 0, h8 = 0;
        std::atomic<bool> stopPoll{false};
        std::thread poller([&] {
            while (!stopPoll.load(std::memory_order_acquire)) {
                wgpuDevicePoll(bundle->device.get(), false, nullptr);
                wgpuInstanceProcessEvents(bundle->instance.get());
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
        });
        const bool ok8 = session->readLastFrameRgba(
            rgba8, w8, h8, std::chrono::milliseconds(5000), [&] {
                RenderFrameContext ctx;
                ctx.streamSeconds = static_cast<double>(frameIdx) / 60.0;
                ctx.dtSeconds = 1.0 / 60.0;
                ctx.presentationSeconds = ctx.streamSeconds;
                ctx.surfaceWidth = 8;
                ctx.surfaceHeight = 6;
                ctx.scaledWidth = 8;
                ctx.scaledHeight = 6;
                ctx.frameIndex = frameIdx++;
                ctx.running = true;
                require(session->renderFrame(bundle->device.get(), bundle->queue.get(), resizedView.get(),
                                             static_cast<std::uint32_t>(WGPUTextureFormat_RGBA8Unorm), ctx),
                        "LiveRenderSession resized renderFrame failed");
            });
        stopPoll.store(true, std::memory_order_release);
        poller.join();
        require(ok8 && w8 == 8 && h8 == 6 && rgba8.size() == std::size_t{8} * 6 * 4,
                "Resized double-buffered capture dimensions mismatch");
        expectRed(static_cast<int>(rgba8[0]), 64, "Resized capture frame 0");
    }

    session->reclaimAll();
    session.reset();
    targetView.reset();
    targetTex.reset();
    bundle.reset();
}

} // namespace

int main() {
    try {
        const auto gpuOpts = selectAdapterOptions();
        testCapabilities();
        testCustomShaderFrameGoldensAndNegativeControls(gpuOpts);
        testErrorKeepsPreviousPlanAndMapsLineNumber(gpuOpts);
        testDeviceLostRecovery(gpuOpts);
        testLiveRenderSessionCustomShaderAndFeedback(gpuOpts);
        std::cout << "realtime-custom-shader-gpu: all golden, mapped-error, LiveSession rejection, uncaptured-error, premul-alpha, LiveRenderSession WP21/WP23, and R7 device-lost recovery tests passed ("
                  << (gpuOpts.softwareAdapter ? "software-adapter" : "default-adapter") << ")\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "realtime-custom-shader-gpu failed: " << error.what() << '\n';
        return 1;
    }
}
