#pragma once

#include "ProviderSettingsSource.h"

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>

#include <QJsonArray>
#include <QJsonObject>
#include <QMap>
#include <QObject>
#include <QPointer>
#include <QTimer>
#include <QVariantList>
#include <QtQmlIntegration/qqmlintegration.h>

#include <functional>
#include <memory>
#include <optional>
#include <vector>

// The provider and API key editor over the services of a ProviderSettingsSource.
// UI thread only. Asynchronous Settings, Secrets, and tRPC operations execute
// on backend lanes and deliver results back through m_receiver.
// Destroying ProviderSettings closes the receiver and cancels all in-flight tasks.
class ProviderSettings : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(QVariantList fields READ fields NOTIFY fieldsChanged)
    Q_PROPERTY(QVariantList providers READ providers NOTIFY fieldsChanged)
    Q_PROPERTY(QStringList groups READ groups NOTIFY fieldsChanged)
    Q_PROPERTY(QString selectedGroup READ selectedGroup NOTIFY fieldsChanged)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(bool dirty READ dirty NOTIFY changed)
    Q_PROPERTY(QString message READ message NOTIFY changed)
    Q_PROPERTY(QString testMessage READ testMessage NOTIFY changed)
    // Not owned. The host keeps it alive while the controller uses it.
    Q_PROPERTY(ProviderSettingsSource* source READ source WRITE setSource NOTIFY sourceChanged)
public:
    explicit ProviderSettings(QObject* parent = nullptr);
    ~ProviderSettings() override;
    Q_DISABLE_COPY_MOVE(ProviderSettings)

    QVariantList fields() const;
    QVariantList providers() const { return m_providers; }
    QStringList groups() const { return m_groups; }
    QString selectedGroup() const { return m_group; }
    bool busy() const { return m_busy; }
    bool dirty() const { return !m_drafts.isEmpty(); }
    QString message() const { return m_message; }
    QString testMessage() const { return m_testMessage; }
    ProviderSettingsSource* source() const { return m_source; }
    void setSource(ProviderSettingsSource* source);

    Q_INVOKABLE void reload();
    Q_INVOKABLE void draft(const QString& key, const QString& value);
    Q_INVOKABLE void selectGroup(const QString& group);
    Q_INVOKABLE void save();
    Q_INVOKABLE void remove(const QString& key);
    Q_INVOKABLE void test(const QString& key);
    Q_INVOKABLE void checkModels();
    Q_INVOKABLE void discard();

signals:
    void changed();
    void fieldsChanged();
    void draftsCleared();
    void sourceChanged();

private:
    class UiReceiver;
    using ActiveBackends = ProviderBackends;

    QString contextFingerprint() const;
    bool syncContext();
    ActiveBackends resolveBackends();
    QString unavailableMessage() const;
    static nodetool::Op<std::string> callTrpc(const ActiveBackends& backends, std::string procedure,
                                       std::string inputJson, bool mutation);
    void cancelTasks();
    void failError(const nodetool::Error& error, const QString& procedure = {});
    void applyLoadedCatalog(const QJsonArray& settingsRows,
                            const std::vector<nodetool::SecretInfo>& secretInfos,
                            const std::optional<QJsonArray>& providerCatalog,
                            const std::optional<QJsonArray>& rawSecretRows,
                            bool localMode);
    QJsonObject definition(const QString& key) const;

    QString m_contextKey;
    QPointer<ProviderSettingsSource> m_source;

    // Shared with backend ops so completions posted after destruction are dropped safely.
    std::shared_ptr<UiReceiver> m_receiver;
    std::vector<nodetool::Task> m_tasks;

    QTimer m_contextTimer;
    quint64 m_epoch = 0;
    bool m_busy = false;
    QJsonArray m_settings;
    QJsonObject m_secrets;
    QMap<QString, QStringList> m_groupKeys;
    QMap<QString, QString> m_providerIds;
    QMap<QString, QString> m_drafts;
    QVariantList m_providers;
    QStringList m_groups;
    QString m_group, m_message, m_testMessage;
};
