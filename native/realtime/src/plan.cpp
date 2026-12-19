#include "nodetool/realtime/plan.h"
#include "nodetool/realtime/control.h"
#include "nodetool/realtime/custom_shader.h"
#include "plan_analysis.h"
#include "plan_schema.h"
#include <algorithm>
#include <cmath>
#include <queue>
#include <stdexcept>

namespace nt::realtime {
namespace {
using Json = nlohmann::json;
// Prepare thread only. Carries one deterministic rejection to the load boundary.
struct Rejected : std::runtime_error {
    Diagnostic diagnostic;
    Rejected(std::string node, std::string reason, std::string detail)
        : std::runtime_error(detail), diagnostic{std::move(node), std::move(reason), std::move(detail)} {}
};
[[noreturn]] void reject(const std::string& node, const std::string& reason, const std::string& detail) {
    throw Rejected(node, reason, detail);
}
std::string identity(const Json& value, const std::string& fallback) {
    if (value.is_object() && value.contains("node") && value["node"].is_string()) {
        return value["node"].get<std::string>();
    }
    return fallback;
}

// The canonical schema uses this bounded subset of JSON Schema. Unknown schema
// keywords fail closed, so extending the schema requires extending this checker.
void shape(const Json& value, const Json& schema, const std::string& parent, const std::string& path) {
    const auto node = identity(value, parent);
    constexpr std::string_view keywords[] = {"$schema", "$id", "title", "description", "type", "const", "enum",
        "oneOf", "properties", "required", "additionalProperties", "items", "minItems", "maxItems",
        "minimum", "maximum", "exclusiveMinimum", "minLength", "maxLength", "pattern"};
    for (auto item = schema.begin(); item != schema.end(); ++item) {
        if (std::find(std::begin(keywords), std::end(keywords), item.key()) == std::end(keywords)) {
            reject(node, "schema_keyword", item.key());
        }
    }
    const auto fail = [&] { reject(node, "structure", path); };
    if (schema.contains("oneOf")) {
        unsigned matches = 0;
        for (const auto& branch : schema["oneOf"]) {
            try { shape(value, branch, node, path); ++matches; }
            catch (const Rejected& error) { if (error.diagnostic.reason != "structure") { throw; } }
        }
        if (matches != 1) { fail(); }
    }
    if (schema.contains("const") && value != schema["const"]) { fail(); }
    if (schema.contains("enum") && std::find(schema["enum"].begin(), schema["enum"].end(), value) == schema["enum"].end()) { fail(); }
    if (schema.contains("type")) {
        const auto type = schema["type"].get<std::string>();
        const bool valid = (type == "object" && value.is_object()) || (type == "array" && value.is_array()) ||
            (type == "string" && value.is_string()) || (type == "boolean" && value.is_boolean()) ||
            (type == "number" && value.is_number()) || (type == "integer" && value.is_number() &&
                std::floor(value.get<double>()) == value.get<double>());
        if (!valid) { fail(); }
    }
    if (value.is_number()) {
        const double number = value.get<double>();
        if (!std::isfinite(number) || (schema.contains("minimum") && number < schema["minimum"].get<double>()) ||
            (schema.contains("maximum") && number > schema["maximum"].get<double>()) ||
            (schema.contains("exclusiveMinimum") && number <= schema["exclusiveMinimum"].get<double>())) { fail(); }
    }
    if (value.is_string()) {
        const auto& string = value.get_ref<const std::string&>();
        if ((schema.contains("minLength") && string.size() < schema["minLength"].get<std::size_t>()) ||
            (schema.contains("maxLength") && string.size() > schema["maxLength"].get<std::size_t>())) { fail(); }
        if (schema.contains("pattern")) {
            if (schema["pattern"] != "^[0-9a-f]+$") { reject(node, "schema_keyword", "unsupported pattern"); }
            if (string.empty() || string.find_first_not_of("0123456789abcdef") != std::string::npos) { fail(); }
        }
    }
    if (value.is_array()) {
        if ((schema.contains("minItems") && value.size() < schema["minItems"].get<std::size_t>()) ||
            (schema.contains("maxItems") && value.size() > schema["maxItems"].get<std::size_t>())) { fail(); }
        if (schema.contains("items")) {
            for (std::size_t i = 0; i < value.size(); ++i) { shape(value[i], schema["items"], node, path + "/" + std::to_string(i)); }
        }
    }
    if (value.is_object()) {
        if (schema.contains("required")) {
            for (const auto& key : schema["required"]) {
                if (!value.contains(key.get<std::string>())) { fail(); }
            }
        }
        for (auto field = value.begin(); field != value.end(); ++field) {
            if (schema.contains("properties") && schema["properties"].contains(field.key())) {
                shape(field.value(), schema["properties"][field.key()], node, path + "/" + field.key());
            } else if (schema.contains("additionalProperties")) {
                const auto& extra = schema["additionalProperties"];
                if (extra.is_boolean()) { if (!extra.get<bool>()) { fail(); } }
                else { shape(field.value(), extra, node, path + "/" + field.key()); }
            }
        }
    }
}

// Prepare thread only. Linear-time cycle check, including disconnected components.
void acyclic(const std::vector<std::vector<std::size_t>>& edges, const std::vector<std::string>& names) {
    std::vector<std::size_t> incoming(edges.size());
    for (const auto& targets : edges) { for (auto target : targets) { ++incoming[target]; } }
    std::queue<std::size_t> ready;
    for (std::size_t i = 0; i < incoming.size(); ++i) { if (incoming[i] == 0) { ready.push(i); } }
    std::size_t visited = 0;
    while (!ready.empty()) {
        const auto index = ready.front(); ready.pop(); ++visited;
        for (auto target : edges[index]) { if (--incoming[target] == 0) { ready.push(target); } }
    }
    if (visited != edges.size()) {
        for (std::size_t i = 0; i < incoming.size(); ++i) {
            if (incoming[i] != 0) { reject(names[i], "cycle", "Cycle has no delayed edge"); }
        }
    }
}

// A param can initialize one constant register in each control domain. The executors replace
// that register with the param table value by the param's sync policy (section 11.1).
void constantParam(const Json& param, const Json& ops, const std::unordered_map<std::string, std::size_t>& registers,
                   std::unordered_set<std::string>& bound) {
    const bool render = param.contains("renderConstant");
    const bool audio = param.contains("audioConstant");
    if (!render && !audio) { return; }
    const auto node = param["node"].get<std::string>();
    if (param.contains("audioControl")) { reject(node, "parameter", "A param cannot both read and write control registers"); }
    if (param["smooth"] != "none") { reject(node, "smoothing", "Constant register parameters apply without smoothing"); }
    const auto& sync = param["sync"];
    if ((render && audio && sync != "synced") || (!audio && sync == "audio") || (!render && sync == "immediate")) {
        reject(node, "param_sync", "The sync policy must match the domains that read the parameter");
    }
    const auto& value = param["value"];
    const std::size_t width = value.is_array() ? value.size() : 1;
    for (const auto* domain : {"render", "audio"}) {
        const auto* field = std::string_view(domain) == "render" ? "renderConstant" : "audioConstant";
        if (!param.contains(field)) { continue; }
        const auto key = std::string(domain) + ":" + std::to_string(param[field].get<unsigned>());
        const auto found = registers.find(key);
        if (found == registers.end() || !bound.insert(key).second) { reject(node, "register", "Parameter needs its own register in each domain"); }
        // Analytic ops precede stateful ones in the register index.
        if (found->second >= ops.size() || ops[found->second]["op"] != "constant") {
            reject(node, "register", "Parameter register must have a constant producer");
        }
        if (ops[found->second]["values"].size() != width) { reject(node, "parameter", "Parameter width differs from its register"); }
    }
}

void semantics(const Json& plan, const Registry& registry, const Plan* previous, std::vector<Diagnostic>& warnings) {
    std::unordered_set<unsigned> params;
    std::unordered_set<unsigned> immediateParams;
    std::unordered_map<std::string, unsigned> identities;
    for (const auto& param : plan["params"]) {
        const auto node = param["node"].get<std::string>();
        if ((param["smooth"] == "onePole") != param.contains("timeConstant")) {
            reject(node, "smoothing", "Only onePole smoothing requires a timeConstant");
        }
        const auto key = Json::array({param["node"], param["field"]}).dump();
        const auto slot = param["slot"].get<unsigned>();
        if (!params.insert(slot).second || !identities.emplace(key, slot).second) { reject(node, "duplicate_param", key); }
        if (param["sync"] == "immediate") { immediateParams.insert(slot); }
    }
    if (previous) {
        for (const auto& param : (*previous)["params"]) {
            const auto key = Json::array({param["node"], param["field"]}).dump();
            const auto found = identities.find(key);
            if (found != identities.end() && found->second != param["slot"].get<unsigned>()) {
                reject(param["node"], "param_slot_changed", key);
            }
        }
    }

    const auto registerCount = plan["control"]["registers"].get<unsigned>();
    std::vector<const Json*> ops;
    std::vector<std::string> opNames;
    std::unordered_map<std::string, std::size_t> registers;
    std::unordered_set<std::string> statefulNodes;
    for (const auto* list : {"ops", "stateful"}) {
        const bool stateful = std::string_view(list) == "stateful";
        for (const auto& op : plan["control"][list]) {
            const auto node = op["node"].get<std::string>();
            const auto operation = op["op"].get<std::string>();
            if (!(stateful ? registry.statefulOps : registry.analyticOps).contains(operation)) { reject(node, "unknown_control", operation); }
            if (stateful && !statefulNodes.insert(node).second) { reject(node, "stateful_domain", "Stateful node appears more than once"); }
            const auto output = op["out"].get<unsigned>();
            const auto key = op["domain"].get<std::string>() + ":" + std::to_string(output);
            if (output >= registerCount || !registers.emplace(key, ops.size()).second) { reject(node, "register", "Invalid or multiply-written register"); }
            ops.push_back(&op); opNames.push_back(node);
        }
    }
    std::unordered_set<std::string> constantBound;
    for (const auto& param : plan["params"]) {
        constantParam(param, plan["control"]["ops"], registers, constantBound);
        if (!param.contains("audioControl")) { continue; }
        if (!param["value"].is_number() && !param["value"].is_boolean()) {
            reject(param["node"], "parameter", "Audio control bindings require scalar parameter values");
        }
        if (!registers.contains("audio:" + std::to_string(param["audioControl"].get<unsigned>()))) {
            reject(param["node"], "register", "Parameter binding has no audio-domain producer");
        }
    }
    std::vector<std::vector<std::size_t>> controlEdges(ops.size());
    for (std::size_t i = 0; i < ops.size(); ++i) {
        for (const auto& input : (*ops[i])["in"]) {
            const auto key = (*ops[i])["domain"].get<std::string>() + ":" + std::to_string(input.get<unsigned>());
            const auto found = registers.find(key);
            if (found == registers.end()) { reject(opNames[i], "register", "Input register has no producer in this domain"); }
            controlEdges[found->second].push_back(i);
        }
    }
    acyclic(controlEdges, opNames);

    std::unordered_map<std::string, const Json*> textures;
    std::unordered_set<std::string> nonTextures;
    for (const auto& slot : plan["slots"]) {
        const auto id = slot["id"].get<std::string>();
        if (textures.contains(id) || nonTextures.contains(id)) { reject(id, "duplicate_slot", id); }
        if (slot["kind"] == "texture") { textures.emplace(id, &slot["output"]); }
        else { nonTextures.insert(id); }
    }
    const auto& passes = plan["render"]["passes"];
    std::unordered_map<std::string, std::size_t> passIndices;
    std::vector<std::string> passNames;
    for (std::size_t i = 0; i < passes.size(); ++i) {
        const auto name = passes[i]["node"].get<std::string>();
        if (textures.contains(name) || nonTextures.contains(name) || !passIndices.emplace(name, i).second) { reject(name, "duplicate_node", name); }
        textures.emplace(name, &passes[i]["output"]); passNames.push_back(name);
    }
    std::unordered_map<std::string, ModuleDefinition> customModules;
    std::unordered_map<std::string, CustomShaderDefinition> customDefs;
    if (const auto customErr = extractCustomShaders(plan, registry, customModules, &customDefs)) {
        reject(customErr->node, customErr->reason, customErr->detail);
    }

    // Validate render-domain control arity, constant widths, scalar-only ops,
    // and vector broadcasting via ControlExecutor when custom shaders are
    // present, using its prepared register widths as the single source of truth (AC2/SC1).
    std::unique_ptr<ControlExecutor> validatedRenderControl;
    if (!customDefs.empty()) {
        auto prepared = ControlExecutor::prepare(plan, ControlDomain::render);
        if (!prepared.executor) {
            const auto err = prepared.error.value_or(Diagnostic{"$control", "control_width", "Invalid render control graph"});
            reject(err.node, err.reason, err.detail);
        }
        validatedRenderControl = std::move(prepared.executor);
    }
    std::vector<std::vector<std::size_t>> renderEdges(passes.size());
    for (std::size_t i = 0; i < passes.size(); ++i) {
        const auto& pass = passes[i]; const auto& name = passNames[i];
        const auto moduleName = pass["module"].get<std::string>();
        const auto builtin = registry.modules.find(moduleName);
        const auto custom = builtin == registry.modules.end() ? customModules.find(moduleName) : customModules.end();
        if (builtin == registry.modules.end() && custom == customModules.end()) { reject(name, "unknown_module", pass["module"]); }
        const auto& modDef = builtin != registry.modules.end() ? builtin->second : custom->second;
        const CustomShaderDefinition* customDef = nullptr;
        if (custom != customModules.end()) {
            customDef = &customDefs.at(moduleName);
            if (customDef->node != name) {
                reject(name, "custom_shader", "Custom shader pass node differs from its definition node: " + customDef->node);
            }
        }
        if (pass["output"]["alpha"] != modDef.outputAlpha) { reject(name, "alpha", "Pass output alpha differs from its module"); }
        if (pass["output"]["format"] == "rgba16float" && !modDef.floatOutput) { reject(name, "format", "Module has no float output"); }
        if (modDef.delayedInputs && pass["retention"] != "volatile") { reject(name, "retention", "Feedback passes must be volatile"); }
        for (const auto& [input, contract] : modDef.inputs) {
            if (!contract.optional && !pass["inputs"].contains(input)) { reject(name, "port", "Missing required module input: " + input); }
        }
        if (pass["uniforms"].size() != modDef.uniforms) { reject(name, "uniform", "Module uniform count differs"); }
        for (std::size_t u = 0; u < pass["uniforms"].size(); ++u) {
            const auto reg = pass["uniforms"][u].get<unsigned>();
            if (!registers.contains("render:" + std::to_string(reg))) { reject(name, "register", "Uniform has no render-domain producer"); }
            if (customDef != nullptr) {
                const auto regs = validatedRenderControl->registers();
                const unsigned actualWidth = reg < regs.size() ? regs[reg].width : 0u;
                const auto& field = customDef->uniforms[u];
                if (actualWidth != field.width) {
                    reject(name, "uniform_width",
                           "Custom shader uniform '" + field.name + "' expects width " + std::to_string(field.width) +
                               ", got " + std::to_string(actualWidth));
                }
            }
        }
        for (auto input = pass["inputs"].begin(); input != pass["inputs"].end(); ++input) {
            const auto contract = modDef.inputs.find(input.key());
            if (contract == modDef.inputs.end()) { reject(name, "port", input.key()); }
            const auto source = input.value().get<std::string>();
            const auto texture = textures.find(source);
            if (texture == textures.end()) { reject(name, nonTextures.contains(source) ? "kind" : "missing_source", source); }
            const auto& output = *texture->second;
            if (output["alpha"] != contract->second.alpha) { reject(name, "alpha", "Insert an explicit alpha conversion pass"); }
            if (contract->second.format && output["format"] != *contract->second.format) { reject(name, "format", source); }
            if (output["colorSpace"] != contract->second.colorSpace) { warnings.push_back({name, "color_space", source}); }
            const auto producer = passIndices.find(source);
            if (producer != passIndices.end() && !modDef.delayedInputs) { renderEdges[producer->second].push_back(i); }
        }
        const auto& size = pass["output"]["size"];
        if (size["kind"] == "input" && !pass["inputs"].contains(size["input"].get<std::string>())) { reject(name, "size", "Size rule names an unknown input"); }
    }
    acyclic(renderEdges, passNames);
    for (std::size_t i = 0; i < renderEdges.size(); ++i) {
        for (auto target : renderEdges[i]) { if (i >= target) { reject(passNames[target], "order", "Render passes are not topologically ordered"); } }
    }
    // Reject circular input-relative texture dimensions across all passes, including delayed edges.
    {
        std::vector<std::vector<std::size_t>> sizeEdges(passes.size());
        std::vector<std::size_t> sizeIncoming(passes.size(), 0);
        for (std::size_t i = 0; i < passes.size(); ++i) {
            const auto& size = passes[i]["output"]["size"];
            if (size["kind"] == "input") {
                const auto sourceName = passes[i]["inputs"][size["input"].get<std::string>()].get<std::string>();
                const auto producer = passIndices.find(sourceName);
                if (producer != passIndices.end()) {
                    sizeEdges[producer->second].push_back(i);
                    ++sizeIncoming[i];
                }
            }
        }
        std::queue<std::size_t> sizeReady;
        for (std::size_t i = 0; i < passes.size(); ++i) { if (sizeIncoming[i] == 0) { sizeReady.push(i); } }
        std::size_t sizeVisited = 0;
        while (!sizeReady.empty()) {
            const auto idx = sizeReady.front(); sizeReady.pop(); ++sizeVisited;
            for (auto target : sizeEdges[idx]) { if (--sizeIncoming[target] == 0) { sizeReady.push(target); } }
        }
        if (sizeVisited != passes.size()) {
            for (std::size_t i = 0; i < passes.size(); ++i) {
                if (sizeIncoming[i] != 0) { reject(passNames[i], "size", "Circular input-relative dimensions"); }
            }
        }
    }
    if (plan["render"].contains("present")) {
        const auto source = plan["render"]["present"]["source"].get<std::string>();
        if (!textures.contains(source)) { reject(source, "missing_source", "Presenter requires a texture"); }
        if (passIndices.contains(source) && (*textures.at(source))["alpha"] != "premultiplied") { reject(source, "alpha", "Presented passes must be premultiplied"); }
    }

    std::unordered_map<unsigned, std::string> buffers;
    for (const auto& buffer : plan["audio"]["buffers"]) {
        if (!buffers.emplace(buffer["id"].get<unsigned>(), buffer["channels"].get<std::string>()).second) { reject("$audio", "duplicate_buffer", "Buffer id reused in declarations"); }
    }
    const auto& nodes = plan["audio"]["nodes"];
    std::unordered_map<std::string, std::size_t> audioIndices;
    std::vector<std::string> audioNames;
    std::vector<std::vector<std::size_t>> audioEdges(nodes.size());
    for (std::size_t i = 0; i < nodes.size(); ++i) {
        const auto name = nodes[i]["node"].get<std::string>();
        if (!audioIndices.emplace(name, i).second) { reject(name, "duplicate_node", name); }
        audioNames.push_back(name);
    }
    const auto layout = [&](const std::string& requested) { return requested == "session" ? plan["session"]["channels"].get<std::string>() : requested; };
    for (std::size_t i = 0; i < nodes.size(); ++i) {
        const auto& node = nodes[i]; const auto& name = audioNames[i];
        const auto kernel = registry.kernels.find(node["kernel"].get<std::string>());
        if (kernel == registry.kernels.end()) { reject(name, "unknown_kernel", node["kernel"]); }
        if (node["in"].size() != kernel->second.inputs.size() || node["out"].size() != kernel->second.outputs.size()) { reject(name, "port", "Kernel port count differs"); }
        if (kernel->second.delayedInputs) {
            if (!node.contains("delayFrames")) {
                reject(name, "delay", "BlockDelay requires delayFrames");
            }
            if (node["delayFrames"].get<unsigned>() < plan["session"]["quantum"].get<unsigned>()) {
                reject(name, "delay", "BlockDelay requires delayFrames of at least one quantum");
            }
        }
        for (std::size_t port = 0; port < node["out"].size(); ++port) {
            const auto buffer = buffers.find(node["out"][port].get<unsigned>());
            if (buffer == buffers.end()) { reject(name, "missing_buffer", "Output buffer is undeclared"); }
            if (buffer->second != layout(kernel->second.outputs[port])) { reject(name, "channels", "Output layout differs from kernel contract"); }
        }
        for (std::size_t port = 0; port < node["in"].size(); ++port) {
            const auto& input = node["in"][port];
            const auto producer = audioIndices.find(input["node"].get<std::string>());
            if (producer == audioIndices.end()) { reject(name, "missing_source", input["node"]); }
            const auto& outputs = nodes[producer->second]["out"];
            const auto output = input["output"].get<std::size_t>();
            if (output >= outputs.size()) { reject(name, "port", "Producer output port is out of bounds"); }
            const auto buffer = buffers.find(outputs[output].get<unsigned>());
            if (buffer == buffers.end()) { reject(name, "missing_buffer", "Input buffer is undeclared"); }
            if (buffer->second != layout(kernel->second.inputs[port])) { reject(name, "channels", "Input layout differs from kernel contract"); }
            if (!kernel->second.delayedInputs) { audioEdges[producer->second].push_back(i); }
        }
        for (const auto& param : node["params"]) {
            if (!params.contains(param.get<unsigned>())) { reject(name, "missing_param", "Kernel parameter slot is undeclared"); }
            if (immediateParams.contains(param.get<unsigned>())) {
                reject(name, "param_sync", "An audio kernel cannot read an immediate parameter");
            }
        }
    }
    acyclic(audioEdges, audioNames);
    for (std::size_t i = 0; i < audioEdges.size(); ++i) {
        for (auto target : audioEdges[i]) { if (i >= target) { reject(audioNames[target], "order", "Audio nodes are not topologically ordered"); } }
    }
    std::vector<std::vector<std::size_t>> lastUse(nodes.size());
    std::unordered_map<unsigned, std::pair<std::size_t, std::size_t>> finalWriter;
    for (std::size_t i = 0; i < nodes.size(); ++i) {
        lastUse[i].resize(nodes[i]["out"].size(), i);
        for (std::size_t port = 0; port < nodes[i]["out"].size(); ++port) {
            finalWriter[nodes[i]["out"][port].get<unsigned>()] = {i, port};
        }
    }
    for (std::size_t i = 0; i < nodes.size(); ++i) {
        const bool delayed = registry.kernels.at(nodes[i]["kernel"].get<std::string>()).delayedInputs;
        for (const auto& input : nodes[i]["in"]) {
            auto& end = lastUse[audioIndices.at(input["node"].get<std::string>())][input["output"].get<std::size_t>()];
            end = std::max(end, delayed ? nodes.size() : i);
        }
    }
    for (const auto& sink : plan["audio"]["sinks"]) {
        const auto buffer = buffers.find(sink["buffer"].get<unsigned>());
        if (buffer == buffers.end()) { reject(sink["node"], "missing_buffer", "Sink buffer is undeclared"); }
        if (sink["kind"] == "device" && buffer->second != plan["session"]["channels"].get<std::string>()) { reject(sink["node"], "channels", "Device sink differs from session layout"); }
        const auto writer = finalWriter.find(buffer->first);
        if (writer == finalWriter.end()) { reject(sink["node"], "missing_producer", "Sink buffer is never written"); }
        lastUse[writer->second.first][writer->second.second] = nodes.size();
    }
    std::unordered_map<unsigned, std::pair<std::size_t, std::size_t>> liveBuffers;
    for (std::size_t i = 0; i < nodes.size(); ++i) {
        for (std::size_t port = 0; port < nodes[i]["out"].size(); ++port) {
            const auto id = nodes[i]["out"][port].get<unsigned>();
            const auto previousWriter = liveBuffers.find(id);
            if (previousWriter != liveBuffers.end() &&
                lastUse[previousWriter->second.first][previousWriter->second.second] >= i) {
                reject(audioNames[i], "buffer_liveness", "Output overwrites a buffer that still has consumers");
            }
            liveBuffers[id] = {i, port};
        }
    }

    // WP22 (design 5.4, 8 D7h, 10.4): canonical validation for analysis entries and signal.read bindings.
    if (const auto analysisError = detail::validatePlanAnalysis(plan, &registers)) {
        reject(analysisError->node, analysisError->reason, analysisError->detail);
    }
}
}

namespace detail {

bool readBoundedUint(const Plan& value,
                     std::uint32_t minValue,
                     std::uint32_t maxValue,
                     std::uint32_t& out) {
    if (!value.is_number()) { return false; }
    const double raw = value.get<double>();
    if (!std::isfinite(raw) || std::floor(raw) != raw) { return false; }
    if (raw < static_cast<double>(minValue) || raw > static_cast<double>(maxValue)) { return false; }
    out = static_cast<std::uint32_t>(raw);
    return true;
}

std::optional<Diagnostic> validatePlanAnalysis(
    const Plan& plan,
    const std::unordered_map<std::string, std::size_t>* audioRegisters,
    ValidatedAnalysisInfo* out) {
    ValidatedAnalysisInfo info;
    try {
        if (!plan.is_object()) {
            return Diagnostic{"$plan", "structure", ""};
        }
        if (plan.contains("analysis")) {
            static const Json kAnalysisSchema = Json::parse(planSchema).at("properties").at("analysis");
            shape(plan["analysis"], kAnalysisSchema, "$analysis", "/analysis");
            if (!plan.contains("session") || !plan["session"].is_object()) {
                return Diagnostic{"$session", "structure", "/session"};
            }
            const auto& session = plan["session"];
            std::uint32_t sampleRate = 0;
            std::uint32_t quantum = 0;
            if (!session.contains("sampleRate") || !readBoundedUint(session["sampleRate"], 44100, 48000, sampleRate) ||
                (sampleRate != 44100u && sampleRate != 48000u) ||
                !session.contains("quantum") || !readBoundedUint(session["quantum"], 128, 128, quantum)) {
                return Diagnostic{"$session", "session", "Unsupported sample rate or quantum"};
            }
            const double nyquist = static_cast<double>(sampleRate) * 0.5;
            const Json emptySinks = Json::array();
            const Json& sinks = (plan.contains("audio") && plan["audio"].is_object() &&
                                 plan["audio"].contains("sinks") && plan["audio"]["sinks"].is_array())
                                    ? plan["audio"]["sinks"]
                                    : emptySinks;

            std::unordered_set<std::uint32_t> analysisIds;
            std::unordered_set<std::string> analysisNodes;
            struct PendingControlCheck {
                std::string node;
                std::uint32_t reg = 0;
                std::uint32_t width = 1;
            };
            std::vector<PendingControlCheck> controlChecks;
            for (const auto& entry : plan["analysis"]) {
                const auto node = entry["node"].get<std::string>();
                std::uint32_t id = 0;
                if (!readBoundedUint(entry["id"], 0, kMaxAnalysisId, id)) {
                    return Diagnostic{node, "structure", "/analysis/id"};
                }
                if (!analysisIds.insert(id).second || !analysisNodes.insert(node).second) {
                    return Diagnostic{node, "duplicate_analysis", "Duplicate analysis id or node"};
                }
                const auto kind = entry["kind"].get<std::string>();
                if (kind == "control") {
                    if (!entry.contains("register")) {
                        return Diagnostic{node, "analysis", "Control analysis requires register"};
                    }
                    if (entry.contains("tap") || entry.contains("windowSize") || entry.contains("hopSize") ||
                        entry.contains("mode") || entry.contains("bandLowHz") || entry.contains("bandHighHz") ||
                        entry.contains("threshold") || entry.contains("smoothing")) {
                        return Diagnostic{node, "analysis", "Control analysis does not accept audio tap fields"};
                    }
                    std::uint32_t reg = 0;
                    if (!readBoundedUint(entry["register"], 0, kMaxAnalysisId, reg)) {
                        return Diagnostic{node, "structure", "/analysis/register"};
                    }
                    std::uint32_t width = 1;
                    if (entry.contains("width") && !readBoundedUint(entry["width"], 1, 4, width)) {
                        return Diagnostic{node, "structure", "/analysis/width"};
                    }
                    if (audioRegisters && !audioRegisters->contains("audio:" + std::to_string(reg))) {
                        return Diagnostic{node, "register", "Control analysis register has no audio-domain producer"};
                    }
                    controlChecks.push_back({node, reg, width});
                    info.signalWidths.emplace(id, width);
                    continue;
                }

                if (!entry.contains("tap") || !entry.contains("windowSize")) {
                    return Diagnostic{node, "analysis", "Tap analysis requires tap and windowSize"};
                }
                if (entry.contains("register")) {
                    return Diagnostic{node, "analysis", "Only control analysis accepts register"};
                }
                std::uint32_t width = 1;
                if (entry.contains("width")) {
                    if (!readBoundedUint(entry["width"], 1, 4, width) || width != 1u) {
                        return Diagnostic{node, "analysis", "Tap analysis signals are scalar (width 1)"};
                    }
                }
                std::uint32_t tap = 0;
                if (!readBoundedUint(entry["tap"], 0, kMaxAnalysisId, tap)) {
                    return Diagnostic{node, "structure", "/analysis/tap"};
                }
                if (tap >= sinks.size() || !sinks[tap].is_object() ||
                    sinks[tap].value("kind", std::string()) != "tap") {
                    return Diagnostic{node, "analysis_tap", "Analysis tap must reference an audio tap sink"};
                }
                std::uint32_t windowSize = 0;
                if (!readBoundedUint(entry["windowSize"], 128, 4096, windowSize)) {
                    return Diagnostic{node, "structure", "/analysis/windowSize"};
                }
                std::uint32_t hopSize = quantum;
                if (entry.contains("hopSize") && !readBoundedUint(entry["hopSize"], 128, 4096, hopSize)) {
                    return Diagnostic{node, "structure", "/analysis/hopSize"};
                }
                if (hopSize == 0 || hopSize % quantum != 0 || hopSize > windowSize) {
                    return Diagnostic{node, "analysis", "Analysis hopSize must be a multiple of quantum and <= windowSize"};
                }
                if (entry.contains("mode") && kind != "level") {
                    return Diagnostic{node, "analysis", "Only level analysis accepts mode"};
                }
                if ((entry.contains("bandLowHz") || entry.contains("bandHighHz")) && kind != "spectrum") {
                    return Diagnostic{node, "analysis", "Only spectrum analysis accepts band limits"};
                }
                if (kind == "spectrum") {
                    const double low = entry.value("bandLowHz", 0.0);
                    const double high = entry.value("bandHighHz", nyquist);
                    if (!std::isfinite(low) || !std::isfinite(high) ||
                        low < 0.0 || low > nyquist || high > nyquist || low >= high) {
                        return Diagnostic{node, "analysis", "Spectrum band must satisfy 0 <= bandLowHz < bandHighHz <= Nyquist"};
                    }
                }
                if (entry.contains("threshold") && kind != "onset") {
                    return Diagnostic{node, "analysis", "Only onset analysis accepts threshold"};
                }
                info.signalWidths.emplace(id, width);
            }
            // AC11/SC9: Always verify kind=="control" audio register producer existence
            // and resolved lane width, even from standalone RenderSchedule / AnalysisProcessor /
            // ControlExecutor prepare calls where audioRegisters is not pre-built.
            if (!controlChecks.empty()) {
                if (!plan.contains("control") || !plan["control"].is_object()) {
                    return Diagnostic{controlChecks[0].node, "register", "Control analysis requires control section"};
                }
                std::unordered_set<std::uint32_t> audioProducers;
                for (const auto* list : {"ops", "stateful"}) {
                    if (!plan["control"].contains(list) || !plan["control"][list].is_array()) { continue; }
                    for (const auto& op : plan["control"][list]) {
                        if (!op.is_object() || op.value("domain", std::string()) != "audio" || !op.contains("out")) {
                            continue;
                        }
                        std::uint32_t outReg = 0;
                        if (readBoundedUint(op["out"], 0, kMaxAnalysisId, outReg)) {
                            audioProducers.insert(outReg);
                        }
                    }
                }
                for (const auto& check : controlChecks) {
                    if (!audioProducers.contains(check.reg)) {
                        return Diagnostic{check.node, "register", "Control analysis register has no audio-domain producer"};
                    }
                }
                const auto preparedAudioCtrl = ControlExecutor::prepare(plan, ControlDomain::audio);
                if (!preparedAudioCtrl.executor) {
                    return preparedAudioCtrl.error.value_or(
                        Diagnostic{controlChecks[0].node, "register", "Invalid audio control graph for control analysis"});
                }
                const auto audioRegs = preparedAudioCtrl.executor->registers();
                for (const auto& check : controlChecks) {
                    if (check.reg >= audioRegs.size()) {
                        return Diagnostic{check.node, "register", "Control analysis register out of range"};
                    }
                    if (audioRegs[check.reg].width != check.width) {
                        return Diagnostic{check.node, "signal_width", "Control analysis width does not match audio register width"};
                    }
                }
            }
        }

        if (plan.contains("control") && plan["control"].is_object() &&
            plan["control"].contains("ops") && plan["control"]["ops"].is_array()) {
            for (const auto& op : plan["control"]["ops"]) {
                if (!op.is_object() || op.value("op", std::string()) != "signal.read") { continue; }
                const std::string node = (op.contains("node") && op["node"].is_string())
                                             ? op["node"].get<std::string>()
                                             : "$control";
                if (!op.contains("domain") || op["domain"] != "render") {
                    return Diagnostic{node, "signal_domain", "signal.read is only valid in the render domain"};
                }
                if (!op.contains("in") || !op["in"].is_array() || !op["in"].empty()) {
                    return Diagnostic{node, "control_arity", "signal.read takes no register inputs"};
                }
                if (!op.contains("values") || !op["values"].is_array() ||
                    (op["values"].size() != 1 && op["values"].size() != 2)) {
                    return Diagnostic{node, "control_values", "signal.read requires [signalId] or [signalId, width]"};
                }
                std::uint32_t sigId = 0;
                if (!readBoundedUint(op["values"][0], 0, kMaxAnalysisId, sigId)) {
                    return Diagnostic{node, "control_values", "Invalid signal id"};
                }
                std::uint32_t reqWidth = 1;
                if (op["values"].size() == 2 && !readBoundedUint(op["values"][1], 1, 4, reqWidth)) {
                    return Diagnostic{node, "control_values", "Invalid signal width"};
                }
                const auto found = info.signalWidths.find(sigId);
                if (found == info.signalWidths.end()) {
                    return Diagnostic{node, "missing_signal", "signal.read references an undeclared analysis signal"};
                }
                if (reqWidth != found->second) {
                    return Diagnostic{node, "signal_width", "signal.read width does not match analysis producer width"};
                }
                std::uint32_t outReg = 0;
                if (!op.contains("out") || !readBoundedUint(op["out"], 0, kMaxAnalysisId, outReg)) {
                    return Diagnostic{node, "structure", "/control/ops/out"};
                }
                info.signalReadRegisters.insert(outReg);
            }
        }

        if (!info.signalReadRegisters.empty() && plan.contains("params") && plan["params"].is_array()) {
            for (const auto& param : plan["params"]) {
                if (!param.is_object() || !param.contains("renderConstant")) { continue; }
                const std::string node = (param.contains("node") && param["node"].is_string())
                                             ? param["node"].get<std::string>()
                                             : "$params";
                std::uint32_t reg = 0;
                if (!readBoundedUint(param["renderConstant"], 0, kMaxAnalysisId, reg)) {
                    return Diagnostic{node, "structure", "/params/renderConstant"};
                }
                if (info.signalReadRegisters.contains(reg)) {
                    return Diagnostic{node, "register", "Parameter register must have a constant producer"};
                }
            }
        }
    } catch (const Rejected& error) {
        return error.diagnostic;
    } catch (const Json::exception& error) {
        return Diagnostic{"$analysis", "structure", error.what()};
    }
    if (out) { *out = std::move(info); }
    return std::nullopt;
}

} // namespace detail

LoadResult loadPlan(std::string_view source, const Registry& registry, const Plan* previous) {
    LoadResult result;
    try {
        if (source.size() > 64 * 1024 * 1024) { reject("$plan", "size", "Plan exceeds 64 MiB"); }
        auto document = Json::parse(source);
        static const Json schema = Json::parse(planSchema);
        shape(document, schema, "$plan", "");
        semantics(document, registry, previous, result.warnings);
        result.plan = std::make_unique<const Plan>(std::move(document));
    } catch (const Rejected& error) {
        result.error = error.diagnostic;
    } catch (const Json::exception& error) {
        result.error = Diagnostic{"$plan", "json", error.what()};
    }
    return result;
}
}
