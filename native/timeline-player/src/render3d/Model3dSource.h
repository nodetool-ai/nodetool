#pragma once

// LayerSource implementation for timeline `model3d` clips.
// Non-blocking on the render thread: triggers async GLB + texture decoding via
// Model3dCache, evaluates glTF animation pose with PoseEvaluator, and renders
// offscreen into a premultiplied RGBA8 texture via Model3dRenderer.

#include "preview/LayerSource.h"
#include "preview/SceneEval.h"
#include "render3d/Model3dCache.h"
#include "render3d/Model3dLayerStyle.h"
#include "render3d/Model3dRenderer.h"
#include "render3d/PoseEvaluator.h"

#include <memory>
#include <string>

namespace nt::render3d {

// Render-thread-only LayerSource for model3d clips.
// Thread affinity: render thread only (calls thread-safe Model3dCache for async loads).
class Model3dSource final : public LayerSource {
public:
    // If `cache` is null, this source creates and owns a private Model3dCache instance
    // (no global mutable state). `cache` may be shared across sources by a caller or test.
    explicit Model3dSource(ActiveLayer layer, std::shared_ptr<Model3dCache> cache = nullptr);
    Model3dSource(const Model3dSource&) = delete;
    Model3dSource& operator=(const Model3dSource&) = delete;
    Model3dSource(Model3dSource&&) = delete;
    Model3dSource& operator=(Model3dSource&&) = delete;
    ~Model3dSource() override;

    QSize frameSize() const override;
    void updateLayer(const ActiveLayer& layer) override;
    LayerFrame frameAt(const FrameContext& ctx, double sourceTimeMs) override;

    // Diagnostics for tests and Stage 3 metadata bridge (render thread only).
    const std::string& lastError() const noexcept { return m_lastError; }
    Model3dCache::LoadState lastLoadState() const noexcept { return m_lastLoadState; }
    const Model3dRenderer& renderer() const noexcept { return m_renderer; }
    Model3dCache& cache() noexcept { return *m_cache; }

private:
    void syncRequestedPath();

    ActiveLayer m_layer;
    // Shared immutable decoration payload extracted from ActiveLayer::model3d.
    std::shared_ptr<const Model3dLayerStyle> m_style;
    // Shared only when caller injects a shared cache across multiple Model3dSource instances;
    // otherwise uniquely referenced by this source.
    std::shared_ptr<Model3dCache> m_cache;
    std::string m_requestedPath;
    std::string m_loggedErrorPath;
    Model3dCache::LoadState m_lastLoadState = Model3dCache::LoadState::Empty;
    std::string m_lastError;
    Model3dPose m_pose;
    Model3dRenderer m_renderer;
};

}  // namespace nt::render3d
