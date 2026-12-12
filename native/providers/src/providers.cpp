// The standalone Providers: one Node child process, the provider sidecar
// (docs/plans/native-apps/sidecar.md, O5), runs chat, agent turns, model
// lists and key checks with the TypeScript provider classes. A Work lane reads
// keys from the SecretSource and passes them with each call.
//
// Ownership and threads:
// - ProviderHostImpl is thread-safe. It owns the Work lane and the Sidecar.
// - Sidecar is thread-safe: its mutex guards the child process, the queue of
//   lines to it, the open handlers and the threads. It starts the child at the
//   first call, and starts it again after the child exits.
// - Each child has a writer thread, which owns the write end of its stdin and
//   writes the queued lines, and a reader thread, which owns the read end of
//   its stdout and runs the handlers. Both hold the Sidecar's state by
//   shared_ptr. The Sidecar's destructor makes the writer close the child's
//   stdin, waits two seconds for the child, kills it, and joins both threads;
//   it detaches the reader thread when a handler on it closed the host.
// - detail::ChatState is shared by the ChatStream, the reader thread and a
//   Receiver's queued delivery. Its mutex guards every field.
#include "nodetool/providers/providers.h"

#include "nodetool/core/lane.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <cassert>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <deque>
#include <exception>
#include <iostream>
#include <mutex>
#include <thread>
#include <system_error>
#include <unordered_map>
#include <utility>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <csignal>
#include <fcntl.h>
#include <spawn.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
extern char** environ; // NOLINT(readability-redundant-declaration): POSIX names it only here
#endif

namespace nodetool {

using Json = nlohmann::json;
using Clock = std::chrono::steady_clock;

// ---------------------------------------------------------------- ChatState

namespace detail {

// Thread-safe: mutex guards every field.
struct ChatState : std::enable_shared_from_this<ChatState> {
    std::mutex mutex;
    std::condition_variable_any changed;
    std::deque<ChatChunk> queued;
    std::optional<Result<ChatEnd>> end;
    std::function<void()> cancelGuest; // drops the call's handler and queues its cancel line
    std::weak_ptr<Receiver> receiver;
    std::thread::id callbackThread;
    std::function<void(std::span<const ChatChunk>)> onChunks;
    std::function<void(Result<ChatEnd>)> onEnd;
    bool attached = false, posted = false, silenced = false, delivered = false;

    void push(ChatChunk chunk) {
        {
            std::lock_guard lock(mutex);
            if (end) return;
            queued.push_back(std::move(chunk));
        }
        changed.notify_all();
        schedule();
    }
    void finish(Result<ChatEnd> value) {
        {
            std::lock_guard lock(mutex);
            if (end) return;
            end.emplace(std::move(value));
            cancelGuest = {};
        }
        changed.notify_all();
        schedule();
    }
    void cancel() {
        std::function<void()> hook;
        {
            std::lock_guard lock(mutex);
            if (end) return;
            end.emplace(cancelled());
            queued.clear();
            hook = std::move(cancelGuest);
        }
        changed.notify_all();
        schedule();
        if (hook) hook();
    }
    void silence() {
        std::lock_guard lock(mutex);
        silenced = true;
        onChunks = {};
        onEnd = {};
    }
    void schedule() {
        std::shared_ptr<Receiver> on;
        {
            std::lock_guard lock(mutex);
            if (!attached || posted || silenced || delivered) return;
            if (queued.empty() && !end) return;
            on = receiver.lock();
            if (!on) return;
            posted = true;
        }
        auto handlePostFailure = [&] {
            std::function<void(std::span<const ChatChunk>)> droppedChunks;
            std::function<void(Result<ChatEnd>)> droppedEnd;
            {
                std::lock_guard lock(mutex);
                posted = false;
                if (end && !delivered) {
                    silenced = true;
                    queued.clear();
                    droppedChunks = std::exchange(onChunks, {});
                    droppedEnd = std::exchange(onEnd, {});
                }
            }
        };
        try {
            on->post([state = shared_from_this()] {
                std::vector<ChatChunk> batch;
                std::optional<Result<ChatEnd>> last;
                std::function<void(std::span<const ChatChunk>)> chunks;
                std::function<void(Result<ChatEnd>)> ended;
                {
                    std::lock_guard lock(state->mutex);
                    state->posted = false;
                    if (state->silenced || state->delivered) return;
                    batch.assign(std::make_move_iterator(state->queued.begin()), std::make_move_iterator(state->queued.end()));
                    state->queued.clear();
                    chunks = state->onChunks;
                    if (state->end) {
                        state->delivered = true;
                        last.emplace(*state->end);
                        ended = std::move(state->onEnd);
                    }
                }
                if (!batch.empty() && chunks) chunks(batch);
                if (!last || !ended) return;
                {
                    // The chunk callback can destroy the Task, which silences the end.
                    std::lock_guard lock(state->mutex);
                    if (state->silenced) return;
                }
                ended(std::move(*last));
            });
        } catch (const std::exception& error) {
            std::fprintf(stderr, "nodetool::providers: receiver->post threw: %s\n", error.what());
            handlePostFailure();
        } catch (...) {
            std::fprintf(stderr, "nodetool::providers: receiver->post threw an unknown exception\n");
            handlePostFailure();
        }
    }
};

namespace {
// Thread-safe through ChatState's mutex.
class ChatTaskState final : public TaskState {
public:
    explicit ChatTaskState(std::shared_ptr<ChatState> s) : m_state(std::move(s)) {}
    void cancel(bool silence) override {
        if (silence) m_state->silence();
        m_state->cancel();
    }
    void fail(Error error) override { m_state->finish(std::move(error)); }
    bool pending() const override {
        std::lock_guard lock(m_state->mutex);
        return !m_state->delivered && !m_state->silenced;
    }
    void assertReceiverThread() const override {
        std::lock_guard lock(m_state->mutex);
        assert(m_state->callbackThread == std::this_thread::get_id());
    }
private:
    std::shared_ptr<ChatState> m_state;
};
} // namespace
} // namespace detail

ChatStream::ChatStream(std::shared_ptr<detail::ChatState> state) : m_state(std::move(state)) {}
ChatStream::ChatStream(ChatStream&&) noexcept = default;
namespace {
// Locking a std::mutex throws only on a broken mutex; ending the stream then
// has nothing left to do.
void endQuietly(detail::ChatState& state) noexcept {
    try { state.silence(); state.cancel(); }
    catch (...) { std::cerr << "chat stream: cancel failed\n"; }
}
} // namespace

ChatStream& ChatStream::operator=(ChatStream&& other) noexcept {
    if (this != &other) {
        if (m_state) endQuietly(*m_state);
        m_state = std::move(other.m_state);
        m_batch = std::move(other.m_batch);
    }
    return *this;
}
ChatStream::~ChatStream() {
    if (m_state) endQuietly(*m_state);
}

Result<std::span<const ChatChunk>> ChatStream::next(std::stop_token stop) {
    assert(detail::threadRole() == ThreadRole::Worker);
    if (detail::threadRole() != ThreadRole::Worker) {
        return Error{Errc::WrongThread, "next requires a worker thread", {}};
    }
    m_batch.clear();
    auto& s = *m_state;
    std::unique_lock lock(s.mutex);
    (void)s.changed.wait(lock, stop, [&] { return !s.queued.empty() || s.end.has_value(); });
    if (!s.queued.empty()) {
        m_batch.assign(std::make_move_iterator(s.queued.begin()), std::make_move_iterator(s.queued.end()));
        s.queued.clear();
        return std::span<const ChatChunk>(m_batch);
    }
    if (!s.end) {
        lock.unlock();
        s.cancel();
        return detail::cancelled();
    }
    if (!s.end->has_value()) return s.end->error();
    return std::span<const ChatChunk>();
}

Result<ChatEnd> ChatStream::end() const {
    std::lock_guard lock(m_state->mutex);
    const auto& end = m_state->end;
    if (!end) return Error{Errc::Invalid, "the chat turn has not ended", {}};
    return *end;
}

Task ChatStream::then(std::shared_ptr<Receiver> on, std::function<void(std::span<const ChatChunk>)> chunks,
                      std::function<void(Result<ChatEnd>)> end) && {
    auto state = std::move(m_state);
    {
        std::lock_guard lock(state->mutex);
        state->receiver = on;
        state->callbackThread = on ? on->callbackThread() : std::this_thread::get_id();
        state->onChunks = std::move(chunks);
        state->onEnd = std::move(end);
        state->attached = true;
    }
    state->schedule();
    return Task(std::make_shared<detail::ChatTaskState>(std::move(state)));
}

void ChatStream::cancel() {
    if (m_state) m_state->cancel();
}

// ---------------------------------------------------------------- the sidecar

namespace {

// Lines and request texts keep invalid UTF-8 in a prompt, a key or a tool
// result as U+FFFD instead of throwing.
std::string dumpText(const Json& value) {
    return value.dump(-1, ' ', false, Json::error_handler_t::replace);
}

// One end of the child's stdin or stdout. One owner: the writer thread holds
// the stdin end and the reader thread the stdout end. Closes on destruction.
class Stream {
public:
    Stream() = default;
#if defined(_WIN32)
    explicit Stream(HANDLE handle) : m_handle(handle) {}
    Stream(Stream&& other) noexcept : m_handle(std::exchange(other.m_handle, nullptr)) {}
#else
    explicit Stream(int fd) : m_fd(fd) {}
    Stream(Stream&& other) noexcept : m_fd(std::exchange(other.m_fd, -1)) {}
#endif
    Stream(const Stream&) = delete;
    Stream& operator=(const Stream&) = delete;
    Stream& operator=(Stream&& other) noexcept {
        if (this != &other) {
            close();
#if defined(_WIN32)
            m_handle = std::exchange(other.m_handle, nullptr);
#else
            m_fd = std::exchange(other.m_fd, -1);
#endif
        }
        return *this;
    }
    ~Stream() { close(); }

