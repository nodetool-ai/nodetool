#include "render3d/Model3dSource.h"

#include <QDebug>

#include <algorithm>

namespace nt::render3d {

Model3dSource::Model3dSource(ActiveLayer layer, std::shared_ptr<Model3dCache> cache)
    : m_layer(std::move(layer)),
      m_style(model3dLayerStyle(m_layer)),
      m_cache(cache ? std::move(cache) : std::make_shared<Model3dCache>()) {
    syncRequestedPath();
}

Model3dSource::~Model3dSource() {
    if (!m_requestedPath.empty() && m_cache) {
        m_cache->cancel(m_requestedPath);
    }
    m_renderer.reset(nullptr);
}

QSize Model3dSource::frameSize() const {
    if (m_layer.sourceWidth <= 0 || m_layer.sourceHeight <= 0) {
        return {};
    }
    return {m_layer.sourceWidth, m_layer.sourceHeight};
}

void Model3dSource::syncRequestedPath() {
    const std::string nextPath = (m_style && !m_style->mediaPath.empty())
                                     ? m_style->mediaPath
                                     : m_layer.mediaPath;
    if (nextPath == m_requestedPath) {
        return;
    }
    if (!m_requestedPath.empty() && m_cache) {
        m_cache->cancel(m_requestedPath);
    }
    m_requestedPath = nextPath;
    m_lastError.clear();
    if (!m_requestedPath.empty() && m_cache) {
        const auto lookup = m_cache->request(m_requestedPath);
        m_lastLoadState = lookup.state;
        m_lastError = lookup.error;
    } else {
        m_lastLoadState = Model3dCache::LoadState::Empty;
    }
}

void Model3dSource::updateLayer(const ActiveLayer& layer) {
    m_layer = layer;
    m_style = model3dLayerStyle(m_layer);
    syncRequestedPath();
}

LayerFrame Model3dSource::frameAt(const FrameContext& ctx, double sourceTimeMs) {
    if (!ctx.rhi || !ctx.cb || !m_cache) {
        return {};
    }

    syncRequestedPath();
    if (m_requestedPath.empty()) {
        m_lastLoadState = Model3dCache::LoadState::Empty;
        return {};
    }

    const QSize size = frameSize();
    if (!size.isValid() || size.width() <= 0 || size.height() <= 0) {
        return {};
    }

    const auto lookup = m_cache->request(m_requestedPath);
    m_lastLoadState = lookup.state;
    m_lastError = lookup.error;
    if (lookup.state == Model3dCache::LoadState::Failed && m_loggedErrorPath != m_requestedPath) {
        m_loggedErrorPath = m_requestedPath;
        qWarning().noquote() << "render3d: failed to load" << QString::fromStdString(m_requestedPath)
                             << ":" << QString::fromStdString(m_lastError);
    }
    if (lookup.state != Model3dCache::LoadState::Ready || !lookup.decoded || !lookup.decoded->model) {
        return {};
    }

    const Model3dLayerStyle fallbackStyle{};
    const Model3dLayerStyle& style = m_style ? *m_style : fallbackStyle;
    const double timeSec = std::max(0.0, sourceTimeMs / 1000.0);

    evaluatePose(*lookup.decoded->model,
                 timeSec,
                 style.animationClipName,
                 style.animationLoop,
                 style.animationSpeed,
                 m_pose);

    Model3dRenderRequest req;
    req.decoded = lookup.decoded.get();
    req.pose = &m_pose;
    req.poseTimeSec = timeSec;
    req.animationClipName = style.animationClipName;
    req.animationLoop = style.animationLoop;
    req.animationSpeed = style.animationSpeed;
    req.camera = style.camera;
    req.lighting = style.lighting;
    req.lightIntensity = style.lightIntensity;
    req.backgroundTransparent = style.backgroundTransparent;
    req.backgroundColor = style.backgroundColor;
    req.pass = style.pass;
    req.targetSize = size;
    req.frameNumber = ctx.frameNumber;

    QRhiTexture* colorTex = m_renderer.render(ctx.rhi, ctx.cb, ctx.retire, req);
    if (!colorTex) {
        return {};
    }

    LayerFrame frame;
    frame.format = LayerFrame::Format::Rgba8Premultiplied;
    frame.transfer = "iec61966-2-1";
    frame.planes[0] = colorTex;
    frame.size = size;
    frame.flipV = ctx.rhi->isYUpInFramebuffer();
    frame.exact = true;
    frame.cpuCopies = 0;
    return frame;
}

}  // namespace nt::render3d
