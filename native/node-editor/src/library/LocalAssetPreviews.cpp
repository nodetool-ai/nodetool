#include "LocalAssetPreviews.h"

#include "../host/EditorHost.h"

#include <nodetool/app_host/app_host.h>
#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#include <nodetool/daemon/wire/messages.h>
#endif

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/imgutils.h>
#include <libswresample/swresample.h>
#include <libswscale/swscale.h>
}

#include <QBuffer>
#include <QCryptographicHash>
#include <QDir>
#include <QFileInfo>
#include <QFuture>
#include <QFutureWatcher>
#include <QImage>
#include <QImageReader>
#include <QPainter>
#include <QPromise>
#include <QQmlEngine>
#include <QSaveFile>
#include <QStandardPaths>
#include <QUrl>
#include <QUrlQuery>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <vector>

namespace nodetool::node_editor {
namespace {

constexpr int kWorkerThreads = 2;
constexpr int kPosterMaxPx = 512;
constexpr qint64 kMaxInMemoryBytes = 256LL * 1024 * 1024;

struct PreviewResult {
    QImage image;
    QString error;
};

struct JobControl {
    std::stop_source stop;
    std::atomic<bool> cancelled{false};
    void cancel() {
        cancelled = true;
        stop.request_stop();
    }
};

struct Request {
    std::string assetId;
    QString kind;
    QSize size;
};

struct AssetFile {
    std::optional<nodetool::MediaLease> lease;
    QString path;
    QString version;
};

QImage fitInside(QImage image, int side) {
    if (image.isNull() || side <= 0 || (image.width() <= side && image.height() <= side)) { return image; }
    return image.scaled(side, side, Qt::KeepAspectRatio, Qt::SmoothTransformation);
}

QImage coverScaled(const QImage &image, const QSize &requested) {
    if (image.isNull()) { return image; }
    const double sx = requested.width() > 0 ? double(requested.width()) / image.width() : 0.0;
    const double sy = requested.height() > 0 ? double(requested.height()) / image.height() : 0.0;
    const double scale = std::max(sx, sy);
    if (scale <= 0.0 || scale >= 1.0) { return image; }
    const QSize target(std::max(1, static_cast<int>(std::lround(image.width() * scale))),
                       std::max(1, static_cast<int>(std::lround(image.height() * scale))));
    return image.scaled(target, Qt::IgnoreAspectRatio, Qt::SmoothTransformation);
}

QImage decodeImageFromReader(QImageReader &reader, int maxSide) {
    reader.setDecideFormatFromContent(true);
    reader.setAutoTransform(true);
    const QSize natural = reader.size();
    const bool scalable = reader.format().compare("svg", Qt::CaseInsensitive) == 0 ||
                          reader.format().compare("svgz", Qt::CaseInsensitive) == 0;
    if (natural.isValid() && maxSide > 0 && (scalable || natural.width() > maxSide || natural.height() > maxSide)) {
        reader.setScaledSize(natural.scaled(maxSide, maxSide, Qt::KeepAspectRatio));
    }
    return fitInside(reader.read(), maxSide);
}

QImage decodeImageFile(const QString &path, int maxSide) {
    QImageReader reader(path);
    return decodeImageFromReader(reader, maxSide);
}

QImage decodeImageLease(const nodetool::MediaLease &lease, int maxSide, std::stop_token stop) {
    auto reader = lease.openReader();
    if (!reader || reader->size() == 0 || reader->size() > static_cast<std::uint64_t>(kMaxInMemoryBytes)) { return {}; }
    QByteArray bytes(static_cast<qsizetype>(reader->size()), Qt::Uninitialized);
    std::uint64_t offset = 0;
    while (offset < reader->size()) {
        auto read = reader->read(offset, std::span<std::byte>(reinterpret_cast<std::byte *>(bytes.data()) + offset, reader->size() - offset), stop);
        if (!read || read.value() == 0) { break; }
        offset += read.value();
    }
    bytes.resize(static_cast<qsizetype>(offset));
    QBuffer buffer(&bytes);
    buffer.open(QIODevice::ReadOnly);
    QImageReader imageReader(&buffer);
    return decodeImageFromReader(imageReader, maxSide);
}

struct FormatCloser {
    void operator()(AVFormatContext *ctx) const noexcept { avformat_close_input(&ctx); }
};
struct CodecCloser {
    void operator()(AVCodecContext *ctx) const noexcept { avcodec_free_context(&ctx); }
};
struct FrameCloser {
    void operator()(AVFrame *frame) const noexcept { av_frame_free(&frame); }
};
struct PacketCloser {
    void operator()(AVPacket *pkt) const noexcept { av_packet_free(&pkt); }
};
struct SwsCloser {
    void operator()(SwsContext *ctx) const noexcept { sws_freeContext(ctx); }
};
struct SwrCloser {
    void operator()(SwrContext *ctx) const noexcept { swr_free(&ctx); }
};

QImage decodeVideoPoster(const QString &path, int maxSide, const std::atomic<bool> &cancelled) {
    if (path.isEmpty() || cancelled) { return {}; }
    AVFormatContext *rawFmt = nullptr;
    if (avformat_open_input(&rawFmt, path.toUtf8().constData(), nullptr, nullptr) < 0 || !rawFmt) { return {}; }
    std::unique_ptr<AVFormatContext, FormatCloser> fmt(rawFmt);
    if (avformat_find_stream_info(fmt.get(), nullptr) < 0) { return {}; }

    const int streamIdx = av_find_best_stream(fmt.get(), AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0);
    if (streamIdx < 0) { return {}; }
    AVStream *stream = fmt->streams[streamIdx];
    const AVCodec *decoder = avcodec_find_decoder(stream->codecpar->codec_id);
    if (!decoder) { return {}; }
    std::unique_ptr<AVCodecContext, CodecCloser> codec(avcodec_alloc_context3(decoder));
    if (!codec || avcodec_parameters_to_context(codec.get(), stream->codecpar) < 0) { return {}; }
    if (avcodec_open2(codec.get(), decoder, nullptr) < 0) { return {}; }

    std::unique_ptr<AVFrame, FrameCloser> frame(av_frame_alloc());
    std::unique_ptr<AVPacket, PacketCloser> packet(av_packet_alloc());
    if (!frame || !packet) { return {}; }

    bool gotFrame = false;
    int videoPackets = 0;
    int totalPackets = 0;
    while (!cancelled && !gotFrame && videoPackets < 256 && totalPackets < 1024 && av_read_frame(fmt.get(), packet.get()) >= 0) {
        ++totalPackets;
        if (packet->stream_index == streamIdx) {
            ++videoPackets;
            if (avcodec_send_packet(codec.get(), packet.get()) >= 0) {
                if (avcodec_receive_frame(codec.get(), frame.get()) >= 0) { gotFrame = true; }
            }
        }
        av_packet_unref(packet.get());
    }
    if (!gotFrame && !cancelled) {
        avcodec_send_packet(codec.get(), nullptr);
        gotFrame = avcodec_receive_frame(codec.get(), frame.get()) >= 0;
    }
    if (!gotFrame || frame->width <= 0 || frame->height <= 0) { return {}; }

    int dstW = frame->width;
    int dstH = frame->height;
    if (maxSide > 0 && (dstW > maxSide || dstH > maxSide)) {
        const double scale = std::min(double(maxSide) / dstW, double(maxSide) / dstH);
        dstW = std::max(1, static_cast<int>(std::lround(dstW * scale)));
        dstH = std::max(1, static_cast<int>(std::lround(dstH * scale)));
    }
    std::unique_ptr<SwsContext, SwsCloser> sws(sws_getContext(frame->width, frame->height, static_cast<AVPixelFormat>(frame->format),
                                                              dstW, dstH, AV_PIX_FMT_RGBA, SWS_BILINEAR, nullptr, nullptr, nullptr));
    if (!sws) { return {}; }
    QImage out(dstW, dstH, QImage::Format_RGBA8888);
    if (out.isNull()) { return {}; }
    uint8_t *dstData[4] = {out.bits(), nullptr, nullptr, nullptr};
    int dstLinesize[4] = {static_cast<int>(out.bytesPerLine()), 0, 0, 0};
    sws_scale(sws.get(), frame->data, frame->linesize, 0, frame->height, dstData, dstLinesize);
    return out;
}

QImage drawWaveform(const std::vector<float> &peaks, int width, int height) {
    if (peaks.empty() || width <= 0 || height <= 1) { return {}; }
    QImage image(width, height, QImage::Format_RGB32);
    image.fill(Qt::black);
    QPainter painter(&image);
    painter.setPen(QColor(0x4a, 0x90, 0xe2));
    const std::size_t count = peaks.size();
    const int middle = height / 2;
    for (int x = 0; x < width; ++x) {
        const std::size_t lo = count * static_cast<std::size_t>(x) / static_cast<std::size_t>(width);
        const std::size_t hi = std::max(lo + 1, count * static_cast<std::size_t>(x + 1) / static_cast<std::size_t>(width));
        float peak = 0.0F;
        for (std::size_t i = lo; i < hi && i < count; ++i) { peak = std::max(peak, std::abs(peaks[i])); }
        const int reach = static_cast<int>(std::lround(std::min(1.0F, peak) * float(middle)));
        if (reach > 0) { painter.drawLine(x, middle - reach, x, middle + reach - 1); }
    }
    return image;
}

QImage decodeAudioWaveform(const QString &path, int width, const std::atomic<bool> &cancelled) {
    if (path.isEmpty() || cancelled) { return {}; }
    AVFormatContext *rawFmt = nullptr;
    if (avformat_open_input(&rawFmt, path.toUtf8().constData(), nullptr, nullptr) < 0 || !rawFmt) { return {}; }
    std::unique_ptr<AVFormatContext, FormatCloser> fmt(rawFmt);
    if (avformat_find_stream_info(fmt.get(), nullptr) < 0) { return {}; }

    const int streamIdx = av_find_best_stream(fmt.get(), AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
    if (streamIdx < 0) { return {}; }
    AVStream *stream = fmt->streams[streamIdx];
    const AVCodec *decoder = avcodec_find_decoder(stream->codecpar->codec_id);
    if (!decoder) { return {}; }
    std::unique_ptr<AVCodecContext, CodecCloser> codec(avcodec_alloc_context3(decoder));
    if (!codec || avcodec_parameters_to_context(codec.get(), stream->codecpar) < 0) { return {}; }
    if (avcodec_open2(codec.get(), decoder, nullptr) < 0) { return {}; }

    std::unique_ptr<AVFrame, FrameCloser> frame(av_frame_alloc());
    std::unique_ptr<AVPacket, PacketCloser> packet(av_packet_alloc());
    if (!frame || !packet) { return {}; }

    std::unique_ptr<SwrContext, SwrCloser> swr;
    AVChannelLayout mono = AV_CHANNEL_LAYOUT_MONO;
    auto ensureSwr = [&]() -> bool {
        if (swr) { return true; }
        const AVChannelLayout &inLayout = frame->ch_layout.nb_channels > 0 ? frame->ch_layout : codec->ch_layout;
        const auto inFmt = frame->format >= 0 ? static_cast<AVSampleFormat>(frame->format) : codec->sample_fmt;
        const int inRate = frame->sample_rate > 0 ? frame->sample_rate : codec->sample_rate;
        if (inLayout.nb_channels <= 0 || inFmt == AV_SAMPLE_FMT_NONE || inRate <= 0) { return false; }
        SwrContext *rawSwr = nullptr;
        if (swr_alloc_set_opts2(&rawSwr, &mono, AV_SAMPLE_FMT_FLT, 8000, &inLayout, inFmt, inRate, 0, nullptr) < 0 || !rawSwr) {
            return false;
        }
        swr.reset(rawSwr);
        if (swr_init(swr.get()) < 0) {
            swr.reset();
            return false;
        }
        return true;
    };

    std::vector<float> samples;
    samples.reserve(8192);
    constexpr std::size_t kMaxSamples = 240000;  // 30 s at 8 kHz
    std::vector<float> scratch;
    auto drainFrames = [&] {
        while (!cancelled && samples.size() < kMaxSamples && avcodec_receive_frame(codec.get(), frame.get()) >= 0) {
            if (!ensureSwr()) { continue; }
            const int outCap = swr_get_out_samples(swr.get(), frame->nb_samples);
            if (outCap <= 0) { continue; }
            scratch.resize(static_cast<std::size_t>(outCap));
            uint8_t *outPtr[1] = {reinterpret_cast<uint8_t *>(scratch.data())};
            const int got = swr_convert(swr.get(), outPtr, outCap, const_cast<const uint8_t **>(frame->extended_data), frame->nb_samples);
            if (got > 0) {
                const std::size_t take = std::min<std::size_t>(static_cast<std::size_t>(got), kMaxSamples - samples.size());
                samples.insert(samples.end(), scratch.begin(), scratch.begin() + static_cast<std::ptrdiff_t>(take));
            }
        }
    };
    int totalPackets = 0;
    while (!cancelled && samples.size() < kMaxSamples && totalPackets < 4096 && av_read_frame(fmt.get(), packet.get()) >= 0) {
        ++totalPackets;
        if (packet->stream_index == streamIdx && avcodec_send_packet(codec.get(), packet.get()) >= 0) {
            drainFrames();
        }
        av_packet_unref(packet.get());
    }
    if (!cancelled && samples.size() < kMaxSamples) {
        avcodec_send_packet(codec.get(), nullptr);
        drainFrames();
        if (swr && samples.size() < kMaxSamples) {
            const int delayed = swr_get_out_samples(swr.get(), 0);
            if (delayed > 0) {
                scratch.resize(static_cast<std::size_t>(delayed));
                uint8_t *outPtr[1] = {reinterpret_cast<uint8_t *>(scratch.data())};
                const int got = swr_convert(swr.get(), outPtr, delayed, nullptr, 0);
                if (got > 0) {
                    const std::size_t take = std::min<std::size_t>(static_cast<std::size_t>(got), kMaxSamples - samples.size());
                    samples.insert(samples.end(), scratch.begin(), scratch.begin() + static_cast<std::ptrdiff_t>(take));
                }
            }
        }
    }
    return drawWaveform(samples, width, width / 2);
}

QString cachePathFor(const QString &cacheDirectory, const QString &key) {
    if (cacheDirectory.isEmpty() || key.isEmpty()) { return {}; }
    const QByteArray digest = QCryptographicHash::hash(key.toUtf8(), QCryptographicHash::Sha256).toHex();
    return QDir(cacheDirectory).filePath(QString::fromLatin1(digest) + QStringLiteral(".png"));
}

QImage loadCached(const QString &cacheDirectory, const QString &key) {
    const QString path = cachePathFor(cacheDirectory, key);
    if (path.isEmpty() || !QFileInfo::exists(path)) { return {}; }
    QImageReader reader(path);
    return reader.read();
}

void storeCached(const QString &cacheDirectory, const QString &key, const QImage &image) {
    const QString path = cachePathFor(cacheDirectory, key);
    if (path.isEmpty() || image.isNull()) { return; }
    QDir().mkpath(cacheDirectory);
    QSaveFile file(path);
    if (!file.open(QIODevice::WriteOnly)) { return; }
    if (image.save(&file, "PNG") && file.commit()) {
        // Bound disk cache size: keep at most 400 newest PNGs when count exceeds 500.
        static std::atomic<int> writes{0};
        if ((++writes % 64) == 0) {
            QDir dir(cacheDirectory);
            const auto entries = dir.entryInfoList(QStringList{QStringLiteral("*.png")}, QDir::Files, QDir::Time);
            for (qsizetype i = 400; i < entries.size(); ++i) { QFile::remove(entries.at(i).absoluteFilePath()); }
        }
    }
}

QString fileVersionKey(const QString &path) {
    const QFileInfo info(path);
    return QStringLiteral("%1|%2|%3").arg(path).arg(info.size()).arg(info.lastModified().toMSecsSinceEpoch());
}

PreviewResult makePreview(const Request &request, const LocalAssetPreviewProvider::MediaSource &media,
                          const LocalAssetPreviewProvider::LocalPathSource &localPath, const QString &cacheDirectory,
                          JobControl &control) {
    const auto cancelled = [] { return PreviewResult{{}, QStringLiteral("Cancelled")}; };
    if (control.cancelled) { return cancelled(); }
    const auto stop = control.stop.get_token();
    const int requestedSide = std::max(request.size.width(), request.size.height());
    const bool large = request.kind == QLatin1String("image") && requestedSide > kPosterMaxPx;

    AssetFile file;
    QString failure = QStringLiteral("No local media store");
    const auto store = media ? media() : nullptr;
    if (store) {
        const nodetool::MediaRef ref{nodetool::MediaRef::Kind::Asset, request.assetId};
        auto acquired = store->acquire(ref, {large ? nodetool::MediaUse::Picture : nodetool::MediaUse::Thumbnail,
                                             nodetool::Priority::Interactive})
                            .wait(stop);
        if (control.cancelled) { return cancelled(); }
        if (acquired) {
            file.path = QString::fromStdString(store->compatibilityPath(acquired.value()).string());
            file.version = !file.path.isEmpty()
                               ? fileVersionKey(file.path)
                               : QStringLiteral("%1|%2").arg(QString::fromStdString(request.assetId)).arg(acquired.value().size());
            file.lease.emplace(std::move(acquired).value());
        } else if (acquired.error().code != nodetool::Errc::NotFound) {
            return {{}, QString::fromStdString(acquired.error().message)};
        } else {
            failure = QString::fromStdString(acquired.error().message);
        }
    }
    if (!file.lease && localPath) {
        file.path = localPath(request.assetId, stop);
        if (control.cancelled) { return cancelled(); }
        if (!file.path.isEmpty()) { file.version = fileVersionKey(file.path); }
    }
    if (!file.lease && file.path.isEmpty()) { return {{}, failure}; }

    const auto decodePicture = [&](int side) -> QImage {
        if (!file.path.isEmpty()) {
            if (QImage img = decodeImageFile(file.path, side); !img.isNull()) { return img; }
        }
        if (file.lease) {
            if (QImage img = decodeImageLease(*file.lease, side, stop); !img.isNull()) { return img; }
        }
        // Fallback to FFmpeg for image formats Qt's built-in plugins do not decode (e.g. WebP, AVIF, HEIC).
        if (!file.path.isEmpty()) { return decodeVideoPoster(file.path, side, control.cancelled); }
        return {};
    };

    if (large) {
        const QImage original = decodePicture(requestedSide);
        if (control.cancelled) { return cancelled(); }
        if (original.isNull()) { return {{}, QStringLiteral("The picture cannot be read")}; }
        return {coverScaled(original, request.size), {}};
    }

    const QString cacheKey = QStringLiteral("v1|library|%1|%2|%3").arg(request.kind).arg(kPosterMaxPx).arg(file.version);
    QImage poster = loadCached(cacheDirectory, cacheKey);
    if (poster.isNull()) {
        const bool serverThumb = file.lease && file.lease->variant() == nodetool::MediaVariant::Thumbnail;
        if (serverThumb || request.kind == QLatin1String("image")) {
            poster = decodePicture(kPosterMaxPx);
        } else if (request.kind == QLatin1String("video")) {
            poster = decodeVideoPoster(file.path, kPosterMaxPx, control.cancelled);
        } else if (request.kind == QLatin1String("audio")) {
            poster = decodeAudioWaveform(file.path, kPosterMaxPx, control.cancelled);
        }
        if (control.cancelled) { return cancelled(); }
        if (poster.isNull()) { return {{}, QStringLiteral("The file has no preview")}; }
        storeCached(cacheDirectory, cacheKey, poster);
    }
    return {coverScaled(poster, request.size), {}};
}

class PreviewResponse final : public QQuickImageResponse {
public:
    PreviewResponse(QFuture<PreviewResult> future, std::shared_ptr<JobControl> control) : m_control(std::move(control)) {
        connect(&m_watcher, &QFutureWatcherBase::finished, this, &QQuickImageResponse::finished);
        m_watcher.setFuture(std::move(future));
    }
    QQuickTextureFactory *textureFactory() const override {
        const auto image = result().image;
        return image.isNull() ? nullptr : QQuickTextureFactory::textureFactoryForImage(image);
    }
    QString errorString() const override { return result().error; }
    void cancel() override { m_control->cancel(); }

private:
    PreviewResult result() const {
        const auto future = m_watcher.future();
        return future.resultCount() > 0 ? future.resultAt(0) : PreviewResult{{}, QStringLiteral("Cancelled")};
    }

    std::shared_ptr<JobControl> m_control;
    QFutureWatcher<PreviewResult> m_watcher;
};

} // namespace

LocalAssetPreviewProvider::LocalAssetPreviewProvider(MediaSource media, LocalPathSource localPath, QString cacheDirectory)
    : m_media(std::move(media)), m_localPath(std::move(localPath)), m_cacheDirectory(std::move(cacheDirectory)) {
    m_pool.setMaxThreadCount(kWorkerThreads);
}

LocalAssetPreviewProvider::~LocalAssetPreviewProvider() {
    m_shutdown.request_stop();
    m_pool.clear();
    m_pool.waitForDone();
}

void LocalAssetPreviewProvider::setSources(MediaSource media, LocalPathSource localPath) {
    std::lock_guard<std::mutex> lock(m_sourcesMutex);
    m_media = std::move(media);
    m_localPath = std::move(localPath);
}

QQuickImageResponse *LocalAssetPreviewProvider::requestImageResponse(const QString &id, const QSize &requestedSize) {
    const QUrl url(QStringLiteral("image://") + QString::fromLatin1(kLocalPreviewProvider) + QLatin1Char('/') + id);
    Request request{url.path().mid(1).toStdString(), QUrlQuery(url).queryItemValue(QStringLiteral("kind")), requestedSize};
    MediaSource media;
    LocalPathSource localPath;
    {
        std::lock_guard<std::mutex> lock(m_sourcesMutex);
        media = m_media;
        localPath = m_localPath;
    }
    auto control = std::make_shared<JobControl>();
    auto promise = std::make_shared<QPromise<PreviewResult>>();
    auto response = std::make_unique<PreviewResponse>(promise->future(), control);
    m_pool.start([request = std::move(request), promise, control, media = std::move(media), localPath = std::move(localPath),
                  directory = m_cacheDirectory, shutdown = m_shutdown.get_token()] {
        promise->start();
        const std::stop_callback onShutdown(shutdown, [control] { control->cancel(); });
        promise->addResult(makePreview(request, media, localPath, directory, *control));
        promise->finish();
    });
    return response.release();
}

void installLocalAssetPreviews(QQmlEngine &engine, std::weak_ptr<EditorHost> host, QString cacheDirectory) {
    const QString providerId = QString::fromLatin1(kLocalPreviewProvider);
    const auto live = host.lock();
    if (!live || !live->isLocal()) { return; }
    if (cacheDirectory.isEmpty()) {
        const QString base = QStandardPaths::writableLocation(QStandardPaths::CacheLocation);
        if (!base.isEmpty()) { cacheDirectory = QDir(base).filePath(QStringLiteral("library-previews-v1")); }
    }
    auto media = [host]() -> std::shared_ptr<nodetool::MediaStore> {
        const auto current = host.lock();
        return current ? current->media() : nullptr;
    };
    LocalAssetPreviewProvider::LocalPathSource localPath;
#if defined(NODETOOL_APP_HOST_DAEMON)
    localPath = [host](const std::string &assetId, std::stop_token stop) -> QString {
        std::shared_ptr<nodetool::daemon::Client> daemon;
        if (const auto current = host.lock()) { daemon = current->app().daemonClient(); }
        if (!daemon || !daemon->supports(nodetool::daemon::wire::capability::kAssetsLocalPath)) { return {}; }
        auto reply = daemon->call("assets.localPath", nlohmann::json{{"id", assetId}}).wait(std::move(stop));
        if (!reply || !reply.value().result.is_object()) { return {}; }
        const auto &result = reply.value().result;
        const auto found = result.find("path");
        return found != result.end() && found->is_string() ? QString::fromStdString(found->get<std::string>()) : QString();
    };
#endif
    // Update the shared provider in place instead of removing it (which would call
    // waitForDone() on the UI thread and break thumbnails in sibling tabs).
    if (auto *existing = dynamic_cast<LocalAssetPreviewProvider *>(engine.imageProvider(providerId))) {
        existing->setSources(std::move(media), std::move(localPath));
        return;
    }
    auto provider = std::make_unique<LocalAssetPreviewProvider>(std::move(media), std::move(localPath), std::move(cacheDirectory));
    engine.addImageProvider(providerId, provider.release());
}

} // namespace nodetool::node_editor
