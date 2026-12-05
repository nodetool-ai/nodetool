#include "DockLayoutStore.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <algorithm>
#include <cmath>

DockPanelListModel::DockPanelListModel(QObject *parent)
    : QAbstractListModel(parent) {}

int DockPanelListModel::rowCount(const QModelIndex &parent) const {
    if (parent.isValid()) {
        return 0;
    }
    return static_cast<int>(m_rows.size());
}

QVariant DockPanelListModel::data(const QModelIndex &index, int role) const {
    if (!index.isValid() || index.row() < 0 || index.row() >= static_cast<int>(m_rows.size())) {
        return {};
    }
    const Row &row = m_rows[static_cast<size_t>(index.row())];
    switch (role) {
    case PanelIdRole:
        return row.panelId;
    case TitleRole:
        return row.title;
    case IconRole:
        return row.icon;
    case DefaultRegionRole:
        return row.defaultRegion;
    case HiddenRole:
        return row.hidden;
    case ClosableRole:
        return row.closable;
    case AvailableRole:
        return row.available;
    default:
        return {};
    }
}

QHash<int, QByteArray> DockPanelListModel::roleNames() const {
    return {
        {PanelIdRole, QByteArrayLiteral("panelId")},
        {TitleRole, QByteArrayLiteral("title")},
        {IconRole, QByteArrayLiteral("icon")},
        {DefaultRegionRole, QByteArrayLiteral("defaultRegion")},
        {HiddenRole, QByteArrayLiteral("hidden")},
        {ClosableRole, QByteArrayLiteral("closable")},
        {AvailableRole, QByteArrayLiteral("available")},
    };
}

void DockPanelListModel::syncRows(std::vector<Row> nextRows) {
    bool sameOrder = nextRows.size() == m_rows.size();
    if (sameOrder) {
        for (size_t i = 0; i < m_rows.size(); ++i) {
            if (m_rows[i].panelId != nextRows[i].panelId) {
                sameOrder = false;
                break;
            }
        }
    }

    if (!sameOrder) {
        beginResetModel();
        m_rows = std::move(nextRows);
        endResetModel();
        return;
    }

    for (size_t i = 0; i < m_rows.size(); ++i) {
        if (m_rows[i] == nextRows[i]) {
            continue;
        }
        QList<int> changedRoles;
        if (m_rows[i].title != nextRows[i].title) {
            changedRoles.append(TitleRole);
        }
        if (m_rows[i].icon != nextRows[i].icon) {
            changedRoles.append(IconRole);
        }
        if (m_rows[i].defaultRegion != nextRows[i].defaultRegion) {
            changedRoles.append(DefaultRegionRole);
        }
        if (m_rows[i].hidden != nextRows[i].hidden) {
            changedRoles.append(HiddenRole);
        }
        if (m_rows[i].closable != nextRows[i].closable) {
            changedRoles.append(ClosableRole);
        }
        if (m_rows[i].available != nextRows[i].available) {
            changedRoles.append(AvailableRole);
        }
        m_rows[i] = std::move(nextRows[i]);
        const QModelIndex modelIdx = index(static_cast<int>(i), 0);
        emit dataChanged(modelIdx, modelIdx, changedRoles);
    }
}

DockLayoutStore::DockLayoutStore(QObject *parent)
    : QObject(parent)
    , m_panelsModel(this) {
    setPolicy(makeGameDockPolicy());
}

void DockLayoutStore::setPolicy(DockHostPolicy policy) {
    m_resizeStart.reset();
    m_policy = std::move(policy);
    m_workspaces.clear();
    m_workspace = m_policy.presets.isEmpty() ? QString() : m_policy.presets.first();
    m_layout = createDockLayout(m_policy, m_workspace);
    loadFromPersistence();
    if (!m_panels.empty()) {
        m_layout = registerMissingPanels(m_layout, m_panels, m_policy, m_workspace);
    }
    ++m_layoutEpoch;
    ++m_layoutRevision;
    syncPanelsModel();
    emit policyChanged();
    emit workspaceChanged();
    emit sizesChanged();
    emit layoutEpochChanged();
    emit layoutRevisionChanged();
}