    void close() noexcept {
#if defined(_WIN32)
        if (m_handle != nullptr) CloseHandle(m_handle);
        m_handle = nullptr;
#else
        if (m_fd >= 0) ::close(m_fd);
        m_fd = -1;
#endif
    }

    // Blocks. False on an error or a write that makes no progress: the line
    // is then cut, and the caller ends the child.
    bool writeAll(std::string_view data) {
#if defined(_WIN32)
        while (!data.empty()) {
            DWORD written = 0;
            const auto size = static_cast<DWORD>(std::min<std::size_t>(data.size(), 1U << 20U));
            if (m_handle == nullptr || !WriteFile(m_handle, data.data(), size, &written, nullptr) || written == 0) return false;
            data.remove_prefix(written);
        }
        return true;
#else
#if defined(MSG_NOSIGNAL)
        constexpr int kFlags = MSG_NOSIGNAL;
#else
        constexpr int kFlags = 0;
#endif
        while (!data.empty()) {
            if (m_fd < 0) return false;
            const ssize_t n = ::send(m_fd, data.data(), data.size(), kFlags);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) return false;
            data.remove_prefix(static_cast<std::size_t>(n));
        }
        return true;
#endif
    }

    // Blocks. 0 at the end of the output or on an error.
    std::size_t readSome(char* buffer, std::size_t size) {
#if defined(_WIN32)
        DWORD n = 0;
        if (m_handle == nullptr || !ReadFile(m_handle, buffer, static_cast<DWORD>(size), &n, nullptr)) return 0;
        return n;
#else
        for (;;) {
            const ssize_t n = ::read(m_fd, buffer, size);
            if (n < 0 && errno == EINTR) continue;
            return n > 0 ? static_cast<std::size_t>(n) : 0;
        }
#endif
    }

private:
#if defined(_WIN32)
    HANDLE m_handle = nullptr;
#else
    int m_fd = -1;
#endif
};

// The child process. The Sidecar's state owns it under its mutex while the
// child runs. The thread that ends it takes it out of the state first.
class Process {
public:
#if defined(_WIN32)
    explicit Process(HANDLE handle) : m_handle(handle) {}
#else
    explicit Process(pid_t pid) : m_pid(pid) {}
#endif
    Process(const Process&) = delete;
    Process& operator=(const Process&) = delete;
    ~Process() {
        kill();
        waitOrKill(std::chrono::milliseconds(0));
    }

    // Does not wait. The child's stdin and stdout close, which unblocks a
    // writer and a reader of them.
    void kill() noexcept {
#if defined(_WIN32)
        if (m_handle != nullptr) TerminateProcess(m_handle, 1);
#else
        if (m_pid > 0) ::kill(m_pid, SIGKILL);
#endif
    }

