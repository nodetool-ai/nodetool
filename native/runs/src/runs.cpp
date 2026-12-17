#include <nodetool/runs/runs.h>

#include <nlohmann/json.hpp>

#include <cstring>
#include <random>
#include <set>

namespace nodetool::runs {

using Json = nlohmann::json;

bool isPersonalProject(std::string_view projectId) noexcept {
    return projectId.empty() || projectId == "default" || projectId.starts_with("personal:");
}

Result<RunGraph> runGraph(std::span<const std::byte> workflowJson) {
    const auto* begin = reinterpret_cast<const char*>(workflowJson.data());
    Json parsed = Json::parse(begin, begin + workflowJson.size(), nullptr, false);
    if (parsed.is_discarded() || !parsed.is_object()) {
        return Error{Errc::Invalid, "Workflow requires a graph with nodes and edges", {}};
    }
    RunGraph out;
    out.settings = "{}";
    const Json* graph = &parsed;
    if (const auto it = parsed.find("graph"); it != parsed.end() && it->is_object()) {
        graph = &*it;
        if (const auto name = parsed.find("name"); name != parsed.end() && name->is_string()) {
            out.name = name->get<std::string>();
        }
        if (const auto settings = parsed.find("settings"); settings != parsed.end() && settings->is_object()) {
            out.settings = settings->dump();
        }
    }
    const auto nodes = graph->find("nodes");
    const auto edges = graph->find("edges");
    if (nodes == graph->end() || edges == graph->end() || !nodes->is_array() || !edges->is_array()) {
        return Error{Errc::Invalid, "Workflow requires a graph with nodes and edges", {}};
    }
    // As node-editor's submitRunJson: bypassed nodes and the edges that touch them stay out.
    std::set<std::string> excluded;
    Json keptNodes = Json::array();
    for (const auto& node : *nodes) {
        bool bypassed = false;
        if (node.is_object()) {
            const auto ui = node.find("ui_properties");
            if (ui != node.end() && ui->is_object()) {
                const auto flag = ui->find("bypassed");
                bypassed = flag != ui->end() && flag->is_boolean() && flag->get<bool>();
            }
        }
        if (bypassed) {
            const auto id = node.find("id");
            if (id != node.end() && id->is_string()) excluded.insert(id->get<std::string>());
        } else {
            keptNodes.push_back(node);
        }
    }
    Json keptEdges = Json::array();
    const auto endpoint = [](const Json& edge, const char* key) {
        if (!edge.is_object()) return std::string{};
        const auto it = edge.find(key);
        return it != edge.end() && it->is_string() ? it->get<std::string>() : std::string{};
    };
    for (const auto& edge : *edges) {
        if (!excluded.contains(endpoint(edge, "source")) && !excluded.contains(endpoint(edge, "target"))) {
            keptEdges.push_back(edge);
        }
    }
    out.graph = Json{{"nodes", std::move(keptNodes)}, {"edges", std::move(keptEdges)}}.dump();
    return out;
}

std::string jobIdOf(const RunRequest& request) { return request.jobId.empty() ? newJobId() : request.jobId; }

std::string newJobId() {
    std::random_device device;
    std::uniform_int_distribution<int> digit(0, 15);
    static constexpr char kHex[] = "0123456789abcdef";
    std::string id(32, '0');
    for (auto& c : id) c = kHex[digit(device)];
    return id;
}

Bytes bytesOf(std::string text) {
    auto owned = std::make_shared<const std::string>(std::move(text));
    const auto view = std::as_bytes(std::span(owned->data(), owned->size()));
    return Bytes::adopt(std::move(owned), view);
}

std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};
}

} // namespace nodetool::runs
