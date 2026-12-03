#include <nodetool/documents/server.h>

#include <QHostAddress>
#include <QNetworkAccessManager>
#include <QNetworkProxy>
#include <QNetworkProxyFactory>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QPointer>
#include <QThread>
#include <QTimer>

#include <algorithm>
#include <climits>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <optional>
#include <vector>

namespace nodetool::documents::server {
namespace {

// Immutable job until the Net thread takes it.
struct Job {
    Request request;
    Reply reply;
    std::stop_token stop;
};

// Thread-safe queue and lifecycle flags. All QObjects and Active records belong only to NetworkThread::run().
struct NetworkState {
    std::mutex mutex;
    std::condition_variable changed;
    std::deque<Job> queue;
    bool stopping = false;
    bool finished = false;
    std::function<bool()> signedOut;
    std::function<void()> expired;
    std::unique_ptr<QThread> thread;
    std::timed_mutex shutdownMutex;
    // A deadline timeout retains the thread object until shutdown is retried.
    std::shared_ptr<NetworkState> retained;
};

// Net thread only. Qt signals retain weak references to Active.
struct Active {
    Job job;
    QPointer<QNetworkReply> reply;
    Response response;
    bool finished = false;
    bool delivered = false;
    std::optional<Error> error;
};

void finish(const std::shared_ptr<Active>& transfer) {
    if (transfer->delivered || !transfer->finished) return;
    transfer->delivered = true;
    auto& reply = *transfer->reply;
    transfer->response.status = reply.attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    for (const auto& [key, value] : reply.rawHeaderPairs()) {
        transfer->response.headers[key.toLower().toStdString()] = value.toStdString();
    }
    const auto& headers = transfer->response.headers;
    const auto encoding = headers.find("transfer-encoding");
    transfer->response.framed =
        reply.attribute(QNetworkRequest::Http2WasUsedAttribute).toBool() || headers.contains("content-length") ||
        (encoding != headers.end() && QByteArray::fromStdString(encoding->second).toLower().contains("chunked"));
    if (transfer->error) {
        transfer->job.reply(*transfer->error);
    } else if (reply.error() != QNetworkReply::NoError && transfer->response.status < 400) {
        transfer->job.reply(Error{reply.error() == QNetworkReply::TimeoutError ? Errc::Timeout : Errc::Offline,
                                  reply.errorString().toStdString(), {}, true});
    } else {
        transfer->job.reply(std::move(transfer->response));
    }
    reply.deleteLater();
}

void drain(const std::shared_ptr<Active>& transfer) {
    if (transfer->delivered) return;
    auto& reply = *transfer->reply;
    if (transfer->error) {
        reply.readAll();
        finish(transfer);
        return;
    }
    if (reply.bytesAvailable()) {
        if (transfer->response.body.size() + static_cast<std::size_t>(reply.bytesAvailable()) > 64ULL * 1024 * 1024) {
            transfer->error = Error{Errc::Corrupt, "document response exceeds limit", {}};
            reply.abort();
        } else {
            transfer->response.body += reply.readAll().toStdString();
        }
    }
    finish(transfer);
}

// Net thread only. A loopback server is always direct.
class LoopbackDirect final : public QNetworkProxyFactory {
public:
    QList<QNetworkProxy> queryProxy(const QNetworkProxyQuery& query) override {
        const auto host = query.url().host();
        if (host.compare(QStringLiteral("localhost"), Qt::CaseInsensitive) == 0 || QHostAddress(host).isLoopback()) {
            return {QNetworkProxy(QNetworkProxy::NoProxy)};
        }
        return QNetworkProxyFactory::proxyForQuery(query);
    }
};

// Net event loop thread only. Owns its manager, timer and replies on its stack.
class NetworkThread final : public QThread {
public:
    NetworkThread(std::shared_ptr<NetworkState> state, unsigned limit) : m_state(std::move(state)), m_limit(limit) {}

