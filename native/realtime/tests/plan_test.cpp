#include "nodetool/realtime/plan.h"
#include <fstream>
#include <iostream>
#include <sstream>
#include <stdexcept>

namespace {
using namespace nt::realtime;
using Json = nlohmann::json;
void require(bool value, const std::string& detail) { if (!value) { throw std::runtime_error(detail); } }
Registry registry() {
    Registry result;
    result.modules.emplace("filters/blur@1", ModuleDefinition{{{"src", {"encoded-sdr", "premultiplied", std::nullopt}}}, 1, false});
    result.kernels.emplace("oscillator", KernelDefinition{{}, {"session"}, false});
    result.kernels.emplace("gain", KernelDefinition{{"session"}, {"session"}, false});
    result.kernels.emplace("block-delay", KernelDefinition{{"session"}, {"session"}, true});
    result.analyticOps = {"constant", "add"};
    result.statefulOps = {"damp"};
    return result;
}
Json fixture(const std::string& name) {
    std::ifstream input(std::string(NT_FIXTURES) + "/" + name + ".json");
    require(input.good(), "Missing fixture: " + name);
    return Json::parse(input);
}
void rejected(const Json& input, const std::string& node, const std::string& reason, const Plan* previous = nullptr) {
    const auto result = loadPlan(input.dump(), registry(), previous);
    require(!result.plan && result.error.has_value(), "Invalid plan accepted: " + reason);
    require(result.error->node == node && result.error->reason == reason,
        "Wrong error: " + result.error->node + "/" + result.error->reason + " expected " + node + "/" + reason);
}
void accepted(const Json& input) {
    const auto result = loadPlan(input.dump(), registry());
    require(result.plan != nullptr, result.error ? result.error->node + ": " + result.error->reason + " " + result.error->detail : "No plan");
}
}

