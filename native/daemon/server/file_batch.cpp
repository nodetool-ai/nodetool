#include "file_batch.h"

#include "gap_files.h"
#include "save_sql.h"
#include "store_common.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <set>
#include <sstream>
#include <system_error>
#include <utility>

#if defined(_WIN32)
#include <process.h>
#else
#include <unistd.h>
#endif

namespace nodetool::daemon::server::filebatch {

void Hooks::setCrashPoint(std::string point) {
    std::lock_guard lock(mutex);
    crashPoint = std::move(point);
}

std::string Hooks::crashPointCopy() {
    std::lock_guard lock(mutex);
    return crashPoint;
}

void Hooks::setFailOp(std::string op) {
    std::lock_guard lock(mutex);
    failOp = std::move(op);
}

std::string Hooks::failOpCopy() {
    std::lock_guard lock(mutex);
    return failOp;
}

bool Hooks::consumeFailOp(std::string_view expected) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    std::lock_guard lock(mutex);
    if (failOp == expected) {
        failOp.clear();
        return true;
    }
    return false;
#else
    (void)expected;
    return false;
#endif
}

void Hooks::clearTrace() {
    std::lock_guard lock(mutex);
    lastTrace.clear();
}

void Hooks::recordTrace(std::string step) {
    std::lock_guard lock(mutex);
    lastTrace.push_back(std::move(step));
}

std::vector<std::string> Hooks::traceCopy() {
    std::lock_guard lock(mutex);
    return lastTrace;
}

void Hooks::setOnWarn(std::function<void(std::string)> fn) {
    std::lock_guard lock(mutex);
    onWarn = std::move(fn);
}

void Hooks::recordConflict(std::string conflict) {
    std::function<void(std::string)> warnSink;
    std::string copy = conflict;
    {
        std::lock_guard lock(mutex);
        conflicts.push_back(std::move(conflict));
        warnSink = onWarn;
    }
    if (warnSink) {
        warnSink(std::move(copy));
    }
}

std::vector<std::string> Hooks::conflictsCopy() {
    std::lock_guard lock(mutex);
    return conflicts;
}

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
void Hooks::setOnApplyStep(std::function<void(std::string_view, const std::filesystem::path&)> fn) {
    std::lock_guard lock(mutex);
    onApplyStep = std::move(fn);
}

void Hooks::fireOnApplyStep(std::string_view event, const std::filesystem::path& path) {
    std::function<void(std::string_view, const std::filesystem::path&)> fn;
    {
        std::lock_guard lock(mutex);
        fn = onApplyStep;
    }
    if (fn) fn(event, path);
}
#endif

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
namespace {

struct TraceFile {
    sqlite3_file base;
    Hooks* hooks;
    bool isWal;
};

constexpr std::size_t kTraceInnerOffset =
    (sizeof(TraceFile) + alignof(std::max_align_t) - 1U) & ~(alignof(std::max_align_t) - 1U);

sqlite3_file* innerFile(sqlite3_file* f) noexcept {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): SQLite VFS subclassing layout
    return reinterpret_cast<sqlite3_file*>(reinterpret_cast<unsigned char*>(f) + kTraceInnerOffset);
}

TraceFile* traceFile(sqlite3_file* f) noexcept {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): SQLite VFS subclassing layout
    return reinterpret_cast<TraceFile*>(f);
}

int tfClose(sqlite3_file* f) {
    sqlite3_file* inner = innerFile(f);
    return (inner->pMethods != nullptr) ? inner->pMethods->xClose(inner) : SQLITE_OK;
}
int tfRead(sqlite3_file* f, void* buf, int amt, sqlite3_int64 off) { return innerFile(f)->pMethods->xRead(innerFile(f), buf, amt, off); }
int tfWrite(sqlite3_file* f, const void* buf, int amt, sqlite3_int64 off) { return innerFile(f)->pMethods->xWrite(innerFile(f), buf, amt, off); }
int tfTruncate(sqlite3_file* f, sqlite3_int64 size) { return innerFile(f)->pMethods->xTruncate(innerFile(f), size); }
int tfSync(sqlite3_file* f, int flags) {
    const int rc = innerFile(f)->pMethods->xSync(innerFile(f), flags);
    if (rc == SQLITE_OK) {
        TraceFile* tf = traceFile(f);
        if (tf->hooks != nullptr) {
            tf->hooks->recordTrace(tf->isWal ? "sqlite.vfs.sync:wal" : "sqlite.vfs.sync:db");
        }
    }
    return rc;
}
int tfFileSize(sqlite3_file* f, sqlite3_int64* out) { return innerFile(f)->pMethods->xFileSize(innerFile(f), out); }
int tfLock(sqlite3_file* f, int level) { return innerFile(f)->pMethods->xLock(innerFile(f), level); }
int tfUnlock(sqlite3_file* f, int level) { return innerFile(f)->pMethods->xUnlock(innerFile(f), level); }
int tfCheckReservedLock(sqlite3_file* f, int* out) { return innerFile(f)->pMethods->xCheckReservedLock(innerFile(f), out); }
int tfFileControl(sqlite3_file* f, int op, void* arg) { return innerFile(f)->pMethods->xFileControl(innerFile(f), op, arg); }
int tfSectorSize(sqlite3_file* f) { return innerFile(f)->pMethods->xSectorSize(innerFile(f)); }
int tfDeviceCharacteristics(sqlite3_file* f) { return innerFile(f)->pMethods->xDeviceCharacteristics(innerFile(f)); }
int tfShmMap(sqlite3_file* f, int pg, int pgsz, int extend, void volatile** pp) {
    return innerFile(f)->pMethods->xShmMap(innerFile(f), pg, pgsz, extend, pp);
}
int tfShmLock(sqlite3_file* f, int off, int n, int flags) { return innerFile(f)->pMethods->xShmLock(innerFile(f), off, n, flags); }
void tfShmBarrier(sqlite3_file* f) { innerFile(f)->pMethods->xShmBarrier(innerFile(f)); }
int tfShmUnmap(sqlite3_file* f, int deleteFlag) { return innerFile(f)->pMethods->xShmUnmap(innerFile(f), deleteFlag); }
int tfFetch(sqlite3_file* f, sqlite3_int64 off, int amt, void** pp) { return innerFile(f)->pMethods->xFetch(innerFile(f), off, amt, pp); }
int tfUnfetch(sqlite3_file* f, sqlite3_int64 off, void* p) { return innerFile(f)->pMethods->xUnfetch(innerFile(f), off, p); }

const sqlite3_io_methods kTraceIoV1 = {
    1, tfClose, tfRead, tfWrite, tfTruncate, tfSync, tfFileSize, tfLock, tfUnlock, tfCheckReservedLock,
    tfFileControl, tfSectorSize, tfDeviceCharacteristics, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr,
};
const sqlite3_io_methods kTraceIoV2 = {
    2, tfClose, tfRead, tfWrite, tfTruncate, tfSync, tfFileSize, tfLock, tfUnlock, tfCheckReservedLock,
    tfFileControl, tfSectorSize, tfDeviceCharacteristics, tfShmMap, tfShmLock, tfShmBarrier, tfShmUnmap, nullptr, nullptr,
};
const sqlite3_io_methods kTraceIoV3 = {
    3, tfClose, tfRead, tfWrite, tfTruncate, tfSync, tfFileSize, tfLock, tfUnlock, tfCheckReservedLock,
    tfFileControl, tfSectorSize, tfDeviceCharacteristics, tfShmMap, tfShmLock, tfShmBarrier, tfShmUnmap, tfFetch, tfUnfetch,
};

struct VfsContext {
    sqlite3_vfs* base = nullptr;
    Hooks* hooks = nullptr;
};

VfsContext* vfsCtx(sqlite3_vfs* vfs) noexcept { return static_cast<VfsContext*>(vfs->pAppData); }

int tvOpen(sqlite3_vfs* vfs, const char* zName, sqlite3_file* pFile, int flags, int* pOutFlags) {
    VfsContext* ctx = vfsCtx(vfs);
    TraceFile* tf = traceFile(pFile);
    tf->base.pMethods = nullptr;
    tf->hooks = ctx->hooks;
    tf->isWal = ((flags & SQLITE_OPEN_WAL) != 0) ||
                (zName != nullptr && std::string_view(zName).ends_with("-wal"));
    sqlite3_file* inner = innerFile(pFile);
    inner->pMethods = nullptr;
    const int rc = ctx->base->xOpen(ctx->base, zName, inner, flags, pOutFlags);
    if (rc == SQLITE_OK && inner->pMethods != nullptr) {
        if (inner->pMethods->iVersion >= 3 && inner->pMethods->xFetch != nullptr && inner->pMethods->xUnfetch != nullptr) {
            tf->base.pMethods = &kTraceIoV3;
        } else if (inner->pMethods->iVersion >= 2 && inner->pMethods->xShmMap != nullptr) {
            tf->base.pMethods = &kTraceIoV2;
        } else {
            tf->base.pMethods = &kTraceIoV1;
        }
    }
    return rc;
}
int tvDelete(sqlite3_vfs* vfs, const char* zName, int syncDir) { return vfsCtx(vfs)->base->xDelete(vfsCtx(vfs)->base, zName, syncDir); }
int tvAccess(sqlite3_vfs* vfs, const char* zName, int flags, int* pResOut) { return vfsCtx(vfs)->base->xAccess(vfsCtx(vfs)->base, zName, flags, pResOut); }
int tvFullPathname(sqlite3_vfs* vfs, const char* zName, int nOut, char* zOut) { return vfsCtx(vfs)->base->xFullPathname(vfsCtx(vfs)->base, zName, nOut, zOut); }
void* tvDlOpen(sqlite3_vfs* vfs, const char* zFilename) { return vfsCtx(vfs)->base->xDlOpen(vfsCtx(vfs)->base, zFilename); }
void tvDlError(sqlite3_vfs* vfs, int nByte, char* zErrMsg) { vfsCtx(vfs)->base->xDlError(vfsCtx(vfs)->base, nByte, zErrMsg); }
void (*tvDlSym(sqlite3_vfs* vfs, void* p, const char* zSymbol))(void) { return vfsCtx(vfs)->base->xDlSym(vfsCtx(vfs)->base, p, zSymbol); }
void tvDlClose(sqlite3_vfs* vfs, void* p) { vfsCtx(vfs)->base->xDlClose(vfsCtx(vfs)->base, p); }
int tvRandomness(sqlite3_vfs* vfs, int nByte, char* zOut) { return vfsCtx(vfs)->base->xRandomness(vfsCtx(vfs)->base, nByte, zOut); }
int tvSleep(sqlite3_vfs* vfs, int microseconds) { return vfsCtx(vfs)->base->xSleep(vfsCtx(vfs)->base, microseconds); }
int tvCurrentTime(sqlite3_vfs* vfs, double* p) { return vfsCtx(vfs)->base->xCurrentTime(vfsCtx(vfs)->base, p); }
int tvGetLastError(sqlite3_vfs* vfs, int n, char* buf) { return vfsCtx(vfs)->base->xGetLastError(vfsCtx(vfs)->base, n, buf); }
int tvCurrentTimeInt64(sqlite3_vfs* vfs, sqlite3_int64* p) { return vfsCtx(vfs)->base->xCurrentTimeInt64(vfsCtx(vfs)->base, p); }

} // namespace

SyncTraceVfs::SyncTraceVfs(std::string name, std::shared_ptr<Hooks> hooks)
    : m_name(std::move(name)), m_hooks(std::move(hooks)), m_base(sqlite3_vfs_find(nullptr)) {
    if (m_base == nullptr || !m_hooks) return;
    auto ctx = std::make_unique<VfsContext>(VfsContext{m_base, m_hooks.get()});
    m_vfs.iVersion = std::min(m_base->iVersion, 2);
    m_vfs.szOsFile = static_cast<int>(kTraceInnerOffset) + m_base->szOsFile;
    m_vfs.mxPathname = m_base->mxPathname;
    m_vfs.pNext = nullptr;
    m_vfs.zName = m_name.c_str();
    m_vfs.pAppData = ctx.get();
    m_vfs.xOpen = &tvOpen;
    m_vfs.xDelete = &tvDelete;
    m_vfs.xAccess = &tvAccess;
    m_vfs.xFullPathname = &tvFullPathname;
    m_vfs.xDlOpen = m_base->xDlOpen != nullptr ? &tvDlOpen : nullptr;
    m_vfs.xDlError = m_base->xDlError != nullptr ? &tvDlError : nullptr;
    m_vfs.xDlSym = m_base->xDlSym != nullptr ? &tvDlSym : nullptr;
    m_vfs.xDlClose = m_base->xDlClose != nullptr ? &tvDlClose : nullptr;
    m_vfs.xRandomness = &tvRandomness;
    m_vfs.xSleep = &tvSleep;
    m_vfs.xCurrentTime = &tvCurrentTime;
    m_vfs.xGetLastError = m_base->xGetLastError != nullptr ? &tvGetLastError : nullptr;
    m_vfs.xCurrentTimeInt64 = m_base->xCurrentTimeInt64 != nullptr ? &tvCurrentTimeInt64 : nullptr;
    if (sqlite3_vfs_register(&m_vfs, 0) == SQLITE_OK) {
        (void)ctx.release(); // Reclaimed in ~SyncTraceVfs() after sqlite3_vfs_unregister.
        m_registered = true;
    }
}

SyncTraceVfs::~SyncTraceVfs() {
    if (m_registered) {
        (void)sqlite3_vfs_unregister(&m_vfs);
        const std::unique_ptr<VfsContext> owned(static_cast<VfsContext*>(m_vfs.pAppData));
        m_vfs.pAppData = nullptr;
        m_registered = false;
    }
}
#endif

namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;
using wire::ErrorCode;
using wire::WireError;

constexpr std::string_view kCleanupPendingSuffix = ".cleanup-pending";