    // Waits up to `timeout` for the child to exit, then kills it and reaps it.
    void waitOrKill(std::chrono::milliseconds timeout) noexcept {
#if defined(_WIN32)
        if (m_handle == nullptr) return;
        if (WaitForSingleObject(m_handle, static_cast<DWORD>(timeout.count())) != WAIT_OBJECT_0) {
            TerminateProcess(m_handle, 1);
            WaitForSingleObject(m_handle, INFINITE);
        }
        CloseHandle(m_handle);
        m_handle = nullptr;
#else
        if (m_pid <= 0) return;
        const auto deadline = Clock::now() + timeout;
        int status = 0;
        for (;;) {
            const pid_t r = ::waitpid(m_pid, &status, WNOHANG);
            if (r == m_pid || (r < 0 && errno != EINTR)) {
                m_pid = -1;
                return;
            }
            if (Clock::now() >= deadline) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
        ::kill(m_pid, SIGKILL);
        while (::waitpid(m_pid, &status, 0) < 0 && errno == EINTR) {}
        m_pid = -1;
#endif
    }

private:
#if defined(_WIN32)
    HANDLE m_handle = nullptr;
#else
    pid_t m_pid = -1;
#endif
};

struct Spawned {
    std::unique_ptr<Process> process;
    Stream input;  // the write end of the child's stdin
    Stream output; // the read end of the child's stdout
};

#if !defined(_WIN32)
// A descriptor below 3 would take the place of a standard stream in the child
// when the app runs with one of them closed. Keeps close-on-exec.
int aboveStandardStreams(int fd) {
    if (fd > STDERR_FILENO) return fd;
    const int moved = fcntl(fd, F_DUPFD_CLOEXEC, STDERR_FILENO + 1);
    ::close(fd);
    return moved;
}

// A socket pair whose descriptors are close-on-exec. Socket pairs and not
// pipes: a write to a child that exited fails with EPIPE instead of raising
// SIGPIPE in the app.
std::string socketPair(int (&fds)[2]) {
#if defined(SOCK_CLOEXEC)
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, fds) != 0) return std::string("socketpair failed: ") + std::strerror(errno);
#else
    // macOS has no SOCK_CLOEXEC. POSIX_SPAWN_CLOEXEC_DEFAULT keeps these
    // descriptors from every child this file starts.
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, fds) != 0) return std::string("socketpair failed: ") + std::strerror(errno);
    for (int fd : fds) (void)fcntl(fd, F_SETFD, FD_CLOEXEC);
#endif
    for (int& fd : fds) fd = aboveStandardStreams(fd);
    if (fds[0] < 0 || fds[1] < 0) {
        for (int fd : fds) {
            if (fd >= 0) ::close(fd);
        }
        return std::string("fcntl failed: ") + std::strerror(errno);
    }
    return {};
}
#endif

// Starts the child with its stdin and stdout connected to this process and
// its stderr on the stderr of this process. It inherits no other handle or
// descriptor, not even one another thread opens without close-on-exec at the
// same time. Empty on success, otherwise the reason.
std::string spawnChild(const std::filesystem::path& node, const std::filesystem::path& script, Spawned& out) {
#if defined(_WIN32)
    SECURITY_ATTRIBUTES sa{sizeof(SECURITY_ATTRIBUTES), nullptr, FALSE};
    HANDLE inRead = nullptr, inWrite = nullptr, outRead = nullptr, outWrite = nullptr;
    if (!CreatePipe(&inRead, &inWrite, &sa, 0)) return "CreatePipe failed";
    if (!CreatePipe(&outRead, &outWrite, &sa, 0)) {
        CloseHandle(inRead);
        CloseHandle(inWrite);
        return "CreatePipe failed";
    }
    // The child's ends become inheritable, and the handle list gives the
    // child those and stderr alone, never the handles of a concurrent start.
    SetHandleInformation(inRead, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
    SetHandleInformation(outWrite, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
    HANDLE errCopy = nullptr;
    const HANDLE err = GetStdHandle(STD_ERROR_HANDLE);
    if (err != nullptr && err != INVALID_HANDLE_VALUE &&
        !DuplicateHandle(GetCurrentProcess(), err, GetCurrentProcess(), &errCopy, 0, TRUE, DUPLICATE_SAME_ACCESS)) {
        errCopy = nullptr;
    }
    std::vector<HANDLE> inherited{inRead, outWrite};
    if (errCopy != nullptr) inherited.push_back(errCopy);
    const auto closeChildEnds = [&] {
        CloseHandle(inRead);
        CloseHandle(outWrite);
        if (errCopy != nullptr) CloseHandle(errCopy);
    };
    SIZE_T size = 0;
    (void)InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    std::vector<char> attributeBuffer(size);
    auto* attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attributeBuffer.data()); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): the Win32 attribute list is an opaque buffer
    if (!InitializeProcThreadAttributeList(attributes, 1, 0, &size)) {
        closeChildEnds();
        CloseHandle(inWrite);
        CloseHandle(outRead);
        return "InitializeProcThreadAttributeList failed";
    }
    if (!UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherited.data(),
                                   inherited.size() * sizeof(HANDLE), nullptr, nullptr)) {
        DeleteProcThreadAttributeList(attributes);
        closeChildEnds();
        CloseHandle(inWrite);
        CloseHandle(outRead);
        return "UpdateProcThreadAttribute failed";
    }
    const std::wstring program = node.empty() ? std::wstring(L"node") : node.wstring();
    std::wstring command = L"\"" + program + L"\" \"" + script.wstring() + L"\"";
    STARTUPINFOEXW si{};
    si.StartupInfo.cb = sizeof(si);
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = inRead;
    si.StartupInfo.hStdOutput = outWrite;
    si.StartupInfo.hStdError = errCopy;
    si.lpAttributeList = attributes;
    PROCESS_INFORMATION pi{};
    const BOOL ok = CreateProcessW(node.empty() ? nullptr : program.c_str(), command.data(), nullptr, nullptr, TRUE,
                                   CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT, nullptr, nullptr,
                                   &si.StartupInfo, &pi);
    const DWORD lastError = GetLastError();
    DeleteProcThreadAttributeList(attributes);
    closeChildEnds();
    if (!ok) {
        CloseHandle(inWrite);
        CloseHandle(outRead);
        return "cannot start " + std::filesystem::path(program).string() + " (error " + std::to_string(lastError) + ")";
    }
    CloseHandle(pi.hThread);
    out.process = std::make_unique<Process>(pi.hProcess);
    out.input = Stream(inWrite);
    out.output = Stream(outRead);
    return {};
#else
    int in[2] = {-1, -1};
    int outPair[2] = {-1, -1};
    if (auto why = socketPair(in); !why.empty()) return why;
    if (auto why = socketPair(outPair); !why.empty()) {
        ::close(in[0]);
        ::close(in[1]);
        return why;
    }
#if defined(__APPLE__)
    const int on = 1;
    (void)setsockopt(in[0], SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof(on));
