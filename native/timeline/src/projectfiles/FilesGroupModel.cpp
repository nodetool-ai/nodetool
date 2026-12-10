#include "FilesGroupModel.h"

#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMimeDatabase>
#include <QPointer>

namespace {
QString textOf(const std::string& text) { return QString::fromStdString(text); }

// An entry of workspace.listFiles, as ProjectFiles::receiveListing reads it.
QJsonObject entryJson(const nodetool::FileEntry& entry) {
    return QJsonObject{{"name", textOf(entry.name)},
                       {"path", textOf(entry.path)},
                       {"size", static_cast<double>(entry.size)},
                       {"is_dir", entry.isDir},
                       {"modified_at", textOf(entry.modifiedAt)}};
}
}  // namespace

FilesGroupModel::FilesGroupModel(QObject* parent)
    : ProjectFiles(parent), m_receiver(nodetool::qt::Receiver::create(this)) {}

FilesGroupModel::~FilesGroupModel() = default;

void FilesGroupModel::setGroup(std::shared_ptr<nodetool::Files> group, const QUrl& pictureOrigin) {
    const bool changed = group != m_group;
    if (changed) {
        m_tasks.clear();
        m_group = std::move(group);
    }
    if (pictureOrigin != m_pictureOrigin) {
        m_pictureOrigin = pictureOrigin;
        // Only the picture URLs read the origin: every request goes to the group.
        configure(pictureOrigin, {}, {});
        return;
    }
    if (changed && hasFolder()) { refresh(); }
}

// A local-only folder (`.nodetool/project.json` up the tree, no host) is read by ProjectFiles itself.
bool FilesGroupModel::connected() const { return isLocalOnly() || (m_group && m_group->supports("list")); }

bool FilesGroupModel::canChangeFiles() const {
    return !isLocalOnly() && m_group && m_group->supports("move") && m_group->supports("upload");
}

void FilesGroupModel::requestListing(quint64 ticket, const QString& path) {
    if (isLocalOnly()) {
        ProjectFiles::requestListing(ticket, path);
        return;
    }
    if (!m_group) { return; }
    const quint64 key = nextKey();
    m_tasks[key] = m_group->list(workspaceId().toStdString(), path.toStdString())
                       .then(m_receiver, [self = QPointer<FilesGroupModel>(this), key, ticket](
                                             nodetool::Result<std::vector<nodetool::FileEntry>> answer) {
                           if (!self) { return; }
                           self->answered(key);
                           if (!answer) {
                               self->receiveListing(ticket, {}, textOf(answer.error().message));
                               return;
                           }
                           QJsonArray entries;
                           for (const auto& entry : answer.value()) { entries.append(entryJson(entry)); }
                           self->receiveListing(ticket, entries, {});
                       });
}

void FilesGroupModel::requestTimeline(quint64 ticket, const QString& path) {
    if (isLocalOnly()) {
        ProjectFiles::requestTimeline(ticket, path);
        return;
    }
    if (!m_group) { return; }
    const quint64 key = nextKey();
    m_tasks[key] = m_group->readText(workspaceId().toStdString(), path.toStdString())
                       .then(m_receiver, [self = QPointer<FilesGroupModel>(this), key, ticket](nodetool::Result<std::string> answer) {
                           if (!self) { return; }
                           self->answered(key);
                           if (!answer) {
                               self->receiveTimeline(ticket, {}, textOf(answer.error().message));
                               return;
                           }
                           self->receiveTimeline(ticket, QJsonDocument::fromJson(QByteArray::fromStdString(answer.value())).object(), {});
                       });
}

void FilesGroupModel::requestMove(const QString& source, bool isDirectory, const QString& directory) {
    if (!m_group) { return; }
    const quint64 key = nextKey();
    m_tasks[key] = m_group->move(projectId().toStdString(), source.toStdString(), isDirectory, directory.toStdString())
                       .then(m_receiver, [self = QPointer<FilesGroupModel>(this), key, workspace = workspaceId()](nodetool::Result<void> answer) {
                           if (!self) { return; }
                           self->answered(key);
                           self->changeFinished(workspace, answer ? QString()
                                                                  : tr("Could not move the entry (%1).").arg(textOf(answer.error().message)));
                       });
}

void FilesGroupModel::requestUpload(const QString& localFile, const QString& directory) {
    if (!m_group) { return; }
    const QString mime = QMimeDatabase{}.mimeTypeForFile(localFile).name();
    const quint64 key = nextKey();
    m_tasks[key] = m_group->upload(projectId().toStdString(), localFile.toStdString(), mime.toStdString(), directory.toStdString())
                       .then(m_receiver, [self = QPointer<FilesGroupModel>(this), key, workspace = workspaceId(),
                                          name = QFileInfo(localFile).fileName()](nodetool::Result<void> answer) {
                           if (!self) { return; }
                           self->answered(key);
                           QString error;
                           if (!answer) {
                               const QString message = textOf(answer.error().message);
                               error = message.startsWith(QLatin1String("Could not"))
                                           ? message
                                           : tr("Could not copy %1 into the project (%2).").arg(name, message);
                           }
                           self->changeFinished(workspace, error);
                       });
}
