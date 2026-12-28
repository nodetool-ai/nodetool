#include "TimelineProjectFiles.h"

#include "assets/AssetBrowser.h"
#include "assets/AssetClip.h"
#include "assets/AssetDrop.h"
#include "assets/AssetImport.h"
#include "assets/AssetMedia.h"
#include "model/TimelineModel.h"
#include "server/AutosaveController.h"
#include "server/GenerationTarget.h"
#include "server/SessionRpc.h"
#include "server/TimelineList/TimelineSession.h"
#include "server/TimelineHostContext.h"
#include "server/TimelineMediaHost.h"
#include "server/WorkerStopBridge.h"
#include "server/projectfolder/ProjectFolderState.h"

#include <QDir>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QQmlEngine>
#include <QSet>

namespace {
// `relativePath` under `folder`, or empty when it leaves the folder or is not a file.
QString fileInFolder(const QString& folder, const QString& relativePath) {
    if (folder.isEmpty() || relativePath.isEmpty() || QDir::isAbsolutePath(relativePath)) { return {}; }
    const auto root = QDir::cleanPath(folder);
    const auto path = QDir::cleanPath(root + u'/' + relativePath);
    return path.startsWith(root + u'/') ? path : QString();
}

QString localFolderFile(const QString& folderPath, const QString& relativePath) {
    if (folderPath.isEmpty()) { return {}; }
    const QFileInfo root(folderPath);
    const QString rootCanonical = root.canonicalFilePath();
    if (!root.isDir() || rootCanonical.isEmpty()) { return {}; }
    const QString candidate = fileInFolder(rootCanonical, relativePath);
    if (candidate.isEmpty()) { return {}; }
    const QFileInfo info(candidate);
    const QString canonical = info.canonicalFilePath();
    if (!info.isFile() || info.isShortcut() || canonical.isEmpty() || !canonical.startsWith(rootCanonical + u'/')) {
        return {};
    }
    return canonical;
}

std::optional<nt::server::SaveTarget> remoteProjectTarget() {
    auto target = nt::server::generationTarget({});
    if (target && !nt::server::isLocalTarget(*target)) { return target; }
    return std::nullopt;
}

// The instance token a save to `server` expects, as TimelineProjectFiles::openFile pins it.
QString expectedInstanceFor(const QUrl& server) {
    if (const auto live = remoteProjectTarget();
        live && live->server.adjusted(QUrl::StripTrailingSlash) == server.adjusted(QUrl::StripTrailingSlash)) {
        return live->expectedInstance;
    }
    return qEnvironmentVariable("NODETOOL_TIMELINE_EXPECT_INSTANCE");
}

// The pages of assets.list a folder lookup reads at most, as AssetBrowser::refresh bounds its own.
constexpr int kMaxLookupPages = 50;
}  // namespace

TimelineProjectFiles::TimelineProjectFiles(QObject* parent)
    : QObject(parent), m_receiver(nodetool::qt::Receiver::create(this)) {
    // The tree has no group until a folder state gives one, so a fixture
    // timeline shows that it has no folder.
    connect(&m_files, &nodetool::files::ProjectFiles::openFileRequested, this, &TimelineProjectFiles::openFile);
}

TimelineProjectFiles::~TimelineProjectFiles() {
    stopLookup();
    disconnect(m_folderConnection);
    disconnect(m_autosaveConnection);
    disconnect(m_sessionSwitched);
    disconnect(m_sessionFailed);
}

void TimelineProjectFiles::stopLookup() {
    ++m_lookupGeneration;
    m_lookup = {};
    m_lookingUp = false;
}

void TimelineProjectFiles::setFolder(ProjectFolderState* folder) {
    if (folder == m_folder) { return; }
    stopLookup();
    disconnect(m_folderConnection);
    m_folder = folder;
    if (folder) { m_folderConnection = connect(folder, &ProjectFolderState::changed, this, &TimelineProjectFiles::syncFolder); }
    syncFolder();
    emit folderChanged();
}

