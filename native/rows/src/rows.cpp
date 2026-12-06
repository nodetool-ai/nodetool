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
    case DocumentKind::JsScript: return "jsscript";
    case DocumentKind::Application: return "application";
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
    case DocumentKind::JsScript: return "jsScripts";
    case DocumentKind::Application: return "applications";
    }
    return {};
}

std::string_view listNextCursorKey(Kind kind) noexcept {
    switch (kind) {
    case Kind::Asset:
    case Kind::Workflow:
    case Kind::Thread:
    case Kind::Message: return "next";
    case Kind::Job: return "next_start_key";
    case Kind::Script:
    case Kind::Storyboard:
    case Kind::ImageDocument:
    case Kind::Timeline:
    case Kind::Project:
    case Kind::Entity:
    case Kind::Setting: return {};
    }
    return {};
}

std::string serializeListOptions(const ListOptions& options) {
    return serializeListOptions(Kind::Workflow, options);
}

std::string serializeListOptions(Kind kind, const ListOptions& options) {
    if (!options.rawQueryJson.empty()) return options.rawQueryJson;
    std::string_view projectKey;
    std::string_view cursorKey;
    std::string_view limitKey;
    switch (kind) {
    case Kind::Asset:
        projectKey = "project_id";
        cursorKey = "cursor";
        limitKey = "page_size";
        break;
    case Kind::Workflow:
    case Kind::Thread:
        projectKey = "project_id";
        cursorKey = "cursor";
        limitKey = "limit";
        break;
    case Kind::Job:
        projectKey = "project_id";
        cursorKey = "start_key";
        limitKey = "limit";
        break;
    case Kind::Message:
        cursorKey = "cursor";
        limitKey = "limit";
        break;
    case Kind::Script:
    case Kind::Storyboard:
    case Kind::ImageDocument:
    case Kind::Timeline:
        projectKey = "projectId";
        break;
    case Kind::Project:
    case Kind::Entity:
    case Kind::Setting:
        break;
    }

    std::string out = "{";
    bool first = true;
    auto sep = [&] {
        if (!first) out += ',';
        first = false;
    };
    if (!options.projectId.empty() && !projectKey.empty()) {
        sep();
        out += '"';
        out += projectKey;
        out += "\":";
        out += quoteJson(options.projectId);
    }
    if (!options.cursor.empty() && !cursorKey.empty()) {
        sep();
        out += '"';
        out += cursorKey;
        out += "\":";
        out += quoteJson(options.cursor);
    }
    if (options.limit && !limitKey.empty()) {
        sep();
        out += '"';
        out += limitKey;
        out += "\":";
        out += std::to_string(*options.limit);
    }
    out += '}';
    return out;
}

} // namespace nodetool::rows
