#include "export/ExportEngine.h"
#include "export/DeliveryFrame.h"
#include "assets/AssetMedia.h"
#include "server/CacheRoot.h"
#include "export/OffscreenFrames.h"
#include "export/ExportCapabilities.h"
#include "export/ExportSettings.h"
#include "export/PngZip.h"
#include <QBuffer>
#include <QCommandLineParser>
#include <array>
#include "audio/AudioEngine.h"
#include "model/TimelineModel.h"
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSet>
#include <QPainter>
#include <limits>
#include <QTemporaryDir>
#include <algorithm>
#include <cmath>
#include <memory>
#include <span>
#include <stdexcept>
#ifdef Q_OS_WIN
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <cerrno>
#include <cstdio>
#include <unistd.h>
#endif
extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/opt.h>
#include <libavutil/samplefmt.h>
#include <libswresample/swresample.h>
#include <libswscale/swscale.h>
}

namespace nt::exporting {
QImage fitFrame(const QImage& frame, QSize target, const QString& scaleMode) {
    if (frame.size() == target) return frame;
    const bool fill = scaleMode == u"fill";
    const auto scaled = frame.scaled(target, fill ? Qt::KeepAspectRatioByExpanding : Qt::KeepAspectRatio,
                                     Qt::SmoothTransformation);
    if (fill) {
        return scaled.copy((scaled.width() - target.width()) / 2, (scaled.height() - target.height()) / 2,
                           target.width(), target.height()).convertToFormat(QImage::Format_RGBA8888);
    }
    QImage output(target, QImage::Format_RGBA8888);
    output.fill(Qt::black);
    QPainter painter(&output);
    painter.drawImage((target.width() - scaled.width()) / 2, (target.height() - scaled.height()) / 2, scaled);
    return output;
}
namespace {
struct CodecDelete { void operator()(AVCodecContext* p) const { avcodec_free_context(&p); } };
struct FrameDelete { void operator()(AVFrame* p) const { av_frame_free(&p); } };
struct PacketDelete { void operator()(AVPacket* p) const { av_packet_free(&p); } };
struct ScaleDelete { void operator()(SwsContext* p) const { sws_freeContext(p); } };
struct ResampleDelete { void operator()(SwrContext* p) const { swr_free(&p); } };
struct FormatDelete {
    void operator()(AVFormatContext* p) const {
        if (p->pb) avio_closep(&p->pb);
        avformat_free_context(p);
    }
};
using Codec = std::unique_ptr<AVCodecContext, CodecDelete>;
using Frame = std::unique_ptr<AVFrame, FrameDelete>;
using Packet = std::unique_ptr<AVPacket, PacketDelete>;
using Format = std::unique_ptr<AVFormatContext, FormatDelete>;
void check(int code, const char* operation) {
    if (code < 0) {
        std::array<char, AV_ERROR_MAX_STRING_SIZE> error{};
        av_strerror(code, error.data(), error.size());
        throw std::runtime_error(std::string(operation) + ": " + error.data());
    }
}
const AVCodec* chosen(const QString& overrideName, const AVCodec* fallback) {
    const auto* codec = overrideName.isEmpty() ? fallback : avcodec_find_encoder_by_name(overrideName.toUtf8().constData());
    if (!codec) throw std::runtime_error("Requested export encoder is unavailable");
    return codec;
}
Frame frame() {
    Frame result(av_frame_alloc());
    if (!result) throw std::bad_alloc();
    return result;
}
class Muxer {
public:
    Muxer(const QString& file, const QString& format) {
        AVFormatContext* raw = nullptr;
        const char* name = format == u"mp4" ? "mp4" : format == u"webm" ? "webm" : format == u"wav" ? "wav" : "mp3";
        const int status = avformat_alloc_output_context2(&raw, nullptr, name, file.toUtf8().constData());
        m_format.reset(raw);
        check(status, "Create export container");
        if (!m_format) throw std::bad_alloc();
        check(avio_open(&m_format->pb, file.toUtf8().constData(), AVIO_FLAG_WRITE), "Open export output");
    }
    AVStream* add(AVCodecContext& codec) {
        if (m_format->oformat->flags & AVFMT_GLOBALHEADER) codec.flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
        check(avcodec_open2(&codec, codec.codec, nullptr), "Open export encoder");
        auto* stream = avformat_new_stream(m_format.get(), nullptr);
        if (!stream) throw std::bad_alloc();
        stream->time_base = codec.time_base;
        check(avcodec_parameters_from_context(stream->codecpar, &codec), "Copy export codec parameters");
        return stream;
    }
    void header(bool mp4, int sampleRate) {
        if (mp4) {
            check(av_opt_set(m_format->priv_data, "movflags", "+faststart", 0), "Set MP4 faststart");
            check(av_opt_set(m_format->priv_data, "use_editlist", "1", 0), "Set MP4 edit list");
            // Millisecond edit durations truncate fractional AAC tails.
            check(av_opt_set_int(m_format->priv_data, "movie_timescale", sampleRate, 0), "Set MP4 sample-accurate edit timescale");
        }
        check(avformat_write_header(m_format.get(), nullptr), "Write export header");
    }
    void encode(AVCodecContext& codec, AVStream& stream, AVFrame* input) {
        check(avcodec_send_frame(&codec, input), "Send export frame");
        Packet packet(av_packet_alloc());
        if (!packet) throw std::bad_alloc();
        for (;;) {
            const int status = avcodec_receive_packet(&codec, packet.get());
            if (status == AVERROR(EAGAIN) || status == AVERROR_EOF) break;
            check(status, "Receive export packet");
            av_packet_rescale_ts(packet.get(), codec.time_base, stream.time_base);
            packet->stream_index = stream.index;
            check(av_interleaved_write_frame(m_format.get(), packet.get()), "Write export packet");
            av_packet_unref(packet.get());
        }
    }
    void finish() { check(av_write_trailer(m_format.get()), "Finalize export"); }
private:
    Format m_format;
};
Codec videoCodec(const AVCodec* encoder, const Result& output, const Options& options) {
    Codec c(avcodec_alloc_context3(encoder));
    if (!c) throw std::bad_alloc();
    c->width = output.width;
    c->height = output.height;
    c->pix_fmt = AV_PIX_FMT_YUV420P;
    c->framerate = av_d2q(output.fps, 1000000);
    c->time_base = av_inv_q(c->framerate);
    c->color_range = AVCOL_RANGE_MPEG;
    c->colorspace = AVCOL_SPC_BT709;
    c->color_primaries = AVCOL_PRI_BT709;
    c->color_trc = AVCOL_TRC_BT709;
    c->max_b_frames = 0;
    c->thread_count = 3;
    c->bit_rate = 30000000;
    const std::string name(encoder->name);
    const bool bitrate = options.videoBitrateKbps > 0;
    if (bitrate) {
        c->bit_rate = static_cast<int64_t>(options.videoBitrateKbps) * 1000;
        if (name == "libx264" || name == "libvpx-vp9") {
            c->rc_max_rate = c->bit_rate;
            c->rc_buffer_size = static_cast<int>(std::min<int64_t>(2 * c->bit_rate, std::numeric_limits<int>::max()));
        }
    }
    if (name == "libx264") {
        if (!bitrate) check(av_opt_set(c->priv_data, "crf", "8", 0), "Set H.264 quality");
        check(av_opt_set(c->priv_data, "preset", bitrate ? "medium" : "slow", 0), "Set H.264 preset");
    } else if (name == "libvpx-vp9") {
        if (!bitrate) {
            c->bit_rate = 0;
            check(av_opt_set(c->priv_data, "crf", "12", 0), "Set VP9 quality");
        }
        check(av_opt_set(c->priv_data, "row-mt", "1", 0), "Set VP9 threading");
    }
    return c;
}
Codec audioCodec(const AVCodec* encoder, int sampleRate) {
    Codec c(avcodec_alloc_context3(encoder));
    if (!c) throw std::bad_alloc();
    const void* rawRates = nullptr;
    int rateCount = 0;
    if (avcodec_get_supported_config(c.get(), encoder, AV_CODEC_CONFIG_SAMPLE_RATE, 0, &rawRates, &rateCount) >= 0 &&
        rawRates && rateCount > 0) {
        const auto* rates = static_cast<const int*>(rawRates);
        if (std::find(rates, rates + rateCount, sampleRate) == rates + rateCount) {
            throw std::runtime_error("Requested audio sample rate is not supported by the export encoder");
        }
    }
    c->sample_rate = sampleRate;
    c->time_base = {1, sampleRate};
    av_channel_layout_default(&c->ch_layout, 2);
    const void* rawFormats = nullptr;
    int count = 0;
    check(avcodec_get_supported_config(c.get(), encoder, AV_CODEC_CONFIG_SAMPLE_FORMAT, 0,
          &rawFormats, &count), "Get encoder sample formats");
    const auto* formats = static_cast<const AVSampleFormat*>(rawFormats);
    c->sample_fmt = count > 0 ? formats[0] : AV_SAMPLE_FMT_FLTP;
    c->bit_rate = encoder->id == AV_CODEC_ID_MP3 ? 320000 : 192000;
    return c;
}
class AudioFrames {
public:
    explicit AudioFrames(AVCodecContext& c) : m_codec(c) {
        SwrContext* raw = nullptr;
        AVChannelLayout stereo = AV_CHANNEL_LAYOUT_STEREO;
        const int status = swr_alloc_set_opts2(&raw, &c.ch_layout, c.sample_fmt, c.sample_rate,
              &stereo, AV_SAMPLE_FMT_FLT, c.sample_rate, 0, nullptr);
        m_resample.reset(raw);
        check(status, "Create audio conversion");
        if (!m_resample) throw std::bad_alloc();
        // PCM rounding is deterministic, with no dither.
        check(av_opt_set_int(m_resample.get(), "dither_method", SWR_DITHER_NONE, 0), "Set PCM conversion");
        check(swr_init(m_resample.get()), "Initialize audio conversion");
    }
    Frame next(std::span<const float> pcm, qint64 offset) {
        auto f = frame();
        f->format = m_codec.sample_fmt;
        f->sample_rate = m_codec.sample_rate;
        check(av_channel_layout_copy(&f->ch_layout, &m_codec.ch_layout), "Set audio frame channels");
        const int block = m_codec.frame_size > 0 ? m_codec.frame_size : 4096;
        f->nb_samples = static_cast<int>(std::min<qint64>(block, static_cast<qint64>(pcm.size() / 2) - offset));
        f->pts = offset;
        check(av_frame_get_buffer(f.get(), 0), "Allocate export audio frame");
        const auto bytes = std::as_bytes(pcm.subspan(static_cast<std::size_t>(offset * 2), static_cast<std::size_t>(f->nb_samples * 2)));
        if (m_codec.codec_id == AV_CODEC_ID_PCM_S16LE) {
            // Apply triangular-PDF (TPDF) dither in (-1, 1) LSB before rounding to 16-bit PCM.
            const auto* in = reinterpret_cast<const float*>(bytes.data());
            auto* out = reinterpret_cast<int16_t*>(f->data[0]);
            for (int i = 0; i < f->nb_samples * 2; ++i) {
                const double sample = std::isfinite(in[i]) ? static_cast<double>(in[i]) : 0.0;
                const double u1 = nextUniform();
                const double u2 = nextUniform();
                const double dither = u1 - u2;
                const double scaled = std::clamp(sample * 32768.0 + dither, -32768.0, 32767.0);
                out[i] = static_cast<int16_t>(std::llround(scaled));
            }
            return f;
        }
        if (m_codec.codec_id == AV_CODEC_ID_PCM_S24LE) {
            // swr would hand the encoder a 32-bit value that it truncates to 24 bits,
            // which biases every sample down by half a step. Round to the 24-bit
            // grid here with clamp and no dither, and let the encoder drop the zero low byte.
            const auto* in = reinterpret_cast<const float*>(bytes.data());
            auto* out = reinterpret_cast<int32_t*>(f->data[0]);
            for (int i = 0; i < f->nb_samples * 2; ++i) {
                const double sample = std::isfinite(in[i]) ? static_cast<double>(in[i]) : 0.0;
                const double scaled = std::clamp(sample * 8388608.0, -8388608.0, 8388607.0);
                out[i] = static_cast<int32_t>(std::llround(scaled)) * 256;
            }
            return f;
        }
        if (m_codec.codec_id == AV_CODEC_ID_PCM_F32LE) {
            // 32-bit IEEE float WAV: preserve full float32 headroom without clamping or dither,
            // sanitizing only non-finite values.
            const auto* in = reinterpret_cast<const float*>(bytes.data());
            auto* out = reinterpret_cast<float*>(f->data[0]);
            for (int i = 0; i < f->nb_samples * 2; ++i) {
                out[i] = std::isfinite(in[i]) ? in[i] : 0.0f;
            }
            return f;
        }
        const auto* input = reinterpret_cast<const uint8_t*>(bytes.data());
        check(swr_convert(m_resample.get(), f->data, f->nb_samples, &input, f->nb_samples), "Convert export audio");
        return f;
    }
private:
    double nextUniform() noexcept {
        m_ditherState += 0x9e3779b97f4a7c15ULL;
        std::uint64_t z = m_ditherState;
        z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
        z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
        z = z ^ (z >> 31);
        return static_cast<double>(z >> 11) * 0x1.0p-53;
    }
    AVCodecContext& m_codec;
    std::unique_ptr<SwrContext, ResampleDelete> m_resample;
    std::uint64_t m_ditherState = 0x243f6a8885a308d3ULL;
};
}

void publishExportOutput(const QString& temporary, const QString& destination, bool replace,
                         const QString& stagingPath, bool* preserveStaging) {
    const QFileInfo destInfo(destination);
    if (destInfo.exists() && (!replace || !destInfo.isFile())) {
        throw std::runtime_error("Cannot replace the existing export");
    }
    if (replace) {
#ifdef Q_OS_WIN
        const auto tempW = reinterpret_cast<const wchar_t*>(temporary.utf16());
        const auto destW = reinterpret_cast<const wchar_t*>(destination.utf16());
        if (MoveFileExW(tempW, destW, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) != 0) {
            return;
        }
        if (GetLastError() != ERROR_NOT_SAME_DEVICE) {
            throw std::runtime_error("Cannot publish completed export");
        }
#else
        const QByteArray tempBytes = QFile::encodeName(temporary);
        const QByteArray destBytes = QFile::encodeName(destination);
        if (::rename(tempBytes.constData(), destBytes.constData()) == 0) {
            return;
        }
        if (errno != EXDEV) {
            throw std::runtime_error("Cannot publish completed export");
        }
#endif
    } else {
#ifndef Q_OS_WIN
        const QByteArray tempBytes = QFile::encodeName(temporary);
        const QByteArray destBytes = QFile::encodeName(destination);
        if (::link(tempBytes.constData(), destBytes.constData()) == 0) {
            (void)::unlink(tempBytes.constData());
            return;
        }
        if (errno == EEXIST) {
            throw std::runtime_error("Export destination already exists");
        }
#endif
        if (QDir().rename(temporary, destination)) {
            return;
        }
        throw std::runtime_error("Cannot publish completed export");
    }

    // Cross-device fallback (EXDEV / ERROR_NOT_SAME_DEVICE) when replace == true:
    // move the previous file into staging, copy the new file into place, and
    // preserve the backup if restoration also fails.
    const QString previous = QDir(stagingPath).filePath(QStringLiteral("previous"));
    const bool replacing = replace && QFileInfo(destination).isFile();
    if (replacing && !QDir().rename(destination, previous)) {
        throw std::runtime_error("Cannot replace the existing export");
    }
    if (QFile::copy(temporary, destination)) {
        QFile::remove(temporary);
        if (replacing) QFile::remove(previous);
        return;
    }
    if (replacing) {
        if (QDir().rename(previous, destination)) {
            throw std::runtime_error("Cannot publish completed export");
        }
        if (preserveStaging) {
            *preserveStaging = true;
        }
        throw std::runtime_error(
            QStringLiteral("Cannot publish completed export; previous file preserved at %1")
                .arg(previous)
                .toStdString());
    }
    throw std::runtime_error("Cannot publish completed export");
}
Result exportTimeline(const Timeline& timeline, const Options& options, const server::AssetCacheRoot& cache,
                      std::stop_token stop,
                      ProgressCallback progress, CancelProbe cancel) {
    Result result;
    const auto cancelled = [&] { return stop.stop_requested() || (cancel && cancel()); };
    const auto report = [&](QString phase, qint64 completed = 0) {
        if (progress) progress({phase, completed, result.frames, result.frames ? static_cast<double>(completed) / result.frames : 0});
    };
    try {
        if (options.alpha) throw std::runtime_error("Export with transparency is unavailable in the native compositor");
        const QStringList formats{QStringLiteral("mp4"), QStringLiteral("webm"), QStringLiteral("png_sequence"), QStringLiteral("wav"), QStringLiteral("mp3")};
        if (!formats.contains(options.format)) throw std::runtime_error("Unknown export format");
        if (!std::isfinite(timeline.fps) || timeline.fps <= 0 || timeline.width <= 0 || timeline.height <= 0 ||
            !std::isfinite(options.fps) || options.fps < 0 || options.width < 0 || options.height < 0) {
            throw std::runtime_error("Invalid export frame rate or canvas size");
        }
        double duration = timeline.durationMs;
        if (duration <= 0) {
            for (const auto& clip : timeline.clips) {
                duration = std::max(duration, clip.endMs());
            }
        }
        if (!std::isfinite(duration) || duration <= 0) throw std::runtime_error("Add a clip before exporting.");
        result.startMs = std::clamp(options.startMs, 0.0, duration);
        result.endMs = options.endMs < 0 ? duration : std::min(options.endMs, duration);
        const double rangeMs = result.endMs - result.startMs;
        if (!(rangeMs > 0)) throw std::runtime_error("The export range is empty.");
        result.fps = options.fps > 0 ? options.fps : timeline.fps;
        result.frames = std::max<qint64>(1, std::llround(rangeMs * result.fps / 1000));
        const bool audioOnly = options.format == u"wav" || options.format == u"mp3";
        const bool png = options.format == u"png_sequence";
        // Without an explicit size the picture is the timeline's, as before: video is
        // scaled to the even encoded size, a PNG sequence keeps the canvas size.
        const bool explicitSize = (options.width > 0 && options.width != timeline.width) ||
            (options.height > 0 && options.height != timeline.height);
        if (!audioOnly) {
            const int width = options.width > 0 ? options.width : timeline.width;
            const int height = options.height > 0 ? options.height : timeline.height;
            result.width = png ? width : std::max(2, width / 2 * 2);
            result.height = png ? height : std::max(2, height / 2 * 2);
        }
        QSet<QString> mediaPaths;
        for (const auto& clip : timeline.clips) {
            for (const auto& path : {clip.mediaPath, clip.originalMediaPath, clip.audioPath, clip.generatedMattePath}) {
                if (!path.empty()) mediaPaths.insert(QString::fromStdString(path));
            }
        }
        const auto mediaLeases = nt::assets::MediaProtection::leasePaths(cache, mediaPaths);
        const int sampleRate = options.audioSampleRate == 0 ? 48000 : options.audioSampleRate;
        if (!png && !isSupportedAudioSampleRate(options.format, sampleRate)) {
            throw std::runtime_error(
                QStringLiteral("Audio sample rate %1 Hz is not supported for %2 (supported: %3)")
                    .arg(sampleRate)
                    .arg(options.format, supportedAudioSampleRatesLabel(options.format))
                    .toStdString());
        }
        if (options.format == u"wav" && options.audioBitDepth != 16 && options.audioBitDepth != 24 && options.audioBitDepth != 32) {
            throw std::runtime_error("Unsupported WAV audio bit depth");
        }
        result.audioSampleRate = sampleRate;
        result.samples = std::max<qint64>(1, std::llround((audioOnly ? rangeMs / 1000.0 : result.frames / result.fps) * sampleRate));
        if (png && static_cast<quint64>(result.frames) >= PngZip::MaxEntries) {
            throw std::runtime_error("PNG sequence exceeds classic ZIP limit of 65535 entries including the manifest");
        }
        report(QStringLiteral("preparing"));
        if (cancelled()) { result.cancelled = true; return result; }
        const QFileInfo destination(options.output);
        if (options.output.isEmpty() || !destination.dir().exists()) throw std::runtime_error("Export destination folder does not exist");
        if (destination.exists() && (!options.replace || !destination.isFile())) {
            throw std::runtime_error("Export destination already exists");
        }
        std::unique_ptr<QTemporaryDir> staging;
        QString stagingPath = options.stagingDirectory;
        if (stagingPath.isEmpty()) {
            staging = std::make_unique<QTemporaryDir>(destination.dir().filePath(QStringLiteral(".nt-export-XXXXXX")));
            if (!staging->isValid()) throw std::runtime_error("Cannot create temporary export output");
            stagingPath = staging->path();
        }
        const QString temporary = QDir(stagingPath).filePath(QStringLiteral("output"));
        if (!QFileInfo(stagingPath).isDir() || QFileInfo::exists(temporary)) {
            throw std::runtime_error("Export staging directory is unavailable");
        }
        QFile pngOutput(temporary);
        std::unique_ptr<PngZip> pngZip;
        if (png) {
            if (!pngOutput.open(QIODevice::WriteOnly)) throw std::runtime_error("Cannot open PNG ZIP output");
            pngZip = std::make_unique<PngZip>(pngOutput);
        }
        std::unique_ptr<Muxer> muxer;
        Codec video;
        Codec audio;
        AVStream* videoStream = nullptr;
        AVStream* audioStream = nullptr;
        if (!png) {
            muxer = std::make_unique<Muxer>(temporary, options.format);
            if (!audioOnly) {
                const auto* encoder = chosen(options.videoEncoder, options.format == u"mp4" ? h264Encoder() : avcodec_find_encoder_by_name("libvpx-vp9"));
                video = videoCodec(encoder, result, options);
                result.videoEncoder = QString::fromUtf8(encoder->name);
                videoStream = muxer->add(*video);
                videoStream->avg_frame_rate = video->framerate;
            }
            const auto wavCodecId = options.audioBitDepth == 32 ? AV_CODEC_ID_PCM_F32LE
                : options.audioBitDepth == 24 ? AV_CODEC_ID_PCM_S24LE : AV_CODEC_ID_PCM_S16LE;
            const auto* encoder = chosen(options.audioEncoder, options.format == u"mp4" ? avcodec_find_encoder(AV_CODEC_ID_AAC)
                : options.format == u"webm" ? avcodec_find_encoder_by_name("libopus")
                : options.format == u"wav" ? avcodec_find_encoder(wavCodecId)
                : avcodec_find_encoder_by_name("libmp3lame"));
            audio = audioCodec(encoder, sampleRate);
            result.audioEncoder = QString::fromUtf8(encoder->name);
            audioStream = muxer->add(*audio);
            muxer->header(options.format == u"mp4", sampleRate);
        }
        std::vector<float> pcm;
        if (!png) {
            report(QStringLiteral("audio"));
            std::vector<std::string> problems;
            pcm = audio::renderOffline(timeline, sampleRate, result.startMs,
                static_cast<double>(result.samples) * 1000.0 / sampleRate, &problems, cancelled);
            if (cancelled()) { result.cancelled = true; return result; }
            for (const auto& problem : problems) {
                // A silent video source is valid. Missing or corrupt media is
                // still an export error, rather than an unnoticed omission.
                if (!problem.ends_with(": no audio stream")) throw std::runtime_error(problem);
            }
            pcm.resize(static_cast<std::size_t>(result.samples * 2), 0);
        }
        std::unique_ptr<AudioFrames> audioFrames;
        if (audio) audioFrames = std::make_unique<AudioFrames>(*audio);
        qint64 audioOffset = 0;
        const auto soundUntil = [&](qint64 limit) {
            while (audio && audioOffset < std::min(limit, result.samples) && !cancelled()) {
                auto f = audioFrames->next(pcm, audioOffset);
                audioOffset += f->nb_samples;
                muxer->encode(*audio, *audioStream, f.get());
            }
        };
        if (!audioOnly) {
            TimelineModel model;
            model.setTimeline(pictureTimeline(timeline));
            const bool fp16 = options.workingFormat == nt::WorkingFormat::Rgba16F;
            OffscreenFrames frames(model, options.workingFormat);
            std::unique_ptr<SwsContext, ScaleDelete> scale;
            Frame output;
            Frame wide;
            if (video) {
                scale.reset(sws_getContext((explicitSize || fp16) ? result.width : timeline.width, (explicitSize || fp16) ? result.height : timeline.height,
                    fp16 ? AV_PIX_FMT_RGBA64 : AV_PIX_FMT_RGBA, video->width, video->height,
                    fp16 ? AV_PIX_FMT_YUV420P16 : AV_PIX_FMT_YUV420P, SWS_BICUBIC, nullptr, nullptr, nullptr));
                if (!scale) throw std::runtime_error("Cannot create export video conversion");
                check(sws_setColorspaceDetails(scale.get(), sws_getCoefficients(SWS_CS_ITU709), 1,
                    sws_getCoefficients(SWS_CS_ITU709), 0, 0, 1 << 16, 1 << 16), "Set export color conversion");
                if (fp16) {
                    check(av_opt_set(scale.get(), "sws_dither", "none", 0), "Disable staging dither");
                    wide = frame();
                    wide->format = AV_PIX_FMT_YUV420P16;
                    wide->width = video->width;
                    wide->height = video->height;
                    check(av_frame_get_buffer(wide.get(), 32), "Allocate wide export staging");
                }
                output = frame();
                output->format = video->pix_fmt;
                output->width = video->width;
                output->height = video->height;
                output->color_range = video->color_range;
                output->colorspace = video->colorspace;
                check(av_frame_get_buffer(output.get(), 32), "Allocate export video frame");
            }
            for (qint64 i = 0; i < result.frames && !cancelled(); ++i) {
                const double timeMs = result.startMs + static_cast<double>(i) * 1000.0 / result.fps;
                const QImage captured = fp16 ? frames.captureWorkingAt(timeMs, cancelled)
                                             : frames.captureAt(timeMs, cancelled);
                if (cancelled()) break;
                if (captured.isNull()) throw std::runtime_error("Empty export frame");
                QImage image;
                if (fp16) {
                    const auto straight = delivery::straightFloat(captured);
                    if (options.floatCanvasForTest) { options.floatCanvasForTest(straight); }
                    const auto resized = delivery::resample(straight,
                        QSize(result.width, result.height), options.scaleMode, explicitSize);
                    image = png ? delivery::rgba8(resized) : delivery::rgba64(resized);
                } else {
                    image = explicitSize ? fitFrame(captured, QSize(result.width, result.height), options.scaleMode) : captured;
                }
                if (png) {
                    QByteArray bytes;
                    QBuffer buffer(&bytes);
                    if (!buffer.open(QIODevice::WriteOnly) || !image.save(&buffer, "PNG")) {
                        throw std::runtime_error("Cannot encode export PNG");
                    }
                    const auto name = QStringLiteral("frame_%1.png").arg(i + 1, 6, 10, QLatin1Char('0')).toUtf8();
                    pngZip->add(name, bytes);
                } else {
                    check(av_frame_make_writable(output.get()), "Make export frame writable");
                    const std::array<const uint8_t*, 4> data{image.constBits(), nullptr, nullptr, nullptr};
                    const std::array<int, 4> stride{static_cast<int>(image.bytesPerLine()), 0, 0, 0};
                    auto* converted = fp16 ? wide.get() : output.get();
                    check(sws_scale(scale.get(), data.data(), stride.data(), 0, image.height(), converted->data, converted->linesize), "Convert export video");
                    if (fp16) {
                        for (int plane = 0; plane < 3; ++plane) {
                            delivery::quantizePlane(wide->data[plane], wide->linesize[plane],
                                output->data[plane], output->linesize[plane],
                                plane ? result.width / 2 : result.width,
                                plane ? result.height / 2 : result.height);
                        }
                    }
                    if (options.videoFrameForTest) {
                        QByteArray packed;
                        for (int plane = 0; plane < 3; ++plane) {
                            const int width = plane ? result.width / 2 : result.width;
                            const int height = plane ? result.height / 2 : result.height;
                            for (int row = 0; row < height; ++row) {
                                packed.append(reinterpret_cast<const char*>(output->data[plane] + row * output->linesize[plane]), width);
                            }
                        }
                        options.videoFrameForTest(packed);
                    }
                    output->pts = i;
                    output->duration = 1;
                    muxer->encode(*video, *videoStream, output.get());
                    soundUntil(std::llround((i + 1) * static_cast<double>(sampleRate) / result.fps));
                }
                report(QStringLiteral("encoding"), i + 1);
            }
        } else {
            // Chunked audio progress makes the same cancel path observable
            // for audio-only exports, without inventing video frames.
            for (qint64 i = 0; i < result.frames && !cancelled(); ++i) {
                soundUntil(std::llround(static_cast<double>(i + 1) / result.frames * result.samples));
                report(QStringLiteral("encoding"), i + 1);
            }
        }
        if (cancelled()) { result.cancelled = true; return result; }
        report(QStringLiteral("finalizing"), result.frames);
        if (png) {
            const auto bytes = QJsonDocument(QJsonObject{
                {QStringLiteral("format"), QStringLiteral("png_sequence")},
                {QStringLiteral("pattern"), QStringLiteral("frame_%06d.png")},
                {QStringLiteral("fps"), result.fps}, {QStringLiteral("width"), result.width},
                {QStringLiteral("height"), result.height}, {QStringLiteral("count"), result.frames}
            }).toJson();
            pngZip->add("manifest.json", bytes);
            pngZip->finish();
            if (!pngOutput.flush()) throw std::runtime_error("Cannot flush PNG ZIP output");
            pngOutput.close();
        } else {
            soundUntil(result.samples);
            if (cancelled()) { result.cancelled = true; return result; }
            if (video) muxer->encode(*video, *videoStream, nullptr);
            muxer->encode(*audio, *audioStream, nullptr);
            muxer->finish();
            muxer.reset();
        }
        if (cancelled()) { result.cancelled = true; return result; }
        bool preserveStaging = false;
        try {
            publishExportOutput(temporary, destination.absoluteFilePath(), options.replace, stagingPath,
                                &preserveStaging);
        } catch (...) {
            if (preserveStaging && staging) {
                staging->setAutoRemove(false);
            }
            throw;
        }
    } catch (const std::exception& error) {
        result.error = QString::fromUtf8(error.what());
    }
    return result;
}
CliParseResult parseExportCliArguments(const QStringList& arguments) {
    CliParseResult parsed;
    QCommandLineParser parser;
    parser.addPositionalArgument(QStringLiteral("timeline"), QStringLiteral("Timeline source"));
    QCommandLineOption stagingDirectory(QStringLiteral("staging-directory"),
        "Editor-owned temporary output directory", "PATH");
    stagingDirectory.setFlags(QCommandLineOption::HiddenFromHelp);
    parser.addOption(stagingDirectory);
    parser.addOptions({
        {QStringLiteral("export"), "Export output path", "OUT"},
        {QStringLiteral("format"), "mp4, webm, png_sequence, wav, mp3", "FORMAT", "mp4"},
        {QStringLiteral("start-ms"), "First timeline time to export", "MS"},
        {QStringLiteral("end-ms"), "Exclusive end time (default: timeline end)", "MS"},
        {QStringLiteral("width"), "Output picture width (0: timeline width)", "PX"},
        {QStringLiteral("height"), "Output picture height (0: timeline height)", "PX"},
        {QStringLiteral("fps"), "Output frame rate (0: timeline rate)", "FPS"},
        {QStringLiteral("video-bitrate"), "Target video bit rate (0: fixed quality)", "KBPS"},
        {QStringLiteral("audio-bit-depth"), "WAV sample depth", "16|24|32", "16"},
        {QStringLiteral("audio-sample-rate"), "Output audio sample rate in Hz (wav: 44100|48000|88200|96000|192000; mp4: 44100|48000|88200|96000; mp3: 44100|48000; webm: 48000)", "HZ", "48000"},
        {QStringLiteral("scale-mode"), "fit (letterbox) or fill (centre crop)", "fit|fill", "fit"},
        {QStringLiteral("alpha"), "Keep transparency (unavailable in this build)"},
        {QStringLiteral("cancel-after-frames"), "Cancel after N completed frames", "N"},
        {QStringLiteral("cancel-file"), "Cancel when this file exists", "PATH"},
        {QStringLiteral("video-encoder"), "Override video encoder for diagnostics", "NAME"},
        {QStringLiteral("audio-encoder"), "Override audio encoder for diagnostics", "NAME"},
        {QStringLiteral("replace"), "Replace an existing file at OUT once the export succeeds"},
        {QStringLiteral("json"), "Print the JSON result"}
    });
    if (!parser.parse(arguments)) {
        parsed.error = parser.errorText();
        return parsed;
    }
    if (parser.positionalArguments().size() != 1) {
        parsed.error = QStringLiteral("usage: nodetool-timeline <timeline.json> --export OUT [--format mp4|webm|png_sequence|wav|mp3] [--start-ms MS] [--end-ms MS] [--width PX] [--height PX] [--fps FPS] [--video-bitrate KBPS] [--audio-bit-depth 16|24|32] [--audio-sample-rate HZ] [--scale-mode fit|fill] [--replace]");
        return parsed;
    }
    bool valid = true;
    const qint64 cancelAt = parser.isSet("cancel-after-frames") ? parser.value("cancel-after-frames").toLongLong(&valid) : -1;
    if (!valid || (parser.isSet("cancel-after-frames") && cancelAt < 0)) {
        parsed.error = QStringLiteral("error: cancel-after-frames must be nonnegative");
        return parsed;
    }
    parsed.timelineSource = parser.positionalArguments().first();
    parsed.cancelAt = cancelAt;
    parsed.cancelFile = parser.value("cancel-file");
    Options& options = parsed.options;
    options = Options{parser.value("export"), parser.value("format"), parser.isSet("alpha"),
        parser.value("video-encoder"), parser.value("audio-encoder"), parser.value("staging-directory")};
    options.replace = parser.isSet("replace");
    const auto number = [&](const char* name, auto& target) {
        if (!parser.isSet(name)) return true;
        using Value = std::remove_reference_t<decltype(target)>;
        bool ok = false;
        const double value = parser.value(name).toDouble(&ok);
        if (!ok || !std::isfinite(value) || value < 0 || value > std::numeric_limits<Value>::max() ||
            (std::is_integral_v<Value> && value != std::floor(value))) {
            parsed.error = QStringLiteral("error: %1 must be a nonnegative number").arg(QString::fromLatin1(name));
            return false;
        }
        target = static_cast<Value>(value);
        return true;
    };
    if (!number("start-ms", options.startMs) || !number("end-ms", options.endMs) ||
        !number("width", options.width) || !number("height", options.height) ||
        !number("fps", options.fps) || !number("video-bitrate", options.videoBitrateKbps)) {
        return parsed;
    }
    options.scaleMode = parser.value("scale-mode");
    bool depthOk = false;
    options.audioBitDepth = parser.value("audio-bit-depth").toInt(&depthOk);
    if (!depthOk || (options.audioBitDepth != 16 && options.audioBitDepth != 24 && options.audioBitDepth != 32)) {
        parsed.error = QStringLiteral("error: audio-bit-depth must be 16, 24, or 32");
        return parsed;
    }
    bool rateOk = false;
    options.audioSampleRate = parser.value("audio-sample-rate").toInt(&rateOk);
    if (!rateOk || (options.format != u"png_sequence" && !isSupportedAudioSampleRate(options.format, options.audioSampleRate))) {
        parsed.error = QStringLiteral("error: audio-sample-rate for %1 must be %2")
                           .arg(options.format, supportedAudioSampleRatesLabel(options.format));
        return parsed;
    }
    parsed.ok = true;
    return parsed;
}
QJsonObject exportResultJson(const Options& options, const Result& result) {
    QJsonObject json{{"output", options.output}, {"format", options.format}, {"alpha", false},
        {"frames", result.frames}, {"samples", result.samples}, {"fps", result.fps},
        {"width", result.width}, {"height", result.height}, {"startMs", result.startMs}, {"endMs", result.endMs},
        {"videoEncoder", result.videoEncoder}, {"audioEncoder", result.audioEncoder},
        {"audioSampleRate", result.audioSampleRate}};
    if (options.format == u"wav") {
        json.insert(QStringLiteral("audioBitDepth"), options.audioBitDepth);
    }
    return json;
}
}
