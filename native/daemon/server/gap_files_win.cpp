#include "gap_files.h"

#include "nodetool/daemon/transport.h"

#if defined(_WIN32)

#include "nodetool/daemon/transport_win.h"

#include <shlobj.h>

#include <cstddef>
#include <cstring>
#include <memory>
#include <vector>

// The Windows half of gap_files.h. Every open shares read, write and delete,
// so a reader of a file never blocks its rename or its removal.
namespace nodetool::daemon::server::gapfiles {
namespace {

namespace fs = std::filesystem;
using transport::win::Win;

constexpr DWORD kShareAll = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

// FILE_RENAME_INFORMATION with its Flags member, as in start_win.cpp: the
// SDK's FILE_RENAME_INFO has it only for some _WIN32_WINNT values.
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

Win openFile(const fs::path& path, DWORD access, DWORD disposition, DWORD flags = FILE_ATTRIBUTE_NORMAL) {
    return Win(CreateFileW(path.c_str(), access, kShareAll, nullptr, disposition, flags, nullptr));
}

bool writeAll(HANDLE file, const char* data, std::size_t size) {
    while (size > 0) {
        DWORD written = 0;
        const DWORD part = static_cast<DWORD>(size > (1U << 30U) ? (1U << 30U) : size);
        if (WriteFile(file, data, part, &written, nullptr) == 0 || written == 0) return false;
        data += written;
        size -= written;
    }
    return true;
}

// Every byte of `from` into the open `to`, then a flush to the disk.
bool copyInto(const fs::path& from, HANDLE to) {
    // A failed write ends the copy as a failure: the target is never reported whole.
    bool written = true;
    const bool read = readChunks(from, [to, &written](const char* data, std::size_t size) {
        if (written) written = writeAll(to, data, size);
    });
    return read && written && FlushFileBuffers(to) != 0;
}

} // namespace

std::optional<FileFacts> factsOf(const fs::path& path) {
    // FILE_FLAG_OPEN_REPARSE_POINT: a link is not followed. FILE_FLAG_BACKUP_SEMANTICS: a directory opens.
    const Win file = openFile(path, FILE_READ_ATTRIBUTES, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
    BY_HANDLE_FILE_INFORMATION info{};
    if (!file.valid() || GetFileInformationByHandle(file.get(), &info) == 0) return std::nullopt;
    FileFacts facts;
    facts.device = info.dwVolumeSerialNumber;
    facts.inode = (static_cast<std::uint64_t>(info.nFileIndexHigh) << 32U) | info.nFileIndexLow;
    facts.size = (static_cast<std::uint64_t>(info.nFileSizeHigh) << 32U) | info.nFileSizeLow;
    // FILETIME counts 100 ns from 1601. 11644473600 s lie between 1601 and 1970.
    const std::uint64_t ticks = (static_cast<std::uint64_t>(info.ftLastWriteTime.dwHighDateTime) << 32U) | info.ftLastWriteTime.dwLowDateTime;
    facts.mtimeMs = static_cast<double>(ticks) / 1e4 - 11644473600000.0;
    facts.regular = (info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) == 0;
    return facts;
}

bool readChunks(const fs::path& path, const std::function<void(const char*, std::size_t)>& chunk) {
    const Win in = openFile(path, GENERIC_READ, OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN);
    if (!in.valid()) return false;
    std::vector<char> buffer(1U << 16U);
    while (true) {
        DWORD n = 0;
        if (ReadFile(in.get(), buffer.data(), static_cast<DWORD>(buffer.size()), &n, nullptr) == 0) return false;
        if (n == 0) return true;
        chunk(buffer.data(), n);
    }
}

Created createExclusive(const fs::path& path) {
    const Win file = openFile(path, GENERIC_WRITE, CREATE_NEW);
    if (file.valid()) return Created::Done;
    const DWORD err = GetLastError();
    return err == ERROR_FILE_EXISTS || err == ERROR_ALREADY_EXISTS ? Created::Exists : Created::Failed;
}

Created makeDirectory(const fs::path& path) {
    if (CreateDirectoryW(path.c_str(), nullptr) != 0) return Created::Done;
    return GetLastError() == ERROR_ALREADY_EXISTS ? Created::Exists : Created::Failed;
}

bool copyBytes(const fs::path& from, const fs::path& to) {
    const Win out = openFile(to, GENERIC_WRITE, TRUNCATE_EXISTING);
    return out.valid() && copyInto(from, out.get());
}

bool fillFrom(const fs::path& source, const fs::path& staging) {
    // CopyFileW clones blocks on ReFS and copies on NTFS. It replaces the empty staging file.
    if (CopyFileW(source.c_str(), staging.c_str(), FALSE) == 0) return false;
    // The copy takes the attributes of the source. The staging file must be writable for the rename.
    (void)SetFileAttributesW(staging.c_str(), FILE_ATTRIBUTE_NORMAL);
    const Win out = openFile(staging, GENERIC_WRITE, OPEN_EXISTING);
    return out.valid() && FlushFileBuffers(out.get()) != 0;
}

bool writeFileAtomic(const fs::path& path, const std::string& text) {
    // A new file under a name nobody can predict, so no link at the name is followed.
    fs::path temp = path;
    temp += "." + transport::randomHex32() + ".tmp";
    {
        const Win file = openFile(temp, GENERIC_WRITE, CREATE_NEW);
        if (!file.valid()) return false;
        if (!writeAll(file.get(), text.data(), text.size()) || FlushFileBuffers(file.get()) == 0) {
            removeFile(temp);
            return false;
        }
    }
    if (replaceFile(temp, path)) return true;
    removeFile(temp);
    return false;
}

Renamed renameExclusive(const fs::path& from, const fs::path& to) {
    // MoveFileExW without MOVEFILE_REPLACE_EXISTING never replaces `to`, and
    // without MOVEFILE_COPY_ALLOWED it never copies to another volume.
    if (MoveFileExW(from.c_str(), to.c_str(), MOVEFILE_WRITE_THROUGH) != 0) return Renamed::Done;
    const DWORD err = GetLastError();
    if (err == ERROR_ALREADY_EXISTS || err == ERROR_FILE_EXISTS) return Renamed::Exists;
    if (err == ERROR_NOT_SAME_DEVICE || err == ERROR_NOT_SUPPORTED || err == ERROR_INVALID_FUNCTION) return Renamed::Refused;
    return Renamed::Failed;
}

bool replaceFile(const fs::path& from, const fs::path& to) {
    // A rename with POSIX semantics, as writeDaemonRecord does it: a reader
    // that holds `to` open keeps the old file, and the name gets the new file
    // at once. ReplaceFileW and MoveFileExW fail while any handle is open on `to`.
    {
        const Win file = openFile(from, DELETE | SYNCHRONIZE, OPEN_EXISTING);
        if (!file.valid()) return false;
        const std::wstring& name = to.native();
        const std::size_t nameBytes = name.size() * sizeof(wchar_t);
        std::vector<std::byte> buffer(offsetof(RenameInformation, fileName) + nameBytes + sizeof(wchar_t));
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the layout of the buffer
        auto* info = reinterpret_cast<RenameInformation*>(buffer.data());
        info->flags = kRenameReplaceIfExists | kRenamePosixSemantics;
        info->rootDirectory = nullptr;
        info->fileNameLength = static_cast<DWORD>(nameBytes);
        std::memcpy(info->fileName, name.data(), nameBytes);
        if (SetFileInformationByHandle(file.get(), static_cast<FILE_INFO_BY_HANDLE_CLASS>(kFileRenameInfoEx), info,
                                       static_cast<DWORD>(buffer.size())) != 0) {
            return true;
        }
        const DWORD err = GetLastError();
        // Only a file system with no POSIX rename takes the other path. A rename to
        // another volume fails here, and the caller copies.
        if (err != ERROR_INVALID_PARAMETER && err != ERROR_INVALID_FUNCTION && err != ERROR_NOT_SUPPORTED) {
            SetLastError(err);
            return false;
        }
    }
    return MoveFileExW(from.c_str(), to.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) != 0;
}

void removeFile(const fs::path& path) noexcept { (void)DeleteFileW(path.c_str()); }

bool writableDirectory(const fs::path& path) {
    // The ACL decides, not the read-only attribute: the open asks for the right itself.
    const Win dir = openFile(path, FILE_ADD_FILE, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS);
    return dir.valid();
}

fs::path userHome() {
    PWSTR raw = nullptr;
    const HRESULT result = SHGetKnownFolderPath(FOLDERID_Profile, KF_FLAG_DEFAULT, nullptr, &raw);
    // Owns the string of the shell (rule 6).
    const std::unique_ptr<wchar_t, void (*)(wchar_t*)> owned(raw, [](wchar_t* text) { CoTaskMemFree(text); });
    return SUCCEEDED(result) && raw != nullptr ? fs::path(raw) : fs::path();
}

std::string lastError() {
    const DWORD err = GetLastError();
    return transport::win::lastError(Errc::Internal, "file operation", err).message;
}

} // namespace nodetool::daemon::server::gapfiles

#endif
