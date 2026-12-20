#pragma once
// Live picture container window + adjacent transport/status sidebar for the
// node editor (realtime design 9.1, 14.2, RT-D4, RT-R1, WP20).
//
// Hosts a native QWindow (QSurface::MetalSurface on macOS, platform surface
// elsewhere) inside QWidget::createWindowContainer, with Qt Quick transport
// controls and compiler live-node status placed beside it (never over it).
//
// Thread affinity: UI thread only.
// Ownership: parented to its QDockWidget (or test host widget). Calls the
// registered detach callback before its QWindow or native platform surface is
// destroyed so wgpu unconfigures/releases the swapchain before window teardown.
#include "run/LiveSessionBackend.h"

#include <QColor>
#include <QImage>
#include <QPointer>
#include <QWidget>
#include <QWindow>
#include <functional>

class QQmlEngine;
class QQuickWidget;
class QStackedWidget;

namespace nodetool::node_editor {

class LiveSessionState;

class LivePicturePanel final : public QWidget {
    Q_OBJECT
public:
    LivePicturePanel(QQmlEngine *engine, LiveSessionState *state, QWidget *parent = nullptr);
    ~LivePicturePanel() override;
    LivePicturePanel(const LivePicturePanel &) = delete;
    LivePicturePanel &operator=(const LivePicturePanel &) = delete;

    // Optional custom native surface provider (defaults to platform Metal/HWND/X11/Wayland
    // extraction, returning LiveSurfaceKind::None under offscreen QPA).
    using SurfaceProvider = std::function<LiveSurfaceTarget(QWindow *)>;
    void setSurfaceProvider(SurfaceProvider provider);
    bool hasCustomSurfaceProvider() const noexcept { return static_cast<bool>(surfaceProvider_); }

    // Extracts (and on macOS attaches) the native platform surface handle for
    // the picture QWindow. Returns LiveSurfaceKind::None under offscreen QPA.
    LiveSurfaceTarget ensureNativeSurface();

    // True when running under Qt's offscreen platform plugin (no native GPU surface).
    bool isOffscreenPlatform() const noexcept { return offscreenPlatform_; }
    bool isSurfaceAttached() const noexcept { return surfaceAttached_; }

    // Invokes the detach callback synchronously if a surface is currently
    // attached. Safe to call multiple times (idempotent).
    void detachSurfaceNow();
    void setDetachCallback(std::function<void()> onDetach);

    // Displays a software/readback frame when running on offscreen QPA (never
    // drawn over a live native surface).
    void setOffscreenFrame(const QImage &frame);
    void clearOffscreenFrame();

    // Updates the 1px separator and picture backdrop to follow theme changes.
    void setChromeColors(const QColor &backdrop, const QColor &divider);

    QWindow *pictureWindow() const { return surfaceWindow_.data(); }
    QWidget *pictureContainer() const { return container_; }
    QQuickWidget *transportPanel() const { return transportWidget_; }

    // Geometry check: transport controls sit beside, never overlapping, the picture.
    bool controlsOverlapPicture() const;

signals:
    void surfaceResized(int physicalWidth, int physicalHeight);
    void aboutToDestroySurface();
    void surfaceRecreated();
    void panelVisibilityChanged(bool visible);
    void panelClosed();

protected:
    bool eventFilter(QObject *watched, QEvent *event) override;
    void closeEvent(QCloseEvent *event) override;
    void showEvent(QShowEvent *event) override;
    void hideEvent(QHideEvent *event) override;

private:
    class OffscreenCanvas;

    void notifySurfaceSizeChanged();
    QSize currentPhysicalSize() const;

    bool offscreenPlatform_ = false;
    QPointer<QWindow> surfaceWindow_;
    QWidget *container_ = nullptr;         // parented to pictureStack_
    OffscreenCanvas *offscreenCanvas_ = nullptr; // parented to pictureStack_
    QStackedWidget *pictureStack_ = nullptr; // parented to this
    QWidget *divider_ = nullptr;           // parented to this
    QQuickWidget *transportWidget_ = nullptr; // parented to this
    void *metalLayer_ = nullptr;           // non-owning CAMetalLayer* owned by NSView
    double backingScale_ = 1.0;
    double maxRefreshHz_ = 60.0;
    bool surfaceAttached_ = false;
    bool destroying_ = false;
    SurfaceProvider surfaceProvider_;
    std::function<void()> detachCallback_;
};

}  // namespace nodetool::node_editor
