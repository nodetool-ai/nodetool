#pragma once
#include "media/LeaseIo.h"
#include <QImageReader>
#include <QJsonObject>
#include <QSize>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <functional>
#include <memory>
#include <stop_token>
#include <string>
extern "C" {
#include <libavcodec/codec.h>
#include <libavformat/avformat.h>
#include <libavutil/display.h>
}

namespace nt::assets {
struct PreviewMediaFacts {
    double durationMs = 0;
    QSize size;
    double fps = 0;
    int rotationDeg = 0;
    bool hasVideo = false;
    bool hasAudio = false;
    bool hasImage = false;
    bool readable = false;
};
namespace detail {
// Reads a local path, or a Host lease when `lease` is set.
inline PreviewMediaFacts probePreviewInput(const std::string& path, const nodetool::MediaLease* lease,
                                           std::stop_token stop, const std::function<bool()>& interrupted) {
    struct ProbeDeadline {
        const std::function<bool()>& interrupted;
        std::chrono::steady_clock::time_point end = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        bool expired() const { return (interrupted && interrupted()) || std::chrono::steady_clock::now() >= end; }
    } deadline{interrupted};
    if ((!lease && path.empty()) || deadline.expired()) { return {}; }
    // Declared before the format context, which borrows its pb until it closes.
    std::unique_ptr<nt::LeaseIo> io;
    // native-rules #6: raw AVFormatContext not wrapped until after avformat_open_input
    AVFormatContext* opened = avformat_alloc_context();
    if (!opened) { return {}; }
    opened->interrupt_callback = {[](void* opaque) {
        return static_cast<ProbeDeadline*>(opaque)->expired() ? 1 : 0;
    }, &deadline};
    // The resolver supplies a cache file, never a URL or a nested network input.
    // native-rules #6: raw AVDictionary freed by hand with av_dict_free
    int status = 0;
    if (lease) {
        // The lease open takes the context and frees it on failure.
        status = nt::LeaseIo::openInput(&opened, nt::MediaInput{nt::LeasedInput(lease->clone())}, std::move(stop), io);
    } else {
        AVDictionary* options = nullptr;
        av_dict_set(&options, "protocol_whitelist", "file", 0);
        status = avformat_open_input(&opened, path.c_str(), nullptr, &options);
        av_dict_free(&options);
    }
    if (status < 0) { return {}; }
    const auto close = [](AVFormatContext* context) { avformat_close_input(&context); };
    const std::unique_ptr<AVFormatContext, decltype(close)> context(opened, close);
    if (deadline.expired() || avformat_find_stream_info(context.get(), nullptr) < 0 || deadline.expired()) { return {}; }
    double duration = context->duration > 0 ? static_cast<double>(context->duration) / (AV_TIME_BASE / 1000.0) : 0;
    PreviewMediaFacts facts;
    const std::string format = context->iformat && context->iformat->name ? context->iformat->name : "";
    const bool imageContainer = format == "image2" || format == "image2pipe" || format.ends_with("_pipe") ||
        format == "gif" || format == "apng" || format == "ico";
    for (unsigned i = 0; i < context->nb_streams; ++i) {
        const auto* stream = context->streams[i];
        const bool decodable = avcodec_find_decoder(stream->codecpar->codec_id) != nullptr;
        const bool videoStream = decodable && stream->codecpar->codec_type == AVMEDIA_TYPE_VIDEO &&
            stream->codecpar->width > 0 && stream->codecpar->height > 0;
        const bool audioStream = decodable && stream->codecpar->codec_type == AVMEDIA_TYPE_AUDIO &&
            stream->codecpar->sample_rate > 0 && stream->codecpar->ch_layout.nb_channels > 0;
        facts.hasAudio = facts.hasAudio || audioStream;
        facts.hasVideo = facts.hasVideo || videoStream;
        facts.hasImage = facts.hasImage || (videoStream &&
            (imageContainer || (stream->disposition & AV_DISPOSITION_STILL_IMAGE)));
        if (facts.size.isEmpty() && stream->codecpar->codec_type == AVMEDIA_TYPE_VIDEO &&
            stream->codecpar->width > 0 && stream->codecpar->height > 0) {
            facts.size = QSize(stream->codecpar->width, stream->codecpar->height);
            if (stream->avg_frame_rate.num > 0 && stream->avg_frame_rate.den > 0) {
                facts.fps = av_q2d(stream->avg_frame_rate);
            } else if (stream->r_frame_rate.num > 0 && stream->r_frame_rate.den > 0) {
                facts.fps = av_q2d(stream->r_frame_rate);
            }
            if (const AVPacketSideData* sd = av_packet_side_data_get(
                    stream->codecpar->coded_side_data, stream->codecpar->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX)) {
                const double rot = av_display_rotation_get(reinterpret_cast<const int32_t*>(sd->data));
                if (std::isfinite(rot)) {
                    int deg = static_cast<int>(std::lround(rot)) % 360;
                    if (deg < 0) deg += 360;
                    facts.rotationDeg = deg;
                }
            }
        }
        if (stream->duration > 0) {
            duration = std::max(duration, stream->duration * av_q2d(stream->time_base) * 1000.0);
        }
    }
    facts.durationMs = std::isfinite(duration) && duration > 0 ? duration : 0;
    return facts;
}
}  // namespace detail
// Read local container facts only. Interrupt probing on cancellation or timeout.
inline PreviewMediaFacts probePreviewMedia(const std::string& path, const std::function<bool()>& interrupted = {}) {
    return detail::probePreviewInput(path, nullptr, {}, interrupted);
}
// The same through a Host lease. `stop` wakes a read that waits for bytes.
inline PreviewMediaFacts probePreviewMedia(const nodetool::MediaLease& lease, std::stop_token stop = {},
                                           const std::function<bool()>& interrupted = {}) {
    return detail::probePreviewInput({}, &lease, std::move(stop), interrupted);
}
inline double previewDurationMs(const nodetool::MediaLease& lease, std::stop_token stop = {},
                                const std::function<bool()>& interrupted = {}) {
    return probePreviewMedia(lease, std::move(stop), interrupted).durationMs;
}
inline double previewDurationMs(const std::string& path, const std::function<bool()>& interrupted = {}) {
    return probePreviewMedia(path, interrupted).durationMs;
}
inline PreviewMediaFacts previewMediaFacts(const std::string& path, const QString& mediaType,
                                          const QJsonObject& asset,
                                          const std::function<bool()>& interrupted = {}) {
    if (interrupted && interrupted()) { return {}; }
    PreviewMediaFacts facts;
    if (mediaType == u"image") {
        QImageReader reader(QString::fromStdString(path));
        facts.readable = reader.canRead();
        facts.size = reader.size();
        if (!facts.readable) {
            facts = probePreviewMedia(path, interrupted);
            facts.readable = facts.hasImage;
        }
    } else {
        facts = probePreviewMedia(path, interrupted);
        facts.readable = mediaType == u"audio" ? facts.hasAudio : mediaType == u"video" && facts.hasVideo;
    }
    if (facts.size.isEmpty()) {
        const auto metadata = asset.value("metadata").toObject();
        facts.size = QSize(metadata.value("width").toInt(), metadata.value("height").toInt());
    }
    if (facts.size.isEmpty()) { facts.size = QSize(1920, 1080); }
    return facts;
}
}