bool isHex32(std::string_view text) noexcept {
    return text.size() == 32 && std::all_of(text.begin(), text.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

bool isHex64(std::string_view text) noexcept {
    return text.size() == 64 && std::all_of(text.begin(), text.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

void maybeCrash(const std::shared_ptr<Hooks>& hooks, std::string_view point) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (!hooks) return;
    if (hooks->crashPointCopy() == point) ::_exit(70);
#else
    (void)hooks;
    (void)point;
#endif
}

bool isCaseInsensitiveDir(const fs::path& dir) noexcept {
#if defined(_WIN32)
    (void)dir;
    return true;
#elif defined(_PC_CASE_SENSITIVE)
    const long cs = ::pathconf(dir.c_str(), _PC_CASE_SENSITIVE);
    if (cs == 0) return true;
    if (cs == 1) return false;
    return false;
#else
    (void)dir;
    return false;
#endif
}

bool isPathSep(char ch) noexcept {
#if defined(_WIN32)
    return ch == '/' || ch == '\\';
#else
    return ch == '/';
#endif
}

std::string asciiLowerPath(std::string_view utf8) {
    std::string out(utf8);
    for (char& ch : out) {
        if (ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
    }
    return out;
}

fs::path canonicalDbPathRaw(const fs::path& database) {
    std::error_code ec;
    const fs::path absDb = fs::absolute(database, ec);
    const fs::path target = ec ? database : absDb;
    const fs::path parent = target.parent_path();
    const fs::path canonParent = (!parent.empty() && fs::exists(parent, ec)) ? fs::canonical(parent, ec) : parent;
    const fs::path base = ec ? parent : canonParent;
    return base / target.filename();
}

// F3 / P3-NEW1: case-stable canonical path identity for a database. On case-insensitive
// volumes (macOS APFS, Windows NTFS), uses OS Unicode case-folding so "Änne.db" and
// "änne.db" map to the exact same primary namespace hash.
std::string foldedDbPathKey(const fs::path& database) {
    const fs::path combined = canonicalDbPathRaw(database);
    const fs::path base = combined.parent_path();
    const std::string raw = wire::pathUtf8(combined);
    if (isCaseInsensitiveDir(base)) {
        return gapfiles::foldPathCaseInsensitive(raw);
    }
    return raw;
}

std::string foldDbPathString(std::string_view rawPath, bool caseInsensitive) {
    return caseInsensitive ? gapfiles::foldPathCaseInsensitive(rawPath) : std::string(rawPath);
}

fs::path canonicalDbPath(const fs::path& database) {
    return wire::pathFromUtf8(foldedDbPathKey(database));
}

// Returns the primary database journal hash plus all historical Windows case-variant
// namespace hashes (Pass-2 ASCII-lower, Unicode-lower, Pass-3 Unicode-upper) (P3-NEW1).
std::vector<std::string> databaseJournalHashes(const fs::path& database) {
#if defined(_WIN32)
    return historicalWindowsJournalHashes(wire::pathUtf8(canonicalDbPathRaw(database)));
#else
    return {databaseJournalHash(database)};
#endif
}

struct ConfinedPath {
    fs::path root;           // canonical authorized root
    fs::path relative;       // relative path beneath root (no "..")
    fs::path full;           // root / relative
    fs::path existingParent; // nearest existing canonical directory ancestor inside root
    std::string overlapKey;  // filesystem-aware identity key for N15 overlap detection
    gapfiles::ConfinedRoot rootHandle; // live verified handle for N3 zero-reopen confined copy
};

// Resolves `rawPath` and verifies it resides inside at least one root of
// `roots`. Handles non-existent leaf files and non-existent intermediate
// subdirectories, while rejecting symlinks and ".." path traversal.
std::optional<ConfinedPath> resolveInsideRoots(const FolderRoots::Snapshot& roots, const fs::path& rawPath) {
    if (!roots.folders || roots.folders->empty() || !rawPath.is_absolute()) return std::nullopt;
    for (const auto& part : rawPath) {
        if (part == "..") return std::nullopt;
    }

    // Walk up until we find an existing ancestor so we can canonicalize it.
    std::error_code ec;
    fs::path probe = rawPath;
    std::vector<fs::path> suffix;
    while (!probe.empty() && !fs::exists(probe, ec)) {
        const fs::path parent = probe.parent_path();
        if (parent == probe) break;
        suffix.push_back(probe.filename());
        probe = parent;
    }
    if (probe.empty() || !fs::exists(probe, ec)) return std::nullopt;

    // If the leaf itself exists, ensure it is not a symlink.
    if (suffix.empty()) {
        const auto status = fs::symlink_status(probe, ec);
        if (ec || status.type() == fs::file_type::symlink) return std::nullopt;
    }

    const fs::path canonExisting = fs::canonical(probe, ec);
    if (ec) return std::nullopt;
    const fs::path existingDir = fs::is_directory(canonExisting, ec) ? canonExisting : canonExisting.parent_path();

    fs::path resolved = canonExisting;
    for (auto it = suffix.rbegin(); it != suffix.rend(); ++it) {
        resolved /= *it;
    }

    for (const fs::path& rawRoot : *roots.folders) {
        const fs::path root = fs::canonical(rawRoot, ec);
        if (ec || !fs::is_directory(root, ec)) continue;
        const fs::path rel = resolved.lexically_relative(root);
        if (!rel.empty() && *rel.begin() != ".." && rel != ".") {
            std::string key = wire::pathUtf8(resolved);
            // N15: on case-insensitive volumes (macOS APFS, Windows NTFS), fold path identity
            // with OS Unicode normalization+case folding so Script.json / script.json and
            // Ä.script.json / ä.script.json collide in overlap detection.
            if (isCaseInsensitiveDir(existingDir)) {
                key = gapfiles::foldPathCaseInsensitive(key);
            }
            return ConfinedPath{root, rel, resolved, existingDir, std::move(key), {}};
        }
    }
    return std::nullopt;
}

std::vector<gapfiles::AuthorizedRoot> buildAuthorizedRoots(const FolderRoots::Snapshot& roots,
                                                           const StagedRegistry& registry) {
    std::vector<gapfiles::AuthorizedRoot> out;
    if (!roots.folders) return out;
    out.reserve(roots.folders->size());
    for (const fs::path& rawRoot : *roots.folders) {
        gapfiles::DirIdentity pinned;
        if (registry.rootIdentity) {
            pinned = registry.rootIdentity(rawRoot);
            // N3: when pinned roots are active, require a valid pinned identity before authorizing.
            if (!pinned.valid) continue;
        }
        out.push_back(gapfiles::AuthorizedRoot{rawRoot, pinned});
    }
    return out;
}

// Resolves a staged source (either a 32-hex handle from the staging registry or an
// absolute path inside FolderRoots) into a live verified ConfinedRoot handle + relative path
// for zero-reopen no-follow confined copying with pinned root identity verification (N3).
std::optional<ConfinedPath> resolveStagedConfined(const FolderRoots::Snapshot& roots,
                                                  const std::string& staged,
                                                  const std::string& callerUserId,
                                                  const StagedRegistry& registry,
                                                  std::string& outHandle,
                                                  fs::path& outOrigPart,
                                                  fs::path& outOrigJson) {
    if (!roots.folders || roots.folders->empty()) return std::nullopt;
    const auto authorizedRoots = buildAuthorizedRoots(roots, registry);
    if (authorizedRoots.empty()) return std::nullopt;
    if (isHex32(staged)) {
        if (registry.lookup) {
            const auto info = registry.lookup(staged);
            if (!info || !info->folderIdentity.valid) return std::nullopt;
            if (!callerUserId.empty() && !info->userId.empty() && info->userId != callerUserId) {
                return std::nullopt;
            }
            auto rootHandle = gapfiles::ConfinedRoot::openAuthorized(info->folder, authorizedRoots, info->folderIdentity);
            if (!rootHandle) return std::nullopt;
            const fs::path authFolder = rootHandle->path();
            const fs::path rel = fs::path(".nodetool") / "staging" / (staged + ".part");
            outHandle = staged;
            outOrigPart = authFolder / rel;
            outOrigJson = authFolder / ".nodetool" / "staging" / (staged + ".json");
            std::string key = wire::pathUtf8(outOrigPart);
            if (isCaseInsensitiveDir(authFolder)) key = gapfiles::foldPathCaseInsensitive(key);
            return ConfinedPath{authFolder, rel, outOrigPart, authFolder, std::move(key), std::move(*rootHandle)};
        }
        std::error_code ec;
        for (const auto& authRoot : authorizedRoots) {
            auto rootHandle = gapfiles::ConfinedRoot::openAuthorized(authRoot.path, authorizedRoots, authRoot.pinnedIdentity);
            if (!rootHandle) continue;
            const fs::path root = rootHandle->path();
            const fs::path rel = fs::path(".nodetool") / "staging" / (staged + ".part");
            const fs::path candidate = root / rel;
            if (fs::symlink_status(root / ".nodetool", ec).type() != fs::file_type::directory) continue;
            if (fs::symlink_status(root / ".nodetool" / "staging", ec).type() != fs::file_type::directory) continue;
            const auto facts = gapfiles::factsOf(candidate);
            if (facts && facts->regular) {
                outHandle = staged;
                outOrigPart = candidate;
                outOrigJson = root / ".nodetool" / "staging" / (staged + ".json");
                std::string key = wire::pathUtf8(candidate);
                if (isCaseInsensitiveDir(root)) key = gapfiles::foldPathCaseInsensitive(key);
                return ConfinedPath{root, rel, candidate, root, std::move(key), std::move(*rootHandle)};
            }
        }
        return std::nullopt;
    }
    const fs::path p = wire::pathFromUtf8(staged);
    auto checked = resolveInsideRoots(roots, p);
    if (!checked) return std::nullopt;
    auto rootHandle = gapfiles::ConfinedRoot::openAuthorized(checked->root, authorizedRoots);
    if (!rootHandle) return std::nullopt;
    const auto facts = gapfiles::factsOf(checked->full);
    if (!facts || !facts->regular) return std::nullopt;
    checked->rootHandle = std::move(*rootHandle);
    return checked;
}

std::string_view kindName(FileOp::Kind kind) noexcept {
    switch (kind) {
    case FileOp::Kind::Publish: return "publish";
    case FileOp::Kind::Move: return "move";
    case FileOp::Kind::Remove: return "remove";
    }
    return "publish";
}

std::optional<FileOp::Kind> parseKindName(std::string_view name) noexcept {
    if (name == "publish") return FileOp::Kind::Publish;
    if (name == "move") return FileOp::Kind::Move;
    if (name == "remove") return FileOp::Kind::Remove;
    return std::nullopt;
}

std::optional<WireError> checkHashExpectation(const fs::path& target,
                                              std::string_view operand,
                                              bool checkExpect,
                                              const std::optional<std::string>& expectHash,
                                              std::optional<std::string>& outActualHash) {
    // W3P3-4(a): distinguish confirmed Absent (ENOENT) from unreadable/non-regular existing paths.
    const gapfiles::FileHashResult checked = gapfiles::sha256FileChecked(target);
    if (checked.status == gapfiles::HashStatus::IoError) {
        if (checkExpect && !expectHash.has_value() && gapfiles::factsOf(target).has_value()) {
            return WireError::make(ErrorCode::FileChanged, "file exists at " + wire::pathUtf8(target),
                                   {{"path", wire::pathUtf8(target)},
                                    {"actualHash", nullptr},
                                    {"operand", std::string(operand)}});
        }
        return WireError::make(ErrorCode::Internal, "cannot inspect or read file at " + wire::pathUtf8(target));
    }
    if (checked.status == gapfiles::HashStatus::Ok) {
        outActualHash = checked.hash;
    } else {
        outActualHash = std::nullopt;
    }
    if (!checkExpect) return std::nullopt;
    if (!expectHash.has_value()) {
        if (outActualHash.has_value()) {
            return WireError::make(ErrorCode::FileChanged, "file exists at " + wire::pathUtf8(target),
                                   {{"path", wire::pathUtf8(target)},
                                    {"actualHash", *outActualHash},
                                    {"operand", std::string(operand)}});
        }
        return std::nullopt;
    }
    if (!outActualHash.has_value() || *outActualHash != *expectHash) {
        return WireError::make(ErrorCode::FileChanged, "file changed on disk at " + wire::pathUtf8(target),
                               {{"path", wire::pathUtf8(target)},
                                {"actualHash", outActualHash ? Json(*outActualHash) : Json(nullptr)},
                                {"operand", std::string(operand)}});
    }
    return std::nullopt;
}

// On Windows, prepend \\?\ (or \\?\UNC\) to absolute paths passed to std::filesystem
// and std::ifstream so deep journal/sidecar paths never fail at legacy MAX_PATH (260).
fs::path fsPath(const fs::path& path) {
#if defined(_WIN32)
    std::wstring raw = path.native();
    for (wchar_t& ch : raw) {
        if (ch == L'/') ch = L'\\';
    }
    if (raw.empty() || raw.compare(0, 4, L"\\\\?\\") == 0 || raw.compare(0, 4, L"\\\\.\\") == 0 ||
        !path.is_absolute()) {
        return path;
    }
    for (const auto& part : path) {
        if (part == L"." || part == L"..") {
            if (raw.size() < 248) return path;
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
    while (norm.size() > 3 && norm.back() == L'\\') norm.pop_back();
    if (norm.size() >= 2 && norm[0] == L'\\' && norm[1] == L'\\') {
        return fs::path(L"\\\\?\\UNC\\" + norm.substr(2));
    }
    if (norm.size() >= 3 && ((norm[0] >= L'A' && norm[0] <= L'Z') || (norm[0] >= L'a' && norm[0] <= L'z')) &&
        norm[1] == L':' && norm[2] == L'\\') {
        return fs::path(L"\\\\?\\" + norm);
    }
#endif
    return path;
}

// Reads a file completely and closes the handle before returning so callers on Windows
// can immediately unlink or remove_all the file's directory without ERROR_SHARING_VIOLATION.
bool readTextFile(const fs::path& path, std::string& out) {
    std::ifstream in(fsPath(path), std::ios::binary);
    if (!in) return false;
    std::stringstream text;
    text << in.rdbuf();
    if (in.bad()) return false;
    out = text.str();
    return true;
}

// Creates each missing directory component along `dir` and syncs every parent
// directory that gained a new entry, requiring every sync to succeed (N13).
bool createDirDurable(const fs::path& dir) {
    if (dir.empty()) return false;
    const fs::path dirFs = fsPath(dir);
    std::error_code ec;
    if (fs::is_directory(dirFs, ec)) return true;
    const fs::path parent = dir.parent_path();
    if (parent.empty() || parent == dir) return false;
    if (!createDirDurable(parent)) return false;
    const auto created = gapfiles::makeDirectory(dir);
    if (created == gapfiles::Created::Failed) return false;
    if (created == gapfiles::Created::Done) {
        return gapfiles::syncDirectory(parent);
    }
    return fs::is_directory(dirFs, ec);
}

bool ensureParentDir(const fs::path& path) {
    const fs::path parent = path.parent_path();
    if (parent.empty()) return false;
    return createDirDurable(parent);
}

bool pathIsInside(const fs::path& folder, const fs::path& path) {
    const fs::path rel = path.lexically_relative(folder);
    return !rel.empty() && *rel.begin() != ".." && rel != ".";
}

// Persists a `.cleanup-pending` marker BEFORE removing `dir` so that if
// `fs::remove_all(dir)` succeeds (or crashes mid-removal) before `syncDirectory(journalRoot)`
// completes, `pendingJournalMutations()` STILL sees the mutation and `recoverAll()` resumes
// cleanup cleanly (N2, N12, F3, F5).
[[nodiscard]] bool cleanupJournalDirChecked(const fs::path& journalRoot,
                                            const fs::path& dir,
                                            const std::optional<PendingMutationKey>& mutationKey,
                                            const std::shared_ptr<Hooks>& hooks = nullptr,
                                            const std::string& recordedDatabase = {},
                                            const std::string& recordedDbHash = {}) {
    if (hooks && hooks->consumeFailOp("cleanup")) return false;
    std::error_code ec;
    const std::string name = wire::pathUtf8(dir.filename());
    if (!isHex64(name) || dir.parent_path() != journalRoot) return false;
    const fs::path rootFs = fsPath(journalRoot);
    const fs::path dirFs = fsPath(dir);
    if (!fs::exists(rootFs, ec)) return !ec;
    const fs::path canonRoot = fs::canonical(rootFs, ec);
    if (ec || !fs::is_directory(canonRoot, ec)) return false;
    const fs::path canonParent = fs::canonical(fsPath(dir.parent_path()), ec);
    if (ec || canonParent != canonRoot) return false;
    const auto status = fs::symlink_status(dirFs, ec);
    if (!ec && status.type() == fs::file_type::symlink) return false;

    const fs::path pendingMarker = journalRoot / (name + std::string(kCleanupPendingSuffix));
    if (mutationKey.has_value()) {
        Json markerJson = {
            {"mutationKind", std::get<0>(*mutationKey)},
            {"mutationDocId", std::get<1>(*mutationKey)},
            {"mutationId", std::get<2>(*mutationKey)},
        };
        if (!recordedDatabase.empty()) markerJson["database"] = recordedDatabase;
        if (!recordedDbHash.empty()) markerJson["databaseHash"] = recordedDbHash;
        if (!gapfiles::writeFileAtomic(pendingMarker, markerJson.dump())) {
            return false;
        }
    }

    if (fs::exists(dirFs, ec)) {
        if (ec) return false;
        fs::remove_all(dirFs, ec);
        std::error_code postEc;
        const bool stillThere = fs::exists(dirFs, postEc);
        if (ec || postEc || stillThere) return false;
    } else if (ec) {
        return false;
    }

    if ((hooks && hooks->consumeFailOp("cleanup_sync")) || !gapfiles::syncDirectory(journalRoot)) {
        // N12: journal dir removal is not yet durable on disk. Keep `.cleanup-pending`
        // so later writes and pruning never delete the commit marker prematurely.
        return false;
    }

    if (mutationKey.has_value()) {
        if (!gapfiles::unlinkFile(pendingMarker) || !gapfiles::syncDirectory(journalRoot)) {
            return false;
        }
    }
    return true;
}

bool shouldCrashDuringRecovery() {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    // NOLINTNEXTLINE(concurrency-mt-unsafe): startup recovery runs single-threaded before threads start
    const char* marker = std::getenv("NODETOOL_DAEMON_CRASH_RECOVERY_MARKER");
    if (marker == nullptr || *marker == '\0') return false;
    const fs::path markerPath = wire::pathFromUtf8(marker);
    std::error_code ec;
    if (!fs::exists(markerPath, ec)) return false;
    (void)fs::remove(markerPath, ec);
    return true;
#else
    return false;
#endif
}

} // namespace

void PinnedRoots::adopt(const std::vector<fs::path>& folders) {
    // N3: retain existing pins across temporary folder unavailability so a replacement
    // directory created at the same path during a transient outage can never re-pin.
    std::lock_guard lock(m_mutex);
    for (const fs::path& f : folders) {
        const std::string key = wire::pathUtf8(f);
        if (m_entries.contains(key)) continue;
        const gapfiles::DirIdentity id = gapfiles::dirIdentityOf(f);
        if (id.valid) m_entries.emplace(key, Entry{{}, id});
    }
}

void PinnedRoots::reconcileRegistered(const std::vector<RegisteredWorkspace>& allRegistered) {
    // F4 / N3: group active workspace registration IDs by path.
    // - Paths no longer registered -> retire pin.
    // - Paths whose previously pinned registration IDs were ALL replaced by new IDs
    //   (explicit unlink + relink, even with no intervening file batch!) -> retire old pin
    //   and adopt the new directory's live DirIdentity.
    // - Paths that retain at least one previously pinned registration ID -> keep existing
    //   pin untouched even if the folder is temporarily unavailable on disk.
    std::map<std::string, std::set<std::string>> activeByPath;
    for (const auto& ws : allRegistered) {
        const std::string key = wire::pathUtf8(ws.path);
        if (!key.empty() && !ws.id.empty()) activeByPath[key].insert(ws.id);
    }
    std::lock_guard lock(m_mutex);
    for (auto it = m_entries.begin(); it != m_entries.end();) {
        const auto actIt = activeByPath.find(it->first);
        if (actIt == activeByPath.end()) {
            it = m_entries.erase(it);
            continue;
        }
        if (!it->second.workspaceIds.empty()) {
            bool anyShared = false;
            for (const std::string& oldId : it->second.workspaceIds) {
                if (actIt->second.contains(oldId)) {
                    anyShared = true;
                    break;
                }
            }
            if (!anyShared) {
                // Every prior registration id for this path was deleted & replaced!
                it = m_entries.erase(it);
                continue;
            }
        }
        it->second.workspaceIds = actIt->second;
        ++it;
    }
    for (const auto& [key, ids] : activeByPath) {
        if (m_entries.contains(key)) continue;
        const gapfiles::DirIdentity id = gapfiles::dirIdentityOf(wire::pathFromUtf8(key));
        if (id.valid) m_entries.emplace(key, Entry{ids, id});
    }
}

void PinnedRoots::retire(const fs::path& folder) {
    std::lock_guard lock(m_mutex);
    m_entries.erase(wire::pathUtf8(folder));
}

gapfiles::DirIdentity PinnedRoots::lookup(const fs::path& folder) const {
    std::lock_guard lock(m_mutex);
    if (const auto it = m_entries.find(wire::pathUtf8(folder)); it != m_entries.end()) {
        return it->second.identity;
    }
    return {};
}

std::string databaseJournalHash(const fs::path& database) {
    return wire::sha256Hex(wire::pathUtf8(canonicalDbPath(database)));
}

std::vector<std::string> historicalWindowsJournalHashes(std::string_view canonicalPathUtf8) {
    std::vector<std::string> out;
    const auto addUnique = [&](std::string hash) {
        if (std::find(out.begin(), out.end(), hash) == out.end()) out.push_back(std::move(hash));
    };
    // 1. Primary case-stable Unicode-folded hash (identical for Änne.db and änne.db, F3).
    addUnique(wire::sha256Hex(gapfiles::foldPathCaseInsensitive(canonicalPathUtf8)));
    // 2. Pass-2 exact Windows hash: ASCII-only lowercase (preserves non-ASCII UTF-8 bytes verbatim).
    addUnique(wire::sha256Hex(asciiLowerPath(canonicalPathUtf8)));
    // 3. Unicode-lowercase variant.
    addUnique(wire::sha256Hex(gapfiles::foldPathLowercase(canonicalPathUtf8)));
    return out;
}

std::string journalDirName(std::string_view mutationKind, std::string_view mutationDocId, std::string_view mutationId) {
    std::string key;
    key.reserve(mutationKind.size() + mutationDocId.size() + mutationId.size() + 32);
    key += std::to_string(mutationKind.size());
    key.push_back(':');
    key += mutationKind;
    key.push_back(':');
    key += std::to_string(mutationDocId.size());
    key.push_back(':');
    key += mutationDocId;
    key.push_back(':');
    key += mutationId;
    return wire::sha256Hex(key);
}

std::optional<std::set<PendingMutationKey>> pendingJournalMutations(const fs::path& database) {
    std::set<PendingMutationKey> pending;
    const fs::path journalParent = database.parent_path() / std::string(kJournalDirName);
    const std::vector<std::string> dbHashes = databaseJournalHashes(database);
    const std::set<std::string> dbHashSet(dbHashes.begin(), dbHashes.end());
    const bool ciDbDir = isCaseInsensitiveDir(canonicalDbPathRaw(database).parent_path());
    const std::string selfFoldedDb = foldedDbPathKey(database);

    std::error_code ec;
    const bool parentExists = fs::exists(journalParent, ec);
    if (ec) return std::nullopt;
    if (!parentExists) return pending;
    const bool parentIsDir = fs::is_directory(journalParent, ec);
    if (ec || !parentIsDir) return std::nullopt;

    const auto readOptionalString = [](const Json& doc, const char* key, std::string& out) -> bool {
        out.clear();
        const auto it = doc.find(key);
        if (it == doc.end() || it->is_null()) return true;
        if (!it->is_string()) return false;
        out = it->get<std::string>();
        return true;
    };

    const auto readMutationFile = [&](const fs::path& path, bool isOwnNamespace, bool allowLegacyEmpty) -> bool {
        std::string text;
        if (!readTextFile(path, text)) return false;
        const Json doc = Json::parse(text, nullptr, false);
        if (!doc.is_object()) return false;
        std::string recDb;
        std::string recHash;
        if (!readOptionalString(doc, "database", recDb) || !readOptionalString(doc, "databaseHash", recHash)) {
            return false;
        }
        bool match = false;
        if (!recDb.empty()) {
            match = (foldDbPathString(recDb, ciDbDir) == selfFoldedDb);
        } else if (!recHash.empty()) {
            match = dbHashSet.contains(recHash);
        } else {
            match = isOwnNamespace || allowLegacyEmpty;
        }
        if (!match) return true;
        std::string kind;
        std::string docId;
        std::string mutId;
        if (!readOptionalString(doc, "mutationKind", kind) ||
            !readOptionalString(doc, "mutationDocId", docId) ||
            !readOptionalString(doc, "mutationId", mutId)) {
            return false;
        }
        pending.emplace(std::move(kind), std::move(docId), std::move(mutId));
        return true;
    };

    // F1 & F3: fail closed on any unreadable journal dir or nonregular journal.json,
    // using explicit non-throwing directory_iterator::increment(ec) loops everywhere.
    ec.clear();
    const fs::directory_iterator dirEnd;
    for (auto topIt = fs::directory_iterator(journalParent, ec); !ec && topIt != dirEnd; topIt.increment(ec)) {
        const auto& topItem = *topIt;
        std::error_code itemEc;
        const auto st = topItem.symlink_status(itemEc);
        if (itemEc) return std::nullopt;
        if (st.type() == fs::file_type::regular) {
            const std::string fname = wire::pathUtf8(topItem.path().filename());
            if (fname.ends_with(kCleanupPendingSuffix) && !readMutationFile(topItem.path(), false, true)) {
                return std::nullopt;
            }
            continue;
        }
        if (st.type() != fs::file_type::directory) continue;

        const fs::path topDir = topItem.path();
        const std::string topName = wire::pathUtf8(topDir.filename());
        const bool isOwnNs = dbHashSet.contains(topName);

        // Check if this is a legacy top-level journal dir containing journal.json directly.
        const fs::path directJournal = topDir / "journal.json";
        std::error_code djEc;
        const auto djSt = fs::symlink_status(fsPath(directJournal), djEc);
        if (djEc && djEc != std::errc::no_such_file_or_directory) return std::nullopt;
        if (!djEc) {
            if (djSt.type() != fs::file_type::regular) return std::nullopt;
            if (!readMutationFile(directJournal, isOwnNs, true)) return std::nullopt;
            continue;
        }

        // Otherwise treat as a per-database 64-hex namespace dir (own or alternate-case historical).
        if (!isHex64(topName)) continue;
        std::error_code nsEc;
        for (auto subIt = fs::directory_iterator(fsPath(topDir), nsEc); !nsEc && subIt != dirEnd; subIt.increment(nsEc)) {
            const auto& sub = *subIt;
            std::error_code subEc;
            const auto subSt = sub.symlink_status(subEc);
            if (subEc) return std::nullopt;
            if (subSt.type() == fs::file_type::directory) {
                const fs::path journalPath = sub.path() / "journal.json";
                std::error_code fileEc;
                const auto jSt = fs::symlink_status(fsPath(journalPath), fileEc);
                if (fileEc && fileEc != std::errc::no_such_file_or_directory) return std::nullopt;
                if (!fileEc) {
                    if (jSt.type() != fs::file_type::regular) return std::nullopt;
                    if (!readMutationFile(journalPath, isOwnNs, false)) return std::nullopt;
                }
            } else if (subSt.type() == fs::file_type::regular) {
                const std::string fname = wire::pathUtf8(sub.path().filename());
                if (fname.ends_with(kCleanupPendingSuffix)) {
                    if (!readMutationFile(sub.path(), isOwnNs, false)) return std::nullopt;
                }
            }
        }
        if (nsEc) return std::nullopt;
    }
    if (ec) return std::nullopt;
    return pending;
}

Result<std::vector<FileOp>> parseFileOps(const Json& filesJson) {
    if (!filesJson.is_array()) return Error{Errc::Invalid, "files must be an array", {}};
    std::vector<FileOp> out;
    out.reserve(filesJson.size());
    for (std::size_t i = 0; i < filesJson.size(); ++i) {
        const Json& item = filesJson[i];
        const std::string where = "files[" + std::to_string(i) + "]";
        if (!item.is_object()) return Error{Errc::Invalid, where + " must be an object", {}};

        const bool hasPublish = item.contains("publish");
        const bool hasMove = item.contains("move");
        const bool hasRemove = item.contains("remove");
        const int count = (hasPublish ? 1 : 0) + (hasMove ? 1 : 0) + (hasRemove ? 1 : 0);
        if (count != 1) return Error{Errc::Invalid, where + " must specify exactly one of publish, move, or remove", {}};

        FileOp op;
        if (hasPublish) {
            if (!item["publish"].is_string() || item["publish"].get_ref<const std::string&>().empty()) {
                return Error{Errc::Invalid, where + ".publish must be a non-empty path", {}};
            }
            if (!item.contains("staged") || !item["staged"].is_string() || item["staged"].get_ref<const std::string&>().empty()) {
                return Error{Errc::Invalid, where + ".staged must be a non-empty handle or path", {}};
            }
            op.kind = FileOp::Kind::Publish;
            op.path = wire::pathFromUtf8(item["publish"].get_ref<const std::string&>());
            op.staged = item["staged"].get<std::string>();
        } else if (hasMove) {
            if (!item["move"].is_string() || item["move"].get_ref<const std::string&>().empty()) {
                return Error{Errc::Invalid, where + ".move must be a non-empty path", {}};
            }
            if (!item.contains("to") || !item["to"].is_string() || item["to"].get_ref<const std::string&>().empty()) {
                return Error{Errc::Invalid, where + ".to must be a non-empty path", {}};
            }
            op.kind = FileOp::Kind::Move;
            op.path = wire::pathFromUtf8(item["move"].get_ref<const std::string&>());
            op.destination = wire::pathFromUtf8(item["to"].get_ref<const std::string&>());
        } else {
            if (!item["remove"].is_string() || item["remove"].get_ref<const std::string&>().empty()) {
                return Error{Errc::Invalid, where + ".remove must be a non-empty path", {}};
            }
            op.kind = FileOp::Kind::Remove;
            op.path = wire::pathFromUtf8(item["remove"].get_ref<const std::string&>());
        }

        if (const auto it = item.find("expectHash"); it != item.end()) {
            op.checkExpectHash = true;
            if (it->is_null()) {
                op.expectHash = std::nullopt;
            } else if (it->is_string()) {
                const std::string& hash = it->get_ref<const std::string&>();
                if (hash.empty()) {
                    op.expectHash = std::nullopt;
                } else {
                    if (!isHex64(hash)) return Error{Errc::Invalid, where + ".expectHash must be 64 lowercase hex characters", {}};
                    op.expectHash = hash;
                }
            } else {
                return Error{Errc::Invalid, where + ".expectHash must be a SHA-256 hex string or null", {}};
            }
        }
        if (const auto it = item.find("expectDestHash"); it != item.end()) {
            if (op.kind != FileOp::Kind::Move) {
                return Error{Errc::Invalid, where + ".expectDestHash is only valid for move operations", {}};
            }
            op.checkExpectDestHash = true;
            if (it->is_null()) {
                op.expectDestHash = std::nullopt;
            } else if (it->is_string()) {
                const std::string& hash = it->get_ref<const std::string&>();
                if (hash.empty()) {
                    op.expectDestHash = std::nullopt;
                } else {
                    if (!isHex64(hash)) return Error{Errc::Invalid, where + ".expectDestHash must be 64 lowercase hex characters", {}};
                    op.expectDestHash = hash;
                }
            } else {
                return Error{Errc::Invalid, where + ".expectDestHash must be a SHA-256 hex string or null", {}};
            }
        }
        out.push_back(std::move(op));
    }
    return out;
}

std::variant<PreparedBatch, WireError> PreparedBatch::prepare(sqlite3* db,
                                                              const fs::path& database,
                                                              std::string mutationKind,
                                                              std::string mutationDocId,
                                                              std::string mutationId,
                                                              const std::vector<FileOp>& ops,
                                                              const FolderRoots& roots,
                                                              std::string callerUserId,
                                                              StagedRegistry stagedRegistry,
                                                              std::shared_ptr<Hooks> hooks) {
    if (hooks) hooks->clearTrace();
    const auto snapshot = roots.snapshot();

    PreparedBatch batch;
    batch.m_dbDir = database.parent_path();
    batch.m_databasePath = wire::pathUtf8(canonicalDbPathRaw(database));
    batch.m_databaseHash = databaseJournalHash(database);
    batch.m_journalParent = batch.m_dbDir / std::string(kJournalDirName);
    // N2: isolate each canonical database path into its own journal namespace, and derive
    // a single safe 64-hex directory name from the full mutation identity (kind, docId, mutationId).
    batch.m_journalRoot = batch.m_journalParent / batch.m_databaseHash;
    batch.m_journalDir = batch.m_journalRoot / journalDirName(mutationKind, mutationDocId, mutationId);
    batch.m_mutationKind = std::move(mutationKind);
    batch.m_mutationDocId = std::move(mutationDocId);
    batch.m_mutationId = std::move(mutationId);
    batch.m_stagedRegistry = std::move(stagedRegistry);
    batch.m_hooks = std::move(hooks);

    // Phase 0: resolve every path against FolderRoots and reject overlapping paths (N15,
    // filesystem-aware for case-insensitive volumes like macOS APFS and Windows NTFS)
    // BEFORE taking folder locks or touching disk.
    std::vector<ConfinedPath> resolvedTargets;
    std::vector<std::optional<ConfinedPath>> resolvedDests(ops.size());
    std::vector<std::optional<ConfinedPath>> resolvedStaged(ops.size());
    resolvedTargets.reserve(ops.size());
    std::set<std::string> touchedKeys;
    std::set<std::string> ancestorKeys;
    std::vector<fs::path> affectedPaths;
    std::set<fs::path> probeDirs;

    // N15 & F6: register `key` and reject both exact collisions AND platform-native
    // ancestor/descendant path prefix conflicts (e.g. publishing "new/item.json" and "new",
    // while allowing valid POSIX sibling names like "new" and "new\\item.json").
    const auto hasPrefixConflict = [&](const std::string& key) -> bool {
        if (touchedKeys.contains(key) || ancestorKeys.contains(key)) return true;
        for (std::size_t pos = 0; pos < key.size(); ++pos) {
            if (isPathSep(key[pos]) && pos > 0 && touchedKeys.contains(key.substr(0, pos))) {
                return true;
            }
        }
        return false;
    };
    const auto registerTouchedKey = [&](const std::string& key) -> bool {
        if (hasPrefixConflict(key)) return false;
        std::vector<std::string> prefixes;
        for (std::size_t pos = 0; pos < key.size(); ++pos) {
            if (isPathSep(key[pos]) && pos > 0) {
                prefixes.push_back(key.substr(0, pos));
            }
        }
        touchedKeys.insert(key);
        for (auto& prefix : prefixes) ancestorKeys.insert(std::move(prefix));
        return true;
    };

    for (std::size_t i = 0; i < ops.size(); ++i) {
        const FileOp& op = ops[i];
        auto resolvedTarget = resolveInsideRoots(snapshot, op.path);
        if (!resolvedTarget) {
            return WireError::make(ErrorCode::GrantDenied, "file path is outside project folder roots: " + wire::pathUtf8(op.path));
        }
        if (!registerTouchedKey(resolvedTarget->overlapKey)) {
            return WireError::make(ErrorCode::Validation,
                                   "file batch contains overlapping or ancestor/descendant path: " + wire::pathUtf8(resolvedTarget->full));
        }
        affectedPaths.push_back(resolvedTarget->full);
        probeDirs.insert(resolvedTarget->existingParent);
        resolvedTargets.push_back(std::move(*resolvedTarget));

        if (op.kind == FileOp::Kind::Move) {
            auto resolvedDest = resolveInsideRoots(snapshot, op.destination);
            if (!resolvedDest) {
                return WireError::make(ErrorCode::GrantDenied,
                                       "move destination is outside project folder roots: " + wire::pathUtf8(op.destination));
            }
            if (!registerTouchedKey(resolvedDest->overlapKey)) {
                return WireError::make(ErrorCode::Validation,
                                       "file batch contains overlapping or ancestor/descendant path: " + wire::pathUtf8(resolvedDest->full));
            }
            affectedPaths.push_back(resolvedDest->full);
            probeDirs.insert(resolvedDest->existingParent);
            resolvedDests[i] = std::move(*resolvedDest);
        }
    }

    // F2 / N15: resolve BOTH handle-backed AND absolute staged sources into the SAME
    // normalized path set BEFORE taking folder locks or modifying disk, so a handle-backed
    // staged file (or its sidecar .json) can never collide with any batch target/destination.
    struct StagedMeta {
        std::string handle;
        fs::path origPart;
        fs::path origJson;
    };
    std::vector<StagedMeta> stagedMetas(ops.size());
    for (std::size_t i = 0; i < ops.size(); ++i) {
        const FileOp& op = ops[i];
        if (op.kind != FileOp::Kind::Publish) continue;
        auto staged = resolveStagedConfined(snapshot, op.staged, callerUserId, batch.m_stagedRegistry,
                                            stagedMetas[i].handle, stagedMetas[i].origPart, stagedMetas[i].origJson);
        if (!staged) {
            return WireError::make(ErrorCode::NotFound, "staged file not found or outside authorized roots: " + op.staged);
        }
        if (hasPrefixConflict(staged->overlapKey)) {
            return WireError::make(ErrorCode::Validation,
                                   "file batch staged source overlaps modified path: " + wire::pathUtf8(staged->full));
        }
        if (!stagedMetas[i].origJson.empty()) {
            std::string jsonKey = wire::pathUtf8(stagedMetas[i].origJson);
            if (isCaseInsensitiveDir(staged->existingParent)) {
                jsonKey = gapfiles::foldPathCaseInsensitive(jsonKey);
            }
            if (hasPrefixConflict(jsonKey)) {
                return WireError::make(ErrorCode::Validation,
                                       "file batch staged metadata overlaps modified path: " + wire::pathUtf8(stagedMetas[i].origJson));
            }
        }
        resolvedStaged[i] = std::move(*staged);
    }

    // Phase 0a (N14 & N15): qualify directory durability flush support and reject unsupported
    // Linux FS_CASEFOLD_FL directories BEFORE acquiring locks, creating journals, or mutating disk.
    for (const fs::path& dir : probeDirs) {
        if (gapfiles::isLinuxCasefoldDir(dir)) {
            return WireError::make(ErrorCode::Unsupported,
                                   "Linux casefold directory is not supported for file batches: " + wire::pathUtf8(dir));
        }
        if ((batch.m_hooks && batch.m_hooks->consumeFailOp("probe_dir_sync")) ||
            !gapfiles::probeDirectorySync(dir)) {
            return WireError::make(ErrorCode::Unavailable,
                                   "target filesystem does not support durable directory sync: " + wire::pathUtf8(dir));
        }
    }

    // Phase 0b (N8): acquire shared savefiles::FolderLock for every affected project in stable sorted order
    // BEFORE checking expectHash, backing up, or publishing.
    std::set<std::pair<std::string, std::string>> projectsToLock;
    if (db != nullptr) {
        std::error_code ec;
        savesql::Statement q(db,
                             "SELECT p.user_id, p.id, w.path FROM projects p "
                             "JOIN nodetool_workspaces w ON w.id = p.workspace_id AND w.user_id = p.user_id "
                             "WHERE p.deleted_at IS NULL");
        while (q.row()) {
            const auto row = q.all();
            const std::string pUser = savesql::textOf(row, "user_id");
            const std::string pId = savesql::textOf(row, "id");
            const std::string rawPath = savesql::textOf(row, "path");
            if (rawPath.empty()) continue;
            const fs::path folder = fs::canonical(wire::pathFromUtf8(rawPath), ec);
            if (ec || !fs::is_directory(folder, ec)) continue;
            for (const fs::path& p : affectedPaths) {
                if (pathIsInside(folder, p)) {
                    projectsToLock.emplace(pUser, pId);
                    break;
                }
            }
        }
    }
    const auto lockDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(30);
    for (const auto& [lockUser, lockProject] : projectsToLock) {
        auto lock = std::make_unique<savefiles::FolderLock>(database, lockUser, lockProject, lockDeadline);
        if (!lock->held()) {
            return WireError::make(ErrorCode::Busy, "the folder lock of project " + lockProject + " was not taken");
        }
        batch.m_folderLocks.push_back(std::move(lock));
    }

    // Phase 1: under the project folder locks, verify EVERY expectHash and resolve staged sources.
    batch.m_entries.reserve(ops.size());
    for (std::size_t i = 0; i < ops.size(); ++i) {
        const FileOp& op = ops[i];
        Entry entry;
        entry.kind = op.kind;
        entry.target = resolvedTargets[i].full;
        entry.checkExpectHash = op.checkExpectHash;
        entry.expectAbsent = op.checkExpectHash && !op.expectHash.has_value();
        if (op.expectHash) entry.expectHash = *op.expectHash;

        std::optional<std::string> actualHash;
        const std::string_view primaryOperand = (op.kind == FileOp::Kind::Move) ? "source" : "target";
        if (auto hashErr = checkHashExpectation(entry.target, primaryOperand, op.checkExpectHash, op.expectHash, actualHash)) {
            return std::move(*hashErr);
        }
        entry.existedBefore = actualHash.has_value();
        if (actualHash) entry.origHash = *actualHash;

        if (op.kind == FileOp::Kind::Publish) {
            entry.stagedHandle = std::move(stagedMetas[i].handle);
            entry.origStagedPart = std::move(stagedMetas[i].origPart);
            entry.origStagedJson = std::move(stagedMetas[i].origJson);
        } else if (op.kind == FileOp::Kind::Move) {
            if (!entry.existedBefore) {
                return WireError::make(ErrorCode::NotFound, "move source does not exist: " + wire::pathUtf8(entry.target));
            }
            entry.destination = resolvedDests[i]->full;
            entry.checkExpectDestHash = op.checkExpectDestHash;
            entry.expectDestAbsent = op.checkExpectDestHash && !op.expectDestHash.has_value();
            if (op.expectDestHash) entry.expectDestHash = *op.expectDestHash;
            std::optional<std::string> destHash;
            if (auto destErr = checkHashExpectation(entry.destination, "destination", op.checkExpectDestHash, op.expectDestHash, destHash)) {
                return std::move(*destErr);
            }
            entry.destExistedBefore = destHash.has_value();
            if (destHash) entry.destOrigHash = *destHash;
        } else if (op.kind == FileOp::Kind::Remove) {
            if (!entry.existedBefore) {
                return WireError::make(ErrorCode::NotFound, "remove target does not exist: " + wire::pathUtf8(entry.target));
            }
        }

        batch.m_entries.push_back(std::move(entry));
    }

    // Phase 2: create journal directories with parent directory syncs (N2 & N13),
    // durable backups, and confined no-follow staged copies (N3).
    const auto parentCreated = gapfiles::makeDirectory(batch.m_journalParent);
    if (parentCreated == gapfiles::Created::Failed) {
        return WireError::make(ErrorCode::Internal, "cannot create file batch journal parent directory");
    }
    if (parentCreated == gapfiles::Created::Done) {
        if ((batch.m_hooks && batch.m_hooks->consumeFailOp("journal_root_sync")) ||
            !gapfiles::syncDirectory(batch.m_dbDir)) {
            return WireError::make(ErrorCode::Internal, "cannot sync database directory after creating journal parent");
        }
    }

    const auto rootCreated = gapfiles::makeDirectory(batch.m_journalRoot);
    if (rootCreated == gapfiles::Created::Failed) {
        return WireError::make(ErrorCode::Internal, "cannot create per-database file batch journal root");
    }
    if (rootCreated == gapfiles::Created::Done) {
        if ((batch.m_hooks && batch.m_hooks->consumeFailOp("journal_root_sync")) ||
            !gapfiles::syncDirectory(batch.m_journalParent)) {
            return WireError::make(ErrorCode::Internal, "cannot sync journal parent after creating per-database journal root");
        }
    }

    // N2: exclusive creation prevents two colliding batches from sharing one journal directory.
    if (gapfiles::makeDirectory(batch.m_journalDir) != gapfiles::Created::Done) {
        return WireError::make(ErrorCode::Internal, "cannot exclusively create file batch journal directory");
    }
    if (!gapfiles::syncDirectory(batch.m_journalRoot)) {
        (void)batch.cleanupJournalDir();
        return WireError::make(ErrorCode::Internal, "cannot sync journal root after creating batch directory");
    }

    const fs::path backupsDir = batch.m_journalDir / "backups";
    const fs::path stagedDir = batch.m_journalDir / "staged";
    if (gapfiles::makeDirectory(backupsDir) != gapfiles::Created::Done ||
        gapfiles::makeDirectory(stagedDir) != gapfiles::Created::Done ||
        !gapfiles::syncDirectory(batch.m_journalDir)) {
        (void)batch.cleanupJournalDir();
        return WireError::make(ErrorCode::Internal, "cannot create file batch journal subdirectories");
    }
    const std::string batchTag = wire::pathUtf8(batch.m_journalDir.filename());

    Json journalOps = Json::array();
    for (std::size_t i = 0; i < batch.m_entries.size(); ++i) {
        Entry& entry = batch.m_entries[i];
        if (entry.existedBefore) {
            entry.backupPath = backupsDir / ("op_" + std::to_string(i) + "_orig");
            if (!gapfiles::copyFileDurable(entry.target, entry.backupPath)) {
                (void)batch.cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "cannot back up file before batch: " + wire::pathUtf8(entry.target));
            }
        }
        if (entry.kind == FileOp::Kind::Publish) {
            entry.stagedCopy = stagedDir / ("op_" + std::to_string(i) + "_staged");
            auto copiedHash = gapfiles::copyConfinedFileDurable(resolvedStaged[i]->rootHandle, resolvedStaged[i]->relative, entry.stagedCopy);
            if (!copiedHash) {
                (void)batch.cleanupJournalDir();
                return WireError::make(ErrorCode::GrantDenied, "staged file failed confinement check or could not be copied: " + ops[i].staged);
            }
            entry.newHash = std::move(*copiedHash);
            // FS-13: reserve deterministic batch-owned sibling paths in journal.json BEFORE mutating disk,
            // matching Move's zero-TOCTOU capture, private 0700 stage dir, and undo-capture pattern.
            entry.destStageDir = entry.target.parent_path() /
                (".nodetool-batch-" + batchTag + "-" + std::to_string(i));
            entry.destStagePath = entry.destStageDir / "stage.tmp";
            entry.destUndoCapturePath = entry.target.parent_path() /
                (".nodetool-pubundo-" + batchTag + "-" + std::to_string(i) + ".tmp");
            if (entry.checkExpectHash && !entry.expectAbsent) {
                entry.capturedPath = entry.target.parent_path() /
                    (".nodetool-pub-" + batchTag + "-" + std::to_string(i) + ".tmp");
            }
        } else if (entry.kind == FileOp::Kind::Move) {
            if (entry.destExistedBefore) {
                entry.destBackupPath = backupsDir / ("op_" + std::to_string(i) + "_dest");
                if (!gapfiles::copyFileDurable(entry.destination, entry.destBackupPath)) {
                    (void)batch.cleanupJournalDir();
                    return WireError::make(ErrorCode::Internal, "cannot back up move destination");
                }
            }
            // W3P4-3, W3P4-4, W3P4-1 & W3P6-1: reserve deterministic batch-owned sibling paths in
            // journal.json BEFORE mutating disk; stage inside a daemon-owned 0700 per-batch hidden dir.
            entry.srcCapturedPath = entry.target.parent_path() /
                (".nodetool-mvsrc-" + batchTag + "-" + std::to_string(i) + ".tmp");
            entry.destStageDir = entry.destination.parent_path() /
                (".nodetool-batch-" + batchTag + "-" + std::to_string(i));
            entry.destStagePath = entry.destStageDir / "stage.tmp";
            entry.destUndoCapturePath = entry.destination.parent_path() /
                (".nodetool-mvundo-" + batchTag + "-" + std::to_string(i) + ".tmp");
            if (entry.checkExpectDestHash && !entry.expectDestAbsent) {
                // W3P3-2(b) & W3P3-4(b): deterministic same-dir capture path persisted before durable journal.
                entry.destCapturedPath = entry.destination.parent_path() /
                    (".nodetool-mvdest-" + batchTag + "-" + std::to_string(i) + ".tmp");
            }
        } else if (entry.kind == FileOp::Kind::Remove) {
            // W3P3-2(b): always use a deterministic same-dir hidden capture path inside target's
            // parent directory so the path never changes across devices and is persisted in journal.json.
            entry.capturedPath = entry.target.parent_path() /
                (".nodetool-rm-" + batchTag + "-" + std::to_string(i) + ".tmp");
        }

        Json j = {
            {"op", kindName(entry.kind)},
            {"target", wire::pathUtf8(entry.target)},
            {"existedBefore", entry.existedBefore},
            {"origHash", entry.origHash},
            {"backupPath", entry.backupPath.empty() ? std::string() : wire::pathUtf8(entry.backupPath)},
        };
        if (entry.kind == FileOp::Kind::Publish) {
            j["stagedCopy"] = wire::pathUtf8(entry.stagedCopy);
            j["newHash"] = entry.newHash;
            j["expectAbsent"] = entry.expectAbsent;
            j["destStageDir"] = wire::pathUtf8(entry.destStageDir);
            j["destStagePath"] = wire::pathUtf8(entry.destStagePath);
            j["destUndoCapturePath"] = wire::pathUtf8(entry.destUndoCapturePath);
            if (!entry.expectHash.empty()) j["expectHash"] = entry.expectHash;
            if (!entry.capturedPath.empty()) j["capturedPath"] = wire::pathUtf8(entry.capturedPath);
            if (!entry.origStagedPart.empty()) j["origStagedPart"] = wire::pathUtf8(entry.origStagedPart);
            if (!entry.origStagedJson.empty()) j["origStagedJson"] = wire::pathUtf8(entry.origStagedJson);
        } else if (entry.kind == FileOp::Kind::Move) {
            j["destination"] = wire::pathUtf8(entry.destination);
            j["destExistedBefore"] = entry.destExistedBefore;
            j["destOrigHash"] = entry.destOrigHash;
            j["destBackupPath"] = entry.destBackupPath.empty() ? std::string() : wire::pathUtf8(entry.destBackupPath);
            j["expectDestAbsent"] = entry.expectDestAbsent;
            j["srcCapturedPath"] = wire::pathUtf8(entry.srcCapturedPath);
            j["destStageDir"] = wire::pathUtf8(entry.destStageDir);
            j["destStagePath"] = wire::pathUtf8(entry.destStagePath);
            j["destUndoCapturePath"] = wire::pathUtf8(entry.destUndoCapturePath);
            if (!entry.expectDestHash.empty()) j["expectDestHash"] = entry.expectDestHash;
            if (!entry.destCapturedPath.empty()) j["destCapturedPath"] = wire::pathUtf8(entry.destCapturedPath);
        } else if (entry.kind == FileOp::Kind::Remove) {
            j["capturedPath"] = wire::pathUtf8(entry.capturedPath);
        }
        journalOps.push_back(std::move(j));
    }

    const Json journal = {
        {"version", 1},
        {"database", batch.m_databasePath},
        {"databaseHash", batch.m_databaseHash},
        {"mutationKind", batch.m_mutationKind},
        {"mutationDocId", batch.m_mutationDocId},
        {"mutationId", batch.m_mutationId},
        {"ops", std::move(journalOps)},
    };
    if (batch.m_hooks) batch.m_hooks->recordTrace("journal.write");
    if (!gapfiles::writeFileDurable(batch.m_journalDir / "journal.json", journal.dump(2)) ||
        !gapfiles::syncDirectory(batch.m_journalRoot) ||
        !gapfiles::syncDirectory(batch.m_journalParent) ||
        !gapfiles::syncDirectory(batch.m_dbDir)) {
        (void)batch.cleanupJournalDir();
        return WireError::make(ErrorCode::Internal, "cannot durably persist file batch journal");
    }
    if (batch.m_hooks) batch.m_hooks->recordTrace("journal.sync");
    maybeCrash(batch.m_hooks, "after_journal");

    return batch;
}

namespace {

// N11: even when a restored file on disk already matches its original hash (e.g. after a
// rename succeeded before the parent directory sync failed), always re-sync the file and
// its parent directory before considering recovery durable and deleting the journal.
bool ensureDurableRestoredFile(const fs::path& path, const std::shared_ptr<Hooks>& hooks) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (hooks && hooks->consumeFailOp("recovery_sync")) return false;
#endif
    if (!gapfiles::syncFile(path)) return false;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (hooks) hooks->recordTrace("recovery.sync.file");
    if (hooks && hooks->consumeFailOp("recovery_sync_dir")) return false;
#endif
    if (!gapfiles::syncDirectory(path.parent_path())) return false;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (hooks) hooks->recordTrace("recovery.sync.dir");
#endif
    return true;
}

bool ensureDurableAbsentFile(const fs::path& path, const std::shared_ptr<Hooks>& hooks) {
    const fs::path parent = path.parent_path();
    std::error_code ec;
    if (parent.empty() || !fs::exists(fsPath(parent), ec)) return true;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (hooks && hooks->consumeFailOp("recovery_sync_dir")) return false;
#endif
    if (!gapfiles::syncDirectory(parent)) return false;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (hooks) hooks->recordTrace("recovery.sync.dir");
#endif
    return true;
}

// W3P3-3: durable per-op placement identity record stored in journalDir BEFORE renaming
// a staged Move copy into place, proving that recovery/rollback only unlinks or replaces
// a destination file whose (device, inode) and hash match our own placed file.
struct PlacedRecord {
    std::uint64_t device = 0;
    std::uint64_t inode = 0;
    std::string hash;
    fs::path tempPath;
};

fs::path placedRecordPath(const fs::path& journalDir, std::size_t opIndex) {
    return journalDir / ("placed_op_" + std::to_string(opIndex) + ".json");
}

bool writePlacedRecord(const fs::path& journalDir, std::size_t opIndex, const PlacedRecord& rec) {
    const Json doc = {
        {"device", rec.device},
        {"inode", rec.inode},
        {"hash", rec.hash},
        {"tempPath", rec.tempPath.empty() ? std::string() : wire::pathUtf8(rec.tempPath)},
    };
    return gapfiles::writeFileDurable(placedRecordPath(journalDir, opIndex), doc.dump());
}

enum class PlacedReadStatus : std::uint8_t { Present, Absent, Error };

PlacedReadStatus readPlacedRecord(const fs::path& journalDir, std::size_t opIndex, PlacedRecord& out) {
    const fs::path p = placedRecordPath(journalDir, opIndex);
    std::error_code ec;
    const auto st = fs::symlink_status(fsPath(p), ec);
    if (ec) {
        return ec == std::errc::no_such_file_or_directory ? PlacedReadStatus::Absent : PlacedReadStatus::Error;
    }
    if (st.type() != fs::file_type::regular) return PlacedReadStatus::Error;
    std::string text;
    if (!readTextFile(p, text)) return PlacedReadStatus::Error;
    const Json doc = Json::parse(text, nullptr, false);
    if (!doc.is_object() || !doc.contains("device") || !doc["device"].is_number_unsigned() ||
        !doc.contains("inode") || !doc["inode"].is_number_unsigned() ||
        !doc.contains("hash") || !doc["hash"].is_string()) {
        return PlacedReadStatus::Error;
    }
    out.device = doc["device"].get<std::uint64_t>();
    out.inode = doc["inode"].get<std::uint64_t>();
    out.hash = doc["hash"].get<std::string>();
    const std::string tp = doc.value("tempPath", std::string());
    out.tempPath = tp.empty() ? fs::path() : wire::pathFromUtf8(tp);
    return PlacedReadStatus::Present;
}

fs::path stageRecordPath(const fs::path& journalDir, std::size_t opIndex) {
    return journalDir / ("stage_op_" + std::to_string(opIndex) + ".json");
}

struct StageOwnershipRecord {
    std::uint64_t device = 0;
    std::uint64_t inode = 0;
    fs::path stagePath;
    fs::path stageDir;
};

bool writeStageRecord(const fs::path& journalDir, std::size_t opIndex, const StageOwnershipRecord& rec) {
    const Json doc = {
        {"device", rec.device},
        {"inode", rec.inode},
        {"stagePath", wire::pathUtf8(rec.stagePath)},
        {"stageDir", rec.stageDir.empty() ? std::string() : wire::pathUtf8(rec.stageDir)},
    };
    return gapfiles::writeFileDurable(stageRecordPath(journalDir, opIndex), doc.dump());
}

PlacedReadStatus readStageRecord(const fs::path& journalDir, std::size_t opIndex, StageOwnershipRecord& out) {
    const fs::path p = stageRecordPath(journalDir, opIndex);
    std::error_code ec;
    const auto st = fs::symlink_status(fsPath(p), ec);
    if (ec) {
        return ec == std::errc::no_such_file_or_directory ? PlacedReadStatus::Absent : PlacedReadStatus::Error;
    }
    if (st.type() != fs::file_type::regular) return PlacedReadStatus::Error;
    std::string text;
    if (!readTextFile(p, text)) return PlacedReadStatus::Error;
    const Json doc = Json::parse(text, nullptr, false);
    if (!doc.is_object() || !doc.contains("device") || !doc["device"].is_number_unsigned() ||
        !doc.contains("inode") || !doc["inode"].is_number_unsigned()) {
        return PlacedReadStatus::Error;
    }
    out.device = doc["device"].get<std::uint64_t>();
    out.inode = doc["inode"].get<std::uint64_t>();
    const std::string sp = doc.value("stagePath", std::string());
    out.stagePath = sp.empty() ? fs::path() : wire::pathFromUtf8(sp);
    const std::string sd = doc.value("stageDir", std::string());
    out.stageDir = sd.empty() ? fs::path() : wire::pathFromUtf8(sd);
    return PlacedReadStatus::Present;
}

// W3P6-3 & W3P6-7: durable sidecar recording undo-capture path and captured (device, inode) ownership.
fs::path undoCaptureRecordPath(const fs::path& journalDir, std::size_t opIndex) {
    return journalDir / ("undo_capture_op_" + std::to_string(opIndex) + ".json");
}

struct UndoCaptureRecord {
    fs::path path;
    bool hasIdentity = false;
    std::uint64_t device = 0;
    std::uint64_t inode = 0;
};

PlacedReadStatus readUndoCaptureRecord(const fs::path& journalDir, std::size_t opIndex, UndoCaptureRecord& out) {
    const fs::path p = undoCaptureRecordPath(journalDir, opIndex);
    std::error_code ec;
    const auto st = fs::symlink_status(fsPath(p), ec);
    if (ec) {
        return ec == std::errc::no_such_file_or_directory ? PlacedReadStatus::Absent : PlacedReadStatus::Error;
    }
    if (st.type() != fs::file_type::regular) return PlacedReadStatus::Error;
    std::string text;
    if (!readTextFile(p, text)) return PlacedReadStatus::Error;
    const Json doc = Json::parse(text, nullptr, false);
    if (!doc.is_object() || !doc.contains("destUndoCapturePath") || !doc["destUndoCapturePath"].is_string()) {
        return PlacedReadStatus::Error;
    }
    out.path = wire::pathFromUtf8(doc["destUndoCapturePath"].get<std::string>());
    out.hasIdentity = doc.contains("device") && doc["device"].is_number_unsigned() &&
                      doc.contains("inode") && doc["inode"].is_number_unsigned();
    if (out.hasIdentity) {
        out.device = doc["device"].get<std::uint64_t>();
        out.inode = doc["inode"].get<std::uint64_t>();
    }
    return PlacedReadStatus::Present;
}

bool writeUndoCaptureRecord(const fs::path& journalDir, std::size_t opIndex, const UndoCaptureRecord& rec) {
    Json doc = {{"destUndoCapturePath", wire::pathUtf8(rec.path)}};
    if (rec.hasIdentity) {
        doc["device"] = rec.device;
        doc["inode"] = rec.inode;
    }
    return gapfiles::writeFileDurable(undoCaptureRecordPath(journalDir, opIndex), doc.dump()) &&
           gapfiles::syncDirectory(journalDir);
}

// W3P6-6: route live rollback/commit conflicts to the daemon's warning log sink (or stderr fallback)
// in addition to Hooks::conflicts, while preserving the transaction outcome.
void emitLiveConflict(const std::shared_ptr<Hooks>& hooks, std::string msg) {
    if (hooks) {
        bool hasWarnSink = false;
        {
            std::lock_guard lock(hooks->mutex);
            hasWarnSink = static_cast<bool>(hooks->onWarn);
        }
        hooks->recordConflict(msg);
        if (!hasWarnSink) {
            std::fprintf(stderr, "[nodetool-daemon] warn: file batch conflict: %s\n", msg.c_str());
            std::fflush(stderr);
        }
    } else {
        std::fprintf(stderr, "[nodetool-daemon] warn: file batch conflict: %s\n", msg.c_str());
        std::fflush(stderr);
    }
}

bool matchesPlacedIdentity(const fs::path& path, std::uint64_t device, std::uint64_t inode) {
    const auto facts = gapfiles::factsOf(path);
    return facts && facts->regular && facts->device == device && facts->inode == inode;
}

bool unlinkAndSyncIfPresent(const fs::path& path) {
    if (path.empty()) return true;
    if (!gapfiles::unlinkFile(path)) return false;
    const fs::path parent = path.parent_path();
    std::error_code ec;
    if (parent.empty() || !fs::exists(fsPath(parent), ec)) return !ec;
    return gapfiles::syncDirectory(parent);
}

bool removeEmptyDirAndSync(const fs::path& dir) {
    if (dir.empty()) return true;
    if (!gapfiles::removeEmptyDirectory(dir)) return false;
    const fs::path parent = dir.parent_path();
    std::error_code ec;
    if (parent.empty() || !fs::exists(fsPath(parent), ec)) return !ec;
    return gapfiles::syncDirectory(parent);
}

// W3P5-1 & W3P6-1: unlink a batch stage path ONLY when ownership is proven by matching (device, inode),
// and remove the private 0700 stage directory only if owned & empty (never recursive).
bool cleanupOwnedStagePath(const fs::path& stagePath,
                           const fs::path& stageDir,
                           bool hasOwnership,
                           std::uint64_t ownedDevice,
                           std::uint64_t ownedInode,
                           bool dirOwned,
                           const std::function<void(std::string, bool)>& onIssue,
                           const std::shared_ptr<Hooks>& hooks = nullptr) {
    if (!stagePath.empty()) {
        const auto facts = gapfiles::factsOf(stagePath);
        if (facts.has_value()) {
            if (hasOwnership && facts->regular && facts->device == ownedDevice && facts->inode == ownedInode) {
                if ((hooks && hooks->consumeFailOp("stage_cleanup_fail")) || !unlinkAndSyncIfPresent(stagePath)) {
                    onIssue("incomplete recovery (stage cleanup failed) at " + wire::pathUtf8(stagePath), true);
                    return false;
                }
            } else {
                onIssue("unowned file preserved at stage path " + wire::pathUtf8(stagePath), false);
                return false;
            }
        } else {
            std::error_code ec;
            const auto st = fs::symlink_status(fsPath(stagePath), ec);
            if (ec && ec != std::errc::no_such_file_or_directory && ec != std::errc::not_a_directory) {
                onIssue("incomplete recovery (cannot stat stage path) at " + wire::pathUtf8(stagePath), true);
                return false;
            }
            if (!ec && st.type() != fs::file_type::not_found) {
                onIssue("unowned file preserved at stage path " + wire::pathUtf8(stagePath), false);
                return false;
            }
        }
    }
    if (!stageDir.empty()) {
        std::error_code ec;
        const auto st = fs::symlink_status(fsPath(stageDir), ec);
        if (ec == std::errc::no_such_file_or_directory || (!ec && st.type() == fs::file_type::not_found)) {
            return true;
        }
        if (ec) {
            onIssue("incomplete recovery (cannot stat stage dir) at " + wire::pathUtf8(stageDir), true);
            return false;
        }
        if (!dirOwned || st.type() != fs::file_type::directory) {
            onIssue("unowned entry preserved at stage dir " + wire::pathUtf8(stageDir), false);
            return false;
        }
        if (!removeEmptyDirAndSync(stageDir)) {
            onIssue("incomplete recovery (stage dir cleanup failed) at " + wire::pathUtf8(stageDir), true);
            return false;
        }
    }
    return true;
}

// W3P4-2, W3P5-2 & W3P6-2: never unlink a captured file during rollback/recovery/commit without first proving
// its bytes match expected original bytes via handle-level verification (Windows no-write-share delete-on-close,
// POSIX flock + fstat/lstat identity re-check). Divergent or busy captures are preserved with a conflict.
enum class CaptureDisposeResult : std::uint8_t { Clean, Divergent, Failed };

CaptureDisposeResult disposeCapturedIfMatches(const fs::path& capturedPath,
                                              const std::string& expectedHash) {
    if (capturedPath.empty()) return CaptureDisposeResult::Clean;
    const gapfiles::DisposeResult res = gapfiles::disposeRegularFileIfHashMatches(capturedPath, expectedHash);
    switch (res) {
    case gapfiles::DisposeResult::Clean: return CaptureDisposeResult::Clean;
    case gapfiles::DisposeResult::Divergent:
    case gapfiles::DisposeResult::Busy: return CaptureDisposeResult::Divergent;
    case gapfiles::DisposeResult::Failed: return CaptureDisposeResult::Failed;
    }
    return CaptureDisposeResult::Failed;
}

// W3P6-3: during committed cleanup (afterDurableCommit / recoverAll(committed)), NEVER unlink
// `destUndoCapturePath` unless `undo_capture_op_<i>.json` proves this batch created it AND its
// hash matches `origHash` or `destOrigHash`. Unowned files are preserved with a conflict + retained journal.
CaptureDisposeResult cleanupCommittedUndoCapture(const fs::path& undoCapPath,
                                                 const fs::path& journalDir,
                                                 std::size_t opIndex,
                                                 const std::string& origHash,
                                                 const std::string& destOrigHash) {
    if (undoCapPath.empty()) return CaptureDisposeResult::Clean;
    const auto facts = gapfiles::factsOf(undoCapPath);
    if (!facts.has_value()) {
        std::error_code ec;
        const auto st = fs::symlink_status(fsPath(undoCapPath), ec);
        if (ec == std::errc::no_such_file_or_directory || st.type() == fs::file_type::not_found) {
            return CaptureDisposeResult::Clean;
        }
        return CaptureDisposeResult::Failed;
    }
    UndoCaptureRecord rec;
    const PlacedReadStatus recStatus = readUndoCaptureRecord(journalDir, opIndex, rec);
    if (recStatus == PlacedReadStatus::Error) return CaptureDisposeResult::Failed;
    if (recStatus != PlacedReadStatus::Present || !rec.hasIdentity ||
        !facts->regular || facts->device != rec.device || facts->inode != rec.inode) {
        return CaptureDisposeResult::Divergent;
    }
    const auto h = gapfiles::sha256FileChecked(undoCapPath);
    if (h.status == gapfiles::HashStatus::Absent) return CaptureDisposeResult::Clean;
    if (h.status == gapfiles::HashStatus::IoError) return CaptureDisposeResult::Failed;
    if (!origHash.empty() && h.hash == origHash) {
        return disposeCapturedIfMatches(undoCapPath, origHash);
    }
    if (!destOrigHash.empty() && h.hash == destOrigHash) {
        return disposeCapturedIfMatches(undoCapPath, destOrigHash);
    }
    return CaptureDisposeResult::Divergent;
}

// W3P5-4: shared helper for restoring a captured/backed-up file into a vacant live pathname.
// If `capturedPath` holds divergent bytes (B != expectedHash), restores B exclusively into `livePath`
// AND reports a non-fatal conflict + returns false so the journal and backup of A are retained!
bool restoreIntoVacantPath(const fs::path& livePath,
                           const fs::path& capturedPath,
                           const fs::path& backupPath,
                           const std::string& expectedHash,
                           const std::shared_ptr<Hooks>& hooks,
                           const std::function<void(std::string, bool)>& onIssue) {
    if (!ensureParentDir(livePath)) {
        onIssue("incomplete recovery (restore failed) at " + wire::pathUtf8(livePath), true);
        return false;
    }
    const bool hasCaptured = !capturedPath.empty() && gapfiles::factsOf(capturedPath).has_value();
    bool capturedMatchesExpected = true;
    if (hasCaptured) {
        const auto capFacts = gapfiles::factsOf(capturedPath);
        const auto capHash = (capFacts && capFacts->regular)
            ? gapfiles::sha256FileChecked(capturedPath)
            : gapfiles::FileHashResult{gapfiles::HashStatus::IoError, {}};
        capturedMatchesExpected = (capHash.status == gapfiles::HashStatus::Ok && capHash.hash == expectedHash);
    }
    const gapfiles::PlaceResult res = hasCaptured
        ? gapfiles::moveFileNoOverwrite(capturedPath, livePath)
        : gapfiles::copyFileDurableNoOverwrite(backupPath, livePath);
    if (res == gapfiles::PlaceResult::Done) {
        if (hasCaptured && !capturedMatchesExpected) {
            onIssue("divergent captured file restored at " + wire::pathUtf8(livePath), false);
            return false;
        }
        return true;
    }
    if (res == gapfiles::PlaceResult::Exists) {
        const auto raced = gapfiles::sha256FileChecked(livePath);
        if (raced.status == gapfiles::HashStatus::Ok && raced.hash == expectedHash) {
            if (!ensureDurableRestoredFile(livePath, hooks)) {
                onIssue("incomplete recovery (sync failed) at " + wire::pathUtf8(livePath), true);
                return false;
            }
            const auto disp = disposeCapturedIfMatches(capturedPath, expectedHash);
            if (disp == CaptureDisposeResult::Divergent) {
                onIssue("divergent captured file preserved at " + wire::pathUtf8(capturedPath), false);
                return false;
            }
            if (disp == CaptureDisposeResult::Failed) {
                onIssue("incomplete recovery (captured cleanup failed) at " + wire::pathUtf8(capturedPath), true);
                return false;
            }
            return true;
        }
        onIssue("external modification preserved at " + wire::pathUtf8(livePath), false);
        return false;
    }
    onIssue("incomplete recovery (restore failed) at " + wire::pathUtf8(livePath), true);
    return false;
}

// W3P5-3: deterministic fallback undo-capture path derived from journal dir name + op index (never random).
fs::path deterministicUndoCapturePath(const fs::path& dest, const fs::path& journalDir, std::size_t opIndex) {
    return dest.parent_path() /
        (".nodetool-mvundo-" + wire::pathUtf8(journalDir.filename()) + "-" + std::to_string(opIndex) + ".tmp");
}

// W3P4-1, W3P4-2, W3P3-3, W3P5-3, W3P5-4, W3P5-5: shared Move destination undo/recovery helper.
// Atomically captures live `dest` into deterministic `destUndoCapturePath` BEFORE inspecting (device, inode) + hash
// so an external replacement between check and unlink/restore is never deleted or overwritten.
bool undoMoveDestination(const fs::path& dest,
                         const fs::path& destUndoCapturePath,
                         const fs::path& journalDir,
                         std::size_t opIndex,
                         bool destExistedBefore,
                         const std::string& destOrigHash,
                         const fs::path& destBackupPath,
                         const fs::path& destCapturedPath,
                         const std::string& origHash,
                         bool hasPlacedProof,
                         std::uint64_t placedDevice,
                         std::uint64_t placedInode,
                         const std::shared_ptr<Hooks>& hooks,
                         const std::function<void(std::string, bool)>& onIssue,
                         bool allowHashOnlyProof = false) {
    // W3P5-5: verify live destination is genuinely absent (not occupied by a concurrent arrival)
    // before marking absence restored.
    const auto verifyDestinationAbsent = [&]() -> bool {
        if (!ensureDurableAbsentFile(dest, hooks)) {
            onIssue("incomplete recovery (parent sync failed) at " + wire::pathUtf8(dest), true);
            return false;
        }
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        if (hooks) hooks->fireOnApplyStep("before_move_undo_absent_verify", dest);
#endif
        const auto postCheck = gapfiles::sha256FileChecked(dest);
        if (postCheck.status != gapfiles::HashStatus::Absent) {
            if (gapfiles::factsOf(dest).has_value()) {
                onIssue("external modification preserved at " + wire::pathUtf8(dest), false);
            } else {
                onIssue("incomplete recovery (cannot verify absence) at " + wire::pathUtf8(dest), true);
            }
            return false;
        }
        return true;
    };

    // W3P5-3 & W3P6-7: always use deterministic stable capture path (never random); for legacy
    // journals validate & durably sync (or rewrite durably) the sidecar + journalDir BEFORE renaming live dest!
    fs::path undoCapture = destUndoCapturePath;
    if (undoCapture.empty()) {
        undoCapture = deterministicUndoCapturePath(dest, journalDir, opIndex);
        const fs::path recPath = undoCaptureRecordPath(journalDir, opIndex);
        UndoCaptureRecord existingRec;
        const PlacedReadStatus recStatus = readUndoCaptureRecord(journalDir, opIndex, existingRec);
        if (recStatus == PlacedReadStatus::Present && existingRec.path == undoCapture) {
            if (!gapfiles::syncFile(recPath) || !gapfiles::syncDirectory(journalDir)) {
                onIssue("incomplete recovery (cannot sync undo capture sidecar) at " + wire::pathUtf8(recPath), true);
                return false;
            }
        } else {
            if (!writeUndoCaptureRecord(journalDir, opIndex, UndoCaptureRecord{undoCapture, false, 0, 0})) {
                onIssue("incomplete recovery (cannot persist undo capture path) at " + wire::pathUtf8(recPath), true);
                return false;
            }
        }
    }

    bool alreadyCaptured = gapfiles::factsOf(undoCapture).has_value();
    if (!alreadyCaptured) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        if (hooks) hooks->fireOnApplyStep("before_move_undo_dest_capture", dest);
#endif
        const gapfiles::PlaceResult cap = gapfiles::moveFileNoOverwrite(dest, undoCapture);
        if (cap == gapfiles::PlaceResult::Missing) {
            if (!destExistedBefore) {
                return verifyDestinationAbsent();
            }
            return restoreIntoVacantPath(dest, destCapturedPath, destBackupPath, destOrigHash, hooks, onIssue);
        }
        if (cap != gapfiles::PlaceResult::Done && cap != gapfiles::PlaceResult::SyncFailed) {
            onIssue("incomplete recovery (destination capture failed) at " + wire::pathUtf8(dest), true);
            return false;
        }
        alreadyCaptured = true;
        // W3P6-3: record captured (device, inode) in undo_capture_op_<i>.json for ownership proof.
        if (const auto capFacts = gapfiles::factsOf(undoCapture); capFacts && capFacts->regular) {
            (void)writeUndoCaptureRecord(journalDir, opIndex,
                                         UndoCaptureRecord{undoCapture, true, capFacts->device, capFacts->inode});
        }
    }

    const auto undoFacts = gapfiles::factsOf(undoCapture);
    const auto undoHash = (undoFacts && undoFacts->regular)
        ? gapfiles::sha256FileChecked(undoCapture)
        : gapfiles::FileHashResult{gapfiles::HashStatus::IoError, {}};

    const bool provenOurs =
        (hasPlacedProof && undoFacts && undoFacts->regular &&
         undoFacts->device == placedDevice && undoFacts->inode == placedInode &&
         undoHash.status == gapfiles::HashStatus::Ok && undoHash.hash == origHash) ||
        (allowHashOnlyProof && !hasPlacedProof && undoFacts && undoFacts->regular &&
         undoHash.status == gapfiles::HashStatus::Ok && undoHash.hash == origHash);

    if (provenOurs) {
        // Dispose ONLY of the verified captured file; never unlink live `dest` by pathname.
        if (!unlinkAndSyncIfPresent(undoCapture)) {
            onIssue("incomplete recovery (unlink/sync failed) at " + wire::pathUtf8(undoCapture), true);
            return false;
        }
        if (!destExistedBefore) {
            return verifyDestinationAbsent();
        }
        return restoreIntoVacantPath(dest, destCapturedPath, destBackupPath, destOrigHash, hooks, onIssue);
    }

    // Not our placed file: if it matches the pre-move destination bytes, restore exclusively & clean up verified capture.
    if (destExistedBefore && undoHash.status == gapfiles::HashStatus::Ok && undoHash.hash == destOrigHash) {
        const gapfiles::PlaceResult res = ensureParentDir(dest)
            ? gapfiles::moveFileNoOverwrite(undoCapture, dest)
            : gapfiles::PlaceResult::Failed;
        if (res == gapfiles::PlaceResult::Done) {
            if (!ensureDurableRestoredFile(dest, hooks)) {
                onIssue("incomplete recovery (sync failed) at " + wire::pathUtf8(dest), true);
                return false;
            }
            const auto disp = disposeCapturedIfMatches(destCapturedPath, destOrigHash);
            if (disp == CaptureDisposeResult::Divergent) {
                onIssue("divergent captured destination preserved at " + wire::pathUtf8(destCapturedPath), false);
                return false;
            }
            if (disp == CaptureDisposeResult::Failed) {
                onIssue("incomplete recovery (captured cleanup failed) at " + wire::pathUtf8(destCapturedPath), true);
                return false;
            }
            return true;
        }
        if (res == gapfiles::PlaceResult::Exists) {
            onIssue("external modification preserved during move rollback/recovery at " + wire::pathUtf8(dest), false);
            return false;
        }
        onIssue("incomplete recovery (restore failed) at " + wire::pathUtf8(dest), true);
        return false;
    }

    // External file or divergent modification: restore exclusively without overwriting a newer arrival,
    // record non-fatal conflict, and retain journal!
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (hooks) hooks->fireOnApplyStep("before_move_undo_mismatch_restore", dest);
#endif
    const gapfiles::PlaceResult res = ensureParentDir(dest)
        ? gapfiles::moveFileNoOverwrite(undoCapture, dest)
        : gapfiles::PlaceResult::Failed;
    if (res == gapfiles::PlaceResult::Done || res == gapfiles::PlaceResult::Exists) {
        if (undoHash.status == gapfiles::HashStatus::IoError) {
            onIssue("incomplete recovery (unreadable file) at " + wire::pathUtf8(dest), true);
        } else {
            onIssue("external modification preserved during rollback/recovery at " + wire::pathUtf8(dest), false);
        }
        return false;
    }
    onIssue("incomplete recovery (restore failed) at " + wire::pathUtf8(dest), true);
    return false;
}

} // namespace

std::optional<WireError> PreparedBatch::apply() {
    for (std::size_t i = 0; i < m_entries.size(); ++i) {
        Entry& entry = m_entries[i];
        if (m_hooks) m_hooks->recordTrace("op.write:" + std::to_string(i));
        const std::size_t touchedCount = i + 1;
        bool ok = false;
        if (entry.kind == FileOp::Kind::Publish) {
            // FS-13: atomically capture & verify expected target BEFORE staging/placing, and stage
            // into a private 0700 dir with placed_op_<i>.json identity proof (matching Move's pattern).
            if (entry.checkExpectHash && !entry.expectAbsent) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                if (m_hooks) m_hooks->fireOnApplyStep("before_publish_capture", entry.target);
#endif
                gapfiles::PlaceResult targetCap = gapfiles::moveFileNoOverwrite(entry.target, entry.capturedPath);
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                if (targetCap == gapfiles::PlaceResult::Done && m_hooks && m_hooks->consumeFailOp("publish_capture_sync_dir")) {
                    targetCap = gapfiles::PlaceResult::SyncFailed;
                }
#endif
                if (targetCap == gapfiles::PlaceResult::Missing) {
                    const bool restored = undoRange(i);
                    m_applied = 0;
                    if (restored) (void)cleanupJournalDir();
                    return WireError::make(ErrorCode::FileChanged,
                                           "file changed on disk at " + wire::pathUtf8(entry.target),
                                           {{"path", wire::pathUtf8(entry.target)},
                                            {"actualHash", nullptr},
                                            {"operand", "target"}});
                }
                if (targetCap == gapfiles::PlaceResult::SyncFailed) {
                    entry.destCaptured = true;
                    const bool restored = undoRange(touchedCount);
                    m_applied = 0;
                    if (restored) (void)cleanupJournalDir();
                    return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
                }
                if (targetCap != gapfiles::PlaceResult::Done) {
                    const bool restored = undoRange(i);
                    m_applied = 0;
                    if (restored) (void)cleanupJournalDir();
                    return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
                }
                entry.destCaptured = true;

                const auto capFacts = gapfiles::factsOf(entry.capturedPath);
                const auto capHash = (capFacts && capFacts->regular)
                    ? gapfiles::sha256FileChecked(entry.capturedPath)
                    : gapfiles::FileHashResult{gapfiles::HashStatus::IoError, {}};
                if (capHash.status != gapfiles::HashStatus::Ok || capHash.hash != entry.expectHash) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                    if (m_hooks) m_hooks->fireOnApplyStep("before_publish_mismatch_restore", entry.target);
#endif
                    const gapfiles::PlaceResult restoreRes =
                        ensureParentDir(entry.target)
                            ? gapfiles::moveFileNoOverwrite(entry.capturedPath, entry.target)
                            : gapfiles::PlaceResult::Failed;
                    bool canCleanJournal = (restoreRes == gapfiles::PlaceResult::Done);
                    if (restoreRes == gapfiles::PlaceResult::Exists) {
                        if (m_hooks) {
                            m_hooks->recordConflict("external modification preserved during publish conflict restore at " +
                                                    wire::pathUtf8(entry.target));
                        }
                        canCleanJournal = false;
                    }
                    const bool earlierRestored = undoRange(i);
                    m_applied = 0;
                    if (canCleanJournal && earlierRestored) (void)cleanupJournalDir();
                    std::optional<std::string> reportedHash;
                    if (restoreRes == gapfiles::PlaceResult::Exists) {
                        reportedHash = gapfiles::sha256File(entry.target);
                    } else if (capHash.status == gapfiles::HashStatus::Ok) {
                        reportedHash = capHash.hash;
                    }
                    return WireError::make(ErrorCode::FileChanged,
                                           "file changed on disk at " + wire::pathUtf8(entry.target),
                                           {{"path", wire::pathUtf8(entry.target)},
                                            {"actualHash", reportedHash ? Json(*reportedHash) : Json(nullptr)},
                                            {"operand", "target"}});
                }
            }

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (m_hooks) m_hooks->fireOnApplyStep("before_publish_place", entry.target);
#endif
            if (!ensureParentDir(entry.target)) {
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            }

            const gapfiles::Created dirCreated = gapfiles::makePrivateDirectory(entry.destStageDir);
            if (dirCreated == gapfiles::Created::Exists) {
                entry.stageDirCreatedByUs = false;
                entry.stageCreatedByUs = false;
                entry.stageCollision = true;
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch stage dir collision at " + wire::pathUtf8(entry.destStageDir));
            }
            if (dirCreated != gapfiles::Created::Done || !gapfiles::syncDirectory(entry.destStageDir.parent_path())) {
                if (dirCreated == gapfiles::Created::Done) entry.stageDirCreatedByUs = true;
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            }
            entry.stageDirCreatedByUs = true;

            const gapfiles::StageCopyResult stageRes = gapfiles::stageFileCopyToPathDurable(
                entry.stagedCopy, entry.destStagePath,
                [&](const gapfiles::FileFacts& createdFacts) -> bool {
                    if (!writeStageRecord(m_journalDir, i,
                                          StageOwnershipRecord{createdFacts.device, createdFacts.inode,
                                                               entry.destStagePath, entry.destStageDir})) {
                        return false;
                    }
                    entry.stageCreatedByUs = true;
                    entry.stageDevice = createdFacts.device;
                    entry.stageInode = createdFacts.inode;
                    return true;
                });
            if (stageRes.status == gapfiles::StageCopyStatus::Exists) {
                entry.stageCreatedByUs = false;
                entry.stageCollision = true;
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch stage path collision at " + wire::pathUtf8(entry.destStagePath));
            }
            if (stageRes.status != gapfiles::StageCopyStatus::Done || stageRes.sha256 != entry.newHash) {
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            }
            const gapfiles::FileFacts& tempFacts = stageRes.facts;
            if (!writePlacedRecord(m_journalDir, i, PlacedRecord{tempFacts.device, tempFacts.inode, entry.newHash, entry.destStagePath})) {
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            }
            if (!matchesPlacedIdentity(entry.destStagePath, entry.stageDevice, entry.stageInode)) {
                emitLiveConflict(m_hooks, "stage file identity changed before placement at " + wire::pathUtf8(entry.destStagePath));
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch stage identity mismatch at " + wire::pathUtf8(entry.destStagePath));
            }

            const bool useExclusivePlace = entry.expectAbsent || entry.checkExpectHash;
            gapfiles::PlaceResult placed = useExclusivePlace
                ? gapfiles::moveFileNoOverwrite(entry.destStagePath, entry.target)
                : gapfiles::replaceFileDurable(entry.destStagePath, entry.target);
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (placed == gapfiles::PlaceResult::Done && m_hooks && m_hooks->consumeFailOp("publish_place_sync_dir")) {
                placed = gapfiles::PlaceResult::SyncFailed;
            }
#endif
            if (placed == gapfiles::PlaceResult::Exists) {
                const auto recordConflict = [this](std::string msg, bool) {
                    emitLiveConflict(m_hooks, std::move(msg));
                };
                bool stageCleaned = cleanupOwnedStagePath(
                    entry.destStagePath, entry.destStageDir, entry.stageCreatedByUs,
                    entry.stageDevice, entry.stageInode, entry.stageDirCreatedByUs,
                    recordConflict, m_hooks);
                if (stageCleaned) {
                    if (!gapfiles::unlinkFile(stageRecordPath(m_journalDir, i)) ||
                        !gapfiles::unlinkFile(placedRecordPath(m_journalDir, i)) ||
                        !gapfiles::syncDirectory(m_journalDir)) {
                        stageCleaned = false;
                    }
                }
                if (entry.destCaptured) {
                    emitLiveConflict(m_hooks, "external modification preserved during publish placement at " +
                                                  wire::pathUtf8(entry.target));
                }
                const bool earlierRestored = undoRange(i);
                m_applied = 0;
                if (stageCleaned && !entry.destCaptured && earlierRestored) (void)cleanupJournalDir();
                const auto actualTarget = gapfiles::sha256File(entry.target);
                return WireError::make(ErrorCode::FileChanged,
                                       "file exists at " + wire::pathUtf8(entry.target),
                                       {{"path", wire::pathUtf8(entry.target)},
                                        {"actualHash", actualTarget ? Json(*actualTarget) : Json(nullptr)},
                                        {"operand", "target"}});
            }
            if (placed == gapfiles::PlaceResult::SyncFailed) {
                entry.destPlaced = true;
                entry.destPlacedDevice = tempFacts.device;
                entry.destPlacedInode = tempFacts.inode;
                ok = false;
            } else if (placed != gapfiles::PlaceResult::Done) {
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            } else {
                entry.destPlaced = true;
                entry.destPlacedDevice = tempFacts.device;
                entry.destPlacedInode = tempFacts.inode;
                (void)removeEmptyDirAndSync(entry.destStageDir);
                ok = true;
                if (m_hooks && m_hooks->consumeFailOp("sync_dir")) ok = false;
            }
        } else if (entry.kind == FileOp::Kind::Move) {
            // W3P4-3: atomically capture Move source BEFORE copying/placing so an external edit
            // to source after copy never commits stale bytes or gets deleted by a trailing unlink.
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (m_hooks) m_hooks->fireOnApplyStep("before_move_src_capture", entry.target);
#endif
            gapfiles::PlaceResult srcCap = gapfiles::moveFileNoOverwrite(entry.target, entry.srcCapturedPath);
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (srcCap == gapfiles::PlaceResult::Done && m_hooks && m_hooks->consumeFailOp("src_capture_sync_dir")) {
                srcCap = gapfiles::PlaceResult::SyncFailed;
            }
#endif
            if (srcCap == gapfiles::PlaceResult::Missing) {
                const bool restored = undoRange(i);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::FileChanged,
                                       "file changed on disk at " + wire::pathUtf8(entry.target),
                                       {{"path", wire::pathUtf8(entry.target)},
                                        {"actualHash", nullptr},
                                        {"operand", "source"}});
            }
            if (srcCap == gapfiles::PlaceResult::SyncFailed) {
                entry.srcCaptured = true;
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            }
            if (srcCap != gapfiles::PlaceResult::Done) {
                const bool restored = undoRange(i);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            }
            entry.srcCaptured = true;

            const auto srcCapFacts = gapfiles::factsOf(entry.srcCapturedPath);
            const auto srcCapHash = (srcCapFacts && srcCapFacts->regular)
                ? gapfiles::sha256FileChecked(entry.srcCapturedPath)
                : gapfiles::FileHashResult{gapfiles::HashStatus::IoError, {}};
            if (srcCapHash.status != gapfiles::HashStatus::Ok || srcCapHash.hash != entry.origHash) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                if (m_hooks) m_hooks->fireOnApplyStep("before_move_src_mismatch_restore", entry.target);
#endif
                const gapfiles::PlaceResult restoreRes =
                    ensureParentDir(entry.target)
                        ? gapfiles::moveFileNoOverwrite(entry.srcCapturedPath, entry.target)
                        : gapfiles::PlaceResult::Failed;
                bool canCleanJournal = (restoreRes == gapfiles::PlaceResult::Done);
                if (restoreRes == gapfiles::PlaceResult::Exists) {
                    if (m_hooks) {
                        m_hooks->recordConflict("external modification preserved during move source conflict restore at " +
                                                wire::pathUtf8(entry.target));
                    }
                    canCleanJournal = false;
                }
                const bool earlierRestored = undoRange(i);
                m_applied = 0;
                if (canCleanJournal && earlierRestored) (void)cleanupJournalDir();
                std::optional<std::string> reportedHash;
                if (restoreRes == gapfiles::PlaceResult::Exists) {
                    reportedHash = gapfiles::sha256File(entry.target);
                } else if (srcCapHash.status == gapfiles::HashStatus::Ok) {
                    reportedHash = srcCapHash.hash;
                }
                return WireError::make(ErrorCode::FileChanged,
                                       "file changed on disk at " + wire::pathUtf8(entry.target),
                                       {{"path", wire::pathUtf8(entry.target)},
                                        {"actualHash", reportedHash ? Json(*reportedHash) : Json(nullptr)},
                                        {"operand", "source"}});
            }

            const auto restoreCapturedSrcNoOverwrite = [&]() -> bool {
                if (!ensureParentDir(entry.target)) return false;
                const gapfiles::PlaceResult r = gapfiles::moveFileNoOverwrite(entry.srcCapturedPath, entry.target);
                if (r == gapfiles::PlaceResult::Done) return true;
                if (r == gapfiles::PlaceResult::Exists) {
                    const auto cur = gapfiles::sha256FileChecked(entry.target);
                    if (cur.status == gapfiles::HashStatus::Ok && cur.hash == entry.origHash &&
                        ensureDurableRestoredFile(entry.target, m_hooks)) {
                        return disposeCapturedIfMatches(entry.srcCapturedPath, entry.origHash) == CaptureDisposeResult::Clean;
                    }
                    if (m_hooks) {
                        m_hooks->recordConflict("external modification preserved during move source restore at " +
                                                wire::pathUtf8(entry.target));
                    }
                }
                return false;
            };

            // W3P3-4(b): if Move specifies a non-null string expectDestHash, atomically capture the
            // existing destination first, verify its SHA-256 matches expectDestHash, and then place
            // the moved file with atomic no-overwrite placement (eliminating prepare->apply TOCTOU).
            if (entry.checkExpectDestHash && !entry.expectDestAbsent) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                if (m_hooks) m_hooks->fireOnApplyStep("before_move_dest_capture", entry.destination);
#endif
                gapfiles::PlaceResult destCap = gapfiles::moveFileNoOverwrite(entry.destination, entry.destCapturedPath);
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                if (destCap == gapfiles::PlaceResult::Done && m_hooks && m_hooks->consumeFailOp("dest_capture_sync_dir")) {
                    destCap = gapfiles::PlaceResult::SyncFailed;
                }
#endif
                if (destCap == gapfiles::PlaceResult::Missing) {
                    const bool srcRestored = restoreCapturedSrcNoOverwrite();
                    const bool earlierRestored = undoRange(i);
                    m_applied = 0;
                    if (srcRestored && earlierRestored) (void)cleanupJournalDir();
                    return WireError::make(ErrorCode::FileChanged,
                                           "file changed on disk at " + wire::pathUtf8(entry.destination),
                                           {{"path", wire::pathUtf8(entry.destination)},
                                            {"actualHash", nullptr},
                                            {"operand", "destination"}});
                }
                if (destCap == gapfiles::PlaceResult::SyncFailed) {
                    // W3P3-2(a): capture mutated namespace on disk; undoRange(touchedCount) restores & retains journal if needed.
                    entry.destCaptured = true;
                    const bool restored = undoRange(touchedCount);
                    m_applied = 0;
                    if (restored) (void)cleanupJournalDir();
                    return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
                }
                if (destCap != gapfiles::PlaceResult::Done) {
                    const bool restored = undoRange(touchedCount);
                    m_applied = 0;
                    if (restored) (void)cleanupJournalDir();
                    return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
                }
                entry.destCaptured = true;

                const auto capFacts = gapfiles::factsOf(entry.destCapturedPath);
                const auto capHash = (capFacts && capFacts->regular)
                    ? gapfiles::sha256FileChecked(entry.destCapturedPath)
                    : gapfiles::FileHashResult{gapfiles::HashStatus::IoError, {}};
                if (capHash.status != gapfiles::HashStatus::Ok || capHash.hash != entry.expectDestHash) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                    if (m_hooks) m_hooks->fireOnApplyStep("before_move_dest_mismatch_restore", entry.destination);
#endif
                    const gapfiles::PlaceResult restoreRes =
                        ensureParentDir(entry.destination)
                            ? gapfiles::moveFileNoOverwrite(entry.destCapturedPath, entry.destination)
                            : gapfiles::PlaceResult::Failed;
                    bool canCleanJournal = (restoreRes == gapfiles::PlaceResult::Done);
                    if (restoreRes == gapfiles::PlaceResult::Exists) {
                        if (m_hooks) {
                            m_hooks->recordConflict("external modification preserved during move destination conflict restore at " +
                                                    wire::pathUtf8(entry.destination));
                        }
                        canCleanJournal = false;
                    }
                    const bool srcRestored = restoreCapturedSrcNoOverwrite();
                    const bool earlierRestored = undoRange(i);
                    m_applied = 0;
                    if (canCleanJournal && srcRestored && earlierRestored) (void)cleanupJournalDir();
                    std::optional<std::string> reportedHash;
                    if (restoreRes == gapfiles::PlaceResult::Exists) {
                        reportedHash = gapfiles::sha256File(entry.destination);
                    } else if (capHash.status == gapfiles::HashStatus::Ok) {
                        reportedHash = capHash.hash;
                    }
                    return WireError::make(ErrorCode::FileChanged,
                                           "file changed on disk at " + wire::pathUtf8(entry.destination),
                                           {{"path", wire::pathUtf8(entry.destination)},
                                            {"actualHash", reportedHash ? Json(*reportedHash) : Json(nullptr)},
                                            {"operand", "destination"}});
                }
            }

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (m_hooks) m_hooks->fireOnApplyStep("before_move_place", entry.destination);
#endif
            if (!ensureParentDir(entry.destination)) {
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            }

            // W3P6-1: create daemon-owned private 0700 per-batch hidden staging directory exclusively!
            const gapfiles::Created dirCreated = gapfiles::makePrivateDirectory(entry.destStageDir);
            if (dirCreated == gapfiles::Created::Exists) {
                entry.stageDirCreatedByUs = false;
                entry.stageCreatedByUs = false;
                entry.stageCollision = true;
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch stage dir collision at " + wire::pathUtf8(entry.destStageDir));
            }
            if (dirCreated != gapfiles::Created::Done || !gapfiles::syncDirectory(entry.destStageDir.parent_path())) {
                if (dirCreated == gapfiles::Created::Done) entry.stageDirCreatedByUs = true;
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            }
            entry.stageDirCreatedByUs = true;

            // W3P4-3, W3P4-4, W3P5-1, W3P5-2 & W3P6-1: copy from captured source into deterministic journaled
            // `entry.destStagePath` inside the private 0700 dir with immediate durable ownership recording
            // (`stage_op_<i>.json`) upon O_EXCL/CREATE_NEW creation and hash verification of the exact staged bytes!
            const gapfiles::StageCopyResult stageRes = gapfiles::stageFileCopyToPathDurable(
                entry.srcCapturedPath, entry.destStagePath,
                [&](const gapfiles::FileFacts& createdFacts) -> bool {
                    if (!writeStageRecord(m_journalDir, i,
                                          StageOwnershipRecord{createdFacts.device, createdFacts.inode,
                                                               entry.destStagePath, entry.destStageDir})) {
                        return false;
                    }
                    entry.stageCreatedByUs = true;
                    entry.stageDevice = createdFacts.device;
                    entry.stageInode = createdFacts.inode;
                    return true;
                });
            if (stageRes.status == gapfiles::StageCopyStatus::Exists) {
                // W3P5-1: pre-existing foreign file occupies destStagePath! Do NOT unlink it; preserve & retain journal.
                entry.stageCreatedByUs = false;
                entry.stageCollision = true;
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch stage path collision at " + wire::pathUtf8(entry.destStagePath));
            }
            if (stageRes.status != gapfiles::StageCopyStatus::Done) {
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            }
            // W3P5-2, W3P6-4 & W3P6-5: an editor holding an open fd to the source inode may have written
            // after capture verification; reject any mismatch in exact staged bytes as file_changed
            // (operand="source"), keeping stage_op_<i>.json if stage cleanup fails, and using
            // restoreIntoVacantPath for BOTH source and destination so divergent bytes retain journal+backups!
            if (stageRes.sha256 != entry.origHash) {
                const auto recordMismatchIssue = [this](std::string msg, bool) {
                    emitLiveConflict(m_hooks, std::move(msg));
                };
                bool stageCleaned = cleanupOwnedStagePath(
                    entry.destStagePath, entry.destStageDir, entry.stageCreatedByUs,
                    entry.stageDevice, entry.stageInode, entry.stageDirCreatedByUs,
                    recordMismatchIssue, m_hooks);
                if (stageCleaned) {
                    if (!gapfiles::unlinkFile(stageRecordPath(m_journalDir, i)) || !gapfiles::syncDirectory(m_journalDir)) {
                        stageCleaned = false;
                    }
                }
                bool destRestored = true;
                if (entry.destCaptured) {
                    destRestored = restoreIntoVacantPath(
                        entry.destination, entry.destCapturedPath, entry.destBackupPath,
                        entry.destOrigHash, m_hooks, recordMismatchIssue);
                }
                const bool srcRestored = restoreIntoVacantPath(
                    entry.target, entry.srcCapturedPath, entry.backupPath,
                    entry.origHash, m_hooks, recordMismatchIssue);
                const bool earlierRestored = undoRange(i);
                m_applied = 0;
                if (stageCleaned && destRestored && srcRestored && earlierRestored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::FileChanged,
                                       "file changed on disk at " + wire::pathUtf8(entry.target),
                                       {{"path", wire::pathUtf8(entry.target)},
                                        {"actualHash", stageRes.sha256},
                                        {"operand", "source"}});
            }
            const gapfiles::FileFacts& tempFacts = stageRes.facts;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (m_hooks) m_hooks->fireOnApplyStep("after_move_stage_before_placed_record", entry.destStagePath);
