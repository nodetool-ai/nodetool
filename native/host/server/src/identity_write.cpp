#include "identity_write.h"

#include <QByteArray>
#include <QCryptographicHash>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QMessageAuthenticationCode>
#include <QNetworkProxy>
#include <QNetworkRequest>
#include <QRandomGenerator>
#include <QSslSocket>
#include <QTcpSocket>
#include <QThread>
#include <QTimer>
#include <QUrl>

#include <algorithm>
#include <memory>
#include <utility>

namespace nodetool::host::server::internal {
namespace {

constexpr qsizetype kMaxResponse = qsizetype{64} * 1024 * 1024;

// Single-threaded helper (calling Work thread only). Owns its socket and local event loop.
class Connection {
public:
    Connection(int timeout, bool tls, std::stop_token stopToken)
        : stop(std::move(stopToken)),
          socket(tls ? std::make_unique<QSslSocket>() : std::make_unique<QTcpSocket>()),
          timeoutMs(timeout) {
        socket->setProxy(QNetworkProxy::NoProxy);
        socket->setReadBufferSize(qint64{64} * 1024);
        idle.start();
        QObject::connect(socket.get(), &QTcpSocket::readyRead, &loop, [this]() {
            idle.restart();
            loop.quit();
        });
        QObject::connect(socket.get(), &QTcpSocket::bytesWritten, &loop, [this]() {
            idle.restart();
            loop.quit();
        });
        QObject::connect(socket.get(), &QTcpSocket::connected, &loop, &QEventLoop::quit);
        QObject::connect(socket.get(), &QTcpSocket::disconnected, &loop, &QEventLoop::quit);
        QObject::connect(socket.get(), &QTcpSocket::errorOccurred, &loop, &QEventLoop::quit);
        if (auto* ssl = qobject_cast<QSslSocket*>(socket.get())) {
            QObject::connect(ssl, &QSslSocket::encrypted, &loop, &QEventLoop::quit);
        }
    }

    bool budget() {
        if (stop.stop_requested() || QThread::currentThread()->isInterruptionRequested()) {
            socket->abort();
            error = Error{Errc::Cancelled, "server write cancelled", {}};
            return false;
        }
        if (timeoutMs > 0 && idle.elapsed() >= timeoutMs) {
            error = Error{Errc::Timeout, "server write timed out", {}, true};
            return false;
        }
        return true;
    }

    bool wait(const std::function<bool()>& done) {
        while (budget()) {
            if (socket->bytesAvailable() > 0) {
                pending += socket->readAll();
            }
            if (pending.size() > kMaxResponse + 65536) {
                return fail("HTTP response is too large");
            }
            if (done()) {
                return true;
            }
            if (socket->state() == QAbstractSocket::UnconnectedState) {
                return fail(("server connection closed: " + socket->errorString()).toStdString());
            }
            qint64 left = stop.stop_possible() ? 5 : 25;
            if (timeoutMs > 0) {
                left = std::min(left, timeoutMs - idle.elapsed());
            }
            QTimer timer;
            timer.setSingleShot(true);
            QObject::connect(&timer, &QTimer::timeout, &loop, &QEventLoop::quit);
            timer.start(static_cast<int>(std::max<qint64>(1, left)));
            loop.exec();
        }
        return false;
    }

    bool fail(std::string message) {
        error = Error{Errc::Offline, std::move(message), {}, true};
        return false;
    }

    bool send(const QByteArray& bytes) {
        if (!budget()) {
            return false;
        }
        if (socket->state() != QAbstractSocket::ConnectedState) {
            return fail("server connection closed before write");
        }
        if (socket->write(bytes) != bytes.size()) {
            return fail(socket->errorString().toStdString());
        }
        return wait([this]() { return socket->bytesToWrite() == 0; });
    }

    bool take(qsizetype size, std::string& out) {
        if (size < 0 || size > kMaxResponse) {
            return fail("HTTP body is too large");
        }
        if (!wait([&]() { return pending.size() >= size; })) {
            return false;
        }
        out.append(pending.constData(), static_cast<std::size_t>(size));
        pending.remove(0, size);
        return true;
    }

    bool line(QByteArray& out) {
        if (!wait([this]() { return pending.contains("\r\n") || pending.size() > 65536; })) {
            return false;
        }
        const auto end = pending.indexOf("\r\n");
        if (end < 0 || end > 65536) {
            return fail("invalid HTTP line");
        }
        out = pending.first(end);
        pending.remove(0, end + 2);
        return true;
    }

