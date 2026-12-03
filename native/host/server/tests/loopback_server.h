#pragma once
#include <nodetool/host/server.h>
#include <QHostAddress>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QThread>
#include <QTimer>
#include <future>

namespace {
// Thread-safe flags shared by fixture, server and response timers.
struct TestSignals { std::atomic<bool> hold = false, entered = false, signedOut = false; };
// Its Net thread owns every socket. The test owns and joins this thread.
class LoopbackServer final : public QThread {
public:
    LoopbackServer(std::function<server::Response(const server::Request&)> handler, std::shared_ptr<TestSignals> flags)
        : m_handler(std::move(handler)), m_signals(std::move(flags)) {
        auto ready = m_ready.get_future(); start(); m_port = ready.get();
        if (!m_port) { wait(); throw std::runtime_error("LOOPBACK_UNAVAILABLE: listen denied by environment"); }
    }
    LoopbackServer(const LoopbackServer&) = delete;
    LoopbackServer& operator=(const LoopbackServer&) = delete;
    ~LoopbackServer() override { requestInterruption(); wait(); }
    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_port); }
    void run() override {
        QTcpServer server;
        QTimer stop;
        QObject::connect(&stop, &QTimer::timeout, &server, [] {
            if (QThread::currentThread()->isInterruptionRequested()) QThread::currentThread()->quit();
        });
        stop.start(1);
        QObject::connect(&server, &QTcpServer::newConnection, &server,
            [handler = m_handler, flags = m_signals, &server] {
                while (auto* socket = server.nextPendingConnection()) {
                    QPointer<QTcpSocket> peer(socket);
                    // Parsing and delayed response flags share the request buffer.
                    auto buffer = std::make_shared<QByteArray>();
                    QObject::connect(socket, &QTcpSocket::readyRead, &server, [peer, buffer, handler, flags] {
                        if (!peer) return;
                        buffer->append(peer->readAll());
                        const auto end = buffer->indexOf("\r\n\r\n");
                        if (end < 0) return;
                        const auto lines = buffer->left(end).split('\n');
                        buffer->clear();
                        const auto first = lines.front().trimmed().split(' ');
                        if (first.size() != 3) { peer->abort(); return; }
                        server::Request request;
                        request.head = first[0] == "HEAD";
                        request.url = "http://127.0.0.1:" + std::to_string(peer->localPort()) + first[1].toStdString();
                        for (const auto& line : lines) {
                            const auto colon = line.indexOf(':');
                            if (colon > 0) request.headers[line.left(colon).trimmed().toLower().toStdString()] = line.mid(colon + 1).trimmed().toStdString();
                        }
                        auto response = handler(request);
                        const bool media = QUrl(QString::fromStdString(request.url)).path().startsWith("/media/") ||
                            QUrl(QString::fromStdString(request.url)).path().startsWith("/api/assets/packages/");
                        QByteArray headers = "HTTP/1.1 " + QByteArray::number(response.status) + " Response\r\nConnection: close\r\n";
                        const auto framing = response.headers.contains("x-test-framing") ? response.headers.at("x-test-framing") : std::string{};
                        response.headers.erase("x-test-framing");
                        if (framing == "chunked") {
                            response.headers["transfer-encoding"] = "chunked";
                            response.body = QByteArray::number(qsizetype(response.body.size()), 16).toStdString() + "\r\n" + response.body + "\r\n0\r\n\r\n";
                        } else if (framing.empty() && !response.headers.contains("content-length")) response.headers["content-length"] = std::to_string(response.body.size());
                        for (const auto& [key, value] : response.headers) headers += QByteArray::fromStdString(key + ": " + value + "\r\n");
                        peer->write(headers + "\r\n");
                        if (request.head) { peer->disconnectFromHost(); return; }
                        if (!media || !flags->hold.load()) {
                            peer->write(QByteArray::fromStdString(response.body)); peer->disconnectFromHost(); return;
                        }
                        flags->entered.store(true);
                        // QObject tree owns the response timer through the socket.
                        auto* timer = new QTimer(peer); // NOLINT(cppcoreguidelines-owning-memory): parented to socket
                        QObject::connect(timer, &QTimer::timeout, peer, [peer, timer = QPointer<QTimer>(timer), flags, body = QByteArray::fromStdString(response.body)] {
                            if (!peer || !timer) return;
                            if (flags->signedOut.load()) { timer->stop(); peer->abort(); return; }
                            if (flags->hold.load()) return;
                            timer->stop(); peer->write(body); peer->disconnectFromHost();
                        });
                        timer->start(1);
                    });
                    QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
                }
            });
        if (!server.listen(QHostAddress::LocalHost, 0)) { m_ready.set_value(0); return; }
        m_ready.set_value(server.serverPort());
        exec();
    }
private:
    const std::function<server::Response(const server::Request&)> m_handler;
    // Timers can remain alive until the socket-owning thread finishes joining.
    std::shared_ptr<TestSignals> m_signals;
    std::promise<unsigned> m_ready;
    unsigned m_port = 0;
};
}
