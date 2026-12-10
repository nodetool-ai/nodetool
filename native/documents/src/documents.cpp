#include <nodetool/documents/documents.h>

namespace nodetool::documents {

std::string_view documentKindName(DocumentKind kind) noexcept {
    switch (kind) {
    case DocumentKind::Workflow: return "workflow";
    case DocumentKind::Script: return "script";
    case DocumentKind::Storyboard: return "storyboard";
    case DocumentKind::ImageDocument: return "image_document";
    case DocumentKind::Timeline: return "timeline";
    case DocumentKind::NativeGame: return "native_game";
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

std::string_view saveKindName(DocumentKind kind) noexcept {
    switch (kind) {
    case DocumentKind::Workflow: return "workflow";
    case DocumentKind::Script: return "script";
    case DocumentKind::Storyboard: return "storyboard";
    case DocumentKind::ImageDocument: return "sketch";
    case DocumentKind::Timeline: return "timeline";
    case DocumentKind::NativeGame: return "nativegame";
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
    case DocumentKind::NativeGame: return "nativeGames";
    case DocumentKind::JsScript: return "jsScripts";
    case DocumentKind::Application: return "applications";
    }
    return {};
}

} // namespace nodetool::documents