#endif
            if (!writePlacedRecord(m_journalDir, i, PlacedRecord{tempFacts.device, tempFacts.inode, entry.origHash, entry.destStagePath})) {
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            }

            // W3P6-1: re-verify stage (device, inode) identity right before placement.
            if (!matchesPlacedIdentity(entry.destStagePath, entry.stageDevice, entry.stageInode)) {
                emitLiveConflict(m_hooks, "stage file identity changed before placement at " + wire::pathUtf8(entry.destStagePath));
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch stage identity mismatch at " + wire::pathUtf8(entry.destStagePath));
            }

            const bool useExclusivePlace = entry.expectDestAbsent || entry.checkExpectDestHash;
            gapfiles::PlaceResult placed = useExclusivePlace
                ? gapfiles::moveFileNoOverwrite(entry.destStagePath, entry.destination)
                : gapfiles::replaceFileDurable(entry.destStagePath, entry.destination);
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (placed == gapfiles::PlaceResult::Done && m_hooks && m_hooks->consumeFailOp("move_place_sync_dir")) {
                placed = gapfiles::PlaceResult::SyncFailed;
            }
#endif
            if (placed == gapfiles::PlaceResult::Exists) {
                const auto recordConflict = [this](std::string msg, bool) {
                    emitLiveConflict(m_hooks, std::move(msg));
                };
                // W3P6-4: keep stage_op_<i>.json & placed_op_<i>.json unless stage removal + sync succeed!
                bool stageCleaned = cleanupOwnedStagePath(
                    entry.destStagePath, entry.destStageDir, entry.stageCreatedByUs,
                    entry.stageDevice, entry.stageInode, entry.stageDirCreatedByUs,
                    recordConflict, m_hooks);
                if (stageCleaned) {
                    if (!gapfiles::unlinkFile(stageRecordPath(m_journalDir, i)) ||
                        !gapfiles::unlinkFile(placedRecordPath(m_journalDir, i)) ||
                        !gapfiles::syncDirectory(m_journalDir)) {
                        stageCleaned = false;
                    }
                }
                // Concurrent arrival at destination: never overwrite or unlink destination!
                if (entry.destCaptured) {
                    emitLiveConflict(m_hooks, "external modification preserved during move placement at " +
                                                  wire::pathUtf8(entry.destination));
                }
                const bool srcRestored = restoreIntoVacantPath(
                    entry.target, entry.srcCapturedPath, entry.backupPath,
                    entry.origHash, m_hooks, recordConflict);
                const bool earlierRestored = undoRange(i);
                m_applied = 0;
                if (stageCleaned && !entry.destCaptured && srcRestored && earlierRestored) (void)cleanupJournalDir();
                const auto actualDest = gapfiles::sha256File(entry.destination);
                return WireError::make(ErrorCode::FileChanged,
                                       "file exists at " + wire::pathUtf8(entry.destination),
                                       {{"path", wire::pathUtf8(entry.destination)},
                                        {"actualHash", actualDest ? Json(*actualDest) : Json(nullptr)},
                                        {"operand", "destination"}});
            }
            if (placed == gapfiles::PlaceResult::SyncFailed) {
                // W3P3-2(a): destination WAS placed on disk; undoRange(touchedCount) cleans it up or retains journal.
                entry.destPlaced = true;
                entry.destPlacedDevice = tempFacts.device;
                entry.destPlacedInode = tempFacts.inode;
                ok = false;
            } else if (placed != gapfiles::PlaceResult::Done) {
                const bool restored = undoRange(touchedCount);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            } else {
                entry.destPlaced = true;
                entry.destPlacedDevice = tempFacts.device;
                entry.destPlacedInode = tempFacts.inode;
                // Stage file was moved into destination; remove our now-empty private 0700 stage dir cleanly.
                (void)removeEmptyDirAndSync(entry.destStageDir);
                ok = true;
            }

            if (ok) {
                // Source pathname was already atomically captured into srcCapturedPath in Step 1;
                // never unlink live entry.target by pathname. Test fault hooks remain honored.
                if (m_hooks && (m_hooks->consumeFailOp("unlink") || m_hooks->consumeFailOp("sync_dir"))) {
                    ok = false;
                }
            }
        } else if (entry.kind == FileOp::Kind::Remove) {
            // W3P2-3 & W3P3-2: atomically capture target via exclusive same-dir rename before hash
            // verification and commit so an external replacement is never blindly unlinked.
            if (m_hooks && m_hooks->consumeFailOp("unlink")) {
                const bool restored = undoRange(i);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            }
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (m_hooks) m_hooks->fireOnApplyStep("before_remove_capture", entry.target);
#endif
            gapfiles::PlaceResult captured = gapfiles::moveFileNoOverwrite(entry.target, entry.capturedPath);
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (captured == gapfiles::PlaceResult::Done && m_hooks && m_hooks->consumeFailOp("capture_sync_dir")) {
                captured = gapfiles::PlaceResult::SyncFailed;
            }
#endif
            if (captured == gapfiles::PlaceResult::Missing) {
                const bool restored = undoRange(i);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::FileChanged,
                                       "file changed on disk at " + wire::pathUtf8(entry.target),
                                       {{"path", wire::pathUtf8(entry.target)},
                                        {"actualHash", nullptr},
                                        {"operand", "target"}});
            }
            if (captured == gapfiles::PlaceResult::SyncFailed) {
                // W3P3-2(a): capture mutated namespace on disk; undoRange(touchedCount) restores & retains journal if needed.
                entry.removeCaptured = true;
                ok = false;
            } else if (captured != gapfiles::PlaceResult::Done) {
                const bool restored = undoRange(i);
                m_applied = 0;
                if (restored) (void)cleanupJournalDir();
                return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
            } else {
                entry.removeCaptured = true;

                const auto capFacts = gapfiles::factsOf(entry.capturedPath);
                const auto capHash = (capFacts && capFacts->regular)
                    ? gapfiles::sha256FileChecked(entry.capturedPath)
                    : gapfiles::FileHashResult{gapfiles::HashStatus::IoError, {}};
                if (capHash.status != gapfiles::HashStatus::Ok || capHash.hash != entry.origHash) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
                    if (m_hooks) m_hooks->fireOnApplyStep("before_remove_mismatch_restore", entry.target);
#endif
                    // Restore captured external replacement back to target WITHOUT overwriting any newer arrival.
                    const gapfiles::PlaceResult restoreRes =
                        ensureParentDir(entry.target)
                            ? gapfiles::moveFileNoOverwrite(entry.capturedPath, entry.target)
                            : gapfiles::PlaceResult::Failed;
                    bool canCleanJournal = (restoreRes == gapfiles::PlaceResult::Done);
                    if (restoreRes == gapfiles::PlaceResult::Exists) {
                        if (m_hooks) {
                            m_hooks->recordConflict("external modification preserved during remove conflict restore at " +
                                                    wire::pathUtf8(entry.target));
                        }
                        canCleanJournal = false;
                    }
                    const bool earlierRestored = undoRange(i);
                    m_applied = 0;
                    if (canCleanJournal && earlierRestored) (void)cleanupJournalDir();
                    std::optional<std::string> reportedHash;
                    if (restoreRes == gapfiles::PlaceResult::Exists) {
                        reportedHash = gapfiles::sha256File(entry.target);
                    } else if (capHash.status == gapfiles::HashStatus::Ok) {
                        reportedHash = capHash.hash;
                    }
                    return WireError::make(ErrorCode::FileChanged,
                                           "file changed on disk at " + wire::pathUtf8(entry.target),
                                           {{"path", wire::pathUtf8(entry.target)},
                                            {"actualHash", reportedHash ? Json(*reportedHash) : Json(nullptr)},
                                            {"operand", "target"}});
                }

                ok = true;
                if (m_hooks && m_hooks->consumeFailOp("sync_dir")) ok = false;
            }
        }
        if (!ok) {
            const bool restored = undoRange(touchedCount);
            m_applied = 0;
            if (restored) (void)cleanupJournalDir();
            return WireError::make(ErrorCode::Internal, "file batch operation " + std::to_string(i) + " failed");
        }
        m_applied = touchedCount;
        if (m_hooks) m_hooks->recordTrace("op.sync:" + std::to_string(i));
        maybeCrash(m_hooks, "after_op:" + std::to_string(i));
    }
    return std::nullopt;
}

