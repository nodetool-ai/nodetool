#pragma once

#include <QByteArray>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLockFile>
#include <QMetaObject>
#include <QObject>
#include <QSaveFile>

#include <QtGlobal>

#include <chrono>
#include <condition_variable>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <thread>
#include <utility>

namespace nt::documentservice {

// Main event loop owns Checkpoint and its QLockFile. An optional single worker
// std::jthread performs atomic QSaveFile writes for uniquely-owned byte payloads;
// WriterState::mutex and WriterState::cv synchronize the single pending job, and
// shutdown() joins the worker before QLockFile unlocks.
class Checkpoint {
public:
    Checkpoint(const QString& path, const QString& seedPath, QString kind, QString seedDigest)
        : m_path(absolutePath(path)),
          m_kind(std::move(kind)),
          m_seedDigest(std::move(seedDigest)),
          m_owner(m_path + QStringLiteral(".lock")) {
        const QFileInfo target(m_path);
        const auto source = QFileInfo(seedPath).filesystemAbsoluteFilePath();
        const auto isSeed = [&](const QFileInfo& candidate) {
            std::error_code error;
            return std::filesystem::equivalent(candidate.filesystemAbsoluteFilePath(), source, error);
        };
        if (target.isSymLink() || isSeed(target) || isSeed(QFileInfo(m_owner.fileName()))) {
            throw std::runtime_error("Checkpoint must be separate from the seed document");
        }
        // Keep ownership for the entire server lifetime. Dead processes can be recovered
        // immediately while a live process retains its lock regardless of its age.
        m_owner.setStaleLockTime(0);
        if (!m_owner.tryLock()) { throw std::runtime_error("Cannot acquire checkpoint ownership"); }
    }

    ~Checkpoint() { shutdown(); }

    Checkpoint(const Checkpoint&) = delete;
    Checkpoint& operator=(const Checkpoint&) = delete;
    Checkpoint(Checkpoint&&) = delete;
    Checkpoint& operator=(Checkpoint&&) = delete;

    const QString& kind() const { return m_kind; }
    const QString& seedDigest() const { return m_seedDigest; }

    QJsonObject read() const {
        QFile file(m_path);
        if (!QFileInfo::exists(m_path)) { return {}; }
        if (!file.open(QIODevice::ReadOnly) || file.size() > maxBytes) {
            throw std::runtime_error("Cannot read checkpoint");
        }
        const auto state = QJsonDocument::fromJson(file.readAll()).object();
        if (state.value(u"version").toInt() != 1 || state.value(u"kind") != m_kind ||
            state.value(u"seedDigest") != m_seedDigest || !state.value(u"session").isObject()) {
            throw std::runtime_error("Invalid checkpoint or seed document mismatch");
        }
        return state;
    }

    bool write(QJsonObject state) const {
        state.insert("version", 1);
        state.insert("kind", m_kind);
        state.insert("seedDigest", m_seedDigest);
        const auto bytes = QJsonDocument(state).toJson(QJsonDocument::Compact);
        return writeAtomicBytes(m_path, bytes);
    }

    bool writeBytes(const QByteArray& bytes) const {
        return writeAtomicBytes(m_path, bytes);
    }

    // Main event loop only. Transfers unique ownership of `bytes` to the writer
    // thread. Caller must call shutdown() before destroying `receiver`.
    void writeAsync(quint64 generation, QByteArray bytes, QObject* receiver,
                    std::function<void(quint64, bool)> onComplete) {
        if (!m_writerState) {
            m_writerState = std::make_shared<WriterState>(m_path);
            // Shared with the single writer thread so the thread never captures raw `this`.
            std::shared_ptr<WriterState> state = m_writerState;
            m_writerThread = std::jthread([state = std::move(state)] { writerLoop(state); });
        }
        {
            std::scoped_lock lock(m_writerState->mutex);
            m_writerState->job = WriteJob{generation, std::move(bytes), receiver, std::move(onComplete)};
        }
        m_writerState->cv.notify_one();
    }

