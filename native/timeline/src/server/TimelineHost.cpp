#include "server/TimelineHost.h"

#include "server/CacheRoot.h"
#include "server/sync/ResourceChangeClient.h"

#include <utility>

namespace nt::server {

void retireTimelineHostAsync(std::shared_ptr<TimelineHost> host) {
    nodetool::app::retireAsync(std::move(host));
}

bool hostMatchesRemoteTarget(const TimelineHost& host, const QUrl& baseUrl, const QString& token,
                             const QString& expectedInstance) {
    return nodetool::app::hostMatchesRemoteTarget(*host.appHost(), baseUrl, token, expectedInstance);
}

QString localDatastoreKey(const TimelineHost& host) {
    return nodetool::app::localDatastoreKey(*host.appHost());
}

QString localAutosaveSubdir(const TimelineHost& host) {
    const QString user = host.userId().isEmpty() ? QStringLiteral("1") : host.userId();
    return QStringLiteral("local/") + localDatastoreKey(host) + QLatin1Char('/') + safePathPart(user);
}

TimelineHost::TimelineHost(PrivateTag, std::shared_ptr<nodetool::app::AppHost> app) : m_app(std::move(app)) {}

TimelineHost::~TimelineHost() {
    (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
}

nodetool::Result<std::shared_ptr<TimelineHost>> TimelineHost::openLocal(LocalHostOptions options) {
    if (options.appName.empty()) {
        options.appName = "nodetool-timeline";
    }
    auto opened = nodetool::app::AppHost::openLocal(std::move(options));
    if (!opened) {
        return opened.error();
    }
    return std::make_shared<TimelineHost>(PrivateTag{}, std::move(opened).value());
}

nodetool::Result<std::shared_ptr<TimelineHost>> TimelineHost::openRemote(RemoteHostOptions options) {
    auto opened = nodetool::app::AppHost::openRemote(std::move(options));
    if (!opened) {
        return opened.error();
    }
    return std::make_shared<TimelineHost>(PrivateTag{}, std::move(opened).value());
}

std::unique_ptr<sync::ResourceChangeClient> TimelineHost::createChangeClient(
    const QString& timelineId,
    const QUrl& overrideUrl,
    const QString& resourceType,
    QObject* parent) const {
    auto activeSession = session();
    if (!isRemote() || !activeSession) {
        return nullptr;
    }
    const QUrl base = overrideUrl.isEmpty() ? baseUrl() : overrideUrl;
    auto client = std::make_unique<sync::ResourceChangeClient>(base, timelineId, token(), resourceType, parent);
    client->setSession(std::move(activeSession));
    return client;
}

}  // namespace nt::server
