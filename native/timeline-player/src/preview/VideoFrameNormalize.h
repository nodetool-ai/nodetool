#pragma once

// Shared video frame normalization helpers for FfmpegSource and thumbnail
// extraction: QuickTime display-matrix orthogonal rotation (90/180/270 CW)
// and 10-bit HLG / PQ HDR to 8-bit BT.709 SDR tone-mapping.
//
// Thread affinity: stateless / immutable LUTs only; safe to call on any
// worker thread.

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/display.h>
#include <libavutil/frame.h>
#include <libavutil/pixdesc.h>
#include <libswscale/swscale.h>
}

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <memory>

namespace nt::video {

struct AvFrameDeleter {
    void operator()(AVFrame* f) const noexcept { av_frame_free(&f); }
};
using UniqueAvFrame = std::unique_ptr<AVFrame, AvFrameDeleter>;

inline bool isHdrTransfer(AVColorTransferCharacteristic trc) noexcept {
    return trc == AVCOL_TRC_ARIB_STD_B67 || trc == AVCOL_TRC_SMPTE2084;
}

inline bool isHighBitDepthFormat(AVPixelFormat fmt) noexcept {
    const AVPixFmtDescriptor* desc = av_pix_fmt_desc_get(fmt);
    return desc != nullptr && desc->nb_components > 0 && desc->comp[0].depth > 8;
}

// FFmpeg's av_display_rotation_get() returns counter-clockwise degrees needed
// to display upright (e.g. -90 for iPhone portrait). Convert to clockwise
// degrees in [0, 360).
inline int cwRotationDeg(double avDisplayRotationDeg) noexcept {
    if (!std::isfinite(avDisplayRotationDeg)) return 0;
    int cw = static_cast<int>(std::lround(-avDisplayRotationDeg)) % 360;
    if (cw < 0) cw += 360;
    return cw;
}

inline int streamCwRotationDeg(const AVCodecParameters* par) noexcept {
    if (!par) return 0;
    const AVPacketSideData* sd =
        av_packet_side_data_get(par->coded_side_data, par->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX);
    if (!sd || sd->size < 9 * sizeof(int32_t)) return 0;
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): FFmpeg display matrix is 9 int32_t values
    return cwRotationDeg(av_display_rotation_get(reinterpret_cast<const int32_t*>(sd->data)));
}

inline bool isOrthogonalRotation(int cwDeg) noexcept {
    return cwDeg == 0 || cwDeg == 90 || cwDeg == 180 || cwDeg == 270;
}

namespace detail {

constexpr int kInLutSize = 4096;   // 12-bit input quantization from 16-bit RGB48
constexpr int kOutLutSize = 4096;  // 12-bit linear -> 8-bit sRGB/BT.709 LUT

inline const std::array<float, kInLutSize>& hlgInvOetfLut() noexcept {
    static const std::array<float, kInLutSize> lut = [] {
        std::array<float, kInLutSize> t{};
        constexpr double a = 0.17883277;
        constexpr double b = 0.28466892;
        constexpr double c = 0.55991073;
        for (int i = 0; i < kInLutSize; ++i) {
            const double e = static_cast<double>(i) / static_cast<double>(kInLutSize - 1);
            const double s = e <= 0.5 ? (e * e) / 3.0 : (std::exp((e - c) / a) + b) / 12.0;
            t[static_cast<std::size_t>(i)] = static_cast<float>(std::max(0.0, s));
        }
        return t;
    }();
    return lut;
}

inline const std::array<float, kInLutSize>& pqEotfLut() noexcept {
    static const std::array<float, kInLutSize> lut = [] {
        std::array<float, kInLutSize> t{};
        constexpr double m1 = 0.1593017578125;
        constexpr double m2 = 78.84375;
        constexpr double c1 = 0.8359375;
        constexpr double c2 = 18.8515625;
        constexpr double c3 = 18.6875;
        constexpr double sdrWhiteNits = 203.0;
        for (int i = 0; i < kInLutSize; ++i) {
            const double e = static_cast<double>(i) / static_cast<double>(kInLutSize - 1);
            const double ep = std::pow(e, 1.0 / m2);
            const double num = std::max(ep - c1, 0.0);
            const double den = std::max(c2 - c3 * ep, 1e-12);
            const double nits = 10000.0 * std::pow(num / den, 1.0 / m1);
            t[static_cast<std::size_t>(i)] = static_cast<float>(nits / sdrWhiteNits);
        }
        return t;
    }();
    return lut;
}

inline const std::array<uint8_t, kOutLutSize>& sdrOetfLut() noexcept {
    static const std::array<uint8_t, kOutLutSize> lut = [] {
        std::array<uint8_t, kOutLutSize> t{};
        for (int i = 0; i < kOutLutSize; ++i) {
            const double x = static_cast<double>(i) / static_cast<double>(kOutLutSize - 1);
            const double enc = x <= 0.0031308 ? 12.92 * x : 1.055 * std::pow(x, 1.0 / 2.4) - 0.055;
            const int v = static_cast<int>(std::lround(std::clamp(enc, 0.0, 1.0) * 255.0));
            t[static_cast<std::size_t>(i)] = static_cast<uint8_t>(std::clamp(v, 0, 255));
        }
        return t;
    }();
    return lut;
}

inline uint8_t encodeSdr(float linear, const std::array<uint8_t, kOutLutSize>& outLut) noexcept {
    const float clamped = std::clamp(linear, 0.0f, 1.0f);
    const auto rounded = std::lround(clamped * static_cast<float>(kOutLutSize - 1));
    const auto idx = static_cast<std::size_t>(std::clamp<long>(rounded, 0, kOutLutSize - 1));
    return outLut[idx];
}

template <typename Pixel>
void rotatePlane(const Pixel* src, int srcStrideBytes, int srcW, int srcH, Pixel* dst, int dstStrideBytes,
                 int cwDeg) noexcept {
    const int srcStride = srcStrideBytes / static_cast<int>(sizeof(Pixel));
    const int dstStride = dstStrideBytes / static_cast<int>(sizeof(Pixel));
    if (cwDeg == 90) {
        for (int y = 0; y < srcH; ++y) {
            const Pixel* srow = src + static_cast<std::ptrdiff_t>(y) * srcStride;
            const int dx = srcH - 1 - y;
            for (int x = 0; x < srcW; ++x) {
                dst[static_cast<std::ptrdiff_t>(x) * dstStride + dx] = srow[x];
            }
        }
    } else if (cwDeg == 180) {
        for (int y = 0; y < srcH; ++y) {
            const Pixel* srow = src + static_cast<std::ptrdiff_t>(y) * srcStride;
            Pixel* drow = dst + static_cast<std::ptrdiff_t>(srcH - 1 - y) * dstStride;
            for (int x = 0; x < srcW; ++x) {
                drow[srcW - 1 - x] = srow[x];
            }
        }
    } else if (cwDeg == 270) {
        for (int y = 0; y < srcH; ++y) {
            const Pixel* srow = src + static_cast<std::ptrdiff_t>(y) * srcStride;
            for (int x = 0; x < srcW; ++x) {
                dst[static_cast<std::ptrdiff_t>(srcW - 1 - x) * dstStride + y] = srow[x];
            }
        }
    }
}

}  // namespace detail

