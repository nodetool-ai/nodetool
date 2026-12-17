#include "DockLayoutModel.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QSet>
#include <algorithm>
#include <cmath>
#include <set>

namespace {

bool isValidId(const QString &id) {
    return !id.isEmpty() && id.size() <= 256;
}

bool isFiniteInRange(double value, double minValue, double maxValue) {
    return std::isfinite(value) && value >= minValue && value <= maxValue;
}

QString capitalizeLabel(const QString &label) {
    if (label.isEmpty()) {
        return label;
    }
    return label.left(1).toUpper() + label.mid(1);
}

void setError(QString *error, const QString &message) {
    if (error != nullptr) {
        *error = message;
    }
}

bool hasExactKeys(const QJsonObject &obj, const QStringList &required, const QStringList &optional = {}) {
    for (const auto &key : required) {
        if (!obj.contains(key)) {
            return false;
        }
    }
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        if (!required.contains(it.key()) && !optional.contains(it.key())) {
            return false;
        }
    }
    return true;
}

std::optional<DockLayoutState> parseStrictLayoutJson(const QJsonValue &value) {
    if (!value.isObject()) {
        return std::nullopt;
    }
    const QJsonObject root = value.toObject();
    if (!hasExactKeys(root, {QStringLiteral("version"), QStringLiteral("regions"), QStringLiteral("hidden"), QStringLiteral("sizes")})) {
        return std::nullopt;
    }
    const QJsonValue versionVal = root.value(QStringLiteral("version"));
    if (!versionVal.isDouble() || versionVal.toDouble() != 1.0) {
        return std::nullopt;
    }

    const QJsonValue sizesVal = root.value(QStringLiteral("sizes"));
    if (!sizesVal.isObject()) {
        return std::nullopt;
    }
    const QJsonObject sizesObj = sizesVal.toObject();
    if (!hasExactKeys(sizesObj, {QStringLiteral("left"), QStringLiteral("right"), QStringLiteral("bottom")})) {
        return std::nullopt;
    }
    const QJsonValue leftVal = sizesObj.value(QStringLiteral("left"));
    const QJsonValue rightVal = sizesObj.value(QStringLiteral("right"));
    const QJsonValue bottomVal = sizesObj.value(QStringLiteral("bottom"));
    if (!leftVal.isDouble() || !rightVal.isDouble() || !bottomVal.isDouble()) {
        return std::nullopt;
    }

    const QJsonValue hiddenVal = root.value(QStringLiteral("hidden"));
    if (!hiddenVal.isArray()) {
        return std::nullopt;
    }
    QStringList hidden;
    const QJsonArray hiddenArr = hiddenVal.toArray();
    hidden.reserve(hiddenArr.size());
    for (const QJsonValue &entry : hiddenArr) {
        if (!entry.isString()) {
            return std::nullopt;
        }
        hidden.append(entry.toString());
    }

    const QJsonValue regionsVal = root.value(QStringLiteral("regions"));
    if (!regionsVal.isObject()) {
        return std::nullopt;
    }
    const QJsonObject regionsObj = regionsVal.toObject();
    if (!hasExactKeys(regionsObj, dockRegions())) {
        return std::nullopt;
    }

    DockLayoutState state;
    state.version = 1;
    state.hidden = std::move(hidden);
    state.sizes = DockSizes{leftVal.toDouble(), rightVal.toDouble(), bottomVal.toDouble()};

    for (const QString &region : dockRegions()) {
        const QJsonValue entriesVal = regionsObj.value(region);
        if (!entriesVal.isArray()) {
            return std::nullopt;
        }
        const QJsonArray entriesArr = entriesVal.toArray();
        std::vector<DockGroupState> groups;
        groups.reserve(static_cast<size_t>(entriesArr.size()));
        for (const QJsonValue &entryVal : entriesArr) {
            if (!entryVal.isObject()) {
                return std::nullopt;
            }
            const QJsonObject groupObj = entryVal.toObject();
            if (!hasExactKeys(
                    groupObj,
                    {QStringLiteral("id"), QStringLiteral("panels"), QStringLiteral("activePanelId")},
                    {QStringLiteral("weight")})) {
                return std::nullopt;
            }
            const QJsonValue idVal = groupObj.value(QStringLiteral("id"));
            const QJsonValue panelsVal = groupObj.value(QStringLiteral("panels"));
            const QJsonValue activeVal = groupObj.value(QStringLiteral("activePanelId"));
            if (!idVal.isString() || !panelsVal.isArray() || !activeVal.isString()) {
                return std::nullopt;
            }
            DockGroupState group;
            group.id = idVal.toString();
            group.activePanelId = activeVal.toString();
            const QJsonArray panelsArr = panelsVal.toArray();
            group.panels.reserve(panelsArr.size());
            for (const QJsonValue &panelVal : panelsArr) {
                if (!panelVal.isString()) {
                    return std::nullopt;
                }
                group.panels.append(panelVal.toString());
            }
            if (groupObj.contains(QStringLiteral("weight"))) {
                const QJsonValue weightVal = groupObj.value(QStringLiteral("weight"));
                if (!weightVal.isDouble()) {
                    return std::nullopt;
                }
                group.weight = weightVal.toDouble();
            }
            groups.push_back(std::move(group));
        }
        state.regions.emplace(region, std::move(groups));
    }

    return state;
}

