#pragma once

#include <cstdint>
#include <string>
#include <utility>
#include <variant>

namespace nodetool::host {

enum class Errc : std::uint8_t {
    NotFound, Conflict, NotGranted, Invalid, Cancelled, Timeout, Offline, Unauthorized,
    SignedOut, WrongServer, SchemaMismatch, Busy, Corrupt, Unsupported, WrongThread,
    ServerOwnsFolder, Internal
};

// Value passed back to the calling thread.
struct Error {
    Errc code = Errc::Internal;
    std::string message;
    std::string subject;
    bool retryable = false;
};

template<class T> class [[nodiscard]] Result {
public:
    Result(T value) : m_result(std::move(value)) {}
    Result(Error error) : m_result(std::move(error)) {}
    bool has_value() const noexcept { return std::holds_alternative<T>(m_result); }
    explicit operator bool() const noexcept { return has_value(); }
    T& value() & { return std::get<T>(m_result); }
    const T& value() const & { return std::get<T>(m_result); }
    T&& value() && { return std::get<T>(std::move(m_result)); }
    const Error& error() const { return std::get<Error>(m_result); }

private:
    std::variant<T, Error> m_result;
};

enum class ThreadRole : std::uint8_t { Worker, Ui, Render, Realtime, HostLane };
void setThreadRole(ThreadRole role) noexcept;

// Restore the caller's role when an embedding thread leaves a render or audio callback.
class ScopedThreadRole {
public:
    explicit ScopedThreadRole(ThreadRole role) noexcept;
    ~ScopedThreadRole() { setThreadRole(m_previous); }
    ScopedThreadRole(const ScopedThreadRole&) = delete;
    ScopedThreadRole& operator=(const ScopedThreadRole&) = delete;
private:
    ThreadRole m_previous;
};

} // namespace nodetool::host