// Rotates a YUV420P or 4-byte packed RGB0/RGBA frame clockwise by 90, 180, or 270 degrees.
// Returns nullptr on allocation failure or unsupported pixel format.
inline UniqueAvFrame rotateAvFrame(const AVFrame& src, int cwDeg) {
    if (cwDeg != 90 && cwDeg != 180 && cwDeg != 270) return nullptr;
    const auto fmt = static_cast<AVPixelFormat>(src.format);
    if (fmt != AV_PIX_FMT_YUV420P && fmt != AV_PIX_FMT_YUVJ420P && fmt != AV_PIX_FMT_RGB0 && fmt != AV_PIX_FMT_RGBA) {
        return nullptr;
    }
    const bool swap = cwDeg == 90 || cwDeg == 270;
    UniqueAvFrame dst(av_frame_alloc());
    if (!dst) return nullptr;
    dst->format = fmt == AV_PIX_FMT_YUVJ420P ? AV_PIX_FMT_YUV420P : fmt;
    dst->width = swap ? src.height : src.width;
    dst->height = swap ? src.width : src.height;
    if (av_frame_get_buffer(dst.get(), 32) < 0) return nullptr;
    if (fmt == AV_PIX_FMT_RGB0 || fmt == AV_PIX_FMT_RGBA) {
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): 32-bit packed RGBA pixels
        detail::rotatePlane(reinterpret_cast<const uint32_t*>(src.data[0]), src.linesize[0], src.width, src.height,
                            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): 32-bit packed RGBA pixels
                            reinterpret_cast<uint32_t*>(dst->data[0]), dst->linesize[0], cwDeg);
    } else {
        detail::rotatePlane(src.data[0], src.linesize[0], src.width, src.height, dst->data[0], dst->linesize[0], cwDeg);
        const int cw = (src.width + 1) / 2;
        const int ch = (src.height + 1) / 2;
        detail::rotatePlane(src.data[1], src.linesize[1], cw, ch, dst->data[1], dst->linesize[1], cwDeg);
        detail::rotatePlane(src.data[2], src.linesize[2], cw, ch, dst->data[2], dst->linesize[2], cwDeg);
    }
    return dst;
}

