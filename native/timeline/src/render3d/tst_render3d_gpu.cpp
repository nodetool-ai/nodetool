#include "model/TimelineJson.h"
#include "preview/LayerSource.h"
#include "preview/RetireQueue.h"
#include "preview/SceneEval.h"
#include "preview/layers/LayerRegistry.h"
#include "render3d/CameraMath.h"
#include "render3d/Model3dCache.h"
#include "render3d/Model3dLayerStyle.h"
#include "render3d/Model3dRenderer.h"
#include "render3d/Model3dSource.h"
#include "render3d/PoseEvaluator.h"
#include "render3d/Render3dRegistrations.h"

#include <rhi/qrhi.h>
#include <QBuffer>
#include <QColor>
#include <QFile>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTemporaryDir>
#include <QtTest>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

using namespace nt;
using namespace nt::render3d;

namespace {

void appendU32LE(std::vector<std::uint8_t>& dst, std::uint32_t v) {
    dst.push_back(static_cast<std::uint8_t>(v & 0xffu));
    dst.push_back(static_cast<std::uint8_t>((v >> 8u) & 0xffu));
    dst.push_back(static_cast<std::uint8_t>((v >> 16u) & 0xffu));
    dst.push_back(static_cast<std::uint8_t>((v >> 24u) & 0xffu));
}

template <typename T>
std::size_t appendBytes(std::vector<std::uint8_t>& bin, const std::vector<T>& items) {
    while ((bin.size() & 3u) != 0u) {
        bin.push_back(0u);
    }
    const std::size_t offset = bin.size();
    const std::size_t byteLen = items.size() * sizeof(T);
    bin.resize(offset + byteLen);
    if (byteLen > 0u) {
        std::memcpy(bin.data() + offset, items.data(), byteLen);
    }
    return offset;
}

std::vector<std::uint8_t> packGlb(const QJsonObject& json, const std::vector<std::uint8_t>& bin) {
    const QByteArray jsonBytes = QJsonDocument(json).toJson(QJsonDocument::Compact);
    const std::size_t jsonPad = (4u - (static_cast<std::size_t>(jsonBytes.size()) % 4u)) % 4u;
    const std::size_t binPad = (4u - (bin.size() % 4u)) % 4u;
    const std::size_t jsonChunkLen = static_cast<std::size_t>(jsonBytes.size()) + jsonPad;
    const std::size_t binChunkLen = bin.size() + binPad;
    const std::size_t total = 12u + 8u + jsonChunkLen + (bin.empty() ? 0u : (8u + binChunkLen));

    std::vector<std::uint8_t> glb;
    glb.reserve(total);
    appendU32LE(glb, 0x46546c67u);  // "glTF"
    appendU32LE(glb, 2u);
    appendU32LE(glb, static_cast<std::uint32_t>(total));

    appendU32LE(glb, static_cast<std::uint32_t>(jsonChunkLen));
    appendU32LE(glb, 0x4e4f534au);  // "JSON"
    glb.insert(glb.end(), jsonBytes.begin(), jsonBytes.end());
    glb.insert(glb.end(), jsonPad, 0x20u);

    if (!bin.empty()) {
        appendU32LE(glb, static_cast<std::uint32_t>(binChunkLen));
        appendU32LE(glb, 0x004e4942u);  // "BIN\0"
        glb.insert(glb.end(), bin.begin(), bin.end());
        glb.insert(glb.end(), binPad, 0x00u);
    }
    return glb;
}

std::vector<std::uint8_t> encodePng(const QImage& image) {
    QByteArray ba;
    QBuffer buf(&ba);
    buf.open(QIODevice::WriteOnly);
    image.save(&buf, "PNG");
    return std::vector<std::uint8_t>(
        reinterpret_cast<const std::uint8_t*>(ba.constData()),
        reinterpret_cast<const std::uint8_t*>(ba.constData()) + ba.size());
}

// Build a unit cube [-0.5, 0.5]^3 with normals, UVs, and an embedded 8x8 solid green PNG texture.
std::vector<std::uint8_t> buildTexturedCubeGlb(QColor texColor = QColor(40, 220, 60, 255)) {
    struct Face {
        std::array<float, 3> n;
        std::array<std::array<float, 3>, 4> p;
    };
    const std::array<Face, 6> faces = {{
        {{0, 0, 1}, {{{-0.5f, -0.5f, 0.5f}, {0.5f, -0.5f, 0.5f}, {0.5f, 0.5f, 0.5f}, {-0.5f, 0.5f, 0.5f}}}},
        {{0, 0, -1}, {{{0.5f, -0.5f, -0.5f}, {-0.5f, -0.5f, -0.5f}, {-0.5f, 0.5f, -0.5f}, {0.5f, 0.5f, -0.5f}}}},
        {{1, 0, 0}, {{{0.5f, -0.5f, 0.5f}, {0.5f, -0.5f, -0.5f}, {0.5f, 0.5f, -0.5f}, {0.5f, 0.5f, 0.5f}}}},
        {{-1, 0, 0}, {{{-0.5f, -0.5f, -0.5f}, {-0.5f, -0.5f, 0.5f}, {-0.5f, 0.5f, 0.5f}, {-0.5f, 0.5f, -0.5f}}}},
        {{0, 1, 0}, {{{-0.5f, 0.5f, 0.5f}, {0.5f, 0.5f, 0.5f}, {0.5f, 0.5f, -0.5f}, {-0.5f, 0.5f, -0.5f}}}},
        {{0, -1, 0}, {{{-0.5f, -0.5f, -0.5f}, {0.5f, -0.5f, -0.5f}, {0.5f, -0.5f, 0.5f}, {-0.5f, -0.5f, 0.5f}}}},
    }};

    std::vector<float> positions;
    std::vector<float> normals;
    std::vector<float> uvs;
    std::vector<std::uint16_t> indices;

    for (std::uint16_t f = 0; f < 6; ++f) {
        const std::uint16_t base = static_cast<std::uint16_t>(f * 4u);
        for (int v = 0; v < 4; ++v) {
            positions.insert(positions.end(), faces[f].p[v].begin(), faces[f].p[v].end());
            normals.insert(normals.end(), faces[f].n.begin(), faces[f].n.end());
        }
        uvs.insert(uvs.end(), {0.0f, 1.0f, 1.0f, 1.0f, 1.0f, 0.0f, 0.0f, 0.0f});
        indices.insert(indices.end(), {
            base, static_cast<std::uint16_t>(base + 1u), static_cast<std::uint16_t>(base + 2u),
            base, static_cast<std::uint16_t>(base + 2u), static_cast<std::uint16_t>(base + 3u),
        });
    }

    QImage tex(8, 8, QImage::Format_RGBA8888);
    tex.fill(texColor);
    const auto png = encodePng(tex);

    std::vector<std::uint8_t> bin;
    const std::size_t posOff = appendBytes(bin, positions);
    const std::size_t normOff = appendBytes(bin, normals);
    const std::size_t uvOff = appendBytes(bin, uvs);
    const std::size_t idxOff = appendBytes(bin, indices);
    const std::size_t imgOff = appendBytes(bin, png);

    const QJsonObject json{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"scene", 0},
        {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0}}}}},
        {"nodes", QJsonArray{QJsonObject{{"mesh", 0}, {"name", "Cube"}}}},
        {"meshes", QJsonArray{QJsonObject{
            {"name", "CubeMesh"},
            {"primitives", QJsonArray{QJsonObject{
                {"attributes", QJsonObject{{"POSITION", 0}, {"NORMAL", 1}, {"TEXCOORD_0", 2}}},
                {"indices", 3},
                {"material", 0},
            }}},
        }}},
        {"materials", QJsonArray{QJsonObject{
            {"name", "GreenPbr"},
            {"pbrMetallicRoughness", QJsonObject{
                {"baseColorFactor", QJsonArray{1.0, 1.0, 1.0, 1.0}},
                {"baseColorTexture", QJsonObject{{"index", 0}}},
                {"metallicFactor", 0.0},
                {"roughnessFactor", 0.8},
            }},
        }}},
        {"textures", QJsonArray{QJsonObject{{"source", 0}}}},
        {"images", QJsonArray{QJsonObject{{"bufferView", 4}, {"mimeType", "image/png"}}}},
        {"accessors", QJsonArray{
            QJsonObject{{"bufferView", 0}, {"componentType", 5126}, {"count", 24}, {"type", "VEC3"},
                        {"min", QJsonArray{-0.5, -0.5, -0.5}}, {"max", QJsonArray{0.5, 0.5, 0.5}}},
            QJsonObject{{"bufferView", 1}, {"componentType", 5126}, {"count", 24}, {"type", "VEC3"}},
            QJsonObject{{"bufferView", 2}, {"componentType", 5126}, {"count", 24}, {"type", "VEC2"}},
            QJsonObject{{"bufferView", 3}, {"componentType", 5123}, {"count", 36}, {"type", "SCALAR"}},
        }},
        {"bufferViews", QJsonArray{
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(posOff)}, {"byteLength", static_cast<qint64>(positions.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(normOff)}, {"byteLength", static_cast<qint64>(normals.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(uvOff)}, {"byteLength", static_cast<qint64>(uvs.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(idxOff)}, {"byteLength", static_cast<qint64>(indices.size() * sizeof(std::uint16_t))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(imgOff)}, {"byteLength", static_cast<qint64>(png.size())}},
        }},
        {"buffers", QJsonArray{QJsonObject{{"byteLength", static_cast<qint64>(bin.size())}}}},
    };
    return packGlb(json, bin);
}

