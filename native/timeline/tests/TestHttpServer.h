#pragma once

// A small HTTP/1.1 server for the cache and client tests. It serves byte
// files with `Range` (like `/api/storage`), HEAD, and JSON answers for
// `/trpc/...`, and it can misbehave on purpose: drop the connection mid-body,
// send a wrong `Content-Range` total, ignore `Range`, or send slowly.
// It runs on the thread that creates it; that thread must spin its event loop.

#include <QByteArray>
#include <QEventLoop>
#include <QHash>
#include <QMessageAuthenticationCode>
#include <QMetaObject>
#include <QMutex>
#include <QMutexLocker>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QThread>
#include <QTimer>
#include <QUrl>

#include <deque>
#include <functional>
#include <future>
#include <memory>
#include <vector>

// Runs a blocking worker-only call (SessionRpcClient, openServerTimeline,
// loadTimelineSource) off the test's main thread while spinning QEventLoop so
// an in-process TestHttpServer on the main thread can accept and answer.
template <typename Fn>
auto runOnTestWorker(Fn&& fn) {
    using R = std::decay_t<decltype(fn())>;
    std::promise<R> promise;
    auto future = promise.get_future();
    QEventLoop loop;
    auto worker = std::unique_ptr<QThread>(QThread::create([&promise, fn = std::forward<Fn>(fn)]() mutable {
        promise.set_value(fn());
    }));
    QObject::connect(worker.get(), &QThread::finished, &loop, &QEventLoop::quit);
    worker->start();
    loop.exec();
    worker->wait();
    return future.get();
}

struct RecordedRequest {
    QByteArray body;
    QByteArray method;
    QByteArray target;  // path and query, as sent
    QHash<QByteArray, QByteArray> headers;  // lower-case names
};

struct ServedFile {
    ServedFile(QByteArray bytes = {}) : data(std::move(bytes)) {}
    QByteArray data;
    int status = 200;
    QHash<QByteArray, QByteArray> extraHeaders;
    int dropAfterBytes = -1;  // > 0: close the connection after this many body bytes
    int dropCount = 0;        // how many of the next GETs drop
    bool wrongTotal = false;  // 206 answers name total + 7
    bool closeDelimited = false; // finish the body by closing, without Content-Length
    bool ignoreRange = false; // answer 200 to a Range request
    int chunkDelayMs = 0;     // delay between 16 KiB chunks
    QByteArray redirectTo;    // non-empty: answer 302 with this Location
};

class TestHttpServer : public QObject {
public:
    using JsonHandler = std::function<QByteArray(const QByteArray& path, const QUrl& url)>;
    using PostHandler = std::function<QByteArray(const QByteArray& path, const QByteArray& body)>;

    TestHttpServer() {
        QObject::connect(&m_server, &QTcpServer::newConnection, this, [this]() {
            while (QTcpSocket* s = m_server.nextPendingConnection()) accept(s);
        });
        m_server.listen(QHostAddress::LocalHost, 0);
    }

    QUrl base() const { return QUrl(QStringLiteral("http://127.0.0.1:%1").arg(m_server.serverPort())); }

    void setFile(const QByteArray& path, ServedFile f) {
        QMutexLocker l(&m_mutex);
        m_files[path] = std::move(f);
    }
    ServedFile& file(const QByteArray& path) { return m_files[path]; }
    void setJson(JsonHandler h) { m_json = std::move(h); }
    void setPost(PostHandler h) { m_post = std::move(h); }
    void setInstanceSecret(QByteArray secret) { m_instanceSecret = std::move(secret); }
    void setResponseHeaders(QHash<QByteArray, QByteArray> headers) { m_headers = std::move(headers); }

    std::vector<RecordedRequest> requests() const {
        QMutexLocker l(&m_mutex);
        return m_requests;
    }
    int countRequests(const QByteArray& method, const QByteArray& pathPrefix) const {
        QMutexLocker l(&m_mutex);
        int n = 0;
        for (const auto& r : m_requests) {
            if (r.method == method && r.target.startsWith(pathPrefix)) ++n;
        }
        return n;
    }
    qsizetype activeConnectionCount() const { return m_server.findChildren<QTcpSocket*>().size(); }
    void clearRequests() {
        QMutexLocker l(&m_mutex);
        m_requests.clear();
    }

private:
    struct PendingRequest {
        QByteArray head;
        QByteArray body;
    };