void TimelineProjectFiles::setAutosave(QObject* autosave) {
    if (autosave == m_autosave) { return; }
    disconnect(m_autosaveConnection);
    m_autosave = autosave;
    if (auto* controller = qobject_cast<nt::server::AutosaveController*>(autosave)) {
        m_autosaveConnection = connect(controller, &nt::server::AutosaveController::workspaceFilesChanged, &m_files,
                                       &nodetool::files::ProjectFiles::workspaceFilesChanged);
    }
    emit autosaveChanged();
}

QObject* TimelineProjectFiles::session() const { return m_session; }

void TimelineProjectFiles::setSession(QObject* object) {
    auto* session = qobject_cast<nt::server::TimelineSession*>(object);
    if (session == m_session) { return; }
    disconnect(m_sessionSwitched);
    disconnect(m_sessionFailed);
    m_session = session;
    if (session) {
        m_sessionSwitched = connect(session, &nt::server::TimelineSession::switched, this, [this](const QString&) {
            if (!m_awaitingSwitch && m_openError.isEmpty()) { return; }
            m_awaitingSwitch = false;
            m_openError.clear();
            emit openStateChanged();
        });
        m_sessionFailed = connect(session, &nt::server::TimelineSession::switchFailed, this, [this](const QString& err) {
            if (!m_awaitingSwitch) { return; }
            m_awaitingSwitch = false;
            m_openError = err;
            emit openStateChanged();
        });
    }
    emit sessionChanged();
}

void TimelineProjectFiles::clearOpenError() {
    if (m_openError.isEmpty()) { return; }
    m_openError.clear();
    emit openStateChanged();
}

void TimelineProjectFiles::setOpenError(const QString& error) {
    if (m_openError == error) { return; }
    m_openError = error;
    emit openStateChanged();
}

