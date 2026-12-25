#include "documentservice/SharedEndpoint.h"
#include "documentservice/Checkpoint.h"
#include "documentservice/Session.h"
#include "model/SnapshotJsonCache.h"

#include <QCommandLineParser>
#include <QCoreApplication>
#include <QCryptographicHash>
#include <QElapsedTimer>
#include <QFile>
#include <QHostAddress>
#include <QJsonArray>
#include <QJsonDocument>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTimer>
#include <QUuid>
#include <QVarLengthArray>

#include <algorithm>
#include <array>
#include <deque>
#include <iostream>
#include <memory>
#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
#include <string_view>
#endif
#include <utility>
#include <vector>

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
#include <csignal>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace {
using nt::documentservice::Checkpoint;
using nt::documentservice::Session;
using nt::documentservice::TimelineDeltaCache;

constexpr qint64 maxOpenRequest = 4096;
constexpr qint64 maxRequest = qint64{1024} * 1024;
constexpr qint64 maxQueue = qint64{4} * 1024 * 1024;
constexpr qint64 maxSingleFrame = qint64{24} * 1024 * 1024;
constexpr int maxReadsPerTurn = 4;
constexpr int maxMutationsPerTurn = 1;
constexpr qint64 writeStallTimeoutMs = 5000;
constexpr qint64 minStallProgressBytes = 65536;
constexpr int stallCheckIntervalMs = 500;

QByteArray frame(const QJsonObject& value) {
    return QJsonDocument(value).toJson(QJsonDocument::Compact) + '\n';
}

QByteArray jsonString(const QString& value) {
    const auto bytes = QJsonDocument(QJsonArray{value}).toJson(QJsonDocument::Compact);
    return bytes.mid(1, bytes.size() - 2);
}

#ifdef _WIN32
void installTerminationSignalHandler(QCoreApplication&) {}
#else
// Thread affinity: immutable after one-time initialization before signal installation;
// writeEnd is safe for async-signal-safe write(2) from the signal handler.
struct QuitPipe {
    int readEnd = -1;
    int writeEnd = -1;
};

QuitPipe openQuitPipe() {
    std::array<int, 2> fds{-1, -1};
    if (::pipe(fds.data()) != 0) { return {}; }
    for (const int fd : fds) {
        (void)::fcntl(fd, F_SETFD, FD_CLOEXEC);
        (void)::fcntl(fd, F_SETFL, O_NONBLOCK);
    }
    return {fds[0], fds[1]};
}

// Created once before installing signal handlers and never modified afterward so
// the async-signal-safe handler can wake the Qt event loop without mutable globals.
const QuitPipe& quitPipe() {
    static const QuitPipe pipe = openQuitPipe();
    return pipe;
}

extern "C" {
static void handleTerminationSignal(int /*signal*/) {
    const int saved = errno;
    const char byte = 1;
    (void)::write(quitPipe().writeEnd, &byte, 1);
    errno = saved;
}
}

void installTerminationSignalHandler(QCoreApplication& app) {
    const QuitPipe& pipe = quitPipe();
    if (pipe.readEnd < 0) { return; }
    // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to the application
    auto* notifier = new QSocketNotifier(static_cast<qintptr>(pipe.readEnd), QSocketNotifier::Read, &app);
    const QPointer<QCoreApplication> appPtr(&app);
    QObject::connect(notifier, &QSocketNotifier::activated, notifier, [appPtr] {
        std::array<char, 64> drained{};
        while (::read(quitPipe().readEnd, drained.data(), drained.size()) > 0) {}
        if (appPtr) { appPtr->quit(); }
    });
    struct sigaction action {};
    action.sa_handler = handleTerminationSignal;
    sigemptyset(&action.sa_mask);
    action.sa_flags = SA_RESETHAND | SA_RESTART;
    (void)::sigaction(SIGTERM, &action, nullptr);
    (void)::sigaction(SIGINT, &action, nullptr);
}
#endif

// Main event loop only. QTcpServer owns accepted sockets until deferred deletion.
// Checkpoint persistence writes run on Checkpoint's single worker thread and report
// completion back to this thread via queued invocation fenced by m_commitGeneration.
class Server final : public QTcpServer {
public:
    Server(Session::Root root, std::unique_ptr<Checkpoint> checkpoint)
        : m_seedRoot(root),
          m_session(std::move(root)),
          m_savedRoot(m_seedRoot),
          m_checkpoint(std::move(checkpoint)) {
        m_clock.start();
        if (m_checkpoint) {
            const auto state = m_checkpoint->read();
            if (!state.isEmpty()) { recover(state); }
        }
        m_stallCheck.setInterval(stallCheckIntervalMs);
        const QPointer<Server> self(this);
        connect(&m_stallCheck, &QTimer::timeout, this, [self] {
            if (self) { self->checkWriteStalls(); }
        });
        connect(this, &QTcpServer::newConnection, this, [self] {
            while (self && self->hasPendingConnections()) { self->acceptPeer(); }
        });
        if (auto* app = QCoreApplication::instance()) {
            connect(app, &QCoreApplication::aboutToQuit, this, [self] {
                if (self) { self->beginShutdown(); }
            });
        }
    }

