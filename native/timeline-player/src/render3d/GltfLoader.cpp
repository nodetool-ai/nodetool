#include "render3d/GltfLoader.h"

#include "render3d/MeshoptDecode.h"
#include "render3d/PoseEvaluator.h"

#include <QByteArray>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonParseError>
#include <QJsonValue>
#include <QUrl>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <vector>

namespace nt::render3d {

namespace {

constexpr std::uint32_t kGlbMagic = 0x46546c67u;       // "glTF"
constexpr std::uint32_t kGlbChunkJson = 0x4e4f534au;   // "JSON"
constexpr std::uint32_t kGlbChunkBin = 0x004e4942u;    // "BIN\0"

constexpr std::size_t kMaxBuffers = 1024u;
constexpr std::size_t kMaxBufferViews = 65536u;
constexpr std::size_t kMaxAccessors = 65536u;
constexpr std::size_t kMaxImages = 4096u;
constexpr std::size_t kMaxSkins = 1024u;
constexpr std::size_t kMaxJointsPerSkin = 4096u;
constexpr std::size_t kMaxAnimations = 4096u;
constexpr int kMaxNodeDepth = 512;

// glTF 2.0 accessor component types
constexpr int kCompByte = 5120;
constexpr int kCompUByte = 5121;
constexpr int kCompShort = 5122;
constexpr int kCompUShort = 5123;
constexpr int kCompUInt = 5125;
constexpr int kCompFloat = 5126;

LoadModel3dResult makeError(std::string message) {
    LoadModel3dResult r{};
    r.error = std::move(message);
    return r;
}

std::uint32_t readU32LE(const std::uint8_t* p) noexcept {
    return static_cast<std::uint32_t>(p[0]) |
           (static_cast<std::uint32_t>(p[1]) << 8u) |
           (static_cast<std::uint32_t>(p[2]) << 16u) |
           (static_cast<std::uint32_t>(p[3]) << 24u);
}

bool checkedMul(std::size_t a, std::size_t b, std::size_t& out) noexcept {
    if (a != 0 && b > std::numeric_limits<std::size_t>::max() / a) {
        return false;
    }
    out = a * b;
    return true;
}

bool readNonNegativeInt(const QJsonValue& val, std::size_t& out) noexcept {
    if (!val.isDouble()) {
        return false;
    }
    const double d = val.toDouble();
    if (!std::isfinite(d) || d < 0.0 || std::floor(d) != d ||
        d > static_cast<double>(std::numeric_limits<std::size_t>::max())) {
        return false;
    }
    out = static_cast<std::size_t>(d);
    return true;
}

int componentByteSize(int componentType) noexcept {
    switch (componentType) {
        case kCompByte:
        case kCompUByte:
            return 1;
        case kCompShort:
        case kCompUShort:
            return 2;
        case kCompUInt:
        case kCompFloat:
            return 4;
        default:
            return 0;
    }
}

int accessorTypeComponentCount(const QString& type) noexcept {
    if (type == QLatin1StringView("SCALAR")) return 1;
    if (type == QLatin1StringView("VEC2")) return 2;
    if (type == QLatin1StringView("VEC3")) return 3;
    if (type == QLatin1StringView("VEC4")) return 4;
    if (type == QLatin1StringView("MAT2")) return 4;
    if (type == QLatin1StringView("MAT3")) return 9;
    if (type == QLatin1StringView("MAT4")) return 16;
    return 0;
}

float readComponentAsFloat(const std::uint8_t* ptr, int componentType, bool normalized) noexcept {
    switch (componentType) {
        case kCompByte: {
            std::int8_t v = 0;
            std::memcpy(&v, ptr, 1u);
            if (normalized) {
                return std::max(static_cast<float>(v) / 127.0f, -1.0f);
            }
            return static_cast<float>(v);
        }
        case kCompUByte: {
            const std::uint8_t v = *ptr;
            return normalized ? (static_cast<float>(v) / 255.0f) : static_cast<float>(v);
        }
        case kCompShort: {
            std::int16_t v = 0;
            std::memcpy(&v, ptr, 2u);
            if (normalized) {
                return std::max(static_cast<float>(v) / 32767.0f, -1.0f);
            }
            return static_cast<float>(v);
        }
        case kCompUShort: {
            std::uint16_t v = 0;
            std::memcpy(&v, ptr, 2u);
            return normalized ? (static_cast<float>(v) / 65535.0f) : static_cast<float>(v);
        }
        case kCompUInt: {
            std::uint32_t v = 0;
            std::memcpy(&v, ptr, 4u);
            return static_cast<float>(v);
        }
        case kCompFloat: {
            float v = 0.0f;
            std::memcpy(&v, ptr, 4u);
            return v;
        }
        default:
            return 0.0f;
    }
}

bool readComponentAsUInt(const std::uint8_t* ptr, int componentType, std::uint32_t& out) noexcept {
    switch (componentType) {
        case kCompUByte:
            out = static_cast<std::uint32_t>(*ptr);
            return true;
        case kCompUShort: {
            std::uint16_t v = 0;
            std::memcpy(&v, ptr, 2u);
            out = static_cast<std::uint32_t>(v);
            return true;
        }
        case kCompUInt: {
            std::uint32_t v = 0;
            std::memcpy(&v, ptr, 4u);
            out = v;
            return true;
        }
        default:
            return false;
    }
}

std::string detectImageMimeType(const std::vector<std::uint8_t>& bytes, const QString& uriHint) {
    if (bytes.size() >= 8u &&
        bytes[0] == 0x89u && bytes[1] == 0x50u && bytes[2] == 0x4eu && bytes[3] == 0x47u) {
        return "image/png";
    }
    if (bytes.size() >= 3u && bytes[0] == 0xffu && bytes[1] == 0xd8u && bytes[2] == 0xffu) {
        return "image/jpeg";
    }
    if (bytes.size() >= 12u &&
        bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F' &&
        bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P') {
        return "image/webp";
    }
    const QString lower = uriHint.toLower();
    if (lower.endsWith(QLatin1StringView(".png"))) return "image/png";
    if (lower.endsWith(QLatin1StringView(".jpg")) || lower.endsWith(QLatin1StringView(".jpeg"))) {
        return "image/jpeg";
    }
    if (lower.endsWith(QLatin1StringView(".webp"))) return "image/webp";
    return {};
}

bool decodeDataUri(const QString& uri,
                   std::vector<std::uint8_t>& outBytes,
                   std::string* outMimeType,
                   std::string& error) {
    if (!uri.startsWith(QLatin1StringView("data:"))) {
        error = "invalid data URI";
        return false;
    }
    const qsizetype comma = uri.indexOf(QLatin1Char(','));
    if (comma < 0) {
        error = "malformed data URI (missing comma)";
        return false;
    }
    const QString header = uri.mid(5, comma - 5);
    const bool isBase64 = header.endsWith(QLatin1StringView(";base64"));
    if (outMimeType != nullptr) {
        const QString mime = isBase64 ? header.left(header.size() - 7) : header;
        const qsizetype semi = mime.indexOf(QLatin1Char(';'));
        *outMimeType = (semi >= 0 ? mime.left(semi) : mime).toStdString();
    }
    const QByteArray payload = uri.mid(comma + 1).toUtf8();
    if (isBase64) {
        // Quick upper-bound check before allocating decoded buffer.
        const std::size_t approxDecoded = (static_cast<std::size_t>(payload.size()) / 4u) * 3u + 3u;
        if (approxDecoded > kMaxModel3dFileBytes + 4u) {
            error = "data URI exceeds maximum allowed file size";
            return false;
        }
        const QByteArray decoded = QByteArray::fromBase64(payload);
        if (static_cast<std::size_t>(decoded.size()) > kMaxModel3dFileBytes) {
            error = "decoded data URI exceeds maximum allowed file size";
            return false;
        }
        outBytes.resize(static_cast<std::size_t>(decoded.size()));
        if (!outBytes.empty()) {
            std::memcpy(outBytes.data(), decoded.constData(), outBytes.size());
        }
        return true;
    }
    const QByteArray unescaped = QByteArray::fromPercentEncoding(payload);
    if (static_cast<std::size_t>(unescaped.size()) > kMaxModel3dFileBytes) {
        error = "data URI exceeds maximum allowed file size";
        return false;
    }
    outBytes.resize(static_cast<std::size_t>(unescaped.size()));
    if (!outBytes.empty()) {
        std::memcpy(outBytes.data(), unescaped.constData(), outBytes.size());
    }
    return true;
}

bool readJailedExternalFile(const QString& baseDir,
                            const QString& uri,
                            std::vector<std::uint8_t>& outBytes,
                            std::string& error) {
    if (baseDir.isEmpty()) {
        error = "external URI cannot be resolved without a base directory";
        return false;
    }
    if (uri.isEmpty() || uri.contains(QLatin1Char(':')) || uri.contains(QLatin1Char('\\')) ||
        uri.startsWith(QLatin1Char('/'))) {
        error = "rejected non-relative or schemed external URI";
        return false;
    }
    const QString decodedRel = QUrl::fromPercentEncoding(uri.toUtf8());
    if (decodedRel.isEmpty() || decodedRel.contains(QLatin1Char('\0')) ||
        decodedRel.contains(QLatin1Char('\\')) || QDir::isAbsolutePath(decodedRel)) {
        error = "rejected unsafe external URI path";
        return false;
    }

    const QString canonicalBase = QFileInfo(baseDir).canonicalFilePath();
    if (canonicalBase.isEmpty()) {
        error = "invalid base directory for external URI";
        return false;
    }

    const QString candidatePath = QDir(canonicalBase).filePath(decodedRel);
    const QFileInfo candidateInfo(candidatePath);
    if (!candidateInfo.exists() || !candidateInfo.isFile()) {
        error = "external glTF resource not found: " + uri.toStdString();
        return false;
    }
    const QString canonicalTarget = candidateInfo.canonicalFilePath();
    const QString basePrefix = canonicalBase.endsWith(QLatin1Char('/'))
                                   ? canonicalBase
                                   : (canonicalBase + QLatin1Char('/'));
    if (!canonicalTarget.startsWith(basePrefix)) {
        error = "external glTF resource escapes parent directory: " + uri.toStdString();
        return false;
    }
    if (candidateInfo.size() < 0 ||
        static_cast<std::uint64_t>(candidateInfo.size()) > static_cast<std::uint64_t>(kMaxModel3dFileBytes)) {
        error = "external glTF resource exceeds size limit";
        return false;
    }

    QFile file(canonicalTarget);
    if (!file.open(QIODevice::ReadOnly)) {
        error = "failed to open external glTF resource: " + uri.toStdString();
        return false;
    }
    const QByteArray data = file.readAll();
    if (static_cast<std::size_t>(data.size()) > kMaxModel3dFileBytes) {
        error = "external glTF resource exceeds size limit";
        return false;
    }
    outBytes.resize(static_cast<std::size_t>(data.size()));
    if (!outBytes.empty()) {
        std::memcpy(outBytes.data(), data.constData(), outBytes.size());
    }
    return true;
}

struct ResolvedBufferView {
    int bufferIndex = -1;
    std::size_t byteOffset = 0;
    std::size_t byteLength = 0;
    std::size_t byteStride = 0;
    bool hasOwnedData = false;
    std::vector<std::uint8_t> ownedData;
    bool valid = false;
};

struct AccessorDef {
    int bufferView = -1;
    std::size_t byteOffset = 0;
    int componentType = 0;
    bool normalized = false;
    std::size_t count = 0;
    int componentCount = 0;
    bool hasSparse = false;
    std::size_t sparseCount = 0;
    int sparseIndicesView = -1;
    std::size_t sparseIndicesOffset = 0;
    int sparseIndicesCompType = 0;
    int sparseValuesView = -1;
    std::size_t sparseValuesOffset = 0;
};

struct LoaderContext {
    std::vector<std::vector<std::uint8_t>> buffers;
    std::vector<ResolvedBufferView> bufferViews;
    std::vector<AccessorDef> accessors;
    std::vector<Model3dSampler> samplers;
    std::vector<std::pair<int, int>> textures;  // (imageIndex, samplerIndex)
    std::size_t totalVertices = 0;
    std::size_t totalIndices = 0;