    bool response(Response& out, bool proof, const std::function<bool()>& checkHeaders = {}) {
        QByteArray value;
        if (!line(value)) {
            return false;
        }
        const auto status = value.split(' ');
        bool valid = false;
        out.status = status.value(1).toInt(&valid);
        if (!value.startsWith("HTTP/1.1 ") || !valid || out.status < 200 || out.status > 599) {
            return fail("invalid HTTP status");
        }
        qsizetype headerSize = 0;
        while (true) {
            if (!line(value)) {
                return false;
            }
            if (value.isEmpty()) {
                break;
            }
            headerSize += value.size();
            const auto colon = value.indexOf(':');
            if (colon <= 0 || headerSize > 65536) {
                return fail("invalid HTTP headers");
            }
            const auto name = value.first(colon).toLower().toStdString();
            if (out.headers.contains(name)) {
                return fail("duplicate HTTP header");
            }
            out.headers.emplace(name, value.mid(colon + 1).trimmed().toStdString());
        }
        if (checkHeaders && !checkHeaders()) {
            return false;
        }
        if (out.headers.contains("transfer-encoding")) {
            auto encoding = QByteArray::fromStdString(out.headers.at("transfer-encoding")).toLower();
            if (encoding != "chunked" || out.headers.contains("content-length")) {
                return fail("invalid HTTP framing");
            }
            while (true) {
                if (!line(value)) {
                    return false;
                }
                const auto size = value.split(';').first().toLongLong(&valid, 16);
                if (!valid || size < 0 || size > kMaxResponse - static_cast<qsizetype>(out.body.size())) {
                    return fail("invalid chunk size");
                }
                if (size == 0) {
                    qsizetype trailers = 0;
                    do {
                        if (!line(value)) {
                            return false;
                        }
                        trailers += value.size();
                        if (trailers > 65536) {
                            return fail("HTTP trailers too large");
                        }
                    } while (!value.isEmpty());
                    return true;
                }
                if (!take(size, out.body)) {
                    return false;
                }
                std::string crlf;
                if (!take(2, crlf)) {
                    return false;
                }
                if (crlf != "\r\n") {
                    return fail("invalid chunk terminator");
                }
            }
        }
        if (out.headers.contains("content-length")) {
            const auto size = QByteArray::fromStdString(out.headers.at("content-length")).toLongLong(&valid);
            if (!valid) {
                return fail("invalid Content-Length");
            }
            return take(size, out.body);
        }
        if (out.status == 204 || out.status == 304) {
            return true;
        }
        if (proof) {
            return fail("identity answer has no HTTP framing");
        }
        if (!wait([this]() {
                return socket->state() == QAbstractSocket::UnconnectedState || pending.size() > kMaxResponse;
            })) {
            return false;
        }
        if (pending.size() > kMaxResponse) {
            return fail("HTTP body is too large");
        }
        out.body.assign(pending.constData(), static_cast<std::size_t>(pending.size()));
        pending.clear();
        return true;
    }