    ~Server() override {
        beginShutdown();
        if (m_checkpoint) { m_checkpoint->shutdown(); }
    }

    Server(const Server&) = delete;
    Server& operator=(const Server&) = delete;
    Server(Server&&) = delete;
    Server& operator=(Server&&) = delete;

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
    // Main event loop only.
    struct PeerState {
        QPointer<QTcpSocket> socket;
        bool open = false;
        bool awaitingCommit = false;
        bool drainScheduled = false;
        qint64 stallSinceMs = -1;
        qint64 stallBytesDrained = 0;
        // FIFO accounting for a single admitted frame larger than maxQueue:
        // largeFrameSkip bytes queued ahead of it and largeFrameCredit bytes of
        // the large frame itself still in Qt's write buffer.
        qint64 largeFrameSkip = 0;
        qint64 largeFrameCredit = 0;
    };

    // Main event loop only.
    struct PendingMutation {
        QPointer<QTcpSocket> peer;
        QJsonObject request;
    };

    // Main event loop only.
    struct StagedDelivery {
        bool broadcast = false;
        QPointer<QTcpSocket> peer;
        QJsonObject request;
        QByteArray bytes;
    };

    // Main event loop only.
    struct StagedCommit {
        Session session;
        qint64 savedRevision = 0;
        Session::Root savedRoot;
        QByteArray savedDeltaBytes;
        QJsonObject lastSave;
        bool savedChanged = false;
        std::vector<StagedDelivery> deliveries;
    };

    void beginShutdown() {
        m_shuttingDown = true;
        m_stallCheck.stop();
        m_idle.stop();
    }

    void recover(const QJsonObject& state) {
        const auto kind = m_session.kind();
        auto session = Session::recover(kind, state.value(u"session").toObject(), &m_seedRoot);
        const auto savedRevision = state.value(u"savedRevision").toInteger(-1);
        const auto lastSave = state.value(u"lastSave").toObject();
        std::optional<Session::Root> savedRoot;
        QByteArray savedDeltaBytes;
        if (state.contains(u"savedMode")) {
            const auto mode = state.value(u"savedMode").toString();
            if (mode == u"seed") {
                savedRoot = m_seedRoot;
            } else if (mode == u"current" && session) {
                savedRoot = session->root();
            } else if (mode == u"seed_delta" && kind == u"timeline" &&
                       std::holds_alternative<nt::schema::Root>(m_seedRoot) &&
                       state.value(u"savedDelta").isObject()) {
                const auto deltaObj = state.value(u"savedDelta").toObject();
                auto applied = nt::documentservice::applyTimelineDelta(
                    std::get<nt::schema::Root>(m_seedRoot), deltaObj);
                if (applied && nt::documentservice::validIds(*applied)) {
                    savedRoot = Session::Root{std::move(applied)};
                    savedDeltaBytes = QJsonDocument(deltaObj).toJson(QJsonDocument::Compact);
                }
            }
        } else if (state.value(u"savedDocument").isObject()) {
            savedRoot = Session::parse(kind, state.value(u"savedDocument").toObject());
        }

        if (!session || savedRevision < 0 || savedRevision > session->revision() ||
            !savedRoot || !state.value(u"lastSave").isObject() ||
            (savedRevision > 0 && (lastSave.value(u"op").toString() != u"save" ||
                                   lastSave.value(u"expectedRevision").toInteger(-1) != savedRevision ||
                                   lastSave.value(u"mutationId").toString().isEmpty()))) {
            throw std::runtime_error("Invalid document session checkpoint");
        }
        m_session = std::move(*session);
        m_savedRevision = savedRevision;
        m_savedRoot = std::move(*savedRoot);
        m_savedDeltaBytes = std::move(savedDeltaBytes);
        m_lastSave = lastSave;
        invalidateSnapshotCache(true);
    }

    void invalidateSnapshotCache(bool savedAlso) {
        m_cachedSnapshotFrame.clear();
        m_cachedSnapshotRev = -1;
        m_cachedSnapshotSavedRev = -1;
        if (savedAlso) {
            m_cachedSavedSnapshotFrame.clear();
            m_cachedSavedFrameRev = -1;
        }
    }

    QJsonObject snapshot() const {
        auto value = m_session.snapshot();
        if (m_checkpoint) { value.insert("savedRevision", m_savedRevision); }
        return value;
    }

