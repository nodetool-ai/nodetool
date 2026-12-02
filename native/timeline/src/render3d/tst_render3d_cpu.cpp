#include "render3d/CameraMath.h"
#include "render3d/GltfLoader.h"
#include "render3d/MeshoptDecode.h"
#include "render3d/Model3dTypes.h"
#include "render3d/PoseEvaluator.h"

#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTemporaryDir>
#include <QtTest>

#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <numbers>
#include <string>
#include <vector>

using namespace nt;
using namespace nt::render3d;

namespace {

bool approx(double a, double b, double eps = 1e-5) {
    return std::abs(a - b) <= eps;
}

bool approxVec3(const std::array<float, 3>& a, const std::array<float, 3>& b, float eps = 1e-5f) {
    return std::abs(a[0] - b[0]) <= eps &&
           std::abs(a[1] - b[1]) <= eps &&
           std::abs(a[2] - b[2]) <= eps;
}

bool approxVec3d(const std::array<double, 3>& a, const std::array<double, 3>& b, double eps = 1e-5) {
    return std::abs(a[0] - b[0]) <= eps &&
           std::abs(a[1] - b[1]) <= eps &&
           std::abs(a[2] - b[2]) <= eps;
}

bool approxMat4(const Mat4& a, const Mat4& b, float eps = 1e-5f) {
    for (std::size_t i = 0; i < 16u; ++i) {
        if (std::abs(a[i] - b[i]) > eps) {
            return false;
        }
    }
    return true;
}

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
    QByteArray jsonBytes = QJsonDocument(json).toJson(QJsonDocument::Compact);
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

// 1x1 valid PNG header bytes for embedded image tests (only bytes + mimeType stored in Phase 1).
std::vector<std::uint8_t> samplePngBytes() {
    return {0x89u, 0x50u, 0x4eu, 0x47u, 0x0du, 0x0au, 0x1au, 0x0au, 0x00u, 0x00u, 0x00u, 0x0du};
}

}  // namespace

// Thread affinity: QtTest main thread only.
class TestRender3dCpu : public QObject {
    Q_OBJECT

private slots:
    void meshoptVertexVectors();
    void meshoptIndexVectors();
    void meshoptFilterVectors();
    void meshoptRejectsMalformed();
    void gltfSyntheticRichGlb();
    void gltfFlatNormalsAndDefaultColor();
    void gltfSparseAccessor();
    void gltfMeshoptExtensionGlb();
    void gltfExternalFileAndJail();
    void gltfRejectsMalformed();
    void poseEvaluatorInterpolationsAndLooping();
    void poseEvaluatorSkinAndZeroAllocReuse();
    void cameraMathResolve11Channels();
    void cameraMathOrbitFreeAndRoundtrip();
    void cameraMathSceneAndDepthRange();
    void cameraMathFocalLength();
};

void TestRender3dCpu::meshoptVertexVectors() {
    // Official meshoptimizer test vectors from node_modules/meshoptimizer/meshopt_decoder.test.js
    {
        const std::vector<std::uint8_t> encoded = {
            0xa0, 0x01, 0x3f, 0x00, 0x00, 0x00, 0x58, 0x57, 0x58, 0x01, 0x26, 0x00, 0x00, 0x00, 0x01, 0x0c,
            0x00, 0x00, 0x00, 0x58, 0x01, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x3f, 0x00,
            0x00, 0x00, 0x17, 0x18, 0x17, 0x01, 0x26, 0x00, 0x00, 0x00, 0x01, 0x0c, 0x00, 0x00, 0x00, 0x17,
            0x01, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00,
        };
        const std::vector<std::uint8_t> expected = {
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 44, 1, 0, 0, 0, 0, 0, 0, 244, 1, 0, 0,
            0, 0, 44, 1, 0, 0, 0, 0, 0, 0, 244, 1, 44, 1, 44, 1, 0, 0, 0, 0, 244, 1, 244, 1,
        };
        std::vector<std::uint8_t> out(expected.size(), 0);
        std::string err;
        QVERIFY2(meshopt::decodeVertexBuffer(out, 4, 12, encoded, &err), err.c_str());
        QCOMPARE(out, expected);
    }

    {
        const std::vector<std::uint8_t> encoded = {
            0xa0, 0x00, 0x01, 0x2a, 0xaa, 0xaa, 0xaa, 0x02, 0x04, 0x44, 0x44, 0x44, 0x44, 0x44, 0x44, 0x44,
            0x03, 0x00, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10,
            0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00,
        };
        const std::vector<std::uint8_t> expected = {
            0, 0, 0, 0, 0, 1, 2, 8, 0, 2, 4, 16, 0, 3, 6, 24, 0, 4, 8, 32, 0, 5, 10, 40,
            0, 6, 12, 48, 0, 7, 14, 56, 0, 8, 16, 64, 0, 9, 18, 72, 0, 10, 20, 80, 0, 11, 22, 88,
            0, 12, 24, 96, 0, 13, 26, 104, 0, 14, 28, 112, 0, 15, 30, 120,
        };
        std::vector<std::uint8_t> out(expected.size(), 0);
        std::string err;
        QVERIFY2(meshopt::decodeVertexBuffer(out, 16, 4, encoded, &err), err.c_str());
        QCOMPARE(out, expected);
    }

    // V1 with 1-bit / control modes / 4-byte XOR-rotate channels
    {
        const std::vector<std::uint8_t> encoded = {
            0xa1, 0xee, 0xaa, 0xee, 0x00, 0x4b, 0x4b, 0x4b, 0x00, 0x00, 0x4b, 0x00, 0x00, 0x7d, 0x7d, 0x7d,
            0x00, 0x00, 0x7d, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x62, 0x00, 0x62,
        };
        const std::vector<std::uint8_t> expected = {
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 44, 1, 0, 0, 0, 0, 0, 0, 244, 1, 0, 0,
            0, 0, 44, 1, 0, 0, 0, 0, 0, 0, 244, 1, 44, 1, 44, 1, 0, 0, 0, 0, 244, 1, 244, 1,
        };
        std::vector<std::uint8_t> out(expected.size(), 0);
        std::string err;
        QVERIFY2(meshopt::decodeVertexBuffer(out, 4, 12, encoded, &err), err.c_str());
        QCOMPARE(out, expected);
    }

    // V1 2-byte delta channels
    {
        const std::vector<std::uint8_t> encoded = {
            0xa1, 0x99, 0x99, 0x01, 0x2a, 0xaa, 0xaa, 0xaa, 0x02, 0x04, 0x44, 0x44, 0x44, 0x43, 0x33, 0x33,
            0x33, 0x02, 0x06, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x02, 0x08, 0x88, 0x88, 0x88, 0x87,
            0x77, 0x77, 0x77, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0xf8, 0x00, 0xf8, 0x00, 0xf0, 0x00, 0xf0, 0x00, 0x01, 0x01,
        };
        const std::vector<std::uint16_t> expected = {
            248, 248, 240, 240, 249, 250, 243, 244, 250, 252, 246, 248, 251, 254, 249, 252,
            252, 256, 252, 256, 253, 258, 255, 260, 254, 260, 258, 264, 255, 262, 261, 268,
            256, 264, 264, 272, 257, 262, 267, 268, 258, 260, 270, 264, 259, 258, 273, 260,
            260, 256, 276, 256, 261, 254, 279, 252, 262, 252, 282, 248, 263, 250, 285, 244,
        };
        std::vector<std::uint8_t> out(16u * 8u, 0);
        std::string err;
        QVERIFY2(meshopt::decodeVertexBuffer(out, 16, 8, encoded, &err), err.c_str());
        std::vector<std::uint16_t> decoded(expected.size());
        std::memcpy(decoded.data(), out.data(), out.size());
        QCOMPARE(decoded, expected);
    }

    // V1 4-byte XOR+rotate channels
    {
        const std::vector<std::uint8_t> encoded = {
            0xa1, 0xab, 0xab, 0xfa, 0xff, 0x00, 0x02, 0x02, 0x02, 0x00, 0xa5, 0xc2, 0x3a, 0x00, 0xab, 0xf9,
            0x57, 0x00, 0x95, 0x42, 0x85, 0x00, 0xdd, 0xca, 0x6d, 0x00, 0xac, 0x1a, 0x50, 0x00, 0x5c, 0x99,
            0xfe, 0x00, 0x4d, 0x0c, 0x39, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x70, 0x00, 0x00,
            0x00, 0x00, 0x80, 0x07, 0x0c, 0x22, 0x26, 0x3b, 0x86, 0x00, 0x00, 0x12, 0x00,
        };
        const std::vector<std::uint32_t> expected = {
            0, 112, 201818112, 2252023330u, 1, 29, 1188167680, 1600748723,
            2, 126, 1739489280, 1696368920, 3, 155, 621084672, 1218163169,
        };
        std::vector<std::uint8_t> out(4u * 16u, 0);
        std::string err;
        QVERIFY2(meshopt::decodeVertexBuffer(out, 4, 16, encoded, &err), err.c_str());
        std::vector<std::uint32_t> decoded(expected.size());
        std::memcpy(decoded.data(), out.data(), out.size());
        QCOMPARE(decoded, expected);
    }
}