    struct ConnectionState {
        QByteArray buffer;
        std::deque<PendingRequest> queue;
        bool draining = false;
    };

    void accept(QTcpSocket* socket) {
        QPointer<TestHttpServer> self(this);
        QPointer<QTcpSocket> guard(socket);
        QObject::connect(socket, &QObject::destroyed, this, [this, socket]() {
            m_connections.remove(socket);
        });
        QObject::connect(socket, &QTcpSocket::readyRead, this, [self, guard]() {
            if (!self || !guard) return;
            auto& state = self->m_connections[guard.data()];
            state.buffer.append(guard->readAll());
            bool enqueued = false;
            for (;;) {
                const int end = state.buffer.indexOf("\r\n\r\n");
                if (end < 0) break;
                const QByteArray head = state.buffer.left(end);
                qint64 length = 0;
                for (const QByteArray& line : head.split('\n')) {
                    if (line.toLower().startsWith("content-length:")) length = line.mid(15).trimmed().toLongLong();
                }
                if (state.buffer.size() < end + 4 + length) break;  // wait for the whole body
                const QByteArray body = state.buffer.mid(end + 4, length);
                state.buffer.remove(0, end + 4 + length);
                state.queue.push_back(PendingRequest{head, body});
                enqueued = true;
            }
            // Never invoke test handlers synchronously inside readyRead: handlers
            // that spin a nested event loop (e.g. QTest::qWait) can let
            // disconnected -> deleteLater() destroy the QTcpSocket while Qt's
            // QAbstractSocketPrivate::canReadNotification() is still on the stack
            // and about to emit QIODevice::channelReadyRead().
            if (enqueued && !state.draining) {
                state.draining = true;
                QMetaObject::invokeMethod(
                    self,
                    [self, guard]() {
                        if (self) self->drain(guard);
                    },
                    Qt::QueuedConnection);
            }
        });
        QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
    }

    void drain(const QPointer<QTcpSocket>& guard) {
        QPointer<TestHttpServer> self(this);
        while (self && guard) {
            auto it = m_connections.find(guard.data());
            if (it == m_connections.end() || it->queue.empty()) {
                if (it != m_connections.end()) it->draining = false;
                return;
            }
            PendingRequest next = std::move(it->queue.front());
            it->queue.pop_front();
            // Re-lookup on the next iteration: handle() may spin a nested event
            // loop, which can destroy the socket or rehash m_connections.
            handle(guard, next.head, next.body);
        }
    }

    void writeHead(QTcpSocket* s, int status, const char* reason, const QHash<QByteArray, QByteArray>& headers) {
        if (!s || !s->isOpen()) return;
        QByteArray out = "HTTP/1.1 " + QByteArray::number(status) + ' ' + reason + "\r\n";
        auto combined = m_headers;
        if (!m_instanceProof.isEmpty()) {
            combined.insert("x-nodetool-instance-proof", m_instanceProof);
        }
        for (auto it = headers.begin(); it != headers.end(); ++it) combined.insert(it.key(), it.value());
        for (auto it = combined.begin(); it != combined.end(); ++it) out += it.key() + ": " + it.value() + "\r\n";
        out += "\r\n";
        s->write(out);
    }

