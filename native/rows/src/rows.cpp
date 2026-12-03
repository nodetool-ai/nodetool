#include <nodetool/rows/rows.h>

namespace nodetool::rows {
namespace {

std::string quoteJson(std::string_view text) {
    std::string out = "\"";
    for (const char c : text) {
        if (c == '"' || c == '\\') {
            out += '\\';
            out += c;
        } else if (static_cast<unsigned char>(c) < 0x20U) {
            static constexpr char hex[] = "0123456789abcdef";
            const unsigned int byte = static_cast<unsigned char>(c);
            out += "\\u00";
            out += hex[(byte >> 4U) & 0xfU];
            out += hex[byte & 0xfU];
        } else {
            out += c;
        }
    }
    out += '"';
    return out;
}

} // namespace

std::string_view kindProcedurePrefix(Kind kind) noexcept {
    switch (kind) {
    case Kind::Asset: return "assets";
    case Kind::Workflow: return "workflows";
    case Kind::Job: return "jobs";
    case Kind::Thread: return "threads";
    case Kind::Message: return "messages";
    case Kind::Script: return "scripts";
    case Kind::Storyboard: return "storyboards";
    case Kind::ImageDocument: return "imageDocuments";
    case Kind::Timeline: return "timelines";
    case Kind::Project: return "projects";
    case Kind::Entity:
    case Kind::Setting: return {};
    }
    return {};
}

std::string_view trpcRouterName(Kind kind) noexcept {
    switch (kind) {
    case Kind::Asset: return "assets";
    case Kind::Workflow: return "workflows";
    case Kind::Job: return "jobs";
    case Kind::Thread: return "threads";
    case Kind::Message: return "messages";
    case Kind::Script: return "scripts";
    case Kind::Storyboard: return "storyboards";
    case Kind::ImageDocument: return "sketch";
    case Kind::Timeline: return "timeline";
    case Kind::Project: return "projects";
    case Kind::Entity:
    case Kind::Setting: return {};
    }
    return {};
}

std::string_view documentKindName(DocumentKind kind) noexcept {
    switch (kind) {
    case DocumentKind::Workflow: return "workflow";
    case DocumentKind::Script: return "script";
    case DocumentKind::Storyboard: return "storyboard";
    case DocumentKind::ImageDocument: return "image_document";
    case DocumentKind::Timeline: return "timeline";
    }
    return {};
}

std::string_view documentTrpcRouterName(DocumentKind kind) noexcept {
    switch (kind) {
    case DocumentKind::Workflow: return "workflows";
    case DocumentKind::Script: return "scripts";
    case DocumentKind::Storyboard: return "storyboards";
    case DocumentKind::ImageDocument: return "sketch";
    case DocumentKind::Timeline: return "timeline";
    }
    return {};
}

std::string serializeListOptions(const ListOptions& options) {
    if (!options.rawQueryJson.empty()) return options.rawQueryJson;
    std::string out = "{";
    bool first = true;
    auto sep = [&] {
        if (!first) out += ',';
        first = false;
    };
    if (!options.projectId.empty()) {
        sep();
        out += "\"project_id\":";
        out += quoteJson(options.projectId);
    }
    if (!options.cursor.empty()) {
        sep();
        out += "\"cursor\":";
        out += quoteJson(options.cursor);
    }
    if (options.limit) {
        sep();
        out += "\"limit\":";
        out += std::to_string(*options.limit);
    }
    out += '}';
    return out;
}

} // namespace nodetool::rows
