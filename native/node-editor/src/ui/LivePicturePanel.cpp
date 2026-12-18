#include "LivePicturePanel.h"

#include "interfaces/LiveSessionState.h"

#ifdef Q_OS_MACOS
#include "LiveSurfaceMac.h"
#endif

#ifdef Q_OS_WIN
#include <windows.h>
#endif

#include <QCloseEvent>
#include <QEvent>
#include <QGuiApplication>
#include <QHBoxLayout>
#include <QHideEvent>
#include <QPainter>
#include <QPlatformSurfaceEvent>
#include <QQmlEngine>
#include <QQuickWidget>
#include <QScreen>
#include <QShowEvent>
#include <QStackedWidget>
#include <QWindow>
#include <QtGui/qtguiglobal.h>
#include <algorithm>
#include <cmath>

namespace nodetool::node_editor {

// Offscreen-only fallback widget that paints the last readback frame inside
// the picture viewport when Qt runs with QT_QPA_PLATFORM=offscreen (where no
// native CAMetalLayer / HWND / X11 / Wayland swapchain exists).
// Thread affinity: UI thread only.
class LivePicturePanel::OffscreenCanvas final : public QWidget {
public:
    explicit OffscreenCanvas(QWidget *parent = nullptr) : QWidget(parent) {
        setObjectName(QStringLiteral("live-offscreen-canvas"));
        setAutoFillBackground(false);
    }

    void setBackdrop(const QColor &color) {
        if (backdrop_ == color) {
            return;
        }
        backdrop_ = color;
        update();
    }

    void setFrame(const QImage &frame) {
        frame_ = frame;
        update();
    }

    void clearFrame() {
        frame_ = QImage{};
        update();
    }

protected:
    void paintEvent(QPaintEvent *) override {
        QPainter painter(this);
        painter.fillRect(rect(), backdrop_);
        if (frame_.isNull()) {
            return;
        }
        painter.setRenderHint(QPainter::SmoothPixmapTransform, true);
        const QSize fitted = frame_.size().scaled(size(), Qt::KeepAspectRatio);
        const QRect target(QPoint((width() - fitted.width()) / 2, (height() - fitted.height()) / 2), fitted);
        painter.drawImage(target, frame_);
    }

private:
    QColor backdrop_{8, 9, 10};
    QImage frame_;
};

LivePicturePanel::LivePicturePanel(QQmlEngine *engine, LiveSessionState *state, QWidget *parent)
    : QWidget(parent),
      offscreenPlatform_(QGuiApplication::platformName() == QLatin1String("offscreen")) {
    setObjectName(QStringLiteral("live-picture-panel"));

    auto *layout = new QHBoxLayout(this); // NOLINT(cppcoreguidelines-owning-memory): parented to this
    layout->setContentsMargins(0, 0, 0, 0);
    layout->setSpacing(0);

    pictureStack_ = new QStackedWidget(this); // NOLINT(cppcoreguidelines-owning-memory): parented to this
    pictureStack_->setObjectName(QStringLiteral("live-picture-stack"));
    pictureStack_->setMinimumSize(320, 180);
    pictureStack_->setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Expanding);

    // Native picture QWindow embedded inside QWidget::createWindowContainer
    // (design 9.1, 14.2, RT-D4). Ownership of surfaceWindow_ transfers to container_.
    auto *window = new QWindow(); // NOLINT(cppcoreguidelines-owning-memory): owned by createWindowContainer
    window->setObjectName(QStringLiteral("live-picture-window"));
#ifdef Q_OS_MACOS
    if (!offscreenPlatform_) {
        window->setSurfaceType(QSurface::MetalSurface);
    }
#endif
    surfaceWindow_ = window;
    window->installEventFilter(this);
    connect(window, &QWindow::screenChanged, this, [this](QScreen *) {
        notifySurfaceSizeChanged();
    });

    container_ = QWidget::createWindowContainer(window, pictureStack_);
    container_->setObjectName(QStringLiteral("live-picture-container"));
    container_->setMinimumSize(320, 180);
    container_->setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Expanding);
    pictureStack_->addWidget(container_);

    offscreenCanvas_ = new OffscreenCanvas(pictureStack_); // NOLINT(cppcoreguidelines-owning-memory): parented to pictureStack_
    pictureStack_->addWidget(offscreenCanvas_);
    pictureStack_->setCurrentWidget(container_);

    divider_ = new QWidget(this); // NOLINT(cppcoreguidelines-owning-memory): parented to this
    divider_->setObjectName(QStringLiteral("live-panel-divider"));
    divider_->setFixedWidth(1);
    divider_->setAutoFillBackground(true);

    // Transport controls and live-node compiler status sit BESIDE the picture
    // container in the QHBoxLayout, never drawn over the native QWindow.
    transportWidget_ = new QQuickWidget(engine, this); // NOLINT(cppcoreguidelines-owning-memory): parented to this
    transportWidget_->setObjectName(QStringLiteral("live-transport-panel"));
    transportWidget_->setResizeMode(QQuickWidget::SizeRootObjectToView);
    transportWidget_->setFixedWidth(272);
    transportWidget_->setSizePolicy(QSizePolicy::Fixed, QSizePolicy::Expanding);
    transportWidget_->setInitialProperties({{QStringLiteral("live"), QVariant::fromValue(state)}});
    transportWidget_->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/LiveTransportPanel.qml")));

    layout->addWidget(pictureStack_, 1);
    layout->addWidget(divider_, 0);
    layout->addWidget(transportWidget_, 0);

    setChromeColors(QColor(8, 9, 10), QColor(35, 36, 38));
}

