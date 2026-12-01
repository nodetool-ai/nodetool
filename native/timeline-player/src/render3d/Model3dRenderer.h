#pragma once

// Render-thread-only QRhi 3D renderer for timeline model3d clips.
// Renders decoded glTF 2.0 models into an offscreen premultiplied RGBA8 texture
// across beauty, clay, depth, and normal passes with visual parity to render3d-core.ts.
//
// Ownership: owns all QRhi resources via std::unique_ptr; retires replaced render
// targets and uploaded model buffers through RetireQueue so in-flight command buffers
// never read freed GPU memory.

#include "preview/RetireQueue.h"
#include "render3d/CameraMath.h"
#include "render3d/Model3dCache.h"
#include "render3d/Model3dLayerStyle.h"
#include "render3d/PoseEvaluator.h"

#include <rhi/qrhi.h>
#include <QSize>

#include <array>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace nt::render3d {

// Parameters describing one offscreen 3D frame render.
// Value type (thread-safe).
struct Model3dRenderRequest {
    const DecodedModel3d* decoded = nullptr;
    const Model3dPose* pose = nullptr;
    double poseTimeSec = 0.0;
    std::string animationClipName;
    bool animationLoop = true;
    float animationSpeed = 1.0f;
    ResolvedCamera3d camera{};
    schema::ClipModel3DStyleLighting lighting = schema::ClipModel3DStyleLighting::Studio;
    float lightIntensity = 1.0f;
    bool backgroundTransparent = true;
    std::array<float, 3> backgroundColor{0.0f, 0.0f, 0.0f};
    Model3dRenderPass pass = Model3dRenderPass::Beauty;
    QSize targetSize;
    long long frameNumber = 0;
};

// Render-thread-only QRhi renderer for one model3d layer.
// Thread affinity: render thread only (must only be used and destroyed on the thread owning QRhi).
class Model3dRenderer {
public:
    Model3dRenderer();
    Model3dRenderer(const Model3dRenderer&) = delete;
    Model3dRenderer& operator=(const Model3dRenderer&) = delete;
    Model3dRenderer(Model3dRenderer&&) = delete;
    Model3dRenderer& operator=(Model3dRenderer&&) = delete;
    ~Model3dRenderer();

    // Render `request` into the renderer's offscreen RGBA8 premultiplied texture using `cb`
    // (must be called OUTSIDE any active QRhi render pass).
    // Returns the resolved offscreen RGBA8 texture on success, or nullptr on failure.
    // On a frame-cache hit, records zero GPU commands and returns the cached color texture.
    QRhiTexture* render(QRhi* rhi,
                        QRhiCommandBuffer* cb,
                        RetireQueue* retire,
                        const Model3dRenderRequest& request);

    // Release all owned GPU resources, retiring in-flight ones if `retire` is provided.
    void reset(RetireQueue* retire = nullptr);

    // Diagnostics for tests and telemetry (render thread only).
    std::uint64_t renderCount() const noexcept { return m_renderCount; }
    std::uint64_t cacheHitCount() const noexcept { return m_cacheHitCount; }
    QSize targetSize() const noexcept { return m_target ? m_target->size : QSize{}; }
    int sampleCount() const noexcept { return m_target ? m_target->sampleCount : 1; }

private:
    struct FrameCacheKey {
        std::uint64_t modelGeneration = 0;
        double poseTimeSec = 0.0;
        std::string animationClipName;
        bool animationLoop = true;
        float animationSpeed = 1.0f;
        ResolvedCamera3d camera{};
        schema::ClipModel3DStyleLighting lighting = schema::ClipModel3DStyleLighting::Studio;
        float lightIntensity = 1.0f;
        bool backgroundTransparent = true;
        std::array<float, 3> backgroundColor{0.0f, 0.0f, 0.0f};
        Model3dRenderPass pass = Model3dRenderPass::Beauty;
        QSize targetSize;

        bool operator==(const FrameCacheKey&) const = default;
    };

    struct TargetBundle {
        QSize size;
        int sampleCount = 1;
        std::unique_ptr<QRhiTexture> colorTex;
        std::unique_ptr<QRhiRenderBuffer> msaaColorBuf;
        std::unique_ptr<QRhiRenderBuffer> depthBuf;
        std::unique_ptr<QRhiTextureRenderTarget> rt;
        std::unique_ptr<QRhiRenderPassDescriptor> rpDesc;
    };