    const QByteArray& snapshotFrame() {
        if (!m_cachedSnapshotFrame.isEmpty() &&
            m_cachedSnapshotRev == m_session.revision() &&
            m_cachedSnapshotSavedRev == m_savedRevision) {
            return m_cachedSnapshotFrame;
        }
        if (const auto* timelineRoot = std::get_if<nt::schema::Root>(&m_session.root())) {
            const QByteArray docBytes = m_snapshotCache.serialize(*timelineRoot);
            const QByteArray historyBytes = QJsonDocument(m_session.historyObject()).toJson(QJsonDocument::Compact);
            QByteArray out;
            out.reserve(docBytes.size() + historyBytes.size() + 96);
            out += "{\"document\":";
            out += docBytes;
            out += ",\"history\":";
            out += historyBytes;
            out += ",\"revision\":";
            out += QByteArray::number(m_session.revision());
            if (m_checkpoint) {
                out += ",\"savedRevision\":";
                out += QByteArray::number(m_savedRevision);
            }
            out += ",\"type\":\"snapshot\"}\n";
            m_cachedSnapshotFrame = std::move(out);
        } else {
            m_cachedSnapshotFrame = frame(snapshot());
        }
        m_cachedSnapshotRev = m_session.revision();
        m_cachedSnapshotSavedRev = m_savedRevision;
        m_lastSnapshotSize = m_cachedSnapshotFrame.size();
        return m_cachedSnapshotFrame;
    }

    const QByteArray& savedSnapshotFrame() {
        if (!m_cachedSavedSnapshotFrame.isEmpty() && m_cachedSavedFrameRev == m_savedRevision) {
            return m_cachedSavedSnapshotFrame;
        }
        m_cachedSavedSnapshotFrame = frame({{"type", "saved_snapshot"},
                                            {"revision", m_savedRevision},
                                            {"document", Session::renderRoot(m_savedRoot)}});
        m_cachedSavedFrameRev = m_savedRevision;
        return m_cachedSavedSnapshotFrame;
    }

    QJsonObject errorAt(const QJsonObject& request, const char* code, qint64 revision, qint64 savedRevision) const {
        QJsonObject value{{"type", "error"}, {"code", QLatin1String(code)}, {"revision", revision},
                          {"mutationId", request.value(u"mutationId").toString()}};
        if (m_checkpoint) { value.insert("savedRevision", savedRevision); }
        return value;
    }

    QJsonObject error(const QJsonObject& request, const char* code) const {
        return errorAt(request, code, m_session.revision(), m_savedRevision);
    }

    QByteArray buildCheckpointBytes(const Session& session, qint64 savedRevision,
                                    const Session::Root& savedRoot, QByteArray& savedDeltaBytes,
                                    const QJsonObject& lastSave) {
        const QByteArray sessionBytes = session.checkpointBytes(m_seedRoot, &m_deltaCache);
        const QByteArray lastSaveBytes = QJsonDocument(lastSave).toJson(QJsonDocument::Compact);

        QByteArray savedPart;
        if (Session::sameRoot(savedRoot, m_seedRoot)) {
            savedPart = QByteArrayLiteral(",\"savedMode\":\"seed\"");
        } else if (Session::sameRoot(savedRoot, session.root())) {
            savedPart = QByteArrayLiteral(",\"savedMode\":\"current\"");
        } else if (std::holds_alternative<nt::schema::Root>(savedRoot) &&
                   std::holds_alternative<nt::schema::Root>(m_seedRoot)) {
            if (savedDeltaBytes.isEmpty()) {
                savedDeltaBytes = Session::encodeTimelineDeltaBytes(
                    *std::get<nt::schema::Root>(m_seedRoot),
                    std::get<nt::schema::Root>(savedRoot), nullptr);
            }
            savedPart.reserve(savedDeltaBytes.size() + 48);
            savedPart += ",\"savedMode\":\"seed_delta\",\"savedDelta\":";
            savedPart += savedDeltaBytes;
        } else {
            const QByteArray docBytes = QJsonDocument(Session::renderRoot(savedRoot)).toJson(QJsonDocument::Compact);
            savedPart.reserve(docBytes.size() + 24);
            savedPart += ",\"savedDocument\":";
            savedPart += docBytes;
        }

        QByteArray out;
        out.reserve(sessionBytes.size() + savedPart.size() + lastSaveBytes.size() + 192);
        out += "{\"version\":1,\"kind\":";
        out += jsonString(m_checkpoint->kind());
        out += ",\"seedDigest\":";
        out += jsonString(m_checkpoint->seedDigest());
        out += ",\"savedRevision\":";
        out += QByteArray::number(savedRevision);
        out += savedPart;
        out += ",\"lastSave\":";
        out += lastSaveBytes;
        out += ",\"session\":";
        out += sessionBytes;
        out += '}';
        return out;
    }

