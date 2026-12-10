#include "assets/librarypreview/LocalAssetPreviews.h"

#include "server/TimelineHost.h"
#include "ui/MediaPreviews.h"
#include "ui/MediaVersion.h"
#include "ui/ThumbnailDiskCache.h"

#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#include <nodetool/daemon/wire/messages.h>
#endif

#include <QCoreApplication>
#include <QDir>
#include <QFuture>
#include <QFutureWatcher>
#include <QPainter>
#include <QPromise>
#include <QQmlEngine>
#include <QStandardPaths>
#include <QThread>
#include <QUrl>
#include <QUrlQuery>

#include <algorithm>
#include <cmath>
#include <optional>
#include <string>
#include <utility>

namespace nt::assets {
namespace {

// Two files at once, as MediaPreviewCache decodes.
constexpr int kWorkerThreads = 2;

struct PreviewResult {
    QImage image;
    QString error;
};

// The cancel state of one request. The response (on the image reader thread)
// and its job (on the pool) share it: a cancelled response can go before its
// job ends, and a job can end before the engine reads the response.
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

QImage fitInside(QImage image, int side) {
    if (image.isNull() || (image.width() <= side && image.height() <= side)) { return image; }
    return image.scaled(side, side, Qt::KeepAspectRatio, Qt::SmoothTransformation);
}

// The smallest copy of `image` that still covers `requested`, as an Image with
// PreserveAspectCrop shows it. Never larger than `image`.
QImage coverScaled(const QImage& image, const QSize& requested) {
    if (image.isNull()) { return image; }
    const double sx = requested.width() > 0 ? double(requested.width()) / image.width() : 0.0;
    const double sy = requested.height() > 0 ? double(requested.height()) / image.height() : 0.0;
    const double scale = std::max(sx, sy);
    if (scale <= 0.0 || scale >= 1.0) { return image; }
    const QSize target(std::max(1, static_cast<int>(std::lround(image.width() * scale))),
                       std::max(1, static_cast<int>(std::lround(image.height() * scale))));
    return image.scaled(target, Qt::IgnoreAspectRatio, Qt::SmoothTransformation);
}

// thumbnail.ts generateAudioThumb: showwavespic in 0x4a90e2 on black, each
// column the loudest peak of its slice, mirrored about the middle.
QImage drawWaveform(const std::vector<float>& peaks, int width, int height) {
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

// The file of one asset: a lease of the Host media store, which holds the
// file open while the decode runs, or the path that the daemon named.
struct AssetFile {
    std::optional<nodetool::MediaLease> lease;
    QString path;
    QString version;  // the revision the disk cache keys on
};

// Runs on a pool thread.
PreviewResult makePreview(const Request& request, const LocalAssetPreviewProvider::MediaSource& media,
                          const LocalAssetPreviewProvider::LocalPathSource& localPath, const QString& cacheDirectory,
                          JobControl& control, LocalAssetPreviewProvider::Counters& counters) {
    if (QThread::currentThread() == QCoreApplication::instance()->thread()) { ++counters.guiThreadDecodes; }
    const auto cancelled = [] { return PreviewResult{{}, QStringLiteral("Cancelled")}; };
    if (control.cancelled) { return cancelled(); }
    const auto stop = control.stop.get_token();
    const std::atomic<bool>* cancel = &control.cancelled;
    const int requestedSide = std::max(request.size.width(), request.size.height());
    // The lightbox asks for more than a poster: the original, at that size.
    const bool large = request.kind == u"image" && requestedSide > nt::ui::POSTER_MAX_PX;

    AssetFile file;
    QString failure = QStringLiteral("No local media store");
    const auto store = media ? media() : nullptr;
    if (store) {
        const nodetool::MediaRef ref{nodetool::MediaRef::Kind::Asset, request.assetId};
        auto acquired = store->acquire(ref, {large ? nodetool::MediaUse::Picture : nodetool::MediaUse::Thumbnail,
                                             nodetool::Priority::Interactive}).wait(stop);
        if (control.cancelled) { return cancelled(); }
        if (acquired) {
            file.version = nt::ui::leaseMediaKey(acquired.value());
            file.lease.emplace(std::move(acquired).value());
        } else if (acquired.error().code != nodetool::Errc::NotFound) {
            // A refused grant is not a missing file: the daemon is not asked.
            return {{}, QString::fromStdString(acquired.error().message)};
        } else {
            failure = QString::fromStdString(acquired.error().message);
        }
    }
    if (!file.lease && localPath) {
        file.path = localPath(request.assetId, stop);
        if (control.cancelled) { return cancelled(); }
        file.version = nt::ui::mediaVersionKey(file.path);
    }
    if (!file.lease && file.path.isEmpty()) { return {{}, failure}; }

    const auto picture = [&](int side) {
        auto thumbs = file.lease ? nt::ui::loadImageThumbnail(*file.lease, side, cancel, stop)
                                 : nt::ui::loadImageThumbnail(file.path, side, cancel, nt::ui::OPEN_TIMEOUT_MS);
        return thumbs.empty() ? QImage{} : std::move(thumbs.front().image);
    };
    if (large) {
        ++counters.decodes;
        const QImage original = picture(requestedSide);
        if (control.cancelled) { return cancelled(); }
        if (original.isNull()) { return {{}, QStringLiteral("The picture cannot be read")}; }
        return {coverScaled(original, request.size), {}};
    }

    const QString key =
        QStringLiteral("v1|library|%1|%2|%3").arg(request.kind).arg(nt::ui::POSTER_MAX_PX).arg(file.version);
    const nt::ui::ThumbnailDiskCache disk(cacheDirectory);
    QImage poster;
    if (const auto cached = disk.load(key); cached && !cached->thumbs.empty()) {
        ++counters.diskHits;
        poster = cached->thumbs.front().image;
    } else {
        ++counters.decodes;
        constexpr int side = nt::ui::POSTER_MAX_PX;
        // A thumbnail the server made is a JPEG, whatever the asset's kind.
        const bool serverThumbnail = file.lease && file.lease->variant() == nodetool::MediaVariant::Thumbnail;
        if (serverThumbnail || request.kind == u"image") {
            poster = fitInside(picture(side), side);
        } else if (request.kind == u"video") {
            poster = fitInside(file.lease ? nt::ui::extractPosterFrame(*file.lease, side, cancel, nt::ui::OPEN_TIMEOUT_MS, stop)
                                          : nt::ui::extractPosterFrame(file.path, side, cancel, nt::ui::OPEN_TIMEOUT_MS),
                               side);
        } else if (request.kind == u"audio") {
            const auto peaks = file.lease ? nt::ui::computeAudioPeaks(*file.lease, side, cancel, nt::ui::OPEN_TIMEOUT_MS, stop)
                                          : nt::ui::computeAudioPeaks(file.path, side, cancel, nt::ui::OPEN_TIMEOUT_MS);
            if (peaks) { poster = drawWaveform(peaks->peaks, side, side / 2); }
        }
        if (control.cancelled) { return cancelled(); }
        if (poster.isNull()) { return {{}, QStringLiteral("The file has no picture")}; }
        disk.store(key, *nt::ui::makeThumbnailSet({nt::ui::Thumbnail{0, poster}}));
    }
    return {coverScaled(poster, request.size), {}};
}

// The QML engine owns a response. It lives on the image reader thread that
// asked for it and is touched only there. The job hands its result over
// through m_watcher, whose signal is queued to that thread.
class PreviewResponse final : public QQuickImageResponse {
public:
    // The control is shared with the job (see JobControl).
    PreviewResponse(QFuture<PreviewResult> future, std::shared_ptr<JobControl> control) : m_control(std::move(control)) {
        connect(&m_watcher, &QFutureWatcherBase::finished, this, &QQuickImageResponse::finished);
        m_watcher.setFuture(std::move(future));
    }
    QQuickTextureFactory* textureFactory() const override {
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

}  // namespace

LocalAssetPreviewProvider::LocalAssetPreviewProvider(MediaSource media, LocalPathSource localPath, QString cacheDirectory)
    : m_media(std::move(media)), m_localPath(std::move(localPath)), m_cacheDirectory(std::move(cacheDirectory)) {
    m_pool.setMaxThreadCount(kWorkerThreads);
}

LocalAssetPreviewProvider::~LocalAssetPreviewProvider() {
    // A running job stops at its next read. A queued job never starts: its
    // promise is dropped unfinished, which cancels it, and its response ends.
    m_shutdown.request_stop();
    m_pool.clear();
    m_pool.waitForDone();
}

QQuickImageResponse* LocalAssetPreviewProvider::requestImageResponse(const QString& id, const QSize& requestedSize) {
    const QUrl url(QStringLiteral("image://") + QString::fromLatin1(kLocalPreviewProvider) + QLatin1Char('/') + id);
    Request request{url.path().mid(1).toStdString(), QUrlQuery(url).queryItemValue(QStringLiteral("kind")), requestedSize};
    auto control = std::make_shared<JobControl>();
    // QPromise is move-only, and the pool takes a copyable function: the job
    // holds the promise through this pointer, and nothing else does.
    auto promise = std::make_shared<QPromise<PreviewResult>>();
    auto response = std::make_unique<PreviewResponse>(promise->future(), control);
    m_pool.start([request = std::move(request), promise, control, media = m_media, localPath = m_localPath,
                  directory = m_cacheDirectory, counters = m_counters, shutdown = m_shutdown.get_token()] {
        promise->start();
        const std::stop_callback onShutdown(shutdown, [control] { control->cancel(); });
        promise->addResult(makePreview(request, media, localPath, directory, *control, *counters));
        promise->finish();
    });
    // The QML engine takes the response.
    return response.release();
}

LocalPreviewStats LocalAssetPreviewProvider::stats() const {
    return {m_counters->decodes.load(), m_counters->diskHits.load(), m_counters->guiThreadDecodes.load()};
}

void installLocalAssetPreviews(QQmlEngine& engine, std::weak_ptr<nt::server::TimelineHost> host, QString cacheDirectory) {
    if (cacheDirectory.isEmpty()) {
        const QString base = QStandardPaths::writableLocation(QStandardPaths::CacheLocation);
        if (!base.isEmpty()) { cacheDirectory = QDir(base).filePath(QStringLiteral("library-previews-v1")); }
    }
    // TimelineHost::media() locks the host, so the jobs may call it.
    auto media = [host]() -> std::shared_ptr<nodetool::MediaStore> {
        const auto live = host.lock();
        return live ? live->media() : nullptr;
    };
    LocalAssetPreviewProvider::LocalPathSource localPath;
#if defined(NODETOOL_APP_HOST_DAEMON)
    // The job holds the client, not the host, while it waits for the answer.
    localPath = [host](const std::string& assetId, std::stop_token stop) -> QString {
        std::shared_ptr<nodetool::daemon::Client> daemon;
        if (const auto live = host.lock()) { daemon = live->appHost()->daemonClient(); }
        if (!daemon || !daemon->supports(nodetool::daemon::wire::capability::kAssetsLocalPath)) { return {}; }
        auto reply = daemon->call("assets.localPath", nlohmann::json{{"id", assetId}}).wait(std::move(stop));
        if (!reply || !reply.value().result.is_object()) { return {}; }
        const auto& result = reply.value().result;
        const auto found = result.find("path");
        return found != result.end() && found->is_string() ? QString::fromStdString(found->get<std::string>()) : QString();
    };
#endif
    auto provider =
        std::make_unique<LocalAssetPreviewProvider>(std::move(media), std::move(localPath), std::move(cacheDirectory));
    const QString id = QString::fromLatin1(kLocalPreviewProvider);
    engine.removeImageProvider(id);
    // The engine takes the provider.
    engine.addImageProvider(id, provider.release());
}

LocalAssetPreviewProvider* localAssetPreviews(QQmlEngine& engine) {
    return dynamic_cast<LocalAssetPreviewProvider*>(engine.imageProvider(QString::fromLatin1(kLocalPreviewProvider)));
}

}  // namespace nt::assets