    struct GpuPrimitive {
        std::unique_ptr<QRhiBuffer> vbuf;
        std::unique_ptr<QRhiBuffer> ibuf;
        std::uint32_t indexCount = 0;
        int materialIndex = -1;
        bool hasTangents = false;
        bool hasSkinning = false;
        bool hasVertexColors = false;
        std::array<float, 3> localCenter{0.0f, 0.0f, 0.0f};
    };

    struct GpuMesh {
        std::vector<GpuPrimitive> primitives;
    };

    struct GpuTextureEntry {
        std::unique_ptr<QRhiTexture> texture;
        bool hasMips = false;
    };

    struct SamplerKey {
        int wrapS = kGltfWrapRepeat;
        int wrapT = kGltfWrapRepeat;
        int magFilter = kGltfFilterLinear;
        int minFilter = kGltfFilterLinear;
        bool mipMapped = false;

        bool operator==(const SamplerKey&) const = default;
    };

    struct SamplerKeyHash {
        std::size_t operator()(const SamplerKey& k) const noexcept;
    };

    struct SrbKey {
        int materialIndex = -1;
        int skinIndex = -1;

        bool operator==(const SrbKey&) const = default;
    };

    struct SrbKeyHash {
        std::size_t operator()(const SrbKey& k) const noexcept;
    };

    struct GpuModel {
        std::uint64_t generation = 0;
        std::vector<GpuMesh> meshes;
        std::vector<GpuTextureEntry> textures;
        std::vector<std::unique_ptr<QRhiBuffer>> skinUbufs;
        std::unordered_map<SamplerKey, std::unique_ptr<QRhiSampler>, SamplerKeyHash> samplers;
        std::unordered_map<SrbKey, std::unique_ptr<QRhiShaderResourceBindings>, SrbKeyHash> srbs;
    };

    struct PipelineKey {
        Model3dRenderPass pass = Model3dRenderPass::Beauty;
        bool doubleSided = false;
        bool blend = false;

        bool operator==(const PipelineKey&) const = default;
    };

    struct PipelineKeyHash {
        std::size_t operator()(const PipelineKey& k) const noexcept;
    };

    bool ensureStaticResources(QRhi* rhi, QRhiResourceUpdateBatch* updates);
    bool ensureLayoutSrb(QRhi* rhi);
    bool ensureTarget(QRhi* rhi, QSize size, RetireQueue* retire);
    bool ensureDrawBufferCapacity(QRhi* rhi, std::size_t drawCount, RetireQueue* retire);
    bool ensureUploadedModel(QRhi* rhi,
                             const DecodedModel3d& decoded,
                             QRhiResourceUpdateBatch* updates,
                             RetireQueue* retire);
    QRhiSampler* samplerFor(QRhi* rhi, const Model3dSampler& sampler, bool mipMapped);
    QRhiShaderResourceBindings* srbFor(QRhi* rhi,
                                       const LoadedModel3d& model,
                                       int materialIndex,
                                       int skinIndex);
    QRhiGraphicsPipeline* pipelineFor(QRhi* rhi, const PipelineKey& key);

    QRhi* m_rhi = nullptr;
    QShader m_vertShader;
    QShader m_beautyFragShader;
    QShader m_clayFragShader;
    QShader m_depthFragShader;
    QShader m_normalFragShader;
    bool m_shadersLoaded = false;

    std::unique_ptr<QRhiBuffer> m_sceneUbuf;
    std::unique_ptr<QRhiBuffer> m_drawUbuf;
    std::size_t m_drawUbufSlotStride = 0;
    std::size_t m_drawUbufCapacity = 0;
    std::unique_ptr<QRhiBuffer> m_identitySkinUbuf;
    std::unique_ptr<QRhiTexture> m_fallbackWhiteTex;
    std::unique_ptr<QRhiTexture> m_fallbackNormalTex;
    std::unique_ptr<QRhiSampler> m_fallbackSampler;
    std::unique_ptr<QRhiShaderResourceBindings> m_layoutSrb;
    bool m_fallbacksUploaded = false;

    std::unique_ptr<TargetBundle> m_target;
    std::unique_ptr<GpuModel> m_gpuModel;
    std::unordered_map<PipelineKey, std::unique_ptr<QRhiGraphicsPipeline>, PipelineKeyHash> m_pipelines;

    std::optional<FrameCacheKey> m_cachedKey;
    long long m_lastUseFrame = 0;
    std::uint64_t m_renderCount = 0;
    std::uint64_t m_cacheHitCount = 0;
};

}  // namespace nt::render3d