    QJsonObject evaluateSave(const Session& session, qint64& savedRevision, Session::Root& savedRoot,
                             QByteArray& savedDeltaBytes, QJsonObject& lastSave,
                             const QJsonObject& request, bool& mutated) const {
        mutated = false;
        if (!m_checkpoint) { return errorAt(request, "persistence_disabled", session.revision(), savedRevision); }
        const auto id = request.value(u"mutationId").toString();
        if (id.isEmpty() || id.size() > 128) {
            return errorAt(request, "invalid_mutation_id", session.revision(), savedRevision);
        }
        if (lastSave.value(u"mutationId") == id) {
            if (lastSave != request) {
                return errorAt(request, "mutation_id_reused", session.revision(), savedRevision);
            }
            return {{"type", "save_replay"}, {"revision", savedRevision},
                    {"savedRevision", savedRevision}, {"mutationId", id}};
        }
        if (request.value(u"expectedRevision").toInteger(-1) != session.revision()) {
            return errorAt(request, "revision_conflict", session.revision(), savedRevision);
        }
        if (request.value(u"expectedSavedRevision").toInteger(-1) != savedRevision) {
            return errorAt(request, "saved_revision_conflict", session.revision(), savedRevision);
        }
        if (savedRevision == session.revision()) {
            return errorAt(request, "already_saved", session.revision(), savedRevision);
        }
        savedRevision = session.revision();
        savedRoot = session.root();
        savedDeltaBytes.clear();
        lastSave = request;
        mutated = true;
        return {{"type", "saved"}, {"revision", savedRevision}, {"savedRevision", savedRevision},
                {"mutationId", id}};
    }

    void startNextCommit() {
        if (m_shuttingDown || m_commitInFlight || !m_checkpoint || m_queuedMutations.empty()) { return; }

        std::deque<PendingMutation> batch;
        batch.swap(m_queuedMutations);

        StagedCommit staged{m_session, m_savedRevision, m_savedRoot, m_savedDeltaBytes, m_lastSave, false, {}};
        bool anyDirty = false;
#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
        std::size_t dirtyCount = 0;
#endif

        for (auto& item : batch) {
            const bool isSave = item.request.value(u"op").toString() == u"save";
            QJsonObject result;
            bool mutated = false;
            if (isSave) {
                result = evaluateSave(staged.session, staged.savedRevision, staged.savedRoot,
                                      staged.savedDeltaBytes, staged.lastSave, item.request, mutated);
                if (mutated) { staged.savedChanged = true; }
            } else {
                result = staged.session.apply(item.request);
                result.insert("savedRevision", staged.savedRevision);
                mutated = result.value(u"type").toString() == u"changed";
            }

            const QByteArray bytes = frame(result);
            if (mutated) {
                anyDirty = true;
#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
                ++dirtyCount;
#endif
                staged.deliveries.push_back({true, std::move(item.peer), std::move(item.request), bytes});
            } else if (!anyDirty) {
                if (item.peer) {
                    sendFrame(*item.peer, bytes);
                    releasePeerAfterCommit(item.peer);
                }
            } else {
                staged.deliveries.push_back({false, std::move(item.peer), std::move(item.request), bytes});
            }
        }

        if (!anyDirty) { return; }

        QByteArray payload = buildCheckpointBytes(staged.session, staged.savedRevision, staged.savedRoot,
                                                  staged.savedDeltaBytes, staged.lastSave);
        m_staged = std::make_unique<StagedCommit>(std::move(staged));
        m_commitInFlight = true;
        const quint64 generation = ++m_commitGeneration;
#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
        if (!m_testBatchLogPath.isEmpty()) {
            appendTestBatchLog("commit " + QByteArray::number(generation) + ' ' +
                               QByteArray::number(static_cast<qint64>(batch.size())) + ' ' +
                               QByteArray::number(static_cast<qint64>(dirtyCount)) + '\n');
        }
#endif
        const QPointer<Server> self(this);
        m_checkpoint->writeAsync(generation, std::move(payload), this, [self](quint64 gen, bool ok) {
            if (self) { self->onCheckpointWritten(gen, ok); }
        });
    }

