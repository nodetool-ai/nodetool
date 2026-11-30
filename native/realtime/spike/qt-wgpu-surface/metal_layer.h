#pragma once

namespace nt::spike::macos {

// GUI thread only. Metadata returned when attaching a CAMetalLayer to a QWindow's NSView.
struct MetalViewInfo {
    void* layer = nullptr; // Non-owning pointer to the NSView's CAMetalLayer.
    double backingScale = 1.0;
    double maxRefreshHz = 60.0;
};

// GUI thread only. Ensures the NSView (from QWindow::winId()) is backed by a
// CAMetalLayer configured for display-synced Metal presentation.
MetalViewInfo attachMetalLayer(void* nsViewPtr);

// GUI thread only. Updates the CAMetalLayer drawable backing scale after a resize.
void updateMetalLayerScale(void* nsViewPtr, void* metalLayerPtr);

} // namespace nt::spike::macos