void TimelineProjectFiles::openFile(const QString& relativePath) {
    if (nodetool::files::ProjectFiles::previewKindOf(relativePath) != u"timeline") { return; }
    if (!m_session || !m_session->canSwitchInPlace() || m_session->switching() || m_lookingUp || !m_folder) { return; }
    clearOpenError();

    const auto openLocalPath = [this](const QString& localPath) {
        if (localPath.isEmpty()) {
            setOpenError(QStringLiteral("Could not locate this timeline file in the project folder."));
            return;
        }
        m_awaitingSwitch = true;
        emit openStateChanged();
        if (!m_session->switchToLocalFile(localPath)) {
            if (m_awaitingSwitch) {
                m_awaitingSwitch = false;
                if (m_openError.isEmpty()) { m_openError = m_session->switchError(); }
                emit openStateChanged();
            }
        }
    };

    if (m_folder->isLocalFolder()) {
        openLocalPath(m_files.resolveLocalFile(relativePath));
        return;
    }

    const QUrl server = m_folder->serverUrl();
    const QString projectId = m_folder->projectId();
    const bool hasRemoteServer = m_folder->configured() && server.isValid() && !server.isEmpty();

    std::shared_ptr<nt::server::TimelineHost> localHost;
    if (!hasRemoteServer) {
        auto host = nt::server::timelineHost(qmlEngine(this));
        if (!host) { host = nt::server::activeTimelineHost(); }
        if (host && host->isLocal()) { localHost = std::move(host); }
    }

    const QString fallbackLocalPath = hasRemoteServer ? QString{} : localFolderFile(m_folder->folderPath(), relativePath);
    const auto& group = m_folder->files();
    if (!group || !group->supports("documentByFile")) {
        if (!fallbackLocalPath.isEmpty()) {
            openLocalPath(fallbackLocalPath);
            return;
        }
        setOpenError(QStringLiteral("Could not open this timeline file."));
        return;
    }
    if ((!hasRemoteServer && !localHost) || projectId.isEmpty()) {
        if (!fallbackLocalPath.isEmpty()) {
            openLocalPath(fallbackLocalPath);
            return;
        }
        setOpenError(QStringLiteral("This project folder is not connected to a server."));
        return;
    }
    const QString token = hasRemoteServer ? m_folder->serverToken() : QString{};
    const QString expectedInstance = hasRemoteServer ? expectedInstanceFor(server) : QString{};

    const quint64 generation = ++m_lookupGeneration;
    m_lookingUp = true;
    m_lookup = group->documentByFile(projectId.toStdString(), relativePath.toStdString())
                   .then(m_receiver, [self = QPointer<TimelineProjectFiles>(this), generation, hasRemoteServer,
                                      localHost = std::move(localHost), server, token, expectedInstance,
                                      fallbackLocalPath](
                                         nodetool::Result<std::optional<nodetool::DocumentRef>> answer) {
                       if (!self || generation != self->m_lookupGeneration) { return; }
                       self->m_lookingUp = false;
                       self->m_lookup = {};
                       const auto tryFallbackLocal = [&]() -> bool {
                           if (hasRemoteServer || fallbackLocalPath.isEmpty() || !self->m_session ||
                               !self->m_session->canSwitchInPlace()) {
                               return false;
                           }
                           self->m_awaitingSwitch = true;
                           emit self->openStateChanged();
                           if (!self->m_session->switchToLocalFile(fallbackLocalPath)) {
                               if (self->m_awaitingSwitch) {
                                   self->m_awaitingSwitch = false;
                                   if (self->m_openError.isEmpty()) { self->m_openError = self->m_session->switchError(); }
                                   emit self->openStateChanged();
                               }
                           }
                           return true;
                       };
                       if (!answer) {
                           if (answer.error().code == nodetool::Errc::Unsupported && tryFallbackLocal()) { return; }
                           self->m_openError = QStringLiteral("Could not open timeline: %1").arg(QString::fromStdString(answer.error().message));
                           emit self->openStateChanged();
                           return;
                       }
                       const auto& document = answer.value();
                       if (!document || document->type != "timeline" || document->ref.empty()) {
                           if (tryFallbackLocal()) { return; }
                           self->m_openError = QStringLiteral("This file is not linked to a timeline in this project.");
                           emit self->openStateChanged();
                           return;
                       }
                       if (!self->m_session || !self->m_session->canSwitchInPlace()) {
                           emit self->openStateChanged();
                           return;
                       }
                       self->m_awaitingSwitch = true;
                       emit self->openStateChanged();
                       const bool started = hasRemoteServer
                           ? self->m_session->switchToServerTimeline(server, QString::fromStdString(document->ref), token,
                                                                     expectedInstance, QString::fromStdString(document->name))
                           : self->m_session->switchToHostTimeline(localHost, QString::fromStdString(document->ref),
                                                                   QString::fromStdString(document->name));
                       if (!started) {
                           if (self->m_awaitingSwitch) {
                               self->m_awaitingSwitch = false;
                               if (self->m_openError.isEmpty()) { self->m_openError = self->m_session->switchError(); }
                               emit self->openStateChanged();
                           }
                       }
                   });
    emit openStateChanged();
}

void TimelineProjectFiles::retry() {
    if (!m_files.hasFolder() && m_folder) {
        m_folder->refresh();
        return;
    }
    m_files.refresh();
}