    void onCheckpointWritten(quint64 generation, bool ok) {
        if (m_shuttingDown || !m_commitInFlight || generation != m_commitGeneration || !m_staged) { return; }
        auto staged = std::move(m_staged);
        m_commitInFlight = false;

        if (ok) {
            m_session = std::move(staged->session);
            m_savedRevision = staged->savedRevision;
            m_savedRoot = std::move(staged->savedRoot);
            m_savedDeltaBytes = std::move(staged->savedDeltaBytes);
            m_lastSave = std::move(staged->lastSave);
            invalidateSnapshotCache(staged->savedChanged);

            for (const auto& delivery : staged->deliveries) {
                if (delivery.broadcast) {
                    broadcast(delivery.bytes);
                } else if (delivery.peer) {
                    sendFrame(*delivery.peer, delivery.bytes);
                }
            }
            for (const auto& delivery : staged->deliveries) {
                releasePeerAfterCommit(delivery.peer);
            }
        } else {
            for (const auto& delivery : staged->deliveries) {
                if (delivery.broadcast) {
                    if (delivery.peer) {
                        sendFrame(*delivery.peer, frame(error(delivery.request, "checkpoint_write_failed")));
                    }
                    releasePeerAfterCommit(delivery.peer);
                }
            }
            // Re-evaluate non-mutating requests that ran after a failed dirty mutation against the unchanged state.
            for (auto it = staged->deliveries.rbegin(); it != staged->deliveries.rend(); ++it) {
                if (!it->broadcast && it->peer) {
                    m_queuedMutations.push_front({std::move(it->peer), std::move(it->request)});
                }
            }
        }

        if (!m_queuedMutations.empty() && !m_shuttingDown) {
            startNextCommit();
        }
    }

    void releasePeerAfterCommit(const QPointer<QTcpSocket>& peer) {
        if (!peer) { return; }
        PeerState* state = findPeer(peer.data());
        if (!state) { return; }
        state->awaitingCommit = false;
        if (!shouldPauseReads(*state) && (peer->canReadLine() || peer->bytesAvailable() > 0)) {
            scheduleDrain(*peer);
        }
    }

    PeerState* findPeer(const QTcpSocket* peer) {
        for (auto& entry : m_peers) {
            if (entry.socket.data() == peer) { return &entry; }
        }
        return nullptr;
    }

    void removePeer(const QTcpSocket* peer) {
        const auto it = std::remove_if(m_peers.begin(), m_peers.end(), [peer](const PeerState& entry) {
            return !entry.socket || entry.socket.data() == peer;
        });
        m_peers.erase(it, m_peers.end());
        if (m_peers.empty()) {
            m_stallCheck.stop();
            if (!m_shuttingDown && m_idle.isSingleShot()) { m_idle.start(3000); }
        }
    }

    void abortPeer(QTcpSocket& peer) {
        removePeer(&peer);
        peer.abort();
        peer.deleteLater();
    }

    static void advanceLargeFrameDrain(PeerState& state, qint64 drained, qint64 remainingQueued) {
        if (drained > 0) {
            const qint64 skipUsed = std::min(state.largeFrameSkip, drained);
            state.largeFrameSkip -= skipUsed;
            const qint64 creditUsed = drained - skipUsed;
            state.largeFrameCredit = std::max<qint64>(0, state.largeFrameCredit - creditUsed);
        }
        if (remainingQueued <= 0) {
            state.largeFrameSkip = 0;
            state.largeFrameCredit = 0;
        } else {
            state.largeFrameCredit = std::min(state.largeFrameCredit, remainingQueued);
            state.largeFrameSkip = std::min(state.largeFrameSkip, remainingQueued - state.largeFrameCredit);
        }
    }

    void sendFrame(QTcpSocket& peer, const QByteArray& bytes) {
        PeerState* state = findPeer(&peer);
        if (!state) { return; }
        const qint64 queued = peer.bytesToWrite();
        advanceLargeFrameDrain(*state, 0, queued);
        const qint64 backlog = queued - state->largeFrameCredit;
        const bool isLarge = bytes.size() > maxQueue;
        bool overflow = false;
        if (bytes.size() > maxSingleFrame) {
            overflow = true;
        } else if (isLarge) {
            // Allow at most one oversized frame in flight at a time, provided the
            // non-large backlog ahead of it is within maxQueue.
            overflow = state->largeFrameCredit > 0 || backlog > maxQueue;
        } else {
            overflow = backlog + bytes.size() > maxQueue;
        }
        if (overflow || peer.write(bytes) != bytes.size()) {
            abortPeer(peer); // A lagging client reconnects for a snapshot.
            return;
        }
        const qint64 after = peer.bytesToWrite();
        if (isLarge) {
            state->largeFrameSkip = queued;
            state->largeFrameCredit = bytes.size();
            const qint64 flushed = std::max<qint64>(0, (queued + bytes.size()) - after);
            advanceLargeFrameDrain(*state, flushed, after);
        }
        if (after > 0 && state->stallSinceMs < 0) {
            state->stallSinceMs = m_clock.elapsed();
            state->stallBytesDrained = 0;
        }
    }

    void broadcast(const QByteArray& bytes) {
        QVarLengthArray<QPointer<QTcpSocket>, 16> targets;
        for (const auto& entry : m_peers) {
            if (entry.socket && entry.open) { targets.append(entry.socket); }
        }
        for (const auto& client : targets) {
            if (client) { sendFrame(*client, bytes); }
        }
    }