void TestRender3dCpu::meshoptIndexVectors() {
    // v0 16-bit & 32-bit
    {
        const std::vector<std::uint8_t> encoded = {
            0xe0, 0xf0, 0x10, 0xfe, 0xff, 0xf0, 0x0c, 0xff, 0x02, 0x02, 0x02, 0x00, 0x76, 0x87, 0x56, 0x67,
            0x78, 0xa9, 0x86, 0x65, 0x89, 0x68, 0x98, 0x01, 0x69, 0x00, 0x00,
        };
        const std::vector<std::uint16_t> expected16 = {0, 1, 2, 2, 1, 3, 4, 6, 5, 7, 8, 9};
        std::vector<std::uint8_t> out16(12u * 2u, 0);
        std::string err;
        QVERIFY2(meshopt::decodeIndexBuffer(out16, 12, 2, encoded, &err), err.c_str());
        std::vector<std::uint16_t> dec16(12);
        std::memcpy(dec16.data(), out16.data(), out16.size());
        QCOMPARE(dec16, expected16);

        const std::vector<std::uint32_t> expected32 = {0, 1, 2, 2, 1, 3, 4, 6, 5, 7, 8, 9};
        std::vector<std::uint8_t> out32(12u * 4u, 0);
        QVERIFY2(meshopt::decodeIndexBuffer(out32, 12, 4, encoded, &err), err.c_str());
        std::vector<std::uint32_t> dec32(12);
        std::memcpy(dec32.data(), out32.data(), out32.size());
        QCOMPARE(dec32, expected32);
    }

    // v1 with next=0 reset
    {
        const std::vector<std::uint8_t> encoded = {
            0xe1, 0xf0, 0x10, 0xfe, 0x1f, 0x3d, 0x00, 0x0a, 0x00, 0x76, 0x87, 0x56, 0x67, 0x78, 0xa9, 0x86,
            0x65, 0x89, 0x68, 0x98, 0x01, 0x69, 0x00, 0x00,
        };
        const std::vector<std::uint32_t> expected = {0, 1, 2, 2, 1, 3, 0, 1, 2, 2, 1, 5, 2, 1, 4};
        std::vector<std::uint8_t> out(15u * 4u, 0);
        std::string err;
        QVERIFY2(meshopt::decodeIndexBuffer(out, 15, 4, encoded, &err), err.c_str());
        std::vector<std::uint32_t> dec(15);
        std::memcpy(dec.data(), out.data(), out.size());
        QCOMPARE(dec, expected);
    }

    // v1 3-edge push
    {
        const std::vector<std::uint8_t> encoded = {
            0xe1, 0xf0, 0x20, 0x30, 0x40, 0x00, 0x76, 0x87, 0x56, 0x67, 0x78, 0xa9, 0x86, 0x65, 0x89, 0x68,
            0x98, 0x01, 0x69, 0x00, 0x00,
        };
        const std::vector<std::uint32_t> expected = {0, 1, 2, 1, 0, 3, 2, 1, 4, 0, 2, 5};
        std::vector<std::uint8_t> out(12u * 4u, 0);
        std::string err;
        QVERIFY2(meshopt::decodeIndexBuffer(out, 12, 4, encoded, &err), err.c_str());
        std::vector<std::uint32_t> dec(12);
        std::memcpy(dec.data(), out.data(), out.size());
        QCOMPARE(dec, expected);
    }

    // Index sequence (0xd1)
    {
        const std::vector<std::uint8_t> encoded = {
            0xd1, 0x00, 0x04, 0xcd, 0x01, 0x04, 0x07, 0x98, 0x1f, 0x00, 0x00, 0x00, 0x00,
        };
        const std::vector<std::uint32_t> expected = {0, 1, 51, 2, 49, 1000};
        std::vector<std::uint8_t> out(6u * 4u, 0);
        std::string err;
        QVERIFY2(meshopt::decodeIndexSequence(out, 6, 4, encoded, &err), err.c_str());
        std::vector<std::uint32_t> dec(6);
        std::memcpy(dec.data(), out.data(), out.size());
        QCOMPARE(dec, expected);
    }
}

void TestRender3dCpu::meshoptFilterVectors() {
    // OCTAHEDRAL 8-bit
    {
        const std::vector<std::uint8_t> encoded = {
            0xa0, 0x01, 0x07, 0x00, 0x00, 0x00, 0x1e, 0x01, 0x3f, 0x00, 0x00, 0x00, 0x8b, 0x8c, 0xfd, 0x00,
            0x01, 0x26, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x01, 0x7f, 0x00,
        };
        const std::vector<std::uint8_t> expected = {
            0, 1, 127, 0, 0, 159, 82, 1, 255, 1, 127, 0, 1, 130, 241, 1,
        };
        std::vector<std::uint8_t> out(16, 0);
        std::string err;
        QVERIFY2(meshopt::decodeVertexBuffer(out, 4, 4, encoded, &err), err.c_str());
        QVERIFY2(meshopt::applyFilterOct(out, 4, 4, &err), err.c_str());
        QCOMPARE(out, expected);
    }

    // OCTAHEDRAL 12-bit (stride 8)
    {
        const std::vector<std::uint8_t> encoded = {
            0xa0, 0x01, 0x0f, 0x00, 0x00, 0x00, 0x3d, 0x5a, 0x01, 0x0f, 0x00, 0x00, 0x00, 0x0e, 0x0d, 0x01,
            0x3f, 0x00, 0x00, 0x00, 0x9a, 0x99, 0x26, 0x01, 0x3f, 0x00, 0x00, 0x00, 0x0e, 0x0d, 0x0a, 0x00,
            0x00, 0x01, 0x26, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x01, 0x00, 0xff, 0x07, 0x00, 0x00,
        };
        const std::vector<std::uint16_t> expected = {
            0, 16, 32767, 0, 0, 32621, 3088, 1, 32764, 16, 471, 0, 307, 28541, 16093, 1,
        };
        std::vector<std::uint8_t> out(4u * 8u, 0);
        std::string err;
        QVERIFY2(meshopt::decodeVertexBuffer(out, 4, 8, encoded, &err), err.c_str());
        QVERIFY2(meshopt::applyFilterOct(out, 4, 8, &err), err.c_str());
        std::vector<std::uint16_t> dec(expected.size());
        std::memcpy(dec.data(), out.data(), out.size());
        QCOMPARE(dec, expected);
    }

    // QUATERNION 12-bit
    {
        const std::vector<std::uint8_t> encoded = {
            0xa0, 0x01, 0x0f, 0x00, 0x00, 0x00, 0x3d, 0x5a, 0x01, 0x0f, 0x00, 0x00, 0x00, 0x0e, 0x0d, 0x01,
            0x3f, 0x00, 0x00, 0x00, 0x9a, 0x99, 0x26, 0x01, 0x3f, 0x00, 0x00, 0x00, 0x0e, 0x0d, 0x0a, 0x00,
            0x00, 0x01, 0x2a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x01, 0x00, 0x00, 0x00, 0xfc, 0x07,
        };
        const std::vector<std::uint16_t> expected = {
            32767, 0, 11, 0, 0, 25013, 0, 21166, 11, 0, 23504, 22830, 158, 14715, 0, 29277,
        };
        std::vector<std::uint8_t> out(4u * 8u, 0);
        std::string err;
        QVERIFY2(meshopt::decodeVertexBuffer(out, 4, 8, encoded, &err), err.c_str());
        QVERIFY2(meshopt::applyFilterQuat(out, 4, 8, &err), err.c_str());
        std::vector<std::uint16_t> dec(expected.size());
        std::memcpy(dec.data(), out.data(), out.size());
        QCOMPARE(dec, expected);
    }

    // EXPONENTIAL
    {
        const std::vector<std::uint8_t> encoded = {
            0xa0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0xff, 0xf7, 0xff, 0xff, 0x02, 0xff, 0xff, 0x7f,
            0xfe,
        };
        const std::vector<std::uint32_t> expected = {0u, 0x3fc00000u, 0xc2100000u, 0x49fffffeu};
        std::vector<std::uint8_t> out(16, 0);
        std::string err;
        QVERIFY2(meshopt::decodeVertexBuffer(out, 1, 16, encoded, &err), err.c_str());
        QVERIFY2(meshopt::applyFilterExp(out, 1, 16, &err), err.c_str());
        std::vector<std::uint32_t> dec(4);
        std::memcpy(dec.data(), out.data(), out.size());
        QCOMPARE(dec, expected);
    }

    // COLOR 8-bit
    {
        const std::vector<std::uint8_t> encoded = {
            0xa0, 0x01, 0x3f, 0x00, 0x00, 0x00, 0x7e, 0x7d, 0x4c, 0x01, 0x3f, 0x00, 0x00, 0x00, 0xfd, 0xfd,
            0xfe, 0x01, 0x3f, 0x00, 0x00, 0x00, 0x83, 0x82, 0x80, 0x01, 0x3f, 0x00, 0x00, 0x00, 0x7d, 0x3f,
            0x7e, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x40, 0x7f, 0xc1,
            0xff,
        };
        const std::vector<std::uint8_t> expected = {
            254, 1, 0, 255, 0, 254, 0, 128, 1, 0, 255, 64, 102, 102, 102, 191,
        };
        std::vector<std::uint8_t> out(16, 0);
        std::string err;
        QVERIFY2(meshopt::decodeVertexBuffer(out, 4, 4, encoded, &err), err.c_str());
        QVERIFY2(meshopt::applyFilterColor(out, 4, 4, &err), err.c_str());
        QCOMPARE(out, expected);
    }
}

