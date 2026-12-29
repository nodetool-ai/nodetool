// Behaviour ported from FilmCraft (https://github.com/storytold/filmcraft), MIT OR Apache-2.0.
#include "server/GenerationTarget.h"
#include "FrameExporter.h"
#include "assets/AssetClip.h"
#include "assets/AssetImport.h"
#include "edit/ClipOps.h"
#include "server/ServerSource.h"
#include "server/WorkerStopBridge.h"
#include <nodetool/media/media.h>
#include <QDir>
#include <QFileInfo>
#include <QImageWriter>
#include <QRegularExpression>
#include <QSaveFile>
#include <algorithm>
#include <memory>
#include <optional>
#include <utility>

namespace {
QString& sessionFolder() { static QString folder = QDir::homePath(); return folder; }
QString cleanName(QString name) {
    return name.trimmed().replace(QRegularExpression(QStringLiteral(R"([/\\:*?"<>|])")), "_");
}
// The picture a source capture reads. The fetch worker fills it, and the capture completion
// holds it, so the pin lasts until the frame is captured.
struct LeasedPicture {
    std::optional<nodetool::MediaLease> lease;
    QString path;
};
QString writeImage(const QImage& image, const QString& path, const QString& format) {
    if (QThread::currentThread()->isInterruptionRequested()) { return "Frame export was cancelled."; }
    QSaveFile file(path);
    file.setDirectWriteFallback(false);
    if (!file.open(QIODevice::WriteOnly)) { return "The frame could not be saved. Choose a writable folder."; }
    QImageWriter writer(&file, format == "png" ? "png" : "jpeg");
    writer.setQuality(format == "png" ? -1 : 95);
    if (!writer.write(image.convertToFormat(QImage::Format_RGB888))) { return "The frame could not be encoded."; }
    if (QThread::currentThread()->isInterruptionRequested()) { file.cancelWriting(); return "Frame export was cancelled."; }
    if (!file.commit()) { return "The frame could not be saved. Choose a writable folder."; }
    return {};
}
bool validFormat(const QString& format) { return format == "png" || format == "jpeg"; }
}
FrameExporter::FrameExporter(const nt::server::AssetCacheRoot& cache, QObject* parent) : FrameExporter(parent) {
    setCacheRoot(cache);
    m_host = nt::server::serverMediaHost(cache.path());
}
void FrameExporter::classBegin() {
    TimelineCacheConsumer::classBegin();
    m_host = nt::server::mediaHost(qmlEngine(this));
}

FrameExporter::FrameExporter(QObject* parent) : TimelineCacheConsumer(parent) {}
FrameCapture& FrameExporter::capture() const {
    if (!m_capture) {
        m_capture = std::make_unique<FrameCapture>(cacheRoot());
    }
    return *m_capture;
}

FrameExporter::~FrameExporter() { cancel(); }
void FrameExporter::cancel() {
    ++m_serial;
    m_stop.request_stop();
    m_stop = {};
    if (m_request) { capture().cancel(m_request); m_request = 0; }
    // The worker captures no pointer to this object. It may be waiting on another download's
    // cache lock, which does not see an interruption, so the GUI thread leaves it to finish alone.
    if (auto* thread = std::exchange(m_worker, nullptr)) {
        disconnect(thread, nullptr, this, nullptr);
        connect(thread, &QThread::finished, thread, &QObject::deleteLater);
        thread->requestInterruption();
        if (thread->isFinished()) { thread->deleteLater(); }
    }
}
void FrameExporter::worker(std::function<void()> work, std::function<void()> finish) {
    const auto serial = m_serial;
    auto* thread = QThread::create(std::move(work));
    m_worker = thread;
    connect(thread, &QThread::finished, this, [this, thread, serial, finish = std::move(finish)] {
        if (serial != m_serial || m_worker != thread) { return; }
        thread->wait();
        m_worker = nullptr;
        thread->deleteLater();
        finish();
    });
    thread->start();
}
void FrameExporter::setTimeline(TimelineModel* model) {
    if (model == timeline()) { return; }
    reset();
    capture().setTimeline(model);
    emit timelineChanged();
}
bool FrameExporter::libraryAvailable() const {
    if (m_testAssets) { return m_testAssets->supports(nodetool::app::AssetWrite::Import); }
    auto host = nt::server::timelineHost(qmlEngine(this));
    if (!host) { host = nt::server::activeTimelineHost(); }
    if (host && host->assets() && host->assets()->supports(nodetool::app::AssetWrite::Import)) { return true; }
    return nt::server::remoteGenerationTarget().has_value();
}
QString FrameExporter::lastFolder() const { return sessionFolder(); }
void FrameExporter::beginCapture(double timeMs) {
    cancel();
    m_image = {}; m_error.clear(); m_savedPath.clear(); m_savedAsset.clear();
    m_timeMs = timeMs; m_state = "capturing";
}
void FrameExporter::captured(const FrameCaptureResult& result, quint64 serial) {
    if (serial != m_serial) { return; }
    m_request = 0;
    m_image = result.image;
    m_error = result.cancelled ? QStringLiteral("The timeline closed before the frame was ready.") : result.error;
    m_state = result.ok() ? "ready" : "failed";
    emit changed();
}
void FrameExporter::captureProgram(double timeMs) {
    beginCapture(timeMs);
    const auto serial = m_serial;
    m_request = capture().captureSequence(timeMs, [self = QPointer<FrameExporter>(this), serial](const auto& result) {
        if (self) { self->captured(result, serial); }
    });
    emit changed();
}
void FrameExporter::captureSource(const QVariantMap& asset, const QString& previewPath, double sourceMs) {
    beginCapture(sourceMs);
    const auto raw = QJsonObject::fromVariantMap(asset);
    const auto type = raw.value("mediaType").toString(nt::assets::assetMediaType(raw));
    if (type == "audio") {
        m_state = "failed"; m_error = "This asset has no picture to export."; emit changed(); return;
    }
    auto host = raw.value("id").toString().isEmpty() || !m_host ? nullptr : m_host();
    if (host) {
        const auto serial = m_serial;
        // The worker fills it on its thread, then the capture completion holds it on this one.
        auto picture = std::make_shared<LeasedPicture>();
        worker([media = std::move(host), id = raw.value("id").toString().toStdString(), picture, stop = m_stop.get_token()] {
            namespace h = nodetool;
            auto acquired = media->acquire({h::MediaRef::Kind::Asset, id},
                                           {h::MediaUse::Export, h::Priority::Interactive}).wait(stop);
            if (!acquired) { return; }
            auto lease = std::move(acquired).value();
            if (!lease.complete() && !lease.whenComplete().wait(stop)) { return; }
            // The capture helper is another process and opens a file, so it reads the cache file the lease pins.
            const auto path = media->compatibilityPath(lease);
            if (path.empty()) { return; }
            picture->path = QString::fromStdString(path.string());
            picture->lease.emplace(std::move(lease));
        }, [this, serial, sourceMs, type, picture] {
            if (picture->path.isEmpty()) {
                m_state = "failed"; m_error = "The original media could not be downloaded. Reconnect and try again.";
                emit changed(); return;
            }
            m_request = capture().captureSource(picture->path, type == "image" ? 0 : sourceMs,
                [self = QPointer<FrameExporter>(this), serial, picture](const auto& result) {
                    if (self) { self->captured(result, serial); }
                });
        });
        emit changed(); return;
    }
    const auto serial = m_serial;
    m_request = capture().captureSource(previewPath, type == "image" ? 0 : sourceMs,
        [self = QPointer<FrameExporter>(this), serial](const auto& result) {
            if (self) { self->captured(result, serial); }
        });
    emit changed();
}
void FrameExporter::saveToFile(const QUrl& file, const QString& format) {
    if (m_image.isNull() || m_state == "saving" || m_state == "capturing") { return; }
    m_error.clear();
    if (!file.isLocalFile() || !validFormat(format)) {
        m_state = "ready"; m_error = "Choose a local file and a PNG or JPEG format."; emit changed(); return;
    }
    m_state = "saving";
    const auto image = m_image;
    const auto path = file.toLocalFile();
    // native-rules #1: std::shared_ptr result shared with a worker, no justification comment
    auto error = std::make_shared<QString>();
    worker([image, path, format, error] { *error = writeImage(image, path, format); }, [this, path, error] {
        m_error = *error;
        m_state = error->isEmpty() ? "saved" : "ready";
        if (error->isEmpty()) { m_savedPath = path; m_savedAsset.clear(); sessionFolder() = QFileInfo(path).absolutePath(); }
        const QPointer<FrameExporter> self(this);
        emit changed();
        if (self && error->isEmpty()) { emit saved(); }
    });
    emit changed();
}
void FrameExporter::saveToLibrary(const QString& name, const QString& format, const QString& folderId) {
    if (m_image.isNull() || m_state == "saving" || m_state == "capturing") { return; }
    m_error.clear(); m_state = "ready";
    const auto cleaned = cleanName(name);
    auto assets = m_testAssets;
    if (!assets) {
        auto host = nt::server::timelineHost(qmlEngine(this));
        if (!host) { host = nt::server::activeTimelineHost(); }
        if (host) { assets = host->assets(); }
    }
    const auto target = !assets ? nt::server::remoteGenerationTarget() : std::optional<nt::server::SaveTarget>{};
    if (cleaned.isEmpty()) { m_error = "Enter a name for the frame."; }
    else if (!validFormat(format)) { m_error = "Choose PNG or JPEG for the frame."; }
    else if (assets && !assets->supports(nodetool::app::AssetWrite::Import)) {
        m_error = "This project cannot save frames to the Library.";
    }
    else if (!assets && !target) { m_error = "Open a project or connect to a server to save the frame to the Library."; }
    if (!m_error.isEmpty()) { emit changed(); return; }
    m_state = "saving";
    const auto image = m_image;
    const auto project = timeline() ? timeline()->timeline().document().projectIdOr() : QString{};
    struct Saved { QString error; QJsonObject asset; };
    // Shared with the worker thread, which writes it once before finished() runs on the UI thread.
    auto result = std::make_shared<Saved>();
    worker([image, cleaned, format, assets = std::move(assets), target, project, folderId, result] {
        nt::server::WorkerStopBridge stop;
        QTemporaryDir directory;
        if (!directory.isValid()) { result->error = "A temporary folder for the frame could not be created."; return; }
        const auto path = QDir(directory.path()).filePath(cleaned + (format == "png" ? ".png" : ".jpg"));
        result->error = writeImage(image, path, format);
        if (!result->error.isEmpty() || QThread::currentThread()->isInterruptionRequested()) { return; }
        auto sink = assets;
        if (!sink && target) {
            sink = nt::assets::serverAssets(target->server, target->token, target->expectedInstance);
        }
        if (!sink) { result->error = "The frame could not be saved to the Library. No asset host available."; return; }
        const auto imported = nt::assets::importFile(*sink, path, {{"project_id", project}, {"parent_id", folderId}}, stop.token());
        result->asset = imported.asset;
        if (!imported.ok()) { result->error = "The frame could not be saved to the Library. " + imported.error; }
    }, [this, result] {
        m_error = result->error;
        m_state = m_error.isEmpty() ? "saved" : "ready";
        if (m_error.isEmpty()) { m_savedAsset = result->asset.toVariantMap(); m_savedPath.clear(); }
        const QPointer<FrameExporter> self(this);
        emit changed();
        if (self && result->error.isEmpty()) { emit saved(); }
    });
    emit changed();
}
bool FrameExporter::fileExists(const QUrl& file) const { return file.isLocalFile() && QFileInfo::exists(file.toLocalFile()); }
QUrl FrameExporter::fileUrl(const QString& folder, const QString& name, const QString& format) const {
    const auto cleaned = cleanName(name);
    if (cleaned.isEmpty() || !validFormat(format)) { return {}; }
    return QUrl::fromLocalFile(QDir(folder).filePath(cleaned + (format == "png" ? ".png" : ".jpg")));
}
QString FrameExporter::localPath(const QUrl& folder) const { return folder.toLocalFile(); }
QUrl FrameExporter::folderUrl(const QString& folder) const { return QUrl::fromLocalFile(folder); }
QVariantMap FrameExporter::startFramePlacement() const {
    if (m_savedAsset.isEmpty() || !timeline()) { return {}; }
    std::vector<const nt::schema::TimelineTrack*> tracks;
    for (const auto& track : timeline()->timeline().document().tracks) { tracks.push_back(&track.get()); }
    std::stable_sort(tracks.begin(), tracks.end(), [](const auto* a, const auto* b) { return a->indexOr() < b->indexOr(); });
    QString trackId;
    for (const auto* track : tracks) {
        if (track->typeOr() == "video" && !track->lockedOr()) { trackId = track->idOr(); break; }
    }
    return {{"asset", m_savedAsset}, {"inMs", 0}, {"outMs", 0}, {"videoTrackId", trackId}, {"audioTrackId", QString{}},
        {"newVideoTrack", trackId.isEmpty()}, {"newAudioTrack", false}, {"startMs", timeline()->contentEndMs()},
        {"mode", "overlap"}, {"snapMs", 0}, {"videoClipId", nt::edit::newId()}};
}
void FrameExporter::reset() {
    cancel(); m_state = "idle"; m_error.clear(); m_image = {}; m_timeMs = 0;
    m_savedPath.clear(); m_savedAsset.clear(); emit changed();
}