// Build a front-facing quad [-1, 1] x [-1, 1] at z=0 with optional KHR_materials_unlit and alpha mode/texture.
std::vector<std::uint8_t> buildQuadGlb(bool unlit,
                                       const QString& alphaMode,
                                       std::array<double, 4> baseColor,
                                       const QImage* optionalTex = nullptr,
                                       double alphaCutoff = 0.5) {
    const std::vector<float> pos = {
        -1.0f, -1.0f, 0.0f,
         1.0f, -1.0f, 0.0f,
         1.0f,  1.0f, 0.0f,
        -1.0f,  1.0f, 0.0f,
    };
    const std::vector<float> norm = {
        0.0f, 0.0f, 1.0f,
        0.0f, 0.0f, 1.0f,
        0.0f, 0.0f, 1.0f,
        0.0f, 0.0f, 1.0f,
    };
    const std::vector<float> uv = {
        0.0f, 1.0f,
        1.0f, 1.0f,
        1.0f, 0.0f,
        0.0f, 0.0f,
    };
    const std::vector<std::uint16_t> idx = {0, 1, 2, 0, 2, 3};

    std::vector<std::uint8_t> bin;
    const std::size_t posOff = appendBytes(bin, pos);
    const std::size_t normOff = appendBytes(bin, norm);
    const std::size_t uvOff = appendBytes(bin, uv);
    const std::size_t idxOff = appendBytes(bin, idx);

    QJsonArray bufferViews{
        QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(posOff)}, {"byteLength", static_cast<qint64>(pos.size() * sizeof(float))}},
        QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(normOff)}, {"byteLength", static_cast<qint64>(norm.size() * sizeof(float))}},
        QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(uvOff)}, {"byteLength", static_cast<qint64>(uv.size() * sizeof(float))}},
        QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(idxOff)}, {"byteLength", static_cast<qint64>(idx.size() * sizeof(std::uint16_t))}},
    };

    QJsonObject pbr{
        {"baseColorFactor", QJsonArray{baseColor[0], baseColor[1], baseColor[2], baseColor[3]}},
        {"metallicFactor", 0.0},
        {"roughnessFactor", 1.0},
    };
    QJsonObject mat{
        {"name", "QuadMat"},
        {"alphaMode", alphaMode},
        {"alphaCutoff", alphaCutoff},
        {"doubleSided", true},
    };
    if (unlit) {
        mat.insert("extensions", QJsonObject{{"KHR_materials_unlit", QJsonObject{}}});
    }

    QJsonObject json{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"scene", 0},
        {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0}}}}},
        {"nodes", QJsonArray{QJsonObject{{"mesh", 0}}}},
        {"meshes", QJsonArray{QJsonObject{
            {"primitives", QJsonArray{QJsonObject{
                {"attributes", QJsonObject{{"POSITION", 0}, {"NORMAL", 1}, {"TEXCOORD_0", 2}}},
                {"indices", 3},
                {"material", 0},
            }}},
        }}},
        {"accessors", QJsonArray{
            QJsonObject{{"bufferView", 0}, {"componentType", 5126}, {"count", 4}, {"type", "VEC3"},
                        {"min", QJsonArray{-1.0, -1.0, 0.0}}, {"max", QJsonArray{1.0, 1.0, 0.0}}},
            QJsonObject{{"bufferView", 1}, {"componentType", 5126}, {"count", 4}, {"type", "VEC3"}},
            QJsonObject{{"bufferView", 2}, {"componentType", 5126}, {"count", 4}, {"type", "VEC2"}},
            QJsonObject{{"bufferView", 3}, {"componentType", 5123}, {"count", 6}, {"type", "SCALAR"}},
        }},
    };
    if (optionalTex) {
        const auto png = encodePng(*optionalTex);
        const std::size_t imgOff = appendBytes(bin, png);
        bufferViews.append(QJsonObject{
            {"buffer", 0},
            {"byteOffset", static_cast<qint64>(imgOff)},
            {"byteLength", static_cast<qint64>(png.size())},
        });
        pbr.insert("baseColorTexture", QJsonObject{{"index", 0}});
        json.insert("textures", QJsonArray{QJsonObject{{"source", 0}}});
        json.insert("images", QJsonArray{QJsonObject{{"bufferView", 4}, {"mimeType", "image/png"}}});
    }
    mat.insert("pbrMetallicRoughness", pbr);
    json.insert("materials", QJsonArray{mat});
    json.insert("bufferViews", bufferViews);
    json.insert("buffers", QJsonArray{QJsonObject{{"byteLength", static_cast<qint64>(bin.size())}}});
    if (unlit) {
        json.insert("extensionsUsed", QJsonArray{"KHR_materials_unlit"});
    }
    return packGlb(json, bin);
}

