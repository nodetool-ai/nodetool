#include <nodetool/app_host/endpoint.h>
#include <nodetool/app_host/sidecar.h>

#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>
#include <nodetool/session/session.h>
#include <nodetool/session/transport.h>

#include <QCoreApplication>
#include <QDebug>
#include <QMetaObject>

#include <chrono>
#include <cstddef>
#include <utility>
#include <vector>

namespace nodetool::app {
namespace {

// The answer of the provider sidecar to a procedure it does not serve
// (packages/sidecar/src/routes/trpc.ts).
constexpr std::string_view kSidecarUnsupported = "This needs a NodeTool server.";
constexpr auto kCallTimeout = std::chrono::seconds(60);

bool retryable(const Error& error) {
    return error.code == Errc::Unauthorized || error.code == Errc::Offline;
}

// Runs `job` from the event loop of the application. Without one, at once.
void later(std::function<void()> job) {
    if (auto* app = QCoreApplication::instance()) {
        QMetaObject::invokeMethod(app, std::move(job), Qt::QueuedConnection);
        return;
    }
    job();
}

Error hostClosed() { return {Errc::Cancelled, "The host closed before the call was sent.", {}}; }

// The shape parseTrpcDataJson reads.
Result<session::Response> sessionResponse(Result<net::Response> response) {
    if (!response) return response.error();
    const auto view = response.value().body.view();
    session::Response out;
    out.status = response.value().head.status;
    out.body.assign(reinterpret_cast<const char*>(view.data()), view.size());
    out.framed = response.value().head.framed;
    return out;
}

// One tRPC call and the completion its caller waits on. Value: moved between
// the UI thread and the network thread with each step.
struct Call {
    std::string procedure;
    std::string inputJson;
    bool mutation = false;
    Completion<std::string> out;
};

// Thread-safe: the ServerSession is thread-safe and never replaced.
class ServerResolver final : public EndpointResolver {
public:
    explicit ServerResolver(std::shared_ptr<session::ServerSession> session) : m_session(std::move(session)) {}

    EndpointKind kind() const noexcept override { return EndpointKind::Server; }
    std::optional<Endpoint> ready() const override { return current(); }
    void resolve(std::function<void(Result<Endpoint>)> done) override {
        later([done = std::move(done), endpoint = current()]() mutable { done(std::move(endpoint)); });
    }
    Op<std::string> trpc(std::string procedure, std::string inputJson, bool mutation) override {
        Call call{std::move(procedure), std::move(inputJson), mutation, {}};
        auto op = call.out.operation();
        send(m_session, std::move(call), true);
        return op;
    }

private:
    Endpoint current() const { return {m_session->baseUrl(), m_session->token()}; }

    // Any thread: callTrpc is thread-safe and the retry runs where the first answer arrives.
    static void send(std::shared_ptr<session::ServerSession> session, Call call, bool retry) {
        const std::stop_token stop = call.out.stopToken();
        auto op = session->callTrpc(call.procedure, call.inputJson, call.mutation, Priority::Interactive, stop);
        (void)std::move(op).forward([session, call = std::move(call), retry](Result<std::string> result) mutable {
            if (!result && retry && retryable(result.error()) && !call.out.stopToken().stop_requested()) {
                send(std::move(session), std::move(call), false);
                return;
            }
            call.out.complete(std::move(result));
        });
    }

    // Shared with the host and its other facades, which send on the same session.
    const std::shared_ptr<session::ServerSession> m_session;
};

// UI thread only: requestSidecar and readySidecar are, and every step that
// sends comes back to the event loop first. The network client is created
// and used there. Its answers run on its network thread and touch only the
// Call they carry. Callbacks hold a weak_ptr to the resolver.
class SidecarResolver final : public EndpointResolver, public std::enable_shared_from_this<SidecarResolver> {
public:
    explicit SidecarResolver(std::string dataDir)
        : m_dataDir(std::move(dataDir)), m_qDataDir(QString::fromStdString(m_dataDir)) {}

    EndpointKind kind() const noexcept override { return EndpointKind::Sidecar; }

    std::optional<Endpoint> ready() const override {
        const auto endpoint = readySidecar(m_qDataDir);
        if (!endpoint) return std::nullopt;
        return toEndpoint(*endpoint);
    }

    void resolve(std::function<void(Result<Endpoint>)> done) override { resolveAfter({}, std::move(done)); }

    Op<std::string> trpc(std::string procedure, std::string inputJson, bool mutation) override {
        Call call{std::move(procedure), std::move(inputJson), mutation, {}};
        auto op = call.out.operation();
        attempt(std::move(call), true);
        return op;
    }

private:
    static Endpoint toEndpoint(const SidecarEndpoint& endpoint) {
        return {endpoint.url.toString(QUrl::RemoveUserInfo).toStdString(), endpoint.token.toStdString()};
    }