void PreparedBatch::beforeCommit() {
    if (m_hooks) m_hooks->recordTrace("sqlite.commit.begin");
    maybeCrash(m_hooks, "before_commit");
}

bool PreparedBatch::afterDurableCommit(sqlite3* db, bool deletePrivateMutationRow) {
    if (m_hooks) m_hooks->recordTrace("sqlite.commit.durable");
    maybeCrash(m_hooks, "after_commit");

    if (m_hooks) m_hooks->recordTrace("journal.cleanup.begin");
    bool stagedClean = true;
    const auto recordCommitIssue = [this](std::string msg, bool) {
        emitLiveConflict(m_hooks, std::move(msg));
    };
    for (std::size_t i = 0; i < m_entries.size(); ++i) {
        const Entry& entry = m_entries[i];
        if (!entry.origStagedPart.empty() && !gapfiles::unlinkFile(entry.origStagedPart)) {
            stagedClean = false;
        }
        if (!entry.origStagedJson.empty() && !gapfiles::unlinkFile(entry.origStagedJson)) {
            stagedClean = false;
        }
        // W3P5-2 & W3P6-2: re-verify captured files match expected original SHA-256 before unlinking at commit;
        // preserve & report any post-capture divergent write (e.g. via an open fd) instead of unlinking!
        if (!entry.capturedPath.empty()) {
            const auto disp = disposeCapturedIfMatches(entry.capturedPath, entry.origHash);
            if (disp != CaptureDisposeResult::Clean) {
                if (disp == CaptureDisposeResult::Divergent) {
                    emitLiveConflict(m_hooks, "divergent captured file preserved at commit: " + wire::pathUtf8(entry.capturedPath));
                }
                stagedClean = false;
            }
        }
        if (!entry.srcCapturedPath.empty()) {
            const auto disp = disposeCapturedIfMatches(entry.srcCapturedPath, entry.origHash);
            if (disp != CaptureDisposeResult::Clean) {
                if (disp == CaptureDisposeResult::Divergent) {
                    emitLiveConflict(m_hooks, "divergent captured source preserved at commit: " + wire::pathUtf8(entry.srcCapturedPath));
                }
                stagedClean = false;
            }
        }
        if (!entry.destCapturedPath.empty()) {
            const auto disp = disposeCapturedIfMatches(entry.destCapturedPath, entry.destOrigHash);
            if (disp != CaptureDisposeResult::Clean) {
                if (disp == CaptureDisposeResult::Divergent) {
                    emitLiveConflict(m_hooks, "divergent captured destination preserved at commit: " + wire::pathUtf8(entry.destCapturedPath));
                }
                stagedClean = false;
            }
        }
        if (!cleanupOwnedStagePath(entry.destStagePath, entry.destStageDir, entry.stageCreatedByUs,
                                   entry.stageDevice, entry.stageInode, entry.stageDirCreatedByUs,
                                   recordCommitIssue, m_hooks)) {
            stagedClean = false;
        }
        // W3P6-3: NEVER unlink destUndoCapturePath at commit unless an undo-capture sidecar proves ownership + verified hash!
        if (!entry.destUndoCapturePath.empty()) {
            const std::string& altUndoHash = (entry.kind == FileOp::Kind::Publish) ? entry.newHash : entry.destOrigHash;
            const auto disp = cleanupCommittedUndoCapture(
                entry.destUndoCapturePath, m_journalDir, i, entry.origHash, altUndoHash);
            if (disp != CaptureDisposeResult::Clean) {
                if (disp == CaptureDisposeResult::Divergent) {
                    emitLiveConflict(m_hooks, "unowned or divergent file preserved at undo capture path: " +
                                                  wire::pathUtf8(entry.destUndoCapturePath));
                }
                stagedClean = false;
            }
        }
        if (!entry.stagedHandle.empty() && m_stagedRegistry.consume) {
            m_stagedRegistry.consume(entry.stagedHandle);
        }
    }
    if (!stagedClean) {
        emitLiveConflict(m_hooks, "incomplete staged-file cleanup at " + wire::pathUtf8(m_journalDir));
        return false;
    }
    const bool cleaned = cleanupJournalDir();
    if (!cleaned) {
        emitLiveConflict(m_hooks, "incomplete journal cleanup at " + wire::pathUtf8(m_journalDir));
        return false;
    }
    if (m_hooks) m_hooks->recordTrace("journal.cleanup.sync");

    if (deletePrivateMutationRow && db != nullptr) {
        savesql::Statement del(db, "DELETE FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ?");
        (void)del.text(m_mutationKind).text(m_mutationDocId).text(m_mutationId).done();
    }
    return true;
}