// Build two overlapping unlit quads: opaque blue back quad (z = -0.3) and 50% alpha red front quad (z = +0.3).
std::vector<std::uint8_t> buildBlendOverlapGlb() {
    const std::vector<float> backPos = {-1, -1, -0.3f, 1, -1, -0.3f, 1, 1, -0.3f, -1, 1, -0.3f};
    const std::vector<float> frontPos = {-1, -1, 0.3f, 1, -1, 0.3f, 1, 1, 0.3f, -1, 1, 0.3f};
    const std::vector<float> norm = {0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1};
    const std::vector<std::uint16_t> idx = {0, 1, 2, 0, 2, 3};

    std::vector<std::uint8_t> bin;
    const std::size_t backOff = appendBytes(bin, backPos);
    const std::size_t frontOff = appendBytes(bin, frontPos);
    const std::size_t normOff = appendBytes(bin, norm);
    const std::size_t idxOff = appendBytes(bin, idx);

    const QJsonObject json{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"extensionsUsed", QJsonArray{"KHR_materials_unlit"}},
        {"scene", 0},
        {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0, 1}}}}},
        {"nodes", QJsonArray{
            QJsonObject{{"mesh", 0}, {"name", "FrontBlend"}},
            QJsonObject{{"mesh", 1}, {"name", "BackOpaque"}},
        }},
        {"meshes", QJsonArray{
            QJsonObject{{"primitives", QJsonArray{QJsonObject{
                {"attributes", QJsonObject{{"POSITION", 1}, {"NORMAL", 2}}},
                {"indices", 3},
                {"material", 0},
            }}}},
            QJsonObject{{"primitives", QJsonArray{QJsonObject{
                {"attributes", QJsonObject{{"POSITION", 0}, {"NORMAL", 2}}},
                {"indices", 3},
                {"material", 1},
            }}}},
        }},
        {"materials", QJsonArray{
            QJsonObject{
                {"name", "FrontRedBlend"},
                {"alphaMode", "BLEND"},
                {"doubleSided", true},
                {"extensions", QJsonObject{{"KHR_materials_unlit", QJsonObject{}}}},
                {"pbrMetallicRoughness", QJsonObject{{"baseColorFactor", QJsonArray{1.0, 0.0, 0.0, 0.5}}}},
            },
            QJsonObject{
                {"name", "BackBlueOpaque"},
                {"alphaMode", "OPAQUE"},
                {"doubleSided", true},
                {"extensions", QJsonObject{{"KHR_materials_unlit", QJsonObject{}}}},
                {"pbrMetallicRoughness", QJsonObject{{"baseColorFactor", QJsonArray{0.0, 0.0, 1.0, 1.0}}}},
            },
        }},
        {"accessors", QJsonArray{
            QJsonObject{{"bufferView", 0}, {"componentType", 5126}, {"count", 4}, {"type", "VEC3"},
                        {"min", QJsonArray{-1, -1, -0.3}}, {"max", QJsonArray{1, 1, -0.3}}},
            QJsonObject{{"bufferView", 1}, {"componentType", 5126}, {"count", 4}, {"type", "VEC3"},
                        {"min", QJsonArray{-1, -1, 0.3}}, {"max", QJsonArray{1, 1, 0.3}}},
            QJsonObject{{"bufferView", 2}, {"componentType", 5126}, {"count", 4}, {"type", "VEC3"}},
            QJsonObject{{"bufferView", 3}, {"componentType", 5123}, {"count", 6}, {"type", "SCALAR"}},
        }},
        {"bufferViews", QJsonArray{
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(backOff)}, {"byteLength", static_cast<qint64>(backPos.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(frontOff)}, {"byteLength", static_cast<qint64>(frontPos.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(normOff)}, {"byteLength", static_cast<qint64>(norm.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(idxOff)}, {"byteLength", static_cast<qint64>(idx.size() * sizeof(std::uint16_t))}},
        }},
        {"buffers", QJsonArray{QJsonObject{{"byteLength", static_cast<qint64>(bin.size())}}}},
    };
    return packGlb(json, bin);
}

// Build a skinned quad driven by joint 1 translating from x = -1.5 (t=0) to x = +1.5 (t=1).
std::vector<std::uint8_t> buildSkinnedAnimatedGlb() {
    const std::vector<float> pos = {
        -0.4f, -0.4f, 0.0f,
         0.4f, -0.4f, 0.0f,
         0.4f,  0.4f, 0.0f,
        -0.4f,  0.4f, 0.0f,
    };
    const std::vector<float> norm = {0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1};
    const std::vector<std::uint16_t> joints = {1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0};
    const std::vector<float> weights = {1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0};
    const std::vector<std::uint16_t> idx = {0, 1, 2, 0, 2, 3};
    const std::vector<float> ibm = {
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
    };
    const std::vector<float> animTimes = {0.0f, 1.0f};
    const std::vector<float> animTrans = {-1.5f, 0.0f, 0.0f, 1.5f, 0.0f, 0.0f};

    std::vector<std::uint8_t> bin;
    const std::size_t posOff = appendBytes(bin, pos);
    const std::size_t normOff = appendBytes(bin, norm);
    const std::size_t jOff = appendBytes(bin, joints);
    const std::size_t wOff = appendBytes(bin, weights);
    const std::size_t idxOff = appendBytes(bin, idx);
    const std::size_t ibmOff = appendBytes(bin, ibm);
    const std::size_t tOff = appendBytes(bin, animTimes);
    const std::size_t trOff = appendBytes(bin, animTrans);

    const QJsonObject json{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"extensionsUsed", QJsonArray{"KHR_materials_unlit"}},
        {"scene", 0},
        {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0, 1}}}}},
        {"nodes", QJsonArray{
            QJsonObject{{"mesh", 0}, {"skin", 0}, {"name", "SkinnedQuad"}},
            QJsonObject{{"children", QJsonArray{2}}, {"name", "RootJoint"}},
            QJsonObject{{"translation", QJsonArray{-1.5, 0.0, 0.0}}, {"name", "MoverJoint"}},
        }},
        {"skins", QJsonArray{QJsonObject{
            {"joints", QJsonArray{1, 2}},
            {"inverseBindMatrices", 5},
        }}},
        {"meshes", QJsonArray{QJsonObject{
            {"primitives", QJsonArray{QJsonObject{
                {"attributes", QJsonObject{{"POSITION", 0}, {"NORMAL", 1}, {"JOINTS_0", 2}, {"WEIGHTS_0", 3}}},
                {"indices", 4},
                {"material", 0},
            }}},
        }}},
        {"materials", QJsonArray{QJsonObject{
            {"doubleSided", true},
            {"extensions", QJsonObject{{"KHR_materials_unlit", QJsonObject{}}}},
            {"pbrMetallicRoughness", QJsonObject{{"baseColorFactor", QJsonArray{0.1, 0.9, 0.2, 1.0}}}},
        }}},
        {"animations", QJsonArray{QJsonObject{
            {"name", "Slide"},
            {"samplers", QJsonArray{QJsonObject{{"input", 6}, {"output", 7}, {"interpolation", "LINEAR"}}}},
            {"channels", QJsonArray{QJsonObject{{"sampler", 0}, {"target", QJsonObject{{"node", 2}, {"path", "translation"}}}}}},
        }}},
        {"accessors", QJsonArray{
            QJsonObject{{"bufferView", 0}, {"componentType", 5126}, {"count", 4}, {"type", "VEC3"},
                        {"min", QJsonArray{-0.4, -0.4, 0.0}}, {"max", QJsonArray{0.4, 0.4, 0.0}}},
            QJsonObject{{"bufferView", 1}, {"componentType", 5126}, {"count", 4}, {"type", "VEC3"}},
            QJsonObject{{"bufferView", 2}, {"componentType", 5123}, {"count", 4}, {"type", "VEC4"}},
            QJsonObject{{"bufferView", 3}, {"componentType", 5126}, {"count", 4}, {"type", "VEC4"}},
            QJsonObject{{"bufferView", 4}, {"componentType", 5123}, {"count", 6}, {"type", "SCALAR"}},
            QJsonObject{{"bufferView", 5}, {"componentType", 5126}, {"count", 2}, {"type", "MAT4"}},
            QJsonObject{{"bufferView", 6}, {"componentType", 5126}, {"count", 2}, {"type", "SCALAR"},
                        {"min", QJsonArray{0.0}}, {"max", QJsonArray{1.0}}},
            QJsonObject{{"bufferView", 7}, {"componentType", 5126}, {"count", 2}, {"type", "VEC3"}},
        }},
        {"bufferViews", QJsonArray{
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(posOff)}, {"byteLength", static_cast<qint64>(pos.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(normOff)}, {"byteLength", static_cast<qint64>(norm.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(jOff)}, {"byteLength", static_cast<qint64>(joints.size() * sizeof(std::uint16_t))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(wOff)}, {"byteLength", static_cast<qint64>(weights.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(idxOff)}, {"byteLength", static_cast<qint64>(idx.size() * sizeof(std::uint16_t))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(ibmOff)}, {"byteLength", static_cast<qint64>(ibm.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(tOff)}, {"byteLength", static_cast<qint64>(animTimes.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(trOff)}, {"byteLength", static_cast<qint64>(animTrans.size() * sizeof(float))}},
        }},
        {"buffers", QJsonArray{QJsonObject{{"byteLength", static_cast<qint64>(bin.size())}}}},
    };
    return packGlb(json, bin);
}

std::unique_ptr<QRhi> createHardwareRhi() {
#if defined(Q_OS_MACOS)
    QRhiMetalInitParams params;
    std::unique_ptr<QRhi> rhi(QRhi::create(QRhi::Metal, &params));
    if (rhi) {
        return rhi;
    }
#endif
    return nullptr;
}

QImage renderAndReadback(QRhi* rhi,
                         Model3dRenderer& renderer,
                         RetireQueue* retire,
                         const Model3dRenderRequest& req) {
    QRhiCommandBuffer* cb = nullptr;
    if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess || !cb) {
        return {};
    }
    QRhiTexture* tex = renderer.render(rhi, cb, retire, req);
    if (!tex) {
        rhi->endOffscreenFrame();
        return {};
    }
    QRhiReadbackResult readback;
    QRhiResourceUpdateBatch* rbBatch = rhi->nextResourceUpdateBatch();
    rbBatch->readBackTexture(QRhiReadbackDescription(tex), &readback);
    cb->resourceUpdate(rbBatch);
    rhi->endOffscreenFrame();
    if (readback.data.isEmpty()) {
        return {};
    }
    QImage img(reinterpret_cast<const uchar*>(readback.data.constData()),
               readback.pixelSize.width(),
               readback.pixelSize.height(),
               QImage::Format_RGBA8888);
    return rhi->isYUpInFramebuffer() ? img.flipped(Qt::Vertical) : img.copy();
}