#endif
    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawnattr_t attributes;
    posix_spawnattr_init(&attributes);
    posix_spawn_file_actions_adddup2(&actions, in[1], STDIN_FILENO);
    posix_spawn_file_actions_adddup2(&actions, outPair[1], STDOUT_FILENO);
#if defined(__APPLE__)
    // The child keeps the descriptors the actions name and closes the rest.
    (void)posix_spawnattr_setflags(&attributes, POSIX_SPAWN_CLOEXEC_DEFAULT);
    if (fcntl(STDERR_FILENO, F_GETFD) != -1) posix_spawn_file_actions_addinherit_np(&actions, STDERR_FILENO);
#elif defined(__GLIBC__) && (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 34))
    posix_spawn_file_actions_addclosefrom_np(&actions, STDERR_FILENO + 1);
#endif
    const std::string program = node.empty() ? std::string("node") : node.string();
    const std::string scriptPath = script.string();
    std::vector<char*> argv{const_cast<char*>(program.c_str()), const_cast<char*>(scriptPath.c_str()), nullptr}; // NOLINT(cppcoreguidelines-pro-type-const-cast): posix_spawn takes char* const*
    pid_t pid = -1;
    const int rc = node.empty() ? posix_spawnp(&pid, program.c_str(), &actions, &attributes, argv.data(), environ)
                                : posix_spawn(&pid, program.c_str(), &actions, &attributes, argv.data(), environ);
    posix_spawn_file_actions_destroy(&actions);
    posix_spawnattr_destroy(&attributes);
    ::close(in[1]);
    ::close(outPair[1]);
    if (rc != 0) {
        ::close(in[0]);
        ::close(outPair[0]);
        return "cannot start " + program + ": " + std::strerror(rc);
    }
    out.process = std::make_unique<Process>(pid);
    out.input = Stream(in[0]);
    out.output = Stream(outPair[0]);
    return {};
#endif
}

// Runs on the reader thread of the child that answers the call. `end` can run
// a second time after a malformed end: the first end of a call counts.
struct Handler {
    std::function<void(Json)> emit;
    std::function<void(Json)> end;
};

// The provider sidecar. Thread-safe: m_state's mutex guards the child, its
// queue of lines, the handlers and the threads. Each child has a writer
// thread, which owns the child's stdin and writes the queued lines, and a
// reader thread, which owns its stdout and runs the handlers. No thread holds
// the mutex while it writes, reads or runs a handler.
class Sidecar {
public:
    Sidecar(std::filesystem::path node, std::filesystem::path script, Json configure)
        : m_state(std::make_shared<State>()) {
        m_state->node = std::move(node);
        m_state->script = std::move(script);
        m_state->configure = std::move(configure);
    }
    Sidecar(const Sidecar&) = delete;
    Sidecar& operator=(const Sidecar&) = delete;
    ~Sidecar() {
        // Locking, joining and a handler can throw only on a broken mutex or
        // thread, or a handler bug: the host then has nothing left to close.
        try {
            close();
        } catch (const std::exception& e) {
            std::cerr << "provider sidecar: close failed: " << e.what() << "\n";
        }
    }

    // Any thread. Starts the child when none runs. False: it did not start,
    // and `error` holds the reason.
    bool start(std::string* error) {
        std::vector<std::thread> finished;
        bool ok = false;
        {
            std::lock_guard lock(m_state->mutex);
            finished = takeRetired(*m_state);
            ok = ensureChild(m_state, error);
        }
        for (auto& thread : finished) thread.join();
        return ok;
    }

    // Any thread. Queues the line of one call and installs its handler, which
    // runs on the reader thread for each emit and once for the end. Starts the
    // child when none runs. False: no child runs, and `error` holds the reason.
    bool call(std::uint64_t id, std::string line, Handler handler, std::string* error) {
        std::vector<std::thread> finished;
        bool ok = false;
        {
            std::lock_guard lock(m_state->mutex);
            finished = takeRetired(*m_state);
            ok = ensureChild(m_state, error);
            if (ok) {
                if (handler.emit || handler.end) m_state->handlers[id] = std::move(handler);
                m_state->outbox.push_back(std::move(line));
            }
        }
        if (ok) m_state->wake.notify_all();
        for (auto& thread : finished) thread.join();
        return ok;
    }

    // Any thread. Queues an approve, toolResult or cancel line for the running
    // child. With no child it does nothing: the call it names has ended. It
    // never starts a child and never changes a handler.
    void control(std::string line) {
        {
            std::lock_guard lock(m_state->mutex);
            if (m_state->stopping || !m_state->process) return;
            m_state->outbox.push_back(std::move(line));
        }
        m_state->wake.notify_all();
    }

    void drop(std::uint64_t id) {
        std::lock_guard lock(m_state->mutex);
        m_state->handlers.erase(id);
    }

private:
    void close() {
        std::unique_ptr<Process> process;
        std::vector<std::thread> threads;
        {
            std::lock_guard lock(m_state->mutex);
            m_state->stopping = true;
            process = std::move(m_state->process);
            threads = std::move(m_state->threads);
            m_state->outbox.clear();
        }
        // The writer closes the child's stdin and the child exits. A child
        // that does not exit in two seconds is killed, which also fails a
        // write blocked on it.
        m_state->wake.notify_all();
        if (process) process->waitOrKill(std::chrono::seconds(2));
        for (auto& thread : threads) {
            // A handler on this reader thread closed the host: the thread
            // ends on its own and holds the state until then.
            if (thread.get_id() == std::this_thread::get_id()) thread.detach();
            else if (thread.joinable()) thread.join();
        }
        failAll(*m_state, "the provider host closed");
    }

    // Thread-safe: mutex guards every field.
    struct State {
        std::mutex mutex;
        std::condition_variable wake; // the writer of the running child waits for lines
        std::filesystem::path node, script;
        Json configure;
        std::unique_ptr<Process> process; // the running child, null when none runs
        std::uint64_t generation = 0;     // of the running child
        std::deque<std::string> outbox;   // lines for the running child
        std::unordered_map<std::uint64_t, Handler> handlers;
        std::vector<std::thread> threads;     // writers and readers not joined yet
        std::vector<std::thread::id> retired; // threads that finished, joined at the next start
        bool stopping = false;
    };

    static Json exitedEnd(const std::string& message) {
        return Json{{"ok", false}, {"error", Json{{"name", "Error"}, {"message", message}, {"status", 500}}.dump()}};
    }

    static void failAll(State& state, const std::string& message) {
        std::unordered_map<std::uint64_t, Handler> left;
        {
            std::lock_guard lock(state.mutex);
            left.swap(state.handlers);
        }
        for (auto& [id, handler] : left) runEnd(handler.end, exitedEnd(message));
    }

