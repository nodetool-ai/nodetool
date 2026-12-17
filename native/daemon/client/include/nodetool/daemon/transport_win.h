#pragma once

// Windows only: the kernel handle owner and the user-only security descriptor
// that the pipe transport, the launcher and the daemon's files share.
#if defined(_WIN32)

#include "nodetool/core/result.h"

#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

#include <cstddef>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace nodetool::daemon::transport::win {

// An Error with the system's text for a Win32 error code.
Error lastError(Errc code, const std::string& what, DWORD err);

// Owns one kernel handle (rule 6). One owning thread.
class Win {
public:
    Win() noexcept = default;
    explicit Win(HANDLE handle) noexcept : m_handle(handle == INVALID_HANDLE_VALUE ? nullptr : handle) {}
    Win(const Win&) = delete;
    Win& operator=(const Win&) = delete;
    Win(Win&& other) noexcept : m_handle(std::exchange(other.m_handle, nullptr)) {}
    Win& operator=(Win&& other) noexcept {
        if (this != &other) reset(std::exchange(other.m_handle, nullptr));
        return *this;
    }
    ~Win() { reset(); }
    HANDLE get() const noexcept { return m_handle; }
    bool valid() const noexcept { return m_handle != nullptr; }
    HANDLE release() noexcept { return std::exchange(m_handle, nullptr); }
    void reset(HANDLE handle = nullptr) noexcept {
        if (m_handle != nullptr) (void)CloseHandle(m_handle);
        m_handle = handle;
    }

private:
    HANDLE m_handle = nullptr;
};

// The current user's SID, and a security descriptor that names it as the
// owner and as the one entry of the DACL (4.1). The descriptor points into
// this object, so it never moves: it lives behind a unique_ptr.
// Immutable after make().
class UserSecurity {
public:
    static Result<std::unique_ptr<UserSecurity>> make();
    UserSecurity() = default;
    UserSecurity(const UserSecurity&) = delete;
    UserSecurity& operator=(const UserSecurity&) = delete;
    PSID sid() const noexcept;
    SECURITY_ATTRIBUTES* attributes() noexcept { return &m_attributes; }
    // Whether the owner of a kernel object or of a file is this user.
    Result<bool> owns(HANDLE handle, bool file) const;

private:
    std::vector<std::byte> m_user;
    std::vector<std::byte> m_acl;
    SECURITY_DESCRIPTOR m_descriptor{};
    SECURITY_ATTRIBUTES m_attributes{};
};

// The command line text of one argument, by the rules CommandLineToArgvW reads.
std::wstring quoteArgument(const std::wstring& text);

} // namespace nodetool::daemon::transport::win

#endif