void TimelineProjectFiles::syncFolder() {
    if (!m_folder) {
        m_files.setGroup(nullptr, {});
        m_files.setFolderResolving(false);
        m_files.setFolderUnavailable(false);
        m_files.setFolderError({});
        m_files.setProject({});
        m_files.setProjectName({});
        m_files.setFolder({});
        return;
    }
    // The pictures of a remote folder download from the timeline's server.
    m_files.setGroup(m_folder->files(), m_folder->configured() ? m_folder->serverUrl() : QUrl());
    if (m_folder->files() && !m_folder->loaded() && m_folder->busy()) {
        m_files.setFolderResolving(true);
        m_files.setFolderUnavailable(false);
        m_files.setFolderError({});
        return;
    }
    m_files.setFolderResolving(false);
    if (!m_folder->loaded() && !m_folder->error().isEmpty()) {
        m_files.setFolderUnavailable(false);
        m_files.setFolderError(m_folder->error());
        m_files.setProject({});
        m_files.setProjectName({});
        m_files.setFolder({});
        return;
    }
    m_files.setFolderError({});
    m_files.setProject(m_folder->projectId());
    m_files.setProjectName(m_folder->projectName());
    if (m_folder->hasFolder() && !m_folder->folderAccessible()) {
        m_files.setFolderUnavailable(true);
        m_files.setFolder({});
        return;
    }
    m_files.setFolderUnavailable(false);
    if (m_folder->isLocalFolder()) {
        m_files.setLocalFolder(m_folder->folderPath());
        return;
    }
    // Reveal needs the folder on this machine, as ProjectFolderState::canReveal says.
    m_files.setFolder(m_folder->workspaceId(), m_folder->canReveal() ? m_folder->folderPath() : QString());
}

