#pragma once

#include "DockLayoutModel.h"

#include <QAbstractListModel>
#include <QObject>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>
#include <QtQmlIntegration/qqmlintegration.h>
#include <map>
#include <optional>
#include <vector>

// UI thread only.
// Row-level list model of registered dock panels for layout menus and panels lists.
class DockPanelListModel : public QAbstractListModel {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("Owned by DockLayoutStore")

public:
    enum Role {
        PanelIdRole = Qt::UserRole + 1,
        TitleRole,
        IconRole,
        DefaultRegionRole,
        HiddenRole,
        ClosableRole,
        AvailableRole,
    };

    struct Row {
        QString panelId;
        QString title;
        QString icon;
        QString defaultRegion;
        bool hidden = false;
        bool closable = true;
        bool available = true;

        bool operator==(const Row &other) const = default;
    };

    explicit DockPanelListModel(QObject *parent = nullptr);

    int rowCount(const QModelIndex &parent = {}) const override;
    QVariant data(const QModelIndex &index, int role) const override;
    QHash<int, QByteArray> roleNames() const override;

    void syncRows(std::vector<Row> nextRows);

private:
    std::vector<Row> m_rows;
};

// UI thread only.
// Stateful Qt Quick store wrapping DockLayoutModel with typed scalar/list queries,
// workspace switching, resize transactions, and optional host persistence callbacks.
class DockLayoutStore : public QObject {
    Q_OBJECT
    QML_ELEMENT

    Q_PROPERTY(QString workspace READ workspace NOTIFY workspaceChanged)
    Q_PROPERTY(QStringList workspaces READ workspaces NOTIFY policyChanged)
    Q_PROPERTY(int layoutEpoch READ layoutEpoch NOTIFY layoutEpochChanged)
    Q_PROPERTY(int layoutRevision READ layoutRevision NOTIFY layoutRevisionChanged)
    Q_PROPERTY(QString editorLabel READ editorLabel NOTIFY policyChanged)
    Q_PROPERTY(double requestedLeft READ requestedLeft NOTIFY sizesChanged)
    Q_PROPERTY(double requestedRight READ requestedRight NOTIFY sizesChanged)
    Q_PROPERTY(double requestedBottom READ requestedBottom NOTIFY sizesChanged)
    Q_PROPERTY(double bottomMaxRatio READ bottomMaxRatio NOTIFY policyChanged)
    Q_PROPERTY(DockPanelListModel *panelsModel READ panelsModel CONSTANT)
    // Session-only: panels the host leaves out of the current layout without changing it.
    Q_PROPERTY(QStringList suppressedIds READ suppressedIds WRITE setSuppressedIds NOTIFY suppressedIdsChanged)

public:
    explicit DockLayoutStore(QObject *parent = nullptr);

    void setPolicy(DockHostPolicy policy);
    void registerPanels(std::vector<DockPanelMeta> panels);

    const DockLayoutState &layoutState() const { return m_layout; }
    const DockHostPolicy &policy() const { return m_policy; }

    QString workspace() const { return m_workspace; }
    QStringList workspaces() const { return m_policy.presets; }
    int layoutEpoch() const { return m_layoutEpoch; }
    int layoutRevision() const { return m_layoutRevision; }
    QString editorLabel() const { return m_policy.editorLabel; }
    double requestedLeft() const { return m_layout.sizes.left; }
    double requestedRight() const { return m_layout.sizes.right; }
    double requestedBottom() const { return m_layout.sizes.bottom; }
    double bottomMaxRatio() const { return m_policy.bottomMaxRatio; }
    DockPanelListModel *panelsModel() { return &m_panelsModel; }
    // The current layout in the web DockLayout JSON shape, for C++ callers and tests.
    // QML reads exportLayoutJson().
    QVariantMap layout() const;
    QStringList suppressedIds() const { return m_suppressedIds; }
    void setSuppressedIds(const QStringList &ids);

    // Registers panels from QML: a list of maps with id, title, icon and defaultRegion.
    Q_INVOKABLE void registerPanels(const QVariantList &panels);
    // Applies one web DockLayoutAction map. Returns true when the layout changed.
    Q_INVOKABLE bool dispatch(const QVariantMap &action);
    // True for a registered (or available) panel the host does not suppress.
    Q_INVOKABLE bool canShowPanel(const QString &id) const;