void PreparedBatch::rollbackApplied() {
    const bool restored = undoRange(m_applied);
    m_applied = 0;
    if (restored) (void)cleanupJournalDir();
}

bool PreparedBatch::undoRange(std::size_t count) {
    bool allOk = true;
    const auto recordUndoIssue = [this](std::string msg, bool) {
        emitLiveConflict(m_hooks, std::move(msg));
    };
    for (std::size_t i = count; i-- > 0;) {
        const Entry& entry = m_entries[i];
        if (entry.kind == FileOp::Kind::Publish) {
            // FS-13: clean owned stage path/dir, then atomically capture target and verify
            // placed (device, inode) + newHash before unlinking or restoring original bytes.
            if (entry.stageCollision) {
                recordUndoIssue("pre-existing entry preserved at stage path " + wire::pathUtf8(entry.destStagePath), false);
                allOk = false;
            } else if (!cleanupOwnedStagePath(entry.destStagePath, entry.destStageDir, entry.stageCreatedByUs,
                                              entry.stageDevice, entry.stageInode, entry.stageDirCreatedByUs,
                                              recordUndoIssue, m_hooks)) {
                allOk = false;
            }
            if (!undoMoveDestination(entry.target, entry.destUndoCapturePath, m_journalDir, i,
                                     entry.existedBefore, entry.origHash, entry.backupPath,
                                     entry.capturedPath, entry.newHash, entry.destPlaced,
                                     entry.destPlacedDevice, entry.destPlacedInode, m_hooks, recordUndoIssue)) {
                allOk = false;
            }
        } else if (entry.kind == FileOp::Kind::Move) {
            // W3P5-1 & W3P6-1: unlink destStagePath/destStageDir ONLY if created by us and (device, inode) matches!
            if (entry.stageCollision) {
                recordUndoIssue("pre-existing entry preserved at stage path " + wire::pathUtf8(entry.destStagePath), false);
                allOk = false;
            } else if (!cleanupOwnedStagePath(entry.destStagePath, entry.destStageDir, entry.stageCreatedByUs,
                                              entry.stageDevice, entry.stageInode, entry.stageDirCreatedByUs,
                                              recordUndoIssue, m_hooks)) {
                allOk = false;
            }

            // W3P4-3, W3P4-2 & W3P5-4: restore Move source exclusively from srcCapturedPath/backupPath without
            // overwriting newer arrivals, never unlinking a divergent capture, and retaining journal on divergence.
            const auto curSrc = gapfiles::sha256FileChecked(entry.target);
            if (curSrc.status == gapfiles::HashStatus::Absent) {
                if (!restoreIntoVacantPath(entry.target, entry.srcCapturedPath, entry.backupPath,
                                           entry.origHash, m_hooks, recordUndoIssue)) {
                    allOk = false;
                }
            } else if (curSrc.status == gapfiles::HashStatus::Ok && curSrc.hash == entry.origHash) {
                if (!ensureDurableRestoredFile(entry.target, m_hooks)) {
                    allOk = false;
                } else {
                    const auto disp = disposeCapturedIfMatches(entry.srcCapturedPath, entry.origHash);
                    if (disp != CaptureDisposeResult::Clean) {
                        if (disp == CaptureDisposeResult::Divergent) {
                            emitLiveConflict(m_hooks, "divergent captured source preserved at " + wire::pathUtf8(entry.srcCapturedPath));
                        }
                        allOk = false;
                    }
                }
            } else {
                emitLiveConflict(m_hooks, "external modification preserved during move rollback at " + wire::pathUtf8(entry.target));
                allOk = false;
            }

            // W3P4-1, W3P4-2, W3P3-3, W3P5-3, W3P5-4, W3P5-5: atomically capture live destination before verifying identity & hash.
            if (!undoMoveDestination(entry.destination, entry.destUndoCapturePath, m_journalDir, i,
                                     entry.destExistedBefore, entry.destOrigHash, entry.destBackupPath,
                                     entry.destCapturedPath, entry.origHash, entry.destPlaced,
                                     entry.destPlacedDevice, entry.destPlacedInode, m_hooks, recordUndoIssue)) {
                allOk = false;
            }
        } else if (entry.kind == FileOp::Kind::Remove) {
            // W3P2-3, W3P3-2, W3P4-2 & W3P5-4: restore captured/backed-up target WITHOUT overwriting a newer arrival,
            // verify captured bytes match origHash before marking clean or disposing.
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
            if (m_hooks) m_hooks->fireOnApplyStep("before_remove_rollback_restore", entry.target);
            if (m_hooks && m_hooks->consumeFailOp("rollback_restore_fail")) {
                allOk = false;
                continue;
            }
#endif
            if (!restoreIntoVacantPath(entry.target, entry.capturedPath, entry.backupPath,
                                       entry.origHash, m_hooks, recordUndoIssue)) {
                allOk = false;
            }
        }
    }
    return allOk;
}

