#pragma once
#include <QImage>
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <QQuickWindow>
#include <rhi/qrhi.h>
#include <chrono>
#include <memory>

// UI thread only. The render control owns QRhi. Its target owns every GPU
// resource and releases them before invalidating the control. No native window.
class OffscreenRhi final {
public:
    OffscreenRhi(QQuickRenderControl& control, QQuickWindow& window, bool requireHardware = true)
        : m_control(control), m_window(window), m_requireHardware(requireHardware) {}
    OffscreenRhi(const OffscreenRhi&) = delete;
    OffscreenRhi& operator=(const OffscreenRhi&) = delete;
    OffscreenRhi(OffscreenRhi&&) = delete;
    OffscreenRhi& operator=(OffscreenRhi&&) = delete;
    ~OffscreenRhi() {
        m_window.setRenderTarget(QQuickRenderTarget());
        m_target.reset();
        m_pass.reset();
        m_depth.reset();
        m_texture.reset();
        if (m_initialized) { m_control.invalidate(); }
    }
    bool initialize(const QSize& size) {
        if (!m_control.initialize()) { return false; }
        m_initialized = true;
        auto* rhi = m_control.rhi();
        if (!rhi || (m_requireHardware && rhi->backend() == QRhi::Null)) { return false; }
        m_texture.reset(rhi->newTexture(QRhiTexture::RGBA8, size, 1, QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
        m_depth.reset(rhi->newRenderBuffer(QRhiRenderBuffer::DepthStencil, size));
        if (!m_texture || !m_depth || !m_texture->create() || !m_depth->create()) { return false; }
        QRhiTextureRenderTargetDescription description{QRhiColorAttachment(m_texture.get())};
        description.setDepthStencilBuffer(m_depth.get());
        m_target.reset(rhi->newTextureRenderTarget(description));
        if (!m_target) { return false; }
        m_pass.reset(m_target->newCompatibleRenderPassDescriptor());
        if (!m_pass) { return false; }
        m_target->setRenderPassDescriptor(m_pass.get());
        if (!m_target->create()) { return false; }
        m_window.setRenderTarget(QQuickRenderTarget::fromRhiRenderTarget(m_target.get()));
        return true;
    }
    struct StageTotals {
        double polishMs = 0;
        double beginFrameMs = 0;
        double syncMs = 0;
        double renderMs = 0;
        double endFrameMs = 0;
        int frames = 0;
    };
    void resetStageTotals() { m_stages = {}; }
    const StageTotals& stageTotals() const { return m_stages; }

    void render() {
        auto ms = [] {
            using namespace std::chrono;
            return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
        };
        const double t0 = ms();
        m_control.polishItems();
        const double t1 = ms();
        m_control.beginFrame();
        const double t2 = ms();
        m_control.sync();
        const double t3 = ms();
        m_control.render();
        const double t4 = ms();
        m_control.endFrame();
        const double t5 = ms();
        m_stages.polishMs += t1 - t0;
        m_stages.beginFrameMs += t2 - t1;
        m_stages.syncMs += t3 - t2;
        m_stages.renderMs += t4 - t3;
        m_stages.endFrameMs += t5 - t4;
        ++m_stages.frames;
    }
    QImage capture() {
        auto* rhi = m_control.rhi();
        if (!rhi || !m_texture) { return {}; }
        QRhiReadbackResult result;
        QRhiCommandBuffer* commands = nullptr;
        if (rhi->beginOffscreenFrame(&commands) != QRhi::FrameOpSuccess) { return {}; }
        auto* updates = rhi->nextResourceUpdateBatch();
        updates->readBackTexture(QRhiReadbackDescription(m_texture.get()), &result);
        commands->resourceUpdate(updates);
        rhi->endOffscreenFrame();
        if (result.data.isEmpty()) { return {}; }
        QImage image(reinterpret_cast<const uchar*>(result.data.constData()), result.pixelSize.width(), result.pixelSize.height(), QImage::Format_RGBA8888);
        return rhi->isYUpInFramebuffer() ? image.flipped(Qt::Vertical) : image.copy();
    }
    void finish() {
        if (auto* rhi = m_control.rhi()) { rhi->finish(); }
    }

private:
    QQuickRenderControl& m_control;
    QQuickWindow& m_window;
    bool m_requireHardware;
    bool m_initialized = false;
    std::unique_ptr<QRhiTexture> m_texture;
    std::unique_ptr<QRhiRenderBuffer> m_depth;
    std::unique_ptr<QRhiTextureRenderTarget> m_target;
    std::unique_ptr<QRhiRenderPassDescriptor> m_pass;
    StageTotals m_stages;
};
