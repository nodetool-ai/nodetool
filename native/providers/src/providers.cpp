// The standalone Providers: one Node child process, the provider sidecar
// (docs/plans/native-apps/sidecar.md, O5), runs chat, agent turns, model
// lists and key checks with the TypeScript provider classes. A Work lane reads
// keys from the SecretSource and passes them with each call.
//
// Ownership and threads:
// - ProviderHostImpl is thread-safe. It owns the Work lane and the Sidecar.
// - Sidecar is thread-safe: its mutex guards the child process, the open
//   handlers and the write end of the child's stdin. It starts the child at
//   the first call, and starts it again after the child exits.
// - The reader thread of one child reads its stdout and runs the handlers. It
//   holds the Sidecar's state by shared_ptr. The Sidecar's destructor closes
//   the child's stdin, ends the child and joins the reader thread.
// - detail::ChatState is shared by the ChatStream, the reader thread and a
//   Receiver's queued delivery. Its mutex guards every field.
#include "nodetool/providers/providers.h"

#include "nodetool/core/lane.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <cassert>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <iostream>
#include <mutex>
#include <thread>
#include <unordered_map>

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
    std::function<void()> cancelGuest; // posts a cancel to the guest thread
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

// ---------------------------------------------------------------- the guest


// ---------------------------------------------------------------- the sidecar

namespace {

// A child process with its stdin and stdout connected to this process. Its
// stderr is the stderr of this process. Thread affinity: the Sidecar's mutex
// guards writeAll, closeInput and finish. readSome runs on the reader thread
// alone. Destroyed after the reader thread is joined.
class Child {
public:
    Child() = default;
    Child(const Child&) = delete;
    Child& operator=(const Child&) = delete;
    ~Child() {
        closeInput();
        waitOrKill();
        closeOutput();
    }

    // Empty on success, otherwise the reason.
    std::string spawn(const std::filesystem::path& node, const std::filesystem::path& script) {
#if defined(_WIN32)
        SECURITY_ATTRIBUTES sa{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
        HANDLE inRead = nullptr, inWrite = nullptr, outRead = nullptr, outWrite = nullptr;
        if (!CreatePipe(&inRead, &inWrite, &sa, 0)) return "CreatePipe failed";
        if (!CreatePipe(&outRead, &outWrite, &sa, 0)) {
            CloseHandle(inRead);
            CloseHandle(inWrite);
            return "CreatePipe failed";
        }
        SetHandleInformation(inWrite, HANDLE_FLAG_INHERIT, 0);
        SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);
        const std::wstring program = node.empty() ? std::wstring(L"node") : node.wstring();
        std::wstring command = L"\"" + program + L"\" \"" + script.wstring() + L"\"";
        STARTUPINFOW si{};
        si.cb = sizeof(si);
        si.dwFlags = STARTF_USESTDHANDLES;
        si.hStdInput = inRead;
        si.hStdOutput = outWrite;
        si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
        PROCESS_INFORMATION pi{};
        const BOOL ok = CreateProcessW(node.empty() ? nullptr : program.c_str(), command.data(), nullptr, nullptr, TRUE,
                                       CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi);
        CloseHandle(inRead);
        CloseHandle(outWrite);
        if (!ok) {
            CloseHandle(inWrite);
            CloseHandle(outRead);
            return "cannot start " + std::filesystem::path(program).string() + " (error " + std::to_string(GetLastError()) + ")";
        }
        CloseHandle(pi.hThread);
        m_process = pi.hProcess;
        m_input = inWrite;
        m_output = outRead;
        return {};
#else
        // Socket pairs and not pipes: a write to a child that exited fails
        // with EPIPE instead of raising SIGPIPE in the app.
        int in[2] = {-1, -1};
        int out[2] = {-1, -1};
        if (socketpair(AF_UNIX, SOCK_STREAM, 0, in) != 0) return std::string("socketpair failed: ") + std::strerror(errno);
        if (socketpair(AF_UNIX, SOCK_STREAM, 0, out) != 0) {
            ::close(in[0]);
            ::close(in[1]);
            return std::string("socketpair failed: ") + std::strerror(errno);
        }
        for (int fd : {in[0], out[1]}) (void)fcntl(fd, F_SETFD, FD_CLOEXEC);
        for (int fd : {in[1], out[0]}) (void)fcntl(fd, F_SETFD, FD_CLOEXEC);
#if defined(__APPLE__)
        const int on = 1;
        (void)setsockopt(in[0], SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof(on));
#endif
        posix_spawn_file_actions_t actions;
        posix_spawn_file_actions_init(&actions);
        posix_spawn_file_actions_adddup2(&actions, in[1], STDIN_FILENO);
        posix_spawn_file_actions_adddup2(&actions, out[1], STDOUT_FILENO);
        const std::string program = node.empty() ? std::string("node") : node.string();
        const std::string scriptPath = script.string();
        std::vector<char*> argv{const_cast<char*>(program.c_str()), const_cast<char*>(scriptPath.c_str()), nullptr}; // NOLINT(cppcoreguidelines-pro-type-const-cast): posix_spawn takes char* const*
        pid_t pid = -1;
        const int rc = node.empty() ? posix_spawnp(&pid, program.c_str(), &actions, nullptr, argv.data(), environ)
                                    : posix_spawn(&pid, program.c_str(), &actions, nullptr, argv.data(), environ);
        posix_spawn_file_actions_destroy(&actions);
        ::close(in[1]);
        ::close(out[1]);
        if (rc != 0) {
            ::close(in[0]);
            ::close(out[0]);
            return "cannot start " + program + ": " + std::strerror(rc);
        }
        m_pid = pid;
        m_input = in[0];
        m_output = out[0];
        return {};
#endif
    }

