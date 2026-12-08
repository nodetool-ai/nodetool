#include "server/projectfolder/ProjectFolderState.h"

#include "server/BundledServer.h"
#include "server/ServerSource.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <nodetool/app_host/app_host.h>
#include <nodetool/daemon/client.h>
#include <nodetool/session/session.h>

#include <QDebug>
#include <QDesktopServices>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QRegularExpression>

#include <functional>
#include <stop_token>

namespace {
constexpr qint64 MaxProjectMetadataBytes = qint64{64} * 1024;

QString textOf(const std::string& text) { return QString::fromStdString(text); }

// One daemon call for the Local group: the method, its params as JSON, and
// the reply's payload. The client is held weakly, so the host's shutdown is
// never delayed by the group. A stop of the returned Op cancels the call.
nodetool::files::DaemonCall daemonCall(std::weak_ptr<nodetool::daemon::Client> weak) {
    return [weak = std::move(weak)](std::string method, std::string params) -> nodetool::Op<nodetool::Bytes> {
        nodetool::Completion<nodetool::Bytes> out;
        auto result = out.operation();
        const auto client = weak.lock();
        auto json = nlohmann::json::parse(params, nullptr, false);
        if (!client || !json.is_object()) {
            out.complete(nodetool::Error{nodetool::Errc::Offline, "the NodeTool daemon is not connected", {}});
            return result;
        }
        using Callback = std::stop_callback<std::function<void()>>;
        // Shared by the reply and the stop callback, which end in either order.
        auto holder = std::make_shared<std::unique_ptr<Callback>>();
        auto inner = client->call(std::move(method), std::move(json)).forward(
            [out, holder](nodetool::Result<nodetool::daemon::Reply> reply) {
                if (!reply) { out.complete(reply.error()); return; }
                out.complete(std::move(reply).value().payload);
            });
        *holder = std::make_unique<Callback>(out.stopToken(), std::function<void()>([inner] {
            if (auto state = inner.lock()) state->cancel(false);
        }));
        return result;
    };
}

// The Files group of the open timeline: the server's for a timeline on a
// server, the daemon's for a Local host the daemon serves. A timeline on
// another server than the active host's gets a session of its own, as
// serverMediaHost() does for media. Null for any other timeline.
std::shared_ptr<nodetool::Files> filesFor(const std::shared_ptr<nt::server::TimelineHost>& host,
                                          const std::optional<nt::server::SaveTarget>& target) {
    if (target && target->server.isValid() && !target->server.isEmpty()) {
        if (host && !host->isLocal()
            && nt::server::hostMatchesRemoteTarget(*host, target->server, target->token, target->expectedInstance)) {
            return nodetool::files::server(host->session());
        }
        nodetool::session::SessionOptions options;
        options.baseUrl = target->server.toString().toStdString();
        options.token = target->token.toStdString();
        options.expectedInstance = target->expectedInstance.toStdString();
        auto session = nodetool::session::ServerSession::create(std::move(options));
        if (!session) {
            qWarning().noquote() << "project folder: no session for" << target->server.toString() << ":"
                                 << textOf(session.error().message);
            return nullptr;
        }
        return nodetool::files::server(std::move(session).value());
    }
    if (!host || !host->isLocal()) return nullptr;
    const auto client = host->appHost()->daemonClient();
    if (!client) return nullptr;
    return nodetool::files::local(daemonCall(client), host->userId().toStdString());
}

// Names the target a group was built for.
QString targetKey(const std::optional<nt::server::SaveTarget>& target) {
    if (!target) return {};
    return target->server.toString() + QChar(0) + target->token + QChar(0) + target->expectedInstance;
}
}  // namespace

