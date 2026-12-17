#include "render3d/Model3dRenderer.h"

#include <QColor>
#include <QFile>
#include <QImage>
#include <QMatrix4x4>

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstring>
#include <limits>
#include <vector>

namespace nt::render3d {

namespace {

constexpr std::size_t kMaxSkinJoints = 128u;
constexpr std::size_t kMinDrawSlots = 64u;

struct GpuVertex3d {
    float pos[3];
    float normal[3];
    float tangent[4];
    float uv[2];
    float color[4];
    float joints[4];
    float weights[4];
};
static_assert(sizeof(GpuVertex3d) == 96);
static_assert(offsetof(GpuVertex3d, pos) == 0);
static_assert(offsetof(GpuVertex3d, normal) == 12);
static_assert(offsetof(GpuVertex3d, tangent) == 24);
static_assert(offsetof(GpuVertex3d, uv) == 40);
static_assert(offsetof(GpuVertex3d, color) == 48);
static_assert(offsetof(GpuVertex3d, joints) == 64);
static_assert(offsetof(GpuVertex3d, weights) == 80);

struct SceneUniforms {
    float viewProj[16];
    float viewMat[16];
    float cameraPos[4];
    float depthParams[4];
    float ambientColor[4];
    float groundColor[4];
    float lightDir[3][4];
    float lightColor[3][4];
};
static_assert(sizeof(SceneUniforms) == 288);
static_assert(offsetof(SceneUniforms, viewMat) == 64);
static_assert(offsetof(SceneUniforms, cameraPos) == 128);
static_assert(offsetof(SceneUniforms, depthParams) == 144);
static_assert(offsetof(SceneUniforms, ambientColor) == 160);
static_assert(offsetof(SceneUniforms, groundColor) == 176);
static_assert(offsetof(SceneUniforms, lightDir) == 192);
static_assert(offsetof(SceneUniforms, lightColor) == 240);

struct DrawUniforms {
    float modelMat[16];
    float normalMat[16];
    float baseColorFactor[4];
    float pbrFactors[4];
    float emissiveFactor[4];
    float flags0[4];
    float flags1[4];
    float flags2[4];
    float uvRow0[5][4];
    float uvRow1[5][4];
};
static_assert(sizeof(DrawUniforms) == 384);
static_assert(offsetof(DrawUniforms, normalMat) == 64);
static_assert(offsetof(DrawUniforms, baseColorFactor) == 128);
static_assert(offsetof(DrawUniforms, pbrFactors) == 144);
static_assert(offsetof(DrawUniforms, emissiveFactor) == 160);
static_assert(offsetof(DrawUniforms, flags0) == 176);
static_assert(offsetof(DrawUniforms, flags1) == 192);
static_assert(offsetof(DrawUniforms, flags2) == 208);
static_assert(offsetof(DrawUniforms, uvRow0) == 224);
static_assert(offsetof(DrawUniforms, uvRow1) == 304);

struct SkinUniforms {
    float jointMatrices[kMaxSkinJoints][16];
};
static_assert(sizeof(SkinUniforms) == kMaxSkinJoints * 64u);

QShader loadRender3dShader(const QString& path) {
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly)) {
        return {};
    }
    return QShader::fromSerialized(f.readAll());
}

float srgbChannelToLinear(float c) noexcept {
    const float clamped = std::clamp(c, 0.0f, 1.0f);
    if (clamped <= 0.04045f) {
        return clamped / 12.92f;
    }
    return std::pow((clamped + 0.055f) / 1.055f, 2.4f);
}

std::array<float, 3> normalize3f(const std::array<float, 3>& v, const std::array<float, 3>& fallback) noexcept {
    const float len2 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    if (len2 <= 1e-12f) {
        return fallback;
    }
    const float inv = 1.0f / std::sqrt(len2);
    return {v[0] * inv, v[1] * inv, v[2] * inv};
}

std::array<float, 3> cross3f(const std::array<float, 3>& a, const std::array<float, 3>& b) noexcept {
    return {
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    };
}

// Compute inverse-transpose of the upper-left 3x3 of a column-major 4x4 matrix.
Mat4 computeNormalMat4(const Mat4& m) noexcept {
    const float a00 = m[0], a10 = m[1], a20 = m[2];
    const float a01 = m[4], a11 = m[5], a21 = m[6];
    const float a02 = m[8], a12 = m[9], a22 = m[10];

    const float c00 = a11 * a22 - a12 * a21;
    const float c01 = -(a10 * a22 - a12 * a20);
    const float c02 = a10 * a21 - a11 * a20;

    const float c10 = -(a01 * a22 - a02 * a21);
    const float c11 = a00 * a22 - a02 * a20;
    const float c12 = -(a00 * a21 - a01 * a20);

    const float c20 = a01 * a12 - a02 * a11;
    const float c21 = -(a00 * a12 - a02 * a10);
    const float c22 = a00 * a11 - a01 * a10;

    const float det = a00 * c00 + a01 * c01 + a02 * c02;
    if (std::abs(det) <= 1e-12f) {
        return identityMat4();
    }
    const float invDet = 1.0f / det;

    // Cofactor matrix divided by det is already inverse-transpose in row-major;
    // store column-major so column j is (c0j, c1j, c2j).
    Mat4 out = identityMat4();
    out[0] = c00 * invDet;
    out[1] = c10 * invDet;
    out[2] = c20 * invDet;

    out[4] = c01 * invDet;
    out[5] = c11 * invDet;
    out[6] = c21 * invDet;

    out[8] = c02 * invDet;
    out[9] = c12 * invDet;
    out[10] = c22 * invDet;
    return out;
}

void writeUvTransform(const Model3dTextureRef& ref, float row0[4], float row1[4]) noexcept {
    if (!ref.hasUvTransform) {
        row0[0] = 1.0f;
        row0[1] = 0.0f;
        row0[2] = 0.0f;
        row0[3] = 0.0f;
        row1[0] = 0.0f;
        row1[1] = 1.0f;
        row1[2] = 0.0f;
        row1[3] = 0.0f;
        return;
    }
    const float c = std::cos(ref.uvTransform.rotation);
    const float s = std::sin(ref.uvTransform.rotation);
    const float sx = ref.uvTransform.scale[0];
    const float sy = ref.uvTransform.scale[1];
    row0[0] = c * sx;
    row0[1] = s * sy;
    row0[2] = ref.uvTransform.offset[0];
    row0[3] = 0.0f;
    row1[0] = -s * sx;
    row1[1] = c * sy;
    row1[2] = ref.uvTransform.offset[1];
    row1[3] = 0.0f;
}

QRhiSampler::AddressMode toRhiAddressMode(int gltfWrap) noexcept {
    switch (gltfWrap) {
    case kGltfWrapClampToEdge:
        return QRhiSampler::ClampToEdge;
    case kGltfWrapMirroredRepeat:
        return QRhiSampler::Mirror;
    case kGltfWrapRepeat:
    default:
        return QRhiSampler::Repeat;
    }
}

QRhiSampler::Filter toRhiMagFilter(int gltfFilter) noexcept {
    return (gltfFilter == kGltfFilterNearest) ? QRhiSampler::Nearest : QRhiSampler::Linear;
}