    // A handler that throws on a malformed end gets a second end with the error.
    static void runEnd(const std::function<void(Json)>& end, Json data) {
        if (!end) return;
        try {
            end(std::move(data));
            return;
        } catch (const std::exception& e) {
            std::cerr << "provider sidecar: a malformed end: " << e.what() << "\n";
        }
        try {
            end(exitedEnd("the provider sidecar sent a malformed line"));
        } catch (const std::exception& e) {
            std::cerr << "provider sidecar: a call did not end: " << e.what() << "\n";
        }
    }

    // Under the mutex. The threads of ended children that finished, for the
    // caller to join after it unlocks.
    static std::vector<std::thread> takeRetired(State& state) {
        std::vector<std::thread> finished;
        if (state.retired.empty()) return finished;
        for (auto it = state.threads.begin(); it != state.threads.end();) {
            const auto found = std::ranges::find(state.retired, it->get_id());
            if (found == state.retired.end()) {
                ++it;
                continue;
            }
            state.retired.erase(found);
            finished.push_back(std::move(*it));
            it = state.threads.erase(it);
        }
        return finished;
    }

    // The last step of a writer or reader thread.
    static void retire(State& state) {
        std::lock_guard lock(state.mutex);
        state.retired.push_back(std::this_thread::get_id());
    }

    // Under the mutex.
    static bool ensureChild(const std::shared_ptr<State>& state, std::string* error) {
        if (state->stopping) {
            if (error) *error = "the provider host closed";
            return false;
        }
        if (state->process) return true;
        const std::string why = startChild(state);
        if (why.empty()) return true;
        std::cerr << "provider sidecar: " << why << "\n";
        if (error) *error = "the provider sidecar did not start: " + why;
        return false;
    }

    // Under the mutex. Starts the child, its writer and its reader.
    static std::string startChild(const std::shared_ptr<State>& state) {
        std::error_code ec;
        if (state->script.empty() || !std::filesystem::is_regular_file(state->script, ec)) {
            return "no sidecar script at " + state->script.string();
        }
        Spawned spawned;
        if (auto why = spawnChild(state->node, state->script, spawned); !why.empty()) return why;
        Json configure = state->configure;
        configure["op"] = "configure";
        const std::uint64_t generation = ++state->generation;
        state->process = std::move(spawned.process);
        state->outbox.clear();
        state->outbox.push_back(dumpText(configure) + "\n");
        try {
            state->threads.emplace_back([state, input = std::move(spawned.input), generation]() mutable {
                writeLoop(state, std::move(input), generation);
            });
            state->threads.emplace_back([state, output = std::move(spawned.output), generation]() mutable {
                readLoop(state, std::move(output), generation);
            });
        } catch (const std::exception& e) {
            // A writer that started stops when the child is gone.
            state->process.reset();
            return std::string("cannot start a sidecar thread: ") + e.what();
        }
        return {};
    }

    static bool live(const State& state, std::uint64_t generation) {
        return !state.stopping && state.generation == generation && state.process != nullptr;
    }

    // Writer thread of one child. It owns the child's stdin and closes it when
    // the child ends or the host closes, which ends the sidecar.
    static void writeLoop(const std::shared_ptr<State>& state, Stream input, std::uint64_t generation) {
        for (;;) {
            std::string line;
            {
                std::unique_lock lock(state->mutex);
                state->wake.wait(lock, [&] { return !live(*state, generation) || !state->outbox.empty(); });
                if (!live(*state, generation)) break;
                line = std::move(state->outbox.front());
                state->outbox.pop_front();
            }
            if (!input.writeAll(line)) {
                // A cut line would run into the next one: end the child, and
                // its reader fails the open calls.
                std::lock_guard lock(state->mutex);
                if (live(*state, generation)) state->process->kill();
                break;
            }
        }
        input.close();
        retire(*state);
    }

    // Reader thread of one child. It owns the child's stdout and runs the
    // handlers.
    static void readLoop(const std::shared_ptr<State>& state, Stream output, std::uint64_t generation) {
        std::string pending;
        std::vector<char> buffer(std::size_t{64} * 1024U);
        for (;;) {
            const std::size_t n = output.readSome(buffer.data(), buffer.size());
            if (n == 0) break;
            pending.append(buffer.data(), n);
            std::size_t start = 0;
            for (std::size_t nl = pending.find('\n'); nl != std::string::npos; nl = pending.find('\n', start)) {
                dispatch(*state, std::string_view(pending).substr(start, nl - start));
                start = nl + 1;
            }
            pending.erase(0, start);
        }
        std::unique_ptr<Process> ended;
        std::unordered_map<std::uint64_t, Handler> left;
        {
            std::lock_guard lock(state->mutex);
            if (live(*state, generation)) {
                // The next call starts a new child.
                ended = std::move(state->process);
                left.swap(state->handlers);
                state->outbox.clear();
            }
        }
        // The writer closes the child's stdin and stops.
        state->wake.notify_all();
        if (ended) {
            // A child that closed its stdout answers nothing more. It ends
            // before the calls fail, so a handler that closes the host never
            // waits for a writer stuck on it.
            ended->kill();
            std::cerr << "provider sidecar: the child process exited\n";
            for (auto& [id, handler] : left) runEnd(handler.end, exitedEnd("the provider sidecar exited"));
            ended.reset();
        }
        output.close();
        retire(*state);
    }

    // Reader thread. A line of the wrong shape for a call ends that call with
    // an error. Other lines that are not emit or end lines are ignored.
    static void dispatch(State& state, std::string_view line) {
        Json message;
        try {
            message = Json::parse(line);
        } catch (const Json::exception&) {
            std::cerr << "provider sidecar: a line is not JSON\n";
            return;
        }
        if (!message.is_object()) {
            std::cerr << "provider sidecar: a line is not an object\n";
            return;
        }
        const auto op = message.find("op");
        const auto id = message.find("id");
        if (op == message.end() || !op->is_string() || id == message.end() || !id->is_number_unsigned()) {
            std::cerr << "provider sidecar: a line has no op or call id\n";
            return;
        }
        const bool isEnd = *op == "end";
        if (!isEnd && *op != "emit") return;
        const auto callId = id->get<std::uint64_t>();
        Json data;
        try {
            const auto raw = message.find("data");
            if (raw != message.end()) data = raw->is_string() ? Json::parse(raw->get<std::string>()) : *raw;
        } catch (const Json::exception&) {
            data = nullptr;
        }
        const bool shaped = data.is_object();
        std::function<void(Json)> run;
        std::function<void(Json)> end;
        {
            std::lock_guard lock(state.mutex);
            const auto it = state.handlers.find(callId);
            if (it == state.handlers.end()) return;
            end = it->second.end;
            if (isEnd || !shaped) state.handlers.erase(it);
            else run = it->second.emit;
        }
        if (isEnd && shaped) {
            runEnd(end, std::move(data));
            return;
        }
        if (shaped) {
            try {
                if (run) run(std::move(data));
                return;
            } catch (const std::exception& e) {
                std::cerr << "provider sidecar: a malformed emit: " << e.what() << "\n";
            }
            std::lock_guard lock(state.mutex);
            state.handlers.erase(callId);
        }
        runEnd(end, exitedEnd("the provider sidecar sent a malformed line"));
    }