void TimelineFileDrop::Worker::run() {
    nt::server::WorkerStopBridge stop;
    std::unique_ptr<nt::server::SessionRpcClient> client;
    if (!m_rows && m_job.server.isValid() && !m_job.server.isEmpty()) {
        client = std::make_unique<nt::server::SessionRpcClient>(m_job.server, m_job.token, 30000);
        client->setExpectedInstance(m_job.expectedInstance);
    }
    auto assets = m_assets;
    if (!assets && m_job.server.isValid() && !m_job.server.isEmpty()) {
        assets = nt::assets::serverAssets(m_job.server, m_job.token, m_job.expectedInstance);
    }
    const auto local = !m_job.localPath.isEmpty() && QFileInfo(m_job.localPath).isFile() ? m_job.localPath : QString();
    if (!m_job.path.isEmpty()) {
        const nt::assets::ProjectFileRef file{m_job.projectId, m_job.path, m_job.directoryId};
        const auto lookupInScope = [&](const QString& parentId, bool requireWorkspacePath) -> QString {
            QString cursor;
            QSet<QString> seen;
            for (int page = 0; page < kMaxLookupPages && asset.isEmpty(); ++page) {
                if (isInterruptionRequested()) { return {}; }
                QJsonObject input{{"project_id", m_job.projectId}, {"page_size", 200}};
                if (!parentId.isEmpty()) { input.insert("parent_id", parentId); }
                if (!cursor.isEmpty()) { input.insert("cursor", cursor); }
                QJsonObject data;
                if (m_rows) {
                    nodetool::rows::ListOptions opts;
                    opts.rawQueryJson = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString();
                    const auto response =
                        m_rows->listPage(nodetool::rows::Kind::Asset, std::move(opts), nodetool::Priority::Interactive)
                            .wait(stop.token());
                    if (!response) {
                        return QStringLiteral("Could not find \"%1\" in the project: %2")
                            .arg(m_job.name, QString::fromStdString(response.error().message));
                    }
                    const auto view = response.value().body.view();
                    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
                    const auto parsed = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char*>(view.data()),
                                                                           static_cast<qsizetype>(view.size())));
                    data = parsed.object();
                    if (!data.contains(u"next") && !response.value().nextCursor.empty()) {
                        data.insert(u"next", QString::fromStdString(response.value().nextCursor));
                    }
                } else if (client) {
                    const auto response = client->query(QStringLiteral("assets.list"), input, stop.token());
                    if (!response.ok()) {
                        return QStringLiteral("Could not find \"%1\" in the project: %2").arg(m_job.name, response.describe());
                    }
                    data = response.data.toObject();
                } else {
                    return QStringLiteral("Could not find \"%1\" in the project: no asset host available.").arg(m_job.name);
                }
                const auto rows = data.value("assets").toArray();
                if (requireWorkspacePath) {
                    QJsonArray withPath;
                    for (const auto& row : rows) {
                        if (!row.toObject().value("workspace_path").toString().isEmpty()) { withPath.append(row); }
                    }
                    asset = nt::assets::projectFileAsset(withPath, file);
                } else {
                    asset = nt::assets::projectFileAsset(rows, file);
                }
                cursor = data.value("next").toString();
                if (cursor.isEmpty() || seen.contains(cursor)) { break; }
                seen.insert(cursor);
            }
            return {};
        };
        const QString firstError = lookupInScope(m_job.directoryId, false);
        if (!firstError.isEmpty()) {
            error = firstError;
            return;
        }
        if (isInterruptionRequested()) { return; }
        if (asset.isEmpty() && !m_job.directoryId.isEmpty()) {
            // Fall back to a project-wide workspace_path scan in case the asset sits under a
            // legacy parent_id or the server does not index this project by directory ID.
            const QString secondError = lookupInScope({}, true);
            if (!secondError.isEmpty() && local.isEmpty()) {
                error = secondError;
                return;
            }
        }
        if (isInterruptionRequested()) { return; }
        if (asset.isEmpty() && !local.isEmpty() && QFileInfo(local).isReadable()) {
            // Files dropped straight from a project folder on disk may not have an asset row
            // in the database yet; import the local file into the project automatically.
            if (!assets) {
                error = QStringLiteral("Could not import \"%1\": no asset host available.").arg(m_job.name);
                return;
            }
            QJsonObject fields;
            if (!m_job.projectId.isEmpty()) { fields.insert("project_id", m_job.projectId); }
            if (!m_job.directoryId.isEmpty() && !m_job.directoryId.endsWith(u':')) {
                fields.insert("parent_id", m_job.directoryId);
            }
            const auto imported = nt::assets::importFile(*assets, local, fields, stop.token());
            if (!imported.ok()) {
                error = QStringLiteral("Could not import \"%1\": %2").arg(m_job.name, imported.error);
                return;
            }
            asset = imported.asset;
        }
        if (asset.isEmpty()) {
            error = QStringLiteral("\"%1\" has no library asset yet, so it cannot become a clip. "
                                   "Refresh the Files panel and drop it again.").arg(m_job.name);
            return;
        }
    } else {
        if (local.isEmpty() || !QFileInfo(local).isReadable()) {
            error = QStringLiteral("Cannot read \"%1\".").arg(m_job.name);
            return;
        }
        if (!assets) {
            error = QStringLiteral("Could not import \"%1\": no asset host available.").arg(m_job.name);
            return;
        }
        QJsonObject fields;
        if (!m_job.importProject.isEmpty()) { fields.insert("project_id", m_job.importProject); }
        const auto imported = nt::assets::importFile(*assets, local, fields, stop.token());
        if (!imported.ok()) {
            error = QStringLiteral("Could not import \"%1\": %2").arg(m_job.name, imported.error);
            return;
        }
        asset = imported.asset;
    }
    if (isInterruptionRequested()) { return; }
    // A server that cannot name the file's type (an .mts as octet-stream) still gives a clip.
    if (nt::assets::assetMediaType(asset).isEmpty()) { asset.insert("content_type", m_job.contentType); }
    if (asset.value("name").toString().isEmpty()) { asset.insert("name", m_job.name); }
    if (!local.isEmpty()) {
        asset = nt::assets::withProbedFileDuration(std::move(asset), local);
    } else if (m_media) {
        asset = nt::assets::withProbedMediaDuration(*m_media, std::move(asset), stop.token());
    }
}

TimelineFileDrop::TimelineFileDrop(QObject* parent) : QObject(parent) {}

TimelineFileDrop::~TimelineFileDrop() { stopWorker(); }

void TimelineFileDrop::stopWorker() {
    ++m_generation;
    if (auto* worker = m_worker.data()) {
        disconnect(worker, nullptr, this, nullptr);
        worker->requestInterruption();
        if (!worker->wait(1000)) {
            // An upload or probe may still be finishing. Never delete a running child thread.
            worker->setParent(nullptr);
            connect(worker, &QThread::finished, worker, &QObject::deleteLater);
            if (worker->isFinished()) { worker->deleteLater(); }
        }
        m_worker.clear();
    }
}

