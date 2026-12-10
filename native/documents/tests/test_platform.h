#pragma once

#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#else
#include <arpa/inet.h>
#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <spawn.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
extern char** environ;
#endif

namespace nodetool::documents::test_platform {

// RAII Winsock initializer for test main(). Main thread only.
class WsaGuard {
public:
    WsaGuard() noexcept {
#ifdef _WIN32
        WSADATA data{};
        m_ok = (::WSAStartup(MAKEWORD(2, 2), &data) == 0);
#endif
    }
    ~WsaGuard() {
#ifdef _WIN32
        if (m_ok) (void)::WSACleanup();
#endif
    }
    WsaGuard(const WsaGuard&) = delete;
    WsaGuard& operator=(const WsaGuard&) = delete;

private:
#ifdef _WIN32
    bool m_ok = false;
#endif
};

#ifdef _WIN32
using SocketHandle = SOCKET;
inline constexpr SocketHandle kInvalidSocket = INVALID_SOCKET;
inline bool isValidSocket(SocketHandle fd) noexcept { return fd != INVALID_SOCKET; }
#else
using SocketHandle = int;
inline constexpr SocketHandle kInvalidSocket = -1;
inline bool isValidSocket(SocketHandle fd) noexcept { return fd >= 0; }
#endif

inline void closeSocket(SocketHandle fd) noexcept {
    if (!isValidSocket(fd)) return;
#ifdef _WIN32
    (void)::closesocket(fd);
#else
    (void)::close(fd);
#endif
}

// Move-only RAII socket descriptor. Owning thread only.
class ScopedSocket {
public:
    explicit ScopedSocket(SocketHandle fd = kInvalidSocket) noexcept : m_fd(fd) {}
    ~ScopedSocket() { reset(); }
    ScopedSocket(const ScopedSocket&) = delete;
    ScopedSocket& operator=(const ScopedSocket&) = delete;
    ScopedSocket(ScopedSocket&& other) noexcept : m_fd(std::exchange(other.m_fd, kInvalidSocket)) {}
    ScopedSocket& operator=(ScopedSocket&& other) noexcept {
        if (this != &other) {
            reset();
            m_fd = std::exchange(other.m_fd, kInvalidSocket);
        }
        return *this;
    }

    SocketHandle get() const noexcept { return m_fd; }
    bool valid() const noexcept { return isValidSocket(m_fd); }
    void reset(SocketHandle next = kInvalidSocket) noexcept {
        if (isValidSocket(m_fd)) closeSocket(m_fd);
        m_fd = next;
    }

private:
    SocketHandle m_fd = kInvalidSocket;
};

inline void configureSocketNoSigpipe(SocketHandle fd) noexcept {
#ifdef SO_NOSIGPIPE
    int one = 1;
    (void)::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#else
    (void)fd;
#endif
}

inline int pollReadable(SocketHandle fd, int timeoutMs) noexcept {
#ifdef _WIN32
    WSAPOLLFD pfd{};
    pfd.fd = fd;
    pfd.events = POLLRDNORM;
    return ::WSAPoll(&pfd, 1, timeoutMs);
#else
    pollfd pfd{};
    pfd.fd = fd;
    pfd.events = POLLIN;
    return ::poll(&pfd, 1, timeoutMs);
#endif
}

inline bool sendAll(SocketHandle fd, std::string_view data) noexcept {
#ifdef MSG_NOSIGNAL
    constexpr int kFlags = MSG_NOSIGNAL;
#else
    constexpr int kFlags = 0;
#endif
    std::size_t off = 0;
    while (off < data.size()) {
#ifdef _WIN32
        const int chunk = static_cast<int>(std::min<std::size_t>(data.size() - off, 65536));
        const int n = ::send(fd, data.data() + off, chunk, kFlags);
#else
        const ssize_t n = ::send(fd, data.data() + off, data.size() - off, kFlags);
#endif
        if (n <= 0) return false;
        off += static_cast<std::size_t>(n);
    }
    return true;
}

inline std::ptrdiff_t recvChunk(SocketHandle fd, char* buf, std::size_t capacity) noexcept {
#ifdef _WIN32
    return ::recv(fd, buf, static_cast<int>(capacity), 0);  // NOLINT(clang-analyzer-unix.BlockInCriticalSection): weak_ptr::lock() is a refcount bump, not a mutex
#else
    return ::recv(fd, buf, capacity, 0);  // NOLINT(clang-analyzer-unix.BlockInCriticalSection): weak_ptr::lock() is a refcount bump, not a mutex
#endif
}

inline std::int64_t currentPid() noexcept {
#ifdef _WIN32
    return static_cast<std::int64_t>(::GetCurrentProcessId());
#else
    return static_cast<std::int64_t>(::getpid());
#endif
}

inline std::string pathToUtf8(const std::filesystem::path& path) {
    const auto u8 = path.u8string();
    return {reinterpret_cast<const char*>(u8.data()), u8.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}

inline void chmodOwnerOnly(const std::filesystem::path& path) noexcept {
#ifndef _WIN32
    (void)::chmod(path.c_str(), 0600);
#else
    (void)path;
#endif
}

#ifdef _WIN32
inline std::wstring utf8ToWide(std::string_view text) {
    if (text.empty()) return {};
    const int needed = ::MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0);
    if (needed <= 0) return {};
    std::wstring out(static_cast<std::size_t>(needed), L'\0');
    (void)::MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), needed);
    return out;
}

