#include "gap_files.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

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

// Prepend \\?\ (or \\?\UNC\) to absolute Windows paths so deep journal/sidecar paths
// never fail at legacy MAX_PATH (260). Paths with '.' or '..' components shorter than
// 248 chars are left unprefixed so Win32 preserves normal dotdot resolution; longer
// paths normalize lexically before adding \\?\.
std::wstring winApiPath(const fs::path& path) {
    std::wstring raw = path.native();
    for (wchar_t& ch : raw) {
        if (ch == L'/') ch = L'\\';
    }
    if (raw.empty() || raw.compare(0, 4, L"\\\\?\\") == 0 || raw.compare(0, 4, L"\\\\.\\") == 0 ||
        !path.is_absolute()) {
        return raw;
    }
    for (const auto& part : path) {
        if (part == L"." || part == L"..") {
            if (raw.size() < 248) return raw;
            break;
        }
    }
    std::wstring norm = path.lexically_normal().native();
    for (wchar_t& ch : norm) {
        if (ch == L'/') ch = L'\\';
    }
    while (norm.size() >= 2 && norm[norm.size() - 2] == L'\\' && norm.back() == L'.') {
        norm.resize(norm.size() - 2);
    }
    while (norm.size() > 3 && norm.back() == L'\\') {
        norm.pop_back();
    }
    if (norm.size() >= 2 && norm[0] == L'\\' && norm[1] == L'\\') {
        return L"\\\\?\\UNC\\" + norm.substr(2);
    }
    if (norm.size() >= 3 && ((norm[0] >= L'A' && norm[0] <= L'Z') || (norm[0] >= L'a' && norm[0] <= L'z')) &&
        norm[1] == L':' && norm[2] == L'\\') {
        return L"\\\\?\\" + norm;
    }
    return norm;
}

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
    const std::wstring wpath = winApiPath(path);
    return Win(CreateFileW(wpath.c_str(), access, kShareAll, nullptr, disposition, flags, nullptr));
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

