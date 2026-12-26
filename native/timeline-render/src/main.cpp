// Thread affinity: single-threaded CLI probe executable (main thread owns
// QCoreApplication/QGuiApplication, QRhi, QPainter, and FFmpeg contexts).

#include <QtCore/QBuffer>
#include <QtCore/QByteArray>
#include <QtCore/QCoreApplication>
#include <QtCore/QCryptographicHash>
#include <QtCore/QDir>
#include <QtCore/QFile>
#include <QtCore/QFileInfo>
#include <QtCore/QJsonArray>
#include <QtCore/QJsonDocument>
#include <QtCore/QJsonObject>
#include <QtCore/QString>
#include <QtCore/QStringList>
#include <QtCore/QTemporaryDir>
#include <QtCore/QVersionNumber>
#include <QtCore/qfloat16.h>
#include <QtGui/QColor>
#include <QtGui/QFont>
#include <QtGui/QFontDatabase>
#include <QtGui/QGuiApplication>
#include <QtGui/QImage>
#include <QtGui/QImageReader>
#include <QtGui/QImageWriter>
#include <QtGui/QMatrix4x4>
#include <QtGui/QPainter>
#include <rhi/qrhi.h>
#include <rhi/qrhi_platform.h>
#include <rhi/qshader.h>

#if defined(Q_OS_LINUX) && QT_CONFIG(vulkan)
#include <QtGui/QVulkanInstance>
#endif

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <optional>
#include <string>
#include <vector>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/dict.h>
#include <libavutil/error.h>
#include <libavutil/imgutils.h>
#include <libavutil/log.h>
#include <libavutil/opt.h>
#include <libavutil/pixfmt.h>
#include <libavutil/samplefmt.h>
#include <libswresample/swresample.h>
}

