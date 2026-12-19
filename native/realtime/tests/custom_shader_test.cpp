// Core (GPU-free) tests for WP21 custom WGSL fragment shaders:
// - plan IR schema + semantic validation of render.customShaders
// - deterministic WGSL error line/column mapping (Naga, Tint, generic formats)
// - RenderSchedule & RenderStateStore behavior across custom shader edits
#include "nodetool/realtime/custom_shader.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/plan.h"
#include "nodetool/realtime/render.h"

#include <fstream>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>

namespace {
using namespace nt::realtime;

void require(bool condition, const std::string& message) {
    if (!condition) { throw std::runtime_error(message); }
}

Plan makeValidPlan(const std::string& userSource, const std::string& retention = "volatile", const std::string& nodeId = "fx_shader") {
    const std::vector<CustomShaderInputBinding> inputs = {
        {"image0", "linear", "premultiplied", true}
    };
    const std::vector<CustomShaderUniformSpec> uniforms = {
        {"time", "f32", 0, 1, false},
        {"dt", "f32", 4, 1, false},
        {"resolution", "vec2f", 8, 2, false},
        {"beats", "f32", 16, 1, false},
        {"frame", "f32", 20, 1, false},
        {"param0", "f32", 24, 1, false}
    };
    const auto canonical = buildCanonicalCustomShader(nodeId, userSource, inputs, uniforms, 32);
    return {
        {"schemaVersion", 1},
        {"revision", 1},
        {"session", {{"sampleRate", 48000}, {"quantum", 128}, {"channels", "stereo"}, {"width", 8}, {"height", 8}, {"seed", 1}}},
        {"params", Plan::array()},
        {"slots", Plan::array()},
        {"control", {
            {"registers", 6},
            {"ops", {
                {{"node", "t"}, {"op", "time.seconds"}, {"domain", "render"}, {"out", 0}, {"in", Plan::array()}, {"values", Plan::array()}},
                {{"node", "dt"}, {"op", "time.dt"}, {"domain", "render"}, {"out", 1}, {"in", Plan::array()}, {"values", Plan::array()}},
                {{"node", "res"}, {"op", "constant"}, {"domain", "render"}, {"out", 2}, {"in", Plan::array()}, {"values", {8.0, 8.0}}},
                {{"node", "beats"}, {"op", "time.beats"}, {"domain", "render"}, {"out", 3}, {"in", Plan::array()}, {"values", Plan::array()}},
                {{"node", "frame"}, {"op", "time.frame"}, {"domain", "render"}, {"out", 4}, {"in", Plan::array()}, {"values", Plan::array()}},
                {{"node", "p0"}, {"op", "constant"}, {"domain", "render"}, {"out", 5}, {"in", Plan::array()}, {"values", {0.5}}}
            }},
            {"stateful", Plan::array()}
        }},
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
                    {{"name", "param0"}, {"type", "f32"}, {"offset", 24}}
                }},
                {"uniformSize", 32}
            }}},
            {"passes", {{
                {"node", nodeId},
                {"module", canonical.module},
                {"inputs", Plan::object()},
                {"uniforms", {0, 1, 2, 3, 4, 5}},
                {"retention", retention},
                {"output", {{"format", "rgba8unorm"}, {"size", {{"kind", "session"}}}, {"colorSpace", "linear"}, {"alpha", "premultiplied"}}}
            }}},
            {"present", {{"source", nodeId}, {"colorSpace", "linear"}}}
        }},
        {"audio", {{"buffers", Plan::array()}, {"nodes", Plan::array()}, {"sinks", Plan::array()}}}
    };
}