    bool getBufferViewSpan(int bvIdx, std::span<const std::uint8_t>& outSpan, std::size_t& outStride) const noexcept {
        if (bvIdx < 0 || static_cast<std::size_t>(bvIdx) >= bufferViews.size()) {
            return false;
        }
        const ResolvedBufferView& bv = bufferViews[static_cast<std::size_t>(bvIdx)];
        if (!bv.valid) {
            return false;
        }
        outStride = bv.byteStride;
        if (bv.hasOwnedData) {
            outSpan = std::span<const std::uint8_t>(bv.ownedData.data(), bv.ownedData.size());
            return true;
        }
        if (bv.bufferIndex < 0 || static_cast<std::size_t>(bv.bufferIndex) >= buffers.size()) {
            return false;
        }
        const auto& buf = buffers[static_cast<std::size_t>(bv.bufferIndex)];
        if (bv.byteOffset > buf.size() || bv.byteLength > buf.size() - bv.byteOffset) {
            return false;
        }
        outSpan = std::span<const std::uint8_t>(buf.data() + bv.byteOffset, bv.byteLength);
        return true;
    }

    bool readAccessorFloats(int accIdx,
                            int expectedComponents,
                            std::vector<float>& out,
                            std::string& error) const {
        if (accIdx < 0 || static_cast<std::size_t>(accIdx) >= accessors.size()) {
            error = "accessor index out of range";
            return false;
        }
        const AccessorDef& acc = accessors[static_cast<std::size_t>(accIdx)];
        if (expectedComponents > 0 && acc.componentCount != expectedComponents) {
            error = "accessor type component count mismatch";
            return false;
        }
        const int compBytes = componentByteSize(acc.componentType);
        if (compBytes == 0 || acc.componentCount <= 0) {
            error = "invalid accessor componentType or type";
            return false;
        }
        std::size_t totalFloats = 0;
        if (!checkedMul(acc.count, static_cast<std::size_t>(acc.componentCount), totalFloats)) {
            error = "accessor element count overflow";
            return false;
        }
        const std::size_t elemBytes = static_cast<std::size_t>(compBytes) * static_cast<std::size_t>(acc.componentCount);
        out.assign(totalFloats, 0.0f);

        if (acc.bufferView >= 0 && acc.count > 0u) {
            std::span<const std::uint8_t> viewSpan;
            std::size_t viewStride = 0;
            if (!getBufferViewSpan(acc.bufferView, viewSpan, viewStride)) {
                error = "accessor references invalid bufferView";
                return false;
            }
            const std::size_t stride = (viewStride > 0u) ? viewStride : elemBytes;
            if (stride < elemBytes) {
                error = "bufferView byteStride smaller than accessor element size";
                return false;
            }
            std::size_t lastOffset = 0;
            if (!checkedMul(acc.count - 1u, stride, lastOffset) ||
                acc.byteOffset > viewSpan.size() ||
                lastOffset > viewSpan.size() - acc.byteOffset ||
                elemBytes > viewSpan.size() - acc.byteOffset - lastOffset) {
                error = "accessor exceeds bufferView bounds";
                return false;
            }
            for (std::size_t i = 0; i < acc.count; ++i) {
                const std::uint8_t* base = viewSpan.data() + acc.byteOffset + i * stride;
                for (int c = 0; c < acc.componentCount; ++c) {
                    out[i * static_cast<std::size_t>(acc.componentCount) + static_cast<std::size_t>(c)] =
                        readComponentAsFloat(base + static_cast<std::size_t>(c) * static_cast<std::size_t>(compBytes),
                                             acc.componentType,
                                             acc.normalized);
                }
            }
        }

        if (acc.hasSparse && acc.sparseCount > 0u) {
            if (acc.sparseCount > acc.count) {
                error = "sparse accessor count exceeds accessor count";
                return false;
            }
            std::span<const std::uint8_t> idxSpan;
            std::size_t idxViewStride = 0;
            if (!getBufferViewSpan(acc.sparseIndicesView, idxSpan, idxViewStride)) {
                error = "sparse accessor invalid indices bufferView";
                return false;
            }
            const int idxCompBytes = componentByteSize(acc.sparseIndicesCompType);
            if (idxCompBytes == 0 ||
                (acc.sparseIndicesCompType != kCompUByte &&
                 acc.sparseIndicesCompType != kCompUShort &&
                 acc.sparseIndicesCompType != kCompUInt)) {
                error = "sparse accessor invalid indices componentType";
                return false;
            }
            std::size_t idxBytesNeeded = 0;
            if (!checkedMul(acc.sparseCount, static_cast<std::size_t>(idxCompBytes), idxBytesNeeded) ||
                acc.sparseIndicesOffset > idxSpan.size() ||
                idxBytesNeeded > idxSpan.size() - acc.sparseIndicesOffset) {
                error = "sparse accessor indices exceed bufferView bounds";
                return false;
            }

            std::span<const std::uint8_t> valSpan;
            std::size_t valViewStride = 0;
            if (!getBufferViewSpan(acc.sparseValuesView, valSpan, valViewStride)) {
                error = "sparse accessor invalid values bufferView";
                return false;
            }
            std::size_t valBytesNeeded = 0;
            if (!checkedMul(acc.sparseCount, elemBytes, valBytesNeeded) ||
                acc.sparseValuesOffset > valSpan.size() ||
                valBytesNeeded > valSpan.size() - acc.sparseValuesOffset) {
                error = "sparse accessor values exceed bufferView bounds";
                return false;
            }

            for (std::size_t k = 0; k < acc.sparseCount; ++k) {
                std::uint32_t targetIdx = 0;
                const std::uint8_t* idxPtr =
                    idxSpan.data() + acc.sparseIndicesOffset + k * static_cast<std::size_t>(idxCompBytes);
                if (!readComponentAsUInt(idxPtr, acc.sparseIndicesCompType, targetIdx) ||
                    static_cast<std::size_t>(targetIdx) >= acc.count) {
                    error = "sparse accessor index out of bounds";
                    return false;
                }
                const std::uint8_t* valPtr = valSpan.data() + acc.sparseValuesOffset + k * elemBytes;
                for (int c = 0; c < acc.componentCount; ++c) {
                    out[static_cast<std::size_t>(targetIdx) * static_cast<std::size_t>(acc.componentCount) +
                        static_cast<std::size_t>(c)] =
                        readComponentAsFloat(valPtr + static_cast<std::size_t>(c) * static_cast<std::size_t>(compBytes),
                                             acc.componentType,
                                             acc.normalized);
                }
            }
        }
        return true;
    }

    bool readAccessorU32Scalar(int accIdx, std::vector<std::uint32_t>& out, std::string& error) const {
        if (accIdx < 0 || static_cast<std::size_t>(accIdx) >= accessors.size()) {
            error = "index accessor out of range";
            return false;
        }
        const AccessorDef& acc = accessors[static_cast<std::size_t>(accIdx)];
        if (acc.componentCount != 1) {
            error = "index accessor must be SCALAR";
            return false;
        }
        if (acc.componentType != kCompUByte && acc.componentType != kCompUShort && acc.componentType != kCompUInt) {
            error = "index accessor must have unsigned integer componentType";
            return false;
        }
        const std::size_t compBytes = static_cast<std::size_t>(componentByteSize(acc.componentType));
        out.assign(acc.count, 0u);
        if (acc.bufferView >= 0 && acc.count > 0u) {
            std::span<const std::uint8_t> viewSpan;
            std::size_t viewStride = 0;
            if (!getBufferViewSpan(acc.bufferView, viewSpan, viewStride)) {
                error = "index accessor references invalid bufferView";
                return false;
            }
            const std::size_t stride = (viewStride > 0u) ? viewStride : compBytes;
            if (stride < compBytes) {
                error = "index bufferView byteStride too small";
                return false;
            }
            std::size_t lastOffset = 0;
            if (!checkedMul(acc.count - 1u, stride, lastOffset) ||
                acc.byteOffset > viewSpan.size() ||
                lastOffset > viewSpan.size() - acc.byteOffset ||
                compBytes > viewSpan.size() - acc.byteOffset - lastOffset) {
                error = "index accessor exceeds bufferView bounds";
                return false;
            }
            for (std::size_t i = 0; i < acc.count; ++i) {
                const std::uint8_t* p = viewSpan.data() + acc.byteOffset + i * stride;
                if (!readComponentAsUInt(p, acc.componentType, out[i])) {
                    error = "failed to decode index value";
                    return false;
                }
            }
        }
        return true;
    }