void TestRender3dCpu::meshoptRejectsMalformed() {
    std::vector<std::uint8_t> dst(256, 0);
    std::string err;

    // Empty / bad headers / bad strides / bad counts
    QVERIFY(!meshopt::decodeVertexBuffer(dst, 4, 12, {}, &err));
    QVERIFY(!err.empty());
    const std::vector<std::uint8_t> badMagic(40, 0xff);
    QVERIFY(!meshopt::decodeVertexBuffer(dst, 4, 12, badMagic, &err));
    QVERIFY(!meshopt::decodeVertexBuffer(dst, 4, 3, badMagic, &err));
    QVERIFY(!meshopt::decodeVertexBuffer(dst, 4, 260, badMagic, &err));
    QVERIFY(!meshopt::decodeIndexBuffer(dst, 5, 2, badMagic, &err));
    QVERIFY(!meshopt::decodeIndexBuffer(dst, 6, 3, badMagic, &err));
    QVERIFY(!meshopt::decodeIndexSequence(dst, 4, 1, badMagic, &err));

    // Unsupported version bytes
    std::vector<std::uint8_t> badVerV(40, 0);
    badVerV[0] = 0xa2;
    QVERIFY(!meshopt::decodeVertexBuffer(dst, 4, 4, badVerV, &err));
    std::vector<std::uint8_t> badVerI(30, 0);
    badVerI[0] = 0xe2;
    QVERIFY(!meshopt::decodeIndexBuffer(dst, 3, 2, badVerI, &err));
    std::vector<std::uint8_t> badVerS(10, 0);
    badVerS[0] = 0xd2;
    QVERIFY(!meshopt::decodeIndexSequence(dst, 2, 2, badVerS, &err));

    // Every single prefix truncation of valid vertex, index, and sequence payloads must fail cleanly
    const std::vector<std::uint8_t> validV = {
        0xa1, 0xee, 0xaa, 0xee, 0x00, 0x4b, 0x4b, 0x4b, 0x00, 0x00, 0x4b, 0x00, 0x00, 0x7d, 0x7d, 0x7d,
        0x00, 0x00, 0x7d, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x62, 0x00, 0x62,
    };
    for (std::size_t len = 1; len < validV.size(); ++len) {
        QVERIFY(!meshopt::decodeVertexBuffer(dst, 4, 12, std::span(validV).subspan(0, len), &err));
    }

    const std::vector<std::uint8_t> validI = {
        0xe1, 0xf0, 0x10, 0xfe, 0x1f, 0x3d, 0x00, 0x0a, 0x00, 0x76, 0x87, 0x56, 0x67, 0x78, 0xa9, 0x86,
        0x65, 0x89, 0x68, 0x98, 0x01, 0x69, 0x00, 0x00,
    };
    for (std::size_t len = 1; len < validI.size(); ++len) {
        QVERIFY(!meshopt::decodeIndexBuffer(dst, 15, 4, std::span(validI).subspan(0, len), &err));
    }

    const std::vector<std::uint8_t> validS = {
        0xd1, 0x00, 0x04, 0xcd, 0x01, 0x04, 0x07, 0x98, 0x1f, 0x00, 0x00, 0x00, 0x00,
    };
    for (std::size_t len = 1; len < validS.size(); ++len) {
        QVERIFY(!meshopt::decodeIndexSequence(dst, 6, 4, std::span(validS).subspan(0, len), &err));
    }

    // Invalid channel mode 3 in v1 tail
    auto badChannel = validV;
    badChannel.back() = 0x03;
    QVERIFY(!meshopt::decodeVertexBuffer(dst, 4, 12, badChannel, &err));

    // Destination too small
    std::vector<std::uint8_t> tiny(4, 0);
    QVERIFY(!meshopt::decodeVertexBuffer(tiny, 4, 12, validV, &err));
    QVERIFY(!meshopt::decodeIndexBuffer(tiny, 15, 4, validI, &err));
    QVERIFY(!meshopt::decodeIndexSequence(tiny, 6, 4, validS, &err));

    // Filters: bad stride & zero denominator safety
    QVERIFY(!meshopt::applyFilterOct(dst, 1, 6, &err));
    QVERIFY(!meshopt::applyFilterQuat(dst, 1, 4, &err));
    QVERIFY(!meshopt::applyFilterExp(dst, 1, 6, &err));
    std::vector<std::uint8_t> zeroOct(4, 0);
    QVERIFY(meshopt::applyFilterOct(zeroOct, 1, 4, &err));
}

