#include <nodetool/media/remote.h>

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
#include <cstring>
#include <deque>
#include <mutex>

namespace nodetool::media::remote {
namespace {

// Immutable job until the Net thread takes it.
struct Job {
    Request request;
    Sink sink;
    Reply reply;
    std::stop_token stop;
};

// Thread-safe queue. All QObjects and Active records belong only to run()'s Net thread.
struct NetworkState {
    std::mutex mutex;
    std::deque<Job> queue;
    std::deque<std::function<void()>> acknowledgements;
    bool stopping = false;
    std::function<bool()> signedOut;
    std::function<void()> expired;
    std::unique_ptr<QThread> thread;
    std::timed_mutex shutdownMutex;
    // A deadline timeout retains the thread object until shutdown is retried.
    std::shared_ptr<NetworkState> retained;
};

// Net thread only. Signals and Work acknowledgements retain independent transfer state.
struct Active {
    Job job;
    QPointer<QNetworkReply> reply;
    Response response;
    bool writing = false;
    bool finished = false;
    bool delivered = false;
    bool accepted = false;
    std::optional<Error> error;
};

void finish(const std::shared_ptr<Active>& transfer) {
    if (transfer->delivered || transfer->writing || !transfer->finished) return;
    transfer->delivered = true;
    auto& reply = *transfer->reply;
    transfer->response.status = reply.attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    for (const auto& [key, value] : reply.rawHeaderPairs()) {
        transfer->response.headers[key.toLower().toStdString()] = value.toStdString();
    }
    // HTTP/1.1 frames a body by length or chunks. Without either it ends at close.
    const auto& headers = transfer->response.headers;
    const auto encoding = headers.find("transfer-encoding");
    transfer->response.framed = reply.attribute(QNetworkRequest::Http2WasUsedAttribute).toBool() || headers.contains("content-length") ||
        (encoding != headers.end() && QByteArray::fromStdString(encoding->second).toLower().contains("chunked"));
    if (transfer->error) transfer->job.reply(*transfer->error);
    else if (reply.error() != QNetworkReply::NoError && transfer->response.status < 400) {
        transfer->job.reply(Error{reply.error() == QNetworkReply::TimeoutError ? Errc::Timeout : Errc::Offline,
                                  reply.errorString().toStdString(), {}, true});
    } else transfer->job.reply(std::move(transfer->response));
    reply.deleteLater();
}

void drain(const std::shared_ptr<Active>& transfer, const std::shared_ptr<NetworkState>& state) {
    if (transfer->writing || transfer->delivered) return;
    auto& reply = *transfer->reply;
    if (transfer->error) { reply.readAll(); finish(transfer); return; }
    const int status = reply.attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    if (transfer->job.request.accept && !transfer->accepted && status >= 200 && status < 300 && reply.bytesAvailable()) {
        transfer->accepted = true;
        std::map<std::string, std::string> headers;
        for (const auto& [key, value] : reply.rawHeaderPairs()) headers[key.toLower().toStdString()] = value.toStdString();
        if (!transfer->job.request.accept(status, headers)) {
            transfer->error = detail::cancelled();
            reply.abort();
            return;
        }
    }
    if (transfer->job.sink && status >= 200 && status < 300 && reply.bytesAvailable()) {
        const auto data = reply.read(64LL * 1024);
        std::vector<std::byte> bytes(static_cast<std::size_t>(data.size()));
        std::memcpy(bytes.data(), data.data(), bytes.size());
        transfer->writing = true;
        transfer->job.sink(Bytes(std::move(bytes)), [transfer, weak = std::weak_ptr<NetworkState>(state)](Result<void> written) {
            if (auto liveState = weak.lock()) {
                std::lock_guard lock(liveState->mutex);
                if (liveState->stopping) return;
                liveState->acknowledgements.push_back([transfer, weak, written = std::move(written)] {
                    if (transfer->delivered) return;
                    if (auto stateNow = weak.lock()) {
                        transfer->writing = false;
                        if (!written) { transfer->error = written.error(); transfer->reply->abort(); }
                        drain(transfer, stateNow);
                    }
                });
            }
        });
        return;
    }
    if (!transfer->job.sink && reply.bytesAvailable()) {
        if (transfer->response.body.size() + static_cast<std::size_t>(reply.bytesAvailable()) > 8ULL * 1024 * 1024) {
            transfer->error = Error{Errc::Corrupt, "metadata response exceeds limit", {}};
            reply.abort();
        } else transfer->response.body += reply.readAll().toStdString();
    } else if (status < 200 || status >= 300) {
        reply.readAll();
    }
    finish(transfer);
}

// Net thread only. A loopback server is always direct. Other hosts use the
// application's proxy settings, which include the system proxy when enabled.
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
        QNetworkAccessManager manager;
        manager.setProxyFactory(new LoopbackDirect); // NOLINT(cppcoreguidelines-owning-memory): owned by the manager
        QTimer poll;
        std::vector<std::shared_ptr<Active>> active;
        QObject::connect(&poll, &QTimer::timeout, &manager, [state, limit = m_limit, &manager, &active] {
            std::deque<Job> cancelled;
            std::deque<std::function<void()>> acknowledged;
            bool stopping = false;
            std::function<bool()> signedOut;
            std::function<void()> expired;
            {
                std::lock_guard lock(state->mutex);
                stopping = state->stopping;
                acknowledged.swap(state->acknowledgements);
                signedOut = state->signedOut;
                expired = state->expired;
                if (stopping) cancelled.swap(state->queue);
            }
            for (auto& acknowledge : acknowledged) acknowledge();
            const bool revoked = signedOut && signedOut();
            if (revoked) {
                { std::lock_guard lock(state->mutex); state->signedOut = {}; state->expired = {}; if (!stopping) cancelled.swap(state->queue); }
                if (expired) expired();
            }
            for (auto& job : cancelled) {
                job.reply(revoked ? Result<Response>(Error{Errc::SignedOut, "account signed out", {}})
                                  : Result<Response>(detail::cancelled()));
            }
            for (auto& transfer : active) {
                if ((stopping || revoked || transfer->job.stop.stop_requested()) && !transfer->delivered) {
                    transfer->error = revoked ? Error{Errc::SignedOut, "account signed out", {}} : detail::cancelled();
                    if (stopping) transfer->writing = false;
                    transfer->reply->abort();
                    drain(transfer, state);
                }
            }
            std::erase_if(active, [](const auto& transfer) { return transfer->delivered; });
            if (stopping && active.empty()) { QThread::currentThread()->quit(); return; }
            while (active.size() < limit) {
                std::optional<Job> next;
                {
                    std::lock_guard lock(state->mutex);
                    if (state->queue.empty()) break;
                    auto best = std::min_element(state->queue.begin(), state->queue.end(), [](const auto& a, const auto& b) {
                        return a.request.priority < b.request.priority;
                    });
                    next.emplace(std::move(*best));
                    state->queue.erase(best);
                }
                if (next->stop.stop_requested()) { next->reply(detail::cancelled()); continue; }
                // Signals and asynchronous sink acknowledgements share this record.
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
                } else transfer->reply = transfer->job.request.head ? manager.head(request) : manager.get(request);
                transfer->reply->setReadBufferSize(64LL * 1024);
                const auto weak = std::weak_ptr<Active>(transfer);
                QObject::connect(transfer->reply, &QNetworkReply::readyRead, &manager, [weak, state] {
                    if (auto live = weak.lock()) drain(live, state);
                });
                QObject::connect(transfer->reply, &QNetworkReply::finished, &manager, [weak, state] {
                    if (auto live = weak.lock()) { live->finished = true; drain(live, state); }
                });
                active.push_back(std::move(transfer));
            }
        });
        poll.start(1);
        exec();
    }