inline std::wstring quoteWindowsArg(const std::wstring& arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) {
        return arg;
    }
    std::wstring quoted = L"\"";
    std::size_t backslashes = 0;
    for (const wchar_t ch : arg) {
        if (ch == L'\\') {
            ++backslashes;
        } else if (ch == L'"') {
            quoted.append(backslashes * 2 + 1, L'\\');
            quoted.push_back(L'"');
            backslashes = 0;
        } else {
            quoted.append(backslashes, L'\\');
            quoted.push_back(ch);
            backslashes = 0;
        }
    }
    quoted.append(backslashes * 2, L'\\');
    quoted.push_back(L'"');
    return quoted;
}
#endif

// Move-only RAII child process handle. Owning test thread only.
class ChildProcess {
public:
    ChildProcess() noexcept = default;
#ifdef _WIN32
    explicit ChildProcess(HANDLE handle) noexcept : m_handle(handle) {}
#else
    explicit ChildProcess(pid_t pid) noexcept : m_pid(pid) {}
#endif
    ~ChildProcess() {
        if (valid()) (void)wait();
    }
    ChildProcess(const ChildProcess&) = delete;
    ChildProcess& operator=(const ChildProcess&) = delete;
    ChildProcess(ChildProcess&& other) noexcept
#ifdef _WIN32
        : m_handle(std::exchange(other.m_handle, nullptr)) {}
#else
        : m_pid(std::exchange(other.m_pid, -1)) {}
#endif
    ChildProcess& operator=(ChildProcess&& other) noexcept {
        if (this != &other) {
            if (valid()) (void)wait();
#ifdef _WIN32
            m_handle = std::exchange(other.m_handle, nullptr);
#else
            m_pid = std::exchange(other.m_pid, -1);
#endif
        }
        return *this;
    }

    bool valid() const noexcept {
#ifdef _WIN32
        return m_handle != nullptr;
#else
        return m_pid > 0;
#endif
    }

    int wait() noexcept {
#ifdef _WIN32
        if (m_handle == nullptr) return -1;
        const HANDLE h = std::exchange(m_handle, nullptr);
        const DWORD waited = ::WaitForSingleObject(h, INFINITE);
        DWORD exitCode = 1;
        const bool ok = (waited == WAIT_OBJECT_0) && (::GetExitCodeProcess(h, &exitCode) != 0);
        (void)::CloseHandle(h);
        return ok ? static_cast<int>(exitCode) : -1;
#else
        if (m_pid <= 0) return -1;
        const pid_t pid = std::exchange(m_pid, -1);
        int status = 0;
        while (::waitpid(pid, &status, 0) < 0) {
            if (errno != EINTR) return -1;
        }
        return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
#endif
    }