void TestRender3dCpu::gltfSyntheticRichGlb() {
    std::vector<std::uint8_t> bin;

    const std::vector<float> positions = {
        0.0f, 0.0f, 0.0f,
        2.0f, 0.0f, 0.0f,
        0.0f, 2.0f, 0.0f,
    };
    const std::vector<float> normals = {
        0.0f, 0.0f, 1.0f,
        0.0f, 0.0f, 1.0f,
        0.0f, 0.0f, 1.0f,
    };
    const std::vector<float> tangents = {
        1.0f, 0.0f, 0.0f, 1.0f,
        1.0f, 0.0f, 0.0f, 1.0f,
        1.0f, 0.0f, 0.0f, 1.0f,
    };
    const std::vector<float> uvs = {0.0f, 0.0f, 1.0f, 0.0f, 0.0f, 1.0f};
    const std::vector<std::uint8_t> colorsU8 = {255, 0, 0, 0, 255, 0, 0, 0, 255};
    const std::vector<std::uint8_t> jointsU8 = {0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0};
    const std::vector<std::uint16_t> weightsU16 = {
        65535, 0, 0, 0,
        32768, 32767, 0, 0,
        65535, 0, 0, 0,
    };
    const std::vector<std::uint16_t> indices = {0, 1, 2};
    const std::vector<float> ibms = {
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 1,
    };
    const std::vector<float> animTimes = {0.0f, 2.0f};
    const std::vector<float> animTrans = {0.0f, 0.0f, 0.0f, 0.0f, 4.0f, 0.0f};
    const std::vector<std::uint8_t> png = samplePngBytes();

    const std::size_t offPos = appendBytes(bin, positions);
    const std::size_t offNorm = appendBytes(bin, normals);
    const std::size_t offTan = appendBytes(bin, tangents);
    const std::size_t offUv = appendBytes(bin, uvs);
    const std::size_t offCol = appendBytes(bin, colorsU8);
    const std::size_t offJnt = appendBytes(bin, jointsU8);
    const std::size_t offWgt = appendBytes(bin, weightsU16);
    const std::size_t offIdx = appendBytes(bin, indices);
    const std::size_t offIbm = appendBytes(bin, ibms);
    const std::size_t offTime = appendBytes(bin, animTimes);
    const std::size_t offTrans = appendBytes(bin, animTrans);
    const std::size_t offImg = appendBytes(bin, png);

    auto bv = [](std::size_t off, std::size_t len) {
        return QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(off)}, {"byteLength", static_cast<qint64>(len)}};
    };

    const QJsonObject json{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"scene", 0},
        {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0, 2, 3}}}}},
        {"buffers", QJsonArray{QJsonObject{{"byteLength", static_cast<qint64>(bin.size())}}}},
        {"bufferViews", QJsonArray{
            bv(offPos, positions.size() * 4),
            bv(offNorm, normals.size() * 4),
            bv(offTan, tangents.size() * 4),
            bv(offUv, uvs.size() * 4),
            bv(offCol, colorsU8.size()),
            bv(offJnt, jointsU8.size()),
            bv(offWgt, weightsU16.size() * 2),
            bv(offIdx, indices.size() * 2),
            bv(offIbm, ibms.size() * 4),
            bv(offTime, animTimes.size() * 4),
            bv(offTrans, animTrans.size() * 4),
            bv(offImg, png.size()),
        }},
        {"accessors", QJsonArray{
            QJsonObject{{"bufferView", 0}, {"componentType", 5126}, {"count", 3}, {"type", "VEC3"}},
            QJsonObject{{"bufferView", 1}, {"componentType", 5126}, {"count", 3}, {"type", "VEC3"}},
            QJsonObject{{"bufferView", 2}, {"componentType", 5126}, {"count", 3}, {"type", "VEC4"}},
            QJsonObject{{"bufferView", 3}, {"componentType", 5126}, {"count", 3}, {"type", "VEC2"}},
            QJsonObject{{"bufferView", 4}, {"componentType", 5121}, {"normalized", true}, {"count", 3}, {"type", "VEC3"}},
            QJsonObject{{"bufferView", 5}, {"componentType", 5121}, {"count", 3}, {"type", "VEC4"}},
            QJsonObject{{"bufferView", 6}, {"componentType", 5123}, {"normalized", true}, {"count", 3}, {"type", "VEC4"}},
            QJsonObject{{"bufferView", 7}, {"componentType", 5123}, {"count", 3}, {"type", "SCALAR"}},
            QJsonObject{{"bufferView", 8}, {"componentType", 5126}, {"count", 2}, {"type", "MAT4"}},
            QJsonObject{{"bufferView", 9}, {"componentType", 5126}, {"count", 2}, {"type", "SCALAR"}},
            QJsonObject{{"bufferView", 10}, {"componentType", 5126}, {"count", 2}, {"type", "VEC3"}},
        }},
        {"images", QJsonArray{
            QJsonObject{{"bufferView", 11}, {"mimeType", "image/png"}, {"name", "albedo"}},
        }},
        {"samplers", QJsonArray{
            QJsonObject{{"wrapS", 33071}, {"wrapT", 33648}, {"magFilter", 9728}, {"minFilter", 9985}},
        }},
        {"textures", QJsonArray{
            QJsonObject{{"source", 0}, {"sampler", 0}},
        }},
        {"materials", QJsonArray{
            QJsonObject{
                {"name", "HeroPbr"},
                {"pbrMetallicRoughness", QJsonObject{
                    {"baseColorFactor", QJsonArray{0.8, 0.6, 0.4, 0.9}},
                    {"metallicFactor", 0.25},
                    {"roughnessFactor", 0.75},
                    {"baseColorTexture", QJsonObject{
                        {"index", 0},
                        {"texCoord", 0},
                        {"extensions", QJsonObject{
                            {"KHR_texture_transform", QJsonObject{
                                {"offset", QJsonArray{0.1, 0.2}},
                                {"scale", QJsonArray{2.0, 3.0}},
                                {"rotation", 0.5},
                                {"texCoord", 1},
                            }},
                        }},
                    }},
                }},
                {"normalTexture", QJsonObject{{"index", 0}, {"scale", 0.7}}},
                {"occlusionTexture", QJsonObject{{"index", 0}, {"strength", 0.6}}},
                {"emissiveTexture", QJsonObject{{"index", 0}}},
                {"emissiveFactor", QJsonArray{0.2, 0.3, 0.4}},
                {"alphaMode", "MASK"},
                {"alphaCutoff", 0.35},
                {"doubleSided", true},
                {"extensions", QJsonObject{
                    {"KHR_materials_emissive_strength", QJsonObject{{"emissiveStrength", 4.5}}},
                }},
            },
            QJsonObject{
                {"name", "FlatUnlit"},
                {"alphaMode", "BLEND"},
                {"extensions", QJsonObject{{"KHR_materials_unlit", QJsonObject{}}}},
            },
        }},
        {"meshes", QJsonArray{
            QJsonObject{
                {"name", "TriMesh"},
                {"primitives", QJsonArray{
                    QJsonObject{
                        {"attributes", QJsonObject{
                            {"POSITION", 0},
                            {"NORMAL", 1},
                            {"TANGENT", 2},
                            {"TEXCOORD_0", 3},
                            {"COLOR_0", 4},
                            {"JOINTS_0", 5},
                            {"WEIGHTS_0", 6},
                        }},
                        {"indices", 7},
                        {"material", 0},
                    },
                }},
            },
        }},
        {"cameras", QJsonArray{
            QJsonObject{
                {"name", "MainCam"},
                {"type", "perspective"},
                {"perspective", QJsonObject{{"yfov", 0.785398}, {"aspectRatio", 1.7777}, {"znear", 0.05}, {"zfar", 500.0}}},
            },
            QJsonObject{
                {"name", "OrthoCam"},
                {"type", "orthographic"},
                {"orthographic", QJsonObject{{"xmag", 3.0}, {"ymag", 2.0}, {"znear", 0.1}, {"zfar", 100.0}}},
            },
        }},
        {"skins", QJsonArray{
            QJsonObject{
                {"name", "Armature"},
                {"joints", QJsonArray{0, 1}},
                {"inverseBindMatrices", 8},
            },
        }},
        {"nodes", QJsonArray{
            QJsonObject{{"name", "RootMesh"}, {"translation", QJsonArray{1.0, 0.0, 0.0}}, {"mesh", 0}, {"skin", 0}, {"children", QJsonArray{1}}},
            QJsonObject{{"name", "ChildJoint"}, {"translation", QJsonArray{1.0, 0.0, 0.0}}},
            QJsonObject{{"name", "Camera 2"}, {"camera", 0}, {"translation", QJsonArray{0.0, 1.0, 5.0}}},
            QJsonObject{{"camera", 1}, {"translation", QJsonArray{0.0, 0.0, 10.0}}},
        }},
        {"animations", QJsonArray{
            QJsonObject{
                {"name", "Rise"},
                {"samplers", QJsonArray{QJsonObject{{"input", 9}, {"output", 10}, {"interpolation", "LINEAR"}}}},
                {"channels", QJsonArray{QJsonObject{{"sampler", 0}, {"target", QJsonObject{{"node", 1}, {"path", "translation"}}}}}},
            },
        }},
    };

    const auto glb = packGlb(json, bin);
    const LoadModel3dResult res = loadModel3dFromBytes(glb);
    QVERIFY2(res.ok(), res.error.c_str());

    const LoadedModel3d& m = *res.model;
    QCOMPARE(m.meshes.size(), std::size_t{1});
    QCOMPARE(m.meshes[0].primitives.size(), std::size_t{1});
    const Model3dPrimitive& prim = m.meshes[0].primitives[0];
    QCOMPARE(prim.vertices.size(), std::size_t{3});
    QCOMPARE(prim.indices.size(), std::size_t{3});
    QVERIFY(prim.hasNormals);
    QVERIFY(prim.hasTangents);
    QVERIFY(prim.hasVertexColors);
    QVERIFY(prim.hasSkinning);
    QCOMPARE(prim.materialIndex, 0);
    QVERIFY(approx(prim.vertices[0].color[0], 1.0f));
    QVERIFY(approx(prim.vertices[0].color[3], 1.0f));
    QVERIFY(approx(prim.vertices[1].weights[0] + prim.vertices[1].weights[1], 1.0f, 1e-4f));

    // Materials & extensions
    QCOMPARE(m.materials.size(), std::size_t{2});
    const Model3dMaterial& mat0 = m.materials[0];
    QCOMPARE(mat0.alphaMode, Model3dAlphaMode::Mask);
    QVERIFY(approx(mat0.alphaCutoff, 0.35f));
    QVERIFY(mat0.doubleSided);
    QVERIFY(!mat0.unlit);
    QVERIFY(approx(mat0.emissiveStrength, 4.5f));
    QVERIFY(approx(mat0.normalScale, 0.7f));
    QVERIFY(approx(mat0.occlusionStrength, 0.6f));
    QCOMPARE(mat0.baseColorTex.imageIndex, 0);
    QCOMPARE(mat0.baseColorTex.texCoord, 1);  // overridden by KHR_texture_transform
    QVERIFY(mat0.baseColorTex.hasUvTransform);
    QVERIFY(approx(mat0.baseColorTex.uvTransform.offset[0], 0.1f));
    QVERIFY(approx(mat0.baseColorTex.uvTransform.scale[1], 3.0f));
    QVERIFY(approx(mat0.baseColorTex.uvTransform.rotation, 0.5f));
    QCOMPARE(mat0.baseColorTex.sampler.wrapS, kGltfWrapClampToEdge);
    QCOMPARE(mat0.baseColorTex.sampler.wrapT, kGltfWrapMirroredRepeat);
    QCOMPARE(mat0.baseColorTex.sampler.magFilter, kGltfFilterNearest);

    QCOMPARE(m.materials[1].alphaMode, Model3dAlphaMode::Blend);
    QVERIFY(m.materials[1].unlit);

    // Embedded image bytes preserved
    QCOMPARE(m.images.size(), std::size_t{1});
    QCOMPARE(m.images[0].bytes, png);
    QCOMPARE(m.images[0].mimeType, std::string("image/png"));

    // Cameras & cameraNames
    QCOMPARE(m.cameras.size(), std::size_t{2});
    QVERIFY(m.cameras[0].perspective);
    QVERIFY(!m.cameras[1].perspective);
    QCOMPARE(m.cameraNames.size(), std::size_t{2});
    QCOMPARE(m.cameraNames[0], std::string("Camera 2"));
    QCOMPARE(m.cameraNames[1], std::string("OrthoCam"));

    // Skins & animations
    QCOMPARE(m.skins.size(), std::size_t{1});
    QCOMPARE(m.skins[0].joints.size(), std::size_t{2});
    QVERIFY(approx(m.skins[0].inverseBindMatrices[1][12], -1.0f));
    QCOMPARE(m.animationNames.size(), std::size_t{1});
    QCOMPARE(m.animationNames[0], std::string("Rise"));
    QVERIFY(approx(m.animations[0].duration, 2.0f));

    // World-space bind-pose bounds: triangle (0,0,0),(2,0,0),(0,2,0) translated by (+1,0,0) -> X in [1,3], Y in [0,2], Z in [0,0]
    QVERIFY(m.bounds.valid);
    QVERIFY(approxVec3(m.bounds.min, {1.0f, 0.0f, 0.0f}));
    QVERIFY(approxVec3(m.bounds.max, {3.0f, 2.0f, 0.0f}));
    QVERIFY(approxVec3(m.bounds.center, {2.0f, 1.0f, 0.0f}));
    QVERIFY(approx(m.bounds.radius, std::sqrt(2.0f), 1e-5));
}

