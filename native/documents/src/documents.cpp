#include <nodetool/documents/documents.h>

namespace nodetool::documents {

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

std::optional<DocumentKind> documentKindFromName(std::string_view name) noexcept {
    for (const auto kind : kDocumentKinds) {
        if (documentKindName(kind) == name) return kind;
    }
    return std::nullopt;
}

std::string_view normalizeLiveDocumentKind(std::string_view kind) noexcept {
    if (kind == "sketch") return "image_document";
    if (kind == "workflow" || kind == "timeline" || kind == "script" || kind == "storyboard" ||
        kind == "image_document" || kind == "application" || kind == "jsscript" || kind == "game" ||
        kind == "model3d" || kind == "text-document") {
        return kind;
    }
    return {};
}

std::string_view saveKindName(DocumentKind kind) noexcept {
    switch (kind) {
    case DocumentKind::Workflow: return "workflow";
    case DocumentKind::Script: return "script";
    case DocumentKind::Storyboard: return "storyboard";
    case DocumentKind::ImageDocument: return "sketch";
    case DocumentKind::Timeline: return "timeline";
    case DocumentKind::JsScript: return "jsscript";
    case DocumentKind::Application: return "application";
    }
    return {};
}

std::string_view trpcRouterName(DocumentKind kind) noexcept {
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

} // namespace nodetool::documents