void DockLayoutStore::registerPanels(std::vector<DockPanelMeta> panels) {
    finishResize(true);
    // Tab titles and icons bind to layoutRevision, so new metadata counts as a change.
    const bool metaChanged = m_panels != panels;
    m_panels = std::move(panels);
    DockLayoutState next = registerMissingPanels(m_layout, m_panels, m_policy, m_workspace);
    if (!sameDockLayout(m_layout, next) && m_workspaces.find(m_workspace) == m_workspaces.end()) {
        next = focusPresetPanel(next, m_workspace);
    }
    const bool layoutChanged = !sameDockLayout(m_layout, next);
    if (layoutChanged) {
        m_layout = next;
    }
    if (layoutChanged || metaChanged) {
        ++m_layoutRevision;
    }
    syncPanelsModel();
    if (layoutChanged || metaChanged) {
        emit layoutRevisionChanged();
    }
}

void DockLayoutStore::registerPanel(
    const QString &id,
    const QString &title,
    const QString &icon,
    const QString &defaultRegion) {
    std::vector<DockPanelMeta> next = m_panels;
    auto it = std::find_if(next.begin(), next.end(), [&id](const DockPanelMeta &meta) {
        return meta.id == id;
    });
    if (it != next.end()) {
        it->title = title;
        it->icon = icon;
        it->defaultRegion = defaultRegion;
    } else {
        next.push_back(DockPanelMeta{id, title, icon, defaultRegion});
    }
    registerPanels(std::move(next));
}

void DockLayoutStore::registerPanels(const QVariantList &panels) {
    std::vector<DockPanelMeta> metas;
    metas.reserve(static_cast<size_t>(panels.size()));
    for (const QVariant &value : panels) {
        const QVariantMap entry = value.toMap();
        metas.push_back(DockPanelMeta{
            entry.value(QStringLiteral("id")).toString(),
            entry.value(QStringLiteral("title")).toString(),
            entry.value(QStringLiteral("icon")).toString(),
            entry.value(QStringLiteral("defaultRegion")).toString()});
    }
    registerPanels(std::move(metas));
}

QVariantMap DockLayoutStore::layout() const {
    return serializeToJson(m_layout).toVariantMap();
}

void DockLayoutStore::setSuppressedIds(const QStringList &ids) {
    if (m_suppressedIds == ids) {
        return;
    }
    m_suppressedIds = ids;
    ++m_layoutRevision;
    syncPanelsModel();
    emit suppressedIdsChanged();
    emit layoutRevisionChanged();
}

bool DockLayoutStore::canShowPanel(const QString &id) const {
    return isPanelAvailable(id) && !m_suppressedIds.contains(id);
}

bool DockLayoutStore::dispatch(const QVariantMap &action) {
    const QString type = action.value(QStringLiteral("type")).toString();
    QString error;
    const DockLayoutState next = applyDockAction(m_layout, QJsonObject::fromVariantMap(action), m_policy, &error);
    if (!error.isEmpty()) {
        return false;
    }
    return commitLayout(next, type == QStringLiteral("resize") || type == QStringLiteral("resizeGroups"));
}

DockLayoutState DockLayoutStore::focusPresetPanel(const DockLayoutState &layout, const QString &preset) const {
    const auto it = m_policy.presetFocusPanels.find(preset);
    if (it == m_policy.presetFocusPanels.end()) {
        return layout;
    }
    const bool registered = std::any_of(m_panels.begin(), m_panels.end(), [&it](const DockPanelMeta &meta) {
        return meta.id == it->second;
    });
    return registered ? ::revealPanel(layout, it->second, m_policy) : layout;
}

double DockLayoutStore::displaySideSize(double viewportWidth, double requested) const {
    const double safeWidth = std::isfinite(viewportWidth) ? viewportWidth : 0.0;
    const double maxWidth = std::max(100.0, std::min(1600.0, safeWidth / 3.0));
    const double safeReq = std::isfinite(requested) ? requested : 100.0;
    return std::clamp(safeReq, 100.0, maxWidth);
}

double DockLayoutStore::displayBottomSize(double viewportHeight, double requested) const {
    const double safeHeight = std::isfinite(viewportHeight) ? viewportHeight : 0.0;
    const double maxHeight = std::max(80.0, std::min(1000.0, safeHeight * m_policy.bottomMaxRatio));
    const double safeReq = std::isfinite(requested) ? requested : 80.0;
    return std::clamp(safeReq, 80.0, maxHeight);
}