// Converts an HLG (ARIB STD-B67) or PQ (ST.2084) HDR AVFrame of any FFmpeg
// pixel format (including 10-bit yuv420p10le / p010le) into an opaque 8-bit
// BT.709 SDR AV_PIX_FMT_RGB0 frame (alpha = 255).
template <typename SwsPtr>
UniqueAvFrame toneMapHdrToRgb0(const AVFrame& src, SwsPtr& sws, AVColorSpace cs, AVColorTransferCharacteristic trc,
                               AVColorPrimaries primaries, bool fullRange, int outWidth = 0, int outHeight = 0) {
    const int dstW = outWidth > 0 ? outWidth : src.width;
    const int dstH = outHeight > 0 ? outHeight : src.height;
    if (src.width <= 0 || src.height <= 0 || dstW <= 0 || dstH <= 0) return nullptr;

    const auto srcFmt = static_cast<AVPixelFormat>(src.format);
    sws.reset(sws_getCachedContext(sws.release(), src.width, src.height, srcFmt, dstW, dstH, AV_PIX_FMT_RGB48LE,
                                   SWS_BILINEAR, nullptr, nullptr, nullptr));
    if (!sws) return nullptr;

    const bool bt2020Matrix = cs == AVCOL_SPC_BT2020_NCL || cs == AVCOL_SPC_BT2020_CL ||
                              (cs == AVCOL_SPC_UNSPECIFIED && isHdrTransfer(trc));
    const int srcSpace = bt2020Matrix ? SWS_CS_BT2020 : SWS_CS_ITU709;
    constexpr int kSwsUnity = 65536;
    sws_setColorspaceDetails(sws.get(), sws_getCoefficients(srcSpace), fullRange ? 1 : 0,
                             sws_getCoefficients(SWS_CS_ITU709), 1, 0, kSwsUnity, kSwsUnity);

    UniqueAvFrame rgb16(av_frame_alloc());
    UniqueAvFrame rgb8(av_frame_alloc());
    if (!rgb16 || !rgb8) return nullptr;
    rgb16->format = AV_PIX_FMT_RGB48LE;
    rgb16->width = dstW;
    rgb16->height = dstH;
    rgb8->format = AV_PIX_FMT_RGB0;
    rgb8->width = dstW;
    rgb8->height = dstH;
    if (av_frame_get_buffer(rgb16.get(), 32) < 0 || av_frame_get_buffer(rgb8.get(), 32) < 0) return nullptr;

    sws_scale(sws.get(), src.data, src.linesize, 0, src.height, rgb16->data, rgb16->linesize);

    const bool isPq = trc == AVCOL_TRC_SMPTE2084;
    const bool bt2020Primaries = primaries == AVCOL_PRI_BT2020 ||
                                 (primaries == AVCOL_PRI_UNSPECIFIED && bt2020Matrix);
    const auto& inLut = isPq ? detail::pqEotfLut() : detail::hlgInvOetfLut();
    const auto& outLut = detail::sdrOetfLut();
    // Extended Reinhard peak: smooth highlight rolloff preserving natural SDR midtones.
    const float invPeakSq = isPq ? (1.0f / (5.0f * 5.0f)) : (1.0f / (3.5f * 3.5f));

    for (int y = 0; y < dstH; ++y) {
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): RGB48LE is packed uint16_t triplets
        const auto* srow = reinterpret_cast<const uint16_t*>(rgb16->data[0] + static_cast<std::ptrdiff_t>(y) * rgb16->linesize[0]);
        uint8_t* drow = rgb8->data[0] + static_cast<std::ptrdiff_t>(y) * rgb8->linesize[0];
        for (int x = 0; x < dstW; ++x) {
            float r = inLut[static_cast<unsigned>(srow[x * 3 + 0]) >> 4u];
            float g = inLut[static_cast<unsigned>(srow[x * 3 + 1]) >> 4u];
            float b = inLut[static_cast<unsigned>(srow[x * 3 + 2]) >> 4u];
            if (!isPq) {
                // ITU-R BT.2100 HLG OOTF (gamma = 1.2) scaled so 75% HLG (~0.265) aligns with SDR diffuse white.
                const float ys = 0.2627f * r + 0.6780f * g + 0.0593f * b;
                const float gain = ys > 1e-6f ? 3.2f * std::pow(ys, 0.2f) : 0.0f;
                r *= gain;
                g *= gain;
                b *= gain;
            }
            if (bt2020Primaries) {
                const float r709 = 1.6604910f * r - 0.5876411f * g - 0.0728499f * b;
                const float g709 = -0.1245505f * r + 1.1328999f * g - 0.0083494f * b;
                const float b709 = -0.0181508f * r - 0.1005789f * g + 1.1187297f * b;
                r = std::max(0.0f, r709);
                g = std::max(0.0f, g709);
                b = std::max(0.0f, b709);
            }
            // Luminance-preserving extended Reinhard tone-mapping to keep hue intact in bright highlights.
            const float lum = 0.2126f * r + 0.7152f * g + 0.0722f * b;
            if (lum > 1e-6f) {
                const float mapped = (lum * (1.0f + lum * invPeakSq)) / (1.0f + lum);
                const float scale = mapped / lum;
                r *= scale;
                g *= scale;
                b *= scale;
            }
            drow[x * 4 + 0] = detail::encodeSdr(r, outLut);
            drow[x * 4 + 1] = detail::encodeSdr(g, outLut);
            drow[x * 4 + 2] = detail::encodeSdr(b, outLut);
            drow[x * 4 + 3] = 255;
        }
    }
    return rgb8;
}

}  // namespace nt::video