    bool writeAll(std::string_view data) {
#if defined(_WIN32)
        while (!data.empty()) {
            DWORD written = 0;
            if (m_input == nullptr || !WriteFile(m_input, data.data(), static_cast<DWORD>(data.size()), &written, nullptr)) return false;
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
            if (m_input < 0) return false;
            const ssize_t n = ::send(m_input, data.data(), data.size(), kFlags);
            if (n < 0) {
                if (errno == EINTR) continue;
                return false;
            }
            data.remove_prefix(static_cast<std::size_t>(n));
        }
        return true;
#endif
    }

    // Reader thread. Blocks. 0 at the end of the output or on an error.
    std::size_t readSome(char* buffer, std::size_t size) {
#if defined(_WIN32)
        DWORD n = 0;
        if (!ReadFile(m_output, buffer, static_cast<DWORD>(size), &n, nullptr)) return 0;
        return n;
#else
        for (;;) {
            const ssize_t n = ::read(m_output, buffer, size);
            if (n < 0 && errno == EINTR) continue;
            return n > 0 ? static_cast<std::size_t>(n) : 0;
        }
#endif
    }

    // The sidecar exits when its stdin closes.
    void closeInput() {
#if defined(_WIN32)
        if (m_input != nullptr) CloseHandle(m_input);
        m_input = nullptr;
#else
        if (m_input >= 0) ::close(m_input);
        m_input = -1;
#endif
    }

    // Waits up to two seconds for the child to exit, then kills it.
    void waitOrKill() {
#if defined(_WIN32)
        if (m_process != nullptr) {
            if (WaitForSingleObject(m_process, 2000) != WAIT_OBJECT_0) {
                TerminateProcess(m_process, 1);
                WaitForSingleObject(m_process, 2000);
            }
            CloseHandle(m_process);
            m_process = nullptr;
        }
#else
        if (m_pid > 0) {
            int status = 0;
            bool exited = false;
            for (int i = 0; i < 200 && !exited; ++i) {
                const pid_t r = ::waitpid(m_pid, &status, WNOHANG);
                exited = r == m_pid || (r < 0 && errno != EINTR);
                if (!exited) std::this_thread::sleep_for(std::chrono::milliseconds(10));
            }
            if (!exited) {
                ::kill(m_pid, SIGKILL);
                while (::waitpid(m_pid, &status, 0) < 0 && errno == EINTR) {}
            }
            m_pid = -1;
        }
#endif
    }

    // After the reader thread stopped reading.
    void closeOutput() {
#if defined(_WIN32)
        if (m_output != nullptr) CloseHandle(m_output);
        m_output = nullptr;
#else
        if (m_output >= 0) ::close(m_output);
        m_output = -1;
#endif
    }