namespace {

// ---------------------------------------------------------------------------
// RAII deleters for FFmpeg C resources (native/AGENTS.md Rules 5 & 6)
// ---------------------------------------------------------------------------

struct AvCodecContextDeleter {
    void operator()(AVCodecContext* ctx) const noexcept { avcodec_free_context(&ctx); }
};
struct AvFormatContextDeleter {
    void operator()(AVFormatContext* ctx) const noexcept {
        if (ctx != nullptr) {
            if (ctx->pb != nullptr && (ctx->oformat == nullptr || (ctx->oformat->flags & AVFMT_NOFILE) == 0)) {
                avio_closep(&ctx->pb);
            }
            avformat_free_context(ctx);
        }
    }
};
struct AvFrameDeleter {
    void operator()(AVFrame* frame) const noexcept { av_frame_free(&frame); }
};
struct AvPacketDeleter {
    void operator()(AVPacket* pkt) const noexcept { av_packet_free(&pkt); }
};
struct SwrContextDeleter {
    void operator()(SwrContext* swr) const noexcept { swr_free(&swr); }
};

using CodecPtr = std::unique_ptr<AVCodecContext, AvCodecContextDeleter>;
using FormatPtr = std::unique_ptr<AVFormatContext, AvFormatContextDeleter>;
using FramePtr = std::unique_ptr<AVFrame, AvFrameDeleter>;
using PacketPtr = std::unique_ptr<AVPacket, AvPacketDeleter>;
using SwrPtr = std::unique_ptr<SwrContext, SwrContextDeleter>;

QString avErrorString(int errnum)
{
    std::array<char, AV_ERROR_MAX_STRING_SIZE> buf{};
    av_strerror(errnum, buf.data(), buf.size());
    return QString::fromUtf8(buf.data());
}

QString sha256Hex(const QByteArray& bytes)
{
    return QString::fromLatin1(QCryptographicHash::hash(bytes, QCryptographicHash::Sha256).toHex());
}

// ---------------------------------------------------------------------------
// Real open + encode + mux FFmpeg probes
// ---------------------------------------------------------------------------

struct VideoProbeSpec {
    QString id;
    QString container;
    QString extension;
    QString videoCodecName;
    AVPixelFormat pixelFormat = AV_PIX_FMT_YUV420P;
    bool withAlpha = false;
    QString audioCodecName;
    int width = 128;
    int height = 128;
    int fps = 24;
    int frameCount = 8;
    int sampleRate = 48000;
    std::vector<std::pair<std::string, std::string>> videoOptions;
};

struct AudioProbeSpec {
    QString id;
    QString container;
    QString extension;
    QString audioCodecName;
    int sampleRate = 48000;
    int totalSamples = 16384;
};

AVSampleFormat chooseSupportedSampleFormat(AVCodecContext* ctx, const AVCodec* codec)
{
    const void* rawFormats = nullptr;
    int count = 0;
    if (avcodec_get_supported_config(ctx, codec, AV_CODEC_CONFIG_SAMPLE_FORMAT, 0, &rawFormats, &count) >= 0 &&
        rawFormats != nullptr && count > 0) {
        const auto* formats = static_cast<const AVSampleFormat*>(rawFormats);
        return formats[0];
    }
    return AV_SAMPLE_FMT_FLTP;
}

bool drainEncoder(AVCodecContext* codecCtx,
                  AVFormatContext* fmtCtx,
                  AVStream* stream,
                  int& packetCount,
                  QString& errorOut)
{
    PacketPtr pkt(av_packet_alloc());
    if (!pkt) {
        errorOut = QStringLiteral("av_packet_alloc failed");
        return false;
    }
    for (;;) {
        const int rc = avcodec_receive_packet(codecCtx, pkt.get());
        if (rc == AVERROR(EAGAIN) || rc == AVERROR_EOF) {
            return true;
        }
        if (rc < 0) {
            errorOut = QStringLiteral("avcodec_receive_packet: %1").arg(avErrorString(rc));
            return false;
        }
        av_packet_rescale_ts(pkt.get(), codecCtx->time_base, stream->time_base);
        pkt->stream_index = stream->index;
        const int writeRc = av_interleaved_write_frame(fmtCtx, pkt.get());
        av_packet_unref(pkt.get());
        if (writeRc < 0) {
            errorOut = QStringLiteral("av_interleaved_write_frame: %1").arg(avErrorString(writeRc));
            return false;
        }
        ++packetCount;
    }
}

void fillSyntheticVideoFrame(AVFrame* frame, int frameIdx)
{
    const int w = frame->width;
    const int h = frame->height;
    if (frame->format == AV_PIX_FMT_YUV420P || frame->format == AV_PIX_FMT_YUVA420P) {
        for (int y = 0; y < h; ++y) {
            auto* row = frame->data[0] + y * frame->linesize[0];
            for (int x = 0; x < w; ++x) {
                row[x] = static_cast<uint8_t>(16 + ((x + y + frameIdx * 7) % 219));
            }
        }
        for (int y = 0; y < h / 2; ++y) {
            auto* uRow = frame->data[1] + y * frame->linesize[1];
            auto* vRow = frame->data[2] + y * frame->linesize[2];
            for (int x = 0; x < w / 2; ++x) {
                uRow[x] = static_cast<uint8_t>(96 + ((x + frameIdx * 3) % 64));
                vRow[x] = static_cast<uint8_t>(96 + ((y + frameIdx * 5) % 64));
            }
        }
        if (frame->format == AV_PIX_FMT_YUVA420P) {
            for (int y = 0; y < h; ++y) {
                auto* aRow = frame->data[3] + y * frame->linesize[3];
                for (int x = 0; x < w; ++x) {
                    if (x < w / 3) {
                        aRow[x] = 0;
                    } else if (x < (2 * w) / 3) {
                        aRow[x] = 128;
                    } else {
                        aRow[x] = 255;
                    }
                }
            }
        }
    } else if (frame->format == AV_PIX_FMT_NV12) {
        for (int y = 0; y < h; ++y) {
            auto* row = frame->data[0] + y * frame->linesize[0];
            for (int x = 0; x < w; ++x) {
                row[x] = static_cast<uint8_t>(16 + ((x + y + frameIdx * 7) % 219));
            }
        }
        for (int y = 0; y < h / 2; ++y) {
            auto* uvRow = frame->data[1] + y * frame->linesize[1];
            for (int x = 0; x < w / 2; ++x) {
                uvRow[x * 2] = static_cast<uint8_t>(96 + ((x + frameIdx * 3) % 64));
                uvRow[x * 2 + 1] = static_cast<uint8_t>(96 + ((y + frameIdx * 5) % 64));
            }
        }
    } else if (frame->format == AV_PIX_FMT_YUVA444P10LE) {
        for (int y = 0; y < h; ++y) {
            auto* yRow = reinterpret_cast<uint16_t*>(frame->data[0] + y * frame->linesize[0]);
            auto* uRow = reinterpret_cast<uint16_t*>(frame->data[1] + y * frame->linesize[1]);
            auto* vRow = reinterpret_cast<uint16_t*>(frame->data[2] + y * frame->linesize[2]);
            auto* aRow = reinterpret_cast<uint16_t*>(frame->data[3] + y * frame->linesize[3]);
            for (int x = 0; x < w; ++x) {
                yRow[x] = static_cast<uint16_t>(64 + ((x * 4 + y * 2 + frameIdx * 16) % 876));
                uRow[x] = static_cast<uint16_t>(384 + ((x + frameIdx * 4) % 256));
                vRow[x] = static_cast<uint16_t>(384 + ((y + frameIdx * 4) % 256));
                if (x < w / 3) {
                    aRow[x] = 0;
                } else if (x < (2 * w) / 3) {
                    aRow[x] = 512;
                } else {
                    aRow[x] = 1023;
                }
            }
        }
    }
}

bool encodeAudioTrack(AVCodecContext* audioCtx,
                      AVFormatContext* fmtCtx,
                      AVStream* audioStream,
                      int totalSamples,
                      int& audioPacketCount,
                      QString& errorOut)
{
    SwrContext* rawSwr = nullptr;
    AVChannelLayout stereo = AV_CHANNEL_LAYOUT_STEREO;
    int rc = swr_alloc_set_opts2(&rawSwr,
                                 &audioCtx->ch_layout,
                                 audioCtx->sample_fmt,
                                 audioCtx->sample_rate,
                                 &stereo,
                                 AV_SAMPLE_FMT_FLT,
                                 audioCtx->sample_rate,
                                 0,
                                 nullptr);
    SwrPtr swr(rawSwr);
    if (rc < 0 || !swr) {
        errorOut = QStringLiteral("swr_alloc_set_opts2: %1").arg(avErrorString(rc));
        return false;
    }
    rc = swr_init(swr.get());
    if (rc < 0) {
        errorOut = QStringLiteral("swr_init: %1").arg(avErrorString(rc));
        return false;
    }

    const int blockSize = audioCtx->frame_size > 0 ? audioCtx->frame_size : 1024;
    std::vector<float> interleaved(static_cast<std::size_t>(blockSize) * 2u, 0.0f);
    constexpr double kTwoPi = 6.28318530717958647692;
    int64_t pts = 0;

    while (pts < totalSamples) {
        const int remaining = static_cast<int>(totalSamples - pts);
        const int chunk = std::min(blockSize, remaining);
        // Fixed-frame-size encoders like Opus/MP3/AAC expect full frames except final flush.
        const int frameSamples = (audioCtx->frame_size > 0 &&
                                  (audioCtx->codec->capabilities & AV_CODEC_CAP_VARIABLE_FRAME_SIZE) == 0)
            ? blockSize
            : chunk;
        std::fill(interleaved.begin(), interleaved.end(), 0.0f);
        for (int i = 0; i < chunk; ++i) {
            const double t = static_cast<double>(pts + i) / static_cast<double>(audioCtx->sample_rate);
            const float sample = static_cast<float>(0.25 * std::sin(kTwoPi * 440.0 * t));
            interleaved[static_cast<std::size_t>(i) * 2u] = sample;
            interleaved[static_cast<std::size_t>(i) * 2u + 1u] = sample;
        }

        FramePtr frame(av_frame_alloc());
        if (!frame) {
            errorOut = QStringLiteral("av_frame_alloc failed");
            return false;
        }
        frame->format = audioCtx->sample_fmt;
        frame->sample_rate = audioCtx->sample_rate;
        frame->nb_samples = frameSamples;
        frame->pts = pts;
        rc = av_channel_layout_copy(&frame->ch_layout, &audioCtx->ch_layout);
        if (rc < 0) {
            errorOut = QStringLiteral("av_channel_layout_copy: %1").arg(avErrorString(rc));
            return false;
        }
        rc = av_frame_get_buffer(frame.get(), 0);
        if (rc < 0) {
            errorOut = QStringLiteral("av_frame_get_buffer (audio): %1").arg(avErrorString(rc));
            return false;
        }

        const uint8_t* srcData[1] = {reinterpret_cast<const uint8_t*>(interleaved.data())};
        rc = swr_convert(swr.get(), frame->data, frameSamples, srcData, frameSamples);
        if (rc < 0) {
            errorOut = QStringLiteral("swr_convert: %1").arg(avErrorString(rc));
            return false;
        }

        rc = avcodec_send_frame(audioCtx, frame.get());
        if (rc < 0) {
            errorOut = QStringLiteral("avcodec_send_frame (audio): %1").arg(avErrorString(rc));
            return false;
        }
        if (!drainEncoder(audioCtx, fmtCtx, audioStream, audioPacketCount, errorOut)) {
            return false;
        }
        pts += frameSamples;
    }

    rc = avcodec_send_frame(audioCtx, nullptr);
    if (rc < 0 && rc != AVERROR_EOF) {
        errorOut = QStringLiteral("avcodec_send_frame (audio flush): %1").arg(avErrorString(rc));
        return false;
    }
    return drainEncoder(audioCtx, fmtCtx, audioStream, audioPacketCount, errorOut);
}

QJsonObject runVideoMuxProbe(const VideoProbeSpec& spec, const QString& outDir, bool keepOutput)
{
    QJsonObject result{
        {QStringLiteral("id"), spec.id},
        {QStringLiteral("container"), spec.container},
        {QStringLiteral("videoCodec"), spec.videoCodecName},
        {QStringLiteral("audioCodec"), spec.audioCodecName},
        {QStringLiteral("pixelFormat"), QString::fromUtf8(av_get_pix_fmt_name(spec.pixelFormat))},
        {QStringLiteral("withAlpha"), spec.withAlpha},
        {QStringLiteral("available"), false},
        {QStringLiteral("registered"), false},
        {QStringLiteral("opened"), false},
        {QStringLiteral("videoPackets"), 0},
        {QStringLiteral("audioPackets"), 0},
        {QStringLiteral("outputBytes"), 0},
    };

    const AVCodec* videoEnc = avcodec_find_encoder_by_name(spec.videoCodecName.toUtf8().constData());
    if (videoEnc == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("video_encoder_not_registered"));
        return result;
    }
    const AVCodec* audioEnc = avcodec_find_encoder_by_name(spec.audioCodecName.toUtf8().constData());
    if (audioEnc == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("audio_encoder_not_registered"));
        return result;
    }
    result.insert(QStringLiteral("registered"), true);

    const QString outPath = QDir(outDir).filePath(spec.id + QStringLiteral(".") + spec.extension);
    const QByteArray outPathUtf8 = outPath.toUtf8();

    AVFormatContext* rawFmt = nullptr;
    int rc = avformat_alloc_output_context2(&rawFmt, nullptr, spec.container.toUtf8().constData(), outPathUtf8.constData());
    FormatPtr fmt(rawFmt);
    if (rc < 0 || !fmt) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_alloc_output_context2: %1").arg(avErrorString(rc)));
        return result;
    }

    CodecPtr videoCtx(avcodec_alloc_context3(videoEnc));
    if (!videoCtx) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_alloc_context3 (video) failed"));
        return result;
    }
    videoCtx->width = spec.width;
    videoCtx->height = spec.height;
    videoCtx->pix_fmt = spec.pixelFormat;
    videoCtx->framerate = AVRational{spec.fps, 1};
    videoCtx->time_base = AVRational{1, spec.fps};
    videoCtx->gop_size = spec.fps;
    videoCtx->max_b_frames = 0;
    videoCtx->bit_rate = 1000000;
    if ((fmt->oformat->flags & AVFMT_GLOBALHEADER) != 0) {
        videoCtx->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
    }
    for (const auto& [k, v] : spec.videoOptions) {
        rc = av_opt_set(videoCtx->priv_data, k.c_str(), v.c_str(), 0);
        if (rc < 0) {
            result.insert(QStringLiteral("error"),
                          QStringLiteral("av_opt_set(%1=%2): %3")
                              .arg(QString::fromStdString(k), QString::fromStdString(v), avErrorString(rc)));
            return result;
        }
    }

    rc = avcodec_open2(videoCtx.get(), videoEnc, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_open2 (video): %1").arg(avErrorString(rc)));
        return result;
    }

    CodecPtr audioCtx(avcodec_alloc_context3(audioEnc));
    if (!audioCtx) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_alloc_context3 (audio) failed"));
        return result;
    }
    audioCtx->sample_rate = spec.sampleRate;
    audioCtx->time_base = AVRational{1, spec.sampleRate};
    av_channel_layout_default(&audioCtx->ch_layout, 2);
    audioCtx->sample_fmt = chooseSupportedSampleFormat(audioCtx.get(), audioEnc);
    audioCtx->bit_rate = 128000;
    if ((fmt->oformat->flags & AVFMT_GLOBALHEADER) != 0) {
        audioCtx->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
    }

    rc = avcodec_open2(audioCtx.get(), audioEnc, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_open2 (audio): %1").arg(avErrorString(rc)));
        return result;
    }
    result.insert(QStringLiteral("opened"), true);

    AVStream* videoStream = avformat_new_stream(fmt.get(), nullptr);
    AVStream* audioStream = avformat_new_stream(fmt.get(), nullptr);
    if (videoStream == nullptr || audioStream == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_new_stream failed"));
        return result;
    }
    videoStream->time_base = videoCtx->time_base;
    audioStream->time_base = audioCtx->time_base;
    rc = avcodec_parameters_from_context(videoStream->codecpar, videoCtx.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_parameters_from_context (video): %1").arg(avErrorString(rc)));
        return result;
    }
    rc = avcodec_parameters_from_context(audioStream->codecpar, audioCtx.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_parameters_from_context (audio): %1").arg(avErrorString(rc)));
        return result;
    }
    if (spec.withAlpha && spec.container == QStringLiteral("webm")) {
        av_dict_set(&videoStream->metadata, "alpha_mode", "1", 0);
    }

    if (spec.container == QStringLiteral("mp4")) {
        av_opt_set(fmt->priv_data, "movflags", "+faststart", 0);
    }

    rc = avio_open(&fmt->pb, outPathUtf8.constData(), AVIO_FLAG_WRITE);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avio_open: %1").arg(avErrorString(rc)));
        return result;
    }

    rc = avformat_write_header(fmt.get(), nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_write_header: %1").arg(avErrorString(rc)));
        return result;
    }

    int videoPackets = 0;
    int audioPackets = 0;
    QString err;

    for (int i = 0; i < spec.frameCount; ++i) {
        FramePtr frame(av_frame_alloc());
        if (!frame) {
            result.insert(QStringLiteral("error"), QStringLiteral("av_frame_alloc failed"));
            return result;
        }
        frame->format = videoCtx->pix_fmt;
        frame->width = videoCtx->width;
        frame->height = videoCtx->height;
        frame->pts = i;
        rc = av_frame_get_buffer(frame.get(), 0);
        if (rc < 0) {
            result.insert(QStringLiteral("error"), QStringLiteral("av_frame_get_buffer (video): %1").arg(avErrorString(rc)));
            return result;
        }
        fillSyntheticVideoFrame(frame.get(), i);
        rc = avcodec_send_frame(videoCtx.get(), frame.get());
        if (rc < 0) {
            result.insert(QStringLiteral("error"), QStringLiteral("avcodec_send_frame (video): %1").arg(avErrorString(rc)));
            return result;
        }
        if (!drainEncoder(videoCtx.get(), fmt.get(), videoStream, videoPackets, err)) {
            result.insert(QStringLiteral("error"), err);
            return result;
        }
    }

    rc = avcodec_send_frame(videoCtx.get(), nullptr);
    if (rc < 0 && rc != AVERROR_EOF) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_send_frame (video flush): %1").arg(avErrorString(rc)));
        return result;
    }
    if (!drainEncoder(videoCtx.get(), fmt.get(), videoStream, videoPackets, err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }

    const int audioSamples = (spec.sampleRate * spec.frameCount) / spec.fps;
    if (!encodeAudioTrack(audioCtx.get(), fmt.get(), audioStream, audioSamples, audioPackets, err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }

    rc = av_write_trailer(fmt.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_write_trailer: %1").arg(avErrorString(rc)));
        return result;
    }
    avio_closep(&fmt->pb);

    const qint64 bytes = QFileInfo(outPath).size();
    result.insert(QStringLiteral("videoPackets"), videoPackets);
    result.insert(QStringLiteral("audioPackets"), audioPackets);
    result.insert(QStringLiteral("outputBytes"), bytes);
    result.insert(QStringLiteral("available"), videoPackets > 0 && audioPackets > 0 && bytes > 0);
    if (keepOutput) {
        result.insert(QStringLiteral("outputPath"), outPath);
    }
    return result;
}

QJsonObject runAudioMuxProbe(const AudioProbeSpec& spec, const QString& outDir, bool keepOutput)
{
    QJsonObject result{
        {QStringLiteral("id"), spec.id},
        {QStringLiteral("container"), spec.container},
        {QStringLiteral("audioCodec"), spec.audioCodecName},
        {QStringLiteral("available"), false},
        {QStringLiteral("registered"), false},
        {QStringLiteral("opened"), false},
        {QStringLiteral("audioPackets"), 0},
        {QStringLiteral("outputBytes"), 0},
    };

    const AVCodec* audioEnc = avcodec_find_encoder_by_name(spec.audioCodecName.toUtf8().constData());
    if (audioEnc == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("audio_encoder_not_registered"));
        return result;
    }
    result.insert(QStringLiteral("registered"), true);

    const QString outPath = QDir(outDir).filePath(spec.id + QStringLiteral(".") + spec.extension);
    const QByteArray outPathUtf8 = outPath.toUtf8();

    AVFormatContext* rawFmt = nullptr;
    int rc = avformat_alloc_output_context2(&rawFmt, nullptr, spec.container.toUtf8().constData(), outPathUtf8.constData());
    FormatPtr fmt(rawFmt);
    if (rc < 0 || !fmt) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_alloc_output_context2: %1").arg(avErrorString(rc)));
        return result;
    }

    CodecPtr audioCtx(avcodec_alloc_context3(audioEnc));
    if (!audioCtx) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_alloc_context3 failed"));
        return result;
    }
    audioCtx->sample_rate = spec.sampleRate;
    audioCtx->time_base = AVRational{1, spec.sampleRate};
    av_channel_layout_default(&audioCtx->ch_layout, 2);
    audioCtx->sample_fmt = chooseSupportedSampleFormat(audioCtx.get(), audioEnc);
    if (audioEnc->id == AV_CODEC_ID_MP3) {
        audioCtx->bit_rate = 192000;
    }
    if ((fmt->oformat->flags & AVFMT_GLOBALHEADER) != 0) {
        audioCtx->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
    }

    rc = avcodec_open2(audioCtx.get(), audioEnc, nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_open2: %1").arg(avErrorString(rc)));
        return result;
    }
    result.insert(QStringLiteral("opened"), true);

    AVStream* audioStream = avformat_new_stream(fmt.get(), nullptr);
    if (audioStream == nullptr) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_new_stream failed"));
        return result;
    }
    audioStream->time_base = audioCtx->time_base;
    rc = avcodec_parameters_from_context(audioStream->codecpar, audioCtx.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avcodec_parameters_from_context: %1").arg(avErrorString(rc)));
        return result;
    }

    rc = avio_open(&fmt->pb, outPathUtf8.constData(), AVIO_FLAG_WRITE);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avio_open: %1").arg(avErrorString(rc)));
        return result;
    }

    rc = avformat_write_header(fmt.get(), nullptr);
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("avformat_write_header: %1").arg(avErrorString(rc)));
        return result;
    }

    int audioPackets = 0;
    QString err;
    if (!encodeAudioTrack(audioCtx.get(), fmt.get(), audioStream, spec.totalSamples, audioPackets, err)) {
        result.insert(QStringLiteral("error"), err);
        return result;
    }

    rc = av_write_trailer(fmt.get());
    if (rc < 0) {
        result.insert(QStringLiteral("error"), QStringLiteral("av_write_trailer: %1").arg(avErrorString(rc)));
        return result;
    }
    avio_closep(&fmt->pb);

    const qint64 bytes = QFileInfo(outPath).size();
    result.insert(QStringLiteral("audioPackets"), audioPackets);
    result.insert(QStringLiteral("outputBytes"), bytes);
    result.insert(QStringLiteral("available"), audioPackets > 0 && bytes > 0);
    if (keepOutput) {
        result.insert(QStringLiteral("outputPath"), outPath);
    }
    return result;
}