bool writeBytesToFile(const QString& path, const std::vector<std::uint8_t>& bytes) {
    QFile f(path);
    if (!f.open(QIODevice::WriteOnly)) {
        return false;
    }
    return f.write(reinterpret_cast<const char*>(bytes.data()), static_cast<qint64>(bytes.size())) ==
           static_cast<qint64>(bytes.size());
}

}  // namespace

// Thread affinity: QtTest main thread (owns test QRhi and runs synchronous offscreen frames).
class TestRender3dGpu : public QObject {
    Q_OBJECT

private slots:
    void startupRegistrationsAndDecorator();
    void asyncCacheLoadLruCancelAndError();
    void nullBackendSmokeAndRetirement();
    void gpuPassesBeautyClayDepthNormal();
    void gpuUnlitAlphaMaskAndBlend();
    void gpuNormalMapEmissiveAndUvTransform();
    void gpuSkinnedAnimationMovesGeometry();
    void model3dSourceNonBlockingAndCacheHit();
};

void TestRender3dGpu::startupRegistrationsAndDecorator() {
    QVERIFY2(missingRender3dHooks().isEmpty(), qPrintable(missingRender3dHooks().join(u", ")));
    QVERIFY(registeredLayerSourceFactory("model3d").factory != nullptr);

    const auto parsed = nt::parseTimelineJson(R"({
      "fps": 30, "width": 320, "height": 240, "durationMs": 2000,
      "tracks": [{"id": "v1", "type": "video"}],
      "clips": [{
        "id": "m1",
        "trackId": "v1",
        "mediaType": "model3d",
        "status": "generated",
        "currentAssetId": "asset_cube",
        "startMs": 0,
        "durationMs": 2000,
        "width": 320,
        "height": 240,
        "model3dStyle": {
          "camera": {
            "mode": "orbit",
            "azimuthDeg": 30,
            "elevationDeg": 15,
            "fovDeg": 45,
            "zoom": 1.2
          },
          "animation": {"clipName": "Walk", "loop": false, "speed": 1.5},
          "lighting": "soft",
          "lightIntensity": 1.8,
          "background": {"transparent": false, "color": "#112233"},
          "reference": {"assetId": "ref1", "dependencyHash": "h1", "pass": "normal"}
        },
        "animations": [{
          "id": "a1",
          "role": "emphasis",
          "preset": "custom",
          "durationMs": 2000,
          "enabled": true,
          "custom": {
            "curves": [
              {"property": "cameraAzimuth", "keyframes": [{"t": 0, "value": 0}, {"t": 1, "value": 60}]},
              {"property": "cameraZoom", "keyframes": [{"t": 0, "value": 1}, {"t": 1, "value": 2}]}
            ]
          }
        }]
      }]
    })");
    QVERIFY2(parsed.timeline.has_value(), qPrintable(parsed.error));

    const SceneFrame frame = nt::evaluateScene(*parsed.timeline, 1000.0);
    QCOMPARE(frame.layers.size(), std::size_t{1});
    const ActiveLayer& layer = frame.layers[0];
    QCOMPARE(layer.kind, std::string("model3d"));

    const auto style = model3dLayerStyle(layer);
    QVERIFY(style != nullptr);
    QCOMPARE(style->camera.mode, schema::ClipModel3DCameraMode::Orbit);
    QVERIFY(std::abs(style->camera.azimuthDeg - 60.0) < 1e-4);  // 30 + 30
    QVERIFY(std::abs(style->camera.zoom - 1.8) < 1e-4);         // 1.2 * 1.5
    QCOMPARE(style->animationClipName, std::string("Walk"));
    QCOMPARE(style->animationLoop, false);
    QVERIFY(std::abs(style->animationSpeed - 1.5f) < 1e-5f);
    QCOMPARE(style->lighting, schema::ClipModel3DStyleLighting::Soft);
    QVERIFY(std::abs(style->lightIntensity - 1.8f) < 1e-5f);
    QCOMPARE(style->backgroundTransparent, false);
    QVERIFY(std::abs(style->backgroundColor[0] - (17.0f / 255.0f)) < 1e-4f);
    QVERIFY(std::abs(style->backgroundColor[1] - (34.0f / 255.0f)) < 1e-4f);
    QVERIFY(std::abs(style->backgroundColor[2] - (51.0f / 255.0f)) < 1e-4f);
    QCOMPARE(style->pass, Model3dRenderPass::Normal);
}

