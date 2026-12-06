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
    case DocumentKind::NativeGame: return "nativegame";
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
    }
    return {};
}

} // namespace nodetool::documents