QJsonObject runPngQImageProbe(const QString& outDir, bool keepOutput)
{
    QImage img(64, 64, QImage::Format_RGBA8888);
    img.fill(Qt::transparent);
    for (int y = 0; y < 64; ++y) {
        for (int x = 0; x < 64; ++x) {
            if (x < 16) {
                img.setPixelColor(x, y, QColor(0, 0, 0, 0));
            } else if (x < 48) {
                img.setPixelColor(x, y, QColor(40 + x * 3, 90 + y * 2, 180, 128));
            } else {
                img.setPixelColor(x, y, QColor(200, 120, 60, 255));
            }
        }
    }

    QByteArray encoded;
    QBuffer writeBuf(&encoded);
    writeBuf.open(QIODevice::WriteOnly);
    const bool saved = img.save(&writeBuf, "PNG");
    writeBuf.close();

    QBuffer readBuf(&encoded);
    readBuf.open(QIODevice::ReadOnly);
    QImageReader reader(&readBuf, "PNG");
    const QImage decoded = reader.read().convertToFormat(QImage::Format_RGBA8888);

    const bool alphaOk = !decoded.isNull() && decoded.size() == QSize(64, 64) &&
        decoded.pixelColor(4, 4).alpha() == 0 &&
        decoded.pixelColor(32, 32).alpha() == 128 &&
        decoded.pixelColor(56, 32).alpha() == 255;

    QJsonObject result{
        {QStringLiteral("id"), QStringLiteral("png_qimage")},
        {QStringLiteral("container"), QStringLiteral("png")},
        {QStringLiteral("available"), saved && alphaOk && !encoded.isEmpty()},
        {QStringLiteral("outputBytes"), static_cast<qint64>(encoded.size())},
        {QStringLiteral("alphaPreserved"), alphaOk},
        {QStringLiteral("sha256"), sha256Hex(encoded)},
    };
    if (keepOutput && saved) {
        const QString outPath = QDir(outDir).filePath(QStringLiteral("png_qimage.png"));
        QFile f(outPath);
        if (f.open(QIODevice::WriteOnly)) {
            f.write(encoded);
            result.insert(QStringLiteral("outputPath"), outPath);
        }
    }
    return result;
}

