#pragma once
// Row-level QAbstractListModel of Markdown blocks with incremental diff
// reconciliation, byte-stable serialization, and block/table/list/embed
// editing operations.
//
// Thread affinity: UI thread only.

#include "core/MarkdownBlocks.h"

#include <QAbstractListModel>
#include <QString>
#include <QStringList>
#include <QtQmlIntegration/qqmlintegration.h>
#include <functional>
#include <vector>

namespace nt::document_editor {

// Parsed metadata and live UI state for one Markdown block row.
// Thread affinity: UI thread only.
struct BlockEntry {
    QString id;
    MarkdownBlockKind rawKind = MarkdownBlockKind::Paragraph;
    QString kind;
    QString sourceText;
    QString gap;
    bool dirty = false;

    int headingLevel = 0;
    QString headingText;

    QString listType;

    QString codeLanguage;
    QString codeBody;
    QString fenceMarker = QStringLiteral("```");

    std::vector<std::vector<QString>> tableRows;

    QString embedSrc;
    QString embedAlt;
    QString embedTitle;
    QString embedKind;
    QString resourceKind;
    QString resourceId;
    QString resourceSubTarget;

    bool rawPreserved = false;
    QString changeKind;

    bool selected = false;
    int selectionStart = -1;
    int selectionEnd = -1;
};

// Ordered list of Markdown blocks exposed to QML ListView / DelegateChooser.
// Thread affinity: UI thread only.
class MarkdownBlockModel : public QAbstractListModel {
    Q_OBJECT
    QML_NAMED_ELEMENT(MarkdownBlockModel)
    QML_UNCREATABLE("Owned by DocumentController")
    Q_PROPERTY(int count READ count NOTIFY countChanged)

public:
    enum Roles {
        BlockIdRole = Qt::UserRole + 1,
        KindRole,
        SourceTextRole,
        GapRole,
        DirtyRole,
        HeadingLevelRole,
        HeadingTextRole,
        ListTypeRole,
        CodeLanguageRole,
        CodeBodyRole,
        TableRowCountRole,
        TableColumnCountRole,
        EmbedSrcRole,
        EmbedAltRole,
        EmbedTitleRole,
        EmbedKindRole,
        ResourceKindRole,
        ResourceIdRole,
        ResourceSubTargetRole,
        RawPreservedRole,
        ChangeKindRole,
        SelectedRole,
        SelectionStartRole,
        SelectionEndRole,
    };
    Q_ENUM(Roles)

    using BeforeMutationHook = std::function<void(const QString &coalesceKey)>;
    using AfterMutationHook = std::function<void(const QString &activeBlockId)>;

    explicit MarkdownBlockModel(QObject *parent = nullptr);
    ~MarkdownBlockModel() override = default;

    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    int count() const noexcept { return static_cast<int>(m_entries.size()); }
    const std::vector<BlockEntry> &entries() const noexcept { return m_entries; }
    const QString &leading() const noexcept { return m_leading; }

    // C++ hooks installed by DocumentController so every block mutation
    // checkpoints undo history, syncs outline/source, and schedules autosave.
    void setMutationHooks(BeforeMutationHook beforeHook, AfterMutationHook afterHook);
    void setIdGenerator(std::function<QString()> generator);
    void setReadOnly(bool readOnly) noexcept { m_readOnly = readOnly; }
    bool isReadOnly() const noexcept { return m_readOnly; }

    // Replace/reconcile contents using incremental beginRemoveRows /
    // beginMoveRows / beginInsertRows / dataChanged notifications.
    void reconcile(const MarkdownBlockDocument &nextDoc, bool markClean = true);
    void clear();

    // Update change-mark badges (`"" | "modified" | "inserted"`) per block id.
    void setChangeKinds(const QHash<QString, QString> &changeKindByBlockId);
    void clearChangeKinds();

    // Update per-block selection roles.
    void setSingleSelection(int row, int start, int end);
    void setMultiSelectionRange(int startRow, int endRow);
    void clearSelectionState();

    // Export current model state to core MarkdownBlockDocument.
    MarkdownBlockDocument toBlockDocument() const;
    void markAllClean();

    // Byte-stable Markdown serialization.
    Q_INVOKABLE QString serialize() const;

    // Lookups.
    Q_INVOKABLE int rowOfBlockId(const QString &blockId) const;
    Q_INVOKABLE QString blockIdAt(int row) const;
    Q_INVOKABLE QString blockSourceAt(int row) const;
    Q_INVOKABLE QString blockKindAt(int row) const;
    Q_INVOKABLE int headingLevelAt(int row) const;
    Q_INVOKABLE QString listTypeAt(int row) const;

    // Block mutations.
    Q_INVOKABLE void updateBlockSource(int row, const QString &markdown);
    Q_INVOKABLE QString splitBlock(
        int row,
        const QString &beforeMarkdown,
        const QString &afterMarkdown);
    Q_INVOKABLE bool mergeWithPrevious(int row);
    Q_INVOKABLE QString insertBlockAt(int row, const QString &markdown);
    Q_INVOKABLE void removeBlockRange(int firstRow, int lastRow);
    Q_INVOKABLE void replaceBlocksById(
        const QStringList &blockIds,
        const QString &replacementMarkdown);
    Q_INVOKABLE void setBlockKind(int row, const QString &kind, int headingLevel = 0);
    Q_INVOKABLE void toggleListType(int row, const QString &listType);
    Q_INVOKABLE void indentListBlock(int row, int delta);
    Q_INVOKABLE void toggleTaskItem(int row, int itemIndex);
    Q_INVOKABLE QString insertEmbedAt(
        int row,
        const QString &src,
        const QString &alt,
        const QString &title = {});
    Q_INVOKABLE QString insertTableAt(int row, int rows = 3, int cols = 3);
    Q_INVOKABLE int tableRowCount(int row) const;
    Q_INVOKABLE int tableColumnCount(int row) const;
    Q_INVOKABLE QString tableCell(int row, int r, int c) const;
    Q_INVOKABLE void setTableCell(int row, int r, int c, const QString &text);
    Q_INVOKABLE void addTableRow(int row);
    Q_INVOKABLE void removeTableRow(int row, int r);
    Q_INVOKABLE void addTableColumn(int row);
    Q_INVOKABLE void removeTableColumn(int row, int c);
    Q_INVOKABLE QString insertRuleAt(int row);
    Q_INVOKABLE void setCodeBlock(int row, const QString &language, const QString &code);

    static BlockEntry parseBlockEntry(const MarkdownBlock &block, bool dirty);
    static QString generateBlockId();

signals:
    void countChanged();
    void blocksChanged();

private:
    QString nextId() const;
    void notifyBeforeMutation(const QString &coalesceKey);
    void notifyAfterMutation(const QString &activeBlockId);
    void updateEntryFromMarkdown(int row, const QString &markdown, bool preserveGap);
    void rebuildTableSource(int row);
    QList<int> diffEntryRoles(const BlockEntry &a, const BlockEntry &b) const;
    void ensureSeparatorGapBefore(int row);

    QString m_leading;
    std::vector<BlockEntry> m_entries;
    BeforeMutationHook m_beforeMutation;
    AfterMutationHook m_afterMutation;
    std::function<QString()> m_idGenerator;
    bool m_readOnly = false;
};

}  // namespace nt::document_editor