QString findPanelSourceRegion(const DockLayoutState &layout, const QString &panelId) {
    for (const QString &region : dockRegions()) {
        const auto it = layout.regions.find(region);
        if (it == layout.regions.end()) {
            continue;
        }
        for (const DockGroupState &group : it->second) {
            if (group.panels.contains(panelId)) {
                return region;
            }
        }
    }
    return {};
}

DockGroupState *mutableGroupOfPanel(DockLayoutState &layout, const QString &panelId) {
    for (const QString &region : dockRegions()) {
        for (DockGroupState &group : layout.regions[region]) {
            if (group.panels.contains(panelId)) {
                return &group;
            }
        }
    }
    return nullptr;
}

void placeBesideNeighbours(DockLayoutState &layout, const DockHostPolicy &policy) {
    for (const auto &[panelId, neighbour] : policy.panelNeighbours) {
        DockGroupState *group = mutableGroupOfPanel(layout, panelId);
        if (group == nullptr || group != mutableGroupOfPanel(layout, neighbour)) {
            continue;
        }
        group->panels.removeAll(panelId);
        group->panels.insert(group->panels.indexOf(neighbour) + 1, panelId);
    }
}

QStringList presetHiddenPanelsOf(const QString &name, const DockHostPolicy &policy) {
    return policy.presetHiddenPanels && !name.isEmpty() ? policy.presetHiddenPanels(name) : QStringList();
}

DockLayoutState createGamePresetLayout(const QString &name) {
    DockLayoutState layout;
    layout.version = 1;
    layout.regions[QStringLiteral("left")] = {
        DockGroupState{
            QStringLiteral("left-main"),
            {QStringLiteral("hierarchy"), QStringLiteral("revisions")},
            QStringLiteral("hierarchy"),
            std::nullopt}};
    layout.regions[QStringLiteral("right")] = {
        DockGroupState{
            QStringLiteral("right-main"),
            {QStringLiteral("inspector"), QStringLiteral("assistant")},
            QStringLiteral("inspector"),
            std::nullopt}};
    layout.regions[QStringLiteral("bottom")] = {
        DockGroupState{
            QStringLiteral("bottom-main"),
            {QStringLiteral("scripts")},
            QStringLiteral("scripts"),
            std::nullopt}};
    layout.regions[QStringLiteral("viewport")] = {
        DockGroupState{
            QStringLiteral("viewport-main"),
            {QStringLiteral("viewport")},
            QStringLiteral("viewport"),
            std::nullopt}};
    layout.hidden = {QStringLiteral("assistant")};
    layout.sizes = DockSizes{280.0, 340.0, 240.0};

    if (name == QStringLiteral("Scripting")) {
        layout.sizes.bottom = 360.0;
    }
    if (name == QStringLiteral("Animation")) {
        layout.sizes.bottom = 320.0;
    }
    if (name == QStringLiteral("Wide")) {
        layout.hidden = {
            QStringLiteral("hierarchy"),
            QStringLiteral("revisions"),
            QStringLiteral("inspector"),
            QStringLiteral("assistant"),
            QStringLiteral("scripts")};
    }
    return layout;
}

} // namespace

const QStringList &dockRegions() {
    static const QStringList kRegions = {
        QStringLiteral("left"),
        QStringLiteral("right"),
        QStringLiteral("bottom"),
        QStringLiteral("viewport")};
    return kRegions;
}

bool isDockRegion(const QString &region) {
    return dockRegions().contains(region);
}