int runCapabilitiesCommand(int argc, char** argv, const QString& keepOutputsDir)
{
    QCoreApplication app(argc, argv);
    av_log_set_level(AV_LOG_QUIET);

    std::optional<QTemporaryDir> tempDir;
    QString outDir = keepOutputsDir;
    const bool keepOutputs = !keepOutputsDir.isEmpty();
    if (!keepOutputs) {
        tempDir.emplace();
        if (!tempDir->isValid()) {
            std::fprintf(stderr, "Failed to create temporary directory for encoder probes\n");
            return 1;
        }
        outDir = tempDir->path();
    } else {
        QDir().mkpath(outDir);
    }

    const QString cfg = QString::fromUtf8(avcodec_configuration());
    const QString license = QString::fromUtf8(avcodec_license());
    QJsonArray disallowedFound;
    for (const char* name : {"libopenh264", "libx264", "libx265"}) {
        if (avcodec_find_encoder_by_name(name) != nullptr) {
            disallowedFound.append(QString::fromLatin1(name));
        }
    }
    const bool hasEnableGpl = cfg.contains(QLatin1String("--enable-gpl"));
    const bool hasEnableNonfree = cfg.contains(QLatin1String("--enable-nonfree"));
    const bool hasEnableOpenh264 = cfg.contains(QLatin1String("--enable-libopenh264"));
    const bool d2Compliant = !hasEnableGpl && !hasEnableNonfree && !hasEnableOpenh264 && disallowedFound.isEmpty();

    QJsonObject probes;
    probes.insert(QStringLiteral("h264_videotoolbox_mp4"),
                  runVideoMuxProbe(
                      VideoProbeSpec{
                          .id = QStringLiteral("h264_videotoolbox_mp4"),
                          .container = QStringLiteral("mp4"),
                          .extension = QStringLiteral("mp4"),
                          .videoCodecName = QStringLiteral("h264_videotoolbox"),
                          .pixelFormat = AV_PIX_FMT_YUV420P,
                          .withAlpha = false,
                          .audioCodecName = QStringLiteral("aac"),
                      },
                      outDir,
                      keepOutputs));

    probes.insert(QStringLiteral("h264_mf_mp4"),
                  runVideoMuxProbe(
                      VideoProbeSpec{
                          .id = QStringLiteral("h264_mf_mp4"),
                          .container = QStringLiteral("mp4"),
                          .extension = QStringLiteral("mp4"),
                          .videoCodecName = QStringLiteral("h264_mf"),
                          .pixelFormat = AV_PIX_FMT_NV12,
                          .withAlpha = false,
                          .audioCodecName = QStringLiteral("aac"),
                      },
                      outDir,
                      keepOutputs));

    probes.insert(QStringLiteral("webm_vp9_opus"),
                  runVideoMuxProbe(
                      VideoProbeSpec{
                          .id = QStringLiteral("webm_vp9_opus"),
                          .container = QStringLiteral("webm"),
                          .extension = QStringLiteral("webm"),
                          .videoCodecName = QStringLiteral("libvpx-vp9"),
                          .pixelFormat = AV_PIX_FMT_YUV420P,
                          .withAlpha = false,
                          .audioCodecName = QStringLiteral("libopus"),
                          .videoOptions = {{"row-mt", "1"}, {"cpu-used", "6"}},
                      },
                      outDir,
                      keepOutputs));

    probes.insert(QStringLiteral("webm_vp9_alpha_opus"),
                  runVideoMuxProbe(
                      VideoProbeSpec{
                          .id = QStringLiteral("webm_vp9_alpha_opus"),
                          .container = QStringLiteral("webm"),
                          .extension = QStringLiteral("webm"),
                          .videoCodecName = QStringLiteral("libvpx-vp9"),
                          .pixelFormat = AV_PIX_FMT_YUVA420P,
                          .withAlpha = true,
                          .audioCodecName = QStringLiteral("libopus"),
                          .videoOptions = {{"row-mt", "1"}, {"cpu-used", "6"}, {"auto-alt-ref", "0"}},
                      },
                      outDir,
                      keepOutputs));

    probes.insert(QStringLiteral("prores_ks_alpha_mov"),
                  runVideoMuxProbe(
                      VideoProbeSpec{
                          .id = QStringLiteral("prores_ks_alpha_mov"),
                          .container = QStringLiteral("mov"),
                          .extension = QStringLiteral("mov"),
                          .videoCodecName = QStringLiteral("prores_ks"),
                          .pixelFormat = AV_PIX_FMT_YUVA444P10LE,
                          .withAlpha = true,
                          .audioCodecName = QStringLiteral("pcm_s16le"),
                          .frameCount = 4,
                          .videoOptions = {{"profile", "4"}, {"alpha_bits", "16"}},
                      },
                      outDir,
                      keepOutputs));

    probes.insert(QStringLiteral("mp3_libmp3lame"),
                  runAudioMuxProbe(
                      AudioProbeSpec{
                          .id = QStringLiteral("mp3_libmp3lame"),
                          .container = QStringLiteral("mp3"),
                          .extension = QStringLiteral("mp3"),
                          .audioCodecName = QStringLiteral("libmp3lame"),
                      },
                      outDir,
                      keepOutputs));

    probes.insert(QStringLiteral("wav_pcm_s16le"),
                  runAudioMuxProbe(
                      AudioProbeSpec{
                          .id = QStringLiteral("wav_pcm_s16le"),
                          .container = QStringLiteral("wav"),
                          .extension = QStringLiteral("wav"),
                          .audioCodecName = QStringLiteral("pcm_s16le"),
                      },
                      outDir,
                      keepOutputs));

    probes.insert(QStringLiteral("png_qimage"), runPngQImageProbe(outDir, keepOutputs));

    const QJsonObject root{
        {QStringLiteral("command"), QStringLiteral("capabilities")},
        {QStringLiteral("qtVersion"), QString::fromLatin1(qVersion())},
        {QStringLiteral("ffmpeg"),
         QJsonObject{
             {QStringLiteral("avcodecVersion"),
              QStringLiteral("%1.%2.%3")
                  .arg(AV_VERSION_MAJOR(avcodec_version()))
                  .arg(AV_VERSION_MINOR(avcodec_version()))
                  .arg(AV_VERSION_MICRO(avcodec_version()))},
             {QStringLiteral("avformatVersion"),
              QStringLiteral("%1.%2.%3")
                  .arg(AV_VERSION_MAJOR(avformat_version()))
                  .arg(AV_VERSION_MINOR(avformat_version()))
                  .arg(AV_VERSION_MICRO(avformat_version()))},
             {QStringLiteral("license"), license},
             {QStringLiteral("configuration"), cfg},
         }},
        {QStringLiteral("d2Compliance"),
         QJsonObject{
             {QStringLiteral("compliant"), d2Compliant},
             {QStringLiteral("hasEnableGpl"), hasEnableGpl},
             {QStringLiteral("hasEnableNonfree"), hasEnableNonfree},
             {QStringLiteral("hasEnableLibopenh264"), hasEnableOpenh264},
             {QStringLiteral("disallowedEncodersRegistered"), disallowedFound},
         }},
        {QStringLiteral("probes"), probes},
    };

    const QByteArray json = QJsonDocument(root).toJson(QJsonDocument::Indented);
    std::fwrite(json.constData(), 1, static_cast<std::size_t>(json.size()), stdout);
    return d2Compliant ? 0 : 2;
}