void TimelineFileDrop::setFolder(ProjectFolderState* folder) {
    if (folder == m_folder) { return; }
    m_folder = folder;
    emit folderChanged();
}

void TimelineFileDrop::setServerForTest(const QUrl& server, const QString& token) {
    m_testServer = server;
    m_testToken = token;
}

void TimelineFileDrop::clearError() { setError({}); }

void TimelineFileDrop::setError(const QString& error) {
    if (m_error == error) { return; }
    m_error = error;
    emit stateChanged();
}

QVariantMap TimelineFileStandIn::asset() const {
    return {{"id", contentType.isEmpty() ? QString() : QStringLiteral("pending-file")},
            {"name", name},
            {"kind", kind},
            {"content_type", contentType},
            {"count", count}};
}

TimelineFileStandIn TimelineFileDrop::describe(const QString& dragText, const QList<QUrl>& urls) const {
    TimelineFileStandIn file;
    file.present = true;
    if (const auto dragged = nt::assets::parseProjectFileDrag(dragText)) {
        file.name = dragged->name();
        file.count = 1;
    } else {
        file.count = static_cast<int>(urls.size());
        if (file.count == 1 && urls.front().isLocalFile()) { file.name = QFileInfo(urls.front().toLocalFile()).fileName(); }
    }
    file.kind = nt::assets::fileMediaKind(file.name);
    file.contentType = nt::assets::fileContentType(file.name);
    return file;
}

TimelineFileStandIn TimelineFileDrop::describe(const QStringList& keys, const QString& dragText,
                                               const QList<QUrl>& urls) const {
    return keys.contains(QLatin1StringView(AssetMime)) ? TimelineFileStandIn{} : describe(dragText, urls);
}

bool TimelineFileDrop::canDrop(QObject* object, const TimelineFileStandIn& file, const QString& trackId) const {
    const auto* browser = qobject_cast<AssetBrowser*>(object);
    return browser && file.present && browser->canDrop(file.asset(), trackId);
}

