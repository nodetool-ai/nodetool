#include "documentservice/SharedEndpoint.h"
#include "documentservice/Checkpoint.h"
#include "documentservice/Session.h"

#include <QCommandLineParser>
#include <QCoreApplication>
#include <QCryptographicHash>
#include <QFile>
#include <QHostAddress>
#include <QJsonDocument>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTimer>
#include <QUuid>

#include <array>
#include <iostream>
#include <memory>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <atomic>
#include <thread>
#else
#include <QSocketNotifier>
#include <cerrno>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace {
using nt::documentservice::Checkpoint;
using nt::documentservice::Session;

constexpr qint64 maxOpenRequest = 4096;
constexpr qint64 maxRequest = 1024 * 1024;
constexpr qint64 maxQueue = 32 * 1024 * 1024;

QByteArray frame(const QJsonObject& value) {
    return QJsonDocument(value).toJson(QJsonDocument::Compact) + '\n';
}

void sendFrame(QTcpSocket& peer, const QByteArray& bytes) {
    if (peer.bytesToWrite() + bytes.size() > maxQueue || peer.write(bytes) != bytes.size()) {
        peer.abort(); // A lagging client reconnects for a snapshot.
    }
}

// Main event loop only. QTcpServer owns accepted sockets until deferred deletion.
class Server final : public QTcpServer {
public:
    Server(Session::Root root, std::unique_ptr<Checkpoint> checkpoint)
        : m_session(std::move(root)), m_checkpoint(std::move(checkpoint)) {
        if (m_checkpoint) {
            m_savedDocument = m_session.snapshot().value(u"document").toObject();
            const auto state = m_checkpoint->read();
            if (!state.isEmpty()) { recover(state); }
        }
        const QPointer<Server> self(this);
        connect(this, &QTcpServer::newConnection, this, [self] {
            while (self && self->hasPendingConnections()) { self->acceptPeer(); }
        });
    }

    void quitWhenIdle() {
        m_idle.setSingleShot(true);
        connect(&m_idle, &QTimer::timeout, this, [] { QCoreApplication::quit(); });
        m_idle.start(10000);
    }

    QJsonObject endpoint() const {
        return {{"port", serverPort()}, {"token", m_token}, {"service", "nodetool-document-service"},
                {"protocolVersion", 2}, {"kind", m_session.kind()}, {"persistent", bool(m_checkpoint)}};
    }

private:
    void recover(const QJsonObject& state) {
        const auto kind = m_session.kind();
        auto session = Session::recover(kind, state.value(u"session").toObject());
        const auto savedRevision = state.value(u"savedRevision").toInteger(-1);
        const auto savedDocument = state.value(u"savedDocument").toObject();
        const auto lastSave = state.value(u"lastSave").toObject();
        if (!session || savedRevision < 0 || savedRevision > session->revision() ||
            !Session::parse(kind, savedDocument) || !state.value(u"lastSave").isObject() ||
            (savedRevision > 0 && (lastSave.value(u"op").toString() != u"save" ||
                                   lastSave.value(u"expectedRevision").toInteger(-1) != savedRevision ||
                                   lastSave.value(u"mutationId").toString().isEmpty()))) {
            throw std::runtime_error("Invalid document session checkpoint");
        }
        m_session = std::move(*session);
        m_savedRevision = savedRevision;
        m_savedDocument = savedDocument;
        m_lastSave = lastSave;
    }

    QJsonObject snapshot() const {
        auto value = m_session.snapshot();
        if (m_checkpoint) { value.insert("savedRevision", m_savedRevision); }
        return value;
    }

    QJsonObject error(const QJsonObject& request, const char* code) const {
        QJsonObject value{{"type", "error"}, {"code", QLatin1String(code)}, {"revision", m_session.revision()},
                          {"mutationId", request.value(u"mutationId").toString()}};
        if (m_checkpoint) { value.insert("savedRevision", m_savedRevision); }
        return value;
    }

    bool persist(const Session& session, qint64 savedRevision, const QJsonObject& savedDocument,
                 const QJsonObject& lastSave) const {
        return m_checkpoint->write({{"session", session.checkpoint()}, {"savedRevision", savedRevision},
                                    {"savedDocument", savedDocument}, {"lastSave", lastSave}});
    }