    void handle(QTcpSocket* socket, const QByteArray& head, const QByteArray& requestBody = {}) {
        QPointer<TestHttpServer> self(this);
        QPointer<QTcpSocket> guard(socket);
        if (!guard) return;
        const QList<QByteArray> lines = head.split('\n');
        const QList<QByteArray> requestLine = lines.value(0).trimmed().split(' ');
        RecordedRequest req;
        req.body = requestBody;
        req.method = requestLine.value(0);
        req.target = requestLine.value(1);
        for (int i = 1; i < lines.size(); ++i) {
            const int colon = lines[i].indexOf(':');
            if (colon > 0) req.headers.insert(lines[i].left(colon).trimmed().toLower(), lines[i].mid(colon + 1).trimmed());
        }
        {
            QMutexLocker l(&m_mutex);
            m_requests.push_back(req);
        }
        const auto nonce = req.headers.value("x-nodetool-instance-nonce");
        m_instanceProof = nonce.isEmpty() || m_instanceSecret.isEmpty() ? QByteArray()
            : QMessageAuthenticationCode::hash(nonce, m_instanceSecret, QCryptographicHash::Sha256).toHex();
        const QUrl url(QString::fromLatin1(req.target));
        const QByteArray path = url.path(QUrl::FullyEncoded).toLatin1();

        if ((path.startsWith("/trpc/") || path == "/api/assets") && req.method == "POST" && m_post) {
            const QByteArray body = m_post(path, requestBody);
            if (!self || !guard || !guard->isOpen()) return;
            writeHead(guard, 200, "OK",
                      {{"Content-Type", "application/json"}, {"Content-Length", QByteArray::number(body.size())}});
            guard->write(body);
            return;
        }
        if (path.startsWith("/trpc/") && m_json) {
            const QByteArray body = m_json(path, url);
            if (!self || !guard || !guard->isOpen()) return;
            writeHead(guard, 200, "OK",
                      {{"Content-Type", "application/json"}, {"Content-Length", QByteArray::number(body.size())}});
            guard->write(body);
            return;
        }
        if (!guard || !guard->isOpen()) return;
        ServedFile* f = nullptr;
        {
            QMutexLocker l(&m_mutex);
            auto it = m_files.find(path);
            if (it != m_files.end()) f = &it.value();
        }
        if (!f) {
            const QByteArray body = "{\"detail\":\"Not found\"}";
            writeHead(socket, 404, "Not Found", {{"Content-Length", QByteArray::number(body.size())}});
            socket->write(body);
            return;
        }
        if (!f->redirectTo.isEmpty()) {
            writeHead(socket, 302, "Found", {{"Location", f->redirectTo}, {"Content-Length", "0"}});
            return;
        }
        const qint64 total = f->data.size();
        QHash<QByteArray, QByteArray> headers = f->extraHeaders;
        headers.insert("Accept-Ranges", "bytes");
        qint64 start = 0;
        int status = f->status;
        const QByteArray range = req.headers.value("range");
        if (!range.isEmpty() && !f->ignoreRange && range.startsWith("bytes=") && range.endsWith('-')) {
            start = range.mid(6, range.size() - 7).toLongLong();
            if (start >= total) {
                writeHead(socket, 416, "Range Not Satisfiable",
                          {{"Content-Range", "bytes */" + QByteArray::number(total)}, {"Content-Length", "0"}});
                return;
            }
            status = 206;
            headers.insert("Content-Range", "bytes " + QByteArray::number(start) + '-' + QByteArray::number(total - 1) +
                                                '/' + QByteArray::number(f->wrongTotal ? total + 7 : total));
        }
        const QByteArray body = f->data.mid(start);
        if (f->closeDelimited) { headers.insert("Connection", "close"); }
        else { headers.insert("Content-Length", QByteArray::number(body.size())); }
        writeHead(socket, status, status == 206 ? "Partial Content" : "OK", headers);
        if (req.method == "HEAD") return;

        qint64 limit = body.size();
        bool drop = f->closeDelimited;
        if (f->dropAfterBytes > 0 && f->dropCount > 0) {
            --f->dropCount;
            limit = std::min<qint64>(limit, f->dropAfterBytes);
            drop = true;
        }
        if (f->chunkDelayMs <= 0) {
            socket->write(body.left(limit));
            if (drop) {
                socket->disconnectFromHost();
            }
            return;
        }
        // Slow: 16 KiB per tick.
        // native-rules #1: std::shared_ptr without a comment saying why unique ownership is impossible
        auto offset = std::make_shared<qint64>(0);
        auto* timer = new QTimer(socket);
        QObject::connect(timer, &QTimer::timeout, socket, [guard, timer, offset, body, limit, drop]() {
            if (!guard) return;
            const qint64 n = std::min<qint64>(16 * 1024, limit - *offset);
            guard->write(body.mid(*offset, n));
            *offset += n;
            if (*offset >= limit) {
                timer->stop();
                if (drop) {
                    guard->disconnectFromHost();
                }
            }
        });
        timer->start(f->chunkDelayMs);
    }

    mutable QMutex m_mutex;
    QHash<QTcpSocket*, ConnectionState> m_connections;
    QHash<QByteArray, ServedFile> m_files;
    std::vector<RecordedRequest> m_requests;
    JsonHandler m_json;
    PostHandler m_post;
    QHash<QByteArray, QByteArray> m_headers;
    QByteArray m_instanceSecret, m_instanceProof;
    // Declared last so child QTcpSockets are destroyed before m_connections and handlers.
    QTcpServer m_server;
};