private:
    // run() retains queue state until this thread exits.
    std::weak_ptr<NetworkState> m_state;
    const unsigned m_limit;
};

// Thread-safe facade. shutdownMutex serializes shutdown, state mutex guards queue admission.
class QtTransport final : public Transport {
public:
    explicit QtTransport(unsigned connections) : m_state(std::make_shared<NetworkState>()) {
        m_state->thread = std::make_unique<NetworkThread>(m_state, std::max(1U, connections));
        m_state->thread->start();
    }
    QtTransport(const QtTransport&) = delete;
    QtTransport& operator=(const QtTransport&) = delete;
    ~QtTransport() override {
        (void)shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(20));
    }
    void send(Request request, Sink sink, Reply reply, std::stop_token stop) override {
        bool stopping = false;
        bool reject = false;
        {
            std::lock_guard lock(m_state->mutex);
            stopping = m_state->stopping;
            reject = stopping || m_state->queue.size() >= 1024 ||
                (request.priority == Priority::Background && m_state->queue.size() >= 256);
            if (!reject) m_state->queue.push_back({std::move(request), std::move(sink), reply, std::move(stop)});
        }
        // A stopped transport never takes the request, so a retry cannot help.
        if (stopping) reply(detail::cancelled());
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
        { std::lock_guard lock(m_state->mutex); m_state->stopping = true; }
        if (m_state->thread->isFinished()) {
            m_state->thread->wait();
            std::lock_guard lock(m_state->mutex);
            m_state->retained.reset();
            return ShutdownStatus::Complete;
        }
        const auto now = std::chrono::steady_clock::now();
        const auto millis = deadline == std::chrono::steady_clock::time_point::max() ? ULONG_MAX :
            static_cast<unsigned long>(std::max<std::int64_t>(0, std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count()));
        const bool ended = m_state->thread->wait(millis);
        std::lock_guard lock(m_state->mutex);
        if (ended) m_state->retained.reset();
        else m_state->retained = m_state;
        return ended ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
    }
private:
    // NetworkThread and facade share the queue during shutdown.
    std::shared_ptr<NetworkState> m_state;
};

} // namespace

std::unique_ptr<Transport> makeQtTransport(unsigned connections) { return std::make_unique<QtTransport>(connections); }

} // namespace nodetool::media::remote