QRhiSampler::Filter toRhiMinFilter(int gltfFilter) noexcept {
    switch (gltfFilter) {
    case kGltfFilterNearest:
    case kGltfFilterNearestMipmapNearest:
    case kGltfFilterNearestMipmapLinear:
        return QRhiSampler::Nearest;
    default:
        return QRhiSampler::Linear;
    }
}

QRhiSampler::Filter toRhiMipFilter(int gltfFilter, bool mipMapped) noexcept {
    if (!mipMapped) {
        return QRhiSampler::None;
    }
    switch (gltfFilter) {
    case kGltfFilterNearest:
    case kGltfFilterLinear:
        return QRhiSampler::None;
    case kGltfFilterNearestMipmapNearest:
    case kGltfFilterLinearMipmapNearest:
        return QRhiSampler::Nearest;
    case kGltfFilterNearestMipmapLinear:
    case kGltfFilterLinearMipmapLinear:
    default:
        return QRhiSampler::Linear;
    }
}

void fillLightRig(SceneUniforms& scene,
                  schema::ClipModel3DStyleLighting preset,
                  float intensity,
                  const std::array<float, 3>& eye,
                  const std::array<float, 3>& target) noexcept {
    const float scale = std::max(0.0f, intensity);
    const std::array<float, 3> toCamera = normalize3f(
        {eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]},
        {0.0f, 0.0f, 1.0f});
    const std::array<float, 3> up{0.0f, 1.0f, 0.0f};
    std::array<float, 3> side = cross3f(up, toCamera);
    const float sideLen2 = side[0] * side[0] + side[1] * side[1] + side[2] * side[2];
    if (sideLen2 < 1e-6f) {
        side = {1.0f, 0.0f, 0.0f};
    } else {
        const float inv = 1.0f / std::sqrt(sideLen2);
        side = {side[0] * inv, side[1] * inv, side[2] * inv};
    }

    auto setDirLight = [&](int idx, float strength, const std::array<float, 3>& dir) {
        const auto d = normalize3f(dir, {0.0f, 1.0f, 0.0f});
        scene.lightDir[idx][0] = d[0];
        scene.lightDir[idx][1] = d[1];
        scene.lightDir[idx][2] = d[2];
        scene.lightDir[idx][3] = 0.0f;
        const float c = strength * scale;
        scene.lightColor[idx][0] = c;
        scene.lightColor[idx][1] = c;
        scene.lightColor[idx][2] = c;
        scene.lightColor[idx][3] = 0.0f;
    };

    for (int i = 0; i < 3; ++i) {
        for (int j = 0; j < 4; ++j) {
            scene.lightDir[i][j] = 0.0f;
            scene.lightColor[i][j] = 0.0f;
        }
    }

    switch (preset) {
    case schema::ClipModel3DStyleLighting::Studio: {
        const float amb = 0.5f * scale;
        scene.ambientColor[0] = amb;
        scene.ambientColor[1] = amb;
        scene.ambientColor[2] = amb;
        scene.ambientColor[3] = 0.0f;  // ambient, not hemisphere
        scene.groundColor[0] = 0.0f;
        scene.groundColor[1] = 0.0f;
        scene.groundColor[2] = 0.0f;
        scene.groundColor[3] = 3.0f;  // 3 directional lights
        setDirLight(0, 2.2f, {
            toCamera[0] + side[0] * 0.8f + up[0] * 0.9f,
            toCamera[1] + side[1] * 0.8f + up[1] * 0.9f,
            toCamera[2] + side[2] * 0.8f + up[2] * 0.9f,
        });
        setDirLight(1, 0.8f, {
            toCamera[0] - side[0] * 1.1f + up[0] * 0.2f,
            toCamera[1] - side[1] * 1.1f + up[1] * 0.2f,
            toCamera[2] - side[2] * 1.1f + up[2] * 0.2f,
        });
        setDirLight(2, 1.4f, {
            -toCamera[0] + up[0] * 1.2f,
            -toCamera[1] + up[1] * 1.2f,
            -toCamera[2] + up[2] * 1.2f,
        });
        break;
    }
    case schema::ClipModel3DStyleLighting::Soft: {
        const float hemi = 1.6f * scale;
        // HemisphereLight(0xffffff, 0x555566, scaled(1.6))
        const float gR = srgbChannelToLinear(85.0f / 255.0f) * hemi;
        const float gG = srgbChannelToLinear(85.0f / 255.0f) * hemi;
        const float gB = srgbChannelToLinear(102.0f / 255.0f) * hemi;
        scene.ambientColor[0] = hemi;
        scene.ambientColor[1] = hemi;
        scene.ambientColor[2] = hemi;
        scene.ambientColor[3] = 1.0f;  // hemisphere mode
        scene.groundColor[0] = gR;
        scene.groundColor[1] = gG;
        scene.groundColor[2] = gB;
        scene.groundColor[3] = 1.0f;  // 1 directional light
        setDirLight(0, 0.9f, {
            toCamera[0] + up[0],
            toCamera[1] + up[1],
            toCamera[2] + up[2],
        });
        break;
    }
    case schema::ClipModel3DStyleLighting::Flat: {
        const float amb = 3.0f * scale;
        scene.ambientColor[0] = amb;
        scene.ambientColor[1] = amb;
        scene.ambientColor[2] = amb;
        scene.ambientColor[3] = 0.0f;
        scene.groundColor[0] = 0.0f;
        scene.groundColor[1] = 0.0f;
        scene.groundColor[2] = 0.0f;
        scene.groundColor[3] = 0.0f;
        break;
    }
    }
}

Mat4 overrideDepthClipPlanes(const Mat4& proj, bool perspective, float nearPlane, float farPlane) noexcept {
    Mat4 out = proj;
    const float safeNear = std::max(nearPlane, 1e-4f);
    const float safeFar = std::max(farPlane, safeNear + 1e-3f);
    const float invRange = 1.0f / (safeFar - safeNear);
    if (perspective) {
        out[10] = -(safeFar + safeNear) * invRange;
        out[14] = -2.0f * safeFar * safeNear * invRange;
    } else {
        out[10] = -2.0f * invRange;
        out[14] = -(safeFar + safeNear) * invRange;
    }
    return out;
}

float viewDepthOfPoint(const Mat4& view, const Mat4& world, const std::array<float, 3>& localPt) noexcept {
    const float wx = world[0] * localPt[0] + world[4] * localPt[1] + world[8] * localPt[2] + world[12];
    const float wy = world[1] * localPt[0] + world[5] * localPt[1] + world[9] * localPt[2] + world[13];
    const float wz = world[2] * localPt[0] + world[6] * localPt[1] + world[10] * localPt[2] + world[14];
    const float vz = view[2] * wx + view[6] * wy + view[10] * wz + view[14];
    return -vz;
}

