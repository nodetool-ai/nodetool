#include "start.h"

#if defined(_WIN32)

#include "nodetool/daemon/transport_win.h"

#include <fcntl.h>
#include <io.h>

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <vector>

// The Windows half of start.h: the named status pipe and the record rules of
// daemon.md 6.1.
namespace nodetool::daemon::server {
namespace fs = std::filesystem;
using Json = nlohmann::json;
using transport::win::lastError;
using transport::win::Win;

namespace {

constexpr DWORD kShareAll = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

// FILE_RENAME_INFORMATION with its Flags member, which the SDK's
// FILE_RENAME_INFO has only for some _WIN32_WINNT values.
struct RenameInformation {
    DWORD flags;
    HANDLE rootDirectory;
    DWORD fileNameLength;
    WCHAR fileName[1];
};
constexpr DWORD kRenameReplaceIfExists = 0x1;
constexpr DWORD kRenamePosixSemantics = 0x2;
// FileRenameInfoEx of FILE_INFO_BY_HANDLE_CLASS, which older SDK headers do not name.
constexpr int kFileRenameInfoEx = 22;

bool isReparsePoint(HANDLE file) noexcept {
    BY_HANDLE_FILE_INFORMATION info{};
    return GetFileInformationByHandle(file, &info) == 0 || (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0U;
}

// Renames the open file over `target` with POSIX semantics: a reader that
// holds the old file open keeps it, and the name gets the new file at once.
bool renameOver(HANDLE file, const fs::path& target) {
    const std::wstring& name = target.native();
    const std::size_t nameBytes = name.size() * sizeof(wchar_t);
    std::vector<std::byte> buffer(offsetof(RenameInformation, fileName) + nameBytes + sizeof(wchar_t));
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the layout of the buffer
    auto* info = reinterpret_cast<RenameInformation*>(buffer.data());
    info->flags = kRenameReplaceIfExists | kRenamePosixSemantics;
    info->rootDirectory = nullptr;
    info->fileNameLength = static_cast<DWORD>(nameBytes);
    std::memcpy(info->fileName, name.data(), nameBytes);
    return SetFileInformationByHandle(file, static_cast<FILE_INFO_BY_HANDLE_CLASS>(kFileRenameInfoEx), info,
                                      static_cast<DWORD>(buffer.size())) != 0;
}

} // namespace

// The launcher passes no handle but the status pipe, which this process opens by name.
void closeInheritedDescriptors(int /*keep*/) noexcept {}

Result<int> openStatusChannel(const std::string& value) {
    const bool hex = value.size() == 32 && std::all_of(value.begin(), value.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
    if (!hex) return Error{Errc::Invalid, "--status needs the 32 hex characters of a status pipe", {}};
    const std::wstring name = fs::path(R"(\\.\pipe\nodetool-daemon-status-)" + value).wstring();
    Win pipe(CreateFileW(name.c_str(), GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                         nullptr));
    if (!pipe.valid()) return lastError(Errc::Invalid, "cannot open the status pipe", GetLastError());
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the CRT takes the handle as an integer
    const int fd = _open_osfhandle(reinterpret_cast<intptr_t>(pipe.get()), _O_WRONLY | _O_BINARY);
    if (fd < 0) return Error{Errc::Internal, "cannot wrap the status pipe", {}};
    (void)pipe.release();  // The descriptor owns the handle now.
    return fd;
}

Result<void> writeDaemonRecord(const fs::path& dbDir, const wire::DaemonRecord& record) {
    const fs::path target = wire::daemonRecordPath(dbDir);
    const fs::path temporary = dbDir / ("daemon.json." + std::to_string(GetCurrentProcessId()) + ".tmp");
    const std::string text = wire::toJson(record).dump(2) + "\n";

    // A reparse point at the record's name is refused, as WriterLock does.
    {
        const Win existing(CreateFileW(target.c_str(), FILE_READ_ATTRIBUTES, kShareAll, nullptr, OPEN_EXISTING,
                                       FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
        if (existing.valid() && isReparsePoint(existing.get())) {
            return Error{Errc::Unauthorized, wire::pathUtf8(target) + " is a reparse point", "record_reparse"};
        }
    }
    // The file inherits the ACL of the data folder. DELETE lets the handle rename it.
    Win file(CreateFileW(temporary.c_str(), GENERIC_WRITE | DELETE, kShareAll, nullptr, CREATE_ALWAYS,
                         FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    if (!file.valid()) return lastError(Errc::Internal, "cannot write " + wire::pathUtf8(temporary), GetLastError());
    if (isReparsePoint(file.get())) {
        return Error{Errc::Unauthorized, wire::pathUtf8(temporary) + " is a reparse point", "record_reparse"};
    }
    std::size_t done = 0;
    while (done < text.size()) {
        DWORD written = 0;
        if (WriteFile(file.get(), text.data() + done, static_cast<DWORD>(text.size() - done), &written, nullptr) == 0 || written == 0) {
            const DWORD err = GetLastError();
            file.reset();
            (void)DeleteFileW(temporary.c_str());
            return lastError(Errc::Internal, "cannot write " + wire::pathUtf8(temporary), err);
        }
        done += written;
    }
    (void)FlushFileBuffers(file.get());

    // Replace, with a retry on a sharing violation: a reader that opened the
    // old record without FILE_SHARE_DELETE holds it for a moment.
    DWORD err = ERROR_SUCCESS;
    bool byHandle = true;
    for (int attempt = 0; attempt < 50; ++attempt) {
        if (byHandle) {
            if (renameOver(file.get(), target)) return {};
            err = GetLastError();
            if (err == ERROR_INVALID_PARAMETER || err == ERROR_INVALID_FUNCTION || err == ERROR_NOT_SUPPORTED) {
                // A file system with no POSIX rename: close and replace by name.
                byHandle = false;
                file.reset();
            }
        }
        if (!byHandle) {
            if (MoveFileExW(temporary.c_str(), target.c_str(), MOVEFILE_REPLACE_EXISTING) != 0) return {};
            err = GetLastError();
        }
        if (err != ERROR_SHARING_VIOLATION && err != ERROR_ACCESS_DENIED && err != ERROR_LOCK_VIOLATION) break;
        Sleep(20);
    }
    file.reset();
    (void)DeleteFileW(temporary.c_str());
    return lastError(Errc::Internal, "cannot replace " + wire::pathUtf8(target), err);
}

Result<wire::DaemonRecord> readDaemonRecord(const fs::path& dbDir) {
    const fs::path target = wire::daemonRecordPath(dbDir);
    // All three share modes: this reader never blocks the replacement.
    const Win file(CreateFileW(target.c_str(), GENERIC_READ, kShareAll, nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    if (!file.valid()) return Error{Errc::NotFound, "no daemon record in " + wire::pathUtf8(dbDir), {}};
    if (isReparsePoint(file.get())) return Error{Errc::Unauthorized, wire::pathUtf8(target) + " is a reparse point", "record_reparse"};
    auto security = transport::win::UserSecurity::make();
    if (!security) return security.error();
    auto mine = security.value()->owns(file.get(), true);
    if (!mine) return mine.error();
    if (!mine.value()) return Error{Errc::Unauthorized, wire::pathUtf8(target) + " has another owner", "record_owner"};
    std::string text;
    std::vector<char> buffer(4096);
    while (true) {
        DWORD count = 0;
        if (ReadFile(file.get(), buffer.data(), static_cast<DWORD>(buffer.size()), &count, nullptr) == 0 || count == 0) break;
        text.append(buffer.data(), count);
    }
    const Json parsed = Json::parse(text, nullptr, false);
    if (parsed.is_discarded()) return Error{Errc::Invalid, wire::pathUtf8(target) + " is not JSON", {}};
    return wire::parseDaemonRecord(parsed);
}

} // namespace nodetool::daemon::server

#endif