DockHostPolicy makeGameDockPolicy() {
    DockHostPolicy policy;
    policy.editorLabel = QStringLiteral("game");
    policy.persistKeyPrefix = QStringLiteral("nodetool.game-layout.v1");
    policy.requiredPanels = {QStringLiteral("viewport")};
    policy.presets = {
        QStringLiteral("Default"),
        QStringLiteral("Scripting"),
        QStringLiteral("Animation"),
        QStringLiteral("Wide")};
    policy.bottomMaxRatio = 0.50;
    policy.createPreset = createGamePresetLayout;
    return policy;
}

DockLayoutState createDockLayout(const DockHostPolicy &policy, const QString &presetName) {
    const QString resolved = presetName.isEmpty() && !policy.presets.isEmpty()
        ? policy.presets.first()
        : presetName;
    if (!policy.createPreset) {
        return {};
    }
    return policy.createPreset(resolved);
}

bool isValid(const DockLayoutState &layout, const DockHostPolicy &policy) {
    if (layout.version != 1) {
        return false;
    }
    if (!isFiniteInRange(layout.sizes.left, 100.0, 1600.0)
        || !isFiniteInRange(layout.sizes.right, 100.0, 1600.0)
        || !isFiniteInRange(layout.sizes.bottom, 80.0, 1000.0)) {
        return false;
    }
    if (layout.regions.size() != static_cast<size_t>(dockRegions().size())) {
        return false;
    }
    if (layout.hidden.size() > 512) {
        return false;
    }

    QSet<QString> panelIds;
    QSet<QString> groupIds;
    for (const QString &region : dockRegions()) {
        const auto it = layout.regions.find(region);
        if (it == layout.regions.end()) {
            return false;
        }
        const auto &groups = it->second;
        if (groups.size() > 128) {
            return false;
        }
        for (const DockGroupState &group : groups) {
            if (!isValidId(group.id) || groupIds.contains(group.id)) {
                return false;
            }
            groupIds.insert(group.id);
            if (group.panels.isEmpty() || group.panels.size() > 512) {
                return false;
            }
            if (!isValidId(group.activePanelId) || !group.panels.contains(group.activePanelId)) {
                return false;
            }
            if (group.weight.has_value() && !isFiniteInRange(*group.weight, 0.05, 20.0)) {
                return false;
            }
            for (const QString &panelId : group.panels) {
                if (!isValidId(panelId) || panelIds.contains(panelId)) {
                    return false;
                }
                panelIds.insert(panelId);
            }
        }
    }

    QSet<QString> hiddenSet;
    for (const QString &hiddenId : layout.hidden) {
        if (!isValidId(hiddenId) || hiddenSet.contains(hiddenId)) {
            return false;
        }
        hiddenSet.insert(hiddenId);
    }

    for (const QString &requiredId : policy.requiredPanels) {
        if (!panelIds.contains(requiredId) || hiddenSet.contains(requiredId)) {
            return false;
        }
    }

    return true;
}

bool sameDockLayout(const DockLayoutState &a, const DockLayoutState &b) {
    return a == b;
}

std::optional<DockLayoutState> parseDockLayoutJson(const QJsonValue &value) {
    return parseStrictLayoutJson(value);
}

DockLayoutState hydrateFromJson(const QJsonValue &value, const DockHostPolicy &policy) {
    const auto parsed = parseStrictLayoutJson(value);
    if (parsed.has_value() && isValid(*parsed, policy)) {
        return *parsed;
    }
    return createDockLayout(policy);
}

DockLayoutState hydrateFromJson(const QByteArray &json, const DockHostPolicy &policy) {
    QJsonParseError parseError{};
    const QJsonDocument doc = QJsonDocument::fromJson(json, &parseError);
    if (parseError.error != QJsonParseError::NoError || !doc.isObject()) {
        return createDockLayout(policy);
    }
    return hydrateFromJson(QJsonValue(doc.object()), policy);
}