int main() {
    try {
        const auto base = fixture("mixed");
        accepted(base);
        auto optionalRegistry = registry();
        optionalRegistry.modules.at("filters/blur@1").inputs.emplace("mask", TextureInput{"encoded-sdr", "premultiplied", {}, true});
        require(loadPlan(base.dump(), optionalRegistry).plan != nullptr, "Omitted optional input rejected");
        auto optionalPlan = base;
        optionalPlan["render"]["passes"][0]["inputs"]["mask"] = "t0";
        require(loadPlan(optionalPlan.dump(), optionalRegistry).plan != nullptr, "Bound optional input rejected");
        optionalPlan["render"]["passes"][0]["inputs"].erase("src");
        require(!loadPlan(optionalPlan.dump(), optionalRegistry).plan, "Missing required input accepted");
        optionalPlan = base; optionalPlan["render"]["passes"][0]["inputs"]["extra"] = "t0";
        require(!loadPlan(optionalPlan.dump(), optionalRegistry).plan, "Unknown input accepted");
        auto binding = base;
        binding["params"][0]["audioControl"] = 0;
        rejected(binding, "gain", "register");
        auto producer = binding["control"]["ops"][0];
        producer["node"] = "audio-constant"; producer["domain"] = "audio";
        binding["control"]["ops"].push_back(producer);
        accepted(binding);
        binding["params"][0]["audioControl"] = 1;
        rejected(binding, "gain", "register");
        binding["params"][0]["audioControl"] = 0;
        binding["params"][0]["value"] = {1, 2};
        rejected(binding, "gain", "parameter");
        auto render = base;
        render["params"].push_back({{"slot", 1}, {"node", "constant"}, {"field", "value"}, {"smooth", "none"},
                                    {"sync", "immediate"}, {"value", 0.25}, {"renderConstant", 0}});
        accepted(render);
        auto renderCase = render; renderCase["params"][1]["renderConstant"] = 1;
        rejected(renderCase, "constant", "register");
        renderCase = render; renderCase["params"][1]["sync"] = "audio";
        rejected(renderCase, "constant", "param_sync");
        renderCase = render; renderCase["params"][1]["smooth"] = "ramp";
        rejected(renderCase, "constant", "smoothing");
        renderCase = render; renderCase["params"][1]["value"] = {1, 2};
        rejected(renderCase, "constant", "parameter");
        renderCase = render; renderCase["params"][1]["audioControl"] = 0;
        rejected(renderCase, "constant", "parameter");
        renderCase = render; renderCase["params"].push_back(render["params"][1]);
        renderCase["params"][2]["slot"] = 2; renderCase["params"][2]["field"] = "other";
        rejected(renderCase, "constant", "register");
        renderCase = render; renderCase["control"]["registers"] = 2;
        renderCase["control"]["ops"].push_back({{"node", "sum"}, {"op", "add"}, {"domain", "render"}, {"out", 1}, {"in", {0, 0}}, {"values", Json::array()}});
        accepted(renderCase);
        renderCase["params"][1]["renderConstant"] = 1;
        rejected(renderCase, "constant", "register");
        auto synced = render;
        synced["control"]["ops"].push_back({{"node", "constant"}, {"op", "constant"}, {"domain", "audio"}, {"out", 0}, {"in", Json::array()}, {"values", {0.5}}});
        synced["params"][1]["sync"] = "synced"; synced["params"][1]["audioConstant"] = 0;
        accepted(synced);
        auto syncedCase = synced; syncedCase["params"][1]["sync"] = "immediate";
        rejected(syncedCase, "constant", "param_sync");
        syncedCase = synced; syncedCase["params"][1]["sync"] = "audio";
        rejected(syncedCase, "constant", "param_sync");
        syncedCase = synced; syncedCase["params"][1].erase("renderConstant"); syncedCase["params"][1]["sync"] = "audio";
        accepted(syncedCase);
        syncedCase["params"][1]["sync"] = "immediate";
        rejected(syncedCase, "constant", "param_sync");
        syncedCase = synced; syncedCase["params"][1]["audioConstant"] = 1;
        rejected(syncedCase, "constant", "register");
        syncedCase = synced; syncedCase["control"]["ops"][1]["values"] = {0.5, 1};
        rejected(syncedCase, "constant", "parameter");
        auto alphaRegistry = registry();
        ModuleDefinition unpremultiply{{{"source", {"encoded-sdr", "premultiplied", std::nullopt}}}, 0, false};
        unpremultiply.outputAlpha = "straight";
        alphaRegistry.modules.emplace("alpha.premulToStraight@1", unpremultiply);
        alphaRegistry.modules.emplace("keyer@1", ModuleDefinition{{{"src", {"encoded-sdr", "straight", std::nullopt}}}, 0, false});
        auto reverse = base;
        auto straightOutput = base["render"]["passes"][0]["output"]; straightOutput["alpha"] = "straight";
        reverse["render"]["passes"].push_back({{"node", "unpremultiply"}, {"module", "alpha.premulToStraight@1"}, {"inputs", {{"source", "blur"}}},
                                              {"uniforms", Json::array()}, {"retention", "retained"}, {"output", straightOutput}});
        reverse["render"]["passes"].push_back({{"node", "key"}, {"module", "keyer@1"}, {"inputs", {{"src", "unpremultiply"}}},
                                              {"uniforms", Json::array()}, {"retention", "retained"}, {"output", base["render"]["passes"][0]["output"]}});
        reverse["render"]["present"]["source"] = "key";
        require(loadPlan(reverse.dump(), alphaRegistry).plan != nullptr, "Reverse alpha conversion rejected");
        const auto alphaRejected = [&](const Json& input, const std::string& node) {
            const auto result = loadPlan(input.dump(), alphaRegistry);
            require(!result.plan && result.error && result.error->node == node && result.error->reason == "alpha", "Alpha rule accepted: " + node);
        };
        auto alphaCase = reverse; alphaCase["render"]["passes"][1]["output"]["alpha"] = "premultiplied";
        alphaRejected(alphaCase, "unpremultiply");
        alphaCase = reverse; alphaCase["render"]["passes"][0]["output"]["alpha"] = "straight";
        alphaRejected(alphaCase, "blur");
        alphaCase = reverse; alphaCase["render"]["passes"][2]["inputs"]["src"] = "blur";
        alphaRejected(alphaCase, "key");
        alphaCase = reverse; alphaCase["render"]["present"]["source"] = "unpremultiply";
        alphaRejected(alphaCase, "unpremultiply");
        const auto active = loadPlan(base.dump(), registry());
        rejected(fixture("invalid-cycle"), "gain", "cycle");
        rejected(fixture("invalid-kind"), "blur", "kind");
        rejected(fixture("invalid-channel"), "gain", "channels");
        rejected(fixture("invalid-kernel"), "gain", "unknown_kernel");
        auto candidate = base;
        candidate["render"]["passes"][0]["module"] = "unknown";
        rejected(candidate, "blur", "unknown_module", active.plan.get());
        require(*active.plan == base, "Rejected load changed the active description");
        candidate = base; candidate["schemaVersion"] = 2;
        rejected(candidate, "$plan", "structure");
        candidate = base; candidate["audio"]["nodes"][1]["in"][0] = 0;
        rejected(candidate, "gain", "structure");
        candidate = base; candidate["audio"]["nodes"][1]["extra"] = true;
        rejected(candidate, "gain", "structure");
        candidate = base; candidate["audio"]["nodes"][1]["out"][0] = 55;
        rejected(candidate, "gain", "missing_buffer");
        candidate = base; candidate["audio"]["nodes"][1]["out"][0] = 0;
        candidate["audio"]["sinks"][0]["buffer"] = 0;
        rejected(candidate, "gain", "buffer_liveness");
        candidate = base; candidate["audio"]["buffers"].push_back({{"id", 2}, {"channels", "stereo"}});
        candidate["audio"]["sinks"][0]["buffer"] = 2;
        rejected(candidate, "audio-out", "missing_producer");
        candidate = base; candidate["audio"]["nodes"][1]["params"][0] = 55;
        rejected(candidate, "gain", "missing_param");
        candidate = base; candidate["params"][0]["sync"] = "immediate";
        rejected(candidate, "gain", "param_sync");
        candidate = base; candidate["params"][0]["sync"] = "synced";
        require(loadPlan(candidate.dump(), registry()).plan != nullptr, "A synced audio parameter was rejected");
        candidate = base; candidate["audio"]["nodes"][1]["in"][0]["output"] = 55;
        rejected(candidate, "gain", "port");
        candidate = base; std::swap(candidate["audio"]["nodes"][0], candidate["audio"]["nodes"][1]);
        rejected(candidate, "gain", "order");
        candidate = base; candidate["audio"]["nodes"][1]["node"] = "osc";
        rejected(candidate, "osc", "duplicate_node");
        candidate = base; candidate["params"][0]["slot"] = 3; candidate["audio"]["nodes"][1]["params"][0] = 3;
        rejected(candidate, "gain", "param_slot_changed", active.plan.get());
        candidate = base; candidate["slots"][0]["output"]["alpha"] = "straight";
        rejected(candidate, "blur", "alpha");
        candidate = base; candidate["render"]["passes"][0]["output"]["format"] = "rgba16float";
        accepted(candidate);
        auto fixedFormat = registry(); fixedFormat.modules.at("filters/blur@1").floatOutput = false;
        const auto noFloat = loadPlan(candidate.dump(), fixedFormat);
        require(!noFloat.plan && noFloat.error && noFloat.error->node == "blur" && noFloat.error->reason == "format", "A float pass ran a module without float output");
        candidate = base; candidate["slots"][0]["output"]["colorSpace"] = "linear";
        const auto warning = loadPlan(candidate.dump(), registry());
        require(warning.plan && warning.warnings.size() == 1 && warning.warnings[0].reason == "color_space", "Color mismatch must warn");
        candidate = base; candidate["control"]["ops"][0]["in"] = {0};
        rejected(candidate, "constant", "cycle");
        candidate = base; candidate["control"]["ops"][0]["out"] = 9;
        rejected(candidate, "constant", "register");
        candidate = base; candidate["render"]["passes"][0]["inputs"]["src"] = "blur";
        rejected(candidate, "blur", "cycle");
        candidate = base;
        candidate["audio"]["nodes"][0]["kernel"] = "block-delay";
        candidate["audio"]["nodes"][0]["in"] = Json::array({{{"node", "gain"}, {"output", 0}}});
        rejected(candidate, "osc", "delay"); // Missing delayFrames rejected before cycle exemption.
        candidate["audio"]["nodes"][0]["delayFrames"] = 64;
        rejected(candidate, "osc", "delay"); // Sub-quantum delayFrames rejected.
        candidate["audio"]["nodes"][0]["delayFrames"] = 128;
        accepted(candidate); // The declared block-delay (>= 1 quantum) breaks this cycle.

        // Reusing an expired buffer remains valid when logical edges retain
        // their producer identity independently of the physical buffer id.
        candidate = base;
        auto third = candidate["audio"]["nodes"][1];
        third["node"] = "gain2"; third["in"][0]["node"] = "gain"; third["out"][0] = 0;
        candidate["audio"]["nodes"].push_back(third);
        candidate["audio"]["sinks"][0]["buffer"] = 0;
        accepted(candidate);

        // Large chain: graph checking must not recurse or rescan every prior node.
        candidate = base;
        auto& passes = candidate["render"]["passes"];
        const auto prototype = passes[0]; passes.clear();
        for (unsigned index = 0; index < 10000; ++index) {
            auto pass = prototype;
            pass["node"] = "p" + std::to_string(index);
            pass["inputs"]["src"] = index == 0 ? "t0" : "p" + std::to_string(index - 1);
            passes.push_back(std::move(pass));
        }
        candidate["render"]["present"]["source"] = "p9999";
        accepted(candidate);
        passes[0]["inputs"]["src"] = "p9999";
        rejected(candidate, "p0", "cycle");
        require(loadPlan("{", registry()).error.has_value(), "Malformed JSON accepted");
        std::cout << "Plan schema and semantic fixtures passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
