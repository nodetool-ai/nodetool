#include "server/TimelineMediaHost.h"
#include "server/ServerSource.h"
#include "server/ServerTimelineMedia.h"

#include <nodetool/media/remote.h>
#include <QThread>

namespace nt::server {
namespace {
namespace h = nodetool;

// UI thread only, like the source that holds it.
struct ServerMediaState {
    QString cacheRoot;
    QString key;
    std::shared_ptr<h::MediaStore> store;
};
}  // namespace

MediaHostSource serverMediaHost(QString cacheRoot) {
    // Copies of the source share one open MediaStore, so the state is shared.
    auto state = std::make_shared<ServerMediaState>();
    state->cacheRoot = std::move(cacheRoot);
    return [state]() -> std::shared_ptr<h::MediaStore> {
        Q_ASSERT(QThread::isMainThread());
        const auto target = serverSaveTarget();
        if (!target) { return {}; }
        const auto key = target->server.toString() + u'\n' + target->token + u'\n' + target->expectedInstance;
        if (state->store && state->key == key) { return state->store; }
        h::media::remote::Options options;
        options.baseUrl = target->server.toEncoded().toStdString();
        options.token = target->token.toStdString();
        options.accountKey = ServerClient(target->server, target->token).userKey().toStdString();
        options.cacheRoot = state->cacheRoot.toStdString();
        auto opened = h::media::remote::open(std::move(options), {.readAssetMedia = true, .readPackageMedia = true});
        if (!opened) { return {}; }
        state->key = key;
        state->store = shareMediaStore(std::move(opened).value());
        return state->store;
    };
}

}  // namespace nt::server