void testErrorLineMapping() {
    // 1. Naga diagnostic format (`┌─ wgsl:<line>:<col>`).
    constexpr std::uint32_t kOffset = 30;
    constexpr std::uint32_t kCount = 5;
    const std::string nagaError =
        "Shader '' parsing error: expected ';', found 'return'\n"
        "   ┌─ wgsl:33:5\n"
        "   │\n"
        "33 │   return vec4f(1.0);\n"
        "   │   ^^^^^^ expected ';'";
    const auto mapped = mapCustomShaderError("fx_shader", nagaError, kOffset, kCount);
    require(mapped.mapped && mapped.inUserSource, "Naga error should map inside user source");
    require(mapped.node == "fx_shader", "Diagnostic node mismatch");
    require(mapped.wrappedLine == 33 && mapped.wrappedColumn == 5, "Wrapped line/col mismatch");
    require(mapped.sourceLine == 3 && mapped.sourceColumn == 5, "Mapped user line/col mismatch");
    require(mapped.message.find("line 3, col 5:") == 0, "Prefix should report line 3, col 5: " + mapped.message);
    require(mapped.message.find("source:3:5") != std::string::npos, "Rewritten wgsl span missing");
    require(mapped.message.find("wgsl:33:5") == std::string::npos, "Raw wrapped line should be rewritten");

    // 2. Negative control: wrong offset must produce a different line.
    const auto wrongOffset = mapCustomShaderError("fx_shader", nagaError, kOffset + 1, kCount);
    require(wrongOffset.sourceLine != 3, "Negative control: shifted offset must not map to line 3");

    // 3. `line <L>, column <C>` format.
    const auto lineKw = mapCustomShaderError("node_b", "type mismatch at line 34, column 12", kOffset, kCount);
    require(lineKw.mapped && lineKw.inUserSource && lineKw.sourceLine == 4 && lineKw.sourceColumn == 12,
            "line/column format mapping failed");

    // 4. Generic `shader:<L>:<C>` format.
    const auto generic = mapCustomShaderError("node_c", "shader:31:2: unknown identifier", kOffset, kCount);
    require(generic.mapped && generic.inUserSource && generic.sourceLine == 1 && generic.sourceColumn == 2,
            "generic colon format mapping failed");

    // 5. Gutter-only format.
    const auto gutter = mapCustomShaderError("node_d", "  35 | return vec4f(0.0);", kOffset, kCount);
    require(gutter.mapped && gutter.inUserSource && gutter.sourceLine == 5 && gutter.sourceColumn == 0,
            "gutter format mapping failed");

    // 6. Epilogue error (for example missing `fn fragment`).
    const auto epilogue = mapCustomShaderError("node_e", "unresolved function 'fragment' at wgsl:38:10", kOffset, kCount);
    require(epilogue.mapped && !epilogue.inUserSource && epilogue.sourceLine == kCount,
            "epilogue error should clamp to sourceLineCount");
    require(epilogue.message.find("wrapper epilogue") != std::string::npos,
            "epilogue error should mention wrapper epilogue");

    // 7. Preamble error.
    const auto preamble = mapCustomShaderError("node_f", "error at wgsl:10:1", kOffset, kCount);
    require(preamble.mapped && !preamble.inUserSource && preamble.sourceLine == 1,
            "preamble error should map to line 1");
    require(preamble.message.find("wrapper preamble") != std::string::npos,
            "preamble error should mention wrapper preamble");
}