    // Main event loop only. Idempotent: stops the writer thread cleanly and joins
    // it so any in-flight QSaveFile commits or deletes its temp file before unlock.
    void shutdown() {
        if (m_writerState) {
            {
                std::scoped_lock lock(m_writerState->mutex);
                m_writerState->stopping = true;
            }
            m_writerState->cv.notify_one();
        }
        if (m_writerThread.joinable()) {
            m_writerThread.join();
        }
    }

private:
    // Thread affinity: created on the main event loop, transferred under
    // WriterState::mutex, and consumed exclusively by the single checkpoint writer thread.
    struct WriteJob {
        quint64 generation = 0;
        QByteArray bytes;
        QObject* receiver = nullptr;
        std::function<void(quint64, bool)> onComplete;
    };

    // Thread affinity: thread-safe shared handoff between the main event loop
    // and the single checkpoint writer thread; all mutable fields are guarded by mutex.
    struct WriterState {
        explicit WriterState(QString targetPath)
            : path(std::move(targetPath)),
              testGatePath(qEnvironmentVariable("NODETOOL_DOCSERVICE_TEST_CHECKPOINT_GATE")),
              testGateEnteredPath(qEnvironmentVariable("NODETOOL_DOCSERVICE_TEST_CHECKPOINT_ENTERED")) {}
        const QString path;
        const QString testGatePath;
        const QString testGateEnteredPath;
        std::mutex mutex;
        std::condition_variable cv;
        bool stopping = false;           // guarded by mutex
        std::optional<WriteJob> job;     // guarded by mutex
    };

    static bool writeAtomicBytes(const QString& path, const QByteArray& bytes) {
        if (bytes.size() > maxBytes) { return false; }
        QSaveFile file(path);
        // No direct-write fallback. A crash leaves either the previous snapshot
        // or the complete replacement, including the mutation receipts.
        if (!file.open(QIODevice::WriteOnly)) { return false; }
        if (!file.setPermissions(QFileDevice::ReadOwner | QFileDevice::WriteOwner) ||
            file.write(bytes) != bytes.size()) {
            file.cancelWriting();
            return false;
        }
        return file.commit();
    }

    static void writerLoop(const std::shared_ptr<WriterState>& state) {
        for (;;) {
            WriteJob job;
            {
                std::unique_lock lock(state->mutex);
                state->cv.wait(lock, [&state] { return state->stopping || state->job.has_value(); });
                if (state->stopping || !state->job.has_value()) {
                    state->job.reset();
                    return;
                }
                job = std::move(*state->job);
                state->job.reset();
            }
            if (!state->testGatePath.isEmpty() && QFileInfo::exists(state->testGatePath)) {
                if (!state->testGateEnteredPath.isEmpty()) {
                    QFile entered(state->testGateEnteredPath);
                    if (entered.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
                        (void)entered.write("1\n");
                        entered.close();
                    }
                }
                while (QFileInfo::exists(state->testGatePath)) {
                    std::unique_lock lock(state->mutex);
                    if (state->cv.wait_for(lock, std::chrono::milliseconds(5),
                                           [&state] { return state->stopping; })) {
                        return;
                    }
                }
            }
            const bool ok = writeAtomicBytes(state->path, job.bytes);
            bool stoppingNow = false;
            {
                std::scoped_lock lock(state->mutex);
                stoppingNow = state->stopping;
            }
            if (!stoppingNow && job.receiver && job.onComplete) {
                const quint64 gen = job.generation;
                auto cb = std::move(job.onComplete);
                QMetaObject::invokeMethod(
                    job.receiver,
                    [gen, ok, callback = std::move(cb)] { callback(gen, ok); },
                    Qt::QueuedConnection);
            }
        }
    }

    static QString absolutePath(const QString& path) {
        const QFileInfo target(path);
        const auto parent = QFileInfo(target.absolutePath()).canonicalFilePath();
        if (parent.isEmpty() || target.fileName().isEmpty()) {
            throw std::runtime_error("Checkpoint directory must exist");
        }
        return parent + u'/' + target.fileName();
    }

    static constexpr qint64 maxBytes = qint64{128} * 1024 * 1024;
    QString m_path;
    QString m_kind;
    QString m_seedDigest;
    QLockFile m_owner;
    // Shared ownership is required so the writer thread safely accesses synchronization
    // state without capturing raw `this`. Declared after m_owner so join runs before unlock.
    std::shared_ptr<WriterState> m_writerState;
    std::jthread m_writerThread;
};

} // namespace nt::documentservice