bool TimelineFileDrop::place(QObject* object, const QString& dragText, const QList<QUrl>& urls,
                             const QString& trackId, double startMs, const QString& mode, double snapMs) {
    auto* browser = qobject_cast<AssetBrowser*>(object);
    if (!browser || !browser->timeline()) {
        setError(QStringLiteral("Open a timeline before you drop files on it."));
        return false;
    }
    if (busy()) {
        setError(QStringLiteral("Wait for the last file to reach the timeline, then drop again."));
        return false;
    }
    const auto standIn = describe(dragText, urls);
    const auto& name = standIn.name;
    const auto& kind = standIn.kind;
    if (standIn.count != 1 || name.isEmpty()) {
        setError(QStringLiteral("Drop one file at a time onto a track."));
        return false;
    }
    if (kind.isEmpty()) {
        setError(QStringLiteral("Cannot add \"%1\": a track takes video, image and audio files.").arg(name));
        return false;
    }
    if (!browser->canDrop(standIn.asset(), trackId)) {
        setError((kind == u"audio" ? QStringLiteral("Drop \"%1\" on an unlocked audio track, or below the last track.")
                                   : QStringLiteral("Drop \"%1\" on an unlocked video or overlay track, or below the last track."))
                     .arg(name));
        return false;
    }

    Job job;
    job.name = name;
    job.contentType = standIn.contentType;
    const auto live = remoteProjectTarget();
    if (const auto file = nt::assets::parseProjectFileDrag(dragText)) {
        job.projectId = file->projectId;
        job.path = file->path;
        job.directoryId = file->directoryId;
        if (m_folder && !m_folder->folderPath().isEmpty()) {
            const auto candidate = fileInFolder(m_folder->folderPath(), file->path);
            if (!candidate.isEmpty() && QFileInfo(candidate).isFile()) { job.localPath = candidate; }
        }
        if (job.localPath.isEmpty() && urls.size() == 1 && urls.front().isLocalFile()) {
            job.localPath = urls.front().toLocalFile();
        }
        if (m_folder && m_folder->configured() && m_folder->serverUrl().isValid() && !m_folder->serverUrl().isEmpty()) {
            job.server = m_folder->serverUrl();
            job.token = m_folder->serverToken();
        }
    } else {
        job.localPath = urls.front().toLocalFile();
        job.importProject = browser->timeline()->timeline().document().projectIdOr();
    }
    if (job.server.isEmpty() && live) {
        job.server = live->server;
        job.token = live->token;
    }
    if (!m_testServer.isEmpty()) {
        job.server = m_testServer;
        job.token = m_testToken;
    }
    std::shared_ptr<nodetool::rows::Rows> rows;
    std::shared_ptr<nodetool::app::Assets> assets;
    std::shared_ptr<nodetool::MediaStore> media;
    if (m_testServer.isEmpty()) {
        auto host = nt::server::timelineHost(qmlEngine(this));
        if (!host) { host = nt::server::activeTimelineHost(); }
        if (host) {
            nt::server::SaveTarget target;
            target.server = job.server;
            target.token = job.token;
            target.expectedInstance = expectedInstanceFor(job.server);
            if (host->isLocal() || job.server.isEmpty() || nt::server::matchesTarget(*host, target)) {
                rows = host->rows();
                assets = host->assets();
                if (job.localPath.isEmpty()) { media = host->media(); }
            }
        }
    }
    const bool hasAssets = assets && assets->supports(nodetool::app::AssetWrite::Import);
    if (!hasAssets && (job.server.isEmpty() || !job.server.isValid())) {
        setError(QStringLiteral("Cannot add \"%1\": open a project or connect to a NodeTool server.").arg(name));
        return false;
    }
    job.expectedInstance = expectedInstanceFor(job.server);

    m_error.clear();
    const quint64 generation = ++m_generation;
    auto* worker = new Worker(std::move(job), std::move(media), std::move(rows), std::move(assets), this);  // NOLINT(cppcoreguidelines-owning-memory): parented to this
    m_worker = worker;
    const QPointer<AssetBrowser> target(browser);
    const QPointer<TimelineModel> model(browser->timeline());
    connect(worker, &QThread::finished, this,
            [this, guard = QPointer<Worker>(worker), generation, target, model, trackId, startMs, mode, snapMs, name] {
                if (!guard) { return; }
                const auto asset = guard->asset;
                const auto error = guard->error;
                m_worker.clear();
                guard->deleteLater();
                if (generation != m_generation) {
                    emit stateChanged();
                    return;
                }
                if (!error.isEmpty() || asset.isEmpty()) {
                    m_error = error.isEmpty() ? QStringLiteral("Could not add \"%1\".").arg(name) : error;
                    emit stateChanged();
                    return;
                }
                // The editor closed or opened another timeline while the file was found.
                if (!target || !model || target->timeline() != model) {
                    emit stateChanged();
                    return;
                }
                if (!target->drop(asset.toVariantMap(), trackId, startMs, mode, snapMs)) {
                    m_error = target->error().isEmpty() ? QStringLiteral("Could not add \"%1\" to this track.").arg(name)
                                                        : target->error();
                    emit stateChanged();
                    return;
                }
                emit stateChanged();
                emit placed(name);
            });
    emit stateChanged();
    worker->start();
    return true;
}