std::optional<ProjectFolderState::LocalProject> ProjectFolderState::findEnclosingProjectFolder(const QString& filePath) {
    if (filePath.isEmpty()) { return std::nullopt; }
    const QFileInfo startInfo(filePath);
    QDir dir = startInfo.isDir() ? QDir(startInfo.absoluteFilePath()) : startInfo.absoluteDir();
    if (!dir.exists()) { return std::nullopt; }
    while (true) {
        const QFileInfo metaInfo(dir.filePath(QStringLiteral(".nodetool/project.json")));
        if (metaInfo.isFile() && metaInfo.size() <= MaxProjectMetadataBytes) {
            QFile file(metaInfo.filePath());
            if (file.open(QIODevice::ReadOnly)) {
                QJsonParseError parseError{};
                const QJsonDocument doc = QJsonDocument::fromJson(file.readAll(), &parseError);
                if (parseError.error == QJsonParseError::NoError && doc.isObject()) {
                    const QJsonObject obj = doc.object();
                    const QJsonValue version = obj.value(u"version");
                    const QString id = obj.value(u"id").toString().trimmed();
                    if (obj.value(u"format").toString() == u"nodetool.project"
                        && version.isDouble() && version.toDouble() == 1.0 && !id.isEmpty()) {
                        QString name = obj.value(u"name").toString().trimmed();
                        if (name.isEmpty()) { name = dir.dirName(); }
                        const QString canonical = QFileInfo(dir.absolutePath()).canonicalFilePath();
                        return LocalProject{id, name, canonical.isEmpty() ? dir.absolutePath() : canonical};
                    }
                }
            }
        }
        if (!dir.cdUp()) { break; }
    }
    return std::nullopt;
}

QUrl ProjectFolderState::bundledServerUrl() { return nt::server::bundledServerUrl(); }

bool ProjectFolderState::canTransfer() const {
    // A project folder has a generated id. Personal and a loose timeline have none to link.
    static const QRegularExpression fullId(QStringLiteral("^[0-9a-f]{32}$"));
    const auto bundled = bundledServerUrl();
    return m_loaded && m_target && hasFolder() && bundled.isValid() && !bundled.isEmpty()
           && m_target->server.adjusted(QUrl::StripTrailingSlash) == bundled.adjusted(QUrl::StripTrailingSlash)
           && fullId.match(m_projectId).hasMatch();
}

ProjectFolderState::ProjectFolderState(QObject* parent)
    : QObject(parent), m_target(nt::server::serverSaveTarget()), m_receiver(nodetool::qt::Receiver::create(this)) {
    syncFiles();
    // A host opened or closed after this object asks the new host again.
    if (auto* hosts = nt::server::activeHostSignals()) {
        connect(hosts, &nt::server::ActiveHostSignals::servicesChanged, this, [this] {
            if (syncFiles() && m_wanted) { refresh(); }
        });
    }
    connect(&m_lock, &nodetool::account::qt::ProjectLockState::changed, this, [this] {
        applyLock();
        emit changed();
    });
}

ProjectFolderState::~ProjectFolderState() = default;

bool ProjectFolderState::syncFiles() {
    if (m_explicitFiles) { return false; }
    const auto host = nt::server::activeTimelineHost();
    const QString key = targetKey(m_target);
    if (m_filesBuilt && host == m_filesHost.lock() && key == m_filesKey) { return false; }
    m_task = {};
    m_busy = false;
    m_filesBuilt = true;
    m_filesHost = host;
    m_filesKey = key;
    m_files = filesFor(host, m_target);
    return true;
}

void ProjectFolderState::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) { return; }
    if (m_timeline) { disconnect(m_timeline, nullptr, this, nullptr); }
    m_timeline = timeline;
    if (timeline) {
        connect(timeline, &TimelineModel::sourcePathChanged, this, &ProjectFolderState::documentChanged);
        connect(timeline, &TimelineModel::timelineIdChanged, this, &ProjectFolderState::documentChanged);
        connect(timeline, &TimelineModel::projectIdChanged, this, &ProjectFolderState::documentChanged);
    }
    emit timelineChanged();
    applyLock();
    documentChanged();
}

void ProjectFolderState::setAutosave(QObject* object) {
    auto* autosave = qobject_cast<nt::server::AutosaveController*>(object);
    if (m_autosave == autosave) { return; }
    if (m_autosave) { disconnect(m_autosave, nullptr, this, nullptr); }
    m_autosave = autosave;
    if (autosave) {
        connect(autosave, &nt::server::AutosaveController::documentFileChanged, this, [this](const QJsonObject& resource) {
            if (!documentTimeline().isEmpty() && resource.value("id").toString() == documentTimeline()) { refresh(); }
        });
    }
    emit autosaveChanged();
}