void DockLayoutStore::setAvailableIds(const QStringList &ids) {
    if (m_hasExplicitAvailableIds && m_availableIds == ids) {
        return;
    }
    m_hasExplicitAvailableIds = true;
    m_availableIds = ids;
    ++m_layoutRevision;
    syncPanelsModel();
    emit availableIdsChanged();
    emit layoutRevisionChanged();
}

QStringList DockLayoutStore::availableIds() const {
    if (m_hasExplicitAvailableIds) {
        return m_availableIds;
    }
    QStringList ids;
    if (!m_panels.empty()) {
        ids.reserve(static_cast<qsizetype>(m_panels.size()));
        for (const DockPanelMeta &meta : m_panels) {
            ids.append(meta.id);
        }
        return ids;
    }
    for (const QString &region : dockRegions()) {
        const auto it = m_layout.regions.find(region);
        if (it == m_layout.regions.end()) {
            continue;
        }
        for (const DockGroupState &group : it->second) {
            ids.append(group.panels);
        }
    }
    return ids;
}

bool DockLayoutStore::isPanelAvailable(const QString &id) const {
    if (id.isEmpty()) {
        return false;
    }
    if (m_hasExplicitAvailableIds) {
        return m_availableIds.contains(id);
    }
    if (!m_panels.empty()) {
        return std::any_of(m_panels.begin(), m_panels.end(), [&id](const DockPanelMeta &meta) {
            return meta.id == id;
        });
    }
    return dockGroupOfPanel(m_layout, id) != nullptr;
}

bool DockLayoutStore::isPanelShown(const QString &id) const {
    return canShowPanel(id) && !m_layout.hidden.contains(id);
}

bool DockLayoutStore::isPanelHidden(const QString &id) const {
    return m_layout.hidden.contains(id);
}

bool DockLayoutStore::isPanelClosable(const QString &id) const {
    return !id.isEmpty() && !m_policy.requiredPanels.contains(id);
}

QString DockLayoutStore::panelTitle(const QString &id) const {
    for (const DockPanelMeta &meta : m_panels) {
        if (meta.id == id) {
            return meta.title.isEmpty() ? id : meta.title;
        }
    }
    return id;
}

QString DockLayoutStore::panelIcon(const QString &id) const {
    for (const DockPanelMeta &meta : m_panels) {
        if (meta.id == id) {
            return meta.icon;
        }
    }
    return {};
}

const DockGroupState *DockLayoutStore::findGroup(const QString &groupId) const {
    for (const QString &region : dockRegions()) {
        const auto it = m_layout.regions.find(region);
        if (it == m_layout.regions.end()) {
            continue;
        }
        for (const DockGroupState &group : it->second) {
            if (group.id == groupId) {
                return &group;
            }
        }
    }
    return nullptr;
}

QStringList DockLayoutStore::visibleGroupIds(const QString &region, const QString &maximizedGroup) const {
    QStringList ids;
    const auto it = m_layout.regions.find(region);
    if (it == m_layout.regions.end()) {
        return ids;
    }
    for (const DockGroupState &group : it->second) {
        if (!maximizedGroup.isEmpty() && group.id != maximizedGroup) {
            continue;
        }
        if (!activePanelOfGroup(group.id).isEmpty()) {
            ids.append(group.id);
        }
    }
    return ids;
}

bool DockLayoutStore::regionHasVisiblePanels(const QString &region) const {
    const auto it = m_layout.regions.find(region);
    if (it == m_layout.regions.end()) {
        return false;
    }
    for (const DockGroupState &group : it->second) {
        if (!activePanelOfGroup(group.id).isEmpty()) {
            return true;
        }
    }
    return false;
}

bool DockLayoutStore::isGroupVisible(const QString &groupId) const {
    return !groupId.isEmpty() && !activePanelOfGroup(groupId).isEmpty();
}

QStringList DockLayoutStore::visiblePanels(const QString &maximizedGroup) const {
    QStringList result;
    for (const QString &region : dockRegions()) {
        const auto it = m_layout.regions.find(region);
        if (it == m_layout.regions.end()) {
            continue;
        }
        for (const DockGroupState &group : it->second) {
            if (!maximizedGroup.isEmpty() && group.id != maximizedGroup) {
                continue;
            }
            const QString active = activePanelOfGroup(group.id);
            if (!active.isEmpty()) {
                result.append(active);
            }
        }
    }
    return result;
}

