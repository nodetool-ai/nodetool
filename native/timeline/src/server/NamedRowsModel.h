#pragma once

// A list model of plain rows for a panel: each row holds one value per named
// role, in the order the roles were given. A Repeater or ListView delegate
// reads them as `required property` values. The owner replaces the rows as
// a whole when its data changes. A replacement with the same row count
// updates rows in place instead of resetting the model.
//
// UI thread only.

#include <QAbstractListModel>
#include <QList>
#include <QStringList>
#include <QVariant>
#include <QtQmlIntegration/qqmlintegration.h>

namespace nt::server {

class NamedRowsModel : public QAbstractListModel {
    Q_OBJECT
    QML_ANONYMOUS
    Q_PROPERTY(int count READ count NOTIFY countChanged)
public:
    explicit NamedRowsModel(QStringList roles, QObject* parent = nullptr);

    // Each row lists its values in role order.
    void setRows(QList<QVariantList> rows);
    int count() const { return static_cast<int>(m_rows.size()); }

    int rowCount(const QModelIndex& parent = {}) const override;
    QVariant data(const QModelIndex& index, int role) const override;
    QHash<int, QByteArray> roleNames() const override;

signals:
    void countChanged();

private:
    QStringList m_roles;
    QList<QVariantList> m_rows;
};

}  // namespace nt::server
