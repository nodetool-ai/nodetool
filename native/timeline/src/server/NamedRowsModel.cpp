#include "server/NamedRowsModel.h"

#include <utility>

namespace nt::server {

NamedRowsModel::NamedRowsModel(QStringList roles, QObject* parent) : QAbstractListModel(parent), m_roles(std::move(roles)) {}

void NamedRowsModel::setRows(QList<QVariantList> rows) {
    const bool counted = rows.size() != m_rows.size();
    beginResetModel();
    m_rows = std::move(rows);
    endResetModel();
    if (counted) emit countChanged();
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