void TestRender3dCpu::gltfFlatNormalsAndDefaultColor() {
    std::vector<std::uint8_t> bin;
    // Two non-indexed triangles forming a 90-degree corner (XY plane + YZ plane)
    const std::vector<float> pos = {
        0.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f, 0.0f, 1.0f, 0.0f,  // normal +Z
        0.0f, 0.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f, 0.0f, 1.0f,  // normal +X
    };
    appendBytes(bin, pos);

    const QJsonObject json{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"scene", 0},
        {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0}}}}},
        {"nodes", QJsonArray{QJsonObject{{"mesh", 0}}}},
        {"meshes", QJsonArray{QJsonObject{{"primitives", QJsonArray{QJsonObject{{"attributes", QJsonObject{{"POSITION", 0}}}}}}}}},
        {"accessors", QJsonArray{QJsonObject{{"bufferView", 0}, {"componentType", 5126}, {"count", 6}, {"type", "VEC3"}}}},
        {"bufferViews", QJsonArray{QJsonObject{{"buffer", 0}, {"byteOffset", 0}, {"byteLength", static_cast<qint64>(bin.size())}}}},
        {"buffers", QJsonArray{QJsonObject{{"byteLength", static_cast<qint64>(bin.size())}}}},
    };

    const LoadModel3dResult res = loadModel3dFromBytes(packGlb(json, bin));
    QVERIFY2(res.ok(), res.error.c_str());
    const Model3dPrimitive& prim = res.model->meshes[0].primitives[0];
    QVERIFY(!prim.hasNormals);
    QVERIFY(!prim.hasVertexColors);
    QCOMPARE(prim.vertices.size(), std::size_t{6});
    QVERIFY(approxVec3(prim.vertices[0].normal, {0.0f, 0.0f, 1.0f}));
    QVERIFY(approxVec3(prim.vertices[3].normal, {1.0f, 0.0f, 0.0f}));
    QVERIFY(approx(prim.vertices[0].color[0], 1.0f));
    QVERIFY(approx(prim.vertices[0].color[1], 1.0f));
    QVERIFY(approx(prim.vertices[0].color[2], 1.0f));
    QVERIFY(approx(prim.vertices[0].color[3], 1.0f));
}

void TestRender3dCpu::gltfSparseAccessor() {
    std::vector<std::uint8_t> bin;
    const std::vector<std::uint16_t> sparseIdx = {1, 2};
    const std::vector<float> sparseVals = {3.0f, 0.0f, 0.0f, 0.0f, 4.0f, 0.0f};
    const std::size_t offIdx = appendBytes(bin, sparseIdx);
    const std::size_t offVal = appendBytes(bin, sparseVals);

    // Omitted base bufferView: vertex 0 stays (0,0,0), vertices 1 & 2 come from sparse overlay.
    const QJsonObject json{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"scene", 0},
        {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0}}}}},
        {"nodes", QJsonArray{QJsonObject{{"mesh", 0}}}},
        {"meshes", QJsonArray{QJsonObject{{"primitives", QJsonArray{QJsonObject{{"attributes", QJsonObject{{"POSITION", 0}}}}}}}}},
        {"accessors", QJsonArray{QJsonObject{
            {"componentType", 5126},
            {"count", 3},
            {"type", "VEC3"},
            {"sparse", QJsonObject{
                {"count", 2},
                {"indices", QJsonObject{{"bufferView", 0}, {"componentType", 5123}}},
                {"values", QJsonObject{{"bufferView", 1}}},
            }},
        }}},
        {"bufferViews", QJsonArray{
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(offIdx)}, {"byteLength", static_cast<qint64>(sparseIdx.size() * 2)}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(offVal)}, {"byteLength", static_cast<qint64>(sparseVals.size() * 4)}},
        }},
        {"buffers", QJsonArray{QJsonObject{{"byteLength", static_cast<qint64>(bin.size())}}}},
    };

    const LoadModel3dResult res = loadModel3dFromBytes(packGlb(json, bin));
    QVERIFY2(res.ok(), res.error.c_str());
    const auto& verts = res.model->meshes[0].primitives[0].vertices;
    QCOMPARE(verts.size(), std::size_t{3});
    QVERIFY(approxVec3(verts[0].position, {0.0f, 0.0f, 0.0f}));
    QVERIFY(approxVec3(verts[1].position, {3.0f, 0.0f, 0.0f}));
    QVERIFY(approxVec3(verts[2].position, {0.0f, 4.0f, 0.0f}));
}

void TestRender3dCpu::gltfMeshoptExtensionGlb() {
    // Pack a GLB whose vertex positions (4x12 bytes, decoded as int16/uint16 or float? Use known vector:
    // 4 vertices x 12 bytes = 48 bytes -> read as VEC3 UNSIGNED_SHORT with byteStride 12!)
    // + meshopt-compressed triangle indices (12 indices, 4 triangles using vertices 0..3? Wait:
    // Use decodeIndexBufferV1_3Edges or construct 3-vertex/4-vertex mesh with valid indices!).
    // Even better: decodeVertexBuffer_More produces 16 elements of 4 bytes -> 16 vertices of 4 bytes
    // Wait: let's use decodeVertexBuffer (4 vertices, stride 12 -> 3 uint16s at offset 0,2,4 -> VEC3 SHORT/USHORT),
    // and decodeIndexBuffer16 has indices up to 9, so let's use decodeVertexBuffer_More (16 elements, stride 4 -> VEC3 BYTE)!
    // 16 vertices with indices in 0..9 from decodeIndexBuffer16 (12 indices = 4 triangles)!
    const std::vector<std::uint8_t> encodedVerts = {
        0xa0, 0x00, 0x01, 0x2a, 0xaa, 0xaa, 0xaa, 0x02, 0x04, 0x44, 0x44, 0x44, 0x44, 0x44, 0x44, 0x44,
        0x03, 0x00, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10,
        0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00,
    };
    const std::vector<std::uint8_t> encodedIdx = {
        0xe0, 0xf0, 0x10, 0xfe, 0xff, 0xf0, 0x0c, 0xff, 0x02, 0x02, 0x02, 0x00, 0x76, 0x87, 0x56, 0x67,
        0x78, 0xa9, 0x86, 0x65, 0x89, 0x68, 0x98, 0x01, 0x69, 0x00, 0x00,
    };

    std::vector<std::uint8_t> bin;
    const std::size_t offV = appendBytes(bin, encodedVerts);
    const std::size_t offI = appendBytes(bin, encodedIdx);

    const QJsonObject json{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"extensionsUsed", QJsonArray{"EXT_meshopt_compression"}},
        {"extensionsRequired", QJsonArray{"EXT_meshopt_compression"}},
        {"scene", 0},
        {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0}}}}},
        {"nodes", QJsonArray{QJsonObject{{"mesh", 0}}}},
        {"meshes", QJsonArray{QJsonObject{{"primitives", QJsonArray{QJsonObject{
            {"attributes", QJsonObject{{"POSITION", 0}}},
            {"indices", 1},
        }}}}}},
        {"accessors", QJsonArray{
            QJsonObject{{"bufferView", 0}, {"componentType", 5121}, {"count", 16}, {"type", "VEC3"}},
            QJsonObject{{"bufferView", 1}, {"componentType", 5123}, {"count", 12}, {"type", "SCALAR"}},
        }},
        {"bufferViews", QJsonArray{
            QJsonObject{
                {"buffer", 1},
                {"byteOffset", 0},
                {"byteLength", 64},
                {"byteStride", 4},
                {"extensions", QJsonObject{
                    {"EXT_meshopt_compression", QJsonObject{
                        {"buffer", 0},
                        {"byteOffset", static_cast<qint64>(offV)},
                        {"byteLength", static_cast<qint64>(encodedVerts.size())},
                        {"byteStride", 4},
                        {"count", 16},
                        {"mode", "ATTRIBUTES"},
                        {"filter", "NONE"},
                    }},
                }},
            },
            QJsonObject{
                {"buffer", 1},
                {"byteOffset", 64},
                {"byteLength", 24},
                {"extensions", QJsonObject{
                    {"EXT_meshopt_compression", QJsonObject{
                        {"buffer", 0},
                        {"byteOffset", static_cast<qint64>(offI)},
                        {"byteLength", static_cast<qint64>(encodedIdx.size())},
                        {"byteStride", 2},
                        {"count", 12},
                        {"mode", "TRIANGLES"},
                    }},
                }},
            },
        }},
        {"buffers", QJsonArray{
            QJsonObject{{"byteLength", static_cast<qint64>(bin.size())}},
            QJsonObject{{"byteLength", 88}, {"extensions", QJsonObject{{"EXT_meshopt_compression", QJsonObject{{"fallback", true}}}}}},
        }},
    };

    const LoadModel3dResult res = loadModel3dFromBytes(packGlb(json, bin));
    QVERIFY2(res.ok(), res.error.c_str());
    const Model3dPrimitive& prim = res.model->meshes[0].primitives[0];
    // Flat-normal expansion produces 12 vertices (4 triangles)
    QCOMPARE(prim.indices.size(), std::size_t{12});
    QCOMPARE(prim.vertices.size(), std::size_t{12});
    // Triangle 0 uses vertices 0,1,2 -> positions (0,0,0), (0,1,2), (0,2,4)
    QVERIFY(approxVec3(prim.vertices[0].position, {0.0f, 0.0f, 0.0f}));
    QVERIFY(approxVec3(prim.vertices[1].position, {0.0f, 1.0f, 2.0f}));
    QVERIFY(approxVec3(prim.vertices[2].position, {0.0f, 2.0f, 4.0f}));
    // Last vertex index is 9 -> (0, 9, 18)
    QVERIFY(approxVec3(prim.vertices[11].position, {0.0f, 9.0f, 18.0f}));
}