    // UI thread. `unreachableToken`: the token of an endpoint the last try
    // could not connect to, so the sidecar host checks that sidecar first.
    void resolveAfter(const std::string& unreachableToken, std::function<void(Result<Endpoint>)> done) {
        auto* app = QCoreApplication::instance();
        if (!app) {
            done(Error{Errc::SidecarFailed, "The provider sidecar needs a running application.",
                       sidecarLogPath().toStdString()});
            return;
        }
        // NOLINTNEXTLINE(clang-analyzer-cplusplus.NewDeleteLeaks): the sidecar host keeps the callback in its waiter list until it answers or `app` goes.
        SidecarDone answer = [done = std::move(done)](const SidecarEndpoint& endpoint, const QString& error) {
            if (!error.isEmpty()) {
                qWarning().noquote() << "Provider sidecar:" << error;
                done(Error{Errc::SidecarFailed, error.toStdString(), sidecarLogPath().toStdString()});
                return;
            }
            done(toEndpoint(endpoint));
        };
        if (unreachableToken.empty()) {
            requestSidecar(m_qDataDir, app, std::move(answer));
        } else {
            requestSidecarAfterFailure(m_qDataDir, QString::fromStdString(unreachableToken), app, std::move(answer));
        }
    }

    // UI thread.
    void attempt(Call call, bool retry, const std::string& unreachableToken = {}) {
        resolveAfter(unreachableToken, [weak = weak_from_this(), call = std::move(call), retry](Result<Endpoint> endpoint) mutable {
            if (call.out.stopToken().stop_requested()) return;
            const auto self = weak.lock();
            if (!self) {
                call.out.complete(hostClosed());
                return;
            }
            if (!endpoint) {
                call.out.complete(endpoint.error());
                return;
            }
            self->send(endpoint.value(), std::move(call), retry);
        });
    }

    // UI thread.
    void send(const Endpoint& endpoint, Call call, bool retry) {
        net::Request request;
        request.method = call.mutation ? "POST" : "GET";
        request.url = call.mutation ? session::trpcMutationUrl(endpoint.baseUrl, call.procedure)
                                    : session::trpcQueryUrl(endpoint.baseUrl, call.procedure, call.inputJson);
        request.headers.push_back({"Authorization", "Bearer " + endpoint.token});
        if (call.mutation) {
            request.headers.push_back({"Content-Type", "application/json"});
            const auto* bytes = reinterpret_cast<const std::byte*>(call.inputJson.data());
            request.body = Bytes(std::vector<std::byte>(bytes, bytes + call.inputJson.size()));
        }
        request.priority = Priority::Interactive;
        request.maxRedirects = 0;
        request.timeout = kCallTimeout;
        const std::stop_token stop = call.out.stopToken();
        auto op = client().send(std::move(request), stop);
        (void)std::move(op).forward([weak = weak_from_this(), call = std::move(call), retry, token = endpoint.token](
                                        Result<net::Response> response) mutable {
            // The sidecar refuses a stale token before any route, with HTTP 401 and no tRPC error code.
            const bool refused = response && response.value().head.status == 401;
            Result<std::string> result = session::parseTrpcDataJson(sessionResponse(std::move(response)));
            if (refused) {
                result = Error{Errc::Unauthorized, "The provider sidecar refused the token.", call.procedure};
            } else if (!result && result.error().code == Errc::NotFound && result.error().message == kSidecarUnsupported) {
                result = Error{Errc::Unsupported, result.error().message, call.procedure};
            }
            if (!result && retry && retryable(result.error()) && !call.out.stopToken().stop_requested()) {
                // A restarted sidecar has a new port and token: ask again from the event loop.
                // A sidecar that closed its port can still run: the host checks it first.
                std::string unreachable = result.error().code == Errc::Offline ? std::move(token) : std::string();
                later([weak, call = std::move(call), unreachable = std::move(unreachable)]() mutable {
                    if (const auto self = weak.lock()) {
                        self->attempt(std::move(call), false, unreachable);
                    } else {
                        call.out.complete(hostClosed());
                    }
                });
                return;
            }
            call.out.complete(std::move(result));
        });
    }

    net::Client& client() {
        if (!m_client) {
            net::ClientOptions options;
            options.maxConcurrent = 4;
            options.useSystemProxy = false;
            options.egress = net::EgressPolicy::loopbackOnly({"/trpc/"});
            m_client = std::make_unique<net::Client>(std::move(options));
        }
        return *m_client;
    }

    const std::string m_dataDir;
    const QString m_qDataDir;
    std::unique_ptr<net::Client> m_client;
};

// Thread-safe: immutable.
class NoResolver final : public EndpointResolver {
public:
    explicit NoResolver(Error error) : m_error(std::move(error)) {}
    EndpointKind kind() const noexcept override { return EndpointKind::None; }
    std::optional<Endpoint> ready() const override { return std::nullopt; }
    void resolve(std::function<void(Result<Endpoint>)> done) override {
        later([done = std::move(done), error = m_error]() mutable { done(std::move(error)); });
    }
    Op<std::string> trpc(std::string, std::string, bool) override {
        Completion<std::string> out;
        auto op = out.operation();
        out.complete(m_error);
        return op;
    }

private:
    const Error m_error;
};

}  // namespace

std::shared_ptr<EndpointResolver> serverResolver(std::shared_ptr<session::ServerSession> session) {
    if (!session) return noResolver(Error{Errc::Offline, "The host has no server session.", {}});
    return std::make_shared<ServerResolver>(std::move(session));
}

std::shared_ptr<EndpointResolver> sidecarResolver(std::string dataDir) {
    return std::make_shared<SidecarResolver>(std::move(dataDir));
}

std::shared_ptr<EndpointResolver> noResolver(Error error) { return std::make_shared<NoResolver>(std::move(error)); }

}  // namespace nodetool::app