void TestRender3dGpu::asyncCacheLoadLruCancelAndError() {
    QTemporaryDir dir;
    QVERIFY(dir.isValid());

    const QString path1 = dir.filePath(QStringLiteral("cube1.glb"));
    const QString path2 = dir.filePath(QStringLiteral("cube2.glb"));
    const QString path3 = dir.filePath(QStringLiteral("cube3.glb"));
    const QString badPath = dir.filePath(QStringLiteral("corrupt.glb"));

    QVERIFY(writeBytesToFile(path1, buildTexturedCubeGlb(QColor(255, 0, 0))));
    QVERIFY(writeBytesToFile(path2, buildTexturedCubeGlb(QColor(0, 255, 0))));
    QVERIFY(writeBytesToFile(path3, buildTexturedCubeGlb(QColor(0, 0, 255))));
    QVERIFY(writeBytesToFile(badPath, {0x01, 0x02, 0x03, 0x04}));

    Model3dCache cache(2);  // Bounded LRU of 2 entries

    const auto r1First = cache.request(path1.toStdString());
    QVERIFY(r1First.state == Model3dCache::LoadState::Loading || r1First.state == Model3dCache::LoadState::Ready);
    QVERIFY(cache.waitForIdle());

    const auto r1Ready = cache.request(path1.toStdString());
    QCOMPARE(r1Ready.state, Model3dCache::LoadState::Ready);
    QVERIFY(r1Ready.decoded != nullptr);
    QVERIFY(r1Ready.decoded->model != nullptr);
    QCOMPARE(r1Ready.decoded->images.size(), std::size_t{1});
    QVERIFY(r1Ready.decoded->images[0].valid);
    QCOMPARE(r1Ready.decoded->images[0].image.format(), QImage::Format_RGBA8888);
    QCOMPARE(r1Ready.decoded->images[0].image.size(), QSize(8, 8));
    QVERIFY(r1Ready.decoded->decodedTextureBytes > 0u);
    const std::uint64_t gen1 = r1Ready.decoded->generation;

    // Load corrupt file -> Failed with error message.
    cache.request(badPath.toStdString());
    QVERIFY(cache.waitForIdle());
    const auto rBad = cache.request(badPath.toStdString());
    QCOMPARE(rBad.state, Model3dCache::LoadState::Failed);
    QVERIFY(!rBad.error.empty());

    // Load 2nd and 3rd valid models -> LRU stays capped at 2.
    cache.request(path2.toStdString());
    cache.request(path3.toStdString());
    QVERIFY(cache.waitForIdle());
    QCOMPARE(cache.cachedCount(), std::size_t{2});

    // Invalidate path3 and reload -> new generation assigned.
    const auto r3Before = cache.request(path3.toStdString());
    QCOMPARE(r3Before.state, Model3dCache::LoadState::Ready);
    const std::uint64_t gen3Before = r3Before.decoded->generation;
    cache.invalidate(path3.toStdString());
    cache.request(path3.toStdString());
    QVERIFY(cache.waitForIdle());
    const auto r3After = cache.request(path3.toStdString());
    QCOMPARE(r3After.state, Model3dCache::LoadState::Ready);
    QVERIFY(r3After.decoded->generation > gen3Before);
    QVERIFY(r3After.decoded->generation > gen1);
}

void TestRender3dGpu::nullBackendSmokeAndRetirement() {
    QRhiNullInitParams nullParams;
    std::unique_ptr<QRhi> rhi(QRhi::create(QRhi::Null, &nullParams));
    QVERIFY(rhi != nullptr);

    const auto glb = buildTexturedCubeGlb();
    std::string err;
    auto decoded = decodeModel3dFromBytes(glb, {}, 1u, "null_cube", &err);
    QVERIFY2(decoded != nullptr, err.c_str());

    Model3dPose pose;
    evaluateBindPose(*decoded->model, pose);

    RetireQueue retire;
    Model3dRenderer renderer;

    Model3dRenderRequest req;
    req.decoded = decoded.get();
    req.pose = &pose;
    req.targetSize = QSize(64, 64);
    req.frameNumber = 1;

    QRhiCommandBuffer* cb = nullptr;
    QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
    QRhiTexture* tex1 = renderer.render(rhi.get(), cb, &retire, req);
    QVERIFY(tex1 != nullptr);
    QCOMPARE(tex1->pixelSize(), QSize(64, 64));
    rhi->endOffscreenFrame();
    QCOMPARE(renderer.renderCount(), std::uint64_t{1});
    QCOMPARE(renderer.cacheHitCount(), std::uint64_t{0});

    // Identical request hits frame cache (0 extra GPU renders).
    req.frameNumber = 2;
    QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
    QRhiTexture* tex2 = renderer.render(rhi.get(), cb, &retire, req);
    QCOMPARE(tex2, tex1);
    rhi->endOffscreenFrame();
    QCOMPARE(renderer.renderCount(), std::uint64_t{1});
    QCOMPARE(renderer.cacheHitCount(), std::uint64_t{1});

    // Camera change triggers redraw without resizing target.
    req.camera.azimuthDeg = 45.0;
    req.frameNumber = 3;
    QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
    QRhiTexture* tex3 = renderer.render(rhi.get(), cb, &retire, req);
    QCOMPARE(tex3, tex1);
    rhi->endOffscreenFrame();
    QCOMPARE(renderer.renderCount(), std::uint64_t{2});
    QCOMPARE(retire.size(), std::size_t{0});

    // Resize retires old target bundle via RetireQueue.
    req.targetSize = QSize(128, 96);
    req.frameNumber = 4;
    QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
    QRhiTexture* tex4 = renderer.render(rhi.get(), cb, &retire, req);
    QVERIFY(tex4 != nullptr);
    QCOMPARE(tex4->pixelSize(), QSize(128, 96));
    rhi->endOffscreenFrame();
    QCOMPARE(renderer.renderCount(), std::uint64_t{3});
    QCOMPARE(retire.size(), std::size_t{1});

    // Collect once frames-in-flight have passed.
    const int released = retire.collect(10, rhi->resourceLimit(QRhi::FramesInFlight));
    QCOMPARE(released, 1);
    QVERIFY(retire.empty());

    renderer.reset(&retire);
    retire.clear();
}