QStringList DockLayoutStore::eligiblePanels(const QString &groupId) const {
    QStringList result;
    const DockGroupState *group = findGroup(groupId);
    if (group == nullptr) {
        return result;
    }
    for (const QString &panelId : group->panels) {
        if (isPanelShown(panelId)) {
            result.append(panelId);
        }
    }
    return result;
}

QString DockLayoutStore::activePanelOfGroup(const QString &groupId) const {
    const DockGroupState *group = findGroup(groupId);
    if (group == nullptr) {
        return {};
    }
    const QStringList eligible = eligiblePanels(groupId);
    if (eligible.isEmpty()) {
        return {};
    }
    if (eligible.contains(group->activePanelId)) {
        return group->activePanelId;
    }
    return eligible.first();
}

QString DockLayoutStore::groupIdOfPanel(const QString &panelId) const {
    const DockGroupState *group = dockGroupOfPanel(m_layout, panelId);
    return group != nullptr ? group->id : QString();
}

QString DockLayoutStore::regionOfGroup(const QString &groupId) const {
    return dockRegionOfGroup(m_layout, groupId);
}

double DockLayoutStore::groupWeight(const QString &groupId) const {
    const DockGroupState *group = findGroup(groupId);
    return (group != nullptr && group->weight.has_value()) ? *group->weight : 1.0;
}

double DockLayoutStore::totalGroupWeight(const QString &region, const QString &maximizedGroup) const {
    double total = 0.0;
    const QStringList ids = visibleGroupIds(region, maximizedGroup);
    for (const QString &id : ids) {
        total += groupWeight(id);
    }
    return total;
}

int DockLayoutStore::panelIndexInGroup(const QString &groupId, const QString &panelId) const {
    const QStringList eligible = eligiblePanels(groupId);
    return static_cast<int>(eligible.indexOf(panelId));
}

bool DockLayoutStore::activatePanel(const QString &id) {
    QString error;
    const DockLayoutState next = ::activatePanel(m_layout, id, m_policy, &error);
    if (!error.isEmpty()) {
        return false;
    }
    return commitLayout(next, false);
}

bool DockLayoutStore::revealPanel(const QString &id) {
    QString error;
    const DockLayoutState next = ::revealPanel(m_layout, id, m_policy, &error);
    if (!error.isEmpty()) {
        return false;
    }
    return commitLayout(next, false);
}

bool DockLayoutStore::hidePanel(const QString &id) {
    QString error;
    const DockLayoutState next = ::hidePanel(m_layout, id, m_policy, &error);
    if (!error.isEmpty()) {
        return false;
    }
    return commitLayout(next, false);
}

bool DockLayoutStore::movePanelToRegion(const QString &id, const QString &region) {
    QString error;
    const DockLayoutState next = ::movePanelToRegion(m_layout, id, region, m_policy, &error);
    if (!error.isEmpty()) {
        return false;
    }
    return commitLayout(next, false);
}

bool DockLayoutStore::movePanelTab(const QString &id, const QString &region, const QString &groupId, int index) {
    const auto move = computeDockDropMove(
        m_layout,
        id,
        QStringLiteral("tab"),
        region,
        groupId,
        QStringLiteral("center"),
        index,
        [this](const QString &panelId) { return isPanelShown(panelId); });
    if (!move.has_value()) {
        return false;
    }
    QString error;
    const DockLayoutState next = ::movePanel(
        m_layout,
        move->panelId,
        move->region,
        move->groupId,
        move->index,
        m_policy,
        move->anchor,
        &error);
    if (!error.isEmpty()) {
        return false;
    }
    return commitLayout(next, false);
}

bool DockLayoutStore::splitPanelZone(const QString &id, const QString &region, const QString &groupId, const QString &zone) {
    const auto move = computeDockDropMove(
        m_layout,
        id,
        QStringLiteral("zone"),
        region,
        groupId,
        zone,
        0,
        [this](const QString &panelId) { return isPanelShown(panelId); });
    if (!move.has_value()) {
        return false;
    }
    QString error;
    const DockLayoutState next = ::movePanel(
        m_layout,
        move->panelId,
        move->region,
        move->groupId,
        move->index,
        m_policy,
        move->anchor,
        &error);
    if (!error.isEmpty()) {
        return false;
    }
    return commitLayout(next, false);
}