// ---------------------------------------------------------------------------
// Direct QRhi offscreen render + baked .qsb shader + font + image format probe
// ---------------------------------------------------------------------------

struct ProbeUniforms {
    std::array<float, 16> mvp{};
    std::array<float, 4> params{};
};
static_assert(sizeof(ProbeUniforms) == 80);

struct QuadVertex {
    float x = 0.0f;
    float y = 0.0f;
    float u = 0.0f;
    float v = 0.0f;
};
static_assert(sizeof(QuadVertex) == 16);

QShader loadBakedShader(const QString& resourcePath)
{
    QFile file(resourcePath);
    if (!file.open(QIODevice::ReadOnly)) {
        return {};
    }
    return QShader::fromSerialized(file.readAll());
}

struct PlatformRhiHandle {
#if defined(Q_OS_LINUX) && QT_CONFIG(vulkan)
    QVulkanInstance vulkanInstance;
#endif
    std::unique_ptr<QRhi> rhi;
    bool usedSoftwareRenderer = false;
    QString error;

    bool create()
    {
#if defined(Q_OS_MACOS)
        QRhiMetalInitParams params;
        rhi.reset(QRhi::create(QRhi::Metal, &params));
        if (!rhi) {
            error = QStringLiteral("QRhi::create(Metal) returned null");
            return false;
        }
        return true;
#elif defined(Q_OS_WIN)
        QRhiD3D11InitParams params;
        const bool preferSw = qEnvironmentVariableIntValue("QSG_RHI_PREFER_SOFTWARE_RENDERER") != 0;
        if (!preferSw) {
            rhi.reset(QRhi::create(QRhi::D3D11, &params));
        }
        if (!rhi) {
            rhi.reset(QRhi::create(QRhi::D3D11, &params, QRhi::PreferSoftwareRenderer));
            usedSoftwareRenderer = (rhi != nullptr);
        }
        if (!rhi) {
            error = QStringLiteral("QRhi::create(D3D11/WARP) returned null");
            return false;
        }
        return true;
#elif defined(Q_OS_LINUX) && QT_CONFIG(vulkan)
        vulkanInstance.setApiVersion(QVersionNumber(1, 1));
        vulkanInstance.setExtensions(QRhiVulkanInitParams::preferredInstanceExtensions());
        if (!vulkanInstance.create()) {
            error = QStringLiteral("QVulkanInstance::create failed (errorCode=%1)").arg(vulkanInstance.errorCode());
            return false;
        }
        QRhiVulkanInitParams params;
        params.inst = &vulkanInstance;
        rhi.reset(QRhi::create(QRhi::Vulkan, &params));
        if (!rhi) {
            error = QStringLiteral("QRhi::create(Vulkan) returned null");
            return false;
        }
        return true;
#else
        error = QStringLiteral("Unsupported platform for hardware/software QRhi probe");
        return false;
#endif
    }
};