void TestRender3dGpu::gpuPassesBeautyClayDepthNormal() {
    auto rhi = createHardwareRhi();
    if (!rhi) {
        QSKIP("No hardware QRhi backend available in this offscreen environment");
    }

    const auto glb = buildTexturedCubeGlb(QColor(40, 220, 60, 255));
    std::string err;
    auto decoded = decodeModel3dFromBytes(glb, {}, 1u, "cube_passes", &err);
    QVERIFY2(decoded != nullptr, err.c_str());

    Model3dPose pose;
    evaluateBindPose(*decoded->model, pose);

    RetireQueue retire;
    Model3dRenderer renderer;

    Model3dRenderRequest req;
    req.decoded = decoded.get();
    req.pose = &pose;
    req.camera.mode = schema::ClipModel3DCameraMode::Orbit;
    req.camera.azimuthDeg = 0.0;
    req.camera.elevationDeg = 0.0;
    req.camera.fovDeg = 45.0;
    req.camera.zoom = 1.0;
    req.lighting = schema::ClipModel3DStyleLighting::Studio;
    req.lightIntensity = 1.0f;
    req.backgroundTransparent = true;
    req.pass = Model3dRenderPass::Beauty;
    req.targetSize = QSize(128, 128);
    req.frameNumber = 1;

    // 1. Beauty pass (transparent background): green cube in center, transparent corners.
    const QImage beautyTrans = renderAndReadback(rhi.get(), renderer, &retire, req);
    QVERIFY(!beautyTrans.isNull());
    QCOMPARE(beautyTrans.size(), QSize(128, 128));
    const QColor centerBeauty = beautyTrans.pixelColor(64, 64);
    const QColor cornerBeauty = beautyTrans.pixelColor(2, 2);
    QCOMPARE(cornerBeauty.alpha(), 0);
    QCOMPARE(centerBeauty.alpha(), 255);
    QVERIFY2(centerBeauty.green() > centerBeauty.red() + 40 && centerBeauty.green() > centerBeauty.blue() + 40,
             qPrintable(QString("Expected green cube at center, got rgba(%1,%2,%3,%4)")
                            .arg(centerBeauty.red()).arg(centerBeauty.green())
                            .arg(centerBeauty.blue()).arg(centerBeauty.alpha())));

    // 2. Beauty pass (solid background #102040).
    req.backgroundTransparent = false;
    req.backgroundColor = {16.0f / 255.0f, 32.0f / 255.0f, 64.0f / 255.0f};
    req.frameNumber = 2;
    const QImage beautySolid = renderAndReadback(rhi.get(), renderer, &retire, req);
    QVERIFY(!beautySolid.isNull());
    const QColor cornerSolid = beautySolid.pixelColor(2, 2);
    QCOMPARE(cornerSolid.alpha(), 255);
    QVERIFY(std::abs(cornerSolid.red() - 16) <= 2);
    QVERIFY(std::abs(cornerSolid.green() - 32) <= 2);
    QVERIFY(std::abs(cornerSolid.blue() - 64) <= 2);

    // 3. Soft and Flat lighting presets render distinct non-black shaded output; intensity 0 -> black.
    req.lighting = schema::ClipModel3DStyleLighting::Soft;
    req.frameNumber = 3;
    const QImage softImg = renderAndReadback(rhi.get(), renderer, &retire, req);
    QVERIFY(softImg.pixelColor(64, 64).green() > 80);

    req.lighting = schema::ClipModel3DStyleLighting::Flat;
    req.frameNumber = 4;
    const QImage flatImg = renderAndReadback(rhi.get(), renderer, &retire, req);
    QVERIFY(flatImg.pixelColor(64, 64).green() > 100);

    req.lightIntensity = 0.0f;
    req.frameNumber = 5;
    const QImage darkImg = renderAndReadback(rhi.get(), renderer, &retire, req);
    QVERIFY(darkImg.pixelColor(64, 64).green() <= 2);

    // 4. Clay pass (transparent): neutral mid-grey surface, transparent corners.
    req.lighting = schema::ClipModel3DStyleLighting::Studio;
    req.lightIntensity = 1.0f;
    req.backgroundTransparent = true;
    req.pass = Model3dRenderPass::Clay;
    req.frameNumber = 6;
    const QImage clayImg = renderAndReadback(rhi.get(), renderer, &retire, req);
    const QColor centerClay = clayImg.pixelColor(64, 64);
    QCOMPARE(clayImg.pixelColor(2, 2).alpha(), 0);
    QCOMPARE(centerClay.alpha(), 255);
    QVERIFY2(std::abs(centerClay.red() - centerClay.green()) <= 2 &&
             std::abs(centerClay.green() - centerClay.blue()) <= 2 &&
             centerClay.red() > 60 && centerClay.red() < 235,
             qPrintable(QString("Expected neutral clay grey, got rgba(%1,%2,%3,%4)")
                            .arg(centerClay.red()).arg(centerClay.green())
                            .arg(centerClay.blue()).arg(centerClay.alpha())));

    // 5. Normal pass (solid & transparent): +Z face reads (128, 128, 255); solid empty space reads (128, 128, 255).
    req.pass = Model3dRenderPass::Normal;
    req.backgroundTransparent = false;
    req.frameNumber = 7;
    const QImage normalSolid = renderAndReadback(rhi.get(), renderer, &retire, req);
    const QColor centerNorm = normalSolid.pixelColor(64, 64);
    const QColor cornerNorm = normalSolid.pixelColor(2, 2);
    QCOMPARE(centerNorm.alpha(), 255);
    QVERIFY(std::abs(centerNorm.red() - 128) <= 3);
    QVERIFY(std::abs(centerNorm.green() - 128) <= 3);
    QVERIFY(std::abs(centerNorm.blue() - 255) <= 3);
    QCOMPARE(cornerNorm.alpha(), 255);
    QVERIFY(std::abs(cornerNorm.red() - 128) <= 2);
    QVERIFY(std::abs(cornerNorm.green() - 128) <= 2);
    QVERIFY(std::abs(cornerNorm.blue() - 255) <= 2);

    req.backgroundTransparent = true;
    req.frameNumber = 8;
    const QImage normalTrans = renderAndReadback(rhi.get(), renderer, &retire, req);
    QCOMPARE(normalTrans.pixelColor(2, 2).alpha(), 0);
    QVERIFY(std::abs(normalTrans.pixelColor(64, 64).blue() - 255) <= 3);

    // 6. Depth pass (angled view so near edge is brighter than far edge; solid background is black).
    req.camera.azimuthDeg = 35.0;
    req.camera.elevationDeg = 20.0;
    req.pass = Model3dRenderPass::Depth;
    req.backgroundTransparent = false;
    req.frameNumber = 9;
    const QImage depthSolid = renderAndReadback(rhi.get(), renderer, &retire, req);
    const QColor cornerDepth = depthSolid.pixelColor(2, 2);
    QCOMPARE(cornerDepth, QColor(0, 0, 0, 255));
    const QColor centerDepth = depthSolid.pixelColor(64, 64);
    QVERIFY2(centerDepth.red() > 140 && centerDepth.red() == centerDepth.green() && centerDepth.green() == centerDepth.blue(),
             qPrintable(QString("Expected bright grey near depth at center, got rgba(%1,%2,%3,%4)")
                            .arg(centerDepth.red()).arg(centerDepth.green())
                            .arg(centerDepth.blue()).arg(centerDepth.alpha())));
    // Sample a pixel on the receding side face (further from camera than center front corner).
    const QColor sideDepth = depthSolid.pixelColor(42, 64);
    QVERIFY2(sideDepth.red() > 20 && sideDepth.red() < centerDepth.red() - 15,
             qPrintable(QString("Expected farther side pixel (%1) darker than front corner (%2)")
                            .arg(sideDepth.red()).arg(centerDepth.red())));

    renderer.reset(&retire);
    rhi->finish();
    retire.clear();
}

void TestRender3dGpu::gpuUnlitAlphaMaskAndBlend() {
    auto rhi = createHardwareRhi();
    if (!rhi) {
        QSKIP("No hardware QRhi backend available in this offscreen environment");
    }

    RetireQueue retire;
    Model3dRenderer renderer;

    // 1. Unlit red quad stays bright red even with lightIntensity = 0.
    {
        const auto glb = buildQuadGlb(true, QStringLiteral("OPAQUE"), {1.0, 0.0, 0.0, 1.0});
        std::string err;
        auto decoded = decodeModel3dFromBytes(glb, {}, 10u, "unlit_red", &err);
        QVERIFY2(decoded != nullptr, err.c_str());
        Model3dPose pose;
        evaluateBindPose(*decoded->model, pose);

        Model3dRenderRequest req;
        req.decoded = decoded.get();
        req.pose = &pose;
        req.camera.zoom = 1.4;
        req.lightIntensity = 0.0f;
        req.backgroundTransparent = true;
        req.targetSize = QSize(64, 64);
        req.frameNumber = 1;

        const QImage img = renderAndReadback(rhi.get(), renderer, &retire, req);
        const QColor c = img.pixelColor(32, 32);
        QCOMPARE(c.alpha(), 255);
        QVERIFY2(c.red() > 200 && c.green() < 60 && c.blue() < 60,
                 qPrintable(QString("Expected unlit red, got rgba(%1,%2,%3,%4)")
                                .arg(c.red()).arg(c.green()).arg(c.blue()).arg(c.alpha())));
    }

    // 2. Alpha MASK quad: left half transparent (alpha=0), right half opaque white (alpha=255).
    {
        QImage maskTex(16, 16, QImage::Format_RGBA8888);
        for (int y = 0; y < 16; ++y) {
            for (int x = 0; x < 16; ++x) {
                maskTex.setPixelColor(x, y, x < 8 ? QColor(255, 255, 255, 0) : QColor(255, 255, 255, 255));
            }
        }
        const auto glb = buildQuadGlb(true, QStringLiteral("MASK"), {1.0, 1.0, 1.0, 1.0}, &maskTex, 0.5);
        std::string err;
        auto decoded = decodeModel3dFromBytes(glb, {}, 11u, "alpha_mask", &err);
        QVERIFY2(decoded != nullptr, err.c_str());
        Model3dPose pose;
        evaluateBindPose(*decoded->model, pose);

        Model3dRenderRequest req;
        req.decoded = decoded.get();
        req.pose = &pose;
        req.camera.zoom = 1.6;
        req.backgroundTransparent = true;
        req.targetSize = QSize(64, 64);
        req.frameNumber = 2;

        const QImage img = renderAndReadback(rhi.get(), renderer, &retire, req);
        QCOMPARE(img.pixelColor(24, 32).alpha(), 0);
        QCOMPARE(img.pixelColor(40, 32).alpha(), 255);
        QVERIFY(img.pixelColor(40, 32).red() > 200);
    }

    // 3. Alpha BLEND plane over opaque plane: back blue + front 50% red -> blended magenta/purple.
    {
        const auto glb = buildBlendOverlapGlb();
        std::string err;
        auto decoded = decodeModel3dFromBytes(glb, {}, 12u, "blend_overlap", &err);
        QVERIFY2(decoded != nullptr, err.c_str());
        Model3dPose pose;
        evaluateBindPose(*decoded->model, pose);

        Model3dRenderRequest req;
        req.decoded = decoded.get();
        req.pose = &pose;
        req.camera.zoom = 1.5;
        req.backgroundTransparent = true;
        req.targetSize = QSize(64, 64);
        req.frameNumber = 3;

        const QImage img = renderAndReadback(rhi.get(), renderer, &retire, req);
        const QColor c = img.pixelColor(32, 32);
        QCOMPARE(c.alpha(), 255);
        QVERIFY2(c.red() > 80 && c.blue() > 80 && c.green() < 60,
                 qPrintable(QString("Expected blended red+blue, got rgba(%1,%2,%3,%4)")
                                .arg(c.red()).arg(c.green()).arg(c.blue()).arg(c.alpha())));
    }

    renderer.reset(&retire);
    rhi->finish();
    retire.clear();
}