QString ProjectFolderState::documentProject() const {
    return m_timeline ? m_timeline->timeline().document().projectIdOr() : QString{};
}

QString ProjectFolderState::documentTimeline() const {
    return m_timeline ? m_timeline->timeline().document().idOr() : QString{};
}

QString ProjectFolderState::documentSourcePath() const {
    return m_timeline ? m_timeline->sourcePath() : QString{};
}

QString ProjectFolderState::documentKey() const {
    return (m_target ? m_target->server.toString() : QString{}) + QChar(0) + documentProject() + QChar(0)
           + documentTimeline() + QChar(0) + documentSourcePath();
}

void ProjectFolderState::documentChanged() {
    if (!m_explicitTarget) {
        m_target = nt::server::serverSaveTarget();
    }
    syncFiles();
    // Every edit notifies. Only a new server, project, timeline or local file refreshes.
    if (m_wanted && documentKey() != m_requestKey) { refresh(); }
}

void ProjectFolderState::applyLocalFolder() {
    m_requestKey = documentKey();
    m_error.clear();
    m_locateError.clear();
    m_restoreError.clear();
    m_workspaceId.clear();
    m_fileState.clear();
    m_filePath.clear();
    m_fileError.clear();
    if (const auto local = findEnclosingProjectFolder(documentSourcePath())) {
        m_loaded = true;
        m_localFolder = true;
        m_projectId = local->id;
        m_projectName = local->name;
        m_folderPath = local->folderPath;
        m_folderAccessible = QFileInfo(m_folderPath).isDir();
    } else {
        m_loaded = false;
        m_localFolder = false;
        m_projectId.clear();
        m_projectName.clear();
        m_folderPath.clear();
        m_folderAccessible = true;
    }
    updateLock();
    emit changed();
}

void ProjectFolderState::updateLock() {
    const bool local = !m_projectId.isEmpty() && m_folderAccessible && canReveal();
    m_lock.setTarget(local ? m_folderPath : QString(), local ? m_projectId : QString());
}

void ProjectFolderState::applyLock() {
    // Only a read-only state this object set is lifted, so a cloud
    // timeline's own read-only state is left alone.
    if (!m_timeline) { return; }
    if (m_lock.readOnly()) {
        m_timeline->setReadOnly(true);
        m_lockedTimeline = true;
    } else if (m_lockedTimeline) {
        m_timeline->setReadOnly(false);
        m_lockedTimeline = false;
    }
}

bool ProjectFolderState::canReveal() const {
    return !m_folderPath.isEmpty() && QFileInfo(m_folderPath).isDir();
}

QString ProjectFolderState::revealLabel() {
#if defined(Q_OS_MACOS)
    return QStringLiteral("Reveal in Finder");
#elif defined(Q_OS_WIN)
    return QStringLiteral("Show in File Explorer");
#else
    return QStringLiteral("Show in file manager");
#endif
}

bool ProjectFolderState::reveal() {
    return canReveal() && QDesktopServices::openUrl(QUrl::fromLocalFile(m_folderPath));
}

void ProjectFolderState::refresh() {
    m_wanted = true;
    if (!m_timeline) { return; }
    // A local timeline file in a project folder keeps that folder.
    if (!m_files || (!m_target && findEnclosingProjectFolder(documentSourcePath()))) {
        applyLocalFolder();
        return;
    }
    if (busy()) {
        m_refreshPending = true;
        return;
    }
    m_requestKey = documentKey();
    begin();
    const QString timeline = documentTimeline();
    m_task = m_files->folder(documentProject().toStdString())
                 .then(m_receiver, [self = QPointer<ProjectFolderState>(this), timeline](
                                       nodetool::Result<std::optional<nodetool::ProjectFolder>> folder) {
                     if (!self) { return; }
                     if (!folder) {
                         self->finish({Call::Refresh, {}, {}, false, false, textOf(folder.error().message)});
                         return;
                     }
                     const auto& found = folder.value();
                     if (found && !timeline.isEmpty() && self->m_files->supports("documentFile")) {
                         self->askDocumentFile(*found, timeline);
                         return;
                     }
                     self->finish({Call::Refresh, found, {}, false, false, {}});
                 });
}