bool PreparedBatch::cleanupJournalDir() {
    return cleanupJournalDirChecked(
        m_journalRoot, m_journalDir, PendingMutationKey{m_mutationKind, m_mutationDocId, m_mutationId}, m_hooks,
        m_databasePath, m_databaseHash);
}

namespace {

// P2-NEW2: detects whether ANY other SQLite database file exists in `dbDir` by inspecting
// the 16-byte "SQLite format 3\0" magic header on every regular file (regardless of filename
// extension). Excludes ONLY `database` itself and `database`'s own exact `-wal`/`-shm`/`-journal`
// sidecars; fails closed (std::nullopt) if any regular file cannot be inspected or opened.
std::optional<bool> hasSiblingSqliteDatabaseInDir(const fs::path& database, const fs::path& dbDir) {
    static constexpr char kSqliteMagic[16] = {
        'S', 'Q', 'L', 'i', 't', 'e', ' ', 'f', 'o', 'r', 'm', 'a', 't', ' ', '3', '\0'};
    const std::string selfCanon = wire::pathUtf8(canonicalDbPath(database));
    const std::string selfWal = selfCanon + "-wal";
    const std::string selfShm = selfCanon + "-shm";
    const std::string selfJournal = selfCanon + "-journal";
    const auto selfFacts = gapfiles::factsOf(database);
    std::error_code ec;
    if (!fs::is_directory(dbDir, ec)) return ec ? std::nullopt : std::optional<bool>(false);
    const fs::directory_iterator dirEnd;
    for (auto it = fs::directory_iterator(dbDir, ec); !ec && it != dirEnd; it.increment(ec)) {
        const auto& item = *it;
        std::error_code itemEc;
        if (!item.is_regular_file(itemEc)) {
            if (itemEc) return std::nullopt;
            continue;
        }
        const fs::path candidate = item.path();
        const std::string candCanon = wire::pathUtf8(canonicalDbPath(candidate));
        if (candCanon == selfCanon || candCanon == selfWal || candCanon == selfShm || candCanon == selfJournal) {
            continue;
        }
        if (selfFacts) {
            const auto candFacts = gapfiles::factsOf(candidate);
            if (!candFacts) return std::nullopt;
            if (candFacts->device == selfFacts->device && candFacts->inode == selfFacts->inode) continue;
        }
        std::ifstream in(fsPath(candidate), std::ios::binary);
        if (!in) return std::nullopt;
        char header[16]{};
        in.read(header, sizeof(header));
        if (in.bad()) return std::nullopt;
        if (in.gcount() == 16 && std::memcmp(header, kSqliteMagic, 16) == 0) {
            return true;
        }
    }
    if (ec) return std::nullopt;
    return false;
}

} // namespace

