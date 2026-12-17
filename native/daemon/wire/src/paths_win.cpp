#include "paths_win.h"

#if defined(_WIN32)

#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

#include <sddl.h>
#include <shlobj.h>

#include <memory>
#include <string>
#include <system_error>
#include <vector>

namespace nodetool::daemon::wire::detail {
namespace fs = std::filesystem;

namespace {

Error lastError(Errc code, const std::string& what, DWORD err) {
    return Error{code, what + ": " + std::system_category().message(static_cast<int>(err)), {}};
}

// Owns one kernel handle (rule 6). One owning thread.
struct HandleClose {
    void operator()(HANDLE handle) const noexcept {
        if (handle != nullptr && handle != INVALID_HANDLE_VALUE) (void)CloseHandle(handle);
    }
};
using UniqueHandle = std::unique_ptr<void, HandleClose>;

// Opens a folder for its attributes. A junction or a symlink gives its target.
UniqueHandle openFolder(const fs::path& dir) noexcept {
    const HANDLE handle = CreateFileW(dir.c_str(), FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                      nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    return UniqueHandle(handle == INVALID_HANDLE_VALUE ? nullptr : handle);
}

std::optional<FolderIdentity> identityOf(HANDLE folder) noexcept {
    BY_HANDLE_FILE_INFORMATION info{};
    if (GetFileInformationByHandle(folder, &info) == 0) return std::nullopt;
    if ((info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0U) return std::nullopt;
    return FolderIdentity{static_cast<std::uint64_t>(info.dwVolumeSerialNumber),
                          (static_cast<std::uint64_t>(info.nFileIndexHigh) << 32U) | static_cast<std::uint64_t>(info.nFileIndexLow)};
}

// UTF-8 to UTF-16. Empty for text that is not UTF-8, and for empty text.
std::wstring wide(std::string_view text) {
    if (text.empty()) return {};
    const int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), static_cast<int>(text.size()), nullptr, 0);
    if (size <= 0) return {};
    std::wstring out(static_cast<std::size_t>(size), L'\0');
    (void)MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), static_cast<int>(text.size()), out.data(), size);
    return out;
}

// Reads one wide environment variable, or empty when it is not set or empty.
std::wstring envWideWin(const wchar_t* name) {
    if (name == nullptr || *name == L'\0') return {};
    std::wstring value(256, L'\0');
    while (true) {
        const DWORD size = GetEnvironmentVariableW(name, value.data(), static_cast<DWORD>(value.size()));
        if (size == 0) return {};
        if (size < value.size()) {
            value.resize(size);
            return value;
        }
        // The value did not fit: `size` is the length it needs with its NUL.
        value.resize(size);
    }
}

} // namespace

Result<FolderIdentity> readFolderIdentityWin(const fs::path& dbDir) {
    std::error_code ec;
    fs::create_directories(dbDir, ec);
    if (ec) return Error{Errc::Invalid, "cannot create " + pathUtf8(dbDir) + ": " + ec.message(), {}};
    const UniqueHandle folder = openFolder(dbDir);
    if (!folder) return lastError(Errc::Invalid, "cannot open " + pathUtf8(dbDir), GetLastError());
    const auto identity = identityOf(folder.get());
    if (!identity) return Error{Errc::Invalid, pathUtf8(dbDir) + " is not a directory", {}};
    return *identity;
}

std::optional<FolderIdentity> existingFolderIdentityWin(const fs::path& dir) noexcept {
    const UniqueHandle folder = openFolder(dir);
    if (!folder) return std::nullopt;
    return identityOf(folder.get());
}

Result<std::string> currentUserSidWin() {
    HANDLE raw = nullptr;
    if (OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw) == 0) {
        return lastError(Errc::Internal, "OpenProcessToken", GetLastError());
    }
    const UniqueHandle token(raw);
    DWORD size = 0;
    (void)GetTokenInformation(token.get(), TokenUser, nullptr, 0, &size);
    if (size == 0) return lastError(Errc::Internal, "GetTokenInformation", GetLastError());
    std::vector<std::byte> buffer(size);
    if (GetTokenInformation(token.get(), TokenUser, buffer.data(), size, &size) == 0) {
        return lastError(Errc::Internal, "GetTokenInformation", GetLastError());
    }
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the TOKEN_USER layout of the buffer
    const auto* user = reinterpret_cast<const TOKEN_USER*>(buffer.data());
    LPWSTR text = nullptr;
    if (ConvertSidToStringSidW(user->User.Sid, &text) == 0) return lastError(Errc::Internal, "ConvertSidToStringSid", GetLastError());
    // A SID string is ASCII.
    std::string out;
    for (const wchar_t* at = text; *at != L'\0'; ++at) out.push_back(static_cast<char>(*at));
    (void)LocalFree(text);
    return out;
}

Result<fs::path> userRuntimeDirWin() {
    PWSTR raw = nullptr;
    const HRESULT result = SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_DONT_VERIFY, nullptr, &raw);
    // Owns the string of the shell (rule 6).
    const std::unique_ptr<wchar_t, void (*)(wchar_t*)> owned(raw, [](wchar_t* text) { CoTaskMemFree(text); });
    if (SUCCEEDED(result) && raw != nullptr && *raw != L'\0') {
        return resolveUserRuntimeDir(fs::path(raw), {});
    }
    return resolveUserRuntimeDir({}, fs::path(envWideWin(L"LOCALAPPDATA")));
}

std::string envUtf8Win(const char* name) {
    if (name == nullptr) return {};
    const std::wstring wideName = wide(name);
    if (wideName.empty()) return {};
    const std::wstring value = envWideWin(wideName.c_str());
    return value.empty() ? std::string() : pathUtf8(fs::path(value));
}

bool sameFileNameFoldWin(std::string_view a, std::string_view b) noexcept {
    try {
        const std::wstring left = wide(a);
        const std::wstring right = wide(b);
        // Text that is not UTF-8 has no fold and compares by its bytes, which differ here.
        if (left.empty() || right.empty()) return false;
        return CompareStringOrdinal(left.data(), static_cast<int>(left.size()), right.data(), static_cast<int>(right.size()), TRUE) ==
               CSTR_EQUAL;
    } catch (...) {
        return false;
    }
}

} // namespace nodetool::daemon::wire::detail

#endif
