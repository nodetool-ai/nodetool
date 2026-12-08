#include "export/OffscreenFrames.h"
#include "motion/capturedeadline/CaptureDeadline.h"
#include "model/TimelineModel.h"
#include "playback/PlaybackClock.h"
#include "preview/PreviewCompositor.h"
#include "preview/effects/Masks.h"
#include "preview/hw/HwWindow.h"
#include <QCoreApplication>
#include <QElapsedTimer>
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <QQuickWindow>
#include <QSGRendererInterface>
#include <rhi/qrhi.h>
#include <algorithm>
#include <stdexcept>

namespace nt::exporting {
nt::Timeline pictureTimeline(const nt::Timeline& timeline) {
    auto picture = timeline;
    for (auto& clip : picture.clips) {
        if (clip.node.get().generatedMatte() && !clip.node.get().generatedMatte()->get().extras.value(u"mediaPath").toString().isEmpty()) {
            const QString resolved = nt::effects::resolvedGeneratedMattePath(clip);
            if (!resolved.isEmpty()) {
                auto matte = clip.node.get().generatedMatte()->get();
                matte.extras.insert(QStringLiteral("mediaPath"), resolved);
                auto node = clip.node.get();
                node.editCold([&](auto& cold) { cold.generatedMatte = nt::schema::Box<nt::schema::ClipGeneratedMatte>(std::move(matte)); });
                clip.node = nt::schema::Box<nt::schema::TimelineClip>(std::move(node));
            }
        }
        if ((clip.mediaType == MediaType::Video || clip.mediaType == MediaType::Image ||
             clip.mediaType == MediaType::Model3d) &&
            !clip.originalMediaPath.empty()) {
            clip.mediaPath = clip.originalMediaPath;
        }
    }
    return picture;
}

struct OffscreenFrames::Impl {
    PlaybackClock clock;
    QQuickRenderControl control;
    QQuickWindow window{&control};
    // Destroy the compositor before the render target and QRhi.
    std::unique_ptr<QRhiTexture> texture;
    std::unique_ptr<QRhiRenderBuffer> depth;
    std::unique_ptr<QRhiRenderPassDescriptor> pass;
    std::unique_ptr<QRhiTextureRenderTarget> target;
    std::unique_ptr<PreviewCompositor> compositor;
    void initialize(TimelineModel& model, nt::WorkingFormat format) {
        const QSize size(model.canvasWidth(), model.canvasHeight());
        nt::hw::prepareWindow(&window);
        window.resize(size);
        clock.setDurationMs(std::max(model.contentEndMs(), model.durationMs()) + 1000.0 / model.fps());
        compositor = std::make_unique<PreviewCompositor>(nullptr, nullptr);
        compositor->setParentItem(window.contentItem());
        compositor->setWorkingFormat(format);
        compositor->setTimeline(&model);
        compositor->setClock(&clock);
        compositor->setSize(size);
        if (!control.initialize()) {
            // QT_QUICK_BACKEND=software, or a process on the offscreen platform that did not call
            // nt::hw::selectRenderControlSceneGraph() before its first window.
            if (window.rendererInterface()->graphicsApi() == QSGRendererInterface::Software) {
                throw std::runtime_error("Frame rendering needs Qt Quick's QRhi scene graph, but this process uses the software scene graph");
            }
            throw std::runtime_error("QQuickRenderControl could not create a QRhi for export");
        }
        auto* rhi = control.rhi();
        qInfo().noquote() << "native-render-backend" << rhi->backendName()
                          << "adapter" << rhi->driverInfo().deviceName;
        texture.reset(rhi->newTexture(QRhiTexture::RGBA8, size, 1, QRhiTexture::RenderTarget));
        depth.reset(rhi->newRenderBuffer(QRhiRenderBuffer::DepthStencil, size));
        if (!texture->create() || !depth->create()) {
            throw std::runtime_error("Cannot allocate export render target");
        }
        QRhiTextureRenderTargetDescription description{QRhiColorAttachment(texture.get())};
        description.setDepthStencilBuffer(depth.get());
        target.reset(rhi->newTextureRenderTarget(description));
        pass.reset(target->newCompatibleRenderPassDescriptor());
        target->setRenderPassDescriptor(pass.get());
        if (!target->create()) {
            throw std::runtime_error("Cannot create export render target");
        }
        window.setRenderTarget(QQuickRenderTarget::fromRhiRenderTarget(target.get()));
    }
    ~Impl() {
        compositor.reset();
        window.setRenderTarget({});
    }
};
OffscreenFrames::OffscreenFrames(TimelineModel& model, nt::WorkingFormat format) : m_impl(std::make_unique<Impl>()) {
    m_impl->initialize(model, format);
}
OffscreenFrames::~OffscreenFrames() = default;
QImage OffscreenFrames::capture(qint64 index, double fps, const std::function<bool()>& cancelled) {
    return captureAt(static_cast<double>(index) * 1000.0 / fps, cancelled);
}
QImage OffscreenFrames::captureAt(double timeMs, const std::function<bool()>& cancelled) {
    const auto working = captureWorkingAt(timeMs, cancelled);
    return working.convertToFormat(working.format() == QImage::Format_RGBA16FPx4_Premultiplied
        ? QImage::Format_RGBA32FPx4 : QImage::Format_RGBA8888);
}
QImage OffscreenFrames::captureWorkingAt(double timeMs, const std::function<bool()>& cancelled) {
    auto& s = *m_impl;
    s.clock.seek(timeMs);
    s.compositor->requestCapture();
    QElapsedTimer timeout;
    timeout.start();
    while (!s.compositor->captureReady()) {
        if (cancelled()) return {};
        s.compositor->update();
        QCoreApplication::processEvents();
        s.control.polishItems();
        s.control.beginFrame();
        s.control.sync();
        s.control.render();
        s.control.endFrame();
        QCoreApplication::processEvents();
        const auto decision = nt::capture::decideAfterRender(cancelled, !s.compositor->renderError().isEmpty(),
                                                   s.compositor->captureReady(), timeout.elapsed());
        if (decision == nt::capture::Decision::Cancelled) return {};
        if (decision == nt::capture::Decision::Error) {
            throw std::runtime_error(s.compositor->renderError().toStdString());
        }
        if (decision == nt::capture::Decision::Ready) break;
        if (decision == nt::capture::Decision::TimedOut) {
            throw std::runtime_error("No exact compositor frame within 60 seconds");
        }
    }
    return s.compositor->takeCapture();
}
}