    bool shouldPauseReads(const PeerState& state) const {
        if (!state.socket) { return true; }
        const qint64 queued = state.socket->bytesToWrite();
        if (queued == 0) { return false; }
        const qint64 largeRemaining = std::min(state.largeFrameCredit, queued);
        if (largeRemaining > 0) { return true; }
        const qint64 headroom = std::max<qint64>(maxQueue / 2, m_lastSnapshotSize + 65536);
        return queued + headroom > maxQueue;
    }

    void onBytesWritten(QTcpSocket& peer, qint64 written) {
        PeerState* state = findPeer(&peer);
        if (!state) { return; }
        const qint64 remaining = peer.bytesToWrite();
        advanceLargeFrameDrain(*state, written, remaining);
        if (remaining == 0) {
            state->stallSinceMs = -1;
            state->stallBytesDrained = 0;
        } else if (written > 0) {
            state->stallBytesDrained += written;
            if (state->stallBytesDrained >= minStallProgressBytes) {
                state->stallSinceMs = m_clock.elapsed();
                state->stallBytesDrained = 0;
            }
        }
        if (!state->awaitingCommit && !shouldPauseReads(*state) &&
            (peer.canReadLine() || peer.bytesAvailable() > 0)) {
            scheduleDrain(peer);
        }
    }

    void checkWriteStalls() {
        if (m_shuttingDown || m_peers.empty()) { return; }
        const qint64 now = m_clock.elapsed();
        QVarLengthArray<QPointer<QTcpSocket>, 16> stalled;
        for (auto& entry : m_peers) {
            if (!entry.socket) { continue; }
            if (entry.socket->bytesToWrite() == 0) {
                entry.stallSinceMs = -1;
                entry.stallBytesDrained = 0;
                continue;
            }
            if (entry.stallSinceMs < 0) {
                entry.stallSinceMs = now;
                entry.stallBytesDrained = 0;
            } else if (now - entry.stallSinceMs >= writeStallTimeoutMs) {
                stalled.append(entry.socket);
            }
        }
        for (const auto& client : stalled) {
            if (client) { abortPeer(*client); }
        }
    }

    void scheduleDrain(QTcpSocket& peer) {
        if (m_shuttingDown) { return; }
        PeerState* state = findPeer(&peer);
        if (!state || state->drainScheduled || state->awaitingCommit) { return; }
        state->drainScheduled = true;
        const QPointer<Server> self(this);
        const QPointer<QTcpSocket> peerPtr(&peer);
        QTimer::singleShot(0, this, [self, peerPtr] {
            if (!self || !peerPtr) { return; }
            if (auto* current = self->findPeer(peerPtr.data())) {
                current->drainScheduled = false;
                self->drain(*peerPtr);
            }
        });
    }

    void acceptPeer() {
        const QPointer<QTcpSocket> peer(nextPendingConnection());
        if (!peer) { return; }
        connect(peer, &QTcpSocket::disconnected, peer, &QObject::deleteLater);
        if (m_shuttingDown || m_peers.size() >= 16) { peer->abort(); return; }
        m_peers.push_back({peer, false, false, false, -1, 0, 0, 0});
        if (m_idle.isActive()) { m_idle.stop(); }
        if (!m_stallCheck.isActive()) { m_stallCheck.start(); }
        peer->setReadBufferSize(maxOpenRequest + 1);
        peer->setSocketOption(QAbstractSocket::LowDelayOption, 1);
        const QPointer<Server> self(this);
        connect(peer, &QTcpSocket::disconnected, this, [self, peer] {
            if (self) { self->removePeer(peer.data()); }
        });
        connect(peer, &QIODevice::bytesWritten, this, [self, peer](qint64 bytes) {
            if (self && peer) { self->onBytesWritten(*peer, bytes); }
        });
        QTimer::singleShot(5000, peer, [self, peer] {
            if (!self || !peer) { return; }
            if (const auto* state = self->findPeer(peer.data()); state && !state->open) {
                self->abortPeer(*peer);
            }
        });
        connect(peer, &QTcpSocket::readyRead, this, [self, peer] {
            if (self && peer) { self->drain(*peer); }
        });
        drain(*peer);
    }