QColor clearColorForPass(Model3dRenderPass pass,
                         bool backgroundTransparent,
                         const std::array<float, 3>& backgroundColor) noexcept {
    if (backgroundTransparent) {
        return QColor::fromRgbF(0.0f, 0.0f, 0.0f, 0.0f);
    }
    switch (pass) {
    case Model3dRenderPass::Depth:
        return QColor::fromRgbF(0.0f, 0.0f, 0.0f, 1.0f);
    case Model3dRenderPass::Normal:
        return QColor::fromRgbF(0.5f, 0.5f, 1.0f, 1.0f);
    case Model3dRenderPass::Beauty:
    case Model3dRenderPass::Clay:
    default:
        return QColor::fromRgbF(backgroundColor[0], backgroundColor[1], backgroundColor[2], 1.0f);
    }
}

}  // namespace

std::size_t Model3dRenderer::SamplerKeyHash::operator()(const SamplerKey& k) const noexcept {
    std::size_t h = static_cast<std::size_t>(k.wrapS) * 1315423911u;
    h ^= static_cast<std::size_t>(k.wrapT) + 0x9e3779b9u + (h << 6) + (h >> 2);
    h ^= static_cast<std::size_t>(k.magFilter) + 0x9e3779b9u + (h << 6) + (h >> 2);
    h ^= static_cast<std::size_t>(k.minFilter) + 0x9e3779b9u + (h << 6) + (h >> 2);
    h ^= static_cast<std::size_t>(k.mipMapped ? 1u : 0u) + 0x9e3779b9u + (h << 6) + (h >> 2);
    return h;
}

std::size_t Model3dRenderer::SrbKeyHash::operator()(const SrbKey& k) const noexcept {
    const std::size_t a = static_cast<std::size_t>(k.materialIndex + 2);
    const std::size_t b = static_cast<std::size_t>(k.skinIndex + 2);
    return a ^ (b * 2654435761u + 0x9e3779b9u + (a << 6) + (a >> 2));
}

std::size_t Model3dRenderer::PipelineKeyHash::operator()(const PipelineKey& k) const noexcept {
    return (static_cast<std::size_t>(k.pass) << 2u) |
           (static_cast<std::size_t>(k.doubleSided ? 1u : 0u) << 1u) |
           static_cast<std::size_t>(k.blend ? 1u : 0u);
}

Model3dRenderer::Model3dRenderer() = default;

Model3dRenderer::~Model3dRenderer() {
    reset(nullptr);
}

void Model3dRenderer::reset(RetireQueue* retire) {
    if (retire && m_lastUseFrame > 0) {
        if (m_target) {
            // RetireQueue::retire requires type-erased std::shared_ptr<void> so replaced targets
            // outlive in-flight command buffers.
            std::shared_ptr<TargetBundle> retiredTarget(std::move(m_target));
            retire->retire(std::move(retiredTarget), m_lastUseFrame);
        }
        if (m_gpuModel) {
            // RetireQueue::retire requires type-erased std::shared_ptr<void> so replaced GPU meshes
            // and textures outlive in-flight command buffers.
            std::shared_ptr<GpuModel> retiredModel(std::move(m_gpuModel));
            retire->retire(std::move(retiredModel), m_lastUseFrame);
        }
    }
    m_pipelines.clear();
    m_gpuModel.reset();
    m_target.reset();
    m_layoutSrb.reset();
    m_fallbackSampler.reset();
    m_fallbackNormalTex.reset();
    m_fallbackWhiteTex.reset();
    m_identitySkinUbuf.reset();
    m_drawUbuf.reset();
    m_drawUbufSlotStride = 0;
    m_drawUbufCapacity = 0;
    m_sceneUbuf.reset();
    m_fallbacksUploaded = false;
    m_cachedKey.reset();
    m_rhi = nullptr;
}

bool Model3dRenderer::ensureStaticResources(QRhi* rhi, QRhiResourceUpdateBatch* updates) {
    if (!m_shadersLoaded) {
        m_vertShader = loadRender3dShader(QStringLiteral(":/render3d/model3d.vert.qsb"));
        m_beautyFragShader = loadRender3dShader(QStringLiteral(":/render3d/model3d_beauty.frag.qsb"));
        m_clayFragShader = loadRender3dShader(QStringLiteral(":/render3d/model3d_clay.frag.qsb"));
        m_depthFragShader = loadRender3dShader(QStringLiteral(":/render3d/model3d_depth.frag.qsb"));
        m_normalFragShader = loadRender3dShader(QStringLiteral(":/render3d/model3d_normal.frag.qsb"));
        m_shadersLoaded = m_vertShader.isValid() &&
                          m_beautyFragShader.isValid() &&
                          m_clayFragShader.isValid() &&
                          m_depthFragShader.isValid() &&
                          m_normalFragShader.isValid();
        if (!m_shadersLoaded) {
            return false;
        }
    }

    if (!m_sceneUbuf) {
        m_sceneUbuf.reset(rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(SceneUniforms)));
        if (!m_sceneUbuf || !m_sceneUbuf->create()) {
            return false;
        }
    }

    if (!m_identitySkinUbuf) {
        m_identitySkinUbuf.reset(rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(SkinUniforms)));
        if (!m_identitySkinUbuf || !m_identitySkinUbuf->create()) {
            return false;
        }
        SkinUniforms identitySkin{};
        const Mat4 id = identityMat4();
        for (std::size_t i = 0; i < kMaxSkinJoints; ++i) {
            std::memcpy(identitySkin.jointMatrices[i], id.data(), sizeof(id));
        }
        updates->updateDynamicBuffer(m_identitySkinUbuf.get(), 0, sizeof(identitySkin), &identitySkin);
    }

    if (!m_fallbackWhiteTex) {
        m_fallbackWhiteTex.reset(rhi->newTexture(QRhiTexture::RGBA8, QSize(1, 1), 1));
        if (!m_fallbackWhiteTex || !m_fallbackWhiteTex->create()) {
            return false;
        }
    }
    if (!m_fallbackNormalTex) {
        m_fallbackNormalTex.reset(rhi->newTexture(QRhiTexture::RGBA8, QSize(1, 1), 1));
        if (!m_fallbackNormalTex || !m_fallbackNormalTex->create()) {
            return false;
        }
    }
    if (!m_fallbackSampler) {
        m_fallbackSampler.reset(rhi->newSampler(
            QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None,
            QRhiSampler::Repeat, QRhiSampler::Repeat));
        if (!m_fallbackSampler || !m_fallbackSampler->create()) {
            return false;
        }
    }
    if (!m_fallbacksUploaded) {
        QImage whiteImg(1, 1, QImage::Format_RGBA8888);
        whiteImg.fill(QColor(255, 255, 255, 255));
        updates->uploadTexture(m_fallbackWhiteTex.get(), whiteImg);

        QImage normalImg(1, 1, QImage::Format_RGBA8888);
        normalImg.fill(QColor(128, 128, 255, 255));
        updates->uploadTexture(m_fallbackNormalTex.get(), normalImg);
        m_fallbacksUploaded = true;
    }

    if (!m_drawUbuf && !ensureDrawBufferCapacity(rhi, kMinDrawSlots, nullptr)) {
        return false;
    }

    return ensureLayoutSrb(rhi);
}