    QJsonObject save(const QJsonObject& request) {
        if (!m_checkpoint) { return error(request, "persistence_disabled"); }
        const auto id = request.value(u"mutationId").toString();
        if (id.isEmpty() || id.size() > 128) { return error(request, "invalid_mutation_id"); }
        if (m_lastSave.value(u"mutationId") == id) {
            if (m_lastSave != request) { return error(request, "mutation_id_reused"); }
            return {{"type", "save_replay"}, {"revision", m_savedRevision},
                    {"savedRevision", m_savedRevision}, {"mutationId", id}};
        }
        if (request.value(u"expectedRevision").toInteger(-1) != m_session.revision()) {
            return error(request, "revision_conflict");
        }
        if (request.value(u"expectedSavedRevision").toInteger(-1) != m_savedRevision) {
            return error(request, "saved_revision_conflict");
        }
        if (m_savedRevision == m_session.revision()) { return error(request, "already_saved"); }
        const auto document = m_session.snapshot().value(u"document").toObject();
        if (!persist(m_session, m_session.revision(), document, request)) {
            return error(request, "checkpoint_write_failed");
        }
        m_savedRevision = m_session.revision();
        m_savedDocument = document;
        m_lastSave = request;
        return {{"type", "saved"}, {"revision", m_savedRevision}, {"savedRevision", m_savedRevision},
                {"mutationId", id}};
    }

    QJsonObject apply(const QJsonObject& request) {
        if (!m_checkpoint) { return m_session.apply(request); }
        // Keep the accepted in-memory state and subscriptions unchanged if the write fails.
        auto next = m_session;
        auto event = next.apply(request);
        if (event.value(u"type").toString() == u"changed") {
            if (!persist(next, m_savedRevision, m_savedDocument, m_lastSave)) {
                return error(request, "checkpoint_write_failed");
            }
            m_session = std::move(next);
        }
        event.insert("savedRevision", m_savedRevision);
        return event;
    }

    void acceptPeer() {
        const QPointer<QTcpSocket> peer(nextPendingConnection());
        if (!peer) { return; }
        connect(peer, &QTcpSocket::disconnected, peer, &QObject::deleteLater);
        if (m_peers.size() >= 16) { peer->abort(); return; }
        m_peers.append(peer);
        if (m_idle.isActive()) { m_idle.stop(); }
        peer->setReadBufferSize(maxOpenRequest + 1);
        peer->setSocketOption(QAbstractSocket::LowDelayOption, 1);
        const QPointer<Server> self(this);
        connect(peer, &QTcpSocket::disconnected, this, [self, peer] {
            if (!self) { return; }
            self->m_peers.removeAll(peer);
            if (self->m_peers.isEmpty() && self->m_idle.isSingleShot()) { self->m_idle.start(3000); }
        });
        QTimer::singleShot(5000, peer, [peer] {
            if (peer && !peer->property("open").toBool()) { peer->abort(); }
        });
        connect(peer, &QTcpSocket::readyRead, this, [self, peer] {
            if (self && peer) { self->drain(*peer); }
        });
        drain(*peer);
    }

    void drain(QTcpSocket& peer) {
        while (peer.canReadLine()) {
            const auto line = peer.readLine();
            if (line.size() > requestLimit(peer)) { peer.abort(); return; }
            const auto request = QJsonDocument::fromJson(line).object();
            if (!peer.property("open").toBool()) {
                if (request.value(u"op").toString() != u"open" ||
                    request.value(u"token").toString() != m_token) {
                    peer.abort();
                    return;
                }
                peer.setProperty("open", true);
                peer.setReadBufferSize(maxRequest + 1);
                sendFrame(peer, frame(snapshot()));
            } else if (request.value(u"op").toString() == u"read") {
                sendFrame(peer, frame(snapshot()));
            } else if (request.value(u"op").toString() == u"read_saved") {
                if (m_checkpoint) {
                    sendFrame(peer, frame({{"type", "saved_snapshot"}, {"revision", m_savedRevision},
                                           {"document", m_savedDocument}}));
                } else {
                    sendFrame(peer, frame(error(request, "persistence_disabled")));
                }
            } else if (request.value(u"op").toString() == u"commands") {
                sendFrame(peer, frame(m_session.commands(request.value(u"format").toString() == u"canonical")));
            } else {
                const auto result = request.value(u"op").toString() == u"save" ? save(request) : apply(request);
                const auto bytes = frame(result);
                const auto type = result.value(u"type").toString();
                if (type == u"changed" || type == u"saved") {
                    const auto peers = m_peers; // abort() may synchronously remove a peer.
                    for (const auto& client : peers) {
                        if (client && client->property("open").toBool()) { sendFrame(*client, bytes); }
                    }
                } else {
                    sendFrame(peer, bytes);
                }
            }
        }
        if (peer.bytesAvailable() >= requestLimit(peer)) { peer.abort(); }
    }

    static qint64 requestLimit(const QTcpSocket& peer) {
        return peer.property("open").toBool() ? maxRequest : maxOpenRequest;
    }