void ProjectFolderState::askDocumentFile(const nodetool::ProjectFolder& project, const QString& timeline) {
    m_task = m_files->documentFile(project.projectId, "timeline", timeline.toStdString())
                 // NOLINTNEXTLINE(bugprone-exception-escape): the closure's implicit move moves a ProjectFolder of strings, which does not throw
                 .then(m_receiver, [self = QPointer<ProjectFolderState>(this), project](
                                       nodetool::Result<std::optional<nodetool::DocumentFile>> file) {
                     if (!self) { return; }
                     if (!file) {
                         self->finish({Call::Refresh, {}, {}, false, false, textOf(file.error().message)});
                         return;
                     }
                     self->finish({Call::Refresh, project, file.value(), true, false, {}});
                 });
}

void ProjectFolderState::locate(const QUrl& folder) {
    if (!m_files || !m_files->supports("relocate") || busy() || !m_loaded) { return; }
    const auto path = folder.isLocalFile() ? folder.toLocalFile() : folder.toString();
    begin();
    m_task = m_files->relocate(m_projectId.toStdString(), path.toStdString())
                 .then(m_receiver, [self = QPointer<ProjectFolderState>(this)](nodetool::Result<nodetool::ProjectFolder> answer) {
                     if (!self) { return; }
                     if (!answer) {
                         self->finish({Call::Locate, {}, {}, false, false,
                                       QStringLiteral("Could not locate the folder: %1").arg(textOf(answer.error().message))});
                         return;
                     }
                     self->finish({Call::Locate, answer.value(), {}, false, true, {}});
                 });
}

void ProjectFolderState::restoreFile() {
    if (!m_files || !m_files->supports("restoreDocumentFile") || busy() || documentTimeline().isEmpty()) { return; }
    begin();
    m_task = m_files->restoreDocumentFile("timeline", documentTimeline().toStdString())
                 .then(m_receiver, [self = QPointer<ProjectFolderState>(this)](
                                       nodetool::Result<std::optional<nodetool::DocumentFile>> answer) {
                     if (!self) { return; }
                     if (!answer) {
                         self->finish({Call::Restore, {}, {}, false, false,
                                       QStringLiteral("The file was not restored: %1").arg(textOf(answer.error().message))});
                         return;
                     }
                     // A restore answers the file only: the project stays as it is.
                     Outcome outcome{Call::Restore, nodetool::ProjectFolder{self->m_projectId.toStdString(), self->m_projectName.toStdString(),
                                                                            self->m_workspaceId.toStdString(), self->m_folderPath.toStdString(),
                                                                            self->m_folderAccessible},
                                     answer.value(), true, false, {}};
                     self->finish(outcome);
                 });
}

void ProjectFolderState::begin() {
    m_busy = true;
    emit changed();
}

void ProjectFolderState::finish(const Outcome& outcome) {
    m_busy = false;
    receive(outcome);
    if (m_refreshPending || outcome.refreshAfter) {
        m_refreshPending = false;
        refresh();
    }
    emit changed();
}

void ProjectFolderState::receive(const Outcome& outcome) {
    switch (outcome.call) {
    case Call::Refresh: m_error = outcome.error; break;
    case Call::Locate: m_locateError = outcome.error; break;
    case Call::Restore: m_restoreError = outcome.error; break;
    }
    if (!outcome.error.isEmpty()) { return; }
    m_loaded = true;
    m_localFolder = false;
    const auto project = outcome.project.value_or(nodetool::ProjectFolder{});
    m_projectId = textOf(project.projectId);
    m_projectName = textOf(project.projectName);
    m_workspaceId = textOf(project.workspaceId);
    m_folderPath = textOf(project.path);
    m_folderAccessible = project.accessible;
    if (outcome.fileAsked) {
        const auto file = outcome.file.value_or(nodetool::DocumentFile{});
        m_fileState = textOf(file.state);
        m_filePath = textOf(file.path);
        m_fileError = textOf(file.error);
    }
    updateLock();
}