    // Shared with the writer and reader threads, which outlive a Sidecar that
    // a handler destroys (native-rules #1, #12).
    std::shared_ptr<State> m_state;
};

// ---------------------------------------------------------------- ProviderHost

struct Offered {
    const char* id;
    const char* name;
    const char* keyName;
    std::vector<std::string> origins;
    std::vector<std::string> authHeaders; // the headers the vendor SDK puts the key in
};

// The providers of this slice and their fixed origins. The first origin is
// the one a user-set base URL replaces.
std::vector<Offered> offeredProviders() {
    return {
        {"openai", "OpenAI", "OPENAI_API_KEY", {"https://api.openai.com"}, {"authorization"}},
        {"anthropic", "Anthropic", "ANTHROPIC_API_KEY", {"https://api.anthropic.com"}, {"x-api-key"}},
        {"gemini", "Gemini", "GEMINI_API_KEY", {"https://generativelanguage.googleapis.com"}, {"x-goog-api-key"}},
        {"groq", "Groq", "GROQ_API_KEY", {"https://api.groq.com"}, {"authorization"}},
    };
}

// One call or control line. `arg` is a JSON text.
std::string callLine(const char* method, std::uint64_t id, std::string arg, const Json& keys) {
    Json line{{"op", "call"}, {"method", method}, {"id", id}, {"arg", std::move(arg)}};
    if (!keys.empty()) line["keys"] = keys;
    return dumpText(line) + "\n";
}

Error guestError(const Json& end) {
    if (end.value("cancelled", false)) return detail::cancelled();
    Json err;
    try {
        const auto& raw = end.at("error");
        err = raw.is_string() ? Json::parse(raw.get<std::string>()) : raw;
    } catch (const Json::exception&) {
        err = Json{{"message", end.dump()}};
    }
    const int status = err.value("status", 0);
    std::string message = err.value("message", std::string("provider error"));
    if (status == 401 || status == 403) return {Errc::Unauthorized, message, {}};
    if (status == 429) return {Errc::Busy, message, {}, true};
    if (message.find("Refusing ") != std::string::npos) return {Errc::NotGranted, message, {}};
    if (status == 0) return {Errc::Offline, message, {}, true};
    return {Errc::Internal, message, {}};
}

const char* roleName(ChatMessage::Role role) {
    switch (role) {
    case ChatMessage::Role::System: return "system";
    case ChatMessage::Role::User: return "user";
    case ChatMessage::Role::Assistant: return "assistant";
    case ChatMessage::Role::Tool: return "tool";
    }
    return "user";
}

Json messagesJson(const std::vector<ChatMessage>& list) {
    Json messages = Json::array();
    for (const auto& m : list) {
        Json j{{"role", roleName(m.role)}, {"content", m.text}};
        if (!m.toolCallId.empty()) j["toolCallId"] = m.toolCallId;
        if (!m.toolCalls.empty()) {
            Json calls = Json::array();
            for (const auto& c : m.toolCalls) calls.push_back({{"id", c.id}, {"name", c.name}, {"args", c.argsJson}});
            j["toolCalls"] = std::move(calls);
        }
        messages.push_back(std::move(j));
    }
    return messages;
}

std::string requestJson(const ChatRequest& r) {
    Json messages = messagesJson(r.messages);
    Json tools = Json::array();
    for (const auto& t : r.tools) {
        tools.push_back({{"name", t.name}, {"description", t.description}, {"inputSchema", t.inputSchemaJson}});
    }
    Json out{{"providerId", r.providerId}, {"model", r.model}, {"messages", messages}, {"tools", tools}};
    if (r.maxTokens) out["maxTokens"] = *r.maxTokens;
    return dumpText(out);
}

std::string turnJson(const TurnRequest& r) {
    const auto names = [](const std::vector<GuestTool>& list) {
        Json out = Json::array();
        for (auto t : list) out.push_back(t == GuestTool::CodeAct ? "execute_code" : "web_fetch");
        return out;
    };
    Json hostTools = Json::array();
    for (const auto& t : r.hostTools) {
        hostTools.push_back({{"name", t.name}, {"description", t.description}, {"inputSchema", t.inputSchemaJson}});
    }
    return dumpText(Json{{"providerId", r.providerId}, {"model", r.model}, {"system", r.system},
                         {"history", messagesJson(r.history)}, {"userInput", r.userInput},
                         {"tools", names(r.tools)}, {"needsApproval", names(r.needsApproval)},
                         {"hostTools", std::move(hostTools)},
                         {"maxIterations", r.maxIterations}, {"codeActTimeoutMs", r.codeActTimeoutMs}});
}

ChatMessage::Role roleFrom(const std::string& role) {
    if (role == "system") return ChatMessage::Role::System;
    if (role == "assistant") return ChatMessage::Role::Assistant;
    if (role == "tool") return ChatMessage::Role::Tool;
    return ChatMessage::Role::User;
}

std::vector<ChatMessage> messagesFrom(const Json& list) {
    std::vector<ChatMessage> out;
    if (!list.is_array()) return out;
    for (const auto& m : list) {
        ChatMessage msg{roleFrom(m.value("role", std::string("user"))), m.value("content", std::string()), {}, m.value("toolCallId", std::string())};
        if (auto calls = m.find("toolCalls"); calls != m.end() && calls->is_array()) {
            for (const auto& c : *calls) {
                msg.toolCalls.push_back({c.value("id", std::string()), c.value("name", std::string()), c.value("args", std::string("{}"))});
            }
        }
        out.push_back(std::move(msg));
    }
    return out;
}

ChatEnd endFrom(const Json& end) {
    ChatEnd e{end.value("inputTokens", std::uint64_t(0)), end.value("outputTokens", std::uint64_t(0)), std::nullopt, {}};
    if (end.contains("costUsd") && end["costUsd"].is_number()) e.costUsd = end["costUsd"].get<double>();
    if (end.contains("added")) e.added = messagesFrom(end["added"]);
    return e;
}