QJsonObject serializeToJson(const DockLayoutState &layout) {
    QJsonObject regionsObj;
    for (const QString &region : dockRegions()) {
        QJsonArray groupsArr;
        const auto it = layout.regions.find(region);
        if (it != layout.regions.end()) {
            for (const DockGroupState &group : it->second) {
                QJsonObject groupObj;
                groupObj.insert(QStringLiteral("id"), group.id);
                QJsonArray panelsArr;
                for (const QString &panelId : group.panels) {
                    panelsArr.append(panelId);
                }
                groupObj.insert(QStringLiteral("panels"), panelsArr);
                groupObj.insert(QStringLiteral("activePanelId"), group.activePanelId);
                if (group.weight.has_value()) {
                    groupObj.insert(QStringLiteral("weight"), *group.weight);
                }
                groupsArr.append(groupObj);
            }
        }
        regionsObj.insert(region, groupsArr);
    }

    QJsonArray hiddenArr;
    for (const QString &hiddenId : layout.hidden) {
        hiddenArr.append(hiddenId);
    }

    QJsonObject sizesObj;
    sizesObj.insert(QStringLiteral("left"), layout.sizes.left);
    sizesObj.insert(QStringLiteral("right"), layout.sizes.right);
    sizesObj.insert(QStringLiteral("bottom"), layout.sizes.bottom);

    QJsonObject root;
    root.insert(QStringLiteral("version"), layout.version);
    root.insert(QStringLiteral("regions"), regionsObj);
    root.insert(QStringLiteral("hidden"), hiddenArr);
    root.insert(QStringLiteral("sizes"), sizesObj);
    return root;
}

QString serializeToJsonString(const DockLayoutState &layout) {
    return QString::fromUtf8(QJsonDocument(serializeToJson(layout)).toJson(QJsonDocument::Compact));
}

QString dockRegionOfGroup(const DockLayoutState &layout, const QString &groupId) {
    for (const QString &region : dockRegions()) {
        const auto it = layout.regions.find(region);
        if (it == layout.regions.end()) {
            continue;
        }
        for (const DockGroupState &group : it->second) {
            if (group.id == groupId) {
                return region;
            }
        }
    }
    return {};
}

const DockGroupState *dockGroupOfPanel(const DockLayoutState &layout, const QString &panelId) {
    for (const QString &region : dockRegions()) {
        const auto it = layout.regions.find(region);
        if (it == layout.regions.end()) {
            continue;
        }
        for (const DockGroupState &group : it->second) {
            if (group.panels.contains(panelId)) {
                return &group;
            }
        }
    }
    return nullptr;
}

QString uniqueDockGroupId(const DockLayoutState &layout, const QString &region) {
    QSet<QString> ids;
    for (const QString &reg : dockRegions()) {
        const auto it = layout.regions.find(reg);
        if (it == layout.regions.end()) {
            continue;
        }
        for (const DockGroupState &group : it->second) {
            ids.insert(group.id);
        }
    }
    int index = 0;
    QString candidate = region + QStringLiteral("-dock-") + QString::number(index);
    while (ids.contains(candidate)) {
        ++index;
        candidate = region + QStringLiteral("-dock-") + QString::number(index);
    }
    return candidate;
}

DockLayoutState registerMissingPanels(
    const DockLayoutState &layout,
    const std::vector<DockPanelMeta> &panels,
    const DockHostPolicy &policy,
    const QString &presetName) {
    const QStringList presetHidden = presetHiddenPanelsOf(presetName, policy);
    QSet<QString> placed;
    QSet<QString> groupIds;
    for (const QString &region : dockRegions()) {
        const auto it = layout.regions.find(region);
        if (it == layout.regions.end()) {
            continue;
        }
        for (const DockGroupState &group : it->second) {
            groupIds.insert(group.id);
            for (const QString &panelId : group.panels) {
                placed.insert(panelId);
            }
        }
    }

    DockLayoutState next = layout;
    bool changed = false;
    int nextGroup = 0;
    for (const DockPanelMeta &panel : panels) {
        if (!isValidId(panel.id) || placed.contains(panel.id)) {
            continue;
        }
        if (!isDockRegion(panel.defaultRegion)) {
            continue;
        }
        auto &entries = next.regions[panel.defaultRegion];
        QString groupId = panel.defaultRegion + QStringLiteral("-extension-") + QString::number(nextGroup);
        while (groupIds.contains(groupId)) {
            ++nextGroup;
            groupId = panel.defaultRegion + QStringLiteral("-extension-") + QString::number(nextGroup);
        }
        groupIds.insert(groupId);
        const auto neighbourIt = std::find_if(
            policy.panelNeighbours.begin(),
            policy.panelNeighbours.end(),
            [&panel](const auto &pair) { return pair.first == panel.id; });
        DockGroupState *neighbourGroup = neighbourIt != policy.panelNeighbours.end()
            ? mutableGroupOfPanel(next, neighbourIt->second)
            : nullptr;
        if (neighbourGroup != nullptr) {
            neighbourGroup->panels.insert(neighbourGroup->panels.indexOf(neighbourIt->second) + 1, panel.id);
        } else if (!entries.empty()) {
            entries.front().panels.append(panel.id);
        } else {
            entries.push_back(DockGroupState{groupId, {panel.id}, panel.id, std::nullopt});
        }
        placed.insert(panel.id);
        // A saved workspace gets the same answer its preset would give.
        if (presetHidden.contains(panel.id) && !next.hidden.contains(panel.id)) {
            next.hidden.append(panel.id);
        }
        changed = true;
    }

    if (!changed) {
        return layout;
    }
    return isValid(next, policy) ? next : layout;
}

