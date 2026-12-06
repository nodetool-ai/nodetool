#include "chat/LocalChat.h"

#include <QFile>

#include <filesystem>
#include <utility>

namespace nt::chat {

std::unique_ptr<HostProviderChatBackend> openLocalChatBackend(const nodetool::app::AppHost& host,
                                                              nodetool::ProviderOptions options) {
    auto datastore = host.datastore();
    auto rows = host.rows();
    if (!host.isLocal() || !datastore || !rows) { return nullptr; }
    if (options.guestBundle.empty()) {
        const QString configured = qEnvironmentVariable("NODETOOL_PROVIDER_GUEST_BUNDLE");
        options.guestBundle = configured.isEmpty() ? std::filesystem::path(NODETOOL_PROVIDER_GUEST_BUNDLE)
                                                   : std::filesystem::path(QFile::encodeName(configured).toStdString());
    }
    return std::make_unique<HostProviderChatBackend>(std::move(options), host.secrets(), host.settings(),
                                                     ChatStore{std::move(rows), datastore->writeCaller()});
}

}  // namespace nt::chat