void TestRender3dGpu::gpuNormalMapEmissiveAndUvTransform() {
    auto rhi = createHardwareRhi();
    if (!rhi) {
        QSKIP("No hardware QRhi backend available in this offscreen environment");
    }

    // Quad with a 2x1 baseColor texture (left red, right blue) + KHR_texture_transform offset=(0.5, 0), scale=(0.5, 1)
    // selecting only the blue half, plus emissiveFactor=(0.0, 0.5, 0.0) and a derivative normal map tilted +Y (green=255).
    const std::vector<float> pos = {-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0};
    const std::vector<float> norm = {0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1};
    const std::vector<float> uv = {0, 1, 1, 1, 1, 0, 0, 0};
    const std::vector<std::uint16_t> idx = {0, 1, 2, 0, 2, 3};

    QImage splitTex(4, 2, QImage::Format_RGBA8888);
    for (int y = 0; y < 2; ++y) {
        for (int x = 0; x < 4; ++x) {
            splitTex.setPixelColor(x, y, x < 2 ? QColor(255, 0, 0, 255) : QColor(0, 0, 255, 255));
        }
    }
    const auto splitPng = encodePng(splitTex);

    // Tangent-space normal tilted strongly upward (+Y): RGB=(128, 255, 128).
    QImage normTex(4, 4, QImage::Format_RGBA8888);
    normTex.fill(QColor(128, 255, 128, 255));
    const auto normPng = encodePng(normTex);

    std::vector<std::uint8_t> bin;
    const std::size_t posOff = appendBytes(bin, pos);
    const std::size_t normOff = appendBytes(bin, norm);
    const std::size_t uvOff = appendBytes(bin, uv);
    const std::size_t idxOff = appendBytes(bin, idx);
    const std::size_t img0Off = appendBytes(bin, splitPng);
    const std::size_t img1Off = appendBytes(bin, normPng);

    const QJsonObject json{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"extensionsUsed", QJsonArray{"KHR_texture_transform"}},
        {"scene", 0},
        {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0}}}}},
        {"nodes", QJsonArray{QJsonObject{{"mesh", 0}}}},
        {"meshes", QJsonArray{QJsonObject{{"primitives", QJsonArray{QJsonObject{
            {"attributes", QJsonObject{{"POSITION", 0}, {"NORMAL", 1}, {"TEXCOORD_0", 2}}},
            {"indices", 3},
            {"material", 0},
        }}}}}},
        {"materials", QJsonArray{QJsonObject{
            {"doubleSided", true},
            {"emissiveFactor", QJsonArray{0.0, 0.4, 0.0}},
            {"normalTexture", QJsonObject{{"index", 1}, {"scale", 1.0}}},
            {"pbrMetallicRoughness", QJsonObject{
                {"baseColorFactor", QJsonArray{1.0, 1.0, 1.0, 1.0}},
                {"baseColorTexture", QJsonObject{
                    {"index", 0},
                    {"extensions", QJsonObject{
                        {"KHR_texture_transform", QJsonObject{
                            {"offset", QJsonArray{0.55, 0.0}},
                            {"scale", QJsonArray{0.4, 1.0}},
                        }},
                    }},
                }},
                {"metallicFactor", 0.0},
                {"roughnessFactor", 0.9},
            }},
        }}},
        {"textures", QJsonArray{QJsonObject{{"source", 0}}, QJsonObject{{"source", 1}}}},
        {"images", QJsonArray{
            QJsonObject{{"bufferView", 4}, {"mimeType", "image/png"}},
            QJsonObject{{"bufferView", 5}, {"mimeType", "image/png"}},
        }},
        {"accessors", QJsonArray{
            QJsonObject{{"bufferView", 0}, {"componentType", 5126}, {"count", 4}, {"type", "VEC3"},
                        {"min", QJsonArray{-1, -1, 0}}, {"max", QJsonArray{1, 1, 0}}},
            QJsonObject{{"bufferView", 1}, {"componentType", 5126}, {"count", 4}, {"type", "VEC3"}},
            QJsonObject{{"bufferView", 2}, {"componentType", 5126}, {"count", 4}, {"type", "VEC2"}},
            QJsonObject{{"bufferView", 3}, {"componentType", 5123}, {"count", 6}, {"type", "SCALAR"}},
        }},
        {"bufferViews", QJsonArray{
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(posOff)}, {"byteLength", static_cast<qint64>(pos.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(normOff)}, {"byteLength", static_cast<qint64>(norm.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(uvOff)}, {"byteLength", static_cast<qint64>(uv.size() * sizeof(float))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(idxOff)}, {"byteLength", static_cast<qint64>(idx.size() * sizeof(std::uint16_t))}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(img0Off)}, {"byteLength", static_cast<qint64>(splitPng.size())}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(img1Off)}, {"byteLength", static_cast<qint64>(normPng.size())}},
        }},
        {"buffers", QJsonArray{QJsonObject{{"byteLength", static_cast<qint64>(bin.size())}}}},
    };

    std::string err;
    auto decoded = decodeModel3dFromBytes(packGlb(json, bin), {}, 30u, "uv_norm_emissive", &err);
    QVERIFY2(decoded != nullptr, err.c_str());

    Model3dPose pose;
    evaluateBindPose(*decoded->model, pose);

    RetireQueue retire;
    Model3dRenderer renderer;

    Model3dRenderRequest req;
    req.decoded = decoded.get();
    req.pose = &pose;
    req.camera.zoom = 1.5;
    req.lighting = schema::ClipModel3DStyleLighting::Studio;
    req.lightIntensity = 1.0f;
    req.backgroundTransparent = true;
    req.targetSize = QSize(64, 64);
    req.frameNumber = 1;

    // Lit with studio rig: KHR_texture_transform selects blue half (b > r + 80), emissive adds green (g > 100).
    const QImage litImg = renderAndReadback(rhi.get(), renderer, &retire, req);
    const QColor cLit = litImg.pixelColor(32, 32);
    QCOMPARE(cLit.alpha(), 255);
    QVERIFY2(cLit.blue() > cLit.red() + 80 && cLit.green() > 100,
             qPrintable(QString("Expected blue (UV transform) + green (emissive), got rgba(%1,%2,%3,%4)")
                            .arg(cLit.red()).arg(cLit.green()).arg(cLit.blue()).arg(cLit.alpha())));

    // With lightIntensity = 0, emissive green still glows while diffuse blue disappears.
    req.lightIntensity = 0.0f;
    req.frameNumber = 2;
    const QImage darkImg = renderAndReadback(rhi.get(), renderer, &retire, req);
    const QColor cDark = darkImg.pixelColor(32, 32);
    QVERIFY2(cDark.green() > 100 && cDark.blue() < 20 && cDark.red() < 20,
             qPrintable(QString("Expected pure emissive green at intensity=0, got rgba(%1,%2,%3,%4)")
                            .arg(cDark.red()).arg(cDark.green()).arg(cDark.blue()).arg(cDark.alpha())));

    renderer.reset(&retire);
    rhi->finish();
    retire.clear();
}