bool TimelineFileDrop::resolveFile(const QString& targetId, const QString& dragText, const QList<QUrl>& urls,
                                   const QString& fallbackProjectId) {
    if (busy()) {
        setError(QStringLiteral("Wait for the last file to finish before dropping another."));
        return false;
    }
    const auto standIn = describe(dragText, urls);
    const auto& name = standIn.name;
    const auto& kind = standIn.kind;
    if (standIn.count != 1 || name.isEmpty()) {
        setError(QStringLiteral("Drop one image or video file at a time."));
        return false;
    }
    if (kind != u"image" && kind != u"video") {
        setError(QStringLiteral("Cannot assign \"%1\": a storyboard shot takes image or video files.").arg(name));
        return false;
    }

    Job job;
    job.name = name;
    job.contentType = standIn.contentType;
    const auto live = remoteProjectTarget();
    if (const auto file = nt::assets::parseProjectFileDrag(dragText)) {
        job.projectId = file->projectId;
        job.path = file->path;
        job.directoryId = file->directoryId;
        if (m_folder && !m_folder->folderPath().isEmpty()) {
            const auto candidate = fileInFolder(m_folder->folderPath(), file->path);
            if (!candidate.isEmpty() && QFileInfo(candidate).isFile()) { job.localPath = candidate; }
        }
        if (job.localPath.isEmpty() && urls.size() == 1 && urls.front().isLocalFile()) {
            job.localPath = urls.front().toLocalFile();
        }
        if (m_folder && m_folder->configured() && m_folder->serverUrl().isValid() && !m_folder->serverUrl().isEmpty()) {
            job.server = m_folder->serverUrl();
            job.token = m_folder->serverToken();
        }
    } else {
        job.localPath = urls.front().toLocalFile();
        job.importProject = !fallbackProjectId.isEmpty() ? fallbackProjectId
                            : (m_folder ? m_folder->projectId() : QString{});
    }
    if (job.server.isEmpty() && live) {
        job.server = live->server;
        job.token = live->token;
    }
    if (!m_testServer.isEmpty()) {
        job.server = m_testServer;
        job.token = m_testToken;
    }
    std::shared_ptr<nodetool::rows::Rows> rows;
    std::shared_ptr<nodetool::app::Assets> assets;
    if (m_testServer.isEmpty()) {
        auto host = nt::server::timelineHost(qmlEngine(this));
        if (!host) { host = nt::server::activeTimelineHost(); }
        if (host) {
            nt::server::SaveTarget target;
            target.server = job.server;
            target.token = job.token;
            target.expectedInstance = expectedInstanceFor(job.server);
            if (host->isLocal() || job.server.isEmpty() || nt::server::matchesTarget(*host, target)) {
                rows = host->rows();
                assets = host->assets();
            }
        }
    }
    const bool hasAssets = assets && assets->supports(nodetool::app::AssetWrite::Import);
    if (!hasAssets && (job.server.isEmpty() || !job.server.isValid())) {
        setError(QStringLiteral("Cannot assign \"%1\": open a project or connect to a NodeTool server to drop files onto shots.").arg(name));
        return false;
    }
    job.expectedInstance = expectedInstanceFor(job.server);

    m_error.clear();
    const quint64 generation = ++m_generation;
    auto* worker = new Worker(std::move(job), nullptr, std::move(rows), std::move(assets), this);  // NOLINT(cppcoreguidelines-owning-memory): parented to this
    m_worker = worker;
    connect(worker, &QThread::finished, this,
            [this, guard = QPointer<Worker>(worker), generation, targetId, kind, name] {
                if (!guard) { return; }
                const auto asset = guard->asset;
                const auto error = guard->error;
                m_worker.clear();
                guard->deleteLater();
                if (generation != m_generation) {
                    emit stateChanged();
                    return;
                }
                const auto assetId = asset.value("id").toString();
                if (!error.isEmpty() || assetId.isEmpty()) {
                    m_error = error.isEmpty() ? QStringLiteral("Could not assign \"%1\".").arg(name) : error;
                    emit stateChanged();
                    return;
                }
                const auto uri = !asset.value("get_url").toString().isEmpty()
                                     ? asset.value("get_url").toString()
                                     : QStringLiteral("asset://") + assetId;
                emit stateChanged();
                emit resolved(targetId, kind, assetId, uri);
            });
    emit stateChanged();
    worker->start();
    return true;
}