void TestRender3dCpu::gltfExternalFileAndJail() {
    QTemporaryDir tempDir;
    QVERIFY(tempDir.isValid());
    QDir root(tempDir.path());
    QVERIFY(root.mkdir(QStringLiteral("sub")));

    const std::vector<float> pos = {0.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f, 0.0f, 1.0f, 0.0f};
    const QString binPath = root.filePath(QStringLiteral("sub/mesh.bin"));
    {
        QFile f(binPath);
        QVERIFY(f.open(QIODevice::WriteOnly));
        f.write(reinterpret_cast<const char*>(pos.data()), static_cast<qint64>(pos.size() * sizeof(float)));
    }
    const QString outsidePath = root.filePath(QStringLiteral("secret.bin"));
    {
        QFile f(outsidePath);
        QVERIFY(f.open(QIODevice::WriteOnly));
        f.write(reinterpret_cast<const char*>(pos.data()), static_cast<qint64>(pos.size() * sizeof(float)));
    }

    auto writeGltf = [&](const QString& path, const QString& uri) {
        const QJsonObject json{
            {"asset", QJsonObject{{"version", "2.0"}}},
            {"scene", 0},
            {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0}}}}},
            {"nodes", QJsonArray{QJsonObject{{"mesh", 0}}}},
            {"meshes", QJsonArray{QJsonObject{{"primitives", QJsonArray{QJsonObject{{"attributes", QJsonObject{{"POSITION", 0}}}}}}}}},
            {"accessors", QJsonArray{QJsonObject{{"bufferView", 0}, {"componentType", 5126}, {"count", 3}, {"type", "VEC3"}}}},
            {"bufferViews", QJsonArray{QJsonObject{{"buffer", 0}, {"byteOffset", 0}, {"byteLength", 36}}}},
            {"buffers", QJsonArray{QJsonObject{{"uri", uri}, {"byteLength", 36}}}},
        };
        QFile f(path);
        QVERIFY(f.open(QIODevice::WriteOnly));
        f.write(QJsonDocument(json).toJson(QJsonDocument::Compact));
    };

    // Valid relative external buffer inside parent directory
    const QString okGltf = root.filePath(QStringLiteral("sub/ok.gltf"));
    writeGltf(okGltf, QStringLiteral("mesh.bin"));
    const LoadModel3dResult okRes = loadModel3dFromFile(okGltf);
    QVERIFY2(okRes.ok(), okRes.error.c_str());
    QVERIFY(okRes.model->bounds.valid);

    // Path traversal escaping parent directory must be rejected
    const QString escapeGltf = root.filePath(QStringLiteral("sub/escape.gltf"));
    writeGltf(escapeGltf, QStringLiteral("../secret.bin"));
    const LoadModel3dResult escRes = loadModel3dFromFile(escapeGltf);
    QVERIFY(!escRes.ok());
    QVERIFY(!escRes.error.empty());
}

void TestRender3dCpu::gltfRejectsMalformed() {
    // Empty input
    QVERIFY(!loadModel3dFromBytes({}).ok());

    // Truncated GLB header
    const std::vector<std::uint8_t> badGlb = {0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 100, 0, 0, 0};
    QVERIFY(!loadModel3dFromBytes(badGlb).ok());

    // Cyclic node graph must fail
    const QJsonObject cyclic{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"nodes", QJsonArray{
            QJsonObject{{"children", QJsonArray{1}}},
            QJsonObject{{"children", QJsonArray{0}}},
        }},
    };
    const QByteArray cyclicBytes = QJsonDocument(cyclic).toJson(QJsonDocument::Compact);
    const LoadModel3dResult cycRes = loadModel3dFromBytes(
        std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t*>(cyclicBytes.constData()),
                                      static_cast<std::size_t>(cyclicBytes.size())));
    QVERIFY(!cycRes.ok());

    // Out-of-bounds triangle index must fail
    std::vector<std::uint8_t> bin;
    const std::vector<float> pos = {0, 0, 0, 1, 0, 0, 0, 1, 0};
    const std::vector<std::uint16_t> badIdx = {0, 1, 99};
    const std::size_t offPos = appendBytes(bin, pos);
    const std::size_t offIdx = appendBytes(bin, badIdx);
    const QJsonObject oobJson{
        {"asset", QJsonObject{{"version", "2.0"}}},
        {"scene", 0},
        {"scenes", QJsonArray{QJsonObject{{"nodes", QJsonArray{0}}}}},
        {"nodes", QJsonArray{QJsonObject{{"mesh", 0}}}},
        {"meshes", QJsonArray{QJsonObject{{"primitives", QJsonArray{QJsonObject{
            {"attributes", QJsonObject{{"POSITION", 0}}},
            {"indices", 1},
        }}}}}},
        {"accessors", QJsonArray{
            QJsonObject{{"bufferView", 0}, {"componentType", 5126}, {"count", 3}, {"type", "VEC3"}},
            QJsonObject{{"bufferView", 1}, {"componentType", 5123}, {"count", 3}, {"type", "SCALAR"}},
        }},
        {"bufferViews", QJsonArray{
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(offPos)}, {"byteLength", 36}},
            QJsonObject{{"buffer", 0}, {"byteOffset", static_cast<qint64>(offIdx)}, {"byteLength", 6}},
        }},
        {"buffers", QJsonArray{QJsonObject{{"byteLength", static_cast<qint64>(bin.size())}}}},
    };
    QVERIFY(!loadModel3dFromBytes(packGlb(oobJson, bin)).ok());
}