void DockLayoutStore::resizeRegion(const QString &region, double size, double width, double height) {
    if (!std::isfinite(size) || !std::isfinite(width) || !std::isfinite(height)) {
        return;
    }
    if (region != QStringLiteral("left") && region != QStringLiteral("right") && region != QStringLiteral("bottom")) {
        return;
    }
    const bool isBottom = region == QStringLiteral("bottom");
    const double minSize = isBottom ? 80.0 : 100.0;
    const double maxSize = isBottom
        ? std::max(80.0, std::min(1000.0, height * m_policy.bottomMaxRatio))
        : std::max(100.0, std::min(1600.0, width / 3.0));
    const double clamped = std::clamp(size, minSize, maxSize);
    QString error;
    const DockLayoutState next = ::resizeRegion(m_layout, region, clamped, m_policy, &error);
    if (!error.isEmpty()) {
        return;
    }
    commitLayout(next, true);
}

void DockLayoutStore::resizeGroupPair(
    const QString &region,
    const QString &firstId,
    double firstWeight,
    const QString &secondId,
    double secondWeight) {
    QString error;
    const DockLayoutState next = ::resizeGroupPair(
        m_layout,
        region,
        firstId,
        firstWeight,
        secondId,
        secondWeight,
        m_policy,
        &error);
    if (!error.isEmpty()) {
        return;
    }
    commitLayout(next, true);
}

void DockLayoutStore::beginResize() {
    if (!m_resizeStart.has_value()) {
        m_resizeStart = m_layout;
    }
}

void DockLayoutStore::finishResize(bool canceled) {
    if (!m_resizeStart.has_value()) {
        return;
    }
    const DockLayoutState initial = std::move(*m_resizeStart);
    m_resizeStart.reset();
    if (sameDockLayout(initial, m_layout)) {
        return;
    }
    if (canceled) {
        const bool sizesDiff = !(m_layout.sizes == initial.sizes);
        m_layout = initial;
        ++m_layoutRevision;
        syncPanelsModel();
        if (sizesDiff) {
            emit sizesChanged();
        }
        emit layoutRevisionChanged();
    } else {
        saveToPersistence();
    }
}

void DockLayoutStore::switchWorkspace(int index) {
    if (index < 0 || index >= m_policy.presets.size()) {
        return;
    }
    finishResize(true);
    m_workspaces[m_workspace] = m_layout;
    const QString nextName = m_policy.presets.at(index);
    const auto savedIt = m_workspaces.find(nextName);
    const bool saved = savedIt != m_workspaces.end();
    DockLayoutState next = saved
        ? (isValid(savedIt->second, m_policy) ? savedIt->second : createDockLayout(m_policy, nextName))
        : applyPreset(leavePreset(m_layout, m_workspace, m_policy), nextName, m_policy);
    if (!m_panels.empty()) {
        next = registerMissingPanels(next, m_panels, m_policy, nextName);
    }
    if (!saved) {
        next = focusPresetPanel(next, nextName);
    }
    const bool workspaceDiff = m_workspace != nextName;
    const bool sizesDiff = !(m_layout.sizes == next.sizes);
    m_workspace = nextName;
    m_layout = std::move(next);
    ++m_layoutEpoch;
    ++m_layoutRevision;
    saveToPersistence();
    syncPanelsModel();
    if (workspaceDiff) {
        emit workspaceChanged();
    }
    if (sizesDiff) {
        emit sizesChanged();
    }
    emit layoutEpochChanged();
    emit layoutRevisionChanged();
}

void DockLayoutStore::resetWorkspace() {
    finishResize(true);
    DockLayoutState next = applyPreset(leavePreset(m_layout, m_workspace, m_policy), m_workspace, m_policy);
    if (!m_panels.empty()) {
        next = registerMissingPanels(next, m_panels, m_policy, m_workspace);
    }
    next = focusPresetPanel(next, m_workspace);
    const bool sizesDiff = !(m_layout.sizes == next.sizes);
    m_layout = std::move(next);
    ++m_layoutEpoch;
    ++m_layoutRevision;
    saveToPersistence();
    syncPanelsModel();
    if (sizesDiff) {
        emit sizesChanged();
    }
    emit layoutEpochChanged();
    emit layoutRevisionChanged();
}