ChatChunk chunkFrom(const Json& j, std::uint64_t turnId) {
    ChatChunk c;
    const auto kind = j.value("kind", std::string("text"));
    if (kind == "approvalRequest") {
        c.kind = ChatChunk::Kind::ApprovalRequest;
        c.approval = {turnId, j.value("approvalId", std::string()), j.value("name", std::string()),
                      j.value("args", std::string("{}"))};
    } else if (kind == "hostToolCall") {
        c.kind = ChatChunk::Kind::HostToolCall;
        c.hostCall = {turnId, j.value("callId", std::string()), j.value("name", std::string()),
                      j.value("args", std::string("{}"))};
    } else if (kind == "toolResult") {
        c.kind = ChatChunk::Kind::ToolResult;
        c.toolResult = {j.value("id", std::string()), j.value("name", std::string()), j.value("result", std::string("null")),
                        j.value("isError", false)};
    } else if (kind == "toolCall") {
        c.kind = ChatChunk::Kind::ToolCall;
        c.toolCall = {j.value("id", std::string()), j.value("name", std::string()), j.value("args", std::string("{}"))};
    } else {
        c.kind = kind == "thinking" ? ChatChunk::Kind::Thinking : ChatChunk::Kind::Text;
        c.text = j.value("text", std::string());
    }
    return c;
}


// Immutable after open. Shared by the Work lane jobs, which can run after a
// call returns.
struct Shared {
    std::shared_ptr<SecretSource> secrets;
    ProviderGrants grants;

    bool granted(std::string_view id) const {
        return std::ranges::find(grants.providerIds, id) != grants.providerIds.end();
    }
    // Work lane only. The stored key, or empty.
    std::string readKey(const Offered& p) const {
        std::optional<std::string> key = secrets ? secrets->read(p.keyName) : std::nullopt;
        return key ? std::move(*key) : std::string();
    }
};

// Thread-safe. The Work lane and the sidecar are internally synchronized; the
// rest is immutable after construction.
class ProviderHostImpl final : public ProviderHost {
public:
    ProviderHostImpl(ProviderOptions options, ProviderGrants grants)
        : m_options(std::move(options)), m_grants(std::move(grants)), m_work(1) {
        Json baseUrls = Json::object();
        for (const auto& p : offeredProviders()) {
            // An ungranted provider gets no base URL or key.
            if (std::ranges::find(m_grants.providerIds, p.id) == m_grants.providerIds.end()) continue;
            if (auto it = m_options.baseUrls.find(p.id); it != m_options.baseUrls.end()) baseUrls[p.id] = it->second;
        }
        // Only the explicit test opt-in turns the safeFetch rule off.
        const bool any = m_options.publicPolicy.anyUrlForTests;
        m_shared = std::make_shared<const Shared>(Shared{m_options.secrets, m_grants});
        m_sidecar = std::make_shared<Sidecar>(m_options.node, m_options.sidecarScript,
                                              Json{{"baseUrls", baseUrls}, {"publicFetch", any ? "any" : "safe"}});
    }

    ProviderHostImpl(const ProviderHostImpl&) = delete;
    ProviderHostImpl& operator=(const ProviderHostImpl&) = delete;
    ~ProviderHostImpl() override {
        m_work.shutdown(Clock::now() + std::chrono::seconds(5));
        m_sidecar.reset();
    }

    Op<std::vector<ProviderInfo>> listProviders() override {
        return m_work.submit<std::vector<ProviderInfo>>(Priority::Interactive, [shared = m_shared](std::stop_token) {
            std::vector<ProviderInfo> out;
            for (const auto& p : offeredProviders()) {
                if (!shared->granted(p.id)) continue;
                const bool configured = !shared->readKey(p).empty();
                out.push_back({p.id, p.name, {Capability::Chat}, configured, configured ? "" : "no key", p.keyName});
            }
            return Result<std::vector<ProviderInfo>>(std::move(out));
        });
    }

    Op<std::vector<ModelInfo>> listModels(Capability capability) override {
        Completion<std::vector<ModelInfo>> done;
        auto op = done.operation();
        if (capability != Capability::Chat || !m_grants.providerChat) {
            done.complete(Error{Errc::NotGranted, "no provider grant for this capability", {}});
            return op;
        }
        std::weak_ptr<Sidecar> weak = m_sidecar;
        const auto id = m_nextId.fetch_add(1);
        auto posted = m_work.post(Priority::Interactive, [shared = m_shared, done, weak, id](std::stop_token) {
            try {
                Json ids = Json::array();
                Json keys = Json::object();
                for (const auto& p : offeredProviders()) {
                    if (!shared->granted(p.id)) continue;
                    auto key = shared->readKey(p);
                    if (key.empty()) continue;
                    ids.push_back(p.id);
                    keys[p.keyName] = std::move(key);
                }
                auto sidecar = weak.lock();
                std::string error = "the provider host closed";
                const bool ok = sidecar && sidecar->call(id, callLine("listModels", id, dumpText(ids), keys), Handler{{}, [done](Json end) {
                    if (!end.value("ok", false)) { done.complete(guestError(end)); return; }
                    std::vector<ModelInfo> models;
                    for (const auto& m : end["models"]) {
                        models.push_back({m.value("providerId", std::string()), m.value("id", std::string()),
                                          m.value("name", std::string()), {Capability::Chat}});
                    }
                    done.complete(std::move(models));
                }}, &error);
                if (!ok) done.complete(Error{Errc::Internal, error, {}});
            } catch (const std::exception& e) {
                done.complete(Error{Errc::Internal, e.what(), {}});
            } catch (...) {
                done.complete(Error{Errc::Internal, "listModels failed", {}});
            }
        });
        if (!posted) done.complete(posted.error());
        return op;
    }