DockLayoutState activatePanel(
    const DockLayoutState &layout,
    const QString &panelId,
    const DockHostPolicy &policy,
    QString *error) {
    const QString sourceRegion = findPanelSourceRegion(layout, panelId);
    if (sourceRegion.isEmpty()) {
        setError(error, capitalizeLabel(policy.editorLabel) + QStringLiteral(" panel ") + panelId + QStringLiteral(" has no layout placement"));
        return layout;
    }
    DockLayoutState next = layout;
    for (DockGroupState &group : next.regions[sourceRegion]) {
        if (group.panels.contains(panelId)) {
            group.activePanelId = panelId;
            break;
        }
    }
    return sameDockLayout(layout, next) ? layout : next;
}

DockLayoutState revealPanel(
    const DockLayoutState &layout,
    const QString &panelId,
    const DockHostPolicy &policy,
    QString *error) {
    const QString sourceRegion = findPanelSourceRegion(layout, panelId);
    if (sourceRegion.isEmpty()) {
        setError(error, capitalizeLabel(policy.editorLabel) + QStringLiteral(" panel ") + panelId + QStringLiteral(" has no layout placement"));
        return layout;
    }
    DockLayoutState next = layout;
    for (DockGroupState &group : next.regions[sourceRegion]) {
        if (group.panels.contains(panelId)) {
            group.activePanelId = panelId;
            break;
        }
    }
    next.hidden.removeAll(panelId);
    return sameDockLayout(layout, next) ? layout : next;
}

DockLayoutState hidePanel(
    const DockLayoutState &layout,
    const QString &panelId,
    const DockHostPolicy &policy,
    QString *error) {
    const QString sourceRegion = findPanelSourceRegion(layout, panelId);
    if (sourceRegion.isEmpty()) {
        setError(error, capitalizeLabel(policy.editorLabel) + QStringLiteral(" panel ") + panelId + QStringLiteral(" has no layout placement"));
        return layout;
    }
    if (policy.requiredPanels.contains(panelId) || layout.hidden.contains(panelId)) {
        return layout;
    }
    DockLayoutState next = layout;
    next.hidden.append(panelId);
    if (!isValid(next, policy)) {
        setError(error, QStringLiteral("Invalid dock layout after hide"));
        return layout;
    }
    return next;
}