QString DockLayoutStore::exportLayoutJson() const {
    return serializeToJsonString(m_layout);
}

bool DockLayoutStore::commitLayout(const DockLayoutState &next, bool isResizeMutation) {
    if (m_resizeStart.has_value() && !isResizeMutation) {
        finishResize(true);
    }
    if (sameDockLayout(m_layout, next)) {
        return false;
    }
    const bool sizesDiff = !(m_layout.sizes == next.sizes);
    m_layout = next;
    ++m_layoutRevision;
    if (!m_resizeStart.has_value()) {
        saveToPersistence();
    }
    syncPanelsModel();
    if (sizesDiff) {
        emit sizesChanged();
    }
    emit layoutRevisionChanged();
    return true;
}

void DockLayoutStore::loadFromPersistence() {
    if (!m_policy.loadPersisted || m_policy.persistKeyPrefix.isEmpty()) {
        return;
    }
    const QByteArray raw = m_policy.loadPersisted(m_policy.persistKeyPrefix);
    if (raw.isEmpty()) {
        return;
    }
    QJsonParseError parseError{};
    const QJsonDocument doc = QJsonDocument::fromJson(raw, &parseError);
    if (parseError.error != QJsonParseError::NoError || !doc.isObject()) {
        return;
    }
    const QJsonObject root = doc.object();
    const QString savedWorkspace = root.value(QStringLiteral("workspace")).toString();
    if (m_policy.presets.contains(savedWorkspace)) {
        m_workspace = savedWorkspace;
    }
    const QJsonObject savedWorkspaces = root.value(QStringLiteral("workspaces")).toObject();
    for (auto it = savedWorkspaces.constBegin(); it != savedWorkspaces.constEnd(); ++it) {
        if (m_policy.presets.contains(it.key())) {
            m_workspaces[it.key()] = hydrateFromJson(it.value(), m_policy);
        }
    }
    const auto currentIt = m_workspaces.find(m_workspace);
    if (currentIt != m_workspaces.end()) {
        m_layout = currentIt->second;
    } else {
        m_layout = createDockLayout(m_policy, m_workspace);
    }
}

void DockLayoutStore::saveToPersistence() {
    m_workspaces[m_workspace] = m_layout;
    if (!m_policy.savePersisted || m_policy.persistKeyPrefix.isEmpty()) {
        return;
    }
    QJsonObject workspacesObj;
    for (const auto &[name, state] : m_workspaces) {
        workspacesObj.insert(name, serializeToJson(state));
    }
    QJsonObject root;
    root.insert(QStringLiteral("workspace"), m_workspace);
    root.insert(QStringLiteral("workspaces"), workspacesObj);
    m_policy.savePersisted(
        m_policy.persistKeyPrefix,
        QJsonDocument(root).toJson(QJsonDocument::Compact));
}

void DockLayoutStore::syncPanelsModel() {
    std::vector<DockPanelListModel::Row> rows;
    if (!m_panels.empty()) {
        rows.reserve(m_panels.size());
        for (const DockPanelMeta &meta : m_panels) {
            rows.push_back(DockPanelListModel::Row{
                meta.id,
                meta.title.isEmpty() ? meta.id : meta.title,
                meta.icon,
                meta.defaultRegion,
                isPanelHidden(meta.id),
                isPanelClosable(meta.id),
                isPanelAvailable(meta.id)});
        }
    } else {
        for (const QString &region : dockRegions()) {
            const auto it = m_layout.regions.find(region);
            if (it == m_layout.regions.end()) {
                continue;
            }
            for (const DockGroupState &group : it->second) {
                for (const QString &panelId : group.panels) {
                    rows.push_back(DockPanelListModel::Row{
                        panelId,
                        panelId,
                        QString(),
                        region,
                        isPanelHidden(panelId),
                        isPanelClosable(panelId),
                        isPanelAvailable(panelId)});
                }
            }
        }
    }
    m_panelsModel.syncRows(std::move(rows));
}
