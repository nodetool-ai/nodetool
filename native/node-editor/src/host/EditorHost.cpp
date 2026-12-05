#include "EditorHost.h"

#include <nodetool/runs/server.h>

#include <QDir>
#include <QStandardPaths>

#include <utility>

namespace nodetool::node_editor {

EditorHost::EditorHost(PrivateTag, std::shared_ptr<nodetool::app::AppHost> app,
                       std::shared_ptr<std::atomic<bool>> revoked, QUrl baseUrl, QString token, QString userId,
                       std::shared_ptr<nodetool::runs::Runs> runs)
    : m_app(std::move(app)), m_rpc(std::make_unique<EditorRpc>(m_app->session())), m_revoked(std::move(revoked)),
      m_baseUrl(std::move(baseUrl)), m_token(std::move(token)), m_userId(std::move(userId)), m_runs(std::move(runs)) {}

EditorHost::~EditorHost() { (void)shutdown(); }

nodetool::Result<std::shared_ptr<EditorHost>> EditorHost::open(RemoteOptions options) {
    auto revoked = std::make_shared<std::atomic<bool>>(false);
    nodetool::app::RemoteOptions appOptions;
    appOptions.baseUrl = options.baseUrl;
    appOptions.token = options.token;
    appOptions.cacheRoot = !options.cacheRoot.isEmpty() ? options.cacheRoot
        : QDir(QStandardPaths::writableLocation(QStandardPaths::CacheLocation)).filePath(QStringLiteral("media"));
    if (!options.userId.isEmpty()) {
        // Matches the old Qt clients. The full server ignores a client x-user-id.
        appOptions.extraHeaders.emplace_back("x-user-id", options.userId.toStdString());
    }
    if (!options.userId.isEmpty() && options.userId != QStringLiteral("1")) {
        appOptions.accountKey = options.userId;
    }
    if (!options.token.isEmpty()) {
        // The token is the account's credential. A sign-out flips the flag,
        // which every later request reads through signedOut.
        appOptions.authorizer = [token = options.token.toStdString(),
                                 revoked](std::stop_token) -> nodetool::Result<nodetool::session::Authorization> {
            if (revoked->load()) {
                return nodetool::Error{nodetool::Errc::SignedOut, "account signed out", {}};
            }
            return nodetool::session::Authorization{token, [revoked] { return revoked->load(); }};
        };
    }
    auto opened = nodetool::app::AppHost::openRemote(std::move(appOptions));
    if (!opened) {
        return opened.error();
    }
    // Before any caller can subscribe: the host is not published yet.
    std::shared_ptr<nodetool::runs::Runs> runs;
    if (options.runSocket) {
        // A pinned session refuses, and a feed that opened its own socket would
        // give this tab a second /ws, so either fails the open.
        auto session = opened.value()->session();
        if (!session || !session->changeFeed().useExternalSource()) {
            return nodetool::Error{nodetool::Errc::Unsupported, "the change feed cannot use the editor socket", {}};
        }
        nodetool::runs::server::ServerOptions runOptions;
        runOptions.session = session;
        runOptions.userId = options.userId.isEmpty() ? std::string("1") : options.userId.toStdString();
        runOptions.policy = std::move(options.runPolicy);
        auto server = nodetool::runs::server::open(std::move(runOptions));
        if (!server) {
            return server.error();
        }
        runs = std::move(server).value();
    }
    auto owned = std::make_unique<EditorHost>(PrivateTag{}, std::move(opened).value(), std::move(revoked),
                                              std::move(options.baseUrl), std::move(options.token),
                                              std::move(options.userId), std::move(runs));
    return std::shared_ptr<EditorHost>(owned.release(), [](EditorHost *raw) {
        std::unique_ptr<EditorHost> host(raw);
        nodetool::app::detail::runOffUiThread([host = std::shared_ptr<EditorHost>(std::move(host))]() mutable {
            (void)host->shutdown();
            host.reset();
        });
    });
}

nodetool::Op<std::shared_ptr<EditorHost>> EditorHost::openAsync(RemoteOptions options) {
    nodetool::Completion<std::shared_ptr<EditorHost>> completion;
    auto op = completion.operation();
    nodetool::app::detail::runOffUiThread([completion, options = std::move(options)]() mutable {
        if (completion.stopToken().stop_requested()) {
            completion.complete(nodetool::Error{nodetool::Errc::Cancelled, "cancelled", {}});
            return;
        }
        completion.complete(open(std::move(options)));
    });
    return op;
}

bool EditorHost::matches(const QUrl &baseUrl, const QString &token, const QString &userId) const {
    return m_baseUrl == baseUrl && m_token == token && m_userId == userId;
}

void EditorHost::revoke() noexcept {
    m_revoked->store(true);
    if (auto session = m_app->session()) {
        session->markRevoked();
    }
}

nodetool::ShutdownStatus EditorHost::shutdown(std::chrono::steady_clock::time_point deadline) {
    // The run socket feeds the session's change feed, so it stops first.
    const auto runs = m_runs ? m_runs->shutdown(deadline) : nodetool::ShutdownStatus::Complete;
    const auto rpc = m_rpc->shutdown(deadline);
    const auto app = m_app->shutdown(deadline);
    return runs == nodetool::ShutdownStatus::TimedOut || rpc == nodetool::ShutdownStatus::TimedOut ||
                   app == nodetool::ShutdownStatus::TimedOut
               ? nodetool::ShutdownStatus::TimedOut
               : nodetool::ShutdownStatus::Complete;
}

} // namespace nodetool::node_editor
