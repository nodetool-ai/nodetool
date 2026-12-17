#pragma once

#include <QByteArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QString>
#include <QStringList>
#include <functional>
#include <map>
#include <optional>
#include <utility>
#include <vector>

// Pure value types and layout transitions for NodeTool.Dock.
// Thread-safe value semantics: no shared mutable state and no QObject affinity.

struct DockGroupState {
    QString id;
    QStringList panels;
    QString activePanelId;
    std::optional<double> weight;

    bool operator==(const DockGroupState &other) const = default;
};

struct DockSizes {
    double left = 280.0;
    double right = 340.0;
    double bottom = 240.0;

    bool operator==(const DockSizes &other) const = default;
};

struct DockLayoutState {
    int version = 1;
    std::map<QString, std::vector<DockGroupState>> regions;
    QStringList hidden;
    DockSizes sizes;

    bool operator==(const DockLayoutState &other) const = default;
};

struct DockPanelMeta {
    QString id;
    QString title;
    QString icon;
    QString defaultRegion;

    bool operator==(const DockPanelMeta &other) const = default;
};

struct DockMoveAnchor {
    QString groupId;
    QString side; // "before" or "after"

    bool operator==(const DockMoveAnchor &other) const = default;
};

struct DockDropMove {
    QString panelId;
    QString region;
    QString groupId;
    int index = 0;
    std::optional<DockMoveAnchor> anchor;

    bool operator==(const DockDropMove &other) const = default;
};

struct DockHostPolicy {
    QString editorLabel;
    QString persistKeyPrefix;
    QStringList requiredPanels;
    QStringList presets;
    double bottomMaxRatio = 0.50;
    std::function<DockLayoutState(const QString &name)> createPreset;
    std::function<QByteArray(const QString &key)> loadPersisted;
    std::function<void(const QString &key, const QByteArray &data)> savePersisted;
    // Panel and the neighbour tab it docks beside, in application order. A newly
    // registered panel joins its neighbour's group right after it, and a preset
    // keeps a pair that shares a group adjacent.
    std::vector<std::pair<QString, QString>> panelNeighbours;
    // Panels a preset hides whenever the layout places them, including panels
    // registered after the preset was applied.
    std::function<QStringList(const QString &name)> presetHiddenPanels;
    // The panel a preset reveals when a fresh copy of it meets that panel's registration.
    std::map<QString, QString> presetFocusPanels;
};

const QStringList &dockRegions();
bool isDockRegion(const QString &region);

DockHostPolicy makeGameDockPolicy();
DockLayoutState createDockLayout(const DockHostPolicy &policy, const QString &presetName = QString());

bool isValid(const DockLayoutState &layout, const DockHostPolicy &policy);
bool sameDockLayout(const DockLayoutState &a, const DockLayoutState &b);

// Strict schema parse without validation against a policy or a fallback.
std::optional<DockLayoutState> parseDockLayoutJson(const QJsonValue &value);
DockLayoutState hydrateFromJson(const QJsonValue &value, const DockHostPolicy &policy);
DockLayoutState hydrateFromJson(const QByteArray &json, const DockHostPolicy &policy);
QJsonObject serializeToJson(const DockLayoutState &layout);
QString serializeToJsonString(const DockLayoutState &layout);

QString dockRegionOfGroup(const DockLayoutState &layout, const QString &groupId);
const DockGroupState *dockGroupOfPanel(const DockLayoutState &layout, const QString &panelId);
QString uniqueDockGroupId(const DockLayoutState &layout, const QString &region);

// presetName selects the policy's presetHiddenPanels for newly placed panels.
DockLayoutState registerMissingPanels(
    const DockLayoutState &layout,
    const std::vector<DockPanelMeta> &panels,
    const DockHostPolicy &policy,
    const QString &presetName = QString());

DockLayoutState activatePanel(
    const DockLayoutState &layout,
    const QString &panelId,
    const DockHostPolicy &policy,
    QString *error = nullptr);

DockLayoutState revealPanel(
    const DockLayoutState &layout,
    const QString &panelId,
    const DockHostPolicy &policy,
    QString *error = nullptr);

DockLayoutState hidePanel(
    const DockLayoutState &layout,
    const QString &panelId,
    const DockHostPolicy &policy,
    QString *error = nullptr);

DockLayoutState movePanel(
    const DockLayoutState &layout,
    const QString &panelId,
    const QString &region,
    const QString &groupId,
    int index,
    const DockHostPolicy &policy,
    const std::optional<DockMoveAnchor> &anchor = std::nullopt,
    QString *error = nullptr);

DockLayoutState movePanelToRegion(
    const DockLayoutState &layout,
    const QString &panelId,
    const QString &region,
    const DockHostPolicy &policy,
    QString *error = nullptr);

DockLayoutState resizeRegion(
    const DockLayoutState &layout,
    const QString &region,
    double size,
    const DockHostPolicy &policy,
    QString *error = nullptr);

DockLayoutState resizeGroups(
    const DockLayoutState &layout,
    const QString &region,
    const std::map<QString, double> &weights,
    const DockHostPolicy &policy,
    QString *error = nullptr);

DockLayoutState resizeGroupPair(
    const DockLayoutState &layout,
    const QString &region,
    const QString &firstId,
    double firstWeight,
    const QString &secondId,
    double secondWeight,
    const DockHostPolicy &policy,
    QString *error = nullptr);

DockLayoutState applyPreset(
    const DockLayoutState &layout,
    const QString &name,
    const DockHostPolicy &policy,
    QString *error = nullptr);

// The hidden entries a preset owns: its own hidden list and its presetHiddenPanels.
QStringList presetOwnedHidden(const QString &name, const DockHostPolicy &policy);

// Drops the hidden entries the preset `name` owns, so a workspace's choices
// do not carry into the next preset applied to the layout.
DockLayoutState leavePreset(const DockLayoutState &layout, const QString &name, const DockHostPolicy &policy);

// Applies one web DockLayoutAction (`activate`, `reveal`, `hide`, `move`,
// `resize`, `resizeGroups`, `preset`) given as JSON. On a rejected action it
// sets error and returns layout unchanged.
DockLayoutState applyDockAction(
    const DockLayoutState &layout,
    const QJsonObject &action,
    const DockHostPolicy &policy,
    QString *error = nullptr);

std::optional<DockDropMove> computeDockDropMove(
    const DockLayoutState &layout,
    const QString &panelId,
    const QString &kind,
    const QString &region,
    const QString &groupId,
    const QString &zone,
    int tabIndex,
    const std::function<bool(const QString &)> &isVisible);

DockDropMove computeDockMoveToRegion(
    const DockLayoutState &layout,
    const QString &panelId,
    const QString &region);
