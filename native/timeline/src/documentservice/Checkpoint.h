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

#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
#include <algorithm>
#include <charconv>
#include <string_view>
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <cerrno>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif
#endif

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
            : path(std::move(targetPath))
#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
              ,
              testGatePath(qEnvironmentVariable("NODETOOL_DOCSERVICE_TEST_CHECKPOINT_GATE")),
              testGateEnteredPath(qEnvironmentVariable("NODETOOL_DOCSERVICE_TEST_CHECKPOINT_ENTERED")),
              testGateTimeout(readTestGateTimeout())
#endif
        {}
        const QString path;
#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
        const QString testGatePath;
        const QString testGateEnteredPath;
        const std::chrono::milliseconds testGateTimeout;
#endif
        std::mutex mutex;
        std::condition_variable cv;
        bool stopping = false;           // guarded by mutex
        std::optional<WriteJob> job;     // guarded by mutex
    };

#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
    static constexpr std::chrono::milliseconds kMaxTestGateTimeout{10'000};

    static std::chrono::milliseconds readTestGateTimeout() {
        const QByteArray raw = qgetenv("NODETOOL_DOCSERVICE_TEST_CHECKPOINT_GATE_TIMEOUT_MS");
        if (raw.isEmpty()) { return kMaxTestGateTimeout; }
        qint64 ms = 0;
        const auto res = std::from_chars(raw.data(), raw.data() + raw.size(), ms);
        if (res.ec != std::errc{} || res.ptr != raw.data() + raw.size() || ms <= 0) {
            return kMaxTestGateTimeout;
        }
        return std::chrono::milliseconds(std::min<qint64>(ms, kMaxTestGateTimeout.count()));
    }

#ifdef _WIN32
    // Checkpoint writer thread only. Owns one Windows file handle (native rules 6, 9).
    class ScopedTestHandle {
    public:
        explicit ScopedTestHandle(HANDLE handle) noexcept : m_handle(handle) {}
        ~ScopedTestHandle() {
            if (*this) { (void)::CloseHandle(m_handle); }
        }
        ScopedTestHandle(const ScopedTestHandle&) = delete;
        ScopedTestHandle& operator=(const ScopedTestHandle&) = delete;
        ScopedTestHandle(ScopedTestHandle&&) = delete;
        ScopedTestHandle& operator=(ScopedTestHandle&&) = delete;

        explicit operator bool() const noexcept {
            return m_handle != INVALID_HANDLE_VALUE && m_handle != nullptr;
        }
        HANDLE get() const noexcept { return m_handle; }

    private:
        HANDLE m_handle = INVALID_HANDLE_VALUE;
    };

    static bool isOwnedRegularTestGate(const QString& path) {
        if (path.isEmpty()) { return false; }
        const std::wstring widePath = path.toStdWString();
        const DWORD attrs = ::GetFileAttributesW(widePath.c_str());
        if (attrs == INVALID_FILE_ATTRIBUTES) { return false; }
        constexpr DWORD kRejectedAttrs =
            static_cast<DWORD>(FILE_ATTRIBUTE_DIRECTORY) | static_cast<DWORD>(FILE_ATTRIBUTE_REPARSE_POINT);
        return (attrs & kRejectedAttrs) == 0U;
    }

    static void writeTestGateEnteredMarker(const QString& path) {
        if (path.isEmpty()) { return; }
        const std::wstring widePath = path.toStdWString();
        constexpr DWORD kCreateFlags =
            static_cast<DWORD>(FILE_ATTRIBUTE_NORMAL) | static_cast<DWORD>(FILE_FLAG_OPEN_REPARSE_POINT);
        const ScopedTestHandle handle(::CreateFileW(
            widePath.c_str(),
            GENERIC_WRITE,
            FILE_SHARE_READ,
            nullptr,
            CREATE_NEW,
            kCreateFlags,
            nullptr));
        if (!handle) { return; }
        constexpr std::string_view marker = "1\n";
        std::size_t written = 0;
        while (written < marker.size()) {
            const auto remaining = marker.substr(written);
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
    // Checkpoint writer thread only. Owns one POSIX file descriptor (native rules 6, 9).
    class ScopedTestFd {
    public:
        explicit ScopedTestFd(int fd) noexcept : m_fd(fd) {}
        ~ScopedTestFd() {
            if (m_fd >= 0) { (void)::close(m_fd); }
        }
        ScopedTestFd(const ScopedTestFd&) = delete;
        ScopedTestFd& operator=(const ScopedTestFd&) = delete;
        ScopedTestFd(ScopedTestFd&&) = delete;
        ScopedTestFd& operator=(ScopedTestFd&&) = delete;

        explicit operator bool() const noexcept { return m_fd >= 0; }
        int get() const noexcept { return m_fd; }

    private:
        int m_fd = -1;
    };

    static bool isOwnedRegularTestGate(const QString& path) {
        if (path.isEmpty()) { return false; }
        const QByteArray nativePath = QFile::encodeName(path);
        struct stat st {};
        if (::lstat(nativePath.constData(), &st) != 0) { return false; }
        return S_ISREG(st.st_mode) && st.st_uid == ::geteuid();
    }

    static void writeTestGateEnteredMarker(const QString& path) {
        if (path.isEmpty()) { return; }
        const QByteArray nativePath = QFile::encodeName(path);
        unsigned int flags = static_cast<unsigned int>(O_CREAT) |
                             static_cast<unsigned int>(O_EXCL) |
                             static_cast<unsigned int>(O_WRONLY) |
                             static_cast<unsigned int>(O_NOFOLLOW);
#ifdef O_CLOEXEC
        flags |= static_cast<unsigned int>(O_CLOEXEC);
#endif
        const ScopedTestFd fd(::open(nativePath.constData(), static_cast<int>(flags), mode_t{0600}));
        if (!fd) { return; }
        constexpr std::string_view marker = "1\n";
        std::size_t written = 0;
        while (written < marker.size()) {
            const auto remaining = marker.substr(written);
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

    // Checkpoint writer thread only. Parks deterministically behind an owned test
    // gate file up to state->testGateTimeout (hard ceiling kMaxTestGateTimeout)
    // or until shutdown signals state->stopping.
    static bool waitForTestGate(const std::shared_ptr<WriterState>& state) {
        if (!isOwnedRegularTestGate(state->testGatePath)) { return true; }
        writeTestGateEnteredMarker(state->testGateEnteredPath);
        const auto started = std::chrono::steady_clock::now();
        while (isOwnedRegularTestGate(state->testGatePath)) {
            const auto elapsed = std::chrono::steady_clock::now() - started;
            if (elapsed >= state->testGateTimeout) { break; }
            const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
                state->testGateTimeout - elapsed);
            const auto step = std::max(
                std::chrono::milliseconds(1),
                std::min(remaining, std::chrono::milliseconds(5)));
            std::unique_lock lock(state->mutex);
            if (state->cv.wait_for(lock, step, [&state] { return state->stopping; })) {
                return false;
            }
        }
        return true;
    }
#endif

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
#ifdef NODETOOL_DOCSERVICE_TEST_HOOKS
            if (!waitForTestGate(state)) { return; }
#endif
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