void TestRender3dCpu::poseEvaluatorInterpolationsAndLooping() {
    LoadedModel3d model{};
    model.nodes.resize(3);
    model.nodes[0].name = "Parent";
    model.nodes[0].translation = {1.0f, 0.0f, 0.0f};
    model.nodes[0].children = {1};
    model.nodes[1].name = "Child";
    model.nodes[2].name = "CubicNode";
    model.roots = {0, 2};

    // Clip 1: "step_slide" (STEP on node 0 X: 0->10 at t=0, 20 at t=2; LINEAR rotation on node 1: 0 -> 90 deg Z)
    Model3dAnimation anim1{};
    anim1.name = "step_slide";
    anim1.duration = 2.0f;
    {
        Model3dAnimChannel ch{};
        ch.node = 0;
        ch.path = Model3dAnimPath::Translation;
        ch.interpolation = Model3dAnimInterp::Step;
        ch.times = {0.0f, 2.0f};
        ch.values = {10.0f, 0.0f, 0.0f, 20.0f, 0.0f, 0.0f};
        anim1.channels.push_back(std::move(ch));
    }
    {
        // Use negated 90-deg quaternion to verify shortest-path SLERP
        const float half = static_cast<float>(std::numbers::pi * 0.25);
        Model3dAnimChannel ch{};
        ch.node = 1;
        ch.path = Model3dAnimPath::Rotation;
        ch.interpolation = Model3dAnimInterp::Linear;
        ch.times = {0.0f, 2.0f};
        ch.values = {0.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f, -std::sin(half), -std::cos(half)};
        anim1.channels.push_back(std::move(ch));
    }

    // Clip 2: "cubic_rise" (CUBICSPLINE on node 2 Y: v0=0, b0=0, v1=4, a1=0 over [0, 2] -> at t=1, h01(0.5)=0.5 -> Y=2.0)
    Model3dAnimation anim2{};
    anim2.name = "cubic_rise";
    anim2.duration = 2.0f;
    {
        Model3dAnimChannel ch{};
        ch.node = 2;
        ch.path = Model3dAnimPath::Translation;
        ch.interpolation = Model3dAnimInterp::CubicSpline;
        ch.times = {0.0f, 2.0f};
        // Key 0: [in(0,0,0), val(0,0,0), out(0,3,0)], Key 1: [in(0,3,0), val(0,4,0), out(0,0,0)]
        // At s=0.5, dt=2: h00=0.5, h10=0.125, h01=0.5, h11=-0.125
        // y(0.5) = 0.5*0 + 0.125*2*3 + 0.5*4 + (-0.125)*2*3 = 0.75 + 2.0 - 0.75 = 2.0
        // At s=0.25, dt=2: h00=0.84375, h10=0.140625, h01=0.15625, h11=-0.046875
        // y(0.25) = 0 + 0.140625*6 + 0.15625*4 - 0.046875*6 = 0.84375 + 0.625 - 0.28125 = 1.1875
        ch.values = {
            0, 0, 0, 0, 0, 0, 0, 3, 0,
            0, 3, 0, 0, 4, 0, 0, 0, 0,
        };
        anim2.channels.push_back(std::move(ch));
    }

    model.animations.push_back(std::move(anim1));
    model.animations.push_back(std::move(anim2));

    Model3dPose pose{};

    // Named clip "step_slide" at t=1.0: node 0 stays at 10 (STEP), node 1 rotated 45 deg Z, node 2 stays at bind (0,0,0)
    QVERIFY(evaluatePose(model, 1.0, "step_slide", false, 1.0f, pose));
    QVERIFY(approx(pose.worldMatrices[0][12], 10.0f));
    const float cos45 = std::cos(static_cast<float>(std::numbers::pi * 0.25));
    const float sin45 = std::sin(static_cast<float>(std::numbers::pi * 0.25));
    QVERIFY(approx(pose.worldMatrices[1][0], cos45, 1e-4f));
    QVERIFY(approx(pose.worldMatrices[1][1], sin45, 1e-4f));
    QVERIFY(approx(pose.worldMatrices[2][13], 0.0f));

    // Clamp (loop=false) past end (t=5.0 -> clamped to 2.0)
    QVERIFY(evaluatePose(model, 5.0, "step_slide", false, 1.0f, pose));
    QVERIFY(approx(pose.worldMatrices[0][12], 20.0f));

    // Loop (loop=true) wraps t=2.5 with speed=2.0 -> scaled 5.0 -> mod 2.0 = 1.0 -> STEP holds 10.0
    QVERIFY(evaluatePose(model, 2.5, "step_slide", true, 2.0f, pose));
    QVERIFY(approx(pose.worldMatrices[0][12], 10.0f));

    // Empty clipName evaluates ALL clips simultaneously; check CUBICSPLINE at t=0.5 (s=0.25) -> Y = 1.1875
    QVERIFY(evaluatePose(model, 0.5, "", false, 1.0f, pose));
    QVERIFY(approx(pose.worldMatrices[0][12], 10.0f));
    QVERIFY(approx(pose.worldMatrices[2][13], 1.1875f, 1e-5f));

    // Unknown clipName returns false and falls back to bind pose (node 0 X = 1.0)
    QVERIFY(!evaluatePose(model, 1.0, "does_not_exist", false, 1.0f, pose));
    QVERIFY(approx(pose.worldMatrices[0][12], 1.0f));
}

void TestRender3dCpu::poseEvaluatorSkinAndZeroAllocReuse() {
    LoadedModel3d model{};
    model.nodes.resize(2);
    model.nodes[0].translation = {2.0f, 0.0f, 0.0f};
    model.nodes[0].children = {1};
    model.nodes[1].translation = {0.0f, 3.0f, 0.0f};
    model.roots = {0};

    Model3dSkin skin{};
    skin.joints = {0, 1};
    // Inverse bind matrix of joint 1 cancels bind world position (2, 3, 0)
    Mat4 ibm1 = identityMat4();
    ibm1[12] = -2.0f;
    ibm1[13] = -3.0f;
    skin.inverseBindMatrices = {identityMat4(), ibm1};
    model.skins.push_back(std::move(skin));

    Model3dAnimation anim{};
    anim.name = "move";
    anim.duration = 1.0f;
    Model3dAnimChannel ch{};
    ch.node = 1;
    ch.path = Model3dAnimPath::Translation;
    ch.interpolation = Model3dAnimInterp::Linear;
    ch.times = {0.0f, 1.0f};
    ch.values = {0.0f, 3.0f, 0.0f, 0.0f, 5.0f, 0.0f};
    anim.channels.push_back(std::move(ch));
    model.animations.push_back(std::move(anim));

    Model3dPose pose{};
    evaluateBindPose(model, pose);
    // At bind pose, joint 1 world * ibm1 == identity
    QVERIFY(approxMat4(pose.skinJointMatrices[0][1], identityMat4()));

    // Capture backing buffer addresses to confirm steady-state reuse performs zero reallocations.
    const Mat4* worldPtr = pose.worldMatrices.data();
    const Mat4* skinPtr = pose.skinJointMatrices[0].data();
    const auto* transPtr = pose.scratchTranslation.data();

    QVERIFY(evaluatePose(model, 1.0, "move", false, 1.0f, pose));
    // At t=1, joint 1 moved +2 in Y from bind -> joint matrix translates by (0, +2, 0)
    QVERIFY(approx(pose.skinJointMatrices[0][1][12], 0.0f));
    QVERIFY(approx(pose.skinJointMatrices[0][1][13], 2.0f));
    QVERIFY(approx(pose.skinJointMatrices[0][1][14], 0.0f));

    QCOMPARE(pose.worldMatrices.data(), worldPtr);
    QCOMPARE(pose.skinJointMatrices[0].data(), skinPtr);
    QCOMPARE(pose.scratchTranslation.data(), transPtr);
}

void TestRender3dCpu::cameraMathResolve11Channels() {
    schema::ClipModel3DCamera freeAuthored{};
    freeAuthored.mode = schema::ClipModel3DCameraMode::Free;
    freeAuthored.azimuthDeg = 45.0;
    freeAuthored.elevationDeg = 20.0;
    freeAuthored.fovDeg = 40.0;
    freeAuthored.zoom = 1.5;
    freeAuthored.position = std::array<double, 3>{1.0, 2.0, 3.0};
    freeAuthored.target = std::array<double, 3>{0.0, 1.0, 0.0};
    freeAuthored.rollDeg = 5.0;

    scene::AnimationSample sample{};
    sample.cameraAzimuth = 10.0;
    sample.cameraElevation = -5.0;
    sample.cameraZoom = 2.0;
    sample.cameraFov = -5.0;
    sample.cameraPosX = 1.0;
    sample.cameraPosY = -1.0;
    sample.cameraPosZ = 2.0;
    sample.cameraTargetX = 0.5;
    sample.cameraTargetY = 0.25;
    sample.cameraTargetZ = -1.0;
    sample.cameraRoll = 10.0;

    const ResolvedCamera3d resolvedFree = resolveModel3dCamera(freeAuthored, sample);
    QCOMPARE(resolvedFree.mode, schema::ClipModel3DCameraMode::Free);
    QVERIFY(approx(resolvedFree.azimuthDeg, 55.0));
    QVERIFY(approx(resolvedFree.elevationDeg, 15.0));
    QVERIFY(approx(resolvedFree.zoom, 3.0));
    QVERIFY(approx(resolvedFree.fovDeg, 35.0));
    QVERIFY(approxVec3d(resolvedFree.position, {2.0, 1.0, 5.0}));
    QVERIFY(approxVec3d(resolvedFree.target, {0.5, 1.25, -1.0}));
    QVERIFY(approx(resolvedFree.rollDeg, 15.0));

    // Orbit mode leaves free fields as authored (ignores cameraPos*/cameraTarget*/cameraRoll)
    schema::ClipModel3DCamera orbitAuthored = freeAuthored;
    orbitAuthored.mode = schema::ClipModel3DCameraMode::Orbit;
    const ResolvedCamera3d resolvedOrbit = resolveModel3dCamera(orbitAuthored, sample);
    QVERIFY(approxVec3d(resolvedOrbit.position, {1.0, 2.0, 3.0}));
    QVERIFY(approxVec3d(resolvedOrbit.target, {0.0, 1.0, 0.0}));
    QVERIFY(approx(resolvedOrbit.rollDeg, 5.0));

    // Free mode defaults when position/target/rollDeg are omitted
    schema::ClipModel3DCamera defaultFree{};
    defaultFree.mode = schema::ClipModel3DCameraMode::Free;
    defaultFree.fovDeg = 45.0;
    defaultFree.zoom = 1.0;
    const ResolvedCamera3d resolvedDefault = resolveModel3dCamera(defaultFree, scene::AnimationSample{});
    QVERIFY(approxVec3d(resolvedDefault.position, {0.0, 1.6, 5.0}));
    QVERIFY(approxVec3d(resolvedDefault.target, {0.0, 1.0, 0.0}));
    QVERIFY(approx(resolvedDefault.rollDeg, 0.0));
}

