#pragma once
// macOS CAMetalLayer helper for the node editor's live picture QWindow
// (realtime design 9.1, 9.2, 14.2, RT-D4, RT-R1).
//
// Thread affinity: UI thread only.

namespace nodetool::node_editor::macos {

struct MetalSurfaceInfo {
    void *layer = nullptr; // Non-owning pointer to the NSView's CAMetalLayer.
    double backingScale = 1.0;
    double maxRefreshHz = 60.0;
};

// Ensures the NSView (from QWindow::winId()) is layer-backed by a CAMetalLayer
// configured with the view's backing scale and display sync.
MetalSurfaceInfo attachMetalLayer(void *nsViewPtr);

// Updates the CAMetalLayer's contentsScale after a resize or display move and
// returns the effective backing scale.
double updateMetalLayerScale(void *nsViewPtr, void *metalLayerPtr);

}  // namespace nodetool::node_editor::macos