LivePicturePanel::~LivePicturePanel() {
    // Design section 7: block any SurfaceCreated reattach and detach the wgpu
    // surface BEFORE Qt destroys container_ and its native QWindow/NSView/CAMetalLayer.
    destroying_ = true;
    try {
        detachSurfaceNow();
        if (surfaceWindow_) {
            surfaceWindow_->removeEventFilter(this);
        }
    } catch (...) {
        qWarning("LivePicturePanel::~LivePicturePanel caught exception during cleanup");
    }
}

void LivePicturePanel::setSurfaceProvider(SurfaceProvider provider) {
    surfaceProvider_ = std::move(provider);
}

void LivePicturePanel::setDetachCallback(std::function<void()> onDetach) {
    detachCallback_ = std::move(onDetach);
}

void LivePicturePanel::detachSurfaceNow() {
    if (!surfaceAttached_) {
        return;
    }
    surfaceAttached_ = false;
    metalLayer_ = nullptr;
    emit aboutToDestroySurface();
    if (detachCallback_) {
        detachCallback_();
    }
}

LiveSurfaceTarget LivePicturePanel::ensureNativeSurface() {
    LiveSurfaceTarget target;
    if (!surfaceWindow_) {
        return target;
    }

    if (surfaceProvider_) {
        target = surfaceProvider_(surfaceWindow_.data());
        if (target.valid()) {
            backingScale_ = target.backingScale > 0.0 ? target.backingScale : 1.0;
            maxRefreshHz_ = target.maxRefreshHz > 0.0 ? target.maxRefreshHz : 60.0;
            surfaceAttached_ = true;
            pictureStack_->setCurrentWidget(container_);
        }
        return target;
    }

    if (offscreenPlatform_) {
        return target;
    }

    // Ensure the native platform window exists before reading winId().
    surfaceWindow_->create();
    const WId nativeId = surfaceWindow_->winId();
    if (!nativeId) {
        return target;
    }

#ifdef Q_OS_MACOS
    const auto info = macos::attachMetalLayer(reinterpret_cast<void *>(nativeId));
    if (!info.layer) {
        return target;
    }
    metalLayer_ = info.layer;
    backingScale_ = info.backingScale > 0.0 ? info.backingScale : 1.0;
    maxRefreshHz_ = info.maxRefreshHz > 0.0 ? info.maxRefreshHz : 60.0;
    const QSize phys = currentPhysicalSize();
    target.kind = LiveSurfaceKind::MetalLayer;
    target.handleA = info.layer;
    target.width = static_cast<std::uint32_t>(phys.width());
    target.height = static_cast<std::uint32_t>(phys.height());
    target.backingScale = backingScale_;
    target.maxRefreshHz = maxRefreshHz_;
    target.isFirstSurface = true;
    surfaceAttached_ = true;
    pictureStack_->setCurrentWidget(container_);
    return target;
#elif defined(Q_OS_WIN)
    backingScale_ = surfaceWindow_->devicePixelRatio() > 0.0 ? surfaceWindow_->devicePixelRatio() : 1.0;
    const QSize phys = currentPhysicalSize();
    target.kind = LiveSurfaceKind::WindowsHwnd;
    target.handleA = reinterpret_cast<void *>(GetModuleHandle(nullptr));
    target.handleB = reinterpret_cast<void *>(nativeId);
    target.width = static_cast<std::uint32_t>(phys.width());
    target.height = static_cast<std::uint32_t>(phys.height());
    target.backingScale = backingScale_;
    target.isFirstSurface = true;
    surfaceAttached_ = true;
    pictureStack_->setCurrentWidget(container_);
    return target;
#elif defined(Q_OS_LINUX)
    backingScale_ = surfaceWindow_->devicePixelRatio() > 0.0 ? surfaceWindow_->devicePixelRatio() : 1.0;
    const QSize phys = currentPhysicalSize();
#if QT_CONFIG(xcb)
    if (auto *x11 = qGuiApp ? qGuiApp->nativeInterface<QNativeInterface::QX11Application>() : nullptr) {
        if (x11->display()) {
            target.kind = LiveSurfaceKind::XlibWindow;
            target.handleA = x11->display();
            target.windowId = static_cast<std::uint64_t>(nativeId);
            target.width = static_cast<std::uint32_t>(phys.width());
            target.height = static_cast<std::uint32_t>(phys.height());
            target.backingScale = backingScale_;
            target.isFirstSurface = true;
            surfaceAttached_ = true;
            pictureStack_->setCurrentWidget(container_);
            return target;
        }
    }
#endif
#if QT_CONFIG(wayland)
    if (auto *wlApp = qGuiApp ? qGuiApp->nativeInterface<QNativeInterface::QWaylandApplication>() : nullptr) {
        if (auto *wlWin = surfaceWindow_->nativeInterface<QNativeInterface::QWaylandWindow>()) {
            if (wlApp->display() && wlWin->surface()) {
                target.kind = LiveSurfaceKind::WaylandSurface;
                target.handleA = wlApp->display();
                target.handleB = wlWin->surface();
                target.width = static_cast<std::uint32_t>(phys.width());
                target.height = static_cast<std::uint32_t>(phys.height());
                target.backingScale = backingScale_;
                target.isFirstSurface = true;
                surfaceAttached_ = true;
                pictureStack_->setCurrentWidget(container_);
                return target;
            }
        }
    }
#endif
    return target;
#else
    return target;
#endif
}