    bool terminateAndWait() noexcept {
#ifdef _WIN32
        if (m_handle == nullptr) return false;
        const HANDLE h = std::exchange(m_handle, nullptr);
        const bool terminated = (::TerminateProcess(h, 1) != 0);
        (void)::WaitForSingleObject(h, INFINITE);
        (void)::CloseHandle(h);
        return terminated;
#else
        if (m_pid <= 0) return false;
        const pid_t pid = std::exchange(m_pid, -1);
        const bool killed = (::kill(pid, SIGKILL) == 0);
        int status = 0;
        while (::waitpid(pid, &status, 0) < 0) {
            if (errno != EINTR) break;
        }
        return killed;
#endif
    }

private:
#ifdef _WIN32
    HANDLE m_handle = nullptr;
#else
    pid_t m_pid = -1;
#endif
};

inline std::optional<ChildProcess> spawnProcess(const std::vector<std::string>& args,
                                                const std::filesystem::path& stdoutFile = {}) {
    if (args.empty()) return std::nullopt;
#ifdef _WIN32
    std::wstring cmdLine;
    for (std::size_t i = 0; i < args.size(); ++i) {
        if (i > 0) cmdLine.push_back(L' ');
        cmdLine += quoteWindowsArg(utf8ToWide(args[i]));
    }
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    HANDLE outHandle = INVALID_HANDLE_VALUE;
    BOOL inheritHandles = FALSE;
    if (!stdoutFile.empty()) {
        SECURITY_ATTRIBUTES sa{};
        sa.nLength = sizeof(sa);
        sa.bInheritHandle = TRUE;
        outHandle = ::CreateFileW(stdoutFile.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa,
                                  CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (outHandle == INVALID_HANDLE_VALUE) return std::nullopt;
        si.dwFlags |= STARTF_USESTDHANDLES;
        si.hStdOutput = outHandle;
        si.hStdError = ::GetStdHandle(STD_ERROR_HANDLE);
        si.hStdInput = ::GetStdHandle(STD_INPUT_HANDLE);
        inheritHandles = TRUE;
    }
    std::vector<wchar_t> mutableCmd(cmdLine.begin(), cmdLine.end());
    mutableCmd.push_back(L'\0');
    const BOOL ok = ::CreateProcessW(nullptr, mutableCmd.data(), nullptr, nullptr, inheritHandles, CREATE_NO_WINDOW,
                                     nullptr, nullptr, &si, &pi);
    if (outHandle != INVALID_HANDLE_VALUE) (void)::CloseHandle(outHandle);
    if (!ok) return std::nullopt;
    (void)::CloseHandle(pi.hThread);
    return ChildProcess(pi.hProcess);
#else
    posix_spawn_file_actions_t actions{};
    posix_spawn_file_actions_t* actionsPtr = nullptr;
    if (!stdoutFile.empty()) {
        if (::posix_spawn_file_actions_init(&actions) != 0) return std::nullopt;
        (void)::posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO, stdoutFile.c_str(),
                                                 O_WRONLY | O_CREAT | O_TRUNC, 0600);
        actionsPtr = &actions;
    }
    std::vector<char*> argv;
    argv.reserve(args.size() + 1);
    for (const auto& arg : args) {
        argv.push_back(const_cast<char*>(arg.c_str()));
    }
    argv.push_back(nullptr);
    pid_t pid = -1;
    const int rc = ::posix_spawn(&pid, argv[0], actionsPtr, nullptr, argv.data(), environ);
    if (actionsPtr != nullptr) (void)::posix_spawn_file_actions_destroy(&actions);
    if (rc != 0) return std::nullopt;
    return ChildProcess(pid);
#endif
}

} // namespace nodetool::documents::test_platform