void testPlanLoaderValidation() {
    Registry registry;
    registerControlOperations(registry);

    const std::string goodSrc = "fn fragment(uv: vec2f) -> vec4f {\n  return vec4f(uv, uniforms.param0, 1.0);\n}";
    const Plan valid = makeValidPlan(goodSrc);
    const auto loaded = loadPlan(valid.dump(), registry);
    require(loaded.plan != nullptr && !loaded.error.has_value(),
            "Valid custom shader plan rejected: " + (loaded.error ? loaded.error->detail : ""));

    // Negative control 13 (A6/S4): extractCustomShaders rejects malformed JSON without throwing.
    {
        std::unordered_map<std::string, ModuleDefinition> mods;
        const Plan malformed = {{"render", {{"customShaders", {{{"node", "broken"}}}}}}};
        const auto err = extractCustomShaders(malformed, registry, mods);
        require(err.has_value() && err->node == "broken" && err->reason == "structure",
                "A6/S4: malformed customShaders entry must return structured diagnostic");
    }

    // Negative control 14 (A9): comment-split stage attributes rejected natively as well.
    {
        const Plan commentBypass = makeValidPlan("@vertex/**/fn v() -> @builtin(position) vec4f { return vec4f(0.0); }\nfn fragment(uv: vec2f) -> vec4f { return vec4f(1.0); }");
        const auto res = loadPlan(commentBypass.dump(), registry);
        require(!res.plan && res.error && res.error->reason == "custom_shader",
                "A9: comment-split @vertex attribute must reject in native loader");
    }

    // Negative control 1: non-custom: prefix rejected.
    {
        Plan bad = valid;
        bad["render"]["customShaders"][0]["module"] = "sources.solid@1";
        bad["render"]["passes"][0]["module"] = "sources.solid@1";
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "fx_shader" && res.error->reason == "custom_shader",
                "Non-custom: module prefix should reject");
    }

    // Negative control 2: mismatched sourceLineCount rejected.
    {
        Plan bad = valid;
        bad["render"]["customShaders"][0]["sourceLineCount"] = 99;
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "fx_shader" && res.error->reason == "custom_shader",
                "Mismatched sourceLineCount should reject");
    }

    // Negative control 3: out-of-range sourceLineOffset rejected.
    {
        Plan bad = valid;
        bad["render"]["customShaders"][0]["sourceLineOffset"] = 500;
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "fx_shader" && res.error->reason == "custom_shader",
                "Out-of-range sourceLineOffset should reject");
    }

    // Negative control 4: misaligned vec2f uniform offset rejected.
    {
        Plan bad = valid;
        bad["render"]["customShaders"][0]["uniforms"][2]["offset"] = 12; // vec2f requires 8-byte alignment
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "fx_shader" && res.error->reason == "custom_shader",
                "Misaligned vec2f uniform offset should reject");
    }

    // Negative control 5: overlapping uniform offset rejected.
    {
        Plan bad = valid;
        bad["render"]["customShaders"][0]["uniforms"][1]["offset"] = 0; // overlaps time at 0
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "fx_shader" && res.error->reason == "custom_shader",
                "Overlapping uniform offset should reject");
    }

    // Negative control 6: duplicate custom shader module rejected.
    {
        Plan bad = valid;
        bad["render"]["customShaders"].push_back(bad["render"]["customShaders"][0]);
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->reason == "duplicate_module",
                "Duplicate custom shader module should reject");
    }

    // Negative control 7: wrong pass uniform count rejected.
    {
        Plan bad = valid;
        bad["render"]["passes"][0]["uniforms"] = {0, 1};
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "fx_shader" && res.error->reason == "uniform",
                "Wrong uniform count on custom shader pass should reject");
    }

    // Negative control 8 (A5/S2): tampered WGSL that diverges from canonical source wrapper must reject.
    {
        Plan bad = valid;
        bad["render"]["customShaders"][0]["wgsl"] =
            bad["render"]["customShaders"][0]["wgsl"].get<std::string>() + "\n// tampered";
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "fx_shader" && res.error->reason == "custom_shader",
                "A5/S2: tampered WGSL diverging from canonical wrapper must reject");
    }

    // Negative control 9 (A5/S2): non-canonical entry point must reject.
    {
        Plan bad = valid;
        bad["render"]["customShaders"][0]["entryPoint"] = "evil_entry";
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "fx_shader" && res.error->reason == "custom_shader",
                "A5/S2: non-canonical entryPoint must reject");
    }

    // Negative control 10 (A11/S3): scalar control register bound to vec2f custom uniform must reject at load time.
    {
        Plan bad = valid;
        // Register 0 is time.seconds (width 1), uniform 2 is resolution (vec2f, width 2).
        bad["render"]["passes"][0]["uniforms"] = {0, 1, 0, 3, 4, 5};
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "fx_shader" && res.error->reason == "uniform_width",
                "A11/S3: scalar register bound to vec2f custom uniform must reject at loadPlan");
    }

    // Negative control 11 (A12): forged module digest must reject at load time.
    {
        Plan bad = valid;
        bad["render"]["customShaders"][0]["module"] = "custom:fx_shader@deadbeefdeadbeef";
        bad["render"]["passes"][0]["module"] = "custom:fx_shader@deadbeefdeadbeef";
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "fx_shader" && res.error->reason == "custom_shader",
                "A12: forged module digest must reject at loadPlan");
    }

    // Negative control 12 (A12): pass node differing from custom shader definition node must reject.
    {
        Plan bad = valid;
        bad["render"]["passes"][0]["node"] = "other_pass";
        bad["render"]["present"]["source"] = "other_pass";
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "other_pass" && res.error->reason == "custom_shader",
                "A12: pass node differing from custom shader definition node must reject");
    }

    // Negative control 13 (A5/S2 partial): missing mandatory standard uniform prefix (time/dt/resolution/beats/frame) must reject.
    {
        const std::vector<CustomShaderInputBinding> inputs = {{"image0", "linear", "premultiplied", true}};
        const std::vector<CustomShaderUniformSpec> shortUniforms = {
            {"time", "f32", 0, 1, false},
            {"dt", "f32", 4, 1, false},
            {"resolution", "vec2f", 8, 2, false},
            {"frame", "f32", 16, 1, false} // missing beats!
        };
        const auto canonicalShort = buildCanonicalCustomShader("fx_shader", goodSrc, inputs, shortUniforms, 24);
        Plan bad = valid;
        bad["render"]["customShaders"][0]["module"] = canonicalShort.module;
        bad["render"]["customShaders"][0]["wgsl"] = canonicalShort.wgsl;
        bad["render"]["customShaders"][0]["sourceLineOffset"] = canonicalShort.sourceLineOffset;
        bad["render"]["customShaders"][0]["sourceLineCount"] = canonicalShort.sourceLineCount;
        bad["render"]["customShaders"][0]["uniforms"] = {
            {{"name", "time"}, {"type", "f32"}, {"offset", 0}},
            {{"name", "dt"}, {"type", "f32"}, {"offset", 4}},
            {{"name", "resolution"}, {"type", "vec2f"}, {"offset", 8}},
            {{"name", "frame"}, {"type", "f32"}, {"offset", 16}}
        };
        bad["render"]["customShaders"][0]["uniformSize"] = 24;
        bad["render"]["passes"][0]["module"] = canonicalShort.module;
        bad["render"]["passes"][0]["uniforms"] = {0, 1, 2, 4};
        const auto res = loadPlan(bad.dump(), registry);
        require(!res.plan && res.error && res.error->node == "fx_shader" && res.error->reason == "custom_shader",
                "A5/S2: custom shader omitting mandatory standard uniform prefix must reject");
    }

    // AC2/SC1: ControlExecutor arity, width, stateful scalar-only, constant-width, and scalar-broadcast rules at loadPlan.
    {
        const std::vector<CustomShaderInputBinding> inputs = {{"image0", "linear", "premultiplied", true}};
        const std::vector<CustomShaderUniformSpec> vec3Uniforms = {
            {"time", "f32", 0, 1, false},
            {"dt", "f32", 4, 1, false},
            {"resolution", "vec2f", 8, 2, false},
            {"beats", "f32", 16, 1, false},
            {"frame", "f32", 20, 1, false},
            {"tint", "vec3f", 32, 3, false}
        };
        const auto canonicalVec3 = buildCanonicalCustomShader("fx_shader", goodSrc, inputs, vec3Uniforms, 48);
        auto makeVec3Plan = [&]() {
            Plan p = valid;
            p["render"]["customShaders"][0]["module"] = canonicalVec3.module;
            p["render"]["customShaders"][0]["wgsl"] = canonicalVec3.wgsl;
            p["render"]["customShaders"][0]["sourceLineOffset"] = canonicalVec3.sourceLineOffset;
            p["render"]["customShaders"][0]["sourceLineCount"] = canonicalVec3.sourceLineCount;
            p["render"]["customShaders"][0]["uniforms"] = {
                {{"name", "time"}, {"type", "f32"}, {"offset", 0}},
                {{"name", "dt"}, {"type", "f32"}, {"offset", 4}},
                {{"name", "resolution"}, {"type", "vec2f"}, {"offset", 8}},
                {{"name", "beats"}, {"type", "f32"}, {"offset", 16}},
                {{"name", "frame"}, {"type", "f32"}, {"offset", 20}},
                {{"name", "tint"}, {"type", "vec3f"}, {"offset", 32}}
            };
            p["render"]["customShaders"][0]["uniformSize"] = 48;
            p["render"]["passes"][0]["module"] = canonicalVec3.module;
            return p;
        };

        // 1. Negative: add(vec2, vec3) feeding vec3f uniform must reject with control_width.
        Plan badAdd = makeVec3Plan();
        badAdd["control"]["registers"] = 8;
        badAdd["control"]["ops"].push_back({{"node", "v3"}, {"op", "constant"}, {"domain", "render"}, {"out", 6}, {"in", Plan::array()}, {"values", {1.0, 2.0, 3.0}}});
        badAdd["control"]["ops"].push_back({{"node", "bad_add"}, {"op", "add"}, {"domain", "render"}, {"out", 7}, {"in", {2, 6}}, {"values", Plan::array()}});
        badAdd["render"]["passes"][0]["uniforms"] = {0, 1, 2, 3, 4, 7};
        const auto addRes = loadPlan(badAdd.dump(), registry);
        require(!addRes.plan && addRes.error && addRes.error->node == "bad_add" && addRes.error->reason == "control_width",
                "AC2/SC1: add(vec2, vec3) must reject at loadPlan");

        // 2. Negative: vector-fed vec2(vec2, scalar) must reject with control_width.
        Plan badPack = valid;
        badPack["control"]["registers"] = 7;
        badPack["control"]["ops"].push_back({{"node", "bad_vec2"}, {"op", "vec2"}, {"domain", "render"}, {"out", 6}, {"in", {2, 0}}, {"values", Plan::array()}});
        badPack["render"]["passes"][0]["uniforms"] = {0, 1, 6, 3, 4, 5};
        const auto packRes = loadPlan(badPack.dump(), registry);
        require(!packRes.plan && packRes.error && packRes.error->node == "bad_vec2" && packRes.error->reason == "control_width",
                "AC2/SC1: vector-fed vec2 must reject at loadPlan");

        // 3. Negative: scalar-only stateful op (counter) fed a vec2 must reject with control_width.
        Plan badStateful = valid;
        badStateful["control"]["registers"] = 7;
        badStateful["control"]["stateful"].push_back({
            {"node", "bad_cnt"}, {"op", "counter"}, {"stateVersion", 1},
            {"domain", "render"}, {"out", 6}, {"in", {2, 0}}, {"values", Plan::array()}
        });
        badStateful["render"]["passes"][0]["uniforms"] = {0, 1, 2, 3, 4, 6};
        const auto stRes = loadPlan(badStateful.dump(), registry);
        require(!stRes.plan && stRes.error && stRes.error->node == "bad_cnt" && stRes.error->reason == "control_width",
                "AC2/SC1: scalar-only stateful op fed vec2 must reject at loadPlan");

        // 4. Negative: constant with 0 values or >4 values must reject at loadPlan.
        Plan badConst = valid;
        badConst["control"]["ops"][5]["values"] = Plan::array();
        const auto constRes = loadPlan(badConst.dump(), registry);
        require(!constRes.plan && constRes.error && constRes.error->node == "p0" && constRes.error->reason == "control_values",
                "AC2/SC1: empty constant values must reject at loadPlan");

        Plan badConstWide = valid;
        badConstWide["control"]["ops"][5]["values"] = {1.0, 2.0, 3.0, 4.0, 5.0};
        const auto wideRes = loadPlan(badConstWide.dump(), registry);
        require(!wideRes.plan && wideRes.error && wideRes.error->node == "p0",
                "AC2/SC1: 5-lane constant values must reject at loadPlan");

        // 5. Positive: scalar-broadcast add(scalar, vec3) feeding vec3f uniform must pass.
        Plan goodBroadcast = makeVec3Plan();
        goodBroadcast["control"]["registers"] = 8;
        goodBroadcast["control"]["ops"].push_back({{"node", "v3"}, {"op", "constant"}, {"domain", "render"}, {"out", 6}, {"in", Plan::array()}, {"values", {1.0, 2.0, 3.0}}});
        goodBroadcast["control"]["ops"].push_back({{"node", "bcast_add"}, {"op", "add"}, {"domain", "render"}, {"out", 7}, {"in", {5, 6}}, {"values", Plan::array()}});
        goodBroadcast["render"]["passes"][0]["uniforms"] = {0, 1, 2, 3, 4, 7};
        const auto bcastRes = loadPlan(goodBroadcast.dump(), registry);
        require(bcastRes.plan != nullptr && !bcastRes.error,
                "AC2/SC1: scalar-broadcast add(scalar, vec3) feeding vec3f uniform should pass");
    }

    // AC3/SC4: integral JSON floats (e.g. 32.0, 8e0) must be accepted; fractional/negative/overflow must reject.
    {
        std::string floatJson = valid.dump();
        auto replaceOnce = [](std::string& s, const std::string& from, const std::string& to) {
            const auto pos = s.find(from);
            if (pos == std::string::npos) { throw std::runtime_error("replaceOnce pattern missing: " + from); }
            s.replace(pos, from.size(), to);
        };
        replaceOnce(floatJson, "\"uniformSize\":32", "\"uniformSize\":32.0");
        replaceOnce(floatJson, "\"offset\":8", "\"offset\":8e0");
        replaceOnce(floatJson, "\"sourceLineCount\":3", "\"sourceLineCount\":3.0");
        const auto okFloat = loadPlan(floatJson, registry);
        require(okFloat.plan != nullptr && !okFloat.error,
                "AC3/SC4: schema-valid integral JSON floats (32.0, 8e0, 3.0) must be accepted: " +
                    (okFloat.error ? okFloat.error->detail : ""));

        // Negative: fractional float.
        Plan badFrac = valid;
        badFrac["render"]["customShaders"][0]["uniformSize"] = 32.5;
        std::unordered_map<std::string, ModuleDefinition> mods;
        require(extractCustomShaders(badFrac, registry, mods).has_value(),
                "AC3/SC4: fractional uniformSize must reject");

        // Negative: negative float.
        Plan badNeg = valid;
        badNeg["render"]["customShaders"][0]["uniforms"][0]["offset"] = -4.0;
        mods.clear();
        require(extractCustomShaders(badNeg, registry, mods).has_value(),
                "AC3/SC4: negative float offset must reject");

        // Negative: uint32 overflow float.
        Plan badOverflow = valid;
        badOverflow["render"]["customShaders"][0]["sourceLineOffset"] = 4294967296.0;
        mods.clear();
        require(extractCustomShaders(badOverflow, registry, mods).has_value(),
                "AC3/SC4: uint32-overflow float sourceLineOffset must reject");
    }

    // SC2: checked-in TS-generated oracle fixture (non-ASCII node ID + comments) validates verbatim in C++.
    {
        const std::string oraclePath = std::string(NT_FIXTURES) + "/custom-shader-ts-oracle.json";
        std::ifstream in(oraclePath);
        require(in.good(), "SC2: missing TS oracle fixture: " + oraclePath);
        std::ostringstream ss;
        ss << in.rdbuf();
        const std::string oracleJson = ss.str();
        const auto oracleRes = loadPlan(oracleJson, registry);
        require(oracleRes.plan != nullptr && !oracleRes.error,
                "SC2: TS oracle fixture rejected by C++ loadPlan: " +
                    (oracleRes.error ? (oracleRes.error->node + "/" + oracleRes.error->reason + ": " + oracleRes.error->detail) : ""));
        Plan tampered = Plan::parse(oracleJson);
        tampered["render"]["customShaders"][0]["module"] = "custom:shader_%C3%A9_%CF%80%2F1@0000000000000000";
        tampered["render"]["passes"][0]["module"] = "custom:shader_%C3%A9_%CF%80%2F1@0000000000000000";
        const auto badOracle = loadPlan(tampered.dump(), registry);
        require(!badOracle.plan && badOracle.error && badOracle.error->reason == "custom_shader",
                "SC2: mutated TS oracle digest must reject");
    }

    // AC2_1/SC2_1: defensive format-1 GPU shader catalog parser must never throw on
    // null input contracts or wrong field types, and must commit atomically.
    {
        const std::vector<std::string> malformedCatalogs = {
            "{not-json",
            R"({"format":1,"modules":{"bad":{"kind":"fragment","io":{"inputs":{"source":null}}}}})",
            R"({"format":1,"modules":{"bad":{"kind":"fragment","io":{"inputs":{"source":{"alpha":123}}}}}})",
            R"({"format":1,"modules":{"bad":{"kind":"fragment","io":{"inputs":{"source":{"alpha":"bogus"}}}}}})",
            R"({"format":1,"modules":{"bad":{"kind":"fragment","io":{"inputs":{"source":{"optional":"yes"}}}}}})",
            R"({"format":1,"modules":{"bad":{"kind":"fragment","io":{"output":{"alpha":42}}}}})",
            R"({"format":1,"modules":{"bad":{"kind":"fragment","uniform":{"fields":"not-array"}}}})",
            R"({"format":1,"modules":{"bad":{"kind":"fragment","uniform":{"fields":[null]}}}})",
            // Mixed valid + malformed (`"a_good"` sorts before `"z_bad"` in nlohmann::json):
            // must parse `"a_good"` first, then reject atomically without registering it.
            R"({"format":1,"modules":{"a_good":{"kind":"fragment","io":{"inputs":{"source":{"alpha":"premultiplied"}}}},"z_bad":{"kind":"fragment","io":{"inputs":{"source":null}}}}})"
        };
        for (const auto& json : malformedCatalogs) {
            Registry reg;
            require(!registerShaderCatalogJson(json, reg),
                    "AC2_1/SC2_1: malformed shader catalog should return false: " + json);
            require(reg.modules.empty(),
                    "AC2_1/SC2_1: malformed shader catalog must not leave partial registrations: " + json);
        }

        Registry okReg;
        const std::string validCatalog =
            R"({"format":1,"modules":{"color.invert@1":{"kind":"fragment","io":{"inputs":{"source":{"alpha":"premultiplied","optional":false},"mask":{"alpha":"premultiplied","optional":true}},"output":{"alpha":"premultiplied"}},"uniform":{"size":4,"fields":[{"name":"amount","type":"f32","offset":0}]}}}})";
        require(registerShaderCatalogJson(validCatalog, okReg),
                "AC2_1/SC2_1: valid format-1 catalog should register cleanly");
        require(okReg.modules.contains("color.invert@1") &&
                    okReg.modules.at("color.invert@1").uniforms == 1 &&
                    okReg.modules.at("color.invert@1").inputs.at("mask").optional &&
                    !okReg.modules.at("color.invert@1").inputs.at("source").optional,
                "AC2_1/SC2_1: valid catalog module metadata mismatch");
    }
}

