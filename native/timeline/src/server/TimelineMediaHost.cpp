#include "server/TimelineMediaHost.h"
#include "server/ServerSource.h"
#include "server/ServerTimelineMedia.h"

#include <nodetool/host/server.h>
#include <QThread>

namespace nt::server {
namespace {
namespace h = nodetool::host;

// UI thread only, like the source that holds it.
struct ServerHostState {
    QString cacheRoot;
    QString key;
    std::shared_ptr<h::Host> host;
};
}  // namespace

MediaHostSource serverMediaHost(QString cacheRoot) {
    // Copies of the source share one open Host, so the state is shared.
    auto state = std::make_shared<ServerHostState>();
    state->cacheRoot = std::move(cacheRoot);
    return [state]() -> std::shared_ptr<h::Host> {
        Q_ASSERT(QThread::isMainThread());
        const auto target = serverSaveTarget();
        if (!target) { return {}; }
        const auto key = target->server.toString() + u'\n' + target->token + u'\n' + target->expectedInstance;
        if (state->host && state->key == key) { return state->host; }
        h::server::ServerOptions options;
        options.baseUrl = target->server.toEncoded().toStdString();
        options.token = target->token.toStdString();
        options.accountKey = ServerClient(target->server, target->token).userKey().toStdString();
        options.cacheRoot = state->cacheRoot.toStdString();
        options.expectedInstance = target->expectedInstance.toStdString();
        auto opened = h::server::open(std::move(options), {.readAssetMedia = true, .readPackageMedia = true});
        if (!opened) { return {}; }
        state->key = key;
        state->host = shareHost(std::move(opened).value());
        return state->host;
    };
}

}  // namespace nt::server
