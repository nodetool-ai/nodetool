#include "server/TimelineMediaHost.h"

#include "server/CacheRoot.h"
#include "server/ServerSource.h"
#include "server/TimelineHost.h"

#include <QCoreApplication>
#include <QObject>
#include <QThread>

#include <utility>

namespace nt::server {
namespace {

constexpr QLatin1StringView kActiveHostObjectName("nt-active-timeline-host");
constexpr QLatin1StringView kActiveHostSignalsName("nt-active-host-signals");

// UI thread only. Owned by QCoreApplication::instance().
class ActiveTimelineHostHolder final : public QObject {
public:
    ActiveTimelineHostHolder(std::shared_ptr<TimelineHost> host, QObject* parent)
        : QObject(parent), m_host(std::move(host)) {
        setObjectName(kActiveHostObjectName);
    }

    const std::shared_ptr<TimelineHost>& host() const noexcept { return m_host; }
    void setHost(std::shared_ptr<TimelineHost> host) { m_host = std::move(host); }

private:
    // Shared with controllers (AutosaveController, MediaHost, QML context).
    std::shared_ptr<TimelineHost> m_host;
};

// UI thread only, like the MediaHostSource closure that holds it.
struct ServerMediaState {
    QString cacheRoot;
    QString key;
    // Shared with consumers that outlive this cached handle.
    std::shared_ptr<TimelineHost> host;

    ServerMediaState() = default;
    ServerMediaState(const ServerMediaState&) = delete;
    ServerMediaState& operator=(const ServerMediaState&) = delete;
    ServerMediaState(ServerMediaState&&) = delete;
    ServerMediaState& operator=(ServerMediaState&&) = delete;
    ~ServerMediaState() {
        if (host) {
            retireTimelineHostAsync(std::move(host));
        }
    }
};

}  // namespace

bool matchesTarget(const TimelineHost& host, const SaveTarget& target) {
    return host.isLocal() || hostMatchesRemoteTarget(host, target.server, target.token, target.expectedInstance);
}

ActiveHostSignals* activeHostSignals() {
    auto* app = QCoreApplication::instance();
    if (!app) { return nullptr; }
    Q_ASSERT(QThread::isMainThread());
    if (auto* existing = app->findChild<ActiveHostSignals*>(kActiveHostSignalsName, Qt::FindDirectChildrenOnly)) {
        return existing;
    }
    auto* created = new ActiveHostSignals(app);  // NOLINT(cppcoreguidelines-owning-memory): parented to QCoreApplication
    created->setObjectName(kActiveHostSignalsName);
    return created;
}

void setActiveTimelineHost(std::shared_ptr<TimelineHost> host) {
    auto* app = QCoreApplication::instance();
    if (!app) { return; }
    Q_ASSERT(QThread::isMainThread());
    if (auto* existing = app->findChild<QObject*>(kActiveHostObjectName, Qt::FindDirectChildrenOnly)) {
        auto* holder = static_cast<ActiveTimelineHostHolder*>(existing);
        if (holder->host() == host) { return; }
        holder->setHost(std::move(host));
        emit activeHostSignals()->servicesChanged();
        return;
    }
    if (!host) { return; }
    // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to QCoreApplication
    new ActiveTimelineHostHolder(std::move(host), app);
    emit activeHostSignals()->servicesChanged();
}

std::shared_ptr<TimelineHost> activeTimelineHost() {
    auto* app = QCoreApplication::instance();
    if (!app) { return {}; }
    if (auto* existing = app->findChild<QObject*>(kActiveHostObjectName, Qt::FindDirectChildrenOnly)) {
        return static_cast<ActiveTimelineHostHolder*>(existing)->host();
    }
    return {};
}

void clearActiveTimelineHost() {
    setActiveTimelineHost({});
}

MediaHostSource mediaHostFor(std::shared_ptr<TimelineHost> host) {
    return [host = std::move(host)]() -> std::shared_ptr<nodetool::MediaStore> {
        return host ? host->media() : std::shared_ptr<nodetool::MediaStore>{};
    };
}

MediaHostSource serverMediaHost(QString cacheRoot) {
    // Copies of the source share one cached remote TimelineHost, so state is shared.
    auto state = std::make_shared<ServerMediaState>();
    state->cacheRoot = std::move(cacheRoot);
    return [state]() -> std::shared_ptr<nodetool::MediaStore> {
        Q_ASSERT(QThread::isMainThread());
        const auto target = serverSaveTarget();
        if (auto active = activeTimelineHost()) {
            if (active->isLocal() || !target || matchesTarget(*active, *target)) {
                return active->media();
            }
        }
        if (!target) { return {}; }
        const auto key = target->server.toString() + u'\n' + target->token + u'\n' + target->expectedInstance;
        if (state->host && state->key == key) { return state->host->media(); }
        RemoteHostOptions options;
        options.baseUrl = target->server;
        options.token = target->token;
        options.accountKey = userKeyFor({}, target->token);
        options.expectedInstance = target->expectedInstance;
        options.cacheRoot = state->cacheRoot;
        auto opened = TimelineHost::openRemote(std::move(options));
        if (!opened) { return {}; }
        if (state->host) {
            retireTimelineHostAsync(std::move(state->host));
        }
        state->key = key;
        state->host = std::move(opened).value();
        return state->host->media();
    };
}

}  // namespace nt::server