bool Model3dRenderer::ensureLayoutSrb(QRhi* rhi) {
    if (m_layoutSrb) {
        return true;
    }
    const auto vfStages = QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage;
    m_layoutSrb.reset(rhi->newShaderResourceBindings());
    m_layoutSrb->setBindings({
        QRhiShaderResourceBinding::uniformBuffer(0, vfStages, m_sceneUbuf.get()),
        QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
            1, vfStages, m_drawUbuf.get(), sizeof(DrawUniforms)),
        QRhiShaderResourceBinding::uniformBuffer(
            2, QRhiShaderResourceBinding::VertexStage, m_identitySkinUbuf.get()),
        QRhiShaderResourceBinding::sampledTexture(
            3, QRhiShaderResourceBinding::FragmentStage, m_fallbackWhiteTex.get(), m_fallbackSampler.get()),
        QRhiShaderResourceBinding::sampledTexture(
            4, QRhiShaderResourceBinding::FragmentStage, m_fallbackWhiteTex.get(), m_fallbackSampler.get()),
        QRhiShaderResourceBinding::sampledTexture(
            5, QRhiShaderResourceBinding::FragmentStage, m_fallbackNormalTex.get(), m_fallbackSampler.get()),
        QRhiShaderResourceBinding::sampledTexture(
            6, QRhiShaderResourceBinding::FragmentStage, m_fallbackWhiteTex.get(), m_fallbackSampler.get()),
        QRhiShaderResourceBinding::sampledTexture(
            7, QRhiShaderResourceBinding::FragmentStage, m_fallbackWhiteTex.get(), m_fallbackSampler.get()),
    });
    if (!m_layoutSrb->create()) {
        m_layoutSrb.reset();
        return false;
    }
    return true;
}

bool Model3dRenderer::ensureDrawBufferCapacity(QRhi* rhi, std::size_t drawCount, RetireQueue* retire) {
    const std::size_t align = std::max<std::size_t>(1u, static_cast<std::size_t>(rhi->ubufAlignment()));
    const std::size_t stride = ((sizeof(DrawUniforms) + align - 1u) / align) * align;
    const std::size_t needed = std::max(drawCount, kMinDrawSlots);
    if (m_drawUbuf && m_drawUbufCapacity >= needed && m_drawUbufSlotStride == stride) {
        return true;
    }

    const std::size_t newCapacity = std::max(needed, m_drawUbufCapacity * 2u);
    const std::size_t byteSize = newCapacity * stride;
    std::unique_ptr<QRhiBuffer> nextBuf(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, static_cast<quint32>(byteSize)));
    if (!nextBuf || !nextBuf->create()) {
        return false;
    }

    if (m_drawUbuf && retire && m_lastUseFrame > 0) {
        // RetireQueue::retire requires type-erased std::shared_ptr<void> so replaced buffers
        // outlive in-flight command buffers.
        std::shared_ptr<QRhiBuffer> retiredBuf(std::move(m_drawUbuf));
        retire->retire(std::move(retiredBuf), m_lastUseFrame);
    }
    m_drawUbuf = std::move(nextBuf);
    m_drawUbufSlotStride = stride;
    m_drawUbufCapacity = newCapacity;
    m_layoutSrb.reset();
    if (m_sceneUbuf && m_identitySkinUbuf && m_fallbackWhiteTex && m_fallbackNormalTex && m_fallbackSampler) {
        if (!ensureLayoutSrb(rhi)) {
            return false;
        }
    }

    // Re-bind cached model SRBs against the new dynamic uniform buffer.
    if (m_gpuModel) {
        if (retire && m_lastUseFrame > 0 && !m_gpuModel->srbs.empty()) {
            auto retiredSrbs = std::make_shared<std::vector<std::unique_ptr<QRhiShaderResourceBindings>>>();
            retiredSrbs->reserve(m_gpuModel->srbs.size());
            for (auto& [k, srb] : m_gpuModel->srbs) {
                retiredSrbs->push_back(std::move(srb));
            }
            // RetireQueue::retire requires type-erased std::shared_ptr<void> for in-flight SRBs.
            retire->retire(std::move(retiredSrbs), m_lastUseFrame);
        }
        m_gpuModel->srbs.clear();
    }
    return true;
}

