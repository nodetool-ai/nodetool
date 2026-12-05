#include "model/DocumentAuxiliaryModels.h"

#include <QHash>
#include <algorithm>
#include <utility>

namespace nt::document_editor {

namespace {

QString shortBlockLabel(const QString &text) {
    const QString firstLine = text.section(QLatin1Char('\n'), 0, 0).trimmed();
    if (firstLine.isEmpty()) {
        return QStringLiteral("Block");
    }
    if (firstLine.size() > 60) {
        return firstLine.left(60) + QStringLiteral("...");
    }
    return firstLine;
}

QString blockChangeKindString(BlockChangeKind kind) {
    switch (kind) {
    case BlockChangeKind::Modified:
        return QStringLiteral("modified");
    case BlockChangeKind::Inserted:
        return QStringLiteral("inserted");
    case BlockChangeKind::Deleted:
        return QStringLiteral("deleted");
    }
    return QStringLiteral("modified");
}

QString blockChangeSummaryString(BlockChangeKind kind) {
    switch (kind) {
    case BlockChangeKind::Modified:
        return QStringLiteral("Modified");
    case BlockChangeKind::Inserted:
        return QStringLiteral("Inserted");
    case BlockChangeKind::Deleted:
        return QStringLiteral("Deleted");
    }
    return QStringLiteral("Modified");
}

}  // namespace

// ---------------------------------------------------------------------------
// DocumentChangesModel
// ---------------------------------------------------------------------------

DocumentChangesModel::DocumentChangesModel(QObject *parent) : QAbstractListModel(parent) {}

int DocumentChangesModel::rowCount(const QModelIndex &parent) const {
    if (parent.isValid()) {
        return 0;
    }
    return static_cast<int>(m_rows.size());
}

QVariant DocumentChangesModel::data(const QModelIndex &index, int role) const {
    if (!index.isValid() || index.row() < 0 ||
        index.row() >= static_cast<int>(m_rows.size())) {
        return {};
    }
    const ChangeRow &row = m_rows[static_cast<std::size_t>(index.row())];
    switch (role) {
    case BlockIdRole:
        return row.blockId;
    case KindRole:
        return row.kind;
    case LabelRole:
        return row.label;
    case SummaryRole:
        return row.summary;
    case BeforeTextRole:
        return row.beforeText;
    case AfterTextRole:
        return row.afterText;
    case AfterBlockIdRole:
        return row.afterBlockId;
    default:
        return {};
    }
}

QHash<int, QByteArray> DocumentChangesModel::roleNames() const {
    static const QHash<int, QByteArray> kRoles = {
        {BlockIdRole, "blockId"},
        {KindRole, "kind"},
        {LabelRole, "label"},
        {SummaryRole, "summary"},
        {BeforeTextRole, "beforeText"},
        {AfterTextRole, "afterText"},
        {AfterBlockIdRole, "afterBlockId"},
    };
    return kRoles;
}

void DocumentChangesModel::setChanges(
    const QVector<BlockChange> &changes,
    const MarkdownBlockDocument &currentDocument) {
    const int prevCount = count();
    QHash<QString, QString> currentTextById;
    currentTextById.reserve(currentDocument.blocks.size());
    for (const auto &block : currentDocument.blocks) {
        currentTextById.insert(block.id, block.text);
    }

    beginResetModel();
    m_rawChanges = changes;
    m_rows.clear();
    m_rows.reserve(static_cast<std::size_t>(changes.size()));
    for (const BlockChange &c : changes) {
        ChangeRow row;
        row.blockId = c.blockId;
        row.kind = blockChangeKindString(c.kind);
        row.summary = blockChangeSummaryString(c.kind);
        if (c.kind == BlockChangeKind::Modified) {
            row.beforeText = c.previousText;
            row.afterText = currentTextById.value(c.blockId);
            row.label = shortBlockLabel(!row.afterText.isEmpty() ? row.afterText : row.beforeText);
        } else if (c.kind == BlockChangeKind::Inserted) {
            row.afterText = currentTextById.value(c.blockId);
            row.label = shortBlockLabel(row.afterText);
        } else {
            row.beforeText = c.previousBlock.has_value() ? c.previousBlock->text : QString();
            row.afterBlockId = c.afterId.value_or(QString());
            row.label = shortBlockLabel(row.beforeText);
        }
        m_rows.push_back(std::move(row));
    }
    endResetModel();

    if (count() != prevCount) {
        emit countChanged();
    }
}

void DocumentChangesModel::clear() {
    if (m_rows.empty()) {
        return;
    }
    beginRemoveRows(QModelIndex(), 0, static_cast<int>(m_rows.size()) - 1);
    m_rawChanges.clear();
    m_rows.clear();
    endRemoveRows();
    emit countChanged();
}

std::optional<BlockChange> DocumentChangesModel::changeForBlock(const QString &blockId) const {
    for (const BlockChange &c : m_rawChanges) {
        if (c.blockId == blockId) {
            return c;
        }
    }
    return std::nullopt;
}

QString DocumentChangesModel::changeKindForBlock(const QString &blockId) const {
    for (const ChangeRow &row : m_rows) {
        if (row.blockId == blockId) {
            return row.kind;
        }
    }
    return {};
}

// ---------------------------------------------------------------------------
// DocumentDiffLineModel
// ---------------------------------------------------------------------------

DocumentDiffLineModel::DocumentDiffLineModel(QObject *parent) : QAbstractListModel(parent) {}

int DocumentDiffLineModel::rowCount(const QModelIndex &parent) const {
    if (parent.isValid()) {
        return 0;
    }
    return static_cast<int>(m_lines.size());
}

QVariant DocumentDiffLineModel::data(const QModelIndex &index, int role) const {
    if (!index.isValid() || index.row() < 0 ||
        index.row() >= static_cast<int>(m_lines.size())) {
        return {};
    }
    const Row &row = m_lines[static_cast<std::size_t>(index.row())];
    switch (role) {
    case KindRole:
        return row.kind;
    case TextRole:
        return row.text;
    default:
        return {};
    }
}

QHash<int, QByteArray> DocumentDiffLineModel::roleNames() const {
    static const QHash<int, QByteArray> kRoles = {
        {KindRole, "kind"},
        {TextRole, "text"},
    };
    return kRoles;
}

void DocumentDiffLineModel::setDiffLines(const QVector<DiffLine> &lines) {
    const int prevCount = count();
    const int prevAdded = m_addedCount;
    const int prevRemoved = m_removedCount;

    beginResetModel();
    m_lines.clear();
    m_lines.reserve(static_cast<std::size_t>(lines.size()));
    m_addedCount = 0;
    m_removedCount = 0;
    for (const DiffLine &line : lines) {
        QString kind;
        switch (line.kind) {
        case DiffLineKind::Unchanged:
            kind = QStringLiteral("same");
            break;
        case DiffLineKind::Added:
            kind = QStringLiteral("add");
            ++m_addedCount;
            break;
        case DiffLineKind::Removed:
            kind = QStringLiteral("remove");
            ++m_removedCount;
            break;
        }
        m_lines.push_back(Row{kind, line.text});
    }
    endResetModel();

    if (count() != prevCount) {
        emit countChanged();
    }
    if (m_addedCount != prevAdded || m_removedCount != prevRemoved) {
        emit statsChanged();
    }
}

void DocumentDiffLineModel::clear() {
    setDiffLines({});
}

// ---------------------------------------------------------------------------
// DocumentConflictModel
// ---------------------------------------------------------------------------

DocumentConflictModel::DocumentConflictModel(QObject *parent) : QAbstractListModel(parent) {}

int DocumentConflictModel::rowCount(const QModelIndex &parent) const {
    if (parent.isValid()) {
        return 0;
    }
    return static_cast<int>(m_conflicts.size());
}

QVariant DocumentConflictModel::data(const QModelIndex &index, int role) const {
    if (!index.isValid() || index.row() < 0 ||
        index.row() >= static_cast<int>(m_conflicts.size())) {
        return {};
    }
    const MarkdownBlockConflict &c = m_conflicts[static_cast<std::size_t>(index.row())];
    switch (role) {
    case BlockIdRole:
        return c.blockId;
    case ReasonRole:
        return markdownBlockConflictReasonToString(c.reason);
    case DraftTextRole:
        return c.local.value_or(QString());
    case IncomingTextRole:
        return c.external.value_or(QString());
    default:
        return {};
    }
}

QHash<int, QByteArray> DocumentConflictModel::roleNames() const {
    static const QHash<int, QByteArray> kRoles = {
        {BlockIdRole, "blockId"},
        {ReasonRole, "reason"},
        {DraftTextRole, "draftText"},
        {IncomingTextRole, "incomingText"},
    };
    return kRoles;
}

void DocumentConflictModel::setConflicts(const QVector<MarkdownBlockConflict> &conflicts) {
    const int prevCount = count();
    beginResetModel();
    m_conflicts.assign(conflicts.begin(), conflicts.end());
    endResetModel();
    if (count() != prevCount) {
        emit countChanged();
    }
}

void DocumentConflictModel::mergeConflicts(const QVector<MarkdownBlockConflict> &incoming) {
    const int prevCount = count();
    for (const auto &item : incoming) {
        int existingIdx = -1;
        for (int i = 0; i < static_cast<int>(m_conflicts.size()); ++i) {
            if (m_conflicts[static_cast<std::size_t>(i)].blockId == item.blockId) {
                existingIdx = i;
                break;
            }
        }
        if (existingIdx >= 0) {
            m_conflicts[static_cast<std::size_t>(existingIdx)] = item;
            const QModelIndex idx = index(existingIdx);
            emit dataChanged(idx, idx, {ReasonRole, DraftTextRole, IncomingTextRole});
        } else {
            const int row = static_cast<int>(m_conflicts.size());
            beginInsertRows(QModelIndex(), row, row);
            m_conflicts.push_back(item);
            endInsertRows();
        }
    }
    if (count() != prevCount) {
        emit countChanged();
    }
}

bool DocumentConflictModel::removeConflict(const QString &blockId) {
    for (int i = 0; i < static_cast<int>(m_conflicts.size()); ++i) {
        if (m_conflicts[static_cast<std::size_t>(i)].blockId == blockId) {
            beginRemoveRows(QModelIndex(), i, i);
            m_conflicts.erase(m_conflicts.begin() + i);
            endRemoveRows();
            emit countChanged();
            return true;
        }
    }
    return false;
}

void DocumentConflictModel::clear() {
    if (m_conflicts.empty()) {
        return;
    }
    beginRemoveRows(QModelIndex(), 0, static_cast<int>(m_conflicts.size()) - 1);
    m_conflicts.clear();
    endRemoveRows();
    emit countChanged();
}

std::optional<MarkdownBlockConflict> DocumentConflictModel::findConflict(
    const QString &blockId) const {
    for (const auto &c : m_conflicts) {
        if (c.blockId == blockId) {
            return c;
        }
    }
    return std::nullopt;
}

void DocumentConflictModel::acceptIncoming(const QString &blockId) {
    emit acceptIncomingRequested(blockId);
}

void DocumentConflictModel::keepDraft(const QString &blockId) {
    emit keepDraftRequested(blockId);
}

// ---------------------------------------------------------------------------
// DocumentSnapshotListModel
// ---------------------------------------------------------------------------

DocumentSnapshotListModel::DocumentSnapshotListModel(QObject *parent) : QAbstractListModel(parent) {}

int DocumentSnapshotListModel::rowCount(const QModelIndex &parent) const {
    if (parent.isValid()) {
        return 0;
    }
    return static_cast<int>(m_entries.size());
}

QVariant DocumentSnapshotListModel::data(const QModelIndex &index, int role) const {
    if (!index.isValid() || index.row() < 0 ||
        index.row() >= static_cast<int>(m_entries.size())) {
        return {};
    }
    const DocumentSnapshotEntry &entry = m_entries[static_cast<std::size_t>(index.row())];
    switch (role) {
    case VersionRole:
        return entry.version;
    case NameRole:
        return entry.name;
    case SaveTypeRole:
        return entry.saveType;
    case CreatedAtRole:
        return entry.createdAt;
    case SelectedRole:
        return entry.version == m_selectedVersion;
    case ContentRole:
        return entry.content;
    default:
        return {};
    }
}

QHash<int, QByteArray> DocumentSnapshotListModel::roleNames() const {
    static const QHash<int, QByteArray> kRoles = {
        {VersionRole, "version"},
        {NameRole, "name"},
        {SaveTypeRole, "saveType"},
        {CreatedAtRole, "createdAt"},
        {SelectedRole, "selected"},
        {ContentRole, "content"},
    };
    return kRoles;
}

QString DocumentSnapshotListModel::selectedContent() const {
    return contentForVersion(m_selectedVersion);
}

void DocumentSnapshotListModel::setSnapshots(const std::vector<DocumentSnapshotEntry> &entries) {
    const int prevCount = count();
    const QString prevContent = selectedContent();

    beginResetModel();
    m_entries = entries;
    endResetModel();

    if (count() != prevCount) {
        emit countChanged();
    }
    if (selectedContent() != prevContent) {
        emit selectedContentChanged();
    }
}

void DocumentSnapshotListModel::upsertSnapshot(const DocumentSnapshotEntry &entry) {
    for (int i = 0; i < static_cast<int>(m_entries.size()); ++i) {
        if (m_entries[static_cast<std::size_t>(i)].version == entry.version) {
            const bool contentChanged =
                m_entries[static_cast<std::size_t>(i)].content != entry.content;
            m_entries[static_cast<std::size_t>(i)] = entry;
            const QModelIndex idx = index(i);
            emit dataChanged(idx, idx, {NameRole, SaveTypeRole, CreatedAtRole, ContentRole});
            if (contentChanged && entry.version == m_selectedVersion) {
                emit selectedContentChanged();
            }
            return;
        }
    }
    const int row = static_cast<int>(m_entries.size());
    beginInsertRows(QModelIndex(), row, row);
    m_entries.push_back(entry);
    endInsertRows();
    emit countChanged();
    if (entry.version == m_selectedVersion) {
        emit selectedContentChanged();
    }
}

void DocumentSnapshotListModel::removeSnapshot(int version) {
    for (int i = 0; i < static_cast<int>(m_entries.size()); ++i) {
        if (m_entries[static_cast<std::size_t>(i)].version == version) {
            beginRemoveRows(QModelIndex(), i, i);
            m_entries.erase(m_entries.begin() + i);
            endRemoveRows();
            emit countChanged();
            if (m_selectedVersion == version) {
                m_selectedVersion = -1;
                emit selectedVersionChanged();
                emit selectedContentChanged();
            }
            return;
        }
    }
}

void DocumentSnapshotListModel::renameSnapshot(int version, const QString &name) {
    for (int i = 0; i < static_cast<int>(m_entries.size()); ++i) {
        if (m_entries[static_cast<std::size_t>(i)].version == version) {
            if (m_entries[static_cast<std::size_t>(i)].name == name) {
                return;
            }
            m_entries[static_cast<std::size_t>(i)].name = name;
            const QModelIndex idx = index(i);
            emit dataChanged(idx, idx, {NameRole});
            return;
        }
    }
}

void DocumentSnapshotListModel::setSelectedVersion(int version) {
    if (m_selectedVersion == version) {
        return;
    }
    const int prevVersion = m_selectedVersion;
    const QString prevContent = selectedContent();
    m_selectedVersion = version;
    for (int i = 0; i < static_cast<int>(m_entries.size()); ++i) {
        const int v = m_entries[static_cast<std::size_t>(i)].version;
        if (v == prevVersion || v == m_selectedVersion) {
            const QModelIndex idx = index(i);
            emit dataChanged(idx, idx, {SelectedRole});
        }
    }
    emit selectedVersionChanged();
    if (selectedContent() != prevContent) {
        emit selectedContentChanged();
    }
}

void DocumentSnapshotListModel::setSnapshotContent(int version, const QString &content) {
    for (int i = 0; i < static_cast<int>(m_entries.size()); ++i) {
        if (m_entries[static_cast<std::size_t>(i)].version == version) {
            if (m_entries[static_cast<std::size_t>(i)].content == content) {
                return;
            }
            m_entries[static_cast<std::size_t>(i)].content = content;
            const QModelIndex idx = index(i);
            emit dataChanged(idx, idx, {ContentRole});
            if (version == m_selectedVersion) {
                emit selectedContentChanged();
            }
            return;
        }
    }
}

void DocumentSnapshotListModel::clear() {
    const bool hadSelection = m_selectedVersion != -1;
    const bool hadContent = !selectedContent().isEmpty();
    if (!m_entries.empty()) {
        beginRemoveRows(QModelIndex(), 0, static_cast<int>(m_entries.size()) - 1);
        m_entries.clear();
        endRemoveRows();
        emit countChanged();
    }
    m_selectedVersion = -1;
    if (hadSelection) {
        emit selectedVersionChanged();
    }
    if (hadContent) {
        emit selectedContentChanged();
    }
}

QString DocumentSnapshotListModel::contentForVersion(int version) const {
    for (const auto &entry : m_entries) {
        if (entry.version == version) {
            return entry.content;
        }
    }
    return {};
}

}  // namespace nt::document_editor