QJsonObject renderOffscreenTarget(QRhi* rhi,
                                  const QShader& vertShader,
                                  const QShader& fragShader,
                                  QRhiTexture::Format format,
                                  const QString& formatLabel,
                                  float hdrBoost)
{
    constexpr int kSize = 64;
    const QSize pixelSize(kSize, kSize);
    const bool formatSupported = rhi->isTextureFormatSupported(format);

    QJsonObject report{
        {QStringLiteral("format"), formatLabel},
        {QStringLiteral("width"), kSize},
        {QStringLiteral("height"), kSize},
        {QStringLiteral("supported"), formatSupported},
        {QStringLiteral("ok"), false},
    };
    if (!formatSupported) {
        report.insert(QStringLiteral("error"), QStringLiteral("texture_format_unsupported"));
        return report;
    }

    std::unique_ptr<QRhiTexture> colorTex(
        rhi->newTexture(format, pixelSize, 1, QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    if (!colorTex || !colorTex->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_texture_failed"));
        return report;
    }

    std::unique_ptr<QRhiTextureRenderTarget> rt(rhi->newTextureRenderTarget({colorTex.get()}));
    std::unique_ptr<QRhiRenderPassDescriptor> rpDesc(rt->newCompatibleRenderPassDescriptor());
    rt->setRenderPassDescriptor(rpDesc.get());
    if (!rt->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_render_target_failed"));
        return report;
    }

    const std::array<QuadVertex, 4> vertices{{
        {-1.0f, -1.0f, 0.0f, 0.0f},
        { 1.0f, -1.0f, 1.0f, 0.0f},
        {-1.0f,  1.0f, 0.0f, 1.0f},
        { 1.0f,  1.0f, 1.0f, 1.0f},
    }};
    std::unique_ptr<QRhiBuffer> vbuf(
        rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer, static_cast<quint32>(sizeof(vertices))));
    if (!vbuf || !vbuf->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_vbuf_failed"));
        return report;
    }

    ProbeUniforms uniforms;
    const QMatrix4x4 corr = rhi->clipSpaceCorrMatrix();
    std::memcpy(uniforms.mvp.data(), corr.constData(), sizeof(uniforms.mvp));
    uniforms.params = {1.0f, hdrBoost, 0.0f, 0.0f};

    std::unique_ptr<QRhiBuffer> ubuf(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, static_cast<quint32>(sizeof(uniforms))));
    if (!ubuf || !ubuf->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_ubuf_failed"));
        return report;
    }

    std::unique_ptr<QRhiShaderResourceBindings> srb(rhi->newShaderResourceBindings());
    srb->setBindings({
        QRhiShaderResourceBinding::uniformBuffer(
            0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage, ubuf.get()),
    });
    if (!srb->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_srb_failed"));
        return report;
    }

    std::unique_ptr<QRhiGraphicsPipeline> pipeline(rhi->newGraphicsPipeline());
    pipeline->setTopology(QRhiGraphicsPipeline::TriangleStrip);
    pipeline->setShaderStages({
        {QRhiShaderStage::Vertex, vertShader},
        {QRhiShaderStage::Fragment, fragShader},
    });
    QRhiVertexInputLayout inputLayout;
    inputLayout.setBindings({{sizeof(QuadVertex)}});
    inputLayout.setAttributes({
        {0, 0, QRhiVertexInputAttribute::Float2, 0},
        {0, 1, QRhiVertexInputAttribute::Float2, 2 * sizeof(float)},
    });
    pipeline->setVertexInputLayout(inputLayout);
    pipeline->setShaderResourceBindings(srb.get());
    pipeline->setRenderPassDescriptor(rpDesc.get());

    QRhiGraphicsPipeline::TargetBlend blend;
    blend.enable = true;
    blend.srcColor = QRhiGraphicsPipeline::One;
    blend.dstColor = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    blend.srcAlpha = QRhiGraphicsPipeline::One;
    blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    pipeline->setTargetBlends({blend});

    if (!pipeline->create()) {
        report.insert(QStringLiteral("error"), QStringLiteral("create_pipeline_failed"));
        return report;
    }

    QRhiCommandBuffer* cb = nullptr;
    if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess || cb == nullptr) {
        report.insert(QStringLiteral("error"), QStringLiteral("begin_offscreen_frame_failed"));
        return report;
    }

    QRhiResourceUpdateBatch* uploads = rhi->nextResourceUpdateBatch();
    uploads->uploadStaticBuffer(vbuf.get(), vertices.data());
    uploads->updateDynamicBuffer(ubuf.get(), 0, static_cast<quint32>(sizeof(uniforms)), &uniforms);

    cb->beginPass(rt.get(), QColor(0, 0, 0, 0), {1.0f, 0}, uploads);
    cb->setGraphicsPipeline(pipeline.get());
    cb->setViewport(QRhiViewport(0.0f, 0.0f, static_cast<float>(kSize), static_cast<float>(kSize)));
    cb->setShaderResources(srb.get());
    const QRhiCommandBuffer::VertexInput vInput(vbuf.get(), 0);
    cb->setVertexInput(0, 1, &vInput);
    cb->draw(4);
    cb->endPass();

    QRhiReadbackResult readback;
    bool readbackDone = false;
    readback.completed = [&readbackDone] { readbackDone = true; };
    QRhiResourceUpdateBatch* readBatch = rhi->nextResourceUpdateBatch();
    readBatch->readBackTexture(QRhiReadbackDescription(colorTex.get()), &readback);
    cb->resourceUpdate(readBatch);

    if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
        report.insert(QStringLiteral("error"), QStringLiteral("end_offscreen_frame_failed"));
        return report;
    }
    rhi->finish();

    const int expectedBytes = kSize * kSize * (format == QRhiTexture::RGBA16F ? 8 : 4);
    if (!readbackDone || readback.data.size() != expectedBytes) {
        report.insert(QStringLiteral("error"),
                      QStringLiteral("readback_mismatch: done=%1 bytes=%2 expected=%3")
                          .arg(readbackDone)
                          .arg(readback.data.size())
                          .arg(expectedBytes));
        return report;
    }

    const int totalPixels = kSize * kSize;
    int transparentPixels = 0;
    int semiTransparentPixels = 0;
    int opaquePixels = 0;
    int nonFiniteValues = 0;
    double alphaSum = 0.0;
    float minAlpha = 2.0f;
    float maxAlpha = -1.0f;
    float maxRgb = 0.0f;

    const char* raw = readback.data.constData();
    for (int i = 0; i < totalPixels; ++i) {
        float rgba[4]{};
        if (format == QRhiTexture::RGBA16F) {
            qfloat16 half[4];
            std::memcpy(half, raw + static_cast<std::size_t>(i) * 8u, 8u);
            for (int c = 0; c < 4; ++c) {
                rgba[c] = static_cast<float>(half[c]);
                if (!std::isfinite(rgba[c])) {
                    ++nonFiniteValues;
                }
            }
        } else {
            for (int c = 0; c < 4; ++c) {
                rgba[c] = static_cast<float>(static_cast<unsigned char>(raw[i * 4 + c])) / 255.0f;
            }
        }
        const float a = rgba[3];
        minAlpha = std::min(minAlpha, a);
        maxAlpha = std::max(maxAlpha, a);
        alphaSum += static_cast<double>(a);
        maxRgb = std::max(maxRgb, std::max({rgba[0], rgba[1], rgba[2]}));
        if (a <= 0.0005f) {
            ++transparentPixels;
        } else if (a >= 0.9995f) {
            ++opaquePixels;
        } else {
            ++semiTransparentPixels;
        }
    }

    const int nonOpaquePixels = transparentPixels + semiTransparentPixels;
    const bool alphaVerified = (transparentPixels > 0) && (semiTransparentPixels > 0) &&
        (opaquePixels > 0) && (nonOpaquePixels > 0) && (nonFiniteValues == 0);
    const bool hdrVerified = (format != QRhiTexture::RGBA16F) || (maxRgb > 1.05f);

    report.insert(QStringLiteral("ok"), alphaVerified && hdrVerified);
    report.insert(QStringLiteral("readbackBytes"), readback.data.size());
    report.insert(QStringLiteral("sha256"), sha256Hex(readback.data));
    report.insert(QStringLiteral("minAlpha"), static_cast<double>(minAlpha));
    report.insert(QStringLiteral("maxAlpha"), static_cast<double>(maxAlpha));
    report.insert(QStringLiteral("meanAlpha"), alphaSum / static_cast<double>(totalPixels));
    report.insert(QStringLiteral("maxRgb"), static_cast<double>(maxRgb));
    report.insert(QStringLiteral("transparentPixels"), transparentPixels);
    report.insert(QStringLiteral("semiTransparentPixels"), semiTransparentPixels);
    report.insert(QStringLiteral("opaquePixels"), opaquePixels);
    report.insert(QStringLiteral("nonOpaquePixels"), nonOpaquePixels);
    report.insert(QStringLiteral("nonFiniteValues"), nonFiniteValues);
    report.insert(QStringLiteral("alphaVerified"), alphaVerified);
    if (format == QRhiTexture::RGBA16F) {
        report.insert(QStringLiteral("hdrAboveOneVerified"), hdrVerified);
    }
    return report;
}