DockLayoutState movePanel(
    const DockLayoutState &layout,
    const QString &panelId,
    const QString &region,
    const QString &groupId,
    int index,
    const DockHostPolicy &policy,
    const std::optional<DockMoveAnchor> &anchor,
    QString *error) {
    const QString sourceRegion = findPanelSourceRegion(layout, panelId);
    if (sourceRegion.isEmpty()) {
        setError(error, capitalizeLabel(policy.editorLabel) + QStringLiteral(" panel ") + panelId + QStringLiteral(" has no layout placement"));
        return layout;
    }
    if (!isDockRegion(region)) {
        setError(error, QStringLiteral("Invalid dock region"));
        return layout;
    }
    if (index < 0) {
        setError(error, QStringLiteral("Invalid panel insertion index"));
        return layout;
    }
    const QString existingTargetRegion = dockRegionOfGroup(layout, groupId);
    if (!existingTargetRegion.isEmpty() && existingTargetRegion != region) {
        setError(error, QStringLiteral("Dock group belongs to another region"));
        return layout;
    }

    const auto origRegIt = layout.regions.find(region);
    if (origRegIt != layout.regions.end()) {
        for (const DockGroupState &group : origRegIt->second) {
            if (group.id == groupId && group.panels.size() == 1 && group.panels.first() == panelId && index == 0) {
                return layout;
            }
        }
    }

    DockLayoutState next = layout;
    std::vector<DockGroupState> updatedSource;
    updatedSource.reserve(next.regions[sourceRegion].size());
    for (DockGroupState group : next.regions[sourceRegion]) {
        group.panels.removeAll(panelId);
        if (!group.panels.isEmpty()) {
            if (group.activePanelId == panelId) {
                group.activePanelId = group.panels.first();
            }
            updatedSource.push_back(std::move(group));
        }
    }
    next.regions[sourceRegion] = std::move(updatedSource);

    auto &targetEntries = next.regions[region];
    auto targetIt = std::find_if(targetEntries.begin(), targetEntries.end(), [&groupId](const DockGroupState &g) {
        return g.id == groupId;
    });
    const int targetLength = targetIt != targetEntries.end() ? static_cast<int>(targetIt->panels.size()) : 0;
    if (index > targetLength) {
        setError(error, QStringLiteral("Panel insertion index exceeds group length"));
        return layout;
    }

    if (targetIt != targetEntries.end()) {
        targetIt->panels.insert(index, panelId);
        targetIt->activePanelId = panelId;
    } else {
        DockGroupState created{groupId, {panelId}, panelId, std::nullopt};
        size_t insertPos = targetEntries.size();
        if (anchor.has_value()) {
            const auto anchorIt = std::find_if(
                targetEntries.begin(),
                targetEntries.end(),
                [&anchor](const DockGroupState &g) { return g.id == anchor->groupId; });
            if (anchorIt != targetEntries.end()) {
                const auto baseIdx = static_cast<size_t>(std::distance(targetEntries.begin(), anchorIt));
                insertPos = baseIdx + (anchor->side == QStringLiteral("after") ? 1U : 0U);
            }
        }
        targetEntries.insert(targetEntries.begin() + static_cast<std::ptrdiff_t>(insertPos), std::move(created));
    }

    if (!isValid(next, policy)) {
        setError(error, QStringLiteral("Invalid dock layout after move"));
        return layout;
    }
    return sameDockLayout(layout, next) ? layout : next;
}

DockLayoutState movePanelToRegion(
    const DockLayoutState &layout,
    const QString &panelId,
    const QString &region,
    const DockHostPolicy &policy,
    QString *error) {
    if (!isDockRegion(region)) {
        setError(error, QStringLiteral("Invalid dock region"));
        return layout;
    }
    const DockDropMove move = computeDockMoveToRegion(layout, panelId, region);
    return movePanel(layout, move.panelId, move.region, move.groupId, move.index, policy, move.anchor, error);
}

DockLayoutState resizeRegion(
    const DockLayoutState &layout,
    const QString &region,
    double size,
    const DockHostPolicy &policy,
    QString *error) {
    DockLayoutState next = layout;
    if (region == QStringLiteral("left")) {
        next.sizes.left = size;
    } else if (region == QStringLiteral("right")) {
        next.sizes.right = size;
    } else if (region == QStringLiteral("bottom")) {
        next.sizes.bottom = size;
    } else {
        setError(error, QStringLiteral("Invalid resizable dock region"));
        return layout;
    }
    if (!isValid(next, policy)) {
        setError(error, QStringLiteral("Invalid dock region size"));
        return layout;
    }
    return sameDockLayout(layout, next) ? layout : next;
}

DockLayoutState resizeGroups(
    const DockLayoutState &layout,
    const QString &region,
    const std::map<QString, double> &weights,
    const DockHostPolicy &policy,
    QString *error) {
    if (!isDockRegion(region)) {
        setError(error, QStringLiteral("Invalid dock region"));
        return layout;
    }
    DockLayoutState next = layout;
    for (DockGroupState &group : next.regions[region]) {
        const auto it = weights.find(group.id);
        if (it != weights.end()) {
            group.weight = it->second;
        }
    }
    if (!isValid(next, policy)) {
        setError(error, QStringLiteral("Invalid dock group weight"));
        return layout;
    }
    return sameDockLayout(layout, next) ? layout : next;
}

DockLayoutState resizeGroupPair(
    const DockLayoutState &layout,
    const QString &region,
    const QString &firstId,
    double firstWeight,
    const QString &secondId,
    double secondWeight,
    const DockHostPolicy &policy,
    QString *error) {
    return resizeGroups(
        layout,
        region,
        {{firstId, firstWeight}, {secondId, secondWeight}},
        policy,
        error);
}

