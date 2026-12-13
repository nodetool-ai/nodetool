#include "server/NamedRowsModel.h"

#include <utility>

namespace nt::server {

NamedRowsModel::NamedRowsModel(QStringList roles, QObject* parent) : QAbstractListModel(parent), m_roles(std::move(roles)) {}

void NamedRowsModel::setRows(QList<QVariantList> rows) {
    // Same row count: delegates stay and only changed rows notify, so a
    // panel refreshed on every edit creates no objects.
    if (rows.size() == m_rows.size()) {
        for (qsizetype i = 0; i < rows.size(); ++i) {
            if (rows.at(i) == m_rows.at(i)) continue;
            m_rows[i] = std::move(rows[i]);
            const auto at = index(static_cast<int>(i));
            emit dataChanged(at, at);
        }
        return;
    }
    beginResetModel();
    m_rows = std::move(rows);
    endResetModel();
    emit countChanged();
}

int NamedRowsModel::rowCount(const QModelIndex& parent) const { return parent.isValid() ? 0 : count(); }

QVariant NamedRowsModel::data(const QModelIndex& index, int role) const {
    if (!index.isValid() || index.row() >= m_rows.size()) return {};
    const auto column = role - Qt::UserRole;
    const auto& row = m_rows.at(index.row());
    return column >= 0 && column < row.size() ? row.at(column) : QVariant{};
}

QHash<int, QByteArray> NamedRowsModel::roleNames() const {
    QHash<int, QByteArray> names;
    for (qsizetype i = 0; i < m_roles.size(); ++i) names.insert(Qt::UserRole + static_cast<int>(i), m_roles.at(i).toUtf8());
    return names;
}

}  // namespace nt::server