bool Model3dRenderer::ensureTarget(QRhi* rhi, QSize size, RetireQueue* retire) {
    if (!size.isValid() || size.width() <= 0 || size.height() <= 0) {
        return false;
    }
    if (m_target && m_target->size == size) {
        return true;
    }

    int sampleCount = 1;
    if (rhi->backend() != QRhi::Null &&
        rhi->driverInfo().deviceType != QRhiDriverInfo::CpuDevice &&
        rhi->isFeatureSupported(QRhi::MultisampleRenderBuffer) &&
        rhi->supportedSampleCounts().contains(4)) {
        sampleCount = 4;
    }

    auto next = std::make_unique<TargetBundle>();
    next->size = size;
    next->sampleCount = sampleCount;
    next->colorTex.reset(rhi->newTexture(
        QRhiTexture::RGBA8, size, 1,
        QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    if (!next->colorTex || !next->colorTex->create()) {
        return false;
    }

    next->depthBuf.reset(rhi->newRenderBuffer(
        QRhiRenderBuffer::DepthStencil, size, sampleCount));
    if (!next->depthBuf || !next->depthBuf->create()) {
        return false;
    }

    QRhiColorAttachment colorAttachment;
    if (sampleCount > 1) {
        next->msaaColorBuf.reset(rhi->newRenderBuffer(
            QRhiRenderBuffer::Color, size, sampleCount, {}, QRhiTexture::RGBA8));
        if (!next->msaaColorBuf || !next->msaaColorBuf->create()) {
            return false;
        }
        colorAttachment.setRenderBuffer(next->msaaColorBuf.get());
        colorAttachment.setResolveTexture(next->colorTex.get());
    } else {
        colorAttachment.setTexture(next->colorTex.get());
    }

    QRhiTextureRenderTargetDescription rtDesc(colorAttachment);
    rtDesc.setDepthStencilBuffer(next->depthBuf.get());
    next->rt.reset(rhi->newTextureRenderTarget(rtDesc));
    if (!next->rt) {
        return false;
    }
    next->rpDesc.reset(next->rt->newCompatibleRenderPassDescriptor());
    if (!next->rpDesc) {
        return false;
    }
    next->rt->setRenderPassDescriptor(next->rpDesc.get());
    if (!next->rt->create()) {
        return false;
    }

    const bool sampleCountChanged = !m_target || m_target->sampleCount != sampleCount;
    if (m_target && retire && m_lastUseFrame > 0) {
        // RetireQueue::retire requires type-erased std::shared_ptr<void> so replaced render targets
        // outlive in-flight command buffers.
        std::shared_ptr<TargetBundle> retiredTarget(std::move(m_target));
        retire->retire(std::move(retiredTarget), m_lastUseFrame);
    }
    m_target = std::move(next);
    if (sampleCountChanged) {
        m_pipelines.clear();
    }
    m_cachedKey.reset();
    return true;
}

bool Model3dRenderer::ensureUploadedModel(QRhi* rhi,
                                          const DecodedModel3d& decoded,
                                          QRhiResourceUpdateBatch* updates,
                                          RetireQueue* retire) {
    if (!decoded.model) {
        return false;
    }
    if (m_gpuModel && m_gpuModel->generation == decoded.generation) {
        return true;
    }

    const LoadedModel3d& model = *decoded.model;
    auto gpu = std::make_unique<GpuModel>();
    gpu->generation = decoded.generation;

    // Upload geometry buffers.
    gpu->meshes.reserve(model.meshes.size());
    for (const Model3dMesh& mesh : model.meshes) {
        GpuMesh gpuMesh;
        gpuMesh.primitives.reserve(mesh.primitives.size());
        for (const Model3dPrimitive& prim : mesh.primitives) {
            GpuPrimitive gp;
            gp.materialIndex = prim.materialIndex;
            gp.hasTangents = prim.hasTangents;
            gp.hasSkinning = prim.hasSkinning;
            gp.hasVertexColors = prim.hasVertexColors;

            if (!prim.vertices.empty() && !prim.indices.empty()) {
                std::vector<GpuVertex3d> packed;
                packed.resize(prim.vertices.size());
                std::array<float, 3> bmin{
                    std::numeric_limits<float>::max(),
                    std::numeric_limits<float>::max(),
                    std::numeric_limits<float>::max(),
                };
                std::array<float, 3> bmax{
                    std::numeric_limits<float>::lowest(),
                    std::numeric_limits<float>::lowest(),
                    std::numeric_limits<float>::lowest(),
                };
                for (std::size_t i = 0; i < prim.vertices.size(); ++i) {
                    const Model3dVertex& sv = prim.vertices[i];
                    GpuVertex3d& dv = packed[i];
                    for (int k = 0; k < 3; ++k) {
                        dv.pos[k] = sv.position[k];
                        dv.normal[k] = sv.normal[k];
                        bmin[k] = std::min(bmin[k], sv.position[k]);
                        bmax[k] = std::max(bmax[k], sv.position[k]);
                    }
                    for (int k = 0; k < 4; ++k) {
                        dv.tangent[k] = sv.tangent[k];
                        dv.color[k] = sv.color[k];
                        dv.joints[k] = static_cast<float>(
                            std::min<std::uint16_t>(sv.joints[k], static_cast<std::uint16_t>(kMaxSkinJoints - 1u)));
                        dv.weights[k] = sv.weights[k];
                    }
                    dv.uv[0] = sv.uv[0];
                    dv.uv[1] = sv.uv[1];
                }
                gp.localCenter = {
                    0.5f * (bmin[0] + bmax[0]),
                    0.5f * (bmin[1] + bmax[1]),
                    0.5f * (bmin[2] + bmax[2]),
                };

                gp.vbuf.reset(rhi->newBuffer(
                    QRhiBuffer::Immutable,
                    QRhiBuffer::VertexBuffer,
                    static_cast<quint32>(packed.size() * sizeof(GpuVertex3d))));
                gp.ibuf.reset(rhi->newBuffer(
                    QRhiBuffer::Immutable,
                    QRhiBuffer::IndexBuffer,
                    static_cast<quint32>(prim.indices.size() * sizeof(std::uint32_t))));
                if (!gp.vbuf || !gp.ibuf || !gp.vbuf->create() || !gp.ibuf->create()) {
                    return false;
                }
                updates->uploadStaticBuffer(gp.vbuf.get(), packed.data());
                updates->uploadStaticBuffer(gp.ibuf.get(), prim.indices.data());
                gp.indexCount = static_cast<std::uint32_t>(prim.indices.size());
            }
            gpuMesh.primitives.push_back(std::move(gp));
        }
        gpu->meshes.push_back(std::move(gpuMesh));
    }

    // Upload decoded RGBA8 textures.
    gpu->textures.resize(decoded.images.size());
    const bool allowMips = (rhi->backend() != QRhi::Null);
    for (std::size_t i = 0; i < decoded.images.size(); ++i) {
        const DecodedImage3d& img = decoded.images[i];
        if (!img.valid || img.image.isNull()) {
            continue;
        }
        const bool useMips = allowMips && img.image.width() > 1 && img.image.height() > 1;
        QRhiTexture::Flags flags{};
        if (useMips) {
            flags = QRhiTexture::MipMapped | QRhiTexture::UsedWithGenerateMips;
        }
        std::unique_ptr<QRhiTexture> tex(rhi->newTexture(QRhiTexture::RGBA8, img.image.size(), 1, flags));
        if (!tex || !tex->create()) {
            continue;
        }
        updates->uploadTexture(tex.get(), img.image);
        if (useMips) {
            updates->generateMips(tex.get());
        }
        gpu->textures[i].texture = std::move(tex);
        gpu->textures[i].hasMips = useMips;
    }

    // Allocate one dynamic joint palette UBO per skin.
    gpu->skinUbufs.reserve(model.skins.size());
    for (std::size_t s = 0; s < model.skins.size(); ++s) {
        std::unique_ptr<QRhiBuffer> sbuf(
            rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(SkinUniforms)));
        if (!sbuf || !sbuf->create()) {
            return false;
        }
        gpu->skinUbufs.push_back(std::move(sbuf));
    }

    if (m_gpuModel && retire && m_lastUseFrame > 0) {
        // RetireQueue::retire requires type-erased std::shared_ptr<void> so replaced GPU models
        // outlive in-flight command buffers.
        std::shared_ptr<GpuModel> retiredModel(std::move(m_gpuModel));
        retire->retire(std::move(retiredModel), m_lastUseFrame);
    }
    m_gpuModel = std::move(gpu);
    m_cachedKey.reset();
    return true;
}

QRhiSampler* Model3dRenderer::samplerFor(QRhi* rhi, const Model3dSampler& sampler, bool mipMapped) {
    const SamplerKey key{
        sampler.wrapS,
        sampler.wrapT,
        sampler.magFilter,
        sampler.minFilter,
        mipMapped,
    };
    if (auto it = m_gpuModel->samplers.find(key); it != m_gpuModel->samplers.end()) {
        return it->second.get();
    }
    std::unique_ptr<QRhiSampler> s(rhi->newSampler(
        toRhiMagFilter(sampler.magFilter),
        toRhiMinFilter(sampler.minFilter),
        toRhiMipFilter(sampler.minFilter, mipMapped),
        toRhiAddressMode(sampler.wrapS),
        toRhiAddressMode(sampler.wrapT)));
    if (!s || !s->create()) {
        return m_fallbackSampler.get();
    }
    QRhiSampler* rawPtr = s.get();
    m_gpuModel->samplers.emplace(key, std::move(s));
    return rawPtr;
}

QRhiShaderResourceBindings* Model3dRenderer::srbFor(QRhi* rhi,
                                                    const LoadedModel3d& model,
                                                    int materialIndex,
                                                    int skinIndex) {
    const SrbKey key{materialIndex, skinIndex};
    if (auto it = m_gpuModel->srbs.find(key); it != m_gpuModel->srbs.end()) {
        return it->second.get();
    }

    const Model3dMaterial defaultMat{};
    const Model3dMaterial& mat =
        (materialIndex >= 0 && static_cast<std::size_t>(materialIndex) < model.materials.size())
            ? model.materials[static_cast<std::size_t>(materialIndex)]
            : defaultMat;

    auto resolveTex = [&](const Model3dTextureRef& ref, QRhiTexture* fallback)
        -> std::pair<QRhiTexture*, QRhiSampler*> {
        if (ref.imageIndex >= 0 &&
            static_cast<std::size_t>(ref.imageIndex) < m_gpuModel->textures.size()) {
            const GpuTextureEntry& entry = m_gpuModel->textures[static_cast<std::size_t>(ref.imageIndex)];
            if (entry.texture) {
                return {entry.texture.get(), samplerFor(rhi, ref.sampler, entry.hasMips)};
            }
        }
        return {fallback, m_fallbackSampler.get()};
    };

    const auto [baseTex, baseSamp] = resolveTex(mat.baseColorTex, m_fallbackWhiteTex.get());
    const auto [mrTex, mrSamp] = resolveTex(mat.metallicRoughnessTex, m_fallbackWhiteTex.get());
    const auto [normTex, normSamp] = resolveTex(mat.normalTex, m_fallbackNormalTex.get());
    const auto [occTex, occSamp] = resolveTex(mat.occlusionTex, m_fallbackWhiteTex.get());
    const auto [emiTex, emiSamp] = resolveTex(mat.emissiveTex, m_fallbackWhiteTex.get());

    QRhiBuffer* skinBuf = m_identitySkinUbuf.get();
    if (skinIndex >= 0 && static_cast<std::size_t>(skinIndex) < m_gpuModel->skinUbufs.size()) {
        skinBuf = m_gpuModel->skinUbufs[static_cast<std::size_t>(skinIndex)].get();
    }

    const auto vfStages = QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage;
    std::unique_ptr<QRhiShaderResourceBindings> srb(rhi->newShaderResourceBindings());
    srb->setBindings({
        QRhiShaderResourceBinding::uniformBuffer(0, vfStages, m_sceneUbuf.get()),
        QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
            1, vfStages, m_drawUbuf.get(), sizeof(DrawUniforms)),
        QRhiShaderResourceBinding::uniformBuffer(
            2, QRhiShaderResourceBinding::VertexStage, skinBuf),
        QRhiShaderResourceBinding::sampledTexture(3, QRhiShaderResourceBinding::FragmentStage, baseTex, baseSamp),
        QRhiShaderResourceBinding::sampledTexture(4, QRhiShaderResourceBinding::FragmentStage, mrTex, mrSamp),
        QRhiShaderResourceBinding::sampledTexture(5, QRhiShaderResourceBinding::FragmentStage, normTex, normSamp),
        QRhiShaderResourceBinding::sampledTexture(6, QRhiShaderResourceBinding::FragmentStage, occTex, occSamp),
        QRhiShaderResourceBinding::sampledTexture(7, QRhiShaderResourceBinding::FragmentStage, emiTex, emiSamp),
    });
    if (!srb->create()) {
        return nullptr;
    }
    QRhiShaderResourceBindings* srbPtr = srb.get();
    m_gpuModel->srbs.emplace(key, std::move(srb));
    return srbPtr;
}