    void drain(QTcpSocket& peer) {
        if (m_shuttingDown) { return; }
        PeerState* state = findPeer(&peer);
        if (!state || state->awaitingCommit) { return; }

        int readsProcessed = 0;
        int mutationsProcessed = 0;
        const QPointer<QTcpSocket> peerGuard(&peer);

        while (peerGuard && peer.canReadLine()) {
            state = findPeer(&peer);
            if (!state || state->awaitingCommit) { return; }
            if (shouldPauseReads(*state)) { return; }
            if (readsProcessed >= maxReadsPerTurn || mutationsProcessed >= maxMutationsPerTurn) {
                scheduleDrain(peer);
                return;
            }
            const auto line = peer.readLine();
            if (line.size() > requestLimit(*state)) { abortPeer(peer); return; }
            const auto request = QJsonDocument::fromJson(line).object();
            if (!state->open) {
                if (request.value(u"op").toString() != u"open" ||
                    request.value(u"token").toString() != m_token) {
                    abortPeer(peer);
                    return;
                }
                state->open = true;
                peer.setReadBufferSize(maxRequest + 1);
                sendFrame(peer, snapshotFrame());
                ++readsProcessed;
            } else {
                const auto op = request.value(u"op").toString();
                if (op == u"read") {
                    sendFrame(peer, snapshotFrame());
                    ++readsProcessed;
                } else if (op == u"read_saved") {
                    if (m_checkpoint) {
                        sendFrame(peer, savedSnapshotFrame());
                    } else {
                        sendFrame(peer, frame(error(request, "persistence_disabled")));
                    }
                    ++readsProcessed;
                } else if (op == u"commands") {
                    sendFrame(peer, frame(m_session.commands(request.value(u"format").toString() == u"canonical")));
                    ++readsProcessed;
                } else {
                    ++mutationsProcessed;
                    if (!m_checkpoint) {
                        const auto result = op == u"save" ? error(request, "persistence_disabled")
                                                          : m_session.apply(request);
                        const auto bytes = frame(result);
                        if (result.value(u"type").toString() == u"changed") {
                            invalidateSnapshotCache(false);
                            broadcast(bytes);
                        } else {
                            sendFrame(peer, bytes);
                        }
                    } else {
                        state->awaitingCommit = true;
                        m_queuedMutations.push_back({peerGuard, request});
#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
                        if (!m_testBatchLogPath.isEmpty()) {
                            appendTestBatchLog("queued " + request.value(u"mutationId").toString().toUtf8() + ' ' +
                                               QByteArray::number(static_cast<qint64>(m_queuedMutations.size())) + '\n');
                        }
#endif
                        if (!m_commitInFlight) { startNextCommit(); }
                        return;
                    }
                }
            }
        }
        if (peerGuard) {
            if (const auto* current = findPeer(&peer);
                current && !peer.canReadLine() && peer.bytesAvailable() >= requestLimit(*current)) {
                abortPeer(peer);
            }
        }
    }

    static qint64 requestLimit(const PeerState& state) {
        return state.open ? maxRequest : maxOpenRequest;
    }

#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
#ifdef _WIN32
    // Main event loop only. Owns one Windows file handle (native rules 6, 9).
    class ScopedTestLogHandle {
    public:
        explicit ScopedTestLogHandle(HANDLE handle) noexcept : m_handle(handle) {}
        ~ScopedTestLogHandle() {
            if (*this) { (void)::CloseHandle(m_handle); }
        }
        ScopedTestLogHandle(const ScopedTestLogHandle&) = delete;
        ScopedTestLogHandle& operator=(const ScopedTestLogHandle&) = delete;
        ScopedTestLogHandle(ScopedTestLogHandle&&) = delete;
        ScopedTestLogHandle& operator=(ScopedTestLogHandle&&) = delete;

        explicit operator bool() const noexcept {
            return m_handle != INVALID_HANDLE_VALUE && m_handle != nullptr;
        }
        HANDLE get() const noexcept { return m_handle; }

    private:
        HANDLE m_handle = INVALID_HANDLE_VALUE;
    };

    void appendTestBatchLog(const QByteArray& line) const {
        if (m_testBatchLogPath.isEmpty() || line.isEmpty()) { return; }
        const std::wstring widePath = m_testBatchLogPath.toStdWString();
        constexpr DWORD kRejectedAttrs =
            static_cast<DWORD>(FILE_ATTRIBUTE_DIRECTORY) | static_cast<DWORD>(FILE_ATTRIBUTE_REPARSE_POINT);
        const DWORD attrs = ::GetFileAttributesW(widePath.c_str());
        if (attrs != INVALID_FILE_ATTRIBUTES && (attrs & kRejectedAttrs) != 0U) {
            return;
        }
        constexpr DWORD kShareFlags =
            static_cast<DWORD>(FILE_SHARE_READ) | static_cast<DWORD>(FILE_SHARE_WRITE);
        constexpr DWORD kCreateFlags =
            static_cast<DWORD>(FILE_ATTRIBUTE_NORMAL) | static_cast<DWORD>(FILE_FLAG_OPEN_REPARSE_POINT);
        const ScopedTestLogHandle handle(::CreateFileW(
            widePath.c_str(),
            FILE_APPEND_DATA,
            kShareFlags,
            nullptr,
            OPEN_ALWAYS,
            kCreateFlags,
            nullptr));
        if (!handle) { return; }
        BY_HANDLE_FILE_INFORMATION info{};
        if (::GetFileType(handle.get()) != FILE_TYPE_DISK ||
            !::GetFileInformationByHandle(handle.get(), &info) ||
            (info.dwFileAttributes & kRejectedAttrs) != 0U) {
            return;
        }
        const std::string_view data(line.constData(), static_cast<std::size_t>(line.size()));
        std::size_t written = 0;
        while (written < data.size()) {
            const auto remaining = data.substr(written);
            DWORD chunk = 0;
            if (!::WriteFile(handle.get(), remaining.data(), static_cast<DWORD>(remaining.size()),
                             &chunk, nullptr) ||
                chunk == 0) {
                return;
            }
            written += static_cast<std::size_t>(chunk);
        }
    }
#else
    // Main event loop only. Owns one POSIX file descriptor (native rules 6, 9).
    class ScopedTestLogFd {
    public:
        explicit ScopedTestLogFd(int fd) noexcept : m_fd(fd) {}
        ~ScopedTestLogFd() {
            if (m_fd >= 0) { (void)::close(m_fd); }
        }
        ScopedTestLogFd(const ScopedTestLogFd&) = delete;
        ScopedTestLogFd& operator=(const ScopedTestLogFd&) = delete;
        ScopedTestLogFd(ScopedTestLogFd&&) = delete;
        ScopedTestLogFd& operator=(ScopedTestLogFd&&) = delete;