QJsonObject runBundledFontProbe(const QString& requestedFontsDir)
{
    QString fontsDir = requestedFontsDir;
    if (fontsDir.isEmpty()) {
        fontsDir = qEnvironmentVariable("NODETOOL_TIMELINE_FONTS_DIR");
    }

    QJsonObject report{
        {QStringLiteral("fontsDir"), fontsDir},
        {QStringLiteral("ok"), false},
    };
    if (fontsDir.isEmpty() || !QDir(fontsDir).exists()) {
        report.insert(QStringLiteral("error"), QStringLiteral("fonts_dir_missing"));
        return report;
    }

    // CoreText on macOS requires an absolute file path for addApplicationFont.
    const QString absFontsDir = QFileInfo(fontsDir).absoluteFilePath();
    report.insert(QStringLiteral("fontsDir"), absFontsDir);

    const QDir dir(absFontsDir);
    const QStringList ttfFiles = dir.entryList({QStringLiteral("*.ttf"), QStringLiteral("*.otf")},
                                               QDir::Files,
                                               QDir::Name);
    QJsonArray loadedFiles;
    QJsonArray loadedFamilies;
    QString primaryFamily;
    QString primaryFile;

    for (const QString& fileName : ttfFiles) {
        const QString fullPath = dir.absoluteFilePath(fileName);
        const int fontId = QFontDatabase::addApplicationFont(fullPath);
        if (fontId >= 0) {
            loadedFiles.append(fileName);
            const QStringList families = QFontDatabase::applicationFontFamilies(fontId);
            for (const QString& fam : families) {
                if (!loadedFamilies.contains(fam)) {
                    loadedFamilies.append(fam);
                }
            }
            if (primaryFamily.isEmpty() && !families.isEmpty() && fileName.startsWith(QLatin1String("Inter"))) {
                primaryFamily = families.first();
                primaryFile = fileName;
            }
        }
    }
    if (primaryFamily.isEmpty() && !loadedFamilies.isEmpty()) {
        primaryFamily = loadedFamilies.first().toString();
        primaryFile = loadedFiles.first().toString();
    }

    report.insert(QStringLiteral("loadedFontFileCount"), loadedFiles.size());
    report.insert(QStringLiteral("loadedFontFiles"), loadedFiles);
    report.insert(QStringLiteral("loadedFamilies"), loadedFamilies);
    report.insert(QStringLiteral("primaryFile"), primaryFile);
    report.insert(QStringLiteral("primaryFamily"), primaryFamily);

    if (primaryFamily.isEmpty()) {
        report.insert(QStringLiteral("error"), QStringLiteral("no_application_fonts_loaded"));
        return report;
    }

    QImage canvas(256, 64, QImage::Format_RGBA8888_Premultiplied);
    canvas.fill(Qt::transparent);
    {
        QPainter painter(&canvas);
        painter.setRenderHint(QPainter::Antialiasing, true);
        painter.setRenderHint(QPainter::TextAntialiasing, true);
        QFont font(primaryFamily);
        font.setPixelSize(34);
        font.setWeight(QFont::DemiBold);
        painter.setFont(font);
        painter.setPen(QColor(255, 255, 255, 230));
        painter.drawText(canvas.rect(), Qt::AlignCenter, QStringLiteral("NodeTool A1"));
    }

    int inkedPixels = 0;
    int antiAliasedPixels = 0;
    int transparentPixels = 0;
    for (int y = 0; y < canvas.height(); ++y) {
        const auto* row = canvas.constScanLine(y);
        for (int x = 0; x < canvas.width(); ++x) {
            const uint8_t a = row[x * 4 + 3];
            if (a == 0) {
                ++transparentPixels;
            } else {
                ++inkedPixels;
                if (a < 230) {
                    ++antiAliasedPixels;
                }
            }
        }
    }

    const QByteArray rawBytes(reinterpret_cast<const char*>(canvas.constBits()),
                              static_cast<qsizetype>(canvas.sizeInBytes()));
    report.insert(QStringLiteral("inkedPixels"), inkedPixels);
    report.insert(QStringLiteral("antiAliasedPixels"), antiAliasedPixels);
    report.insert(QStringLiteral("transparentPixels"), transparentPixels);
    report.insert(QStringLiteral("sha256"), sha256Hex(rawBytes));
    report.insert(QStringLiteral("ok"), inkedPixels > 100 && transparentPixels > 0);
    return report;
}