    bool readAccessorJointsVec4(int accIdx,
                                std::vector<std::array<std::uint16_t, 4>>& out,
                                std::string& error) const {
        if (accIdx < 0 || static_cast<std::size_t>(accIdx) >= accessors.size()) {
            error = "JOINTS_0 accessor out of range";
            return false;
        }
        const AccessorDef& acc = accessors[static_cast<std::size_t>(accIdx)];
        if (acc.componentCount != 4 ||
            (acc.componentType != kCompUByte && acc.componentType != kCompUShort)) {
            error = "JOINTS_0 accessor must be VEC4 UNSIGNED_BYTE or UNSIGNED_SHORT";
            return false;
        }
        const std::size_t compBytes = static_cast<std::size_t>(componentByteSize(acc.componentType));
        const std::size_t elemBytes = compBytes * 4u;
        out.assign(acc.count, std::array<std::uint16_t, 4>{0, 0, 0, 0});
        if (acc.bufferView >= 0 && acc.count > 0u) {
            std::span<const std::uint8_t> viewSpan;
            std::size_t viewStride = 0;
            if (!getBufferViewSpan(acc.bufferView, viewSpan, viewStride)) {
                error = "JOINTS_0 accessor invalid bufferView";
                return false;
            }
            const std::size_t stride = (viewStride > 0u) ? viewStride : elemBytes;
            if (stride < elemBytes) {
                error = "JOINTS_0 bufferView byteStride too small";
                return false;
            }
            std::size_t lastOffset = 0;
            if (!checkedMul(acc.count - 1u, stride, lastOffset) ||
                acc.byteOffset > viewSpan.size() ||
                lastOffset > viewSpan.size() - acc.byteOffset ||
                elemBytes > viewSpan.size() - acc.byteOffset - lastOffset) {
                error = "JOINTS_0 accessor exceeds bufferView bounds";
                return false;
            }
            for (std::size_t i = 0; i < acc.count; ++i) {
                const std::uint8_t* p = viewSpan.data() + acc.byteOffset + i * stride;
                for (std::size_t c = 0; c < 4u; ++c) {
                    std::uint32_t j = 0;
                    readComponentAsUInt(p + c * compBytes, acc.componentType, j);
                    out[i][c] = static_cast<std::uint16_t>(j);
                }
            }
        }
        return true;
    }