void TestRender3dCpu::cameraMathOrbitFreeAndRoundtrip() {
    // Basis tests matching packages/timeline/tests/model3d.freeCamera.test.ts
    {
        const CameraBasis3d b = freeCameraBasis({0.0, 0.0, 5.0}, {0.0, 0.0, 0.0}, 0.0);
        QVERIFY(approxVec3d(b.forward, {0.0, 0.0, -1.0}));
        QVERIFY(approxVec3d(b.right, {1.0, 0.0, 0.0}));
        QVERIFY(approxVec3d(b.up, {0.0, 1.0, 0.0}));
    }
    {
        // Positive roll turns the horizon clockwise: world +Y projects to (+sin(30), +cos(30))
        const CameraBasis3d rolled = freeCameraBasis({0.0, 0.0, 5.0}, {0.0, 0.0, 0.0}, 30.0);
        QVERIFY(approx(rolled.right[1], 0.5, 1e-6));
        QVERIFY(approx(rolled.up[1], std::cos(30.0 * std::numbers::pi / 180.0), 1e-6));
    }
    {
        // Degenerate straight-up & coincident eye==target
        const CameraBasis3d upLook = freeCameraBasis({0.0, 0.0, 0.0}, {0.0, 5.0, 0.0}, 0.0);
        QVERIFY(approxVec3d(upLook.forward, {0.0, 1.0, 0.0}));
        QVERIFY(approxVec3d(upLook.right, {1.0, 0.0, 0.0}));
        const CameraBasis3d samePt = freeCameraBasis({1.0, 2.0, 3.0}, {1.0, 2.0, 3.0}, 0.0);
        QVERIFY(approxVec3d(samePt.forward, {0.0, 0.0, -1.0}));
    }

    // Clip planes outside vs inside bounding sphere
    {
        const ClipPlanes3d outside = computeFreeClipPlanes(10.0, 1.0);
        QVERIFY(approx(outside.nearPlane, 6.0));
        QVERIFY(approx(outside.farPlane, 14.0));

        const ClipPlanes3d inside = computeFreeClipPlanes(0.5, 2.0);
        QVERIFY(approx(inside.farPlane, 8.5));
        QVERIFY(approx(inside.nearPlane, 8.5 / 1000.0));
    }

    // Orbit -> Free conversion roundtrip matches view matrix & eye to 1e-5
    Model3dBounds bounds{};
    bounds.min = {-1.0f, 0.0f, -1.0f};
    bounds.max = {1.0f, 2.0f, 1.0f};
    bounds.center = {0.0f, 1.0f, 0.0f};
    bounds.radius = std::sqrt(3.0f);
    bounds.valid = true;

    ResolvedCamera3d orbitCam{};
    orbitCam.mode = schema::ClipModel3DCameraMode::Orbit;
    orbitCam.azimuthDeg = 35.0;
    orbitCam.elevationDeg = 22.0;
    orbitCam.fovDeg = 42.0;
    orbitCam.zoom = 1.25;
    orbitCam.targetOffset = {0.2, -0.1, 0.3};

    constexpr double kAspect = 16.0 / 9.0;
    const CameraMatrices3d orbitMats = computeOrbitCameraMatrices(orbitCam, bounds, kAspect);
    const ResolvedCamera3d converted = orbitCameraToFree(orbitCam, bounds, kAspect);
    QCOMPARE(converted.mode, schema::ClipModel3DCameraMode::Free);
    QVERIFY(approx(converted.rollDeg, 0.0));
    // Orbit fields preserved on conversion
    QVERIFY(approx(converted.azimuthDeg, 35.0));
    QVERIFY(approx(converted.zoom, 1.25));

    const CameraMatrices3d freeMats = computeFreeCameraMatrices(converted, bounds, kAspect);
    QVERIFY(approxVec3(orbitMats.eye, freeMats.eye, 1e-5f));
    QVERIFY(approxMat4(orbitMats.view, freeMats.view, 1e-5f));
    // Projection X/Y focal scales match exactly (near/far policies differ slightly between orbit and free)
    QVERIFY(approx(orbitMats.projection[0], freeMats.projection[0], 1e-5));
    QVERIFY(approx(orbitMats.projection[5], freeMats.projection[5], 1e-5));

    // Pin against exact TypeScript reference output from packages/timeline/src/model3d.ts
    QVERIFY(approxVec3d(converted.position, {2.2562627792706773, 2.3484278596228396, 3.236647589553418}, 1e-6));
    QVERIFY(approxVec3d(converted.target, {0.2, 0.9, 0.3}, 1e-6));
    const CameraBasis3d refBasis = freeCameraBasis(converted.position, converted.target, 0.0);
    QVERIFY(approxVec3d(refBasis.forward, {-0.5318108111446445, -0.37460659341591196, -0.7595045499001312}, 1e-6));
    QVERIFY(approxVec3d(refBasis.right, {0.8191520442889917, 0.0, -0.5735764363510459}, 1e-6));
    QVERIFY(approxVec3d(refBasis.up, {-0.21486551488510397, 0.9271838545667872, -0.3068597568007794}, 1e-6));
}

void TestRender3dCpu::cameraMathSceneAndDepthRange() {
    LoadedModel3d model{};
    model.cameras.resize(2);
    model.cameras[0].name = "CamA";
    model.cameras[0].perspective = true;
    model.cameras[0].yfovRad = static_cast<float>(60.0 * std::numbers::pi / 180.0);
    model.cameras[0].znear = 0.2f;
    model.cameras[0].zfar = 200.0f;

    model.cameras[1].name = "Ortho 1";
    model.cameras[1].perspective = false;
    model.cameras[1].xmag = 4.0f;
    model.cameras[1].ymag = 2.0f;
    model.cameras[1].znear = 0.5f;
    model.cameras[1].zfar = 50.0f;

    model.nodes.resize(2);
    model.nodes[0].name = "Hero Camera";
    model.nodes[0].camera = 0;
    model.nodes[0].translation = {0.0f, 0.0f, 5.0f};
    model.nodes[1].name = "TopOrtho";
    model.nodes[1].camera = 1;
    model.nodes[1].translation = {0.0f, 0.0f, 10.0f};
    model.roots = {0, 1};

    Model3dBounds bounds{};
    bounds.min = {-1.0f, -1.0f, -1.0f};
    bounds.max = {1.0f, 1.0f, 1.0f};
    bounds.center = {0.0f, 0.0f, 0.0f};
    bounds.radius = std::sqrt(3.0f);
    bounds.valid = true;

    Model3dPose pose{};
    evaluateBindPose(model, pose);

    // Match by sanitized name ("Hero_Camera" matches "Hero Camera")
    const CameraMatrices3d persp = computeSceneCameraMatrices(model, pose, "Hero_Camera", bounds, 2.0);
    QVERIFY(persp.valid);
    QVERIFY(persp.perspective);
    QVERIFY(approxVec3(persp.eye, {0.0f, 0.0f, 5.0f}));
    QVERIFY(approx(persp.view[14], -5.0f));
    const float expectedFy = static_cast<float>(1.0 / std::tan(30.0 * std::numbers::pi / 180.0));
    QVERIFY(approx(persp.projection[5], expectedFy, 1e-4f));
    QVERIFY(approx(persp.projection[0], expectedFy * 0.5f, 1e-4f));

    // Match orthographic camera by camera definition name
    const CameraMatrices3d ortho = computeSceneCameraMatrices(model, pose, "Ortho 1", bounds, 1.5);
    QVERIFY(ortho.valid);
    QVERIFY(!ortho.perspective);
    QVERIFY(approx(ortho.projection[0], 0.25f));
    QVERIFY(approx(ortho.projection[5], 0.5f));

    // Unknown camera returns valid == false
    QVERIFY(!computeSceneCameraMatrices(model, pose, "MissingCam", bounds, 1.0).valid);

    // Depth range: box [-1,1]^3 viewed from (0,0,5) looking down -Z has view-space Z in [-6, -4]
    // -> distances [4, 6], span = 2, 2% pad = 0.04 -> near = 3.96, far = 6.04
    const DepthRange3d dr = computeDepthRange(persp.view, bounds);
    QVERIFY(dr.valid);
    QVERIFY(approx(dr.nearDepth, 3.96f, 1e-5f));
    QVERIFY(approx(dr.farDepth, 6.04f, 1e-5f));

    // Box completely behind camera (eye at (0,0,-5) looking down -Z -> box at z in [-1,1] has viewZ in [+4, +6] -> maxD = -4 <= 0)
    Mat4 behindView = identityMat4();
    behindView[14] = 5.0f;
    QVERIFY(!computeDepthRange(behindView, bounds).valid);
}

void TestRender3dCpu::cameraMathFocalLength() {
    // 12 mm on 24 mm vertical sensor => 2 * atan(12 / 12) = 90 deg
    QVERIFY(approx(focalLengthMmToFovDeg(12.0), 90.0, 1e-6));
    QVERIFY(approx(fovDegToFocalLengthMm(90.0), 12.0, 1e-6));

    // 50 mm lens => ~26.99146656 deg
    const double fov50 = focalLengthMmToFovDeg(50.0);
    QVERIFY(approx(fov50, 26.99146656, 1e-5));
    QVERIFY(approx(fovDegToFocalLengthMm(fov50), 50.0, 1e-6));
}

QTEST_MAIN(TestRender3dCpu)
#include "tst_render3d_cpu.moc"