QJsonObject testImageFormatRoundtrip(const QByteArray& formatName)
{
    QImage src(16, 16, QImage::Format_RGBA8888);
    for (int y = 0; y < 16; ++y) {
        for (int x = 0; x < 16; ++x) {
            src.setPixelColor(x, y, QColor(x * 16, y * 16, 128, formatName == "jpeg" ? 255 : (x < 8 ? 64 : 255)));
        }
    }
    QByteArray data;
    QBuffer writeBuf(&data);
    writeBuf.open(QIODevice::WriteOnly);
    QImageWriter writer(&writeBuf, formatName);
    const bool written = writer.write(src);
    const QString writeErr = written ? QString() : writer.errorString();
    writeBuf.close();

    QBuffer readBuf(&data);
    readBuf.open(QIODevice::ReadOnly);
    QImageReader reader(&readBuf, formatName);
    const QImage decoded = reader.read();
    const bool readOk = !decoded.isNull() && decoded.size() == QSize(16, 16);

    QJsonObject obj{
        {QStringLiteral("written"), written},
        {QStringLiteral("read"), readOk},
        {QStringLiteral("bytes"), static_cast<qint64>(data.size())},
    };
    if (!written) {
        obj.insert(QStringLiteral("writeError"), writeErr);
    }
    if (!readOk) {
        obj.insert(QStringLiteral("readError"), reader.errorString());
    }
    return obj;
}

int runProbeRhiCommand(int argc, char** argv, const QString& fontsDir)
{
    QGuiApplication app(argc, argv);

    QJsonArray libPaths;
    for (const QString& p : QCoreApplication::libraryPaths()) {
        libPaths.append(p);
    }

    QJsonArray readerFormats;
    bool hasPng = false;
    bool hasJpeg = false;
    bool hasWebp = false;
    for (const QByteArray& fmt : QImageReader::supportedImageFormats()) {
        const QString s = QString::fromLatin1(fmt).toLower();
        readerFormats.append(s);
        if (s == QLatin1String("png")) {
            hasPng = true;
        } else if (s == QLatin1String("jpeg") || s == QLatin1String("jpg")) {
            hasJpeg = true;
        } else if (s == QLatin1String("webp")) {
            hasWebp = true;
        }
    }

    QJsonObject imageFormatsObj{
        {QStringLiteral("supportedReaderFormats"), readerFormats},
        {QStringLiteral("png"), hasPng},
        {QStringLiteral("jpeg"), hasJpeg},
        {QStringLiteral("webp"), hasWebp},
        {QStringLiteral("roundtrip"),
         QJsonObject{
             {QStringLiteral("png"), testImageFormatRoundtrip("png")},
             {QStringLiteral("jpeg"), testImageFormatRoundtrip("jpeg")},
             {QStringLiteral("webp"), testImageFormatRoundtrip("webp")},
         }},
    };

    const QShader vert = loadBakedShader(QStringLiteral(":/probe/alpha_gradient.vert.qsb"));
    const QShader frag = loadBakedShader(QStringLiteral(":/probe/alpha_gradient.frag.qsb"));
    const bool shadersLoaded = vert.isValid() && frag.isValid();

    PlatformRhiHandle platformRhi;
    const bool rhiCreated = shadersLoaded && platformRhi.create();

    QJsonObject rgba8Report;
    QJsonObject rgba16fReport;
    QString rhiBackend;
    QString driverDeviceName;

    if (rhiCreated) {
        rhiBackend = QString::fromLatin1(platformRhi.rhi->backendName());
        driverDeviceName = QString::fromUtf8(platformRhi.rhi->driverInfo().deviceName);
        rgba8Report = renderOffscreenTarget(
            platformRhi.rhi.get(), vert, frag, QRhiTexture::RGBA8, QStringLiteral("RGBA8"), 1.0f);
        rgba16fReport = renderOffscreenTarget(
            platformRhi.rhi.get(), vert, frag, QRhiTexture::RGBA16F, QStringLiteral("RGBA16F"), 1.5f);
    }

    const QJsonObject fontReport = runBundledFontProbe(fontsDir);

    const bool ok = shadersLoaded && rhiCreated &&
        rgba8Report.value(QStringLiteral("ok")).toBool() &&
        rgba16fReport.value(QStringLiteral("ok")).toBool() &&
        fontReport.value(QStringLiteral("ok")).toBool() &&
        hasPng && hasJpeg && hasWebp;

    QJsonObject root{
        {QStringLiteral("command"), QStringLiteral("probe-rhi")},
        {QStringLiteral("ok"), ok},
        {QStringLiteral("qtVersion"), QString::fromLatin1(qVersion())},
        {QStringLiteral("platformName"), QGuiApplication::platformName()},
        {QStringLiteral("libraryPaths"), libPaths},
        {QStringLiteral("shadersLoaded"), shadersLoaded},
        {QStringLiteral("rhiCreated"), rhiCreated},
        {QStringLiteral("rhiBackend"), rhiBackend},
        {QStringLiteral("driverDeviceName"), driverDeviceName},
        {QStringLiteral("usedSoftwareRenderer"), platformRhi.usedSoftwareRenderer},
        {QStringLiteral("rgba8"), rgba8Report},
        {QStringLiteral("rgba16f"), rgba16fReport},
        {QStringLiteral("fontRasterization"), fontReport},
        {QStringLiteral("imageFormats"), imageFormatsObj},
    };
    if (!rhiCreated && !platformRhi.error.isEmpty()) {
        root.insert(QStringLiteral("rhiError"), platformRhi.error);
    }

    const QByteArray json = QJsonDocument(root).toJson(QJsonDocument::Indented);
    std::fwrite(json.constData(), 1, static_cast<std::size_t>(json.size()), stdout);
    return ok ? 0 : 1;
}

void printUsage()
{
    std::fprintf(stderr,
                 "Usage: nodetool-timeline-render <subcommand> [options]\n"
                 "\n"
                 "Subcommands:\n"
                 "  capabilities --json [--keep-outputs <dir>]\n"
                 "      Run real open+encode+mux probes for D2 LGPL FFmpeg codecs and QImage PNG.\n"
                 "  probe-rhi --json [--fonts-dir <dir>]\n"
                 "      Run displayless offscreen direct-QRhi RGBA8/RGBA16F alpha shader, bundled font,\n"
                 "      and QImageReader format probes (use QT_QPA_PLATFORM=offscreen).\n");
}

}  // namespace

int main(int argc, char** argv)
{
    if (argc < 2) {
        printUsage();
        return 1;
    }

    const QString subcommand = QString::fromLocal8Bit(argv[1]);
    if (subcommand == QLatin1String("--help") || subcommand == QLatin1String("-h")) {
        printUsage();
        return 0;
    }

    QString fontsDir;
    QString keepOutputsDir;
    for (int i = 2; i < argc; ++i) {
        const QString arg = QString::fromLocal8Bit(argv[i]);
        if (arg == QLatin1String("--fonts-dir") && i + 1 < argc) {
            fontsDir = QString::fromLocal8Bit(argv[++i]);
        } else if (arg == QLatin1String("--keep-outputs") && i + 1 < argc) {
            keepOutputsDir = QString::fromLocal8Bit(argv[++i]);
        } else if (arg == QLatin1String("--json")) {
            // Default output format for both A1 subcommands.
        } else {
            std::fprintf(stderr, "Unknown argument: %s\n", argv[i]);
            printUsage();
            return 1;
        }
    }

    if (subcommand == QLatin1String("capabilities")) {
        return runCapabilitiesCommand(argc, argv, keepOutputsDir);
    }
    if (subcommand == QLatin1String("probe-rhi")) {
        return runProbeRhiCommand(argc, argv, fontsDir);
    }

    std::fprintf(stderr, "Unknown subcommand: %s\n", argv[1]);
    printUsage();
    return 1;
}
