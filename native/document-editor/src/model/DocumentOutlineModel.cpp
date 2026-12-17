#include "model/DocumentOutlineModel.h"

#include "model/MarkdownBlockModel.h"

#include <QSet>
#include <algorithm>
#include <utility>

namespace nt::document_editor {

DocumentOutlineModel::DocumentOutlineModel(QObject *parent) : QAbstractListModel(parent) {}

int DocumentOutlineModel::rowCount(const QModelIndex &parent) const {
    if (parent.isValid()) {
        return 0;
    }
    return static_cast<int>(m_items.size());
}

QVariant DocumentOutlineModel::data(const QModelIndex &index, int role) const {
    if (!index.isValid() || index.row() < 0 ||
        index.row() >= static_cast<int>(m_items.size())) {
        return {};
    }
    const OutlineEntry &item = m_items[static_cast<std::size_t>(index.row())];
    switch (role) {
    case BlockIdRole:
        return item.blockId;
    case BlockRowRole:
        return item.blockRow;
    case LevelRole:
        return item.level;
    case DisplayDepthRole:
        return item.displayDepth;
    case TextRole:
        return item.text;
    case ActiveRole:
        return !m_activeBlockId.isEmpty() && item.blockId == m_activeBlockId;
    default:
        return {};
    }
}

QHash<int, QByteArray> DocumentOutlineModel::roleNames() const {
    static const QHash<int, QByteArray> kRoles = {
        {BlockIdRole, "blockId"},
        {BlockRowRole, "blockRow"},
        {LevelRole, "level"},
        {DisplayDepthRole, "displayDepth"},
        {TextRole, "text"},
        {ActiveRole, "active"},
    };
    return kRoles;
}

void DocumentOutlineModel::setActiveBlockId(const QString &blockId) {
    if (m_activeBlockId == blockId) {
        return;
    }
    const QString prev = m_activeBlockId;
    m_activeBlockId = blockId;
    for (int i = 0; i < static_cast<int>(m_items.size()); ++i) {
        const QString &id = m_items[static_cast<std::size_t>(i)].blockId;
        if (id == prev || id == m_activeBlockId) {
            const QModelIndex idx = index(i);
            emit dataChanged(idx, idx, {ActiveRole});
        }
    }
    emit activeBlockIdChanged();
}

void DocumentOutlineModel::syncFromBlocks(const MarkdownBlockModel *blocks) {
    const int previousCount = count();

    std::vector<OutlineEntry> nextItems;
    if (blocks != nullptr) {
        const auto &entries = blocks->entries();
        for (int row = 0; row < static_cast<int>(entries.size()); ++row) {
            const BlockEntry &entry = entries[static_cast<std::size_t>(row)];
            if (entry.kind != QLatin1StringView("heading")) {
                continue;
            }
            const QString trimmed = entry.headingText.trimmed();
            if (trimmed.isEmpty()) {
                continue;
            }
            const int level = std::clamp(entry.headingLevel, 1, 6);
            nextItems.push_back(OutlineEntry{
                entry.id,
                row,
                level,
                std::min(level, 4),
                trimmed,
            });
        }
    }

    QSet<QString> nextIds;
    nextIds.reserve(static_cast<qsizetype>(nextItems.size()));
    for (const auto &item : nextItems) {
        nextIds.insert(item.blockId);
    }

    // 1. Remove headings no longer present.
    int row = static_cast<int>(m_items.size()) - 1;
    while (row >= 0) {
        if (!nextIds.contains(m_items[static_cast<std::size_t>(row)].blockId)) {
            int first = row;
            while (first > 0 &&
                   !nextIds.contains(m_items[static_cast<std::size_t>(first - 1)].blockId)) {
                --first;
            }
            beginRemoveRows(QModelIndex(), first, row);
            m_items.erase(m_items.begin() + first, m_items.begin() + row + 1);
            endRemoveRows();
            row = first - 1;
        } else {
            --row;
        }
    }

    // 2. Align order, insert new headings, and update changed roles.
    for (int target = 0; target < static_cast<int>(nextItems.size()); ++target) {
        const OutlineEntry &targetItem = nextItems[static_cast<std::size_t>(target)];
        int found = -1;
        for (int i = target; i < static_cast<int>(m_items.size()); ++i) {
            if (m_items[static_cast<std::size_t>(i)].blockId == targetItem.blockId) {
                found = i;
                break;
            }
        }
        if (found >= 0) {
            if (found != target) {
                beginMoveRows(QModelIndex(), found, found, QModelIndex(), target);
                OutlineEntry moved = std::move(m_items[static_cast<std::size_t>(found)]);
                m_items.erase(m_items.begin() + found);
                m_items.insert(m_items.begin() + target, std::move(moved));
                endMoveRows();
            }
            OutlineEntry &existing = m_items[static_cast<std::size_t>(target)];
            QList<int> roles;
            if (existing.blockRow != targetItem.blockRow) {
                roles.append(BlockRowRole);
            }
            if (existing.level != targetItem.level) {
                roles.append(LevelRole);
            }
            if (existing.displayDepth != targetItem.displayDepth) {
                roles.append(DisplayDepthRole);
            }
            if (existing.text != targetItem.text) {
                roles.append(TextRole);
            }
            if (!roles.isEmpty()) {
                existing = targetItem;
                const QModelIndex idx = index(target);
                emit dataChanged(idx, idx, roles);
            }
        } else {
            beginInsertRows(QModelIndex(), target, target);
            m_items.insert(m_items.begin() + target, targetItem);
            endInsertRows();
        }
    }

    if (static_cast<int>(m_items.size()) > static_cast<int>(nextItems.size())) {
        const int first = static_cast<int>(nextItems.size());
        const int last = static_cast<int>(m_items.size()) - 1;
        beginRemoveRows(QModelIndex(), first, last);
        m_items.erase(m_items.begin() + first, m_items.end());
        endRemoveRows();
    }

    if (count() != previousCount) {
        emit countChanged();
    }
}

void DocumentOutlineModel::clear() {
    if (!m_items.empty()) {
        beginRemoveRows(QModelIndex(), 0, static_cast<int>(m_items.size()) - 1);
        m_items.clear();
        endRemoveRows();
        emit countChanged();
    }
    if (!m_activeBlockId.isEmpty()) {
        m_activeBlockId.clear();
        emit activeBlockIdChanged();
    }
}

int DocumentOutlineModel::blockRowAt(int outlineRow) const {
    if (outlineRow < 0 || outlineRow >= static_cast<int>(m_items.size())) {
        return -1;
    }
    return m_items[static_cast<std::size_t>(outlineRow)].blockRow;
}

QString DocumentOutlineModel::blockIdAt(int outlineRow) const {
    if (outlineRow < 0 || outlineRow >= static_cast<int>(m_items.size())) {
        return {};
    }
    return m_items[static_cast<std::size_t>(outlineRow)].blockId;
}

}  // namespace nt::document_editor