DockLayoutState applyPreset(
    const DockLayoutState &layout,
    const QString &name,
    const DockHostPolicy &policy,
    QString *error) {
    DockLayoutState preset = createDockLayout(policy, name);
    if (!isValid(preset, policy)) {
        setError(error, QStringLiteral("Invalid preset layout"));
        return layout;
    }

    QSet<QString> builtInIds;
    QSet<QString> groupIds;
    for (const QString &region : dockRegions()) {
        for (const DockGroupState &group : preset.regions[region]) {
            groupIds.insert(group.id);
            for (const QString &panelId : group.panels) {
                builtInIds.insert(panelId);
            }
        }
    }

    int nextGroup = 0;
    for (const QString &region : dockRegions()) {
        const auto priorIt = layout.regions.find(region);
        if (priorIt == layout.regions.end()) {
            continue;
        }
        for (const DockGroupState &prior : priorIt->second) {
            QStringList extraPanels;
            for (const QString &panelId : prior.panels) {
                if (!builtInIds.contains(panelId)) {
                    extraPanels.append(panelId);
                }
            }
            if (extraPanels.isEmpty()) {
                continue;
            }
            auto &presetEntries = preset.regions[region];
            auto sameGroupIt = std::find_if(presetEntries.begin(), presetEntries.end(), [&prior](const DockGroupState &g) {
                return g.id == prior.id;
            });
            if (sameGroupIt != presetEntries.end()) {
                sameGroupIt->panels.append(extraPanels);
                continue;
            }
            QString groupId = prior.id;
            while (groupIds.contains(groupId)) {
                groupId = QStringLiteral("preset-extension-") + QString::number(nextGroup);
                ++nextGroup;
            }
            groupIds.insert(groupId);
            const QString activeId = extraPanels.contains(prior.activePanelId) ? prior.activePanelId : extraPanels.first();
            presetEntries.push_back(DockGroupState{groupId, extraPanels, activeId, std::nullopt});
        }
    }

    placeBesideNeighbours(preset, policy);

    for (const QString &hiddenId : layout.hidden) {
        if (!builtInIds.contains(hiddenId) && !preset.hidden.contains(hiddenId)) {
            preset.hidden.append(hiddenId);
        }
    }
    for (const QString &hiddenId : presetHiddenPanelsOf(name, policy)) {
        if (dockGroupOfPanel(preset, hiddenId) != nullptr && !preset.hidden.contains(hiddenId)) {
            preset.hidden.append(hiddenId);
        }
    }

    if (!isValid(preset, policy)) {
        setError(error, QStringLiteral("Invalid preset layout with extensions"));
        return layout;
    }
    return sameDockLayout(layout, preset) ? layout : preset;
}

QStringList presetOwnedHidden(const QString &name, const DockHostPolicy &policy) {
    QStringList owned = createDockLayout(policy, name).hidden;
    for (const QString &id : presetHiddenPanelsOf(name, policy)) {
        if (!owned.contains(id)) {
            owned.append(id);
        }
    }
    return owned;
}

DockLayoutState leavePreset(const DockLayoutState &layout, const QString &name, const DockHostPolicy &policy) {
    const QStringList owned = presetOwnedHidden(name, policy);
    DockLayoutState next = layout;
    next.hidden.removeIf([&owned](const QString &id) { return owned.contains(id); });
    return next;
}

DockLayoutState applyDockAction(
    const DockLayoutState &layout,
    const QJsonObject &action,
    const DockHostPolicy &policy,
    QString *error) {
    const QString type = action.value(QStringLiteral("type")).toString();
    const QString panelId = action.value(QStringLiteral("panelId")).toString();
    const QString region = action.value(QStringLiteral("region")).toString();
    if (type == QStringLiteral("preset")) {
        return applyPreset(layout, action.value(QStringLiteral("name")).toString(), policy, error);
    }
    if (type == QStringLiteral("resize")) {
        const QJsonValue size = action.value(QStringLiteral("size"));
        if (!size.isDouble()) {
            setError(error, QStringLiteral("Invalid dock region size"));
            return layout;
        }
        return resizeRegion(layout, region, size.toDouble(), policy, error);
    }
    if (type == QStringLiteral("resizeGroups")) {
        std::map<QString, double> weights;
        const QJsonObject weightsObj = action.value(QStringLiteral("weights")).toObject();
        for (auto it = weightsObj.constBegin(); it != weightsObj.constEnd(); ++it) {
            weights.emplace(it.key(), it.value().toDouble(-1.0));
        }
        return resizeGroups(layout, region, weights, policy, error);
    }
    if (type == QStringLiteral("hide")) {
        return hidePanel(layout, panelId, policy, error);
    }
    if (type == QStringLiteral("activate")) {
        return activatePanel(layout, panelId, policy, error);
    }
    if (type == QStringLiteral("reveal")) {
        return revealPanel(layout, panelId, policy, error);
    }
    if (type == QStringLiteral("move")) {
        const QJsonValue indexVal = action.value(QStringLiteral("index"));
        const double indexDouble = indexVal.toDouble(-1.0);
        if (!indexVal.isDouble() || std::floor(indexDouble) != indexDouble || indexDouble < 0.0
            || indexDouble > 1.0e6) {
            setError(error, QStringLiteral("Invalid panel insertion index"));
            return layout;
        }
        std::optional<DockMoveAnchor> anchor;
        const QJsonValue anchorVal = action.value(QStringLiteral("anchor"));
        if (anchorVal.isObject()) {
            const QJsonObject anchorObj = anchorVal.toObject();
            anchor = DockMoveAnchor{
                anchorObj.value(QStringLiteral("groupId")).toString(),
                anchorObj.value(QStringLiteral("side")).toString()};
        }
        return movePanel(
            layout,
            panelId,
            region,
            action.value(QStringLiteral("groupId")).toString(),
            static_cast<int>(indexDouble),
            policy,
            anchor,
            error);
    }
    setError(error, QStringLiteral("Unknown dock action type: ") + type);
    return layout;
}

