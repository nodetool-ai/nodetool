#pragma once
// Live heading outline projection of a MarkdownBlockModel (h1-h6, displayDepth
// clamped to 4) with incremental row updates and active heading tracking.
//
// Thread affinity: UI thread only.

#include <QAbstractListModel>
#include <QString>
#include <QtQmlIntegration/qqmlintegration.h>
#include <vector>

namespace nt::document_editor {

class MarkdownBlockModel;

// One heading entry in the outline panel.
// Thread affinity: thread-safe value type.
struct OutlineEntry {
    QString blockId;
    int blockRow = -1;
    int level = 1;
    int displayDepth = 1;
    QString text;

    bool operator==(const OutlineEntry &) const = default;
};

// Row-level model of headings extracted from a MarkdownBlockModel.
// Thread affinity: UI thread only.
class DocumentOutlineModel : public QAbstractListModel {
    Q_OBJECT
    QML_NAMED_ELEMENT(DocumentOutlineModel)
    QML_UNCREATABLE("Owned by DocumentController")
    Q_PROPERTY(int count READ count NOTIFY countChanged)
    Q_PROPERTY(QString activeBlockId READ activeBlockId WRITE setActiveBlockId NOTIFY activeBlockIdChanged)

public:
    enum Roles {
        BlockIdRole = Qt::UserRole + 1,
        BlockRowRole,
        LevelRole,
        DisplayDepthRole,
        TextRole,
        ActiveRole,
    };
    Q_ENUM(Roles)

    explicit DocumentOutlineModel(QObject *parent = nullptr);
    ~DocumentOutlineModel() override = default;

    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    int count() const noexcept { return static_cast<int>(m_items.size()); }
    QString activeBlockId() const { return m_activeBlockId; }
    void setActiveBlockId(const QString &blockId);

    // Incrementally syncs headings from `blocks`.
    void syncFromBlocks(const MarkdownBlockModel *blocks);
    void clear();

    Q_INVOKABLE int blockRowAt(int outlineRow) const;
    Q_INVOKABLE QString blockIdAt(int outlineRow) const;

signals:
    void countChanged();
    void activeBlockIdChanged();

private:
    std::vector<OutlineEntry> m_items;
    QString m_activeBlockId;
};

}  // namespace nt::document_editor