void LivePicturePanel::setOffscreenFrame(const QImage &frame) {
    if (!offscreenPlatform_ || !offscreenCanvas_) {
        return;
    }
    offscreenCanvas_->setFrame(frame);
    if (!frame.isNull()) {
        pictureStack_->setCurrentWidget(offscreenCanvas_);
    }
}

void LivePicturePanel::clearOffscreenFrame() {
    if (offscreenCanvas_) {
        offscreenCanvas_->clearFrame();
    }
    if (pictureStack_ && container_) {
        pictureStack_->setCurrentWidget(container_);
    }
}

void LivePicturePanel::setChromeColors(const QColor &backdrop, const QColor &divider) {
    if (offscreenCanvas_) {
        offscreenCanvas_->setBackdrop(backdrop);
    }
    if (divider_) {
        QPalette pal = divider_->palette();
        pal.setColor(QPalette::Window, divider);
        divider_->setPalette(pal);
    }
}

bool LivePicturePanel::controlsOverlapPicture() const {
    if (!pictureStack_ || !transportWidget_) {
        return false;
    }
    return pictureStack_->geometry().intersects(transportWidget_->geometry());
}

QSize LivePicturePanel::currentPhysicalSize() const {
    if (!surfaceWindow_) {
        return {1, 1};
    }
    const double scale = backingScale_ > 0.0 ? backingScale_
                                             : (surfaceWindow_->devicePixelRatio() > 0.0 ? surfaceWindow_->devicePixelRatio() : 1.0);
    const int w = std::max(1, static_cast<int>(std::lround(surfaceWindow_->width() * scale)));
    const int h = std::max(1, static_cast<int>(std::lround(surfaceWindow_->height() * scale)));
    return {w, h};
}

void LivePicturePanel::notifySurfaceSizeChanged() {
    if (!surfaceAttached_ || !surfaceWindow_) {
        return;
    }
#ifdef Q_OS_MACOS
    if (metalLayer_ && surfaceWindow_->winId()) {
        backingScale_ = macos::updateMetalLayerScale(reinterpret_cast<void *>(surfaceWindow_->winId()), metalLayer_);
    }
#else
    backingScale_ = surfaceWindow_->devicePixelRatio() > 0.0 ? surfaceWindow_->devicePixelRatio() : 1.0;
#endif
    const QSize phys = currentPhysicalSize();
    emit surfaceResized(phys.width(), phys.height());
}

bool LivePicturePanel::eventFilter(QObject *watched, QEvent *event) {
    if (watched == surfaceWindow_) {
        switch (event->type()) {
        case QEvent::Resize:
        case QEvent::Expose:
            notifySurfaceSizeChanged();
            break;
        case QEvent::PlatformSurface: {
            const auto *surfaceEvent = static_cast<const QPlatformSurfaceEvent *>(event);
            if (surfaceEvent->surfaceEventType() == QPlatformSurfaceEvent::SurfaceAboutToBeDestroyed) {
                detachSurfaceNow();
            } else if (surfaceEvent->surfaceEventType() == QPlatformSurfaceEvent::SurfaceCreated) {
                if (!destroying_ && !surfaceAttached_) {
                    emit surfaceRecreated();
                }
            }
            break;
        }
        case QEvent::Close:
            detachSurfaceNow();
            break;
        default:
            break;
        }
    }
    return QWidget::eventFilter(watched, event);
}

void LivePicturePanel::closeEvent(QCloseEvent *event) {
    detachSurfaceNow();
    emit panelClosed();
    QWidget::closeEvent(event);
}

void LivePicturePanel::showEvent(QShowEvent *event) {
    QWidget::showEvent(event);
    emit panelVisibilityChanged(true);
}

void LivePicturePanel::hideEvent(QHideEvent *event) {
    QWidget::hideEvent(event);
    emit panelVisibilityChanged(false);
}

}  // namespace nodetool::node_editor