void TestRender3dGpu::gpuSkinnedAnimationMovesGeometry() {
    auto rhi = createHardwareRhi();
    if (!rhi) {
        QSKIP("No hardware QRhi backend available in this offscreen environment");
    }

    const auto glb = buildSkinnedAnimatedGlb();
    std::string err;
    auto decoded = decodeModel3dFromBytes(glb, {}, 20u, "skinned_slide", &err);
    QVERIFY2(decoded != nullptr, err.c_str());

    Model3dPose pose;
    RetireQueue retire;
    Model3dRenderer renderer;

    // Fixed free camera centered on origin looking down -Z so x=-1.5 is left and x=+1.5 is right.
    Model3dRenderRequest req;
    req.decoded = decoded.get();
    req.pose = &pose;
    req.camera.mode = schema::ClipModel3DCameraMode::Free;
    req.camera.position = {0.0, 0.0, 6.0};
    req.camera.target = {0.0, 0.0, 0.0};
    req.camera.fovDeg = 45.0;
    req.backgroundTransparent = true;
    req.targetSize = QSize(128, 64);

    // At t = 0.0s, MoverJoint is at x = -1.5 (left half).
    QVERIFY(evaluatePose(*decoded->model, 0.0, "Slide", false, 1.0f, pose));
    req.poseTimeSec = 0.0;
    req.frameNumber = 1;
    const QImage imgStart = renderAndReadback(rhi.get(), renderer, &retire, req);

    // At t = 1.0s, MoverJoint is at x = +1.5 (right half).
    QVERIFY(evaluatePose(*decoded->model, 1.0, "Slide", false, 1.0f, pose));
    req.poseTimeSec = 1.0;
    req.frameNumber = 2;
    const QImage imgEnd = renderAndReadback(rhi.get(), renderer, &retire, req);

    auto countOpaque = [](const QImage& img, int x0, int x1) {
        int n = 0;
        for (int y = 0; y < img.height(); ++y) {
            for (int x = x0; x < x1; ++x) {
                if (img.pixelColor(x, y).alpha() > 200) {
                    ++n;
                }
            }
        }
        return n;
    };

    const int startLeft = countOpaque(imgStart, 0, 64);
    const int startRight = countOpaque(imgStart, 64, 128);
    const int endLeft = countOpaque(imgEnd, 0, 64);
    const int endRight = countOpaque(imgEnd, 64, 128);

    QVERIFY2(startLeft > 50 && startRight == 0,
             qPrintable(QString("Expected skinned quad on left at t=0 (left=%1 right=%2)").arg(startLeft).arg(startRight)));
    QVERIFY2(endRight > 50 && endLeft == 0,
             qPrintable(QString("Expected skinned quad on right at t=1 (left=%1 right=%2)").arg(endLeft).arg(endRight)));

    renderer.reset(&retire);
    rhi->finish();
    retire.clear();
}

void TestRender3dGpu::model3dSourceNonBlockingAndCacheHit() {
    QTemporaryDir dir;
    QVERIFY(dir.isValid());
    const QString glbPath = dir.filePath(QStringLiteral("source_cube.glb"));
    QVERIFY(writeBytesToFile(glbPath, buildTexturedCubeGlb(QColor(50, 180, 240, 255))));

    auto rhi = createHardwareRhi();
    if (!rhi) {
        QRhiNullInitParams nullParams;
        rhi.reset(QRhi::create(QRhi::Null, &nullParams));
    }
    QVERIFY(rhi != nullptr);

    const auto parsed = nt::parseTimelineJson(R"({
      "fps": 30, "width": 128, "height": 128, "durationMs": 2000,
      "tracks": [{"id": "v1", "type": "video"}],
      "clips": [{
        "id": "m_src",
        "trackId": "v1",
        "mediaType": "model3d",
        "status": "generated",
        "currentAssetId": "asset_src",
        "startMs": 0,
        "durationMs": 2000,
        "width": 128,
        "height": 128,
        "model3dStyle": {
          "camera": {"mode": "orbit", "azimuthDeg": 0, "elevationDeg": 0, "fovDeg": 45, "zoom": 1},
          "animation": {"loop": true, "speed": 1},
          "lighting": "studio",
          "lightIntensity": 1,
          "background": {"transparent": true}
        }
      }]
    })");
    QVERIFY2(parsed.timeline.has_value(), qPrintable(parsed.error));
    Timeline timeline = *parsed.timeline;
    timeline.clips[0].mediaPath = glbPath.toStdString();

    const SceneFrame scene = nt::evaluateScene(timeline, 0.0);
    QCOMPARE(scene.layers.size(), std::size_t{1});
    const ActiveLayer& layer = scene.layers[0];
    QVERIFY(model3dLayerStyle(layer) != nullptr);

    auto sharedCache = std::make_shared<Model3dCache>(4);
    Model3dSource source(layer, sharedCache);
    QCOMPARE(source.frameSize(), QSize(128, 128));

    RetireQueue retire;
    QRhiCommandBuffer* cb = nullptr;
    QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
    FrameContext ctx;
    ctx.rhi = rhi.get();
    ctx.cb = cb;
    ctx.frameNumber = 1;
    ctx.retire = &retire;

    // Non-blocking call before async decode settles (either Loading -> Format::None, or already Ready).
    const LayerFrame firstFrame = source.frameAt(ctx, 0.0);
    rhi->endOffscreenFrame();
    QVERIFY(firstFrame.format == LayerFrame::Format::None ||
            firstFrame.format == LayerFrame::Format::Rgba8Premultiplied);

    QVERIFY(sharedCache->waitForIdle());

    // Ready frame renders on GPU and returns Rgba8Premultiplied with expected flipV.
    QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
    ctx.cb = cb;
    ctx.frameNumber = 2;
    const LayerFrame readyFrame = source.frameAt(ctx, 0.0);
    rhi->endOffscreenFrame();

    QCOMPARE(readyFrame.format, LayerFrame::Format::Rgba8Premultiplied);
    QVERIFY(readyFrame.planes[0] != nullptr);
    QCOMPARE(readyFrame.size, QSize(128, 128));
    QCOMPARE(readyFrame.flipV, rhi->isYUpInFramebuffer());
    QCOMPARE(readyFrame.cpuCopies, 0);
    QCOMPARE(source.renderer().renderCount(), std::uint64_t{1});

    // Scrubbing a static model across time hits the frame cache with zero extra GPU redraws.
    QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
    ctx.cb = cb;
    ctx.frameNumber = 3;
    const LayerFrame scrubbedFrame = source.frameAt(ctx, 750.0);
    rhi->endOffscreenFrame();

    QCOMPARE(scrubbedFrame.format, LayerFrame::Format::Rgba8Premultiplied);
    QCOMPARE(scrubbedFrame.planes[0], readyFrame.planes[0]);
    QCOMPARE(source.renderer().renderCount(), std::uint64_t{1});
    QVERIFY(source.renderer().cacheHitCount() >= 1u);

    rhi->finish();
    retire.clear();
}

QTEST_MAIN(TestRender3dGpu)
#include "tst_render3d_gpu.moc"