    QTimer m_idle;
    Session m_session;
    std::unique_ptr<Checkpoint> m_checkpoint;
    qint64 m_savedRevision = 0;
    QJsonObject m_savedDocument;
    QJsonObject m_lastSave;
    QList<QPointer<QTcpSocket>> m_peers;
    const QString m_token = QUuid::createUuid().toString(QUuid::Id128);
};

#ifdef _WIN32
// Thread-safe: worker thread reads stdin until EOF or CancelSynchronousIo();
// shared State owns the stop/exit flags (no raw `this` capture), and quit is
// marshalled to the main event loop via QMetaObject::invokeMethod.
class StdinEofWatcher final {
public:
    explicit StdinEofWatcher(QCoreApplication& app)
        : m_state(std::make_shared<State>()) {
        const QPointer<QCoreApplication> appPtr(&app);
        // Shared ownership lets the worker thread outlive any local scope cleanly
        // until join() in ~StdinEofWatcher without capturing raw `this`.
        const std::shared_ptr<State> state = m_state;
        m_thread = std::thread([state, appPtr] {
            const auto markExited = [&state] { state->exited.store(true, std::memory_order_release); };
            const HANDLE handle = GetStdHandle(STD_INPUT_HANDLE);
            if (handle == INVALID_HANDLE_VALUE || handle == nullptr) {
                if (appPtr && !state->stopping.load(std::memory_order_acquire)) {
                    QMetaObject::invokeMethod(appPtr, &QCoreApplication::quit, Qt::QueuedConnection);
                }
                markExited();
                return;
            }
            std::array<char, 256> buffer{};
            DWORD bytesRead = 0;
            while (!state->stopping.load(std::memory_order_acquire)) {
                const BOOL ok = ReadFile(handle, buffer.data(), static_cast<DWORD>(buffer.size()), &bytesRead, nullptr);
                if (state->stopping.load(std::memory_order_acquire)) {
                    markExited();
                    return;
                }
                if (!ok || bytesRead == 0) {
                    if (appPtr) {
                        QMetaObject::invokeMethod(appPtr, &QCoreApplication::quit, Qt::QueuedConnection);
                    }
                    markExited();
                    return;
                }
            }
            markExited();
        });
    }

    ~StdinEofWatcher() {
        m_state->stopping.store(true, std::memory_order_release);
        if (m_thread.joinable()) {
            const HANDLE threadHandle = static_cast<HANDLE>(m_thread.native_handle());
            while (!m_state->exited.load(std::memory_order_acquire)) {
                CancelSynchronousIo(threadHandle);
                WaitForSingleObject(threadHandle, 10);
            }
            m_thread.join();
        }
    }

    StdinEofWatcher(const StdinEofWatcher&) = delete;
    StdinEofWatcher& operator=(const StdinEofWatcher&) = delete;
    StdinEofWatcher(StdinEofWatcher&&) = delete;
    StdinEofWatcher& operator=(StdinEofWatcher&&) = delete;

private:
    struct State {
        std::atomic<bool> stopping{false};
        std::atomic<bool> exited{false};
    };

    std::shared_ptr<State> m_state;
    std::thread m_thread;
};
#else
// Main event loop only. Watches STDIN_FILENO via QSocketNotifier and quits cleanly at EOF.
class StdinEofWatcher final : public QObject {
public:
    explicit StdinEofWatcher(QCoreApplication& app) : m_app(&app) {
        struct stat st {};
        if (::fstat(STDIN_FILENO, &st) != 0) {
            scheduleQuit();
            return;
        }
        if (!S_ISFIFO(st.st_mode) && !S_ISSOCK(st.st_mode) && ::isatty(STDIN_FILENO) == 0) {
            // Regular files and /dev/null are not pollable with epoll; drain directly to EOF.
            std::array<char, 256> buffer{};
            for (;;) {
                const ssize_t count = ::read(STDIN_FILENO, buffer.data(), buffer.size());
                if (count < 0 && errno == EINTR) { continue; }
                if (count <= 0) { break; }
            }
            scheduleQuit();
            return;
        }
        m_notifier = std::make_unique<QSocketNotifier>(STDIN_FILENO, QSocketNotifier::Read);
        const QPointer<StdinEofWatcher> self(this);
        connect(m_notifier.get(), &QSocketNotifier::activated, this, [self] {
            if (self) { self->onReadable(); }
        });
    }

    ~StdinEofWatcher() override {
        if (m_notifier) { m_notifier->setEnabled(false); }
    }

