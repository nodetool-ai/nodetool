#include "render3d/MeshoptDecode.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstring>
#include <limits>
#include <vector>

namespace nt::render3d::meshopt {

namespace {

bool fail(std::string* error, const char* message) {
    if (error != nullptr) {
        *error = message;
    }
    return false;
}

bool checkedMul(std::size_t a, std::size_t b, std::size_t& out) noexcept {
    if (a != 0 && b > std::numeric_limits<std::size_t>::max() / a) {
        return false;
    }
    out = a * b;
    return true;
}

inline std::uint8_t dezig8(std::uint8_t v) noexcept {
    return (v & 1u) != 0 ? static_cast<std::uint8_t>(~(v >> 1u)) : static_cast<std::uint8_t>(v >> 1u);
}

inline std::uint16_t dezig16(std::uint16_t v) noexcept {
    return (v & 1u) != 0 ? static_cast<std::uint16_t>(~(v >> 1u)) : static_cast<std::uint16_t>(v >> 1u);
}

inline std::uint32_t dezig32(std::uint32_t v) noexcept {
    return (v & 1u) != 0 ? ~(v >> 1u) : (v >> 1u);
}

inline std::uint32_t readU32LE(const std::uint8_t* p) noexcept {
    return static_cast<std::uint32_t>(p[0]) |
           (static_cast<std::uint32_t>(p[1]) << 8u) |
           (static_cast<std::uint32_t>(p[2]) << 16u) |
           (static_cast<std::uint32_t>(p[3]) << 24u);
}

inline void writeIndex(std::uint8_t* dst, std::size_t index, std::size_t stride, std::uint32_t value) noexcept {
    if (stride == 2) {
        const auto v16 = static_cast<std::uint16_t>(value);
        dst[index * 2 + 0] = static_cast<std::uint8_t>(v16 & 0xffu);
        dst[index * 2 + 1] = static_cast<std::uint8_t>((v16 >> 8u) & 0xffu);
    } else {
        dst[index * 4 + 0] = static_cast<std::uint8_t>(value & 0xffu);
        dst[index * 4 + 1] = static_cast<std::uint8_t>((value >> 8u) & 0xffu);
        dst[index * 4 + 2] = static_cast<std::uint8_t>((value >> 16u) & 0xffu);
        dst[index * 4 + 3] = static_cast<std::uint8_t>((value >> 24u) & 0xffu);
    }
}

template <std::size_t N>
inline void pushFifo(std::array<std::uint32_t, N>& fifo, std::uint32_t value) noexcept {
    for (std::size_t i = N - 1; i > 0; --i) {
        fifo[i] = fifo[i - 1];
    }
    fifo[0] = value;
}

bool readLEB128(std::span<const std::uint8_t> src,
                std::size_t& offset,
                std::size_t endOffset,
                std::uint32_t& out) noexcept {
    std::uint32_t result = 0;
    for (unsigned int shift = 0; shift < 35; shift += 7) {
        if (offset >= endOffset) {
            return false;
        }
        const std::uint8_t b = src[offset++];
        if (shift == 28 && (b & 0xf0u) != 0) {
            return false;
        }
        result |= static_cast<std::uint32_t>(b & 0x7fu) << shift;
        if (b < 0x80u) {
            out = result;
            return true;
        }
    }
    return false;
}

// JS Math.round equivalent (round half toward +infinity) with safe clamping before int cast.
inline double jsRound(double v) noexcept {
    return std::floor(v + 0.5);
}

inline std::int8_t clampToI8(double v) noexcept {
    const double r = jsRound(v);
    if (!std::isfinite(r)) {
        return 0;
    }
    return static_cast<std::int8_t>(std::clamp(r, -127.0, 127.0));
}

inline std::int16_t clampToI16(double v) noexcept {
    const double r = jsRound(v);
    if (!std::isfinite(r)) {
        return 0;
    }
    return static_cast<std::int16_t>(std::clamp(r, -32767.0, 32767.0));
}

}  // namespace

bool decodeVertexBuffer(std::span<std::uint8_t> dst,
                        std::size_t count,
                        std::size_t size,
                        std::span<const std::uint8_t> src,
                        std::string* error) {
    if (size == 0 || size > 256 || (size & 3u) != 0) {
        return fail(error, "meshopt vertex buffer: byteStride must be in [4, 256] and a multiple of 4");
    }
    std::size_t totalBytes = 0;
    if (!checkedMul(count, size, totalBytes) || dst.size() < totalBytes) {
        return fail(error, "meshopt vertex buffer: destination buffer too small");
    }
    if (src.empty()) {
        return fail(error, "meshopt vertex buffer: empty input");
    }
    const std::uint8_t header = src[0];
    if ((header & 0xf0u) != 0xa0u) {
        return fail(error, "meshopt vertex buffer: invalid header magic");
    }
    const std::uint8_t version = header & 0x0fu;
    if (version > 1u) {
        return fail(error, "meshopt vertex buffer: unsupported format version");
    }

    const std::size_t tailSize = (version == 0u) ? size : (size + size / 4);
    const std::size_t tailMin = (version == 0u) ? 32u : 24u;
    const std::size_t tailSizePadded = std::max(tailSize, tailMin);
    if (src.size() < 1u + tailSizePadded) {
        return fail(error, "meshopt vertex buffer: truncated input (smaller than header + tail)");
    }

    const std::size_t dataEnd = src.size() - tailSizePadded;
    const std::size_t tailDataOffs = src.size() - tailSize;

    std::array<std::uint8_t, 256> tempData{};
    std::memcpy(tempData.data(), src.data() + tailDataOffs, size);

    std::array<std::uint8_t, 64> channels{};
    if (version == 1u) {
        const std::size_t channelBytes = size / 4;
        std::memcpy(channels.data(), src.data() + tailDataOffs + size, channelBytes);
        for (std::size_t c = 0; c < channelBytes; ++c) {
            if ((channels[c] & 0x03u) == 0x03u) {
                return fail(error, "meshopt vertex buffer: invalid channel mode 3");
            }
        }
    }

    const std::size_t maxBlockElements = std::min<std::size_t>((0x2000u / size) & ~std::size_t(0x0fu), 0x100u);
    std::vector<std::uint8_t> deltas(maxBlockElements * size, 0);

    static constexpr std::array<std::array<std::uint8_t, 4>, 3> kHeaderModes = {{
        {0, 2, 4, 8},  // v0
        {0, 1, 2, 4},  // v1, control mode 0
        {1, 2, 4, 8},  // v1, control mode 1
    }};

    std::size_t srcOffs = 1;

    for (std::size_t dstElemBase = 0; dstElemBase < count; dstElemBase += maxBlockElements) {
        const std::size_t blockElements = std::min(count - dstElemBase, maxBlockElements);
        const std::size_t groupCount = (blockElements + 15u) >> 4u;
        const std::size_t alignedElements = groupCount << 4u;
        const std::size_t headerByteCount = (groupCount + 3u) >> 2u;

        std::size_t controlBitsOffs = srcOffs;
        if (version == 1u) {
            const std::size_t controlBytes = size / 4;
            if (srcOffs + controlBytes > dataEnd) {
                return fail(error, "meshopt vertex buffer: truncated control bytes");
            }
            srcOffs += controlBytes;
        }

        const std::size_t deltasUsed = alignedElements * size;
        if (deltas.size() < deltasUsed) {
            deltas.resize(deltasUsed);
        }
        std::fill_n(deltas.begin(), static_cast<std::ptrdiff_t>(deltasUsed), std::uint8_t{0});

        for (std::size_t byte = 0; byte < size; ++byte) {
            const std::size_t deltaBase = byte * alignedElements;
            const std::uint8_t controlMode =
                (version == 0u)
                    ? 0u
                    : static_cast<std::uint8_t>((src[controlBitsOffs + (byte >> 2u)] >> ((byte & 3u) << 1u)) & 3u);

            if (controlMode == 2u) {
                continue;
            }
            if (controlMode == 3u) {
                if (srcOffs + blockElements > dataEnd) {
                    return fail(error, "meshopt vertex buffer: truncated verbatim byte block");
                }
                std::memcpy(deltas.data() + deltaBase, src.data() + srcOffs, blockElements);
                srcOffs += blockElements;
                continue;
            }

            if (srcOffs + headerByteCount > dataEnd) {
                return fail(error, "meshopt vertex buffer: truncated group headers");
            }
            const std::size_t headerBitsOffs = srcOffs;
            srcOffs += headerByteCount;

            const auto& modeTable = kHeaderModes[(version == 0u) ? 0u : static_cast<std::size_t>(controlMode + 1u)];

            for (std::size_t group = 0; group < groupCount; ++group) {
                const std::uint8_t mode =
                    static_cast<std::uint8_t>((src[headerBitsOffs + (group >> 2u)] >> ((group & 3u) << 1u)) & 3u);
                const std::uint8_t modeBits = modeTable[mode];
                const std::size_t deltaOffs = deltaBase + (group << 4u);

                if (modeBits == 0u) {
                    continue;
                } else if (modeBits == 1u) {
                    if (srcOffs + 2u > dataEnd) {
                        return fail(error, "meshopt vertex buffer: truncated 1-bit group");
                    }
                    const std::size_t srcBase = srcOffs;
                    srcOffs += 2u;
                    for (std::size_t m = 0; m < 16u; ++m) {
                        const unsigned int shift = static_cast<unsigned int>(m & 7u);
                        std::uint8_t delta = static_cast<std::uint8_t>((src[srcBase + (m >> 3u)] >> shift) & 1u);
                        if (delta == 1u) {
                            if (srcOffs >= dataEnd) {
                                return fail(error, "meshopt vertex buffer: truncated 1-bit sentinel");
                            }
                            delta = src[srcOffs++];
                        }
                        deltas[deltaOffs + m] = delta;
                    }
                } else if (modeBits == 2u) {
                    if (srcOffs + 4u > dataEnd) {
                        return fail(error, "meshopt vertex buffer: truncated 2-bit group");
                    }
                    const std::size_t srcBase = srcOffs;
                    srcOffs += 4u;
                    for (std::size_t m = 0; m < 16u; ++m) {
                        const unsigned int shift = 6u - static_cast<unsigned int>((m & 3u) << 1u);
                        std::uint8_t delta = static_cast<std::uint8_t>((src[srcBase + (m >> 2u)] >> shift) & 3u);
                        if (delta == 3u) {
                            if (srcOffs >= dataEnd) {
                                return fail(error, "meshopt vertex buffer: truncated 2-bit sentinel");
                            }
                            delta = src[srcOffs++];
                        }
                        deltas[deltaOffs + m] = delta;
                    }
                } else if (modeBits == 4u) {
                    if (srcOffs + 8u > dataEnd) {
                        return fail(error, "meshopt vertex buffer: truncated 4-bit group");
                    }
                    const std::size_t srcBase = srcOffs;
                    srcOffs += 8u;
                    for (std::size_t m = 0; m < 16u; ++m) {
                        const unsigned int shift = 4u - static_cast<unsigned int>((m & 1u) << 2u);
                        std::uint8_t delta = static_cast<std::uint8_t>((src[srcBase + (m >> 1u)] >> shift) & 0x0fu);
                        if (delta == 0x0fu) {
                            if (srcOffs >= dataEnd) {
                                return fail(error, "meshopt vertex buffer: truncated 4-bit sentinel");
                            }
                            delta = src[srcOffs++];
                        }
                        deltas[deltaOffs + m] = delta;
                    }
                } else {
                    if (srcOffs + 16u > dataEnd) {
                        return fail(error, "meshopt vertex buffer: truncated 8-bit group");
                    }
                    std::memcpy(deltas.data() + deltaOffs, src.data() + srcOffs, 16u);
                    srcOffs += 16u;
                }
            }
        }

        for (std::size_t elem = 0; elem < blockElements; ++elem) {
            const std::size_t dstElem = dstElemBase + elem;

            for (std::size_t byteGroup = 0; byteGroup < size; byteGroup += 4u) {
                const std::uint8_t channelByte = (version == 0u) ? 0u : channels[byteGroup >> 2u];
                const std::uint8_t channelMode = channelByte & 0x03u;

                if (channelMode == 0u) {
                    for (std::size_t byte = byteGroup; byte < byteGroup + 4u; ++byte) {
                        const std::uint8_t delta = dezig8(deltas[byte * alignedElements + elem]);
                        const auto nextVal = static_cast<std::uint8_t>(tempData[byte] + delta);
                        tempData[byte] = nextVal;
                        dst[dstElem * size + byte] = nextVal;
                    }
                } else if (channelMode == 1u) {
                    for (std::size_t byte = byteGroup; byte < byteGroup + 4u; byte += 2u) {
                        const auto rawDelta = static_cast<std::uint16_t>(
                            static_cast<std::uint16_t>(deltas[byte * alignedElements + elem]) |
                            (static_cast<std::uint16_t>(deltas[(byte + 1u) * alignedElements + elem]) << 8u));
                        const std::uint16_t delta = dezig16(rawDelta);
                        const auto prev = static_cast<std::uint16_t>(
                            static_cast<std::uint16_t>(tempData[byte]) |
                            (static_cast<std::uint16_t>(tempData[byte + 1u]) << 8u));
                        const auto nextVal = static_cast<std::uint16_t>(prev + delta);
                        tempData[byte] = static_cast<std::uint8_t>(nextVal & 0xffu);
                        tempData[byte + 1u] = static_cast<std::uint8_t>((nextVal >> 8u) & 0xffu);
                        dst[dstElem * size + byte] = tempData[byte];
                        dst[dstElem * size + byte + 1u] = tempData[byte + 1u];
                    }
                } else {
                    const std::size_t byte = byteGroup;
                    const std::uint32_t delta =
                        static_cast<std::uint32_t>(deltas[byte * alignedElements + elem]) |
                        (static_cast<std::uint32_t>(deltas[(byte + 1u) * alignedElements + elem]) << 8u) |
                        (static_cast<std::uint32_t>(deltas[(byte + 2u) * alignedElements + elem]) << 16u) |
                        (static_cast<std::uint32_t>(deltas[(byte + 3u) * alignedElements + elem]) << 24u);
                    const std::uint32_t prev = readU32LE(tempData.data() + byte);
                    const int rot = static_cast<int>(channelByte >> 4u);
                    const std::uint32_t nextVal = prev ^ std::rotr(delta, rot);

                    tempData[byte + 0u] = static_cast<std::uint8_t>(nextVal & 0xffu);
                    tempData[byte + 1u] = static_cast<std::uint8_t>((nextVal >> 8u) & 0xffu);
                    tempData[byte + 2u] = static_cast<std::uint8_t>((nextVal >> 16u) & 0xffu);
                    tempData[byte + 3u] = static_cast<std::uint8_t>((nextVal >> 24u) & 0xffu);
                    std::memcpy(dst.data() + dstElem * size + byte, tempData.data() + byte, 4u);
                }
            }
        }
    }

    if (srcOffs != dataEnd) {
        return fail(error, "meshopt vertex buffer: trailing or missing data before tail");
    }
    return true;
}

bool decodeIndexBuffer(std::span<std::uint8_t> dst,
                       std::size_t count,
                       std::size_t size,
                       std::span<const std::uint8_t> src,
                       std::string* error) {
    if ((count % 3u) != 0) {
        return fail(error, "meshopt index buffer: count must be a multiple of 3");
    }
    if (size != 2u && size != 4u) {
        return fail(error, "meshopt index buffer: index size must be 2 or 4 bytes");
    }
    std::size_t totalBytes = 0;
    if (!checkedMul(count, size, totalBytes) || dst.size() < totalBytes) {
        return fail(error, "meshopt index buffer: destination buffer too small");
    }
    if (src.empty()) {
        return fail(error, "meshopt index buffer: empty input");
    }
    const std::uint8_t header = src[0];
    if ((header & 0xf0u) != 0xe0u) {
        return fail(error, "meshopt index buffer: invalid header magic");
    }
    const std::uint8_t version = header & 0x0fu;
    if (version > 1u) {
        return fail(error, "meshopt index buffer: unsupported format version");
    }

    const std::size_t triCount = count / 3u;
    if (src.size() < 1u + triCount + 16u) {
        return fail(error, "meshopt index buffer: truncated input");
    }

    std::size_t codeOffs = 1u;
    std::size_t dataOffs = codeOffs + triCount;
    const std::size_t codeauxOffs = src.size() - 16u;

    std::uint32_t next = 0;
    std::uint32_t last = 0;
    std::array<std::uint32_t, 32> edgeFifo{};
    std::array<std::uint32_t, 16> vertexFifo{};

    auto decodeIndex = [&last](std::uint32_t v) noexcept -> std::uint32_t {
        last += dezig32(v);
        return last;
    };

    std::size_t dstOffs = 0;
    for (std::size_t i = 0; i < triCount; ++i) {
        const std::uint8_t code = src[codeOffs++];
        const std::uint8_t b0 = code >> 4u;
        const std::uint8_t b1 = code & 0x0fu;

        if (b0 < 0x0fu) {
            const std::uint32_t a = edgeFifo[(static_cast<std::size_t>(b0) << 1u) + 0u];
            const std::uint32_t b = edgeFifo[(static_cast<std::size_t>(b0) << 1u) + 1u];
            std::uint32_t c = 0;

            if (b1 == 0x00u) {
                c = next++;
                pushFifo(vertexFifo, c);
            } else if (b1 < 0x0du) {
                c = vertexFifo[b1];
            } else if (b1 == 0x0du) {
                c = --last;
                pushFifo(vertexFifo, c);
            } else if (b1 == 0x0eu) {
                c = ++last;
                pushFifo(vertexFifo, c);
            } else {
                std::uint32_t v = 0;
                if (!readLEB128(src, dataOffs, codeauxOffs, v)) {
                    return fail(error, "meshopt index buffer: truncated LEB128 index");
                }
                c = decodeIndex(v);
                pushFifo(vertexFifo, c);
            }

            pushFifo(edgeFifo, b);
            pushFifo(edgeFifo, c);
            pushFifo(edgeFifo, c);
            pushFifo(edgeFifo, a);

            writeIndex(dst.data(), dstOffs++, size, a);
            writeIndex(dst.data(), dstOffs++, size, b);
            writeIndex(dst.data(), dstOffs++, size, c);
        } else {
            std::uint32_t a = 0;
            std::uint32_t b = 0;
            std::uint32_t c = 0;

            if (b1 < 0x0eu) {
                const std::uint8_t e = src[codeauxOffs + b1];
                const std::uint8_t z = e >> 4u;
                const std::uint8_t w = e & 0x0fu;

                a = next++;
                b = (z == 0x00u) ? next++ : vertexFifo[z - 1u];
                c = (w == 0x00u) ? next++ : vertexFifo[w - 1u];

                pushFifo(vertexFifo, a);
                if (z == 0x00u) {
                    pushFifo(vertexFifo, b);
                }
                if (w == 0x00u) {
                    pushFifo(vertexFifo, c);
                }
            } else {
                if (dataOffs >= codeauxOffs) {
                    return fail(error, "meshopt index buffer: truncated auxiliary byte");
                }
                const std::uint8_t e = src[dataOffs++];
                if (version >= 1u && e == 0x00u) {
                    next = 0;
                }
                const std::uint8_t z = e >> 4u;
                const std::uint8_t w = e & 0x0fu;

                if (b1 == 0x0eu) {
                    a = next++;
                } else {
                    std::uint32_t v = 0;
                    if (!readLEB128(src, dataOffs, codeauxOffs, v)) {
                        return fail(error, "meshopt index buffer: truncated LEB128 vertex a");
                    }
                    a = decodeIndex(v);
                }

                if (z == 0x00u) {
                    b = next++;
                } else if (z == 0x0fu) {
                    std::uint32_t v = 0;
                    if (!readLEB128(src, dataOffs, codeauxOffs, v)) {
                        return fail(error, "meshopt index buffer: truncated LEB128 vertex b");
                    }
                    b = decodeIndex(v);
                } else {
                    b = vertexFifo[z - 1u];
                }

                if (w == 0x00u) {
                    c = next++;
                } else if (w == 0x0fu) {
                    std::uint32_t v = 0;
                    if (!readLEB128(src, dataOffs, codeauxOffs, v)) {
                        return fail(error, "meshopt index buffer: truncated LEB128 vertex c");
                    }
                    c = decodeIndex(v);
                } else {
                    c = vertexFifo[w - 1u];
                }

                pushFifo(vertexFifo, a);
                if (z == 0x00u || z == 0x0fu) {
                    pushFifo(vertexFifo, b);
                }
                if (w == 0x00u || w == 0x0fu) {
                    pushFifo(vertexFifo, c);
                }
            }

            if (version >= 1u) {
                pushFifo(edgeFifo, a);
                pushFifo(edgeFifo, b);
            }
            pushFifo(edgeFifo, b);
            pushFifo(edgeFifo, c);
            pushFifo(edgeFifo, c);
            pushFifo(edgeFifo, a);

            writeIndex(dst.data(), dstOffs++, size, a);
            writeIndex(dst.data(), dstOffs++, size, b);
            writeIndex(dst.data(), dstOffs++, size, c);
        }
    }

    if (dataOffs != codeauxOffs) {
        return fail(error, "meshopt index buffer: trailing or unconsumed bytes");
    }
    return true;
}

bool decodeIndexSequence(std::span<std::uint8_t> dst,
                         std::size_t count,
                         std::size_t size,
                         std::span<const std::uint8_t> src,
                         std::string* error) {
    if (size != 2u && size != 4u) {
        return fail(error, "meshopt index sequence: index size must be 2 or 4 bytes");
    }
    std::size_t totalBytes = 0;
    if (!checkedMul(count, size, totalBytes) || dst.size() < totalBytes) {
        return fail(error, "meshopt index sequence: destination buffer too small");
    }
    if (src.size() < 5u) {
        return fail(error, "meshopt index sequence: truncated input");
    }
    const std::uint8_t header = src[0];
    if ((header & 0xf0u) != 0xd0u) {
        return fail(error, "meshopt index sequence: invalid header magic");
    }
    const std::uint8_t version = header & 0x0fu;
    if (version > 1u) {
        return fail(error, "meshopt index sequence: unsupported format version");
    }

    std::size_t dataOffs = 1u;
    const std::size_t dataEnd = src.size() - 4u;
    const std::uint32_t baseline = readU32LE(src.data() + dataEnd);

    std::array<std::uint32_t, 2> last{baseline, baseline};
    for (std::size_t i = 0; i < count; ++i) {
        std::uint32_t v = 0;
        if (!readLEB128(src, dataOffs, dataEnd, v)) {
            return fail(error, "meshopt index sequence: truncated LEB128 value");
        }
        if (version == 0u) {
            last[0] += dezig32(v);
            writeIndex(dst.data(), i, size, last[0]);
        } else {
            const std::size_t slot = v & 1u;
            const std::uint32_t delta = dezig32(v >> 1u);
            last[slot] += delta;
            writeIndex(dst.data(), i, size, last[slot]);
        }
    }

    if (dataOffs != dataEnd) {
        return fail(error, "meshopt index sequence: trailing bytes before tail");
    }
    return true;
}

bool applyFilterOct(std::span<std::uint8_t> data,
                    std::size_t count,
                    std::size_t stride,
                    std::string* error) {
    if (stride != 4u && stride != 8u) {
        return fail(error, "meshopt filter OCTAHEDRAL: stride must be 4 or 8 bytes");
    }
    std::size_t totalBytes = 0;
    if (!checkedMul(count, stride, totalBytes) || data.size() < totalBytes) {
        return fail(error, "meshopt filter OCTAHEDRAL: buffer too small");
    }

    const double maxInt = (stride == 4u) ? 127.0 : 32767.0;
    for (std::size_t i = 0; i < count; ++i) {
        std::uint8_t* elem = data.data() + i * stride;
        double x = 0.0;
        double y = 0.0;
        double one = 0.0;
        if (stride == 4u) {
            std::int8_t v[4]{};
            std::memcpy(v, elem, 4u);
            x = static_cast<double>(v[0]);
            y = static_cast<double>(v[1]);
            one = static_cast<double>(v[2]);
        } else {
            std::int16_t v[4]{};
            std::memcpy(v, elem, 8u);
            x = static_cast<double>(v[0]);
            y = static_cast<double>(v[1]);
            one = static_cast<double>(v[2]);
        }

        if (one != 0.0) {
            x /= one;
            y /= one;
        } else {
            x = 0.0;
            y = 0.0;
        }
        const double z = 1.0 - std::abs(x) - std::abs(y);
        const double t = std::max(-z, 0.0);
        x -= (x >= 0.0) ? t : -t;
        y -= (y >= 0.0) ? t : -t;
        const double len = std::hypot(x, y, z);
        const double h = (len > 0.0) ? (maxInt / len) : 0.0;

        if (stride == 4u) {
            std::int8_t out[3] = {clampToI8(x * h), clampToI8(y * h), clampToI8(z * h)};
            std::memcpy(elem, out, 3u);
        } else {
            std::int16_t out[3] = {clampToI16(x * h), clampToI16(y * h), clampToI16(z * h)};
            std::memcpy(elem, out, 6u);
        }
    }
    return true;
}

bool applyFilterQuat(std::span<std::uint8_t> data,
                     std::size_t count,
                     std::size_t stride,
                     std::string* error) {
    if (stride != 8u) {
        return fail(error, "meshopt filter QUATERNION: stride must be 8 bytes");
    }
    std::size_t totalBytes = 0;
    if (!checkedMul(count, stride, totalBytes) || data.size() < totalBytes) {
        return fail(error, "meshopt filter QUATERNION: buffer too small");
    }

    constexpr double kSqrtHalf = 0.70710678118654752440;
    for (std::size_t i = 0; i < count; ++i) {
        std::uint8_t* elem = data.data() + i * 8u;
        std::int16_t in[4]{};
        std::memcpy(in, elem, 8u);

        const std::uint16_t inputWBits = static_cast<std::uint16_t>(in[3]);
        const unsigned int maxComponent = inputWBits & 0x03u;
        const auto denom = static_cast<std::int16_t>(inputWBits | 0x03u);
        const double s = (denom != 0) ? (kSqrtHalf / static_cast<double>(denom)) : 0.0;

        const double x = static_cast<double>(in[0]) * s;
        const double y = static_cast<double>(in[1]) * s;
        const double z = static_cast<double>(in[2]) * s;
        const double w = std::sqrt(std::max(0.0, 1.0 - x * x - y * y - z * z));

        std::int16_t out[4]{};
        out[(maxComponent + 1u) & 3u] = clampToI16(x * 32767.0);
        out[(maxComponent + 2u) & 3u] = clampToI16(y * 32767.0);
        out[(maxComponent + 3u) & 3u] = clampToI16(z * 32767.0);
        out[(maxComponent + 0u) & 3u] = clampToI16(w * 32767.0);
        std::memcpy(elem, out, 8u);
    }
    return true;
}

bool applyFilterExp(std::span<std::uint8_t> data,
                    std::size_t count,
                    std::size_t stride,
                    std::string* error) {
    if (stride == 0 || (stride & 3u) != 0) {
        return fail(error, "meshopt filter EXPONENTIAL: stride must be a positive multiple of 4");
    }
    std::size_t totalBytes = 0;
    if (!checkedMul(count, stride, totalBytes) || data.size() < totalBytes) {
        return fail(error, "meshopt filter EXPONENTIAL: buffer too small");
    }

    const std::size_t wordCount = totalBytes / 4u;
    for (std::size_t i = 0; i < wordCount; ++i) {
        std::uint8_t* ptr = data.data() + i * 4u;
        const std::uint32_t bits = readU32LE(ptr);
        const auto exp = static_cast<std::int8_t>(bits >> 24u);
        const std::int32_t mantissa = static_cast<std::int32_t>(bits << 8u) >> 8;
        const float value = std::ldexp(static_cast<float>(mantissa), static_cast<int>(exp));
        std::memcpy(ptr, &value, 4u);
    }
    return true;
}

bool applyFilterColor(std::span<std::uint8_t> data,
                      std::size_t count,
                      std::size_t stride,
                      std::string* error) {
    if (stride != 4u && stride != 8u) {
        return fail(error, "meshopt filter COLOR: stride must be 4 or 8 bytes");
    }
    std::size_t totalBytes = 0;
    if (!checkedMul(count, stride, totalBytes) || data.size() < totalBytes) {
        return fail(error, "meshopt filter COLOR: buffer too small");
    }

    const unsigned int maxInt = (stride == 4u) ? 255u : 65535u;
    for (std::size_t i = 0; i < count; ++i) {
        std::uint8_t* elem = data.data() + i * stride;
        int y = 0;
        int co = 0;
        int cg = 0;
        std::uint32_t alphaInput = 0;
        if (stride == 4u) {
            y = static_cast<int>(elem[0]);
            co = static_cast<int>(static_cast<std::int8_t>(elem[1]));
            cg = static_cast<int>(static_cast<std::int8_t>(elem[2]));
            alphaInput = static_cast<std::uint32_t>(elem[3]);
        } else {
            std::uint16_t u[4]{};
            std::memcpy(u, elem, 8u);
            y = static_cast<int>(u[0]);
            co = static_cast<int>(static_cast<std::int16_t>(u[1]));
            cg = static_cast<int>(static_cast<std::int16_t>(u[2]));
            alphaInput = static_cast<std::uint32_t>(u[3]);
        }

        if (alphaInput == 0u) {
            std::memset(elem, 0, stride);
            continue;
        }
        const unsigned int alphaBit = 31u - static_cast<unsigned int>(std::countl_zero(alphaInput));
        const std::uint32_t as = (std::uint32_t{1} << (alphaBit + 1u)) - 1u;

        const int r = y + co - cg;
        const int g = y + cg;
        const int b = y - co - cg;
        std::uint32_t a = alphaInput & (as >> 1u);
        a = (a << 1u) | (a & 1u);

        const double ss = static_cast<double>(maxInt) / static_cast<double>(as);
        auto clampU = [maxInt](double v) noexcept -> std::uint32_t {
            const double rVal = jsRound(v);
            if (!std::isfinite(rVal)) {
                return 0u;
            }
            return static_cast<std::uint32_t>(std::clamp(rVal, 0.0, static_cast<double>(maxInt)));
        };

        if (stride == 4u) {
            elem[0] = static_cast<std::uint8_t>(clampU(static_cast<double>(r) * ss));
            elem[1] = static_cast<std::uint8_t>(clampU(static_cast<double>(g) * ss));
            elem[2] = static_cast<std::uint8_t>(clampU(static_cast<double>(b) * ss));
            elem[3] = static_cast<std::uint8_t>(clampU(static_cast<double>(a) * ss));
        } else {
            std::uint16_t out[4] = {
                static_cast<std::uint16_t>(clampU(static_cast<double>(r) * ss)),
                static_cast<std::uint16_t>(clampU(static_cast<double>(g) * ss)),
                static_cast<std::uint16_t>(clampU(static_cast<double>(b) * ss)),
                static_cast<std::uint16_t>(clampU(static_cast<double>(a) * ss)),
            };
            std::memcpy(elem, out, 8u);
        }
    }
    return true;
}

}  // namespace nt::render3d::meshopt