QRhiGraphicsPipeline* Model3dRenderer::pipelineFor(QRhi* rhi, const PipelineKey& key) {
    if (auto it = m_pipelines.find(key); it != m_pipelines.end()) {
        return it->second.get();
    }

    const QShader* frag = &m_beautyFragShader;
    switch (key.pass) {
    case Model3dRenderPass::Beauty:
        frag = &m_beautyFragShader;
        break;
    case Model3dRenderPass::Clay:
        frag = &m_clayFragShader;
        break;
    case Model3dRenderPass::Depth:
        frag = &m_depthFragShader;
        break;
    case Model3dRenderPass::Normal:
        frag = &m_normalFragShader;
        break;
    }

    std::unique_ptr<QRhiGraphicsPipeline> pipe(rhi->newGraphicsPipeline());
    pipe->setShaderStages({
        {QRhiShaderStage::Vertex, m_vertShader},
        {QRhiShaderStage::Fragment, *frag},
    });

    QRhiVertexInputLayout inputLayout;
    inputLayout.setBindings({{sizeof(GpuVertex3d)}});
    inputLayout.setAttributes({
        {0, 0, QRhiVertexInputAttribute::Float3, static_cast<quint32>(offsetof(GpuVertex3d, pos))},
        {0, 1, QRhiVertexInputAttribute::Float3, static_cast<quint32>(offsetof(GpuVertex3d, normal))},
        {0, 2, QRhiVertexInputAttribute::Float4, static_cast<quint32>(offsetof(GpuVertex3d, tangent))},
        {0, 3, QRhiVertexInputAttribute::Float2, static_cast<quint32>(offsetof(GpuVertex3d, uv))},
        {0, 4, QRhiVertexInputAttribute::Float4, static_cast<quint32>(offsetof(GpuVertex3d, color))},
        {0, 5, QRhiVertexInputAttribute::Float4, static_cast<quint32>(offsetof(GpuVertex3d, joints))},
        {0, 6, QRhiVertexInputAttribute::Float4, static_cast<quint32>(offsetof(GpuVertex3d, weights))},
    });
    pipe->setVertexInputLayout(inputLayout);
    pipe->setTopology(QRhiGraphicsPipeline::Triangles);
    pipe->setFrontFace(QRhiGraphicsPipeline::CCW);
    pipe->setCullMode(key.doubleSided ? QRhiGraphicsPipeline::None : QRhiGraphicsPipeline::Back);
    pipe->setDepthTest(true);
    pipe->setDepthWrite(!key.blend);
    pipe->setDepthOp(QRhiGraphicsPipeline::LessOrEqual);
    pipe->setSampleCount(m_target->sampleCount);

    QRhiGraphicsPipeline::TargetBlend targetBlend;
    if (key.blend) {
        targetBlend.enable = true;
        targetBlend.srcColor = QRhiGraphicsPipeline::One;
        targetBlend.dstColor = QRhiGraphicsPipeline::OneMinusSrcAlpha;
        targetBlend.srcAlpha = QRhiGraphicsPipeline::One;
        targetBlend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    } else {
        targetBlend.enable = false;
    }
    pipe->setTargetBlends({targetBlend});
    pipe->setShaderResourceBindings(m_layoutSrb.get());
    pipe->setRenderPassDescriptor(m_target->rpDesc.get());

    if (!pipe->create()) {
        return nullptr;
    }
    QRhiGraphicsPipeline* pipePtr = pipe.get();
    m_pipelines.emplace(key, std::move(pipe));
    return pipePtr;
}