    // The reader thread is blocked in readSome: ending the child ends it.
    void kill() {
#if defined(_WIN32)
        if (m_process != nullptr) TerminateProcess(m_process, 1);
#else
        if (m_pid > 0) ::kill(m_pid, SIGKILL);
#endif
    }

private:
#if defined(_WIN32)
    HANDLE m_process = nullptr;
    HANDLE m_input = nullptr;
    HANDLE m_output = nullptr;
#else
    pid_t m_pid = -1;
    int m_input = -1;
    int m_output = -1;
#endif
};

// Runs on the reader thread of the child that answers the call.
struct Handler {
    std::function<void(Json)> emit;
    std::function<void(Json)> end;
};

// The provider sidecar. Thread-safe: m_state's mutex guards the child, the
// handlers and the generation. One reader thread for each child.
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
        std::unique_ptr<Child> child;
        std::vector<std::thread> readers;
        {
            std::lock_guard lock(m_state->mutex);
            m_state->stopping = true;
            child = std::move(m_state->child);
            readers = std::move(m_state->readers);
        }
        // The child exits at the end of its stdin, or is killed after two
        // seconds. Its reader then reads the end of the output and stops.
        if (child) {
            child->closeInput();
            child->waitOrKill();
        }
        for (auto& reader : readers) {
            if (reader.joinable()) reader.join();
        }
        child.reset();
        failAll(*m_state, "the provider host closed");
    }

    // Any thread. Sends one call. `handler` runs on the reader thread for
    // each emit and once for the end. False: the sidecar is not running and
    // did not start, and `error` holds the reason.
    bool call(const char* method, std::uint64_t id, const std::string& arg, const Json& keys, Handler handler,
              std::string* error = nullptr) {
        Json line{{"op", "call"}, {"method", method}, {"id", id}, {"arg", arg}};
        if (!keys.empty()) line["keys"] = keys;
        const std::string text = line.dump() + "\n";
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping) {
            if (error) *error = "the provider host closed";
            return false;
        }
        if (!m_state->child) {
            std::string why = start(m_state);
            if (!why.empty()) {
                std::cerr << "provider sidecar: " << why << "\n";
                if (error) *error = "the provider sidecar did not start: " + why;
                return false;
            }
        }
        if (handler.emit || handler.end) m_state->handlers[id] = std::move(handler);
        if (!m_state->child->writeAll(text)) {
            m_state->handlers.erase(id);
            if (error) *error = "the provider sidecar is not running";
            return false;
        }
        return true;
    }

    void drop(std::uint64_t id) {
        std::lock_guard lock(m_state->mutex);
        m_state->handlers.erase(id);
    }