    Q_INVOKABLE void registerPanel(
        const QString &id,
        const QString &title,
        const QString &icon,
        const QString &defaultRegion);

    Q_INVOKABLE double displaySideSize(double viewportWidth, double requested) const;
    Q_INVOKABLE double displayBottomSize(double viewportHeight, double requested) const;

    Q_INVOKABLE void setAvailableIds(const QStringList &ids);
    Q_INVOKABLE QStringList availableIds() const;

    Q_INVOKABLE bool isPanelShown(const QString &id) const;
    Q_INVOKABLE bool isPanelHidden(const QString &id) const;
    Q_INVOKABLE bool isPanelClosable(const QString &id) const;
    Q_INVOKABLE QString panelTitle(const QString &id) const;
    Q_INVOKABLE QString panelIcon(const QString &id) const;

    Q_INVOKABLE QStringList visibleGroupIds(const QString &region, const QString &maximizedGroup = QString()) const;
    Q_INVOKABLE bool regionHasVisiblePanels(const QString &region) const;
    Q_INVOKABLE bool isGroupVisible(const QString &groupId) const;
    Q_INVOKABLE QStringList visiblePanels(const QString &maximizedGroup = QString()) const;

    Q_INVOKABLE QStringList eligiblePanels(const QString &groupId) const;
    Q_INVOKABLE QString activePanelOfGroup(const QString &groupId) const;
    Q_INVOKABLE QString groupIdOfPanel(const QString &panelId) const;
    Q_INVOKABLE QString regionOfGroup(const QString &groupId) const;
    Q_INVOKABLE double groupWeight(const QString &groupId) const;
    Q_INVOKABLE double totalGroupWeight(const QString &region, const QString &maximizedGroup = QString()) const;
    Q_INVOKABLE int panelIndexInGroup(const QString &groupId, const QString &panelId) const;

    Q_INVOKABLE bool activatePanel(const QString &id);
    Q_INVOKABLE bool revealPanel(const QString &id);
    Q_INVOKABLE bool hidePanel(const QString &id);
    Q_INVOKABLE bool movePanelToRegion(const QString &id, const QString &region);
    Q_INVOKABLE bool movePanelTab(const QString &id, const QString &region, const QString &groupId, int index);
    Q_INVOKABLE bool splitPanelZone(const QString &id, const QString &region, const QString &groupId, const QString &zone);

    Q_INVOKABLE void resizeRegion(const QString &region, double size, double width, double height);
    Q_INVOKABLE void resizeGroupPair(
        const QString &region,
        const QString &firstId,
        double firstWeight,
        const QString &secondId,
        double secondWeight);
    Q_INVOKABLE void beginResize();
    Q_INVOKABLE void finishResize(bool canceled);

    Q_INVOKABLE void switchWorkspace(int index);
    Q_INVOKABLE void resetWorkspace();

    Q_INVOKABLE QString exportLayoutJson() const;

signals:
    void workspaceChanged();
    void policyChanged();
    void layoutEpochChanged();
    void layoutRevisionChanged();
    void sizesChanged();
    void availableIdsChanged();
    void suppressedIdsChanged();

private:
    bool isPanelAvailable(const QString &id) const;
    const DockGroupState *findGroup(const QString &groupId) const;
    bool commitLayout(const DockLayoutState &next, bool isResizeMutation);
    void loadFromPersistence();
    void saveToPersistence();
    void syncPanelsModel();
    DockLayoutState focusPresetPanel(const DockLayoutState &layout, const QString &preset) const;

    DockHostPolicy m_policy;
    DockLayoutState m_layout;
    std::optional<DockLayoutState> m_resizeStart;
    QString m_workspace;
    std::map<QString, DockLayoutState> m_workspaces;
    std::vector<DockPanelMeta> m_panels;
    QStringList m_availableIds;
    QStringList m_suppressedIds;
    bool m_hasExplicitAvailableIds = false;
    int m_layoutEpoch = 0;
    int m_layoutRevision = 0;
    DockPanelListModel m_panelsModel;
};