FileFactsResult factsOfChecked(const fs::path& path) {
    // FILE_FLAG_OPEN_REPARSE_POINT: a link is not followed. FILE_FLAG_BACKUP_SEMANTICS: a directory opens.
    const Win file = openFile(path, FILE_READ_ATTRIBUTES, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
    if (!file.valid()) {
        const DWORD err = GetLastError();
        if (err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND) {
            return {FileFactsStatus::NotFound, {}};
        }
        return {FileFactsStatus::Error, {}};
    }
    BY_HANDLE_FILE_INFORMATION info{};
    if (GetFileInformationByHandle(file.get(), &info) == 0) {
        return {FileFactsStatus::Error, {}};
    }
    FileFacts facts;
    facts.device = info.dwVolumeSerialNumber;
    facts.inode = (static_cast<std::uint64_t>(info.nFileIndexHigh) << 32U) | info.nFileIndexLow;
    facts.size = (static_cast<std::uint64_t>(info.nFileSizeHigh) << 32U) | info.nFileSizeLow;
    // FILETIME counts 100 ns from 1601. 11644473600 s lie between 1601 and 1970.
    const std::uint64_t ticks = (static_cast<std::uint64_t>(info.ftLastWriteTime.dwHighDateTime) << 32U) | info.ftLastWriteTime.dwLowDateTime;
    facts.mtimeMs = static_cast<double>(ticks) / 1e4 - 11644473600000.0;
    facts.regular = (info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) == 0;
    return {FileFactsStatus::Ok, facts};
}

std::optional<FileFacts> factsOf(const fs::path& path) {
    const FileFactsResult res = factsOfChecked(path);
    if (res.status != FileFactsStatus::Ok) return std::nullopt;
    return res.facts;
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
    // CARBON-ASSET-CPP-5: FILE_FLAG_OPEN_REPARSE_POINT prevents NTFS CREATE_NEW from following dangling leaf symlinks.
    const Win file = openFile(path, GENERIC_WRITE, CREATE_NEW,
                              FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT);
    if (file.valid()) return Created::Done;
    const DWORD err = GetLastError();
    return err == ERROR_FILE_EXISTS || err == ERROR_ALREADY_EXISTS ? Created::Exists : Created::Failed;
}

Created makeDirectory(const fs::path& path) {
    const std::wstring wpath = winApiPath(path);
    if (CreateDirectoryW(wpath.c_str(), nullptr) != 0) return Created::Done;
    return GetLastError() == ERROR_ALREADY_EXISTS ? Created::Exists : Created::Failed;
}

Created makePrivateDirectory(const fs::path& path) { return makeDirectory(path); }

bool removeEmptyDirectory(const fs::path& path) noexcept {
    try {
        const std::wstring wpath = winApiPath(path);
        if (RemoveDirectoryW(wpath.c_str()) != 0) return true;
        const DWORD err = GetLastError();
        return err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND;
    } catch (...) {
        return false;
    }
}

bool copyBytes(const fs::path& from, const fs::path& to) {
    const Win out = openFile(to, GENERIC_WRITE, TRUNCATE_EXISTING);
    return out.valid() && copyInto(from, out.get());
}

bool fillFrom(const fs::path& source, const fs::path& staging) {
    // CARBON-ASSET-CPP-4: open existing staging regular file with FILE_FLAG_OPEN_REPARSE_POINT
    // so a reparse point / symlink cannot redirect writes outside staging.
    const Win out = openFile(staging, GENERIC_WRITE, TRUNCATE_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT);
    BY_HANDLE_FILE_INFORMATION info{};
    if (!out.valid() || GetFileInformationByHandle(out.get(), &info) == 0) return false;
    if ((info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0) return false;
    return copyInto(source, out.get());
}

bool writeFileAtomic(const fs::path& path, const std::string& text) {
    // A new file under a name nobody can predict, so no link at the name is followed.
    fs::path temp = path;
    temp += "." + transport::randomHex32() + ".tmp";
    {
        const Win file = openFile(temp, GENERIC_WRITE, CREATE_NEW,
                                  FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT);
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

bool syncFile(const fs::path& path) {
    const Win file = openFile(path, GENERIC_WRITE, OPEN_EXISTING);
    return file.valid() && FlushFileBuffers(file.get()) != 0;
}

bool syncDirectory(const fs::path& dir) {
    // N14: flush directory metadata on Windows via FlushFileBuffers on a writable backup-semantics handle.
    // Fail closed cleanly if the host filesystem rejects directory buffer flushing so probeDirectorySync
    // refuses unsupported volumes before mutating any project files.
    const Win handle = openFile(dir, GENERIC_READ | GENERIC_WRITE, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS);
    if (!handle.valid()) return false;
    return FlushFileBuffers(handle.get()) != 0;
}

bool probeDirectorySync(const fs::path& dir) { return syncDirectory(dir); }

namespace {

// CARBON-ASSET-CPP-1: captures ERROR_NOT_SAME_DEVICE directly before RAII destructors
// (~vector / ~Win) can clobber GetLastError(), and preserves PlaceResult::SyncFailed.
PlaceResult replaceFileDurableImpl(const fs::path& from, const fs::path& to, bool* outCrossDevice) {
    if (outCrossDevice != nullptr) *outCrossDevice = false;
    const std::wstring fromWin = winApiPath(from);
    const std::wstring toWin = winApiPath(to);
    bool moved = false;
    {
        const Win file = openFile(from, DELETE | SYNCHRONIZE, OPEN_EXISTING);
        if (!file.valid()) {
            const DWORD openErr = GetLastError();
            return (openErr == ERROR_FILE_NOT_FOUND || openErr == ERROR_PATH_NOT_FOUND)
                ? PlaceResult::Missing
                : PlaceResult::Failed;
        }
        const std::size_t nameBytes = toWin.size() * sizeof(wchar_t);
        std::vector<std::byte> buffer(offsetof(RenameInformation, fileName) + nameBytes + sizeof(wchar_t));
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the layout of the buffer
        auto* info = reinterpret_cast<RenameInformation*>(buffer.data());
        info->flags = kRenameReplaceIfExists | kRenamePosixSemantics;
        info->rootDirectory = nullptr;
        info->fileNameLength = static_cast<DWORD>(nameBytes);
        std::memcpy(info->fileName, toWin.data(), nameBytes);
        if (SetFileInformationByHandle(file.get(), static_cast<FILE_INFO_BY_HANDLE_CLASS>(kFileRenameInfoEx), info,
                                       static_cast<DWORD>(buffer.size())) != 0) {
            moved = true;
        } else {
            const DWORD err = GetLastError();
            if (err == ERROR_NOT_SAME_DEVICE && outCrossDevice != nullptr) {
                *outCrossDevice = true;
            }
            if (err != ERROR_INVALID_PARAMETER && err != ERROR_INVALID_FUNCTION && err != ERROR_NOT_SUPPORTED) {
                return PlaceResult::Failed;
            }
        }
    }
    if (!moved) {
        if (MoveFileExW(fromWin.c_str(), toWin.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) == 0) {
            const DWORD err = GetLastError();
            if (err == ERROR_NOT_SAME_DEVICE && outCrossDevice != nullptr) {
                *outCrossDevice = true;
            }
            return PlaceResult::Failed;
        }
    }
    const fs::path toParent = to.parent_path();
    const fs::path fromParent = from.parent_path();
    if (!syncDirectory(toParent)) return PlaceResult::SyncFailed;
    if (fromParent != toParent && !syncDirectory(fromParent)) return PlaceResult::SyncFailed;
    return PlaceResult::Done;
}

} // namespace

bool writeFileDurable(const fs::path& path, std::string_view data) {
    fs::path temp = path;
    temp += "." + transport::randomHex32() + ".tmp";
    {
        const Win file = openFile(temp, GENERIC_WRITE, CREATE_NEW,
                                  FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH | FILE_FLAG_OPEN_REPARSE_POINT);
        if (!file.valid()) return false;
        if (!writeAll(file.get(), data.data(), data.size()) || FlushFileBuffers(file.get()) == 0) {
            removeFile(temp);
            return false;
        }
    }
    if (!replaceFile(temp, path)) {
        removeFile(temp);
        return false;
    }
    return syncDirectory(path.parent_path());
}

PlaceResult copyFileDurableChecked(const fs::path& from, const fs::path& to) {
    fs::path temp = to;
    temp += "." + transport::randomHex32() + ".tmp";
    {
        const Win file = openFile(temp, GENERIC_WRITE, CREATE_NEW,
                                  FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH | FILE_FLAG_OPEN_REPARSE_POINT);
        if (!file.valid()) return PlaceResult::Failed;
        if (!copyInto(from, file.get())) {
            removeFile(temp);
            return PlaceResult::Failed;
        }
    }
    // CARBON-ASSET-CPP-1: call replaceFileDurableImpl directly so post-rename SyncFailed is
    // preserved (never collapsed into Failed) and temp is only unlinked on pre-rename failure.
    const PlaceResult res = replaceFileDurableImpl(temp, to, nullptr);
    if (res != PlaceResult::Done && res != PlaceResult::SyncFailed) {
        removeFile(temp);
    }
    return res;
}

bool copyFileDurable(const fs::path& from, const fs::path& to) {
    return copyFileDurableChecked(from, to) == PlaceResult::Done;
}

PlaceResult moveFileNoOverwrite(const fs::path& from, const fs::path& to) {
    // MoveFileExW without MOVEFILE_REPLACE_EXISTING fails atomically when `to` exists
    // and without MOVEFILE_COPY_ALLOWED stays atomic on the same volume.
    const std::wstring fromWin = winApiPath(from);
    const std::wstring toWin = winApiPath(to);
    if (MoveFileExW(fromWin.c_str(), toWin.c_str(), 0) != 0) {
        const fs::path toParent = to.parent_path();
        const fs::path fromParent = from.parent_path();
        if (!syncDirectory(toParent)) return PlaceResult::SyncFailed;
        if (fromParent != toParent && !syncDirectory(fromParent)) return PlaceResult::SyncFailed;
        return PlaceResult::Done;
    }
    const DWORD err = GetLastError();
    if (err == ERROR_ALREADY_EXISTS || err == ERROR_FILE_EXISTS) return PlaceResult::Exists;
    if (err == ERROR_FILE_NOT_FOUND) return PlaceResult::Missing;
    if (err == ERROR_PATH_NOT_FOUND) {
        const DWORD attr = GetFileAttributesW(fromWin.c_str());
        if (attr == INVALID_FILE_ATTRIBUTES) {
            const DWORD attrErr = GetLastError();
            if (attrErr == ERROR_FILE_NOT_FOUND || attrErr == ERROR_PATH_NOT_FOUND) return PlaceResult::Missing;
        }
        return PlaceResult::Failed;
    }
    return PlaceResult::Failed;
}

StageCopyResult stageFileCopyToPathDurable(const fs::path& from, const fs::path& stagePath,
                                           const std::function<bool(const FileFacts&)>& onCreated) {
    StageCopyResult result;
    {
        const Win out = openFile(stagePath, GENERIC_WRITE | FILE_READ_ATTRIBUTES, CREATE_NEW,
                                 FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH | FILE_FLAG_OPEN_REPARSE_POINT);
        if (!out.valid()) {
            const DWORD err = GetLastError();
            result.status = (err == ERROR_FILE_EXISTS || err == ERROR_ALREADY_EXISTS)
                ? StageCopyStatus::Exists
                : StageCopyStatus::Failed;
            return result;
        }

        BY_HANDLE_FILE_INFORMATION info{};
        if (GetFileInformationByHandle(out.get(), &info) == 0 ||
            (info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0) {
            removeFile(stagePath);
            return result;
        }
        FileFacts createdFacts;
        createdFacts.device = info.dwVolumeSerialNumber;
        createdFacts.inode = (static_cast<std::uint64_t>(info.nFileIndexHigh) << 32U) | info.nFileIndexLow;
        createdFacts.regular = true;

        auto removeIfOwned = [&]() {
            const auto cur = factsOf(stagePath);
            if (cur && cur->regular && cur->device == createdFacts.device && cur->inode == createdFacts.inode) {
                removeFile(stagePath);
            }
        };

        // W3P5-1: persist (device, inode) ownership immediately upon exclusive creation BEFORE copying bytes.
        if (onCreated && !onCreated(createdFacts)) {
            removeIfOwned();
            return result;
        }

        // W3P5-2: hash the exact bytes read from `from` and written into `stagePath`.
        std::string content;
        bool written = true;
        const bool readOk = readChunks(from, [&](const char* data, std::size_t size) {
            if (!written) return;
            if (!writeAll(out.get(), data, size)) {
                written = false;
                return;
            }
            content.append(data, size);
        });
        if (!readOk || !written || FlushFileBuffers(out.get()) == 0) {
            removeIfOwned();
            return result;
        }
        createdFacts.size = static_cast<std::uint64_t>(content.size());
        result.status = StageCopyStatus::Done;
        result.facts = createdFacts;
        result.sha256 = wire::sha256Hex(content);
    }
    return result;
}

bool stageFileCopyDurable(const fs::path& from, const fs::path& nearTo,
                          fs::path& outTempPath, FileFacts& outTempFacts) {
    fs::path temp = nearTo;
    temp += "." + transport::randomHex32() + ".tmp";
    const StageCopyResult res = stageFileCopyToPathDurable(from, temp);
    if (res.status != StageCopyStatus::Done) return false;
    outTempPath = std::move(temp);
    outTempFacts = res.facts;
    return true;
}

PlaceResult copyFileDurableNoOverwrite(const fs::path& from, const fs::path& to) {
    fs::path temp;
    FileFacts facts;
    if (!stageFileCopyDurable(from, to, temp, facts)) return PlaceResult::Failed;
    const PlaceResult placed = moveFileNoOverwrite(temp, to);
    if (placed != PlaceResult::Done && placed != PlaceResult::SyncFailed) {
        removeFile(temp);
    }
    return placed;
}

namespace {

std::optional<std::wstring> finalPathOfHandle(HANDLE handle) {
    const DWORD needed = GetFinalPathNameByHandleW(handle, nullptr, 0, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    if (needed == 0) return std::nullopt;
    std::wstring buf(static_cast<std::size_t>(needed), L'\0');
    const DWORD written = GetFinalPathNameByHandleW(handle, buf.data(), needed, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    if (written == 0 || written >= needed) return std::nullopt;
    buf.resize(static_cast<std::size_t>(written));
    return buf;
}

std::wstring stripWinExtendedPrefix(std::wstring path) {
    for (wchar_t& ch : path) {
        if (ch == L'/') ch = L'\\';
    }
    // F2 / N15: strip Windows extended-length prefixes (\\?\ and \\?\UNC\) so
    // GetFinalPathNameByHandleW paths and fs::canonical paths normalize identically.
    if (path.size() >= 8 && path.compare(0, 4, L"\\\\?\\") == 0 &&
        (path[4] == L'U' || path[4] == L'u') &&
        (path[5] == L'N' || path[5] == L'n') &&
        (path[6] == L'C' || path[6] == L'c') &&
        path[7] == L'\\') {
        path = L"\\\\" + path.substr(8);
    } else if (path.size() >= 4 && path.compare(0, 4, L"\\\\?\\") == 0) {
        path.erase(0, 4);
    }
    while (path.size() > 1 && path.back() == L'\\') path.pop_back();
    return path;
}

std::wstring foldWinPath(std::wstring path) {
    path = stripWinExtendedPrefix(std::move(path));
    if (path.empty()) return path;
    // N15: use Windows ordinal uppercase mapping (matching NTFS $UpCase) for Unicode paths.
    const int needed = LCMapStringEx(LOCALE_NAME_INVARIANT, LCMAP_UPPERCASE, path.data(),
                                     static_cast<int>(path.size()), nullptr, 0, nullptr, nullptr, 0);
    if (needed > 0) {
        std::wstring mapped(static_cast<std::size_t>(needed), L'\0');
        const int written = LCMapStringEx(LOCALE_NAME_INVARIANT, LCMAP_UPPERCASE, path.data(),
                                          static_cast<int>(path.size()), mapped.data(), needed, nullptr, nullptr, 0);
        if (written > 0) {
            mapped.resize(static_cast<std::size_t>(written));
            return mapped;
        }
    }
    for (wchar_t& ch : path) {
        if (ch >= L'a' && ch <= L'z') ch = static_cast<wchar_t>(ch - L'a' + L'A');
    }
    return path;
}

std::wstring foldWinPathLower(std::wstring path) {
    path = stripWinExtendedPrefix(std::move(path));
    if (path.empty()) return path;
    const int needed = LCMapStringEx(LOCALE_NAME_INVARIANT, LCMAP_LOWERCASE, path.data(),
                                     static_cast<int>(path.size()), nullptr, 0, nullptr, nullptr, 0);
    if (needed > 0) {
        std::wstring mapped(static_cast<std::size_t>(needed), L'\0');
        const int written = LCMapStringEx(LOCALE_NAME_INVARIANT, LCMAP_LOWERCASE, path.data(),
                                          static_cast<int>(path.size()), mapped.data(), needed, nullptr, nullptr, 0);
        if (written > 0) {
            mapped.resize(static_cast<std::size_t>(written));
            return mapped;
        }
    }
    for (wchar_t& ch : path) {
        if (ch >= L'A' && ch <= L'Z') ch = static_cast<wchar_t>(ch - L'A' + L'a');
    }
    return path;
}

DirIdentity identityFromWinInfo(const BY_HANDLE_FILE_INFORMATION& info) noexcept {
    const std::uint64_t inode = (static_cast<std::uint64_t>(info.nFileIndexHigh) << 32U) | info.nFileIndexLow;
    return DirIdentity{static_cast<std::uint64_t>(info.dwVolumeSerialNumber), inode, true};
}

} // namespace

DirIdentity dirIdentityOf(const fs::path& dir) noexcept {
    if (!dir.is_absolute()) return {};
    const Win h = openFile(dir, FILE_READ_ATTRIBUTES, OPEN_EXISTING,
                           FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
    BY_HANDLE_FILE_INFORMATION info{};
    if (!h.valid() || GetFileInformationByHandle(h.get(), &info) == 0) return {};
    if ((info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0 ||
        (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) {
        return {};
    }
    return identityFromWinInfo(info);
}

ConfinedRoot::ConfinedRoot(std::intptr_t handle, fs::path canonicalPath, std::string kernelPath) noexcept
    : m_handle(handle), m_path(std::move(canonicalPath)), m_kernelPath(std::move(kernelPath)) {}

ConfinedRoot::ConfinedRoot(ConfinedRoot&& other) noexcept
    : m_handle(std::exchange(other.m_handle, -1)),
      m_path(std::move(other.m_path)),
      m_kernelPath(std::move(other.m_kernelPath)) {}

ConfinedRoot& ConfinedRoot::operator=(ConfinedRoot&& other) noexcept {
    if (this != &other) {
        reset();
        m_handle = std::exchange(other.m_handle, -1);
        m_path = std::move(other.m_path);
        m_kernelPath = std::move(other.m_kernelPath);
    }
    return *this;
}

ConfinedRoot::~ConfinedRoot() { reset(); }

bool ConfinedRoot::valid() const noexcept { return m_handle != -1 && m_handle != 0; }

void ConfinedRoot::reset() noexcept {
    if (valid()) {
        (void)CloseHandle(reinterpret_cast<HANDLE>(m_handle));
        m_handle = -1;
    }
}

std::optional<ConfinedRoot> ConfinedRoot::openAuthorized(const fs::path& directory,
                                                         const std::vector<AuthorizedRoot>& authorizedRoots,
                                                         DirIdentity expectedDirIdentity) {
    if (!directory.is_absolute() || authorizedRoots.empty()) return std::nullopt;
    // N3: open without FILE_SHARE_DELETE and with FILE_FLAG_OPEN_REPARSE_POINT so the root
    // cannot be a reparse point and cannot be renamed/swapped while this handle is held.
    const std::wstring dirWin = winApiPath(directory);
    HANDLE rawDir = CreateFileW(dirWin.c_str(), FILE_READ_ATTRIBUTES,
                                FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
                                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    Win dirHandle(rawDir);
    BY_HANDLE_FILE_INFORMATION dirInfo{};
    if (!dirHandle.valid() || GetFileInformationByHandle(dirHandle.get(), &dirInfo) == 0) return std::nullopt;
    if ((dirInfo.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0 ||
        (dirInfo.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) {
        return std::nullopt;
    }
    const DirIdentity openedId = identityFromWinInfo(dirInfo);
    if (expectedDirIdentity.valid && openedId != expectedDirIdentity) return std::nullopt;

    const auto dirFinal = finalPathOfHandle(dirHandle.get());
    if (!dirFinal) return std::nullopt;
    const std::wstring foldedDir = foldWinPath(*dirFinal);

    for (const AuthorizedRoot& authRoot : authorizedRoots) {
        if (!authRoot.path.is_absolute()) continue;
        const Win rootHandle = openFile(authRoot.path, FILE_READ_ATTRIBUTES, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS);
        BY_HANDLE_FILE_INFORMATION rootInfo{};
        if (!rootHandle.valid() || GetFileInformationByHandle(rootHandle.get(), &rootInfo) == 0) continue;
        const DirIdentity rootId = identityFromWinInfo(rootInfo);
        // N3: refuse any root whose live directory identity diverged from its pinned adoption identity.
        if (authRoot.pinnedIdentity.valid && rootId != authRoot.pinnedIdentity) continue;

        bool inside = (openedId == rootId);
        if (!inside) {
            if (const auto rootFinal = finalPathOfHandle(rootHandle.get())) {
                const std::wstring foldedRoot = foldWinPath(*rootFinal);
                if (foldedDir.size() > foldedRoot.size() + 1 &&
                    foldedDir.compare(0, foldedRoot.size(), foldedRoot) == 0 &&
                    foldedDir[foldedRoot.size()] == L'\\') {
                    inside = true;
                }
            }
        }
        if (inside) {
            HANDLE owned = dirHandle.release();
            fs::path canon(*dirFinal);
            return ConfinedRoot(reinterpret_cast<std::intptr_t>(owned), canon, wire::pathUtf8(canon));
        }
    }
    return std::nullopt;
}

std::optional<std::string> copyConfinedFileDurable(const ConfinedRoot& root, const fs::path& relative, const fs::path& dest) {
    if (!root.valid() || relative.empty() || relative.is_absolute()) return std::nullopt;
    fs::path expectedRel;
    for (const auto& part : relative) {
        const std::string name = wire::pathUtf8(part);
        if (name.empty() || name == "." || name == "..") return std::nullopt;
        expectedRel /= part;
    }
    if (expectedRel.empty()) return std::nullopt;

    // N3: read canonical path directly from the ALREADY-OPENED & verified root handle (zero root reopen).
    const auto rootFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(root.nativeHandle()));
    if (!rootFinal) return std::nullopt;

    const fs::path fullPath = fs::path(*rootFinal) / expectedRel;
    const Win in = openFile(fullPath, GENERIC_READ, OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN);
    BY_HANDLE_FILE_INFORMATION info{};
    if (!in.valid() || GetFileInformationByHandle(in.get(), &info) == 0) return std::nullopt;
    if ((info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0) {
        return std::nullopt;
    }
    const auto fileFinal = finalPathOfHandle(in.get());
    if (!fileFinal) return std::nullopt;

    const std::wstring foldedRoot = foldWinPath(*rootFinal);
    const std::wstring foldedFile = foldWinPath(*fileFinal);
    const std::wstring expectedFinal = foldWinPath(*rootFinal + L"\\" + expectedRel.native());
    if (foldedFile != expectedFinal || foldedFile.size() <= foldedRoot.size() + 1 ||
        foldedFile.compare(0, foldedRoot.size(), foldedRoot) != 0 ||
        foldedFile[foldedRoot.size()] != L'\\') {
        return std::nullopt;
    }

    fs::path temp = dest;
    temp += "." + transport::randomHex32() + ".tmp";
    std::string content;
    const std::uint64_t size = (static_cast<std::uint64_t>(info.nFileSizeHigh) << 32U) | info.nFileSizeLow;
    if (size < (64ULL << 20U)) content.reserve(static_cast<std::size_t>(size));
    {
        const Win out = openFile(temp, GENERIC_WRITE, CREATE_NEW,
                                 FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH | FILE_FLAG_OPEN_REPARSE_POINT);
        if (!out.valid()) return std::nullopt;
        std::vector<char> buffer(1U << 16U);
        while (true) {
            DWORD n = 0;
            if (ReadFile(in.get(), buffer.data(), static_cast<DWORD>(buffer.size()), &n, nullptr) == 0) {
                removeFile(temp);
                return std::nullopt;
            }
            if (n == 0) break;
            if (!writeAll(out.get(), buffer.data(), n)) {
                removeFile(temp);
                return std::nullopt;
            }
            content.append(buffer.data(), n);
        }
        if (FlushFileBuffers(out.get()) == 0) {
            removeFile(temp);
            return std::nullopt;
        }
    }
    if (!replaceFile(temp, dest)) {
        removeFile(temp);
        return std::nullopt;
    }
    if (!syncDirectory(dest.parent_path())) return std::nullopt;
    return wire::sha256Hex(content);
}

std::string foldPathCaseInsensitive(std::string_view utf8) {
    const fs::path p = wire::pathFromUtf8(utf8);
    return wire::pathUtf8(fs::path(foldWinPath(p.native())));
}

std::string foldPathLowercase(std::string_view utf8) {
    const fs::path p = wire::pathFromUtf8(utf8);
    return wire::pathUtf8(fs::path(foldWinPathLower(p.native())));
}

bool isLinuxCasefoldDir(const fs::path& /*dir*/) noexcept { return false; }

FileHashResult sha256FileChecked(const fs::path& path) {
    WIN32_FILE_ATTRIBUTE_DATA attr{};
    const std::wstring wpath = winApiPath(path);
    if (GetFileAttributesExW(wpath.c_str(), GetFileExInfoStandard, &attr) == 0) {
        const DWORD err = GetLastError();
        if (err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND) return {HashStatus::Absent, {}};
        return {HashStatus::IoError, {}};
    }
    if ((attr.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0) {
        return {HashStatus::IoError, {}};
    }
    const Win file = openFile(path, GENERIC_READ, OPEN_EXISTING,
                              FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN);
    if (!file.valid()) {
        const DWORD err = GetLastError();
        if (err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND) return {HashStatus::Absent, {}};
        return {HashStatus::IoError, {}};
    }
    std::string content;
    const std::uint64_t size = (static_cast<std::uint64_t>(attr.nFileSizeHigh) << 32U) | attr.nFileSizeLow;
    if (size < (64ULL << 20U)) content.reserve(static_cast<std::size_t>(size));
    std::vector<char> buffer(1U << 16U);
    while (true) {
        DWORD n = 0;
        if (ReadFile(file.get(), buffer.data(), static_cast<DWORD>(buffer.size()), &n, nullptr) == 0) {
            return {HashStatus::IoError, {}};
        }
        if (n == 0) break;
        content.append(buffer.data(), n);
    }
    return {HashStatus::Ok, wire::sha256Hex(content)};
}

std::optional<std::string> sha256File(const fs::path& path) {
    auto res = sha256FileChecked(path);
    if (res.status != HashStatus::Ok) return std::nullopt;
    return std::move(res.hash);
}

Renamed renameExclusive(const fs::path& from, const fs::path& to) {
    // MoveFileExW without MOVEFILE_REPLACE_EXISTING never replaces `to`, and
    // without MOVEFILE_COPY_ALLOWED it never copies to another volume.
    const std::wstring fromWin = winApiPath(from);
    const std::wstring toWin = winApiPath(to);
    if (MoveFileExW(fromWin.c_str(), toWin.c_str(), MOVEFILE_WRITE_THROUGH) != 0) return Renamed::Done;
    const DWORD err = GetLastError();
    if (err == ERROR_ALREADY_EXISTS || err == ERROR_FILE_EXISTS) return Renamed::Exists;
    if (err == ERROR_NOT_SAME_DEVICE || err == ERROR_NOT_SUPPORTED || err == ERROR_INVALID_FUNCTION) return Renamed::Refused;
    return Renamed::Failed;
}

PlaceResult replaceFileDurable(const fs::path& from, const fs::path& to) {
    return replaceFileDurableImpl(from, to, nullptr);
}

bool replaceFile(const fs::path& from, const fs::path& to) {
    return replaceFileDurable(from, to) == PlaceResult::Done;
}

void removeFile(const fs::path& path) noexcept {
    try {
        const std::wstring wpath = winApiPath(path);
        (void)DeleteFileW(wpath.c_str());
    } catch (...) {
    }
}

bool unlinkFile(const fs::path& path) noexcept {
    try {
        const std::wstring wpath = winApiPath(path);
        if (DeleteFileW(wpath.c_str()) != 0) return true;
        const DWORD err = GetLastError();
        return err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND;
    } catch (...) {
        return false;
    }
}

DisposeResult disposeRegularFileIfHashMatches(const fs::path& path, std::string_view expectedHash) {
    // W3P6-2: open without FILE_SHARE_WRITE/FILE_SHARE_DELETE so any active writer fails cleanly
    // with ERROR_SHARING_VIOLATION (Busy), hash from the locked handle, and delete on that handle.
    {
        const std::wstring wpath = winApiPath(path);
        const Win file(CreateFileW(wpath.c_str(), GENERIC_READ | DELETE, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                                   FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN, nullptr));
        if (!file.valid()) {
            const DWORD err = GetLastError();
            if (err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND) return DisposeResult::Clean;
            if (err == ERROR_SHARING_VIOLATION || err == ERROR_LOCK_VIOLATION) return DisposeResult::Busy;
            return DisposeResult::Failed;
        }
        BY_HANDLE_FILE_INFORMATION info{};
        if (GetFileInformationByHandle(file.get(), &info) == 0) return DisposeResult::Failed;
        if ((info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0) {
            return DisposeResult::Divergent;
        }
        std::string content;
        const std::uint64_t size = (static_cast<std::uint64_t>(info.nFileSizeHigh) << 32U) | info.nFileSizeLow;
        if (size < (64ULL << 20U)) content.reserve(static_cast<std::size_t>(size));
        std::vector<char> buffer(1U << 16U);
        while (true) {
            DWORD n = 0;
            if (ReadFile(file.get(), buffer.data(), static_cast<DWORD>(buffer.size()), &n, nullptr) == 0) {
                return DisposeResult::Failed;
            }
            if (n == 0) break;
            content.append(buffer.data(), n);
        }
        if (wire::sha256Hex(content) != expectedHash) return DisposeResult::Divergent;
        FILE_DISPOSITION_INFO disp{};
        disp.DeleteFile = TRUE;
        if (SetFileInformationByHandle(file.get(), FileDispositionInfo, &disp, sizeof(disp)) == 0) {
            return DisposeResult::Failed;
        }
    }
    const fs::path parent = path.parent_path();
    std::error_code ec;
    if (!parent.empty() && fs::exists(fs::path(winApiPath(parent)), ec) && !syncDirectory(parent)) {
        return DisposeResult::Failed;
    }
    return DisposeResult::Clean;
}

bool hasNoSymlinkAncestor(const fs::path& folder) {
    if (!folder.is_absolute()) return false;
    const fs::path clean(stripWinExtendedPrefix(folder.native()));
    if (!clean.is_absolute()) return false;
    fs::path cur;
    bool sawNonRoot = false;
    for (const auto& part : clean) {
        if (part.empty()) continue;
        if (part == L"." || part == L"..") return false;
        cur /= part;
        if (cur == clean.root_path() || cur == clean.root_name()) continue;
        sawNonRoot = true;
        const std::wstring curWin = winApiPath(cur);
        const DWORD attrs = GetFileAttributesW(curWin.c_str());
        if (attrs == INVALID_FILE_ATTRIBUTES) return false;
        if ((attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0) return false;
    }
    return sawNonRoot;
}

bool removeChildDirNoFollow(const fs::path& folder, std::string_view childName) {
    if (childName.empty() || childName == "." || childName == ".." ||
        childName.find('/') != std::string_view::npos || childName.find('\\') != std::string_view::npos) {
        return false;
    }
    if (!hasNoSymlinkAncestor(folder)) return false;
    const fs::path target = folder / wire::pathFromUtf8(childName);
    const std::wstring targetWin = winApiPath(target);
    const DWORD attrs = GetFileAttributesW(targetWin.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) {
        const DWORD err = GetLastError();
        return err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND;
    }
    if ((attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0) return false;
    std::error_code ec;
    fs::remove_all(fs::path(targetWin), ec);
    return !ec;
}

namespace {

bool isPlainChildNameWin(std::string_view name) noexcept {
    return !name.empty() && name != "." && name != ".." &&
           name.find('/') == std::string_view::npos &&
           name.find('\\') == std::string_view::npos &&
           name.find('\0') == std::string_view::npos;
}

std::optional<std::vector<std::string>> splitSafeRelativeWin(const fs::path& relative) {
    if (relative.empty() || relative.is_absolute()) return std::nullopt;
    std::vector<std::string> parts;
    for (const auto& part : relative) {
        const std::string name = wire::pathUtf8(part);
        if (!isPlainChildNameWin(name)) return std::nullopt;
        parts.push_back(name);
    }
    if (parts.empty()) return std::nullopt;
    return parts;
}

// RAII owner for FindFirstFileW handles (rule 6).
class FindHandle {
public:
    explicit FindHandle(HANDLE h) noexcept : m_handle(h) {}
    FindHandle(const FindHandle&) = delete;
    FindHandle& operator=(const FindHandle&) = delete;
    ~FindHandle() {
        if (m_handle != INVALID_HANDLE_VALUE) (void)FindClose(m_handle);
    }
    [[nodiscard]] bool valid() const noexcept { return m_handle != INVALID_HANDLE_VALUE; }
    [[nodiscard]] HANDLE get() const noexcept { return m_handle; }

private:
    HANDLE m_handle = INVALID_HANDLE_VALUE;
};

} // namespace

PinnedDir::PinnedDir(std::intptr_t handle, fs::path path) noexcept
    : m_handle(handle), m_path(std::move(path)) {}

PinnedDir::PinnedDir(PinnedDir&& other) noexcept
    : m_handle(std::exchange(other.m_handle, -1)), m_path(std::move(other.m_path)) {}

PinnedDir& PinnedDir::operator=(PinnedDir&& other) noexcept {
    if (this != &other) {
        reset();
        m_handle = std::exchange(other.m_handle, -1);
        m_path = std::move(other.m_path);
    }
    return *this;
}

PinnedDir::~PinnedDir() { reset(); }

bool PinnedDir::valid() const noexcept { return m_handle != -1 && m_handle != 0; }

void PinnedDir::reset() noexcept {
    if (valid()) {
        (void)CloseHandle(reinterpret_cast<HANDLE>(m_handle));
        m_handle = -1;
    }
}

std::optional<PinnedDir> PinnedDir::openNoFollow(const fs::path& dir) {
    if (!hasNoSymlinkAncestor(dir)) return std::nullopt;
    const std::wstring dirWin = winApiPath(dir);
    HANDLE raw = CreateFileW(dirWin.c_str(), FILE_READ_ATTRIBUTES,
                             FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
                             FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    Win h(raw);
    BY_HANDLE_FILE_INFORMATION info{};
    if (!h.valid() || GetFileInformationByHandle(h.get(), &info) == 0) return std::nullopt;
    if ((info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0 ||
        (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) {
        return std::nullopt;
    }
    const auto finalPath = finalPathOfHandle(h.get());
    if (!finalPath) return std::nullopt;
    return PinnedDir(reinterpret_cast<std::intptr_t>(h.release()), fs::path(*finalPath));
}

std::optional<PinnedDir> PinnedDir::duplicate() const {
    if (!valid()) return std::nullopt;
    HANDLE dup = INVALID_HANDLE_VALUE;
    if (DuplicateHandle(GetCurrentProcess(), reinterpret_cast<HANDLE>(m_handle),
                        GetCurrentProcess(), &dup, 0, FALSE, DUPLICATE_SAME_ACCESS) == 0) {
        return std::nullopt;
    }
    return PinnedDir(reinterpret_cast<std::intptr_t>(dup), m_path);
}

std::optional<PinnedDir> PinnedDir::openChildDir(std::string_view name) const {
    if (!valid() || !isPlainChildNameWin(name)) return std::nullopt;
    const auto parentFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!parentFinal) return std::nullopt;
    const fs::path childPath = fs::path(*parentFinal) / wire::pathFromUtf8(name);
    const std::wstring childWin = winApiPath(childPath);
    HANDLE raw = CreateFileW(childWin.c_str(), FILE_READ_ATTRIBUTES,
                             FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
                             FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    Win h(raw);
    BY_HANDLE_FILE_INFORMATION info{};
    if (!h.valid() || GetFileInformationByHandle(h.get(), &info) == 0) return std::nullopt;
    if ((info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0 ||
        (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) {
        return std::nullopt;
    }
    const auto childFinal = finalPathOfHandle(h.get());
    if (!childFinal) return std::nullopt;
    const std::wstring expected = foldWinPath(*parentFinal + L"\\" + wire::pathFromUtf8(name).native());
    if (foldWinPath(*childFinal) != expected) return std::nullopt;
    return PinnedDir(reinterpret_cast<std::intptr_t>(h.release()), fs::path(*childFinal));
}

std::optional<PinnedDir> PinnedDir::openRelativeDir(const fs::path& relative) const {
    if (!valid()) return std::nullopt;
    if (relative.empty()) return duplicate();
    const auto parts = splitSafeRelativeWin(relative);
    if (!parts) return std::nullopt;
    std::optional<PinnedDir> current = duplicate();
    if (!current) return std::nullopt;
    for (const std::string& part : *parts) {
        current = current->openChildDir(part);
        if (!current) return std::nullopt;
    }
    return current;
}

std::optional<PinnedDir> PinnedDir::openOrCreateRelativeDir(const fs::path& relative) const {
    if (!valid()) return std::nullopt;
    if (relative.empty()) return duplicate();
    const auto parts = splitSafeRelativeWin(relative);
    if (!parts) return std::nullopt;
    std::optional<PinnedDir> current = duplicate();
    if (!current) return std::nullopt;
    for (const std::string& part : *parts) {
        auto child = current->openChildDir(part);
        if (!child) {
            const auto parentFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(current->m_handle));
            if (!parentFinal) return std::nullopt;
            const fs::path childPath = fs::path(*parentFinal) / wire::pathFromUtf8(part);
            const std::wstring childWin = winApiPath(childPath);
            if (CreateDirectoryW(childWin.c_str(), nullptr) == 0 && GetLastError() != ERROR_ALREADY_EXISTS) {
                return std::nullopt;
            }
            (void)syncDirectory(fs::path(*parentFinal));
            child = current->openChildDir(part);
            if (!child) return std::nullopt;
        }
        current = std::move(child);
    }
    return current;
}

FileFactsResult PinnedDir::statEntry(std::string_view name) const {
    if (!valid() || !isPlainChildNameWin(name)) return {FileFactsStatus::Error, {}};
    const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!dirFinal) return {FileFactsStatus::Error, {}};
    return factsOfChecked(fs::path(*dirFinal) / wire::pathFromUtf8(name));
}

bool PinnedDir::sync() const noexcept {
    if (!valid()) return false;
    try {
        const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
        return dirFinal && syncDirectory(fs::path(*dirFinal));
    } catch (...) {
        return false;
    }
}

bool PinnedDir::syncEntry(std::string_view name) const noexcept {
    if (!valid() || !isPlainChildNameWin(name)) return false;
    try {
        const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
        if (!dirFinal) return false;
        const fs::path entryPath = fs::path(*dirFinal) / wire::pathFromUtf8(name);
        const Win file = openFile(entryPath, GENERIC_WRITE, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT);
        BY_HANDLE_FILE_INFORMATION info{};
        if (!file.valid() || GetFileInformationByHandle(file.get(), &info) == 0) return false;
        if ((info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0) return false;
        return FlushFileBuffers(file.get()) != 0;
    } catch (...) {
        return false;
    }
}

Created PinnedDir::createExclusiveEntry(std::string_view name) const {
    if (!valid() || !isPlainChildNameWin(name)) return Created::Failed;
    const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!dirFinal) return Created::Failed;
    return createExclusive(fs::path(*dirFinal) / wire::pathFromUtf8(name));
}

bool PinnedDir::readRegularFileChunks(std::string_view name,
                                      const std::function<void(const char*, std::size_t)>& chunk,
                                      FileFacts* outFacts) const {
    if (!valid() || !isPlainChildNameWin(name)) return false;
    const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!dirFinal) return false;
    const fs::path filePath = fs::path(*dirFinal) / wire::pathFromUtf8(name);
    const Win in = openFile(filePath, GENERIC_READ, OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN);
    BY_HANDLE_FILE_INFORMATION info{};
    if (!in.valid() || GetFileInformationByHandle(in.get(), &info) == 0) return false;
    if ((info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0) return false;
    if (outFacts != nullptr) {
        outFacts->device = info.dwVolumeSerialNumber;
        outFacts->inode = (static_cast<std::uint64_t>(info.nFileIndexHigh) << 32U) | info.nFileIndexLow;
        outFacts->size = (static_cast<std::uint64_t>(info.nFileSizeHigh) << 32U) | info.nFileSizeLow;
        const std::uint64_t ticks =
            (static_cast<std::uint64_t>(info.ftLastWriteTime.dwHighDateTime) << 32U) | info.ftLastWriteTime.dwLowDateTime;
        outFacts->mtimeMs = static_cast<double>(ticks) / 1e4 - 11644473600000.0;
        outFacts->regular = true;
    }
    std::vector<char> buffer(1U << 16U);
    while (true) {
        DWORD n = 0;
        if (ReadFile(in.get(), buffer.data(), static_cast<DWORD>(buffer.size()), &n, nullptr) == 0) return false;
        if (n == 0) return true;
        chunk(buffer.data(), n);
    }
}

bool PinnedDir::copyIntoExistingEntry(const fs::path& source, std::string_view destName) const {
    if (!valid() || !isPlainChildNameWin(destName)) return false;
    const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!dirFinal) return false;
    const fs::path target = fs::path(*dirFinal) / wire::pathFromUtf8(destName);
    const Win out = openFile(target, GENERIC_WRITE, TRUNCATE_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT);
    BY_HANDLE_FILE_INFORMATION info{};
    if (!out.valid() || GetFileInformationByHandle(out.get(), &info) == 0) return false;
    if ((info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0) return false;
    return copyInto(source, out.get());
}

bool PinnedDir::copyRegularEntryToFile(std::string_view srcName, const PinnedDir& destDir,
                                       std::string_view destName) const {
    if (!valid() || !destDir.valid() || !isPlainChildNameWin(srcName) || !isPlainChildNameWin(destName)) return false;
    const auto dstFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(destDir.m_handle));
    if (!dstFinal) return false;
    const fs::path destPath = fs::path(*dstFinal) / wire::pathFromUtf8(destName);
    fs::path temp = destPath;
    temp += "." + transport::randomHex32() + ".tmp";
    {
        const Win out = openFile(temp, GENERIC_WRITE, CREATE_NEW,
                                 FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH | FILE_FLAG_OPEN_REPARSE_POINT);
        if (!out.valid()) return false;
        bool writeOk = true;
        const bool readOk = readRegularFileChunks(srcName, [&](const char* data, std::size_t count) {
            if (writeOk) writeOk = writeAll(out.get(), data, count);
        });
        if (!readOk || !writeOk || FlushFileBuffers(out.get()) == 0) {
            removeFile(temp);
            return false;
        }
    }
    if (!replaceFile(temp, destPath)) {
        removeFile(temp);
        return false;
    }
    return syncDirectory(fs::path(*dstFinal));
}

PlaceResult PinnedDir::copyFileExclusive(const fs::path& source, std::string_view destName,
                                         FileFacts* outFacts) const {
    if (!valid() || !isPlainChildNameWin(destName)) return PlaceResult::Failed;
    const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!dirFinal) return PlaceResult::Failed;
    const fs::path target = fs::path(*dirFinal) / wire::pathFromUtf8(destName);
    const PlaceResult res = copyFileDurableNoOverwrite(source, target);
    if ((res == PlaceResult::Done || res == PlaceResult::SyncFailed) && outFacts != nullptr) {
        if (const auto f = factsOf(target)) *outFacts = *f;
    }
    return res;
}

PlaceResult PinnedDir::copyFileReplace(const fs::path& source, std::string_view destName,
                                       FileFacts* outFacts) const {
    if (!valid() || !isPlainChildNameWin(destName)) return PlaceResult::Failed;
    const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!dirFinal) return PlaceResult::Failed;
    const fs::path target = fs::path(*dirFinal) / wire::pathFromUtf8(destName);
    const FileFactsResult existing = factsOfChecked(target);
    if (existing.status == FileFactsStatus::Ok && !existing.facts.regular) return PlaceResult::Failed;
    if (existing.status == FileFactsStatus::Error) return PlaceResult::Failed;
    const PlaceResult res = copyFileDurableChecked(source, target);
    if ((res == PlaceResult::Done || res == PlaceResult::SyncFailed) && outFacts != nullptr) {
        if (const auto f = factsOf(target)) *outFacts = *f;
    }
    return res;
}

PlaceResult PinnedDir::moveFromPinnedReplace(const PinnedDir& srcDir, std::string_view srcName,
                                             std::string_view destName, bool* outCrossDevice) const {
    if (outCrossDevice != nullptr) *outCrossDevice = false;
    if (!valid() || !srcDir.valid() || !isPlainChildNameWin(srcName) || !isPlainChildNameWin(destName)) {
        return PlaceResult::Failed;
    }
    const auto srcFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(srcDir.m_handle));
    const auto dstFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!srcFinal || !dstFinal) return PlaceResult::Failed;
    const fs::path srcPath = fs::path(*srcFinal) / wire::pathFromUtf8(srcName);
    const fs::path dstPath = fs::path(*dstFinal) / wire::pathFromUtf8(destName);
    const FileFactsResult existing = factsOfChecked(dstPath);
    if (existing.status == FileFactsStatus::Ok && !existing.facts.regular) return PlaceResult::Failed;
    if (existing.status == FileFactsStatus::Error) return PlaceResult::Failed;
    return replaceFileDurableImpl(srcPath, dstPath, outCrossDevice);
}

Renamed PinnedDir::renameFromPinnedExclusive(const PinnedDir& srcDir, std::string_view srcName,
                                             std::string_view destName, bool refuseForTest) const {
    if (refuseForTest) return Renamed::Refused;
    if (!valid() || !srcDir.valid() || !isPlainChildNameWin(srcName) || !isPlainChildNameWin(destName)) {
        return Renamed::Failed;
    }
    const auto srcFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(srcDir.m_handle));
    const auto dstFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!srcFinal || !dstFinal) return Renamed::Failed;
    return renameExclusive(fs::path(*srcFinal) / wire::pathFromUtf8(srcName),
                           fs::path(*dstFinal) / wire::pathFromUtf8(destName));
}

bool PinnedDir::renameSubdirFromPinned(const PinnedDir& srcParent, std::string_view srcName,
                                       std::string_view destName) const {
    if (!valid() || !srcParent.valid() || !isPlainChildNameWin(srcName) || !isPlainChildNameWin(destName)) return false;
    const auto srcFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(srcParent.m_handle));
    const auto dstFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!srcFinal || !dstFinal) return false;
    const fs::path srcPath = fs::path(*srcFinal) / wire::pathFromUtf8(srcName);
    const fs::path dstPath = fs::path(*dstFinal) / wire::pathFromUtf8(destName);
    const DWORD attrs = GetFileAttributesW(winApiPath(srcPath).c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES || (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0 ||
        (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0) {
        return false;
    }
    if (MoveFileExW(winApiPath(srcPath).c_str(), winApiPath(dstPath).c_str(), 0) == 0) return false;
    (void)syncDirectory(fs::path(*dstFinal));
    if (*srcFinal != *dstFinal) (void)syncDirectory(fs::path(*srcFinal));
    return true;
}

DisposeResult PinnedDir::unlinkIfIdentityMatches(std::string_view name, std::uint64_t device,
                                                 std::uint64_t inode,
                                                 std::string_view expectedSha256) const noexcept {
    if (!valid() || !isPlainChildNameWin(name)) return DisposeResult::Failed;
    try {
        const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
        if (!dirFinal) return DisposeResult::Failed;
        const fs::path target = fs::path(*dirFinal) / wire::pathFromUtf8(name);
        const FileFactsResult cur = factsOfChecked(target);
        if (cur.status == FileFactsStatus::NotFound) return DisposeResult::Clean;
        if (cur.status == FileFactsStatus::Error) return DisposeResult::Failed;
        if (!cur.facts.regular || cur.facts.device != device || cur.facts.inode != inode) {
            return DisposeResult::Divergent;
        }
        if (!expectedSha256.empty()) return disposeRegularFileIfHashMatches(target, expectedSha256);
        if (!unlinkFile(target)) return DisposeResult::Failed;
        return syncDirectory(fs::path(*dirFinal)) ? DisposeResult::Clean : DisposeResult::Failed;
    } catch (...) {
        return DisposeResult::Failed;
    }
}

std::optional<std::vector<std::string>> PinnedDir::listEntryNames() const {
    if (!valid()) return std::nullopt;
    const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!dirFinal) return std::nullopt;
    const fs::path pattern = fs::path(*dirFinal) / L"*";
    const std::wstring patternWin = winApiPath(pattern);
    WIN32_FIND_DATAW data{};
    const FindHandle fh(FindFirstFileW(patternWin.c_str(), &data));
    if (!fh.valid()) {
        const DWORD err = GetLastError();
        if (err == ERROR_FILE_NOT_FOUND) return std::vector<std::string>{};
        return std::nullopt;
    }
    std::vector<std::string> names;
    do {
        const std::wstring entryName(data.cFileName);
        if (entryName == L"." || entryName == L"..") continue;
        names.push_back(wire::pathUtf8(fs::path(entryName)));
    } while (FindNextFileW(fh.get(), &data) != 0);
    if (GetLastError() != ERROR_NO_MORE_FILES) return std::nullopt;
    return names;
}

std::optional<std::string> PinnedDir::readRegularFile(std::string_view name, std::size_t maxBytes) const {
    if (!valid() || !isPlainChildNameWin(name)) return std::nullopt;
    const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
    if (!dirFinal) return std::nullopt;
    const fs::path filePath = fs::path(*dirFinal) / wire::pathFromUtf8(name);
    const Win in = openFile(filePath, GENERIC_READ, OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN);
    BY_HANDLE_FILE_INFORMATION info{};
    if (!in.valid() || GetFileInformationByHandle(in.get(), &info) == 0) return std::nullopt;
    if ((info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0) {
        return std::nullopt;
    }
    std::string content;
    const std::uint64_t size = (static_cast<std::uint64_t>(info.nFileSizeHigh) << 32U) | info.nFileSizeLow;
    if (size > maxBytes) return std::nullopt;
    if (size < (64ULL << 20U)) content.reserve(static_cast<std::size_t>(size));
    std::vector<char> buffer(1U << 16U);
    while (true) {
        DWORD n = 0;
        if (ReadFile(in.get(), buffer.data(), static_cast<DWORD>(buffer.size()), &n, nullptr) == 0) {
            return std::nullopt;
        }
        if (n == 0) break;
        if (n > maxBytes - content.size()) return std::nullopt;
        content.append(buffer.data(), n);
    }
    return content;
}

bool PinnedDir::unlinkEntry(std::string_view name) const noexcept {
    if (!valid() || !isPlainChildNameWin(name)) return false;
    try {
        const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
        if (!dirFinal) return false;
        const fs::path target = fs::path(*dirFinal) / wire::pathFromUtf8(name);
        const std::wstring targetWin = winApiPath(target);
        const DWORD attrs = GetFileAttributesW(targetWin.c_str());
        if (attrs == INVALID_FILE_ATTRIBUTES) {
            const DWORD err = GetLastError();
            return err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND;
        }
        if ((attrs & FILE_ATTRIBUTE_DIRECTORY) != 0) return false;
        return unlinkFile(target);
    } catch (...) {
        return false;
    }
}

bool PinnedDir::removeEmptyChildDir(std::string_view name) const noexcept {
    if (!valid() || !isPlainChildNameWin(name)) return false;
    try {
        const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(m_handle));
        if (!dirFinal) return false;
        const fs::path target = fs::path(*dirFinal) / wire::pathFromUtf8(name);
        const std::wstring targetWin = winApiPath(target);
        const DWORD attrs = GetFileAttributesW(targetWin.c_str());
        if (attrs == INVALID_FILE_ATTRIBUTES) {
            const DWORD err = GetLastError();
            return err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND;
        }
        if ((attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0) return false;
        if (RemoveDirectoryW(targetWin.c_str()) != 0) {
            (void)syncDirectory(fs::path(*dirFinal));
            return true;
        }
        const DWORD err = GetLastError();
        return err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND;
    } catch (...) {
        return false;
    }
}

bool PinnedDir::unlinkRelativeNoFollow(const fs::path& relative) const {
    if (!valid()) return false;
    const auto parts = splitSafeRelativeWin(relative);
    if (!parts) return false;
    const PinnedDir* cur = this;
    std::optional<PinnedDir> owned;
    for (std::size_t i = 0; i + 1 < parts->size(); ++i) {
        auto next = cur->openChildDir((*parts)[i]);
        if (!next) return false;
        owned = std::move(next);
        cur = &(*owned);
    }
    return cur->unlinkEntry(parts->back());
}

bool PinnedDir::writeRelativeDurable(const fs::path& relative, std::string_view data) const {
    if (!valid()) return false;
    const auto parts = splitSafeRelativeWin(relative);
    if (!parts) return false;
    const PinnedDir* cur = this;
    std::optional<PinnedDir> owned;
    for (std::size_t i = 0; i + 1 < parts->size(); ++i) {
        auto next = cur->openChildDir((*parts)[i]);
        if (!next) return false;
        owned = std::move(next);
        cur = &(*owned);
    }
    const auto dirFinal = finalPathOfHandle(reinterpret_cast<HANDLE>(cur->m_handle));
    if (!dirFinal) return false;
    const fs::path target = fs::path(*dirFinal) / wire::pathFromUtf8(parts->back());
    return writeFileDurable(target, data);
}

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
