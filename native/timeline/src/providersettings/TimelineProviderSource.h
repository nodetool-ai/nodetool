#pragma once

#include "ProviderSettingsSource.h"
#include "server/ServerSource.h"
#include "server/TimelineHost.h"

#include <QJsonObject>
#include <QtQmlIntegration/qqmlintegration.h>

#include <functional>
#include <memory>
#include <optional>

// The timeline's provider services for NodeTool.ProviderSettings. It resolves,
// in order: the TimelineHost installed on its QML engine, the engine's local
// Settings and Secrets, the process-wide active TimelineHost, and a remote
// host that it opens for the active server target or NODETOOL_SERVER_URL.
//
// UI thread only. The remote host it opens is retired on the UI thread when
// the target changes and in the destructor.
class TimelineProviderSource : public ProviderSettingsSource {
    Q_OBJECT
    QML_ELEMENT
public:
    using Call = std::function<nt::server::RpcResult(bool, const QString&, const QJsonObject&)>;

    explicit TimelineProviderSource(QObject* parent = nullptr);
    ~TimelineProviderSource() override;
    Q_DISABLE_COPY_MOVE(TimelineProviderSource)

    QString contextKey() const override;
    ProviderBackends backends() override;
    QString unavailableMessage() const override;

    // Test dependency injection: inject a TimelineHost (Local Datastore or Remote),
    // explicit Settings/Secrets facades, a SaveTarget, or a tRPC test hook.
    void setHostForTest(std::shared_ptr<nt::server::TimelineHost> host);
    void setBackendsForTest(std::shared_ptr<nodetool::Settings> settings,
                            std::shared_ptr<nodetool::Secrets> secrets);
    void setCallForTest(Call call);
    void setTargetForTest(const nt::server::SaveTarget& target);

private:
    std::optional<nt::server::SaveTarget> currentTarget() const;
    void retireRemoteHost();

    std::optional<nt::server::SaveTarget> m_testTarget;
    // Shared: the host is also owned by the facades and sessions it hands out.
    std::shared_ptr<nt::server::TimelineHost> m_testHost;
    std::shared_ptr<nt::server::TimelineHost> m_remoteHost;
    QString m_remoteHostKey;
    std::shared_ptr<nodetool::Settings> m_testSettings;
    std::shared_ptr<nodetool::Secrets> m_testSecrets;
    Call m_call;
    // Shared with the call closures, which the server facades keep after a reload.
    std::shared_ptr<nodetool::Lane> m_testLane;
};
