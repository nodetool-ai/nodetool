#pragma once
// Row-level QAbstractListModel projections for change marks, proposal line
// diffs, merge conflicts, and snapshot history.
//
// Thread affinity: UI thread only.

#include "core/DocumentChanges.h"
#include "core/MarkdownBlocks.h"

#include <QAbstractListModel>
#include <QString>
#include <QtQmlIntegration/qqmlintegration.h>
#include <optional>
#include <vector>

namespace nt::document_editor {

// ---------------------------------------------------------------------------
// DocumentChangesModel
// ---------------------------------------------------------------------------

// Exposes outside/agent block change marks (modified, inserted, deleted).
// Thread affinity: UI thread only.
class DocumentChangesModel : public QAbstractListModel {
    Q_OBJECT
    QML_NAMED_ELEMENT(DocumentChangesModel)
    QML_UNCREATABLE("Owned by DocumentController")
    Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
    enum Roles {
        BlockIdRole = Qt::UserRole + 1,
        KindRole,
        LabelRole,
        SummaryRole,
        BeforeTextRole,
        AfterTextRole,
        AfterBlockIdRole,
    };
    Q_ENUM(Roles)

    explicit DocumentChangesModel(QObject *parent = nullptr);
    ~DocumentChangesModel() override = default;

    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    int count() const noexcept { return static_cast<int>(m_rows.size()); }

    void setChanges(
        const QVector<BlockChange> &changes,
        const MarkdownBlockDocument &currentDocument);
    void clear();

    const QVector<BlockChange> &rawChanges() const noexcept { return m_rawChanges; }
    std::optional<BlockChange> changeForBlock(const QString &blockId) const;
    Q_INVOKABLE QString changeKindForBlock(const QString &blockId) const;

signals:
    void countChanged();

private:
    struct ChangeRow {
        QString blockId;
        QString kind;
        QString label;
        QString summary;
        QString beforeText;
        QString afterText;
        QString afterBlockId;
    };

    QVector<BlockChange> m_rawChanges;
    std::vector<ChangeRow> m_rows;
};

// ---------------------------------------------------------------------------
// DocumentDiffLineModel
// ---------------------------------------------------------------------------

// Exposes line-level diff rows ("same" | "add" | "remove") for DocumentProposalPanel.
// Thread affinity: UI thread only.
class DocumentDiffLineModel : public QAbstractListModel {
    Q_OBJECT
    QML_NAMED_ELEMENT(DocumentDiffLineModel)
    QML_UNCREATABLE("Owned by DocumentController")
    Q_PROPERTY(int count READ count NOTIFY countChanged)
    Q_PROPERTY(int addedCount READ addedCount NOTIFY statsChanged)
    Q_PROPERTY(int removedCount READ removedCount NOTIFY statsChanged)

public:
    enum Roles {
        KindRole = Qt::UserRole + 1,
        TextRole,
    };
    Q_ENUM(Roles)

    explicit DocumentDiffLineModel(QObject *parent = nullptr);
    ~DocumentDiffLineModel() override = default;

    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    int count() const noexcept { return static_cast<int>(m_lines.size()); }
    int addedCount() const noexcept { return m_addedCount; }
    int removedCount() const noexcept { return m_removedCount; }

    void setDiffLines(const QVector<DiffLine> &lines);
    void clear();

signals:
    void countChanged();
    void statsChanged();

private:
    struct Row {
        QString kind;
        QString text;
    };

    std::vector<Row> m_lines;
    int m_addedCount = 0;
    int m_removedCount = 0;
};

// ---------------------------------------------------------------------------
// DocumentConflictModel
// ---------------------------------------------------------------------------

// Exposes per-block 3-way merge conflicts for the conflict banner.
// Thread affinity: UI thread only.
class DocumentConflictModel : public QAbstractListModel {
    Q_OBJECT
    QML_NAMED_ELEMENT(DocumentConflictModel)
    QML_UNCREATABLE("Owned by DocumentController")
    Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
    enum Roles {
        BlockIdRole = Qt::UserRole + 1,
        ReasonRole,
        DraftTextRole,
        IncomingTextRole,
    };
    Q_ENUM(Roles)

    explicit DocumentConflictModel(QObject *parent = nullptr);
    ~DocumentConflictModel() override = default;

    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    int count() const noexcept { return static_cast<int>(m_conflicts.size()); }

    void setConflicts(const QVector<MarkdownBlockConflict> &conflicts);
    void mergeConflicts(const QVector<MarkdownBlockConflict> &incoming);
    bool removeConflict(const QString &blockId);
    void clear();

    std::optional<MarkdownBlockConflict> findConflict(const QString &blockId) const;

    Q_INVOKABLE void acceptIncoming(const QString &blockId);
    Q_INVOKABLE void keepDraft(const QString &blockId);

signals:
    void countChanged();
    void acceptIncomingRequested(const QString &blockId);
    void keepDraftRequested(const QString &blockId);

private:
    std::vector<MarkdownBlockConflict> m_conflicts;
};

// ---------------------------------------------------------------------------
// DocumentSnapshotListModel
// ---------------------------------------------------------------------------

// Metadata and optional cached content for one document snapshot version.
// Thread affinity: thread-safe value type.
struct DocumentSnapshotEntry {
    int version = 0;
    QString name;
    QString saveType;
    QString createdAt;
    QString content;

    bool operator==(const DocumentSnapshotEntry &) const = default;
};

// Exposes snapshot metadata rows and selected snapshot content for the
// read-only snapshot viewer.
// Thread affinity: UI thread only.
class DocumentSnapshotListModel : public QAbstractListModel {
    Q_OBJECT
    QML_NAMED_ELEMENT(DocumentSnapshotListModel)
    QML_UNCREATABLE("Owned by DocumentController")
    Q_PROPERTY(int count READ count NOTIFY countChanged)
    Q_PROPERTY(int selectedVersion READ selectedVersion NOTIFY selectedVersionChanged)
    Q_PROPERTY(QString selectedContent READ selectedContent NOTIFY selectedContentChanged)

public:
    enum Roles {
        VersionRole = Qt::UserRole + 1,
        NameRole,
        SaveTypeRole,
        CreatedAtRole,
        SelectedRole,
        ContentRole,
    };
    Q_ENUM(Roles)

    explicit DocumentSnapshotListModel(QObject *parent = nullptr);
    ~DocumentSnapshotListModel() override = default;

    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    int count() const noexcept { return static_cast<int>(m_entries.size()); }
    int selectedVersion() const noexcept { return m_selectedVersion; }
    QString selectedContent() const;

    void setSnapshots(const std::vector<DocumentSnapshotEntry> &entries);
    void upsertSnapshot(const DocumentSnapshotEntry &entry);
    void removeSnapshot(int version);
    void renameSnapshot(int version, const QString &name);
    void setSelectedVersion(int version);
    void setSnapshotContent(int version, const QString &content);
    void clear();

    Q_INVOKABLE QString contentForVersion(int version) const;

signals:
    void countChanged();
    void selectedVersionChanged();
    void selectedContentChanged();

private:
    std::vector<DocumentSnapshotEntry> m_entries;
    int m_selectedVersion = -1;
};

}  // namespace nt::document_editor