    Op<void> checkKey(std::string keyName) override {
        Completion<void> done;
        auto op = done.operation();
        std::optional<Offered> offered;
        for (auto& p : offeredProviders()) {
            if (p.keyName == keyName && m_shared->granted(p.id)) offered = std::move(p);
        }
        if (!offered) {
            done.complete(Error{Errc::NotFound, "no granted provider uses the key " + keyName, keyName});
            return op;
        }
        std::weak_ptr<Sidecar> weak = m_sidecar;
        const auto id = m_nextId.fetch_add(1);
        auto posted = m_work.post(Priority::Interactive, [shared = m_shared, done, weak, id, p = *offered](std::stop_token) {
            try {
                auto key = shared->readKey(p);
                if (key.empty()) {
                    done.complete(Error{Errc::NotFound, std::string("no key stored for ") + p.keyName, p.keyName});
                    return;
                }
                auto sidecar = weak.lock();
                std::string error = "the provider host closed";
                const bool ok = sidecar && sidecar->call(id, callLine("checkKey", id, dumpText(Json{{"providerId", p.id}}),
                                                                      Json{{p.keyName, std::move(key)}}),
                                                         Handler{{}, [done](Json end) {
                    if (!end.value("ok", false)) { done.complete(guestError(end)); return; }
                    const int status = end.value("status", 0);
                    if (status >= 200 && status < 300) done.complete(Result<void>());
                    else if (status == 401 || status == 403) done.complete(Error{Errc::Unauthorized, "the vendor refused the key", {}});
                    else if (status == 429) done.complete(Error{Errc::Busy, "the vendor limits requests", {}, true});
                    else done.complete(Error{Errc::Internal, "the vendor answered status " + std::to_string(status), {}});
                }}, &error);
                if (!ok) done.complete(Error{Errc::Internal, error, {}});
            } catch (const std::exception& e) {
                done.complete(Error{Errc::Internal, e.what(), p.keyName});
            } catch (...) {
                done.complete(Error{Errc::Internal, "checkKey failed", p.keyName});
            }
        });
        if (!posted) done.complete(posted.error());
        return op;
    }

    ChatStream chat(ChatRequest request) override {
        auto json = requestJson(request);
        return start("chat", request.providerId, request.priority, std::move(json));
    }

    ChatStream runTurn(TurnRequest request) override {
        auto json = turnJson(request);
        return start("turn", request.providerId, request.priority, std::move(json));
    }

private:
    // Starts a streamed sidecar call.
    ChatStream start(const char* method, const std::string& providerId, Priority priority, std::string json) {
        auto state = std::make_shared<detail::ChatState>();
        ChatStream stream(state);
        if (!m_grants.providerChat || !m_shared->granted(providerId)) {
            state->finish(Error{Errc::NotGranted, "no chat grant for provider " + providerId, providerId});
            return stream;
        }
        const auto offered = find(providerId);
        if (!offered) {
            state->finish(Error{Errc::Unsupported, "provider not offered: " + providerId, providerId});
            return stream;
        }
        const auto id = m_nextId.fetch_add(1);
        std::weak_ptr<Sidecar> weakSidecar = m_sidecar;
        {
            std::lock_guard lock(state->mutex);
            state->cancelGuest = [weakSidecar, id] {
                if (auto sidecar = weakSidecar.lock()) {
                    sidecar->drop(id);
                    sidecar->control(callLine("cancel", id, {}, Json::object()));
                }
            };
        }
        std::weak_ptr<detail::ChatState> weak = state;
        auto posted = m_work.post(priority, [shared = m_shared, weak, weakSidecar, id, p = *offered, json = std::move(json), method](std::stop_token) {
            auto s = weak.lock();
            if (!s) return;
            try {
                auto key = shared->readKey(p);
                if (key.empty()) {
                    s->finish(Error{Errc::Unauthorized, std::string("no key for provider ") + p.id, p.id});
                    return;
                }
                auto sidecar = weakSidecar.lock();
                std::string error = "the provider host closed";
                // A start takes milliseconds: it runs before the stream's mutex.
                if (!sidecar || !sidecar->start(&error)) {
                    s->finish(Error{Errc::Internal, error, {}});
                    return;
                }
                std::string line = callLine(method, id, json, Json{{p.keyName, std::move(key)}});
                Handler handler{
                    [weak, id](Json chunk) { if (auto st = weak.lock()) st->push(chunkFrom(chunk, id)); },
                    [weak](Json end) {
                        auto st = weak.lock();
                        if (!st) return;
                        if (!end.value("ok", false)) { st->finish(guestError(end)); return; }
                        st->finish(endFrom(end));
                    }};
                bool sent = false;
                {
                    // The stream's mutex orders this line before the cancel line
                    // of ChatState::cancel, which sets the end under it first: a
                    // cancel finds no call sent, or its line follows this one.
                    std::lock_guard lock(s->mutex);
                    if (s->end) return;
                    sent = sidecar->call(id, std::move(line), std::move(handler), &error);
                }
                if (!sent) s->finish(Error{Errc::Internal, error, {}});
            } catch (const std::exception& e) {
                s->finish(Error{Errc::Internal, e.what(), p.id});
            } catch (...) {
                s->finish(Error{Errc::Internal, "provider startup failed", p.id});
            }
        });
        if (!posted) state->finish(posted.error());
        return stream;
    }

public:
    Result<void> answerApproval(std::uint64_t turnId, std::string approvalId, bool approved) override {
        auto json = dumpText(Json{{"approvalId", std::move(approvalId)}, {"approved", approved}});
        m_sidecar->control(callLine("approve", turnId, json, Json::object()));
        return {};
    }

    Result<void> answerHostTool(std::uint64_t turnId, std::string callId, std::string resultJson,
                                bool isError) override {
        auto json = dumpText(Json{{"callId", std::move(callId)}, {"result", std::move(resultJson)}, {"isError", isError}});
        m_sidecar->control(callLine("toolResult", turnId, json, Json::object()));
        return {};
    }

    Op<Embeddings> embed(EmbeddingRequest) override {
        Completion<Embeddings> done;
        done.complete(Error{Errc::Unsupported, "embed is not in this version", {}});
        return done.operation();
    }

private:
    static std::optional<Offered> find(std::string_view id) {
        for (auto& p : offeredProviders()) {
            if (p.id == id) return p;
        }
        return std::nullopt;
    }
    const ProviderOptions m_options;
    const ProviderGrants m_grants;
    std::shared_ptr<const Shared> m_shared;
    Lane m_work;
    // Shared with the Work lane jobs and the cancel hooks, which hold it weakly.
    std::shared_ptr<Sidecar> m_sidecar;
    std::atomic<std::uint64_t> m_nextId{1};
};

} // namespace

namespace providers {
Result<std::unique_ptr<ProviderHost>> open(ProviderOptions options, ProviderGrants grants) {
    if (options.sidecarScript.empty()) return Error{Errc::Invalid, "ProviderOptions::sidecarScript is empty", {}};
    try {
        return std::unique_ptr<ProviderHost>(std::make_unique<ProviderHostImpl>(std::move(options), std::move(grants)));
    } catch (const std::exception& e) {
        return Error{Errc::Internal, e.what(), {}};
    }
}
}

} // namespace nodetool