RecoveryReport recoverAll(const fs::path& database, const fs::path& dbDir, std::shared_ptr<Hooks> hooks) {
    RecoveryReport report;
    const std::vector<std::string> dbHashes = databaseJournalHashes(database);
    const std::set<std::string> dbHashSet(dbHashes.begin(), dbHashes.end());
    const bool ciDbDir = isCaseInsensitiveDir(canonicalDbPathRaw(database).parent_path());
    const std::string selfFoldedDb = foldedDbPathKey(database);
    const std::string selfRawDb = wire::pathUtf8(canonicalDbPathRaw(database));
    const fs::path journalParent = dbDir / std::string(kJournalDirName);

    const auto recordIssue = [&](std::string msg, bool fatal = false) {
        report.conflicts.push_back(std::move(msg));
        if (hooks) hooks->recordConflict(report.conflicts.back());
        if (fatal && !report.fatalError) report.fatalError = report.conflicts.back();
    };

    // F1 / N11: propagate journal discovery errors into fatalError instead of swallowing ec.
    std::error_code ec;
    const bool parentExists = fs::exists(journalParent, ec);
    if (ec) {
        recordIssue("cannot inspect file-batch journal root " + wire::pathUtf8(journalParent) + ": " + ec.message(), true);
        return report;
    }
    if (!parentExists) return report;
    const bool parentIsDir = fs::is_directory(journalParent, ec);
    if (ec || !parentIsDir) {
        recordIssue("file-batch journal root is not a readable directory: " + wire::pathUtf8(journalParent), true);
        return report;
    }

    // (cleanupRoot, journalDir, isOwnNamespace)
    struct JournalEntry {
        fs::path cleanupRoot;
        fs::path dir;
        bool isOwnNamespace = false;
        bool isLegacyTopLevel = false;
        bool operator<(const JournalEntry& other) const { return dir < other.dir; }
    };
    struct PendingCleanupEntry {
        fs::path cleanupRoot;
        fs::path markerPath;
        bool isOwnNamespace = false;
        bool operator<(const PendingCleanupEntry& other) const { return markerPath < other.markerPath; }
    };
    std::vector<JournalEntry> dirsToRecover;
    std::vector<PendingCleanupEntry> pendingCleanups;

    // Scan journalParent once using non-throwing directory_iterator::increment(ec) loops:
    // collect own namespaces, alternate 64-hex namespaces (F3), legacy top-level journal dirs
    // (P2-NEW2), and top-level `.cleanup-pending` markers (N12).
    ec.clear();
    const fs::directory_iterator dirEnd;
    for (auto topIt = fs::directory_iterator(journalParent, ec); !ec && topIt != dirEnd; topIt.increment(ec)) {
        const auto& topItem = *topIt;
        std::error_code itemEc;
        const auto st = topItem.symlink_status(itemEc);
        if (itemEc) {
            recordIssue("cannot stat journal entry " + wire::pathUtf8(topItem.path()) + ": " + itemEc.message(), true);
            continue;
        }
        if (st.type() == fs::file_type::regular) {
            const std::string fname = wire::pathUtf8(topItem.path().filename());
            if (fname.ends_with(kCleanupPendingSuffix)) {
                pendingCleanups.push_back({journalParent, topItem.path(), false});
            }
            continue;
        }
        if (st.type() != fs::file_type::directory) continue;

        const fs::path topDir = topItem.path();
        const std::string topName = wire::pathUtf8(topDir.filename());
        const bool isOwnNs = dbHashSet.contains(topName);

        // Check if this is a legacy top-level journal dir containing journal.json directly.
        const fs::path directJournal = topDir / "journal.json";
        std::error_code djEc;
        const auto djSt = fs::symlink_status(fsPath(directJournal), djEc);
        if (djEc && djEc != std::errc::no_such_file_or_directory) {
            recordIssue("cannot inspect " + wire::pathUtf8(directJournal) + ": " + djEc.message(), true);
            continue;
        }
        if (!djEc) {
            if (djSt.type() != fs::file_type::regular) {
                recordIssue("non-regular journal.json at " + wire::pathUtf8(directJournal), true);
                continue;
            }
            dirsToRecover.push_back({journalParent, topDir, isOwnNs, true});
            continue;
        }

        // Otherwise treat as a 64-hex per-database namespace directory (own or alternate-case historical, F3).
        if (!isHex64(topName)) continue;
        std::error_code nsEc;
        for (auto subIt = fs::directory_iterator(topDir, nsEc); !nsEc && subIt != dirEnd; subIt.increment(nsEc)) {
            const auto& sub = *subIt;
            std::error_code subEc;
            const auto subSt = sub.symlink_status(subEc);
            if (subEc) {
                recordIssue("cannot stat journal entry " + wire::pathUtf8(sub.path()) + ": " + subEc.message(), true);
                continue;
            }
            if (subSt.type() == fs::file_type::directory) {
                dirsToRecover.push_back({topDir, sub.path(), isOwnNs, false});
            } else if (subSt.type() == fs::file_type::regular) {
                const std::string fname = wire::pathUtf8(sub.path().filename());
                if (fname.ends_with(kCleanupPendingSuffix)) {
                    pendingCleanups.push_back({topDir, sub.path(), isOwnNs});
                }
            }
        }
        if (nsEc) {
            recordIssue("cannot scan journal namespace " + wire::pathUtf8(topDir) + ": " + nsEc.message(), true);
        }
    }
    if (ec) {
        recordIssue("cannot finish scanning file-batch journal root " + wire::pathUtf8(journalParent) + ": " + ec.message(), true);
        return report;
    }

    if (dirsToRecover.empty() && pendingCleanups.empty()) return report;

    std::sort(dirsToRecover.begin(), dirsToRecover.end());
    std::sort(pendingCleanups.begin(), pendingCleanups.end());

    std::string dbErr;
    store::Db db = store::openDb(database, false, &dbErr);
    if (!db) {
        recordIssue("cannot open database during file-batch recovery: " + dbErr, true);
        return report;
    }

    const auto readOptionalStringField = [](const Json& doc, const char* key, std::string& out) -> bool {
        out.clear();
        const auto it = doc.find(key);
        if (it == doc.end() || it->is_null()) return true;
        if (!it->is_string()) return false;
        out = it->get<std::string>();
        return true;
    };

    const auto docBelongsToThisDb = [&](const Json& doc, bool isOwnNamespace, bool allowLegacyEmpty,
                                        bool& validTypeOut) -> bool {
        validTypeOut = true;
        std::string recDb;
        if (!readOptionalStringField(doc, "database", recDb)) {
            validTypeOut = false;
            return false;
        }
        if (!recDb.empty()) {
            return foldDbPathString(recDb, ciDbDir) == selfFoldedDb;
        }
        std::string recHash;
        if (!readOptionalStringField(doc, "databaseHash", recHash)) {
            validTypeOut = false;
            return false;
        }
        if (!recHash.empty()) {
            return dbHashSet.contains(recHash);
        }
        return isOwnNamespace || allowLegacyEmpty;
    };

    // N12, F3 & F5: finalize any unconfirmed `.cleanup-pending` markers. If a crash
    // interrupted `remove_all(residualDir)` after `journal.json` was deleted, resume
    // checked removal of `residualDir` + `syncDirectory(nsRoot)` before unlinking the marker!
    for (const auto& entry : pendingCleanups) {
        const fs::path& nsRoot = entry.cleanupRoot;
        const fs::path& markerPath = entry.markerPath;
        std::string markerText;
        if (!readTextFile(markerPath, markerText)) {
            recordIssue("cannot read cleanup-pending marker at " + wire::pathUtf8(markerPath), true);
            continue;
        }
        const Json doc = Json::parse(markerText, nullptr, false);
        if (!doc.is_object()) {
            recordIssue("corrupt cleanup-pending marker at " + wire::pathUtf8(markerPath), true);
            continue;
        }
        bool markerDbValid = true;
        const bool belongs = docBelongsToThisDb(doc, entry.isOwnNamespace, nsRoot == journalParent, markerDbValid);
        if (!markerDbValid) {
            recordIssue("malformed cleanup-pending marker fields at " + wire::pathUtf8(markerPath), true);
            continue;
        }
        if (!belongs) {
            continue;
        }
        std::string markerMutKind;
        std::string markerMutDocId;
        std::string markerMutId;
        if (!readOptionalStringField(doc, "mutationKind", markerMutKind) ||
            !readOptionalStringField(doc, "mutationDocId", markerMutDocId) ||
            !readOptionalStringField(doc, "mutationId", markerMutId)) {
            recordIssue("malformed cleanup-pending marker mutation fields at " + wire::pathUtf8(markerPath), true);
            continue;
        }

        const std::string fname = wire::pathUtf8(markerPath.filename());
        const std::string dirStem = fname.substr(0, fname.size() - kCleanupPendingSuffix.size());
        // F8: validate marker stem is a 64-hex direct child before deriving residualDir so a
        // malformed ".cleanup-pending" (empty stem) can NEVER pass nsRoot/"" to remove_all!
        if (!isHex64(dirStem)) {
            recordIssue("malformed cleanup-pending marker name at " + wire::pathUtf8(markerPath), true);
            continue;
        }
        const fs::path residualDir = nsRoot / dirStem;
        if (residualDir.parent_path() != nsRoot) {
            recordIssue("invalid residual journal path for marker " + wire::pathUtf8(markerPath), true);
            continue;
        }
        const fs::path residualDirFs = fsPath(residualDir);
        std::error_code rStEc;
        const auto rSt = fs::symlink_status(residualDirFs, rStEc);
        if (rStEc && rStEc != std::errc::no_such_file_or_directory) {
            recordIssue("cannot stat residual journal dir " + wire::pathUtf8(residualDir) + ": " + rStEc.message(), true);
            continue;
        }
        if (!rStEc) {
            if (rSt.type() == fs::file_type::symlink || rSt.type() != fs::file_type::directory) {
                recordIssue("invalid residual journal entry at " + wire::pathUtf8(residualDir), true);
                continue;
            }
            std::error_code jEc;
            const auto jSt = fs::symlink_status(fsPath(residualDir / "journal.json"), jEc);
            if (jEc && jEc != std::errc::no_such_file_or_directory) {
                recordIssue("cannot stat journal.json inside residual dir " + wire::pathUtf8(residualDir) + ": " + jEc.message(), true);
                continue;
            }
            if (!jEc) {
                if (jSt.type() == fs::file_type::regular) {
                    // Full journal still present; let normal journal recovery below handle it.
                    continue;
                }
                recordIssue("non-regular journal.json inside residual dir " + wire::pathUtf8(residualDir), true);
                continue;
            }
            // F5 & F8: crash interrupted remove_all after journal.json was removed; reuse the
            // direct-child canonical guard and verify post-removal exists(ec) cleanly!
            std::error_code canonEc;
            const fs::path canonNs = fs::canonical(fsPath(nsRoot), canonEc);
            const fs::path canonParent = fs::canonical(fsPath(residualDir.parent_path()), canonEc);
            if (canonEc || canonParent != canonNs) {
                recordIssue("residual journal parent check failed at " + wire::pathUtf8(residualDir), true);
                continue;
            }
            std::error_code rmEc;
            fs::remove_all(residualDirFs, rmEc);
            std::error_code postEc;
            const bool stillThere = fs::exists(residualDirFs, postEc);
            if (rmEc || postEc || stillThere) {
                recordIssue("cannot remove residual journal dir " + wire::pathUtf8(residualDir), true);
                continue;
            }
        }

        if (!gapfiles::syncDirectory(nsRoot)) {
            recordIssue("incomplete cleanup sync at " + wire::pathUtf8(markerPath), true);
            continue;
        }
        if (!gapfiles::unlinkFile(markerPath) || !gapfiles::syncDirectory(nsRoot)) {
            recordIssue("incomplete cleanup marker unlink at " + wire::pathUtf8(markerPath), true);
            continue;
        }
        if (markerMutKind == kSqlFileMutationKind || markerMutKind == kLiveFileMutationKind) {
            savesql::Statement del(db.get(), "DELETE FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ?");
            (void)del.text(markerMutKind)
                .text(markerMutDocId)
                .text(markerMutId)
                .done();
        }
        ++report.committedCleaned;
    }

    const auto recoverOne = [&](const JournalEntry& entry) {
        const fs::path& cleanupRoot = entry.cleanupRoot;
        const fs::path& dir = entry.dir;
        const bool isLegacyTopLevel = entry.isLegacyTopLevel;

        // Skip residual dirs already removed by the `.cleanup-pending` finalizer pass above.
        std::error_code dirEc;
        const bool dirExists = fs::exists(fsPath(dir), dirEc);
        if (dirEc) {
            recordIssue("cannot stat journal directory " + wire::pathUtf8(dir) + ": " + dirEc.message(), true);
            return;
        }
        if (!dirExists) return;

        const fs::path journalPath = dir / "journal.json";
        std::error_code fileEc;
        const auto jSt = fs::symlink_status(fsPath(journalPath), fileEc);
        if (fileEc) {
            if (fileEc == std::errc::no_such_file_or_directory) {
                // Confirmed absent journal.json: incomplete prepare (only clean up inside own namespace).
                if (entry.isOwnNamespace) {
                    if (!cleanupJournalDirChecked(cleanupRoot, dir, std::nullopt, hooks)) {
                        recordIssue("incomplete prepare journal cleanup failed at " + wire::pathUtf8(dir), true);
                    }
                }
                return;
            }
            // F1: indeterminate stat error (e.g. EACCES/EIO) is a FATAL error, never treated as absent!
            recordIssue("cannot stat journal at " + wire::pathUtf8(journalPath) + ": " + fileEc.message(), true);
            return;
        }
        if (jSt.type() != fs::file_type::regular) {
            recordIssue("journal entry is not a regular file at " + wire::pathUtf8(journalPath), true);
            return;
        }

        std::string journalText;
        if (!readTextFile(journalPath, journalText)) {
            recordIssue("cannot read journal at " + wire::pathUtf8(journalPath), true);
            return;
        }
        const Json journal = Json::parse(journalText, nullptr, false);
        if (!journal.is_object() || !journal.contains("ops") || !journal["ops"].is_array()) {
            if (entry.isOwnNamespace || isLegacyTopLevel) {
                recordIssue("corrupt journal at " + wire::pathUtf8(journalPath), true);
            }
            return;
        }

        // N2, P2-NEW2 & F3: verify database identity recorded in journal.json matches this database
        // (checking case-folded `database` path first so Änne.db / änne.db always match while
        // distinct sibling DBs in the same directory are strictly isolated!).
        std::string recordedDb;
        std::string recordedDbHash;
        if (!readOptionalStringField(journal, "database", recordedDb) ||
            !readOptionalStringField(journal, "databaseHash", recordedDbHash)) {
            if (entry.isOwnNamespace || isLegacyTopLevel) {
                recordIssue("malformed journal database fields at " + wire::pathUtf8(journalPath), true);
            }
            return;
        }
        bool journalDbValid = true;
        if (!docBelongsToThisDb(journal, entry.isOwnNamespace, isLegacyTopLevel, journalDbValid) || !journalDbValid) {
            if (entry.isOwnNamespace) {
                recordIssue("database identity mismatch in journal at " + wire::pathUtf8(journalPath), true);
            }
            return;
        }

        std::string kind;
        std::string docId;
        std::string mutationId;
        if (!readOptionalStringField(journal, "mutationKind", kind) ||
            !readOptionalStringField(journal, "mutationDocId", docId) ||
            !readOptionalStringField(journal, "mutationId", mutationId)) {
            recordIssue("malformed journal mutation fields at " + wire::pathUtf8(journalPath), true);
            return;
        }
        const PendingMutationKey mutKey{kind, docId, mutationId};

        bool committed = false;
        bool queryFailed = false;
        {
            savesql::Statement query(db.get(), "SELECT 1 FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ?");
            committed = query.text(kind).text(docId).text(mutationId).row();
            queryFailed = !committed && query.failed();
        }
        // N11: treat any SQL error querying the commit marker as a fatal recovery failure and retain the journal.
        if (queryFailed) {
            recordIssue(std::string("cannot verify commit status during recovery: ") + sqlite3_errmsg(db.get()), true);
            return;
        }

        // P2-NEW2: for pre-Pass-2 legacy journals lacking databaseHash & database, inspect EVERY
        // regular file in `dbDir` for the 16-byte SQLite header magic (failing closed on unreadable files).
        if (isLegacyTopLevel && recordedDb.empty() && recordedDbHash.empty() && !committed) {
            const auto hasOther = hasSiblingSqliteDatabaseInDir(database, dbDir);
            if (!hasOther.has_value() || *hasOther) {
                recordIssue("ambiguous legacy file-batch journal without databaseHash in multi-database directory: " +
                                wire::pathUtf8(dir),
                            true);
                return;
            }
        }

        if (committed) {
            if (shouldCrashDuringRecovery()) ::_exit(70);
            // F1, W3P5-1 & W3P5-2: verify staged-file cleanup & captured-file SHA-256 before retiring the journal.
            bool stagedCleanOk = true;
            bool hasDivergentCommitCapture = false;
            const Json& committedOps = journal["ops"];
            for (std::size_t i = 0; i < committedOps.size(); ++i) {
                const Json& op = committedOps[i];
                const std::string origPart = op.value("origStagedPart", std::string());
                const std::string origJson = op.value("origStagedJson", std::string());
                const std::string origHash = op.value("origHash", std::string());
                const std::string destOrigHash = op.value("destOrigHash", std::string());
                const std::string capturedPath = op.value("capturedPath", std::string());
                const std::string srcCapturedPath = op.value("srcCapturedPath", std::string());
                const std::string destStageDir = op.value("destStageDir", std::string());
                const std::string destStagePath = op.value("destStagePath", std::string());
                const std::string destCapturedPath = op.value("destCapturedPath", std::string());
                const std::string destUndoCapturePath = op.value("destUndoCapturePath", std::string());
                const std::string destStr = op.value("destination", std::string());
                if (!origPart.empty() && !gapfiles::unlinkFile(wire::pathFromUtf8(origPart))) stagedCleanOk = false;
                if (!origJson.empty() && !gapfiles::unlinkFile(wire::pathFromUtf8(origJson))) stagedCleanOk = false;
                if (!capturedPath.empty()) {
                    const auto disp = disposeCapturedIfMatches(wire::pathFromUtf8(capturedPath), origHash);
                    if (disp == CaptureDisposeResult::Divergent) {
                        hasDivergentCommitCapture = true;
                        recordIssue("divergent captured file preserved at committed recovery: " + capturedPath, false);
                    } else if (disp == CaptureDisposeResult::Failed) {
                        stagedCleanOk = false;
                    }
                }
                if (!srcCapturedPath.empty()) {
                    const auto disp = disposeCapturedIfMatches(wire::pathFromUtf8(srcCapturedPath), origHash);
                    if (disp == CaptureDisposeResult::Divergent) {
                        hasDivergentCommitCapture = true;
                        recordIssue("divergent captured source preserved at committed recovery: " + srcCapturedPath, false);
                    } else if (disp == CaptureDisposeResult::Failed) {
                        stagedCleanOk = false;
                    }
                }
                if (!destCapturedPath.empty()) {
                    const auto disp = disposeCapturedIfMatches(wire::pathFromUtf8(destCapturedPath), destOrigHash);
                    if (disp == CaptureDisposeResult::Divergent) {
                        hasDivergentCommitCapture = true;
                        recordIssue("divergent captured destination preserved at committed recovery: " + destCapturedPath, false);
                    } else if (disp == CaptureDisposeResult::Failed) {
                        stagedCleanOk = false;
                    }
                }
                if (!destStagePath.empty() || !destStageDir.empty()) {
                    StageOwnershipRecord stageRec;
                    const PlacedReadStatus stageStatus = readStageRecord(dir, i, stageRec);
                    if (stageStatus == PlacedReadStatus::Error) {
                        stagedCleanOk = false;
                    } else {
                        const bool owned = (stageStatus == PlacedReadStatus::Present);
                        const bool cleanedStage = cleanupOwnedStagePath(
                            destStagePath.empty() ? fs::path() : wire::pathFromUtf8(destStagePath),
                            destStageDir.empty() ? fs::path() : wire::pathFromUtf8(destStageDir),
                            owned, stageRec.device, stageRec.inode, owned,
                            [&](std::string msg, bool fatal) {
                                if (fatal) stagedCleanOk = false;
                                else hasDivergentCommitCapture = true;
                                recordIssue(std::move(msg), fatal);
                            },
                            hooks);
                        if (!cleanedStage && !hasDivergentCommitCapture) stagedCleanOk = false;
                    }
                }
                // W3P6-3: NEVER unlink destUndoCapturePath during committed recovery unless undo_capture_op_<i>.json
                // proves this batch created it AND its hash matches origHash or destOrigHash/newHash!
                const std::string newHash = op.value("newHash", std::string());
                const std::string altUndoHash = (op.value("op", std::string()) == "publish") ? newHash : destOrigHash;
                const fs::path undoCap = !destUndoCapturePath.empty()
                    ? wire::pathFromUtf8(destUndoCapturePath)
                    : (!destStr.empty() ? deterministicUndoCapturePath(wire::pathFromUtf8(destStr), dir, i) : fs::path());
                if (!undoCap.empty()) {
                    const auto disp = cleanupCommittedUndoCapture(undoCap, dir, i, origHash, altUndoHash);
                    if (disp == CaptureDisposeResult::Divergent) {
                        hasDivergentCommitCapture = true;
                        recordIssue("unowned or divergent file preserved at undo capture path: " + wire::pathUtf8(undoCap), false);
                    } else if (disp == CaptureDisposeResult::Failed) {
                        stagedCleanOk = false;
                    }
                }
            }
            if (!stagedCleanOk) {
                recordIssue("incomplete staged-file cleanup for committed journal at " + wire::pathUtf8(dir), true);
                return;
            }
            if (hasDivergentCommitCapture) {
                // Preserve divergent captured file(s) and retain journal without setting fatalError.
                return;
            }
            if (!cleanupJournalDirChecked(cleanupRoot, dir, mutKey, hooks,
                                          recordedDb.empty() ? selfRawDb : recordedDb,
                                          recordedDbHash.empty() ? databaseJournalHash(database) : recordedDbHash)) {
                recordIssue("incomplete committed journal cleanup at " + wire::pathUtf8(dir), true);
                return;
            }
            if (kind == kSqlFileMutationKind || kind == kLiveFileMutationKind) {
                savesql::Statement del(db.get(), "DELETE FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ?");
                (void)del.text(kind).text(docId).text(mutationId).done();
            }
            ++report.committedCleaned;
            return;
        }

        // Uncommitted: undo applied ops in reverse order. Confirmed external edits remain
        // non-fatal conflicts (preserving user data), whereas unresolved I/O, hash, restore,
        // unlink, or sync failures set fatalError so startup refuses to serve stale rows (N11).
        bool hasIssue = false;
        const Json& ops = journal["ops"];
        for (std::size_t i = ops.size(); i-- > 0;) {
            const Json& op = ops[i];
            const auto opKind = parseKindName(op.value("op", std::string()));
            if (!opKind) continue;
            const fs::path target = wire::pathFromUtf8(op.value("target", std::string()));
            const bool existedBefore = op.value("existedBefore", false);
            const std::string origHash = op.value("origHash", std::string());
            const fs::path backupPath = wire::pathFromUtf8(op.value("backupPath", std::string()));

            if (*opKind == FileOp::Kind::Publish) {
                const std::string newHash = op.value("newHash", std::string());
                const fs::path capturedPath = wire::pathFromUtf8(op.value("capturedPath", std::string()));
                const fs::path destStageDir = wire::pathFromUtf8(op.value("destStageDir", std::string()));
                const fs::path destStagePath = wire::pathFromUtf8(op.value("destStagePath", std::string()));
                const fs::path destUndoCapturePath = wire::pathFromUtf8(op.value("destUndoCapturePath", std::string()));

                StageOwnershipRecord stageRec;
                const PlacedReadStatus stageStatus = readStageRecord(dir, i, stageRec);
                PlacedRecord placedRec;
                const PlacedReadStatus placedStatus = readPlacedRecord(dir, i, placedRec);

                if (stageStatus == PlacedReadStatus::Error) {
                    hasIssue = true;
                    recordIssue("incomplete recovery (corrupt stage record) at " + wire::pathUtf8(stageRecordPath(dir, i)), true);
                } else if (!destStagePath.empty() || !destStageDir.empty()) {
                    const bool stageOwned = (stageStatus == PlacedReadStatus::Present) ||
                        (placedStatus == PlacedReadStatus::Present && placedRec.tempPath == destStagePath);
                    const std::uint64_t ownDev = (stageStatus == PlacedReadStatus::Present) ? stageRec.device : placedRec.device;
                    const std::uint64_t ownIno = (stageStatus == PlacedReadStatus::Present) ? stageRec.inode : placedRec.inode;
                    if (!cleanupOwnedStagePath(destStagePath, destStageDir, stageOwned, ownDev, ownIno, stageOwned,
                                               [&](std::string msg, bool fatal) {
                                                   hasIssue = true;
                                                   recordIssue(std::move(msg), fatal);
                                               },
                                               hooks)) {
                        hasIssue = true;
                    }
                }

                if (placedStatus == PlacedReadStatus::Error) {
                    hasIssue = true;
                    recordIssue("incomplete recovery (corrupt placement record) at " + wire::pathUtf8(placedRecordPath(dir, i)), true);
                } else if (placedStatus == PlacedReadStatus::Present && !placedRec.tempPath.empty() &&
                           placedRec.tempPath != destStagePath &&
                           matchesPlacedIdentity(placedRec.tempPath, placedRec.device, placedRec.inode)) {
                    if (!unlinkAndSyncIfPresent(placedRec.tempPath)) {
                        hasIssue = true;
                        recordIssue("incomplete recovery (temp cleanup failed) at " + wire::pathUtf8(placedRec.tempPath), true);
                    }
                }

                // FS-13: atomically capture live target and verify placed (device, inode) + newHash
                // before unlinking or restoring original bytes (preserving hash-only fallback solely
                // for pre-FS-13 legacy journals that have no stage/undo-capture/placed metadata).
                if (placedStatus != PlacedReadStatus::Error) {
                    const bool isLegacyPublish = destStagePath.empty() && destUndoCapturePath.empty() &&
                                                 placedStatus == PlacedReadStatus::Absent;
                    const bool targetOk = undoMoveDestination(
                        target, destUndoCapturePath, dir, i, existedBefore, origHash, backupPath,
                        capturedPath, newHash, placedStatus == PlacedReadStatus::Present,
                        placedRec.device, placedRec.inode, hooks,
                        [&](std::string msg, bool fatal) {
                            hasIssue = true;
                            recordIssue(std::move(msg), fatal);
                        },
                        isLegacyPublish);
                    if (!targetOk) hasIssue = true;
                }
            } else if (*opKind == FileOp::Kind::Move) {
                const fs::path dest = wire::pathFromUtf8(op.value("destination", std::string()));
                const bool destExistedBefore = op.value("destExistedBefore", false);
                const std::string destOrigHash = op.value("destOrigHash", std::string());
                const fs::path destBackupPath = wire::pathFromUtf8(op.value("destBackupPath", std::string()));
                const fs::path srcCapturedPath = wire::pathFromUtf8(op.value("srcCapturedPath", std::string()));
                const fs::path destStageDir = wire::pathFromUtf8(op.value("destStageDir", std::string()));
                const fs::path destStagePath = wire::pathFromUtf8(op.value("destStagePath", std::string()));
                const fs::path destCapturedPath = wire::pathFromUtf8(op.value("destCapturedPath", std::string()));
                const fs::path destUndoCapturePath = wire::pathFromUtf8(op.value("destUndoCapturePath", std::string()));

                // W3P3-3, W3P5-1 & W3P6-1: load durable stage-ownership and placement identity records before touching files.
                StageOwnershipRecord stageRec;
                const PlacedReadStatus stageStatus = readStageRecord(dir, i, stageRec);
                PlacedRecord placedRec;
                const PlacedReadStatus placedStatus = readPlacedRecord(dir, i, placedRec);

                if (stageStatus == PlacedReadStatus::Error) {
                    hasIssue = true;
                    recordIssue("incomplete recovery (corrupt stage record) at " + wire::pathUtf8(stageRecordPath(dir, i)), true);
                } else if (!destStagePath.empty() || !destStageDir.empty()) {
                    const bool stageOwned = (stageStatus == PlacedReadStatus::Present) ||
                        (placedStatus == PlacedReadStatus::Present && placedRec.tempPath == destStagePath);
                    const std::uint64_t ownDev = (stageStatus == PlacedReadStatus::Present) ? stageRec.device : placedRec.device;
                    const std::uint64_t ownIno = (stageStatus == PlacedReadStatus::Present) ? stageRec.inode : placedRec.inode;
                    if (!cleanupOwnedStagePath(destStagePath, destStageDir, stageOwned, ownDev, ownIno, stageOwned,
                                               [&](std::string msg, bool fatal) {
                                                   hasIssue = true;
                                                   recordIssue(std::move(msg), fatal);
                                               },
                                               hooks)) {
                        hasIssue = true;
                    }
                }

                if (placedStatus == PlacedReadStatus::Error) {
                    hasIssue = true;
                    recordIssue("incomplete recovery (corrupt placement record) at " + wire::pathUtf8(placedRecordPath(dir, i)), true);
                } else if (placedStatus == PlacedReadStatus::Present && !placedRec.tempPath.empty() &&
                           placedRec.tempPath != destStagePath &&
                           matchesPlacedIdentity(placedRec.tempPath, placedRec.device, placedRec.inode)) {
                    if (!unlinkAndSyncIfPresent(placedRec.tempPath)) {
                        hasIssue = true;
                        recordIssue("incomplete recovery (temp cleanup failed) at " + wire::pathUtf8(placedRec.tempPath), true);
                    }
                }

                // W3P4-3, W3P4-2 & W3P5-4: restore Move source exclusively from srcCapturedPath/backupPath,
                // never overwriting newer arrivals, never unlinking a divergent capture, and retaining journal on divergence.
                const auto curFrom = gapfiles::sha256FileChecked(target);
                if (curFrom.status == gapfiles::HashStatus::IoError) {
                    hasIssue = true;
                    recordIssue("incomplete recovery (unreadable file) at " + wire::pathUtf8(target), true);
                } else if (curFrom.status == gapfiles::HashStatus::Ok) {
                    if (curFrom.hash != origHash) {
                        hasIssue = true;
                        recordIssue("external modification preserved at " + wire::pathUtf8(target), false);
                    } else if (!ensureDurableRestoredFile(target, hooks)) {
                        hasIssue = true;
                        recordIssue("incomplete recovery (sync failed) at " + wire::pathUtf8(target), true);
                    } else {
                        const auto disp = disposeCapturedIfMatches(srcCapturedPath, origHash);
                        if (disp == CaptureDisposeResult::Divergent) {
                            hasIssue = true;
                            recordIssue("divergent captured source preserved at " + wire::pathUtf8(srcCapturedPath), false);
                        } else if (disp == CaptureDisposeResult::Failed) {
                            hasIssue = true;
                            recordIssue("incomplete recovery (captured cleanup failed) at " + wire::pathUtf8(srcCapturedPath), true);
                        }
                    }
                } else {
                    if (!restoreIntoVacantPath(target, srcCapturedPath, backupPath, origHash, hooks,
                                               [&](std::string msg, bool fatal) {
                                                   hasIssue = true;
                                                   recordIssue(std::move(msg), fatal);
                                               })) {
                        hasIssue = true;
                    }
                }

                // W3P4-1, W3P4-2, W3P3-3, W3P5-3, W3P5-4, W3P5-5: atomically capture live destination before checking identity & hash.
                if (placedStatus != PlacedReadStatus::Error) {
                    const bool destOk = undoMoveDestination(
                        dest, destUndoCapturePath, dir, i, destExistedBefore, destOrigHash, destBackupPath,
                        destCapturedPath, origHash, placedStatus == PlacedReadStatus::Present,
                        placedRec.device, placedRec.inode, hooks,
                        [&](std::string msg, bool fatal) {
                            hasIssue = true;
                            recordIssue(std::move(msg), fatal);
                        });
                    if (!destOk) hasIssue = true;
                }
            } else if (*opKind == FileOp::Kind::Remove) {
                const fs::path capturedPath = wire::pathFromUtf8(op.value("capturedPath", std::string()));
                const auto cur = gapfiles::sha256FileChecked(target);
                if (cur.status == gapfiles::HashStatus::IoError) {
                    hasIssue = true;
                    recordIssue("incomplete recovery (unreadable file) at " + wire::pathUtf8(target), true);
                } else if (cur.status == gapfiles::HashStatus::Ok) {
                    if (cur.hash != origHash) {
                        hasIssue = true;
                        recordIssue("external modification preserved at " + wire::pathUtf8(target), false);
                    } else if (!ensureDurableRestoredFile(target, hooks)) {
                        hasIssue = true;
                        recordIssue("incomplete recovery (sync failed) at " + wire::pathUtf8(target), true);
                    } else {
                        // W3P4-2: verify captured bytes match origHash before unlinking.
                        const auto disp = disposeCapturedIfMatches(capturedPath, origHash);
                        if (disp == CaptureDisposeResult::Divergent) {
                            hasIssue = true;
                            recordIssue("divergent captured file preserved at " + wire::pathUtf8(capturedPath), false);
                        } else if (disp == CaptureDisposeResult::Failed) {
                            hasIssue = true;
                            recordIssue("incomplete recovery (captured cleanup failed) at " + wire::pathUtf8(capturedPath), true);
                        }
                    }
                } else {
                    if (!restoreIntoVacantPath(target, capturedPath, backupPath, origHash, hooks,
                                               [&](std::string msg, bool fatal) {
                                                   hasIssue = true;
                                                   recordIssue(std::move(msg), fatal);
                                               })) {
                        hasIssue = true;
                    }
                }
            }

            if (shouldCrashDuringRecovery()) ::_exit(70);
        }

        if (!hasIssue) {
            if (hooks) hooks->recordTrace("recovery.cleanup.begin");
            if (cleanupJournalDirChecked(cleanupRoot, dir, std::nullopt, hooks)) {
                ++report.uncommittedUndone;
            } else {
                recordIssue("incomplete recovery cleanup at " + wire::pathUtf8(dir), true);
            }
        }
    };

    for (const auto& entry : dirsToRecover) {
        recoverOne(entry);
    }
    return report;
}

} // namespace nodetool::daemon::server::filebatch