    Model3dTextureRef parseTextureRef(const QJsonObject& obj) const {
        Model3dTextureRef ref{};
        if (obj.isEmpty()) {
            return ref;
        }
        const int texIdx = obj.value(QLatin1StringView("index")).toInt(-1);
        if (texIdx < 0 || static_cast<std::size_t>(texIdx) >= textures.size()) {
            return ref;
        }
        const auto [imgIdx, sampIdx] = textures[static_cast<std::size_t>(texIdx)];
        ref.imageIndex = imgIdx;
        ref.texCoord = obj.value(QLatin1StringView("texCoord")).toInt(0);
        if (sampIdx >= 0 && static_cast<std::size_t>(sampIdx) < samplers.size()) {
            ref.sampler = samplers[static_cast<std::size_t>(sampIdx)];
        }

        const QJsonObject exts = obj.value(QLatin1StringView("extensions")).toObject();
        const QJsonValue ttVal = exts.value(QLatin1StringView("KHR_texture_transform"));
        if (ttVal.isObject()) {
            const QJsonObject tt = ttVal.toObject();
            ref.hasUvTransform = true;
            const QJsonArray offArr = tt.value(QLatin1StringView("offset")).toArray();
            if (offArr.size() >= 2) {
                ref.uvTransform.offset = {
                    static_cast<float>(offArr[0].toDouble(0.0)),
                    static_cast<float>(offArr[1].toDouble(0.0)),
                };
            }
            const QJsonArray scaleArr = tt.value(QLatin1StringView("scale")).toArray();
            if (scaleArr.size() >= 2) {
                ref.uvTransform.scale = {
                    static_cast<float>(scaleArr[0].toDouble(1.0)),
                    static_cast<float>(scaleArr[1].toDouble(1.0)),
                };
            }
            ref.uvTransform.rotation = static_cast<float>(tt.value(QLatin1StringView("rotation")).toDouble(0.0));
            if (tt.contains(QLatin1StringView("texCoord"))) {
                ref.texCoord = tt.value(QLatin1StringView("texCoord")).toInt(ref.texCoord);
            }
        }
        return ref;
    }
};

std::array<float, 3> normalize3(const std::array<float, 3>& v) noexcept {
    const float lenSq = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    if (!(lenSq > 1e-12f)) {
        return {0.0f, 0.0f, 1.0f};
    }
    const float inv = 1.0f / std::sqrt(lenSq);
    return {v[0] * inv, v[1] * inv, v[2] * inv};
}

std::array<float, 3> computeTriangleNormal(const std::array<float, 3>& p0,
                                           const std::array<float, 3>& p1,
                                           const std::array<float, 3>& p2) noexcept {
    const float e1x = p1[0] - p0[0];
    const float e1y = p1[1] - p0[1];
    const float e1z = p1[2] - p0[2];
    const float e2x = p2[0] - p0[0];
    const float e2y = p2[1] - p0[1];
    const float e2z = p2[2] - p0[2];
    return normalize3({
        e1y * e2z - e1z * e2y,
        e1z * e2x - e1x * e2z,
        e1x * e2y - e1y * e2x,
    });
}

void collectCameraNamesRecursive(const LoadedModel3d& model,
                                 int nodeIdx,
                                 int depth,
                                 std::vector<std::string>& outNames) {
    if (depth > kMaxNodeDepth || nodeIdx < 0 || static_cast<std::size_t>(nodeIdx) >= model.nodes.size()) {
        return;
    }
    const Model3dNode& node = model.nodes[static_cast<std::size_t>(nodeIdx)];
    if (node.camera >= 0 && static_cast<std::size_t>(node.camera) < model.cameras.size()) {
        const std::string& camName = model.cameras[static_cast<std::size_t>(node.camera)].name;
        outNames.push_back(!node.name.empty() ? node.name : camName);
    }
    for (int child : node.children) {
        collectCameraNamesRecursive(model, child, depth + 1, outNames);
    }
}

void accumulateBoundsRecursive(const LoadedModel3d& model,
                               const Model3dPose& pose,
                               int nodeIdx,
                               int depth,
                               bool& hasAnyPoint,
                               std::array<float, 3>& minPt,
                               std::array<float, 3>& maxPt) noexcept {
    if (depth > kMaxNodeDepth || nodeIdx < 0 || static_cast<std::size_t>(nodeIdx) >= model.nodes.size()) {
        return;
    }
    const auto idx = static_cast<std::size_t>(nodeIdx);
    const Model3dNode& node = model.nodes[idx];
    if (node.mesh >= 0 && static_cast<std::size_t>(node.mesh) < model.meshes.size()) {
        const Mat4& world = pose.worldMatrices[idx];
        const Model3dMesh& mesh = model.meshes[static_cast<std::size_t>(node.mesh)];
        for (const Model3dPrimitive& prim : mesh.primitives) {
            for (const Model3dVertex& v : prim.vertices) {
                const float vx = v.position[0];
                const float vy = v.position[1];
                const float vz = v.position[2];
                const float wx = world[0] * vx + world[4] * vy + world[8] * vz + world[12];
                const float wy = world[1] * vx + world[5] * vy + world[9] * vz + world[13];
                const float wz = world[2] * vx + world[6] * vy + world[10] * vz + world[14];
                if (!std::isfinite(wx) || !std::isfinite(wy) || !std::isfinite(wz)) {
                    continue;
                }
                if (!hasAnyPoint) {
                    minPt = {wx, wy, wz};
                    maxPt = {wx, wy, wz};
                    hasAnyPoint = true;
                } else {
                    minPt[0] = std::min(minPt[0], wx);
                    minPt[1] = std::min(minPt[1], wy);
                    minPt[2] = std::min(minPt[2], wz);
                    maxPt[0] = std::max(maxPt[0], wx);
                    maxPt[1] = std::max(maxPt[1], wy);
                    maxPt[2] = std::max(maxPt[2], wz);
                }
            }
        }
    }
    for (int child : node.children) {
        accumulateBoundsRecursive(model, pose, child, depth + 1, hasAnyPoint, minPt, maxPt);
    }
}

bool checkNodeHierarchyAcyclic(const std::vector<Model3dNode>& nodes,
                               int nodeIdx,
                               int depth,
                               std::vector<std::uint8_t>& state,
                               std::string& error) {
    if (depth > kMaxNodeDepth) {
        error = "glTF node hierarchy exceeds maximum depth";
        return false;
    }
    if (nodeIdx < 0 || static_cast<std::size_t>(nodeIdx) >= nodes.size()) {
        error = "glTF node child index out of range";
        return false;
    }
    const auto idx = static_cast<std::size_t>(nodeIdx);
    if (state[idx] == 1u) {
        error = "glTF node hierarchy contains a cycle";
        return false;
    }
    if (state[idx] == 2u) {
        return true;
    }
    state[idx] = 1u;
    for (int child : nodes[idx].children) {
        if (!checkNodeHierarchyAcyclic(nodes, child, depth + 1, state, error)) {
            return false;
        }
    }
    state[idx] = 2u;
    return true;
}

}  // namespace

LoadModel3dResult loadModel3dFromBytes(std::span<const std::uint8_t> bytes, const QString& baseDir) {
    if (bytes.empty()) {
        return makeError("glTF input is empty");
    }
    if (bytes.size() > kMaxModel3dFileBytes) {
        return makeError("glTF input exceeds 128 MiB limit");
    }

    std::span<const std::uint8_t> jsonSpan = bytes;
    std::span<const std::uint8_t> binSpan{};
    bool hasBinChunk = false;

    if (bytes.size() >= 12u && readU32LE(bytes.data()) == kGlbMagic) {
        const std::uint32_t version = readU32LE(bytes.data() + 4u);
        const std::uint32_t totalLength = readU32LE(bytes.data() + 8u);
        if (version != 2u) {
            return makeError("unsupported GLB version (only glTF 2.0 is supported)");
        }
        if (totalLength < 12u || static_cast<std::size_t>(totalLength) > bytes.size()) {
            return makeError("GLB header length is invalid or truncated");
        }
        std::size_t offset = 12u;
        bool foundJson = false;
        while (offset + 8u <= static_cast<std::size_t>(totalLength)) {
            const std::uint32_t chunkLen = readU32LE(bytes.data() + offset);
            const std::uint32_t chunkType = readU32LE(bytes.data() + offset + 4u);
            offset += 8u;
            if (static_cast<std::size_t>(chunkLen) > static_cast<std::size_t>(totalLength) - offset) {
                return makeError("GLB chunk length exceeds file bounds");
            }
            if (!foundJson) {
                if (chunkType != kGlbChunkJson) {
                    return makeError("first GLB chunk must be JSON");
                }
                jsonSpan = bytes.subspan(offset, chunkLen);
                foundJson = true;
            } else if (chunkType == kGlbChunkBin && !hasBinChunk) {
                binSpan = bytes.subspan(offset, chunkLen);
                hasBinChunk = true;
            }
            offset += chunkLen;
        }
        if (!foundJson) {
            return makeError("GLB contains no JSON chunk");
        }
    }

    QJsonParseError parseError{};
    const QJsonDocument doc = QJsonDocument::fromJson(
        QByteArray::fromRawData(reinterpret_cast<const char*>(jsonSpan.data()),
                                static_cast<qsizetype>(jsonSpan.size())),
        &parseError);
    if (parseError.error != QJsonParseError::NoError || !doc.isObject()) {
        return makeError("glTF JSON parse error: " + parseError.errorString().toStdString());
    }

    const QJsonObject rootObj = doc.object();
    const QJsonObject assetObj = rootObj.value(QLatin1StringView("asset")).toObject();
    const QString assetVersion = assetObj.value(QLatin1StringView("version")).toString();
    if (!assetVersion.startsWith(QLatin1StringView("2."))) {
        return makeError("unsupported or missing glTF asset.version");
    }

    LoaderContext ctx{};
    std::string error;

    // 1. Buffers
    const QJsonArray buffersArr = rootObj.value(QLatin1StringView("buffers")).toArray();
    if (static_cast<std::size_t>(buffersArr.size()) > kMaxBuffers) {
        return makeError("glTF buffer count exceeds safety limit");
    }
    ctx.buffers.resize(static_cast<std::size_t>(buffersArr.size()));
    for (qsizetype i = 0; i < buffersArr.size(); ++i) {
        const QJsonObject bufObj = buffersArr[i].toObject();
        std::size_t byteLength = 0;
        if (!readNonNegativeInt(bufObj.value(QLatin1StringView("byteLength")), byteLength) ||
            byteLength > kMaxModel3dFileBytes) {
            return makeError("invalid glTF buffer byteLength");
        }
        const QString uri = bufObj.value(QLatin1StringView("uri")).toString();
        auto& dstBuf = ctx.buffers[static_cast<std::size_t>(i)];
        if (!uri.isEmpty()) {
            if (uri.startsWith(QLatin1StringView("data:"))) {
                if (!decodeDataUri(uri, dstBuf, nullptr, error)) {
                    return makeError(error);
                }
            } else {
                if (!readJailedExternalFile(baseDir, uri, dstBuf, error)) {
                    return makeError(error);
                }
            }
            if (dstBuf.size() < byteLength) {
                return makeError("glTF buffer data shorter than declared byteLength");
            }
        } else if (i == 0 && hasBinChunk) {
            if (binSpan.size() < byteLength) {
                return makeError("GLB BIN chunk shorter than buffers[0].byteLength");
            }
            dstBuf.assign(binSpan.begin(), binSpan.begin() + static_cast<std::ptrdiff_t>(byteLength));
        } else {
            const QJsonObject exts = bufObj.value(QLatin1StringView("extensions")).toObject();
            const QJsonObject meshoptExt = exts.value(QLatin1StringView("EXT_meshopt_compression")).toObject();
            if (!meshoptExt.value(QLatin1StringView("fallback")).toBool(false)) {
                return makeError("glTF buffer has no uri and is not GLB BIN chunk");
            }
            // Fallback placeholder buffer: intentionally left empty.
        }
    }

    // 2. BufferViews (including EXT_meshopt_compression)
    const QJsonArray bvArr = rootObj.value(QLatin1StringView("bufferViews")).toArray();
    if (static_cast<std::size_t>(bvArr.size()) > kMaxBufferViews) {
        return makeError("glTF bufferView count exceeds safety limit");
    }
    ctx.bufferViews.resize(static_cast<std::size_t>(bvArr.size()));
    for (qsizetype i = 0; i < bvArr.size(); ++i) {
        const QJsonObject bvObj = bvArr[i].toObject();
        ResolvedBufferView& bv = ctx.bufferViews[static_cast<std::size_t>(i)];

        const QJsonObject exts = bvObj.value(QLatin1StringView("extensions")).toObject();
        const QJsonValue meshoptVal = exts.value(QLatin1StringView("EXT_meshopt_compression"));
        if (meshoptVal.isObject()) {
            const QJsonObject ext = meshoptVal.toObject();
            const int srcBufIdx = ext.value(QLatin1StringView("buffer")).toInt(-1);
            std::size_t srcOffset = 0;
            std::size_t srcLength = 0;
            std::size_t byteStride = 0;
            std::size_t count = 0;
            if (srcBufIdx < 0 || static_cast<std::size_t>(srcBufIdx) >= ctx.buffers.size()) {
                return makeError("EXT_meshopt_compression buffer index out of range");
            }
            if (ext.contains(QLatin1StringView("byteOffset")) &&
                !readNonNegativeInt(ext.value(QLatin1StringView("byteOffset")), srcOffset)) {
                return makeError("EXT_meshopt_compression invalid byteOffset");
            }
            if (!readNonNegativeInt(ext.value(QLatin1StringView("byteLength")), srcLength) ||
                !readNonNegativeInt(ext.value(QLatin1StringView("byteStride")), byteStride) ||
                !readNonNegativeInt(ext.value(QLatin1StringView("count")), count)) {
                return makeError("EXT_meshopt_compression missing or invalid byteLength/byteStride/count");
            }
            const auto& srcBuf = ctx.buffers[static_cast<std::size_t>(srcBufIdx)];
            if (srcOffset > srcBuf.size() || srcLength > srcBuf.size() - srcOffset) {
                return makeError("EXT_meshopt_compression compressed range exceeds buffer bounds");
            }
            std::size_t decodedBytes = 0;
            if (!checkedMul(count, byteStride, decodedBytes) || decodedBytes > kMaxModel3dFileBytes) {
                return makeError("EXT_meshopt_compression decoded size exceeds safety limit");
            }

            bv.ownedData.resize(decodedBytes);
            const std::span<const std::uint8_t> compressed(srcBuf.data() + srcOffset, srcLength);
            const std::span<std::uint8_t> decoded(bv.ownedData.data(), bv.ownedData.size());
            const QString mode = ext.value(QLatin1StringView("mode")).toString();
            const QString filter = ext.value(QLatin1StringView("filter")).toString(QStringLiteral("NONE"));

            bool ok = false;
            if (mode == QLatin1StringView("ATTRIBUTES")) {
                ok = meshopt::decodeVertexBuffer(decoded, count, byteStride, compressed, &error);
                if (ok && filter != QLatin1StringView("NONE") && !filter.isEmpty()) {
                    if (filter == QLatin1StringView("OCTAHEDRAL")) {
                        ok = meshopt::applyFilterOct(decoded, count, byteStride, &error);
                    } else if (filter == QLatin1StringView("QUATERNION")) {
                        ok = meshopt::applyFilterQuat(decoded, count, byteStride, &error);
                    } else if (filter == QLatin1StringView("EXPONENTIAL")) {
                        ok = meshopt::applyFilterExp(decoded, count, byteStride, &error);
                    } else if (filter == QLatin1StringView("COLOR")) {
                        ok = meshopt::applyFilterColor(decoded, count, byteStride, &error);
                    } else {
                        return makeError("EXT_meshopt_compression unknown filter: " + filter.toStdString());
                    }
                }
            } else if (mode == QLatin1StringView("TRIANGLES")) {
                ok = meshopt::decodeIndexBuffer(decoded, count, byteStride, compressed, &error);
            } else if (mode == QLatin1StringView("INDICES")) {
                ok = meshopt::decodeIndexSequence(decoded, count, byteStride, compressed, &error);
            } else {
                return makeError("EXT_meshopt_compression unknown mode: " + mode.toStdString());
            }
            if (!ok) {
                return makeError("EXT_meshopt_compression decode failed: " + error);
            }

            bv.hasOwnedData = true;
            bv.byteLength = decodedBytes;
            bv.byteStride = bvObj.contains(QLatin1StringView("byteStride"))
                                ? static_cast<std::size_t>(std::max(0, bvObj.value(QLatin1StringView("byteStride")).toInt(0)))
                                : byteStride;
            bv.valid = true;
            continue;
        }

        const int bufIdx = bvObj.value(QLatin1StringView("buffer")).toInt(-1);
        std::size_t byteOffset = 0;
        std::size_t byteLength = 0;
        if (bufIdx < 0 || static_cast<std::size_t>(bufIdx) >= ctx.buffers.size()) {
            return makeError("glTF bufferView buffer index out of range");
        }
        if (bvObj.contains(QLatin1StringView("byteOffset")) &&
            !readNonNegativeInt(bvObj.value(QLatin1StringView("byteOffset")), byteOffset)) {
            return makeError("glTF bufferView invalid byteOffset");
        }
        if (!readNonNegativeInt(bvObj.value(QLatin1StringView("byteLength")), byteLength)) {
            return makeError("glTF bufferView invalid byteLength");
        }
        std::size_t byteStride = 0;
        if (bvObj.contains(QLatin1StringView("byteStride")) &&
            !readNonNegativeInt(bvObj.value(QLatin1StringView("byteStride")), byteStride)) {
            return makeError("glTF bufferView invalid byteStride");
        }

        const auto& buf = ctx.buffers[static_cast<std::size_t>(bufIdx)];
        if (buf.empty() && byteLength > 0u) {
            // Fallback placeholder buffer without data; leave valid = false.
            continue;
        }
        if (byteOffset > buf.size() || byteLength > buf.size() - byteOffset) {
            return makeError("glTF bufferView exceeds buffer bounds");
        }
        bv.bufferIndex = bufIdx;
        bv.byteOffset = byteOffset;
        bv.byteLength = byteLength;
        bv.byteStride = byteStride;
        bv.valid = true;
    }

    // 3. Accessors
    const QJsonArray accArr = rootObj.value(QLatin1StringView("accessors")).toArray();
    if (static_cast<std::size_t>(accArr.size()) > kMaxAccessors) {
        return makeError("glTF accessor count exceeds safety limit");
    }
    ctx.accessors.resize(static_cast<std::size_t>(accArr.size()));
    for (qsizetype i = 0; i < accArr.size(); ++i) {
        const QJsonObject accObj = accArr[i].toObject();
        AccessorDef& acc = ctx.accessors[static_cast<std::size_t>(i)];
        acc.bufferView = accObj.value(QLatin1StringView("bufferView")).toInt(-1);
        if (accObj.contains(QLatin1StringView("byteOffset")) &&
            !readNonNegativeInt(accObj.value(QLatin1StringView("byteOffset")), acc.byteOffset)) {
            return makeError("glTF accessor invalid byteOffset");
        }
        acc.componentType = accObj.value(QLatin1StringView("componentType")).toInt(0);
        acc.normalized = accObj.value(QLatin1StringView("normalized")).toBool(false);
        if (!readNonNegativeInt(accObj.value(QLatin1StringView("count")), acc.count)) {
            return makeError("glTF accessor invalid count");
        }
        acc.componentCount = accessorTypeComponentCount(accObj.value(QLatin1StringView("type")).toString());
        if (componentByteSize(acc.componentType) == 0 || acc.componentCount == 0) {
            return makeError("glTF accessor has invalid componentType or type");
        }

        const QJsonValue sparseVal = accObj.value(QLatin1StringView("sparse"));
        if (sparseVal.isObject()) {
            const QJsonObject sparseObj = sparseVal.toObject();
            acc.hasSparse = true;
            if (!readNonNegativeInt(sparseObj.value(QLatin1StringView("count")), acc.sparseCount)) {
                return makeError("glTF sparse accessor invalid count");
            }
            const QJsonObject idxObj = sparseObj.value(QLatin1StringView("indices")).toObject();
            acc.sparseIndicesView = idxObj.value(QLatin1StringView("bufferView")).toInt(-1);
            if (idxObj.contains(QLatin1StringView("byteOffset")) &&
                !readNonNegativeInt(idxObj.value(QLatin1StringView("byteOffset")), acc.sparseIndicesOffset)) {
                return makeError("glTF sparse accessor invalid indices byteOffset");
            }
            acc.sparseIndicesCompType = idxObj.value(QLatin1StringView("componentType")).toInt(0);

            const QJsonObject valObj = sparseObj.value(QLatin1StringView("values")).toObject();
            acc.sparseValuesView = valObj.value(QLatin1StringView("bufferView")).toInt(-1);
            if (valObj.contains(QLatin1StringView("byteOffset")) &&
                !readNonNegativeInt(valObj.value(QLatin1StringView("byteOffset")), acc.sparseValuesOffset)) {
                return makeError("glTF sparse accessor invalid values byteOffset");
            }
        }
    }

    auto model = std::make_unique<LoadedModel3d>();

    // 4. Images (kept as encoded bytes + mimeType; GPU/QImage decode is Phase 2)
    const QJsonArray imgArr = rootObj.value(QLatin1StringView("images")).toArray();
    if (static_cast<std::size_t>(imgArr.size()) > kMaxImages) {
        return makeError("glTF image count exceeds safety limit");
    }
    model->images.resize(static_cast<std::size_t>(imgArr.size()));
    for (qsizetype i = 0; i < imgArr.size(); ++i) {
        const QJsonObject imgObj = imgArr[i].toObject();
        Model3dImage& img = model->images[static_cast<std::size_t>(i)];
        img.name = imgObj.value(QLatin1StringView("name")).toString().toStdString();
        img.mimeType = imgObj.value(QLatin1StringView("mimeType")).toString().toStdString();

        const int bvIdx = imgObj.value(QLatin1StringView("bufferView")).toInt(-1);
        const QString uri = imgObj.value(QLatin1StringView("uri")).toString();
        if (bvIdx >= 0) {
            std::span<const std::uint8_t> span;
            std::size_t unusedStride = 0;
            if (!ctx.getBufferViewSpan(bvIdx, span, unusedStride)) {
                return makeError("glTF image references invalid bufferView");
            }
            img.bytes.assign(span.begin(), span.end());
        } else if (!uri.isEmpty()) {
            if (uri.startsWith(QLatin1StringView("data:"))) {
                std::string uriMime;
                if (!decodeDataUri(uri, img.bytes, &uriMime, error)) {
                    return makeError(error);
                }
                if (img.mimeType.empty()) {
                    img.mimeType = std::move(uriMime);
                }
            } else {
                if (!readJailedExternalFile(baseDir, uri, img.bytes, error)) {
                    return makeError(error);
                }
            }
        }
        if (img.mimeType.empty()) {
            img.mimeType = detectImageMimeType(img.bytes, uri);
        }
    }

    // 5. Samplers & Textures
    const QJsonArray sampArr = rootObj.value(QLatin1StringView("samplers")).toArray();
    ctx.samplers.resize(static_cast<std::size_t>(sampArr.size()));
    for (qsizetype i = 0; i < sampArr.size(); ++i) {
        const QJsonObject sampObj = sampArr[i].toObject();
        Model3dSampler& s = ctx.samplers[static_cast<std::size_t>(i)];
        s.wrapS = sampObj.value(QLatin1StringView("wrapS")).toInt(kGltfWrapRepeat);
        s.wrapT = sampObj.value(QLatin1StringView("wrapT")).toInt(kGltfWrapRepeat);
        s.magFilter = sampObj.value(QLatin1StringView("magFilter")).toInt(kGltfFilterLinear);
        s.minFilter = sampObj.value(QLatin1StringView("minFilter")).toInt(kGltfFilterLinearMipmapLinear);
    }

    const QJsonArray texArr = rootObj.value(QLatin1StringView("textures")).toArray();
    ctx.textures.resize(static_cast<std::size_t>(texArr.size()), {-1, -1});
    for (qsizetype i = 0; i < texArr.size(); ++i) {
        const QJsonObject texObj = texArr[i].toObject();
        int sourceIdx = texObj.value(QLatin1StringView("source")).toInt(-1);
        if (sourceIdx < 0) {
            const QJsonObject exts = texObj.value(QLatin1StringView("extensions")).toObject();
            const QJsonObject webpExt = exts.value(QLatin1StringView("EXT_texture_webp")).toObject();
            sourceIdx = webpExt.value(QLatin1StringView("source")).toInt(-1);
        }
        if (sourceIdx >= 0 && static_cast<std::size_t>(sourceIdx) >= model->images.size()) {
            sourceIdx = -1;
        }
        const int samplerIdx = texObj.value(QLatin1StringView("sampler")).toInt(-1);
        ctx.textures[static_cast<std::size_t>(i)] = {sourceIdx, samplerIdx};
    }

    // 6. Materials
    const QJsonArray matArr = rootObj.value(QLatin1StringView("materials")).toArray();
    model->materials.resize(static_cast<std::size_t>(matArr.size()));
    for (qsizetype i = 0; i < matArr.size(); ++i) {
        const QJsonObject matObj = matArr[i].toObject();
        Model3dMaterial& mat = model->materials[static_cast<std::size_t>(i)];
        mat.name = matObj.value(QLatin1StringView("name")).toString().toStdString();

        const QJsonObject pbr = matObj.value(QLatin1StringView("pbrMetallicRoughness")).toObject();
        const QJsonArray bcFactor = pbr.value(QLatin1StringView("baseColorFactor")).toArray();
        if (bcFactor.size() >= 4) {
            mat.baseColorFactor = {
                static_cast<float>(bcFactor[0].toDouble(1.0)),
                static_cast<float>(bcFactor[1].toDouble(1.0)),
                static_cast<float>(bcFactor[2].toDouble(1.0)),
                static_cast<float>(bcFactor[3].toDouble(1.0)),
            };
        }
        mat.metallicFactor = static_cast<float>(pbr.value(QLatin1StringView("metallicFactor")).toDouble(1.0));
        mat.roughnessFactor = static_cast<float>(pbr.value(QLatin1StringView("roughnessFactor")).toDouble(1.0));
        mat.baseColorTex = ctx.parseTextureRef(pbr.value(QLatin1StringView("baseColorTexture")).toObject());
        mat.metallicRoughnessTex =
            ctx.parseTextureRef(pbr.value(QLatin1StringView("metallicRoughnessTexture")).toObject());

        const QJsonObject normObj = matObj.value(QLatin1StringView("normalTexture")).toObject();
        mat.normalTex = ctx.parseTextureRef(normObj);
        mat.normalScale = static_cast<float>(normObj.value(QLatin1StringView("scale")).toDouble(1.0));

        const QJsonObject occObj = matObj.value(QLatin1StringView("occlusionTexture")).toObject();
        mat.occlusionTex = ctx.parseTextureRef(occObj);
        mat.occlusionStrength = static_cast<float>(occObj.value(QLatin1StringView("strength")).toDouble(1.0));

        mat.emissiveTex = ctx.parseTextureRef(matObj.value(QLatin1StringView("emissiveTexture")).toObject());
        const QJsonArray emFactor = matObj.value(QLatin1StringView("emissiveFactor")).toArray();
        if (emFactor.size() >= 3) {
            mat.emissiveFactor = {
                static_cast<float>(emFactor[0].toDouble(0.0)),
                static_cast<float>(emFactor[1].toDouble(0.0)),
                static_cast<float>(emFactor[2].toDouble(0.0)),
            };
        }

        const QString alphaStr = matObj.value(QLatin1StringView("alphaMode")).toString(QStringLiteral("OPAQUE"));
        if (alphaStr == QLatin1StringView("MASK")) {
            mat.alphaMode = Model3dAlphaMode::Mask;
        } else if (alphaStr == QLatin1StringView("BLEND")) {
            mat.alphaMode = Model3dAlphaMode::Blend;
        } else {
            mat.alphaMode = Model3dAlphaMode::Opaque;
        }
        mat.alphaCutoff = static_cast<float>(matObj.value(QLatin1StringView("alphaCutoff")).toDouble(0.5));
        mat.doubleSided = matObj.value(QLatin1StringView("doubleSided")).toBool(false);

        const QJsonObject exts = matObj.value(QLatin1StringView("extensions")).toObject();
        if (exts.contains(QLatin1StringView("KHR_materials_unlit"))) {
            mat.unlit = true;
        }
        const QJsonValue emStrVal = exts.value(QLatin1StringView("KHR_materials_emissive_strength"));
        if (emStrVal.isObject()) {
            mat.emissiveStrength = static_cast<float>(
                emStrVal.toObject().value(QLatin1StringView("emissiveStrength")).toDouble(1.0));
        }
    }

    // 7. Meshes & Primitives
    const QJsonArray meshArr = rootObj.value(QLatin1StringView("meshes")).toArray();
    model->meshes.resize(static_cast<std::size_t>(meshArr.size()));
    for (qsizetype mIdx = 0; mIdx < meshArr.size(); ++mIdx) {
        const QJsonObject meshObj = meshArr[mIdx].toObject();
        Model3dMesh& mesh = model->meshes[static_cast<std::size_t>(mIdx)];
        mesh.name = meshObj.value(QLatin1StringView("name")).toString().toStdString();

        const QJsonArray primArr = meshObj.value(QLatin1StringView("primitives")).toArray();
        mesh.primitives.reserve(static_cast<std::size_t>(primArr.size()));

        for (qsizetype pIdx = 0; pIdx < primArr.size(); ++pIdx) {
            const QJsonObject primObj = primArr[pIdx].toObject();
            const int mode = primObj.value(QLatin1StringView("mode")).toInt(4);
            // Only triangle topologies (TRIANGLES=4, TRIANGLE_STRIP=5, TRIANGLE_FAN=6).
            if (mode != 4 && mode != 5 && mode != 6) {
                continue;
            }

            const QJsonObject attrs = primObj.value(QLatin1StringView("attributes")).toObject();
            const int posAcc = attrs.value(QLatin1StringView("POSITION")).toInt(-1);
            if (posAcc < 0) {
                return makeError("mesh primitive missing POSITION attribute");
            }

            std::vector<float> positions;
            if (!ctx.readAccessorFloats(posAcc, 3, positions, error)) {
                return makeError("POSITION: " + error);
            }
            const std::size_t vertCount = positions.size() / 3u;
            if (vertCount == 0u) {
                continue;
            }
            if (vertCount > kMaxModel3dVertices - ctx.totalVertices) {
                return makeError("model exceeds maximum vertex limit (2M)");
            }

            // Optional attributes
            std::vector<float> normals;
            bool hasNormals = false;
            const int normAcc = attrs.value(QLatin1StringView("NORMAL")).toInt(-1);
            if (normAcc >= 0) {
                if (!ctx.readAccessorFloats(normAcc, 3, normals, error)) {
                    return makeError("NORMAL: " + error);
                }
                if (normals.size() / 3u != vertCount) {
                    return makeError("NORMAL count does not match POSITION count");
                }
                hasNormals = true;
            }

            std::vector<float> tangents;
            bool hasTangents = false;
            const int tanAcc = attrs.value(QLatin1StringView("TANGENT")).toInt(-1);
            if (hasNormals && tanAcc >= 0) {
                if (!ctx.readAccessorFloats(tanAcc, 4, tangents, error)) {
                    return makeError("TANGENT: " + error);
                }
                if (tangents.size() / 4u != vertCount) {
                    return makeError("TANGENT count does not match POSITION count");
                }
                hasTangents = true;
            }

            std::vector<float> uvs;
            const int uvAcc = attrs.value(QLatin1StringView("TEXCOORD_0")).toInt(-1);
            if (uvAcc >= 0) {
                if (!ctx.readAccessorFloats(uvAcc, 2, uvs, error)) {
                    return makeError("TEXCOORD_0: " + error);
                }
                if (uvs.size() / 2u != vertCount) {
                    return makeError("TEXCOORD_0 count does not match POSITION count");
                }
            }

            std::vector<float> colors;
            int colorComponents = 0;
            const int colAcc = attrs.value(QLatin1StringView("COLOR_0")).toInt(-1);
            if (colAcc >= 0) {
                if (static_cast<std::size_t>(colAcc) >= ctx.accessors.size()) {
                    return makeError("COLOR_0 accessor out of range");
                }
                colorComponents = ctx.accessors[static_cast<std::size_t>(colAcc)].componentCount;
                if (colorComponents != 3 && colorComponents != 4) {
                    return makeError("COLOR_0 accessor must be VEC3 or VEC4");
                }
                if (!ctx.readAccessorFloats(colAcc, colorComponents, colors, error)) {
                    return makeError("COLOR_0: " + error);
                }
                if (colors.size() / static_cast<std::size_t>(colorComponents) != vertCount) {
                    return makeError("COLOR_0 count does not match POSITION count");
                }
            }

            std::vector<std::array<std::uint16_t, 4>> joints;
            std::vector<float> weights;
            bool hasSkinning = false;
            const int jointsAcc = attrs.value(QLatin1StringView("JOINTS_0")).toInt(-1);
            const int weightsAcc = attrs.value(QLatin1StringView("WEIGHTS_0")).toInt(-1);
            if (jointsAcc >= 0 && weightsAcc >= 0) {
                if (!ctx.readAccessorJointsVec4(jointsAcc, joints, error)) {
                    return makeError(error);
                }
                if (!ctx.readAccessorFloats(weightsAcc, 4, weights, error)) {
                    return makeError("WEIGHTS_0: " + error);
                }
                if (joints.size() != vertCount || weights.size() / 4u != vertCount) {
                    return makeError("JOINTS_0 / WEIGHTS_0 count does not match POSITION count");
                }
                hasSkinning = true;
            }

            // Build source vertex array
            std::vector<Model3dVertex> srcVerts(vertCount);
            for (std::size_t v = 0; v < vertCount; ++v) {
                Model3dVertex& dst = srcVerts[v];
                dst.position = {positions[v * 3 + 0], positions[v * 3 + 1], positions[v * 3 + 2]};
                if (hasNormals) {
                    dst.normal = normalize3({normals[v * 3 + 0], normals[v * 3 + 1], normals[v * 3 + 2]});
                }
                if (hasTangents) {
                    dst.tangent = {tangents[v * 4 + 0], tangents[v * 4 + 1], tangents[v * 4 + 2], tangents[v * 4 + 3]};
                    dst.hasTangent = true;
                }
                if (!uvs.empty()) {
                    dst.uv = {uvs[v * 2 + 0], uvs[v * 2 + 1]};
                }
                if (colorComponents == 3) {
                    dst.color = {colors[v * 3 + 0], colors[v * 3 + 1], colors[v * 3 + 2], 1.0f};
                } else if (colorComponents == 4) {
                    dst.color = {colors[v * 4 + 0], colors[v * 4 + 1], colors[v * 4 + 2], colors[v * 4 + 3]};
                }
                if (hasSkinning) {
                    dst.joints = joints[v];
                    const float w0 = weights[v * 4 + 0];
                    const float w1 = weights[v * 4 + 1];
                    const float w2 = weights[v * 4 + 2];
                    const float w3 = weights[v * 4 + 3];
                    const float wSum = w0 + w1 + w2 + w3;
                    if (wSum > 1e-6f) {
                        const float invW = 1.0f / wSum;
                        dst.weights = {w0 * invW, w1 * invW, w2 * invW, w3 * invW};
                    } else {
                        dst.weights = {1.0f, 0.0f, 0.0f, 0.0f};
                    }
                }
            }

            // Read or synthesize indices and triangulate strip/fan into triangle list
            std::vector<std::uint32_t> srcIndices;
            const int idxAcc = primObj.value(QLatin1StringView("indices")).toInt(-1);
            if (idxAcc >= 0) {
                if (!ctx.readAccessorU32Scalar(idxAcc, srcIndices, error)) {
                    return makeError("indices: " + error);
                }
                for (std::uint32_t idxVal : srcIndices) {
                    if (static_cast<std::size_t>(idxVal) >= vertCount) {
                        return makeError("mesh primitive index out of vertex bounds");
                    }
                }
            } else {
                srcIndices.resize(vertCount);
                for (std::size_t i = 0; i < vertCount; ++i) {
                    srcIndices[i] = static_cast<std::uint32_t>(i);
                }
            }

            std::vector<std::uint32_t> triIndices;
            if (mode == 4) {
                const std::size_t triCount = srcIndices.size() / 3u;
                triIndices.assign(srcIndices.begin(), srcIndices.begin() + static_cast<std::ptrdiff_t>(triCount * 3u));
            } else if (mode == 5 && srcIndices.size() >= 3u) {
                const std::size_t triCount = srcIndices.size() - 2u;
                if (triCount * 3u > kMaxModel3dIndices - ctx.totalIndices) {
                    return makeError("model exceeds maximum index limit (6M)");
                }
                triIndices.reserve(triCount * 3u);
                for (std::size_t t = 0; t < triCount; ++t) {
                    if ((t & 1u) == 0u) {
                        triIndices.push_back(srcIndices[t]);
                        triIndices.push_back(srcIndices[t + 1u]);
                        triIndices.push_back(srcIndices[t + 2u]);
                    } else {
                        triIndices.push_back(srcIndices[t + 1u]);
                        triIndices.push_back(srcIndices[t]);
                        triIndices.push_back(srcIndices[t + 2u]);
                    }
                }
            } else if (mode == 6 && srcIndices.size() >= 3u) {
                const std::size_t triCount = srcIndices.size() - 2u;
                if (triCount * 3u > kMaxModel3dIndices - ctx.totalIndices) {
                    return makeError("model exceeds maximum index limit (6M)");
                }
                triIndices.reserve(triCount * 3u);
                for (std::size_t t = 0; t < triCount; ++t) {
                    triIndices.push_back(srcIndices[0]);
                    triIndices.push_back(srcIndices[t + 1u]);
                    triIndices.push_back(srcIndices[t + 2u]);
                }
            }

            if (triIndices.size() > kMaxModel3dIndices - ctx.totalIndices) {
                return makeError("model exceeds maximum index limit (6M)");
            }

            Model3dPrimitive prim{};
            prim.materialIndex = primObj.value(QLatin1StringView("material")).toInt(-1);
            if (prim.materialIndex >= 0 &&
                static_cast<std::size_t>(prim.materialIndex) >= model->materials.size()) {
                prim.materialIndex = -1;
            }
            prim.hasVertexColors = (colorComponents > 0);
            prim.hasNormals = hasNormals;
            prim.hasTangents = hasTangents;
            prim.hasSkinning = hasSkinning;

            if (!hasNormals) {
                // glTF 2.0 §3.7.2.1: generate flat geometric face normals when NORMAL is absent.
                const std::size_t flatVertCount = triIndices.size();
                if (flatVertCount > kMaxModel3dVertices - ctx.totalVertices) {
                    return makeError("model exceeds maximum vertex limit after flat-normal expansion (2M)");
                }
                prim.vertices.resize(flatVertCount);
                prim.indices.resize(flatVertCount);
                for (std::size_t i = 0; i < flatVertCount; i += 3u) {
                    const Model3dVertex& v0 = srcVerts[triIndices[i + 0u]];
                    const Model3dVertex& v1 = srcVerts[triIndices[i + 1u]];
                    const Model3dVertex& v2 = srcVerts[triIndices[i + 2u]];
                    const auto faceNormal = computeTriangleNormal(v0.position, v1.position, v2.position);
                    prim.vertices[i + 0u] = v0;
                    prim.vertices[i + 1u] = v1;
                    prim.vertices[i + 2u] = v2;
                    prim.vertices[i + 0u].normal = faceNormal;
                    prim.vertices[i + 1u].normal = faceNormal;
                    prim.vertices[i + 2u].normal = faceNormal;
                    prim.indices[i + 0u] = static_cast<std::uint32_t>(i + 0u);
                    prim.indices[i + 1u] = static_cast<std::uint32_t>(i + 1u);
                    prim.indices[i + 2u] = static_cast<std::uint32_t>(i + 2u);
                }
            } else {
                prim.vertices = std::move(srcVerts);
                prim.indices = std::move(triIndices);
            }

            ctx.totalVertices += prim.vertices.size();
            ctx.totalIndices += prim.indices.size();
            mesh.primitives.push_back(std::move(prim));
        }
    }

    // 8. Cameras
    const QJsonArray camArr = rootObj.value(QLatin1StringView("cameras")).toArray();
    model->cameras.resize(static_cast<std::size_t>(camArr.size()));
    for (qsizetype i = 0; i < camArr.size(); ++i) {
        const QJsonObject camObj = camArr[i].toObject();
        Model3dCamera& cam = model->cameras[static_cast<std::size_t>(i)];
        cam.name = camObj.value(QLatin1StringView("name")).toString().toStdString();
        const QString type = camObj.value(QLatin1StringView("type")).toString();
        if (type == QLatin1StringView("orthographic")) {
            cam.perspective = false;
            const QJsonObject ortho = camObj.value(QLatin1StringView("orthographic")).toObject();
            cam.xmag = static_cast<float>(ortho.value(QLatin1StringView("xmag")).toDouble(1.0));
            cam.ymag = static_cast<float>(ortho.value(QLatin1StringView("ymag")).toDouble(1.0));
            cam.znear = static_cast<float>(ortho.value(QLatin1StringView("znear")).toDouble(0.01));
            cam.zfar = static_cast<float>(ortho.value(QLatin1StringView("zfar")).toDouble(1000.0));
        } else {
            cam.perspective = true;
            const QJsonObject persp = camObj.value(QLatin1StringView("perspective")).toObject();
            cam.yfovRad = static_cast<float>(persp.value(QLatin1StringView("yfov")).toDouble(0.7853981633974483));
            cam.aspectRatio = static_cast<float>(persp.value(QLatin1StringView("aspectRatio")).toDouble(0.0));
            cam.znear = static_cast<float>(persp.value(QLatin1StringView("znear")).toDouble(0.01));
            cam.zfar = static_cast<float>(persp.value(QLatin1StringView("zfar")).toDouble(0.0));
        }
    }

    // 9. Nodes & Scenes
    const QJsonArray nodesArr = rootObj.value(QLatin1StringView("nodes")).toArray();
    if (static_cast<std::size_t>(nodesArr.size()) > kMaxModel3dNodes) {
        return makeError("glTF node count exceeds safety limit (16384)");
    }
    model->nodes.resize(static_cast<std::size_t>(nodesArr.size()));
    std::vector<std::uint8_t> hasParent(model->nodes.size(), 0u);
    for (qsizetype i = 0; i < nodesArr.size(); ++i) {
        const QJsonObject nodeObj = nodesArr[i].toObject();
        Model3dNode& node = model->nodes[static_cast<std::size_t>(i)];
        node.name = nodeObj.value(QLatin1StringView("name")).toString().toStdString();

        const QJsonArray matArrVal = nodeObj.value(QLatin1StringView("matrix")).toArray();
        if (matArrVal.size() == 16) {
            node.hasMatrix = true;
            for (int k = 0; k < 16; ++k) {
                node.matrix[static_cast<std::size_t>(k)] = static_cast<float>(matArrVal[k].toDouble(0.0));
            }
            decomposeTrsMat4(node.matrix, node.translation, node.rotation, node.scale);
        } else {
            const QJsonArray tArr = nodeObj.value(QLatin1StringView("translation")).toArray();
            if (tArr.size() >= 3) {
                node.translation = {
                    static_cast<float>(tArr[0].toDouble(0.0)),
                    static_cast<float>(tArr[1].toDouble(0.0)),
                    static_cast<float>(tArr[2].toDouble(0.0)),
                };
            }
            const QJsonArray rArr = nodeObj.value(QLatin1StringView("rotation")).toArray();
            if (rArr.size() >= 4) {
                const float qx = static_cast<float>(rArr[0].toDouble(0.0));
                const float qy = static_cast<float>(rArr[1].toDouble(0.0));
                const float qz = static_cast<float>(rArr[2].toDouble(0.0));
                const float qw = static_cast<float>(rArr[3].toDouble(1.0));
                const float lenSq = qx * qx + qy * qy + qz * qz + qw * qw;
                if (lenSq > 1e-12f) {
                    const float inv = 1.0f / std::sqrt(lenSq);
                    node.rotation = {qx * inv, qy * inv, qz * inv, qw * inv};
                }
            }
            const QJsonArray sArr = nodeObj.value(QLatin1StringView("scale")).toArray();
            if (sArr.size() >= 3) {
                node.scale = {
                    static_cast<float>(sArr[0].toDouble(1.0)),
                    static_cast<float>(sArr[1].toDouble(1.0)),
                    static_cast<float>(sArr[2].toDouble(1.0)),
                };
            }
        }

        const QJsonArray childrenArr = nodeObj.value(QLatin1StringView("children")).toArray();
        node.children.reserve(static_cast<std::size_t>(childrenArr.size()));
        for (const QJsonValue& childVal : childrenArr) {
            const int childIdx = childVal.toInt(-1);
            if (childIdx < 0 || static_cast<std::size_t>(childIdx) >= model->nodes.size()) {
                return makeError("glTF node child index out of range");
            }
            node.children.push_back(childIdx);
            hasParent[static_cast<std::size_t>(childIdx)] = 1u;
        }

        node.mesh = nodeObj.value(QLatin1StringView("mesh")).toInt(-1);
        if (node.mesh >= 0 && static_cast<std::size_t>(node.mesh) >= model->meshes.size()) {
            return makeError("glTF node mesh index out of range");
        }
        node.skin = nodeObj.value(QLatin1StringView("skin")).toInt(-1);
        node.camera = nodeObj.value(QLatin1StringView("camera")).toInt(-1);
        if (node.camera >= 0 && static_cast<std::size_t>(node.camera) >= model->cameras.size()) {
            return makeError("glTF node camera index out of range");
        }
    }

    // Validate acyclic node graph
    {
        std::vector<std::uint8_t> visitState(model->nodes.size(), 0u);
        for (std::size_t i = 0; i < model->nodes.size(); ++i) {
            if (visitState[i] == 0u) {
                if (!checkNodeHierarchyAcyclic(model->nodes, static_cast<int>(i), 0, visitState, error)) {
                    return makeError(error);
                }
            }
        }
    }

    const QJsonArray scenesArr = rootObj.value(QLatin1StringView("scenes")).toArray();
    if (!scenesArr.isEmpty()) {
        int sceneIdx = rootObj.value(QLatin1StringView("scene")).toInt(0);
        if (sceneIdx < 0 || sceneIdx >= scenesArr.size()) {
            sceneIdx = 0;
        }
        const QJsonArray rootNodes = scenesArr[sceneIdx].toObject().value(QLatin1StringView("nodes")).toArray();
        model->roots.reserve(static_cast<std::size_t>(rootNodes.size()));
        for (const QJsonValue& rVal : rootNodes) {
            const int rIdx = rVal.toInt(-1);
            if (rIdx < 0 || static_cast<std::size_t>(rIdx) >= model->nodes.size()) {
                return makeError("glTF scene root node index out of range");
            }
            model->roots.push_back(rIdx);
        }
    } else {
        for (std::size_t i = 0; i < model->nodes.size(); ++i) {
            if (hasParent[i] == 0u) {
                model->roots.push_back(static_cast<int>(i));
            }
        }
    }

    // 10. Skins
    const QJsonArray skinsArr = rootObj.value(QLatin1StringView("skins")).toArray();
    if (static_cast<std::size_t>(skinsArr.size()) > kMaxSkins) {
        return makeError("glTF skin count exceeds safety limit");
    }
    model->skins.resize(static_cast<std::size_t>(skinsArr.size()));
    for (qsizetype i = 0; i < skinsArr.size(); ++i) {
        const QJsonObject skinObj = skinsArr[i].toObject();
        Model3dSkin& skin = model->skins[static_cast<std::size_t>(i)];
        skin.name = skinObj.value(QLatin1StringView("name")).toString().toStdString();

        const QJsonArray jointsArr = skinObj.value(QLatin1StringView("joints")).toArray();
        if (static_cast<std::size_t>(jointsArr.size()) > kMaxJointsPerSkin) {
            return makeError("glTF skin joint count exceeds safety limit");
        }
        skin.joints.reserve(static_cast<std::size_t>(jointsArr.size()));
        for (const QJsonValue& jVal : jointsArr) {
            const int jNode = jVal.toInt(-1);
            if (jNode < 0 || static_cast<std::size_t>(jNode) >= model->nodes.size()) {
                return makeError("glTF skin joint node index out of range");
            }
            skin.joints.push_back(jNode);
        }

        skin.inverseBindMatrices.assign(skin.joints.size(), identityMat4());
        const int ibmAcc = skinObj.value(QLatin1StringView("inverseBindMatrices")).toInt(-1);
        if (ibmAcc >= 0) {
            std::vector<float> ibmFloats;
            if (!ctx.readAccessorFloats(ibmAcc, 16, ibmFloats, error)) {
                return makeError("inverseBindMatrices: " + error);
            }
            if (ibmFloats.size() / 16u < skin.joints.size()) {
                return makeError("inverseBindMatrices count smaller than skin joints count");
            }
            for (std::size_t j = 0; j < skin.joints.size(); ++j) {
                std::memcpy(skin.inverseBindMatrices[j].data(), ibmFloats.data() + j * 16u, 16u * sizeof(float));
            }
        }
    }

    for (Model3dNode& node : model->nodes) {
        if (node.skin >= 0 && static_cast<std::size_t>(node.skin) >= model->skins.size()) {
            return makeError("glTF node skin index out of range");
        }
    }

    // 11. Animations
    const QJsonArray animsArr = rootObj.value(QLatin1StringView("animations")).toArray();
    if (static_cast<std::size_t>(animsArr.size()) > kMaxAnimations) {
        return makeError("glTF animation count exceeds safety limit");
    }
    model->animations.reserve(static_cast<std::size_t>(animsArr.size()));
    model->animationNames.reserve(static_cast<std::size_t>(animsArr.size()));

    for (qsizetype aIdx = 0; aIdx < animsArr.size(); ++aIdx) {
        const QJsonObject animObj = animsArr[aIdx].toObject();
        Model3dAnimation anim{};
        anim.name = animObj.value(QLatin1StringView("name")).toString().toStdString();

        const QJsonArray samplersArr = animObj.value(QLatin1StringView("samplers")).toArray();
        const QJsonArray channelsArr = animObj.value(QLatin1StringView("channels")).toArray();
        anim.channels.reserve(static_cast<std::size_t>(channelsArr.size()));

        for (qsizetype cIdx = 0; cIdx < channelsArr.size(); ++cIdx) {
            const QJsonObject chObj = channelsArr[cIdx].toObject();
            const int samplerIdx = chObj.value(QLatin1StringView("sampler")).toInt(-1);
            if (samplerIdx < 0 || samplerIdx >= samplersArr.size()) {
                return makeError("glTF animation channel sampler index out of range");
            }
            const QJsonObject targetObj = chObj.value(QLatin1StringView("target")).toObject();
            if (!targetObj.contains(QLatin1StringView("node"))) {
                // Per glTF 2.0 spec, channels without target.node are ignored.
                continue;
            }
            const int nodeIdx = targetObj.value(QLatin1StringView("node")).toInt(-1);
            if (nodeIdx < 0 || static_cast<std::size_t>(nodeIdx) >= model->nodes.size()) {
                return makeError("glTF animation channel target node out of range");
            }

            const QString pathStr = targetObj.value(QLatin1StringView("path")).toString();
            Model3dAnimPath path = Model3dAnimPath::Translation;
            int expectedComp = 3;
            if (pathStr == QLatin1StringView("translation")) {
                path = Model3dAnimPath::Translation;
                expectedComp = 3;
            } else if (pathStr == QLatin1StringView("rotation")) {
                path = Model3dAnimPath::Rotation;
                expectedComp = 4;
            } else if (pathStr == QLatin1StringView("scale")) {
                path = Model3dAnimPath::Scale;
                expectedComp = 3;
            } else {
                // Morph target weights or unknown paths are skipped cleanly.
                continue;
            }

            const QJsonObject sampObj = samplersArr[samplerIdx].toObject();
            const int inputAcc = sampObj.value(QLatin1StringView("input")).toInt(-1);
            const int outputAcc = sampObj.value(QLatin1StringView("output")).toInt(-1);
            const QString interpStr = sampObj.value(QLatin1StringView("interpolation")).toString(QStringLiteral("LINEAR"));

            Model3dAnimInterp interp = Model3dAnimInterp::Linear;
            if (interpStr == QLatin1StringView("STEP")) {
                interp = Model3dAnimInterp::Step;
            } else if (interpStr == QLatin1StringView("CUBICSPLINE")) {
                interp = Model3dAnimInterp::CubicSpline;
            } else {
                interp = Model3dAnimInterp::Linear;
            }

            Model3dAnimChannel channel{};
            channel.node = nodeIdx;
            channel.path = path;
            channel.interpolation = interp;

            if (!ctx.readAccessorFloats(inputAcc, 1, channel.times, error)) {
                return makeError("animation input: " + error);
            }
            if (!ctx.readAccessorFloats(outputAcc, expectedComp, channel.values, error)) {
                return makeError("animation output: " + error);
            }
            if (channel.times.empty()) {
                continue;
            }
            const std::size_t factor = (interp == Model3dAnimInterp::CubicSpline) ? 3u : 1u;
            std::size_t expectedVals = 0;
            if (!checkedMul(channel.times.size() * factor, static_cast<std::size_t>(expectedComp), expectedVals) ||
                channel.values.size() < expectedVals) {
                return makeError("animation output count does not match input keyframe count");
            }
            for (float tVal : channel.times) {
                if (std::isfinite(tVal) && tVal > anim.duration) {
                    anim.duration = tVal;
                }
            }
            anim.channels.push_back(std::move(channel));
        }

        model->animationNames.push_back(anim.name);
        model->animations.push_back(std::move(anim));
    }

    // 12. Camera names (in scene traversal order)
    for (int rootIdx : model->roots) {
        collectCameraNamesRecursive(*model, rootIdx, 0, model->cameraNames);
    }

    // 13. World-space bind-pose bounding box & sphere (matching Three.js Box3::getBoundingSphere)
    Model3dPose bindPose{};
    evaluateBindPose(*model, bindPose);
    bool hasAnyPoint = false;
    std::array<float, 3> minPt{0.0f, 0.0f, 0.0f};
    std::array<float, 3> maxPt{0.0f, 0.0f, 0.0f};
    for (int rootIdx : model->roots) {
        accumulateBoundsRecursive(*model, bindPose, rootIdx, 0, hasAnyPoint, minPt, maxPt);
    }
    if (hasAnyPoint) {
        model->bounds.min = minPt;
        model->bounds.max = maxPt;
        model->bounds.center = {
            0.5f * (minPt[0] + maxPt[0]),
            0.5f * (minPt[1] + maxPt[1]),
            0.5f * (minPt[2] + maxPt[2]),
        };
        const float dx = maxPt[0] - minPt[0];
        const float dy = maxPt[1] - minPt[1];
        const float dz = maxPt[2] - minPt[2];
        model->bounds.radius = 0.5f * std::sqrt(dx * dx + dy * dy + dz * dz);
        model->bounds.valid = true;
    }

    LoadModel3dResult result{};
    result.model = std::move(model);
    return result;
}

LoadModel3dResult loadModel3dFromFile(const QString& filePath) {
    const QFileInfo info(filePath);
    if (!info.exists() || !info.isFile()) {
        return makeError("glTF file does not exist: " + filePath.toStdString());
    }
    if (info.size() < 0 ||
        static_cast<std::uint64_t>(info.size()) > static_cast<std::uint64_t>(kMaxModel3dFileBytes)) {
        return makeError("glTF file exceeds 128 MiB limit");
    }
    QFile file(filePath);
    if (!file.open(QIODevice::ReadOnly)) {
        return makeError("failed to open glTF file: " + filePath.toStdString());
    }
    const QByteArray data = file.readAll();
    if (static_cast<std::size_t>(data.size()) > kMaxModel3dFileBytes) {
        return makeError("glTF file exceeds 128 MiB limit");
    }
    return loadModel3dFromBytes(
        std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t*>(data.constData()),
                                      static_cast<std::size_t>(data.size())),
        info.canonicalPath());
}

}  // namespace nt::render3d
