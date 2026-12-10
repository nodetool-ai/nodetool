#pragma once
#include <AssetLibrary.h>

#include <memory>

namespace nodetool::node_editor {
class EditorHost;
inline constexpr auto kLocalPreviewProvider = "localasset";
// The tab's asset library, from nodetool_media_library (P4).
using LibraryBrowser = nodetool::media::AssetLibrary;
// Reads folders through the host's Rows and sends the other asset calls
// through its EditorRpc, for the host's account. Null leaves the library
// unconfigured. The call holds the host weakly.
void setLibraryHost(LibraryBrowser &library, const std::shared_ptr<EditorHost> &host);
// Starts a platform drag with the web asset payload, so the canvas adds the
// matching constant node, and tells the library when it ends.
void startAssetDrag(LibraryBrowser &library, const QVariantMap &asset);
}