    QEventLoop loop;
    std::stop_token stop;
    std::unique_ptr<QTcpSocket> socket;
    Error error;

private:
    QByteArray pending;
    QElapsedTimer idle;
    int timeoutMs;
};

QByteArray nonce() {
    QByteArray bytes;
    for (int i = 0; i < 4; ++i) {
        bytes += QByteArray::number(QRandomGenerator::system()->generate64(), 16).rightJustified(16, '0');
    }
    return bytes;
}

QByteArray head(const QByteArray& method, const QNetworkRequest& request, qint64 length, bool keepAlive) {
    const auto url = request.url();
    auto target = url.path(QUrl::FullyEncoded).toUtf8();
    if (target.isEmpty()) {
        target = "/";
    }
    if (url.hasQuery()) {
        target += '?' + url.query(QUrl::FullyEncoded).toUtf8();
    }
    auto host = url.host(QUrl::EncodeUnicode).toUtf8();
    if (host.contains(':')) {
        host = '[' + host + ']';
    }
    host += ':' + QByteArray::number(url.port(url.scheme() == u"https" ? 443 : 80));
    QByteArray result = method + ' ' + target + " HTTP/1.1\r\nHost: " + host +
                        "\r\nConnection: " + (keepAlive ? "keep-alive" : "close") + "\r\n";
    for (const auto& name : request.rawHeaderList()) {
        result += name + ": " + request.rawHeader(name) + "\r\n";
    }
    if (method == "POST") {
        result += "Content-Length: " + QByteArray::number(length) + "\r\n";
    }
    return result + "\r\n";
}

}  // namespace

Result<Response> identityWrite(const Request& request, const std::string& expectedInstance,
                               int timeoutMs, std::stop_token stop) {
    QNetworkRequest netRequest(QUrl(QString::fromStdString(request.url)));
    for (const auto& [key, value] : request.headers) {
        netRequest.setRawHeader(QByteArray::fromStdString(key), QByteArray::fromStdString(value));
    }
    netRequest.setRawHeader("Content-Type", "application/json");

    const auto url = netRequest.url();
    if (url.scheme() != u"http" && url.scheme() != u"https") {
        return Error{Errc::Offline, "unsupported server scheme", {}, true};
    }
    for (const auto& name : netRequest.rawHeaderList()) {
        if (name.contains('\r') || name.contains('\n') || netRequest.rawHeader(name).contains('\r') ||
            netRequest.rawHeader(name).contains('\n')) {
            return Error{Errc::Offline, "invalid request header", {}, true};
        }
    }

    Connection connection(timeoutMs, url.scheme() == u"https", std::move(stop));
    auto* ssl = qobject_cast<QSslSocket*>(connection.socket.get());
    if (ssl) {
        ssl->connectToHostEncrypted(url.host(), static_cast<quint16>(url.port(443)));
    } else {
        connection.socket->connectToHost(url.host(), static_cast<quint16>(url.port(80)));
    }
    if (!connection.wait([&]() {
            return ssl ? ssl->isEncrypted() : connection.socket->state() == QAbstractSocket::ConnectedState;
        })) {
        return connection.error;
    }

    auto ready = netRequest;
    ready.setUrl(url.resolved(QUrl(QStringLiteral("/ready"))));
    ready.setRawHeader("Content-Type", {});
    const auto challenge = nonce();
    ready.setRawHeader("x-nodetool-instance-nonce", challenge);
    if (!connection.send(head("GET", ready, 0, true))) {
        return connection.error;
    }

    Response proof;
    const auto secret = QByteArray::fromStdString(expectedInstance);
    const auto expected = QMessageAuthenticationCode::hash(challenge, secret, QCryptographicHash::Sha256).toHex();
    const auto checkProof = [&]() {
        if (proof.status >= 300 && proof.status < 400) {
            connection.error = Error{Errc::Offline, "refusing an identity redirect", {}, true};
            return false;
        }
        const auto found = proof.headers.find("x-nodetool-instance-proof");
        const auto actual = found == proof.headers.end() ? QByteArray{} : QByteArray::fromStdString(found->second);
        unsigned int difference = static_cast<unsigned int>(actual.size() ^ expected.size());  // NOLINT(bugprone-signed-bitwise): response sizes are nonnegative and bounded by kMaxResponse.
        for (qsizetype i = 0; i < expected.size(); ++i) {
            difference |= static_cast<unsigned char>(expected[i]) ^
                          static_cast<unsigned char>(i < actual.size() ? actual[i] : 0);  // NOLINT(bugprone-signed-bitwise): byte operands promote to nonnegative int values.
        }
        if (difference != 0 || proof.status < 200 || proof.status >= 300) {
            connection.error = Error{Errc::WrongServer, "refusing to write: not the expected server instance", {}};
            return false;
        }
        return true;
    };
    if (!connection.response(proof, true, checkProof)) {
        return connection.error;
    }
    if (!connection.budget()) {
        return connection.error;
    }
    const auto connIt = proof.headers.find("connection");
    if (connIt != proof.headers.end() && QByteArray::fromStdString(connIt->second).toLower() == "close") {
        return Error{Errc::Offline, "server connection closed before write", {}, true};
    }

    const auto body = QByteArray::fromStdString(request.body);
    if (!connection.send(head("POST", netRequest, body.size(), false)) || !connection.send(body)) {
        return connection.error;
    }
    Response response;
    if (!connection.response(response, false)) {
        return connection.error;
    }
    return response;
}

}  // namespace nodetool::host::server::internal