std::optional<DockDropMove> computeDockDropMove(
    const DockLayoutState &layout,
    const QString &panelId,
    const QString &kind,
    const QString &region,
    const QString &groupId,
    const QString &zone,
    int tabIndex,
    const std::function<bool(const QString &)> &isVisible) {
    if (!isDockRegion(region)) {
        return std::nullopt;
    }
    if (kind == QStringLiteral("region")) {
        return DockDropMove{panelId, region, uniqueDockGroupId(layout, region), 0, std::nullopt};
    }

    const auto regIt = layout.regions.find(region);
    if (regIt == layout.regions.end()) {
        return std::nullopt;
    }
    const auto groupIt = std::find_if(regIt->second.begin(), regIt->second.end(), [&groupId](const DockGroupState &g) {
        return g.id == groupId;
    });
    if (groupIt == regIt->second.end()) {
        return std::nullopt;
    }
    const DockGroupState &group = *groupIt;

    QStringList others;
    for (const QString &id : group.panels) {
        if (id != panelId) {
            others.append(id);
        }
    }

    if (kind == QStringLiteral("tab") || zone == QStringLiteral("center")) {
        if (kind != QStringLiteral("tab") && group.panels.contains(panelId)) {
            return std::nullopt;
        }
        QStringList shown;
        for (const QString &id : others) {
            if (!isVisible || isVisible(id)) {
                shown.append(id);
            }
        }
        const int requested = kind == QStringLiteral("tab")
            ? std::clamp(tabIndex, 0, static_cast<int>(shown.size()))
            : static_cast<int>(shown.size());
        int index = static_cast<int>(others.size());
        if (requested < shown.size()) {
            index = static_cast<int>(others.indexOf(shown.at(requested)));
        } else if (requested - 1 >= 0 && requested - 1 < shown.size()) {
            index = static_cast<int>(others.indexOf(shown.at(requested - 1))) + 1;
        }
        if (group.panels.indexOf(panelId) == index && others.size() == group.panels.size() - 1) {
            return std::nullopt;
        }
        return DockDropMove{panelId, region, group.id, index, std::nullopt};
    }

    if (others.isEmpty()) {
        return std::nullopt;
    }
    const QString side = (zone == QStringLiteral("top") || zone == QStringLiteral("left"))
        ? QStringLiteral("before")
        : QStringLiteral("after");
    return DockDropMove{
        panelId,
        region,
        uniqueDockGroupId(layout, region),
        0,
        DockMoveAnchor{group.id, side}};
}

DockDropMove computeDockMoveToRegion(
    const DockLayoutState &layout,
    const QString &panelId,
    const QString &region) {
    const auto regIt = layout.regions.find(region);
    if (regIt == layout.regions.end() || regIt->second.empty()) {
        return DockDropMove{panelId, region, uniqueDockGroupId(layout, region), 0, std::nullopt};
    }
    const DockGroupState &first = regIt->second.front();
    int othersCount = 0;
    for (const QString &id : first.panels) {
        if (id != panelId) {
            ++othersCount;
        }
    }
    return DockDropMove{panelId, region, first.id, othersCount, std::nullopt};
}
