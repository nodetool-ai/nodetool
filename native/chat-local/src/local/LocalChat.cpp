#include "local/LocalChat.h"

#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#endif

#include <QFile>

#include <filesystem>
#include <utility>

namespace nt::chat {

namespace {

// The chat writes of a host whose database nodetool-daemon owns: rows.write.v1
// on the host's daemon connection (daemon.md 7.6). The backend names the
// delete as the server's router does, the wire as 7.6 does. Empty when the
// daemon lacks the capability.
nodetool::ModuleCall daemonChatWrite(const nodetool::app::AppHost& host) {
#if defined(NODETOOL_APP_HOST_DAEMON)
    const auto client = host.daemonClient();
    if (!client || !client->supports(nodetool::daemon::wire::capability::kRowsWrite)) { return {}; }
    return [call = client->moduleCall()](std::string procedure, std::string input, nodetool::Priority priority) {
        if (procedure == "threads.delete") { procedure = "threads.remove"; }
        return call(std::move(procedure), std::move(input), priority);
    };
#else
    (void)host;
    return {};
#endif
}

}  // namespace

std::unique_ptr<HostProviderChatBackend> openLocalChatBackend(const nodetool::app::AppHost& host,
                                                              nodetool::ProviderOptions options) {
    auto rows = host.rows();
    if (!host.isLocal() || !rows) { return nullptr; }
    // One owner stores the chat: the daemon when it owns the database, the
    // datastore of this process otherwise. Neither stands in for the other.
    nodetool::ModuleCall write;
    if (host.usesDaemon()) {
        write = daemonChatWrite(host);
    } else if (const auto datastore = host.datastore()) {
        write = datastore->writeCaller();
    }
    if (!write) { return nullptr; }
    if (options.guestBundle.empty()) {
        const QString configured = qEnvironmentVariable("NODETOOL_PROVIDER_GUEST_BUNDLE");
        options.guestBundle = configured.isEmpty() ? std::filesystem::path(NODETOOL_PROVIDER_GUEST_BUNDLE)
                                                   : std::filesystem::path(QFile::encodeName(configured).toStdString());
    }
    return std::make_unique<HostProviderChatBackend>(std::move(options), host.secrets(), host.settings(),
                                                     ChatStore{std::move(rows), std::move(write)});
}

}  // namespace nt::chat