        explicit operator bool() const noexcept { return m_fd >= 0; }
        int get() const noexcept { return m_fd; }

    private:
        int m_fd = -1;
    };

    void appendTestBatchLog(const QByteArray& line) const {
        if (m_testBatchLogPath.isEmpty() || line.isEmpty()) { return; }
        const QByteArray nativePath = QFile::encodeName(m_testBatchLogPath);
        struct stat lst {};
        if (::lstat(nativePath.constData(), &lst) == 0) {
            if (!S_ISREG(lst.st_mode) || lst.st_uid != ::geteuid()) { return; }
        } else if (errno != ENOENT) {
            return;
        }
        unsigned int flags = static_cast<unsigned int>(O_WRONLY) |
                             static_cast<unsigned int>(O_CREAT) |
                             static_cast<unsigned int>(O_APPEND) |
                             static_cast<unsigned int>(O_NOFOLLOW) |
                             static_cast<unsigned int>(O_NONBLOCK);
#ifdef O_CLOEXEC
        flags |= static_cast<unsigned int>(O_CLOEXEC);
#endif
        const ScopedTestLogFd fd(::open(nativePath.constData(), static_cast<int>(flags), mode_t{0600}));
        if (!fd) { return; }
        struct stat st {};
        if (::fstat(fd.get(), &st) != 0 || !S_ISREG(st.st_mode) || st.st_uid != ::geteuid()) {
            return;
        }
        const std::string_view data(line.constData(), static_cast<std::size_t>(line.size()));
        std::size_t written = 0;
        while (written < data.size()) {
            const auto remaining = data.substr(written);
            const ssize_t n = ::write(fd.get(), remaining.data(), remaining.size());
            if (n < 0) {
                if (errno == EINTR) { continue; }
                return;
            }
            if (n == 0) { return; }
            written += static_cast<std::size_t>(n);
        }
    }
#endif
#endif

    QTimer m_idle;
    QTimer m_stallCheck;
    QElapsedTimer m_clock;
    Session::Root m_seedRoot;
    Session m_session;
    qint64 m_savedRevision = 0;
    Session::Root m_savedRoot;
    QByteArray m_savedDeltaBytes;
    QJsonObject m_lastSave;
    SnapshotJsonCache m_snapshotCache;
    TimelineDeltaCache m_deltaCache;
    QByteArray m_cachedSnapshotFrame;
    qint64 m_cachedSnapshotRev = -1;
    qint64 m_cachedSnapshotSavedRev = -1;
    QByteArray m_cachedSavedSnapshotFrame;
    qint64 m_cachedSavedFrameRev = -1;
    qint64 m_lastSnapshotSize = 0;
    std::vector<PeerState> m_peers;
    std::deque<PendingMutation> m_queuedMutations;
    std::unique_ptr<StagedCommit> m_staged;
    bool m_commitInFlight = false;
    quint64 m_commitGeneration = 0;
    bool m_shuttingDown = false;
    const QString m_token = QUuid::createUuid().toString(QUuid::Id128);
#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
    const QString m_testBatchLogPath = qEnvironmentVariable("NODETOOL_DOCSERVICE_TEST_BATCH_LOG");
#endif
    // Declared last so it is destroyed first (joining the writer thread before
    // other members or QObject state are torn down).
    std::unique_ptr<Checkpoint> m_checkpoint;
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
    // Thread-safe (lock-free atomics): shared between StdinEofWatcher on the
    // main thread and its joined Windows stdin reader thread (rules 1, 9, 12).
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
    installTerminationSignalHandler(app);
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
    if (!file.open(QIODevice::ReadOnly) || file.size() > qint64{16} * 1024 * 1024) { return 2; }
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