    StdinEofWatcher(const StdinEofWatcher&) = delete;
    StdinEofWatcher& operator=(const StdinEofWatcher&) = delete;
    StdinEofWatcher(StdinEofWatcher&&) = delete;
    StdinEofWatcher& operator=(StdinEofWatcher&&) = delete;

private:
    void onReadable() {
        std::array<char, 256> buffer{};
        const ssize_t count = ::read(STDIN_FILENO, buffer.data(), buffer.size());
        if (count > 0) { return; }
        if (count < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) { return; }
        if (m_notifier) { m_notifier->setEnabled(false); }
        if (m_app) { m_app->quit(); }
    }

    void scheduleQuit() {
        const QPointer<QCoreApplication> appPtr(m_app);
        QTimer::singleShot(0, this, [appPtr] {
            if (appPtr) { appPtr->quit(); }
        });
    }

    QPointer<QCoreApplication> m_app;
    std::unique_ptr<QSocketNotifier> m_notifier;
};
#endif
} // namespace

int main(int argc, char** argv) {
    QCoreApplication app(argc, argv);
    QCommandLineParser parser;
    parser.setApplicationDescription(QStringLiteral("Open one document for loopback editing"));
    parser.addHelpOption();
    parser.addOption({QStringLiteral("shared"), QStringLiteral("Join a persistent session by canonical seed path")});
    parser.addOption({QStringLiteral("exit-on-stdin-close"),
                      QStringLiteral("Exit cleanly when standard input closes (non-shared mode only)")});
    parser.addOption({QStringLiteral("storyboard"), QStringLiteral("Open a storyboard instead of a timeline")});
    parser.addOption({QStringLiteral("script"), QStringLiteral("Open a script instead of a timeline")});
    parser.addOption({QStringLiteral("state"), QStringLiteral("Use a recoverable session checkpoint"),
                      QStringLiteral("file")});
    parser.addPositionalArgument(QStringLiteral("document"), QStringLiteral("Seed document JSON file"));
    parser.process(app);
    const auto inputs = parser.positionalArguments();
    const bool storyboard = parser.isSet(QStringLiteral("storyboard"));
    const bool script = parser.isSet(QStringLiteral("script"));
    if (inputs.size() != 1 || (storyboard && script)) {
        qCritical("Expected a timeline JSON file, --storyboard FILE or --script FILE");
        return 2;
    }
    const auto kind = storyboard ? QStringLiteral("storyboard")
                                  : script ? QStringLiteral("script") : QStringLiteral("timeline");
    QFile file(inputs.front());
    if (!file.open(QIODevice::ReadOnly) || file.size() > 16 * 1024 * 1024) { return 2; }
    const auto seed = file.readAll();
    file.close();
    try {
        auto initial = Session::parse(kind, QJsonDocument::fromJson(seed).object());
        if (!initial) {
            qCritical("Invalid %s seed document", qPrintable(kind));
            return 2;
        }
        std::unique_ptr<nt::documentservice::SharedEndpoint> shared;
        const bool exitOnStdinClose = parser.isSet(QStringLiteral("exit-on-stdin-close"));
        if (exitOnStdinClose && parser.isSet(QStringLiteral("shared"))) {
            qCritical("--exit-on-stdin-close is not supported with --shared");
            return 2;
        }
        if (parser.isSet(QStringLiteral("shared")) && !parser.isSet(QStringLiteral("state"))) { return 2; }
        std::unique_ptr<Checkpoint> checkpoint;
        if (parser.isSet(QStringLiteral("state"))) {
            const auto digest = QString::fromLatin1(QCryptographicHash::hash(seed, QCryptographicHash::Sha256).toHex());
            if (parser.isSet(QStringLiteral("shared"))) {
                shared = std::make_unique<nt::documentservice::SharedEndpoint>(
                    inputs.front(), parser.value(QStringLiteral("state")), kind, digest);
                const auto existing = shared->acquire();
                if (!existing.isEmpty()) {
                    std::cout << frame(existing).constData() << std::flush;
                    return 0;
                }
            }
            checkpoint = std::make_unique<Checkpoint>(parser.value(QStringLiteral("state")), inputs.front(), kind, digest);
        }
        Server server(std::move(*initial), std::move(checkpoint));
        if (!server.listen(QHostAddress::LocalHost, 0)) { return 3; }
        std::unique_ptr<StdinEofWatcher> stdinWatcher;
        if (exitOnStdinClose) {
            stdinWatcher = std::make_unique<StdinEofWatcher>(app);
        }
        if (shared) {
            shared->publish(server.endpoint());
            server.quitWhenIdle();
        }
        std::cout << frame(server.endpoint()).constData() << std::flush;
        return app.exec();
    } catch (const std::exception& e) {
        qCritical("%s", e.what());
        return 2;
    }
}