private:
    // Thread-safe: mutex guards every field.
    struct State {
        std::mutex mutex;
        std::filesystem::path node, script;
        Json configure;
        std::unique_ptr<Child> child;
        // One reader for each child started. The destructor joins them all.
        std::vector<std::thread> readers;
        std::unordered_map<std::uint64_t, Handler> handlers;
        std::uint64_t generation = 0;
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
        for (auto& [id, handler] : left) {
            if (handler.end) handler.end(exitedEnd(message));
        }
    }

    // Under the mutex. Starts the child and its reader thread.
    static std::string start(const std::shared_ptr<State>& state) {
        std::error_code ec;
        if (state->script.empty() || !std::filesystem::is_regular_file(state->script, ec)) {
            return "no sidecar script at " + state->script.string();
        }
        auto child = std::make_unique<Child>();
        if (auto why = child->spawn(state->node, state->script); !why.empty()) return why;
        Json configure = state->configure;
        configure["op"] = "configure";
        if (!child->writeAll(configure.dump() + "\n")) {
            child->kill();
            return "the provider sidecar closed its input";
        }
        const std::uint64_t generation = ++state->generation;
        Child* raw = child.get();
        state->child = std::move(child);
        state->readers.emplace_back([state, raw, generation] { read(state, raw, generation); });
        return {};
    }

    // Reader thread. `child` stays valid while this thread runs: the
    // destructor joins it before it destroys the child, and after the end of
    // the output this thread takes the child over.
    static void read(const std::shared_ptr<State>& state, Child* child, std::uint64_t generation) {
        std::string pending;
        std::vector<char> buffer(64 * 1024);
        for (;;) {
            const std::size_t n = child->readSome(buffer.data(), buffer.size());
            if (n == 0) break;
            pending.append(buffer.data(), n);
            std::size_t start = 0;
            for (std::size_t nl = pending.find('\n'); nl != std::string::npos; nl = pending.find('\n', start)) {
                dispatch(*state, std::string_view(pending).substr(start, nl - start));
                start = nl + 1;
            }
            pending.erase(0, start);
        }
        std::unique_ptr<Child> ended;
        std::unordered_map<std::uint64_t, Handler> left;
        {
            std::lock_guard lock(state->mutex);
            if (state->generation != generation || state->stopping) return;
            // The next call starts a new child.
            ended = std::move(state->child);
            left.swap(state->handlers);
        }
        std::cerr << "provider sidecar: the child process exited\n";
        ended->waitOrKill();
        ended->closeOutput();
        ended.reset();
        for (auto& [id, handler] : left) {
            if (handler.end) handler.end(exitedEnd("the provider sidecar exited"));
        }
    }

    static void dispatch(State& state, std::string_view line) {
        Json message;
        try {
            message = Json::parse(line);
        } catch (const Json::exception&) {
            std::cerr << "provider sidecar: a line is not JSON\n";
            return;
        }
        const std::string op = message.value("op", std::string());
        const auto id = message.value("id", std::uint64_t(0));
        Json data;
        try {
            const auto& raw = message.at("data");
            data = raw.is_string() ? Json::parse(raw.get<std::string>()) : raw;
        } catch (const Json::exception&) {
            data = Json::object();
        }
        std::function<void(Json)> run;
        {
            std::lock_guard lock(state.mutex);
            const auto it = state.handlers.find(id);
            if (it == state.handlers.end()) return;
            if (op == "emit") {
                run = it->second.emit;
            } else if (op == "end") {
                run = std::move(it->second.end);
                state.handlers.erase(it);
            }
        }
        if (run) run(std::move(data));
    }

    // Shared with the reader thread (native-rules #1, #12).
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
    return out.dump();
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
    return Json{{"providerId", r.providerId}, {"model", r.model}, {"system", r.system},
                {"history", messagesJson(r.history)}, {"userInput", r.userInput},
                {"tools", names(r.tools)}, {"needsApproval", names(r.needsApproval)},
                {"hostTools", std::move(hostTools)},
                {"maxIterations", r.maxIterations}, {"codeActTimeoutMs", r.codeActTimeoutMs}}.dump();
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
        // A test policy reaches loopback servers. The default is safeFetch.
        const auto& pp = m_options.publicPolicy;
        const bool any = pp.urlAllowed != nullptr || pp.addressAllowed != nullptr;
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
            const bool ok = sidecar && sidecar->call("listModels", id, ids.dump(), keys, Handler{{}, [done](Json end) {
                if (!end.value("ok", false)) { done.complete(guestError(end)); return; }
                std::vector<ModelInfo> models;
                for (const auto& m : end["models"]) {
                    models.push_back({m.value("providerId", std::string()), m.value("id", std::string()),
                                      m.value("name", std::string()), {Capability::Chat}});
                }
                done.complete(std::move(models));
            }}, &error);
            if (!ok) done.complete(Error{Errc::Internal, error, {}});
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
            auto key = shared->readKey(p);
            if (key.empty()) {
                done.complete(Error{Errc::NotFound, std::string("no key stored for ") + p.keyName, p.keyName});
                return;
            }
            auto sidecar = weak.lock();
            std::string error = "the provider host closed";
            const bool ok = sidecar && sidecar->call("checkKey", id, Json{{"providerId", p.id}}.dump(),
                                                     Json{{p.keyName, std::move(key)}}, Handler{{}, [done](Json end) {
                if (!end.value("ok", false)) { done.complete(guestError(end)); return; }
                const int status = end.value("status", 0);
                if (status >= 200 && status < 300) done.complete(Result<void>());
                else if (status == 401 || status == 403) done.complete(Error{Errc::Unauthorized, "the vendor refused the key", {}});
                else if (status == 429) done.complete(Error{Errc::Busy, "the vendor limits requests", {}, true});
                else done.complete(Error{Errc::Internal, "the vendor answered status " + std::to_string(status), {}});
            }}, &error);
            if (!ok) done.complete(Error{Errc::Internal, error, {}});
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
                    (void)sidecar->call("cancel", id, {}, Json::object(), {});
                }
            };
        }
        std::weak_ptr<detail::ChatState> weak = state;
        auto posted = m_work.post(priority, [shared = m_shared, weak, weakSidecar, id, p = *offered, json = std::move(json), method](std::stop_token) {
            auto s = weak.lock();
            if (!s) return;
            auto key = shared->readKey(p);
            if (key.empty()) {
                s->finish(Error{Errc::Unauthorized, std::string("no key for provider ") + p.id, p.id});
                return;
            }
            {
                std::lock_guard lock(s->mutex);
                if (s->end) return;
            }
            auto sidecar = weakSidecar.lock();
            std::string error = "the provider host closed";
            const bool ok = sidecar && sidecar->call(method, id, json, Json{{p.keyName, std::move(key)}}, Handler{
                [weak, id](Json chunk) { if (auto st = weak.lock()) st->push(chunkFrom(chunk, id)); },
                [weak](Json end) {
                    auto st = weak.lock();
                    if (!st) return;
                    if (!end.value("ok", false)) { st->finish(guestError(end)); return; }
                    st->finish(endFrom(end));
                }}, &error);
            if (!ok) s->finish(Error{Errc::Internal, error, {}});
        });
        if (!posted) state->finish(posted.error());
        return stream;
    }

public:
    Result<void> answerApproval(std::uint64_t turnId, std::string approvalId, bool approved) override {
        auto json = Json{{"approvalId", std::move(approvalId)}, {"approved", approved}}.dump();
        std::string error;
        if (!m_sidecar->call("approve", turnId, json, Json::object(), {}, &error)) return Error{Errc::Internal, error, {}};
        return {};
    }

    Result<void> answerHostTool(std::uint64_t turnId, std::string callId, std::string resultJson,
                                bool isError) override {
        auto json = Json{{"callId", std::move(callId)}, {"result", std::move(resultJson)}, {"isError", isError}}.dump();
        std::string error;
        if (!m_sidecar->call("toolResult", turnId, json, Json::object(), {}, &error)) return Error{Errc::Internal, error, {}};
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