    void run() override {
        auto state = m_state.lock();
        if (!state) return;
        setThreadRole(ThreadRole::HostLane);
        {
            QNetworkAccessManager manager;
            manager.setProxyFactory(new LoopbackDirect);  // NOLINT(cppcoreguidelines-owning-memory): owned by the manager
            QTimer poll;
            std::vector<std::shared_ptr<Active>> active;
            QObject::connect(&poll, &QTimer::timeout, &manager, [state, limit = m_limit, &manager, &active] {
                std::deque<Job> cancelled;
                bool stopping = false;
                std::function<bool()> signedOut;
                std::function<void()> expired;
                {
                    std::lock_guard lock(state->mutex);
                    stopping = state->stopping;
                    signedOut = state->signedOut;
                    expired = state->expired;
                    if (stopping) cancelled.swap(state->queue);
                }
                const bool revoked = signedOut && signedOut();
                if (revoked) {
                    {
                        std::lock_guard lock(state->mutex);
                        state->signedOut = {};
                        state->expired = {};
                        if (!stopping) cancelled.swap(state->queue);
                    }
                    if (expired) expired();
                }
                for (auto& job : cancelled) {
                    job.reply(revoked ? Result<Response>(Error{Errc::SignedOut, "account signed out", {}})
                                      : Result<Response>(nodetool::detail::cancelled()));
                }
                for (auto& transfer : active) {
                    if ((stopping || revoked || transfer->job.stop.stop_requested()) && !transfer->delivered) {
                        transfer->error =
                            revoked ? Error{Errc::SignedOut, "account signed out", {}} : nodetool::detail::cancelled();
                        transfer->reply->abort();
                        drain(transfer);
                    }
                }
                std::erase_if(active, [](const auto& transfer) { return transfer->delivered; });
                if (stopping && active.empty()) {
                    QThread::currentThread()->quit();
                    return;
                }
                while (active.size() < limit) {
                    std::optional<Job> next;
                    {
                        std::lock_guard lock(state->mutex);
                        if (state->queue.empty()) break;
                        auto best = std::min_element(state->queue.begin(), state->queue.end(),
                                                     [](const auto& a, const auto& b) {
                                                         return a.request.priority < b.request.priority;
                                                     });
                        next.emplace(std::move(*best));
                        state->queue.erase(best);
                    }
                    if (next->stop.stop_requested()) {
                        next->reply(nodetool::detail::cancelled());
                        continue;
                    }
                    auto transfer = std::make_shared<Active>();
                    transfer->job = std::move(*next);
                    QNetworkRequest request(QUrl(QString::fromStdString(transfer->job.request.url)));
                    request.setTransferTimeout(30000);
                    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
                    for (const auto& [key, value] : transfer->job.request.headers) {
                        request.setRawHeader(QByteArray::fromStdString(key), QByteArray::fromStdString(value));
                    }
                    if (transfer->job.request.post) {
                        request.setHeader(QNetworkRequest::ContentTypeHeader, QByteArrayLiteral("application/json"));
                        transfer->reply = manager.post(request, QByteArray::fromStdString(transfer->job.request.body));
                    } else {
                        transfer->reply = transfer->job.request.head ? manager.head(request) : manager.get(request);
                    }
                    const auto weak = std::weak_ptr<Active>(transfer);
                    QObject::connect(transfer->reply, &QNetworkReply::readyRead, &manager, [weak] {
                        if (auto live = weak.lock()) drain(live);
                    });
                    QObject::connect(transfer->reply, &QNetworkReply::finished, &manager, [weak] {
                        if (auto live = weak.lock()) {
                            live->finished = true;
                            drain(live);
                        }
                    });
                    active.push_back(std::move(transfer));
                }
            });
            poll.start(1);
            exec();
        }
        {
            std::lock_guard lock(state->mutex);
            state->finished = true;
        }
        state->changed.notify_all();
    }

private:
    // run() retains queue state until this thread exits.
    std::weak_ptr<NetworkState> m_state;
    const unsigned m_limit;
};

// Thread-safe facade. shutdownMutex serializes shutdown, state mutex guards queue admission.
class Network final : public Transport {
public:
    explicit Network(unsigned connections) : m_state(std::make_shared<NetworkState>()) {
        m_state->thread = std::make_unique<NetworkThread>(m_state, std::max(1U, connections));
        m_state->thread->start();
    }
    Network(const Network&) = delete;
    Network& operator=(const Network&) = delete;
    ~Network() override { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(500)); }

    void send(Request request, Reply reply, std::stop_token stop) override {
        bool stopping = false;
        bool reject = false;
        {
            std::lock_guard lock(m_state->mutex);
            stopping = m_state->stopping;
            reject = stopping || m_state->queue.size() >= 1024 ||
                     (request.priority == Priority::Background && m_state->queue.size() >= 256);
            if (!reject) m_state->queue.push_back({std::move(request), reply, stop});
        }
        if (stopping) reply(nodetool::detail::cancelled());
        else if (reject) reply(Error{Errc::Busy, "network queue full", {}, true});
    }

    void watchSession(std::function<bool()> signedOut, std::function<void()> expired) override {
        std::lock_guard lock(m_state->mutex);
        m_state->signedOut = std::move(signedOut);
        m_state->expired = std::move(expired);
    }

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        std::unique_lock shutdownLock(m_state->shutdownMutex, std::defer_lock);
        if (!shutdownLock.try_lock_until(deadline)) {
            std::lock_guard lock(m_state->mutex);
            m_state->retained = m_state;
            return ShutdownStatus::TimedOut;
        }
        bool ended = false;
        {
            std::unique_lock lock(m_state->mutex);
            m_state->stopping = true;
            ended = m_state->changed.wait_until(lock, deadline, [this] { return m_state->finished; });
        }
        if (ended) {
            m_state->thread->wait();
            std::lock_guard lock(m_state->mutex);
            m_state->retained.reset();
            return ShutdownStatus::Complete;
        }
        const auto now = std::chrono::steady_clock::now();
        const auto millis =
            deadline == std::chrono::steady_clock::time_point::max()
                ? ULONG_MAX
                : static_cast<unsigned long>(
                      std::max<std::int64_t>(0, std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count()));
        const bool joined = m_state->thread->wait(millis);
        std::lock_guard lock(m_state->mutex);
        if (joined) m_state->retained.reset();
        else m_state->retained = m_state;
        return joined ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
    }

private:
    // NetworkThread and facade share the queue during shutdown.
    std::shared_ptr<NetworkState> m_state;
};

} // namespace

std::unique_ptr<Transport> makeTransport(unsigned connections) { return std::make_unique<Network>(connections); }

} // namespace nodetool::documents::server