void testScheduleAndStateInvalidationOnEdit() {
    Registry registry;
    registerControlOperations(registry);
    RenderStateStore store;

    const std::string srcV1 = "fn fragment(uv: vec2f) -> vec4f {\n  return vec4f(1.0, 0.0, 0.0, 1.0);\n}";
    const std::string srcV2 = "fn fragment(uv: vec2f) -> vec4f {\n  return vec4f(0.0, 1.0, 0.0, 1.0);\n}";

    const Plan planV1 = makeValidPlan(srcV1, "retained");
    const Plan planV1Same = makeValidPlan(srcV1, "retained");
    const Plan planV2Edited = makeValidPlan(srcV2, "retained");

    auto s1 = RenderSchedule::prepare(planV1, registry, {512ull * 1024 * 1024, 0, &store});
    require(s1.schedule != nullptr && !s1.error, "Schedule v1 prepare failed");
    require(s1.schedule->linkedRetainedOutputs() == 0, "First schedule should create fresh state");

    // Unrelated edit keeping same custom shader module hash links retained state.
    auto s1Again = RenderSchedule::prepare(planV1Same, registry, {512ull * 1024 * 1024, 0, &store});
    require(s1Again.schedule != nullptr && s1Again.schedule->linkedRetainedOutputs() == 1,
            "Unchanged custom shader module hash should link retained output");

    // Editing WGSL changes the module hash, invalidating cached output.
    auto s2 = RenderSchedule::prepare(planV2Edited, registry, {512ull * 1024 * 1024, 0, &store});
    require(s2.schedule != nullptr && s2.schedule->linkedRetainedOutputs() == 0,
            "Edited custom shader module hash must not reuse stale retained output");
}

} // namespace

int main() {
    try {
        testErrorLineMapping();
        testPlanLoaderValidation();
        testScheduleAndStateInvalidationOnEdit();
        std::cout << "realtime-custom-shader: all core validation and line-mapping tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "realtime-custom-shader failed: " << error.what() << '\n';
        return 1;
    }
}