QRhiTexture* Model3dRenderer::render(QRhi* rhi,
                                     QRhiCommandBuffer* cb,
                                     RetireQueue* retire,
                                     const Model3dRenderRequest& request) {
    if (!rhi || !cb || !request.decoded || !request.decoded->model || !request.pose) {
        return nullptr;
    }
    if (!request.targetSize.isValid() || request.targetSize.width() <= 0 || request.targetSize.height() <= 0) {
        return nullptr;
    }

    if (m_rhi && m_rhi != rhi) {
        reset(nullptr);
    }
    m_rhi = rhi;

    const LoadedModel3d& model = *request.decoded->model;
    const bool hasMatchingAnimation = [&]() {
        if (model.animations.empty()) {
            return false;
        }
        if (request.animationClipName.empty()) {
            return true;
        }
        return std::ranges::any_of(model.animations, [&](const Model3dAnimation& anim) {
            return anim.name == request.animationClipName;
        });
    }();
    const double effectivePoseTime = hasMatchingAnimation ? request.poseTimeSec : 0.0;

    const FrameCacheKey key{
        request.decoded->generation,
        effectivePoseTime,
        hasMatchingAnimation ? request.animationClipName : std::string{},
        request.animationLoop,
        request.animationSpeed,
        request.camera,
        request.lighting,
        request.lightIntensity,
        request.backgroundTransparent,
        request.backgroundColor,
        request.pass,
        request.targetSize,
    };

    if (m_target && m_gpuModel && m_gpuModel->generation == request.decoded->generation &&
        m_cachedKey.has_value() && *m_cachedKey == key) {
        m_lastUseFrame = request.frameNumber;
        ++m_cacheHitCount;
        return m_target->colorTex.get();
    }

    if (!ensureTarget(rhi, request.targetSize, retire)) {
        return nullptr;
    }

    QRhiResourceUpdateBatch* passUpdates = rhi->nextResourceUpdateBatch();
    if (!passUpdates) {
        return nullptr;
    }

    if (!ensureStaticResources(rhi, passUpdates)) {
        passUpdates->release();
        return nullptr;
    }

    if (!ensureUploadedModel(rhi, *request.decoded, passUpdates, retire)) {
        passUpdates->release();
        return nullptr;
    }

    // Resolve camera matrices.
    const double aspect = static_cast<double>(request.targetSize.width()) /
                          static_cast<double>(request.targetSize.height());
    CameraMatrices3d camMats;
    switch (request.camera.mode) {
    case schema::ClipModel3DCameraMode::Free:
        camMats = computeFreeCameraMatrices(request.camera, model.bounds, aspect);
        break;
    case schema::ClipModel3DCameraMode::Scene:
        camMats = computeSceneCameraMatrices(model, *request.pose, request.camera.sceneCameraName, model.bounds, aspect);
        if (!camMats.valid) {
            camMats = computeOrbitCameraMatrices(request.camera, model.bounds, aspect);
        }
        break;
    case schema::ClipModel3DCameraMode::Orbit:
    default:
        camMats = computeOrbitCameraMatrices(request.camera, model.bounds, aspect);
        break;
    }

    DepthRange3d depthRange = computeDepthRange(camMats.view, model.bounds);
    Mat4 projection = camMats.projection;
    if (request.pass == Model3dRenderPass::Depth && depthRange.valid) {
        projection = overrideDepthClipPlanes(projection, camMats.perspective, depthRange.nearDepth, depthRange.farDepth);
    }

    // Premultiply QRhi clipSpaceCorrMatrix() * projection * view.
    Mat4 corrMat{};
    const QMatrix4x4 corrQ = rhi->clipSpaceCorrMatrix();
    std::memcpy(corrMat.data(), corrQ.constData(), sizeof(corrMat));
    const Mat4 corrProj = mulMat4(corrMat, projection);
    const Mat4 viewProj = mulMat4(corrProj, camMats.view);

    SceneUniforms sceneU{};
    std::memcpy(sceneU.viewProj, viewProj.data(), sizeof(viewProj));
    std::memcpy(sceneU.viewMat, camMats.view.data(), sizeof(camMats.view));
    sceneU.cameraPos[0] = camMats.eye[0];
    sceneU.cameraPos[1] = camMats.eye[1];
    sceneU.cameraPos[2] = camMats.eye[2];
    sceneU.cameraPos[3] = rhi->isYUpInFramebuffer() ? 1.0f : -1.0f;
    sceneU.depthParams[0] = depthRange.valid ? depthRange.nearDepth : camMats.nearPlane;
    sceneU.depthParams[1] = depthRange.valid ? depthRange.farDepth : camMats.farPlane;
    sceneU.depthParams[2] = camMats.perspective ? 1.0f : 0.0f;
    sceneU.depthParams[3] = 0.0f;
    fillLightRig(sceneU, request.lighting, request.lightIntensity, camMats.eye, camMats.target);
    passUpdates->updateDynamicBuffer(m_sceneUbuf.get(), 0, sizeof(sceneU), &sceneU);

    // Update skin UBOs from evaluated pose.
    const std::size_t skinCount = std::min(m_gpuModel->skinUbufs.size(), request.pose->skinJointMatrices.size());
    for (std::size_t s = 0; s < skinCount; ++s) {
        SkinUniforms skinU{};
        const Mat4 id = identityMat4();
        const auto& joints = request.pose->skinJointMatrices[s];
        const std::size_t count = std::min(joints.size(), kMaxSkinJoints);
        for (std::size_t j = 0; j < count; ++j) {
            std::memcpy(skinU.jointMatrices[j], joints[j].data(), sizeof(Mat4));
        }
        for (std::size_t j = count; j < kMaxSkinJoints; ++j) {
            std::memcpy(skinU.jointMatrices[j], id.data(), sizeof(Mat4));
        }
        passUpdates->updateDynamicBuffer(m_gpuModel->skinUbufs[s].get(), 0, sizeof(skinU), &skinU);
    }

    // Collect draw calls across all mesh nodes.
    struct DrawItem {
        const GpuPrimitive* prim = nullptr;
        int skinIndex = -1;
        bool doubleSided = false;
        bool blend = false;
        float viewDepth = 0.0f;
        DrawUniforms uniforms{};
    };
    std::vector<DrawItem> opaqueDraws;
    std::vector<DrawItem> blendDraws;

    const Model3dMaterial defaultMat{};
    const std::size_t nodeCount = std::min(model.nodes.size(), request.pose->worldMatrices.size());
    for (std::size_t n = 0; n < nodeCount; ++n) {
        const Model3dNode& node = model.nodes[n];
        if (node.mesh < 0 || static_cast<std::size_t>(node.mesh) >= m_gpuModel->meshes.size()) {
            continue;
        }
        const Mat4& worldMat = request.pose->worldMatrices[n];
        const Mat4 normalMat = computeNormalMat4(worldMat);
        const GpuMesh& gpuMesh = m_gpuModel->meshes[static_cast<std::size_t>(node.mesh)];

        for (const GpuPrimitive& gp : gpuMesh.primitives) {
            if (!gp.vbuf || !gp.ibuf || gp.indexCount == 0u) {
                continue;
            }
            const Model3dMaterial& mat =
                (gp.materialIndex >= 0 && static_cast<std::size_t>(gp.materialIndex) < model.materials.size())
                    ? model.materials[static_cast<std::size_t>(gp.materialIndex)]
                    : defaultMat;

            const bool useSkin = gp.hasSkinning &&
                                 node.skin >= 0 &&
                                 static_cast<std::size_t>(node.skin) < m_gpuModel->skinUbufs.size();
            const bool isBlend = (request.pass == Model3dRenderPass::Beauty) &&
                                 (mat.alphaMode == Model3dAlphaMode::Blend);

            DrawItem item;
            item.prim = &gp;
            item.skinIndex = useSkin ? node.skin : -1;
            item.doubleSided = mat.doubleSided;
            item.blend = isBlend;
            item.viewDepth = viewDepthOfPoint(camMats.view, useSkin ? identityMat4() : worldMat, gp.localCenter);

            DrawUniforms& du = item.uniforms;
            std::memcpy(du.modelMat, worldMat.data(), sizeof(worldMat));
            std::memcpy(du.normalMat, normalMat.data(), sizeof(normalMat));
            for (int k = 0; k < 4; ++k) {
                du.baseColorFactor[k] = mat.baseColorFactor[k];
            }
            du.pbrFactors[0] = mat.metallicFactor;
            du.pbrFactors[1] = mat.roughnessFactor;
            du.pbrFactors[2] = mat.normalScale;
            du.pbrFactors[3] = mat.occlusionStrength;
            du.emissiveFactor[0] = mat.emissiveFactor[0] * mat.emissiveStrength;
            du.emissiveFactor[1] = mat.emissiveFactor[1] * mat.emissiveStrength;
            du.emissiveFactor[2] = mat.emissiveFactor[2] * mat.emissiveStrength;
            du.emissiveFactor[3] = mat.alphaCutoff;

            du.flags0[0] = (mat.alphaMode == Model3dAlphaMode::Mask)
                               ? 1.0f
                               : ((mat.alphaMode == Model3dAlphaMode::Blend) ? 2.0f : 0.0f);
            du.flags0[1] = mat.unlit ? 1.0f : 0.0f;
            du.flags0[2] = gp.hasTangents ? 1.0f : 0.0f;
            du.flags0[3] = useSkin ? 1.0f : 0.0f;

            auto hasValidTex = [&](const Model3dTextureRef& ref) -> float {
                return (ref.imageIndex >= 0 &&
                        static_cast<std::size_t>(ref.imageIndex) < m_gpuModel->textures.size() &&
                        m_gpuModel->textures[static_cast<std::size_t>(ref.imageIndex)].texture != nullptr)
                           ? 1.0f
                           : 0.0f;
            };
            du.flags1[0] = hasValidTex(mat.baseColorTex);
            du.flags1[1] = hasValidTex(mat.metallicRoughnessTex);
            du.flags1[2] = hasValidTex(mat.normalTex);
            du.flags1[3] = hasValidTex(mat.occlusionTex);
            du.flags2[0] = hasValidTex(mat.emissiveTex);
            du.flags2[1] = mat.doubleSided ? 1.0f : 0.0f;
            du.flags2[2] = gp.hasVertexColors ? 1.0f : 0.0f;
            du.flags2[3] = 0.0f;

            writeUvTransform(mat.baseColorTex, du.uvRow0[0], du.uvRow1[0]);
            writeUvTransform(mat.metallicRoughnessTex, du.uvRow0[1], du.uvRow1[1]);
            writeUvTransform(mat.normalTex, du.uvRow0[2], du.uvRow1[2]);
            writeUvTransform(mat.occlusionTex, du.uvRow0[3], du.uvRow1[3]);
            writeUvTransform(mat.emissiveTex, du.uvRow0[4], du.uvRow1[4]);

            if (isBlend) {
                blendDraws.push_back(std::move(item));
            } else {
                opaqueDraws.push_back(std::move(item));
            }
        }
    }

    // Opaque front-to-back (early-Z friendly), BLEND back-to-front (painter's order).
    std::stable_sort(opaqueDraws.begin(), opaqueDraws.end(), [](const DrawItem& a, const DrawItem& b) {
        return a.viewDepth < b.viewDepth;
    });
    std::stable_sort(blendDraws.begin(), blendDraws.end(), [](const DrawItem& a, const DrawItem& b) {
        return a.viewDepth > b.viewDepth;
    });

    const std::size_t totalDraws = opaqueDraws.size() + blendDraws.size();
    if (totalDraws > 0u && !ensureDrawBufferCapacity(rhi, totalDraws, retire)) {
        passUpdates->release();
        return nullptr;
    }

    // Upload all draw uniform blocks into strided dynamic UBO slots.
    std::size_t slot = 0u;
    auto uploadList = [&](const std::vector<DrawItem>& list) {
        for (const DrawItem& item : list) {
            const quint32 offset = static_cast<quint32>(slot * m_drawUbufSlotStride);
            passUpdates->updateDynamicBuffer(m_drawUbuf.get(), offset, sizeof(DrawUniforms), &item.uniforms);
            ++slot;
        }
    };
    uploadList(opaqueDraws);
    uploadList(blendDraws);

    // Prepare pipelines and SRBs before opening the render pass.
    struct PreparedDraw {
        const GpuPrimitive* prim = nullptr;
        QRhiGraphicsPipeline* pipeline = nullptr;
        QRhiShaderResourceBindings* srb = nullptr;
        quint32 dynamicOffset = 0u;
    };
    std::vector<PreparedDraw> prepared;
    prepared.reserve(totalDraws);
    slot = 0u;
    auto prepareList = [&](const std::vector<DrawItem>& list) {
        for (const DrawItem& item : list) {
            const quint32 offset = static_cast<quint32>(slot * m_drawUbufSlotStride);
            ++slot;
            QRhiGraphicsPipeline* pipe = pipelineFor(rhi, {request.pass, item.doubleSided, item.blend});
            QRhiShaderResourceBindings* srb = srbFor(rhi, model, item.prim->materialIndex, item.skinIndex);
            if (!pipe || !srb) {
                continue;
            }
            prepared.push_back({item.prim, pipe, srb, offset});
        }
    };
    prepareList(opaqueDraws);
    prepareList(blendDraws);

    // Record the offscreen 3D render pass.
    const QColor clearColor = clearColorForPass(
        request.pass, request.backgroundTransparent, request.backgroundColor);
    cb->beginPass(m_target->rt.get(), clearColor, {1.0f, 0}, passUpdates);
    const QRhiViewport viewport(
        0.0f, 0.0f,
        static_cast<float>(m_target->size.width()),
        static_cast<float>(m_target->size.height()));

    QRhiGraphicsPipeline* activePipe = nullptr;
    for (const PreparedDraw& draw : prepared) {
        if (draw.pipeline != activePipe) {
            cb->setGraphicsPipeline(draw.pipeline);
            // QRhi Vulkan requires setViewport() after a graphics pipeline is bound.
            cb->setViewport(viewport);
            activePipe = draw.pipeline;
        }
        const QRhiCommandBuffer::DynamicOffset dynOff(1, draw.dynamicOffset);
        cb->setShaderResources(draw.srb, 1, &dynOff);
        const QRhiCommandBuffer::VertexInput vin(draw.prim->vbuf.get(), 0);
        cb->setVertexInput(0, 1, &vin, draw.prim->ibuf.get(), 0, QRhiCommandBuffer::IndexUInt32);
        cb->drawIndexed(draw.prim->indexCount);
    }
    cb->endPass();

    m_cachedKey = key;
    m_lastUseFrame = request.frameNumber;
    ++m_renderCount;
    return m_target->colorTex.get();
}

}  // namespace nt::render3d
