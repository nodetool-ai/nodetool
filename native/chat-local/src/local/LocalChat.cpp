#include "local/LocalChat.h"

#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#endif

#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>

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

std::filesystem::path toPath(const QString& path) {
#if defined(_WIN32)
    return std::filesystem::path(path.toStdWString());
#else
    return std::filesystem::path(QFile::encodeName(path).toStdString());
#endif
}

QString existingFile(const QDir& dir, std::initializer_list<const char*> relatives) {
    for (const auto* relative : relatives) {
        const QString candidate = QDir::cleanPath(dir.absoluteFilePath(QString::fromLatin1(relative)));
        if (QFileInfo(candidate).isFile()) { return candidate; }
    }
    return {};
}

// The provider sidecar: NODETOOL_PROVIDER_SIDECAR, then provider-sidecar.mjs in
// the `modules` folder beside the executable (Windows, Linux) or in
// Contents/Resources/modules (macOS bundle), then the script of the build, for
// the tests. The package copies the `modules` folder of the build, which
// nodetool_chat_local_ship_sidecar fills.
std::filesystem::path sidecarScript() {
    const QString configured = qEnvironmentVariable("NODETOOL_PROVIDER_SIDECAR");
    if (!configured.isEmpty()) { return toPath(configured); }
    if (QCoreApplication::instance()) {
        const QString found = existingFile(QDir(QCoreApplication::applicationDirPath()),
                                           {"modules/provider-sidecar.mjs", "../Resources/modules/provider-sidecar.mjs"});
        if (!found.isEmpty()) { return toPath(found); }
    }
    return std::filesystem::path(NODETOOL_PROVIDER_SIDECAR_SCRIPT);
}

// Node for the sidecar: NODETOOL_NODE, then the runtime of the package's
// backend folder (where BundledServer finds it), then "node" on PATH.
std::filesystem::path sidecarNode() {
    const QString configured = qEnvironmentVariable("NODETOOL_NODE");
    if (!configured.isEmpty()) { return toPath(configured); }
    if (QCoreApplication::instance()) {
        const QString found = existingFile(QDir(QCoreApplication::applicationDirPath()),
#if defined(_WIN32)
                                           {"backend/runtime/node.exe"});
#elif defined(__APPLE__)
                                           {"../Resources/backend/runtime/node"});
#else
                                           {"../share/nodetool-timeline/backend/runtime/node"});
#endif
        if (!found.isEmpty()) { return toPath(found); }
    }
    return {};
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
    if (options.sidecarScript.empty()) { options.sidecarScript = sidecarScript(); }
    if (options.node.empty()) { options.node = sidecarNode(); }
    return std::make_unique<HostProviderChatBackend>(std::move(options), host.secrets(), host.settings(),
                                                     ChatStore{std::move(rows), std::move(write)});
}

}  // namespace nt::chat
