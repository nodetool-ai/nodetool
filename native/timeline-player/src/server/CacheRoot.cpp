#include "server/CacheRoot.h"

#include <QCryptographicHash>
#include <QDateTime>
#include <QDir>
#include <QDirIterator>
#include <QFile>
#include <QFileInfo>
#include <QLockFile>

#ifndef _WIN32
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>
#else
#include <windows.h>
#endif

#include <algorithm>
#include <map>
#include <vector>

namespace nt::server {
namespace {

QString pathKey(const QString& path) {
    const QFileInfo info(path);
    const QString canonical = info.canonicalFilePath();
    if (!canonical.isEmpty()) {
        return canonical;
    }
    const QString parent = QFileInfo(info.absolutePath()).canonicalFilePath();
    return QDir(parent.isEmpty() ? info.absolutePath() : parent).filePath(info.fileName());
}

QString canonicalCacheRoot(const QString& root) {
    // The configured directory may not exist until the first write. Resolve
    // the nearest existing ancestor once and retain the missing suffix.
    QString path = root;
    QString suffix;
    for (;;) {
        const QFileInfo info(path);
        const QString canonical = info.canonicalFilePath();
        if (!canonical.isEmpty()) {
            return QDir::cleanPath(canonical + suffix);
        }
        const QString parent = info.absolutePath();
        if (parent == path) {
            return root;
        }
        suffix.prepend(u'/' + info.fileName());
        path = parent;
    }
}

// Single-owner RAII cross-process lock file pin. Thread affinity: owning thread
// only until moved or destroyed. Interoperates with nodetool::media::cache.
class PayloadPin final {
public:
    PayloadPin(const QString& path, bool exclusive) {
#ifdef _WIN32
        m_file = CreateFileW(reinterpret_cast<LPCWSTR>(path.utf16()), GENERIC_READ | GENERIC_WRITE,
                             FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (m_file != INVALID_HANDLE_VALUE) {
            OVERLAPPED offset{};
            m_locked = LockFileEx(m_file, LOCKFILE_FAIL_IMMEDIATELY | (exclusive ? LOCKFILE_EXCLUSIVE_LOCK : 0), 0, 1,
                                  0, &offset);
        }
#else
        m_file = ::open(QFile::encodeName(path).constData(), O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
        const auto flags = (exclusive ? static_cast<unsigned>(LOCK_EX) : static_cast<unsigned>(LOCK_SH)) |
                           static_cast<unsigned>(LOCK_NB);
        m_locked = m_file >= 0 && ::flock(m_file, static_cast<int>(flags)) == 0;
#endif
    }

    ~PayloadPin() {
#ifdef _WIN32
        if (m_file != INVALID_HANDLE_VALUE) {
            CloseHandle(m_file);
        }
#else
        if (m_file >= 0) {
            ::close(m_file);
        }
#endif
    }

    PayloadPin(const PayloadPin&) = delete;
    PayloadPin& operator=(const PayloadPin&) = delete;
    explicit operator bool() const { return m_locked; }

private:
#ifdef _WIN32
    HANDLE m_file = INVALID_HANDLE_VALUE;
#else
    int m_file = -1;
#endif
    bool m_locked = false;
};

}  // namespace

QString safePathPart(const QString& s) {
    QString out;
    out.reserve(s.size());
    for (const QChar c : s) {
        out += (c.isLetterOrNumber() && c.unicode() < 128) || c == u'.' || c == u'_' || c == u'-' ? c : u'_';
    }
    if (out.isEmpty() || out == u"." || out == u"..") {
        out = QStringLiteral("_");
    }
    return out.left(64);
}

QString serverKeyFor(const QUrl& base) {
    if (!base.isValid() || base.host().isEmpty()) {
        return QStringLiteral("local");
    }
    const int port = base.port(base.scheme() == u"https" ? 443 : 80);
    QString host = base.host();
    host.replace(QLatin1Char(':'), QLatin1Char('_'));
    const QString origin = QStringLiteral("%1://%2:%3").arg(base.scheme(), base.host().toLower()).arg(port);
    const QString hash = QString::fromLatin1(
        QCryptographicHash::hash(origin.toUtf8(), QCryptographicHash::Sha256).toHex().left(16));
    return QStringLiteral("%1_%2_%3").arg(base.scheme(), host).arg(port).left(46) + u'-' + hash;
}

QString userKeyFor(const QString& accountKey, const QString& token) {
    if (!accountKey.isEmpty()) {
        return QStringLiteral("account-") +
               QString::fromLatin1(
                   QCryptographicHash::hash(accountKey.toUtf8(), QCryptographicHash::Sha256).toHex().left(24));
    }
    if (token.isEmpty()) {
        return QStringLiteral("1");
    }
    return QStringLiteral("token-") +
           QString::fromLatin1(QCryptographicHash::hash(token.toUtf8(), QCryptographicHash::Sha256).toHex().left(12));
}

// Thread-safe. The mutex guards lease counts and folder mutex lookup.
struct AssetCacheRoot::Registry {
    std::mutex mutex;
    std::map<QString, size_t> leases;
    std::map<QString, std::weak_ptr<std::mutex>> folders;
};

// Thread-safe. The immutable path identifies a count guarded by the registry mutex.
struct AssetCacheRoot::LeaseHolder {
    LeaseHolder(const LeaseHolder&) = delete;
    LeaseHolder& operator=(const LeaseHolder&) = delete;

    LeaseHolder(std::shared_ptr<Registry> owner, QString value)
        : registry(std::move(owner)), path(std::move(value)) {
        const std::lock_guard lock(registry->mutex);
        ++registry->leases[path];
        if (path.endsWith(u".media")) {
            pin = std::make_unique<PayloadPin>(path + QStringLiteral(".pin"), false);
        }
    }

    ~LeaseHolder() {
        const std::lock_guard lock(registry->mutex);
        const auto it = registry->leases.find(path);
        if (it != registry->leases.end() && --it->second == 0) {
            registry->leases.erase(it);
        }
    }

    // The last decoder may finish after its cache root handle is gone.
    const std::shared_ptr<Registry> registry;
    const QString path;
    std::unique_ptr<PayloadPin> pin;
};

AssetCacheRoot::AssetCacheRoot(QString path)
    : m_path(path.isEmpty() ? QString{} : QDir(path).absolutePath()),
      m_canonicalPath(m_path.isEmpty() ? QString{} : canonicalCacheRoot(m_path)),
      m_registry(std::make_shared<Registry>()) {}

QString AssetCacheRoot::leaseKey(const QString& path) const {
    const auto absolute = QDir::cleanPath(QFileInfo(path).absoluteFilePath());
    if (m_path.isEmpty() || m_path == m_canonicalPath) {
        return absolute;
    }
    const QString configuredPrefix = m_path.endsWith(u'/') ? m_path : m_path + u'/';
    if (absolute.startsWith(configuredPrefix)) {
        return absolute;
    }
    const QString canonicalPrefix = m_canonicalPath.endsWith(u'/') ? m_canonicalPath : m_canonicalPath + u'/';
    if (absolute.startsWith(canonicalPrefix)) {
        return configuredPrefix + absolute.mid(canonicalPrefix.size());
    }
    return absolute;
}

std::shared_ptr<std::mutex> AssetCacheRoot::folderMutex(const QString& dir) const {
    const auto key = pathKey(dir);
    const std::lock_guard lock(m_registry->mutex);
    auto& weak = m_registry->folders[key];
    if (auto mutex = weak.lock()) {
        return mutex;
    }
    // Concurrent evictions on the same folder share this mutex independently of
    // the registry lookup; the last holder releases it.
    auto mutex = std::make_shared<std::mutex>();
    weak = mutex;
    return mutex;
}

AssetCacheRoot::Lease AssetCacheRoot::lease(const QString& path) const {
    if (path.isEmpty()) {
        return {};
    }
    // Shared ownership via aliasing constructor: releases LeaseHolder when the last Lease drops.
    auto holder = std::make_shared<LeaseHolder>(m_registry, leaseKey(path));
    return Lease(holder, &holder->path);
}

bool AssetCacheRoot::removeIfUnprotected(const QString& path) const {
    const auto key = leaseKey(path);
    const std::lock_guard lock(m_registry->mutex);
    if (m_registry->leases.contains(key)) {
        return false;
    }
    if (path.endsWith(u".media")) {
        const PayloadPin pin(path + QStringLiteral(".pin"), true);
        if (!pin) {
            return false;
        }
        const PayloadPin partPin(path + QStringLiteral(".part.lock"), true);
        if (!partPin) {
            return false;
        }
        return QFile::remove(path);
    }
    return QFile::remove(path);
}

void AssetCacheRoot::evict(qint64 budget, const QString& justFetched, const std::function<void()>& afterScan) const {
    evict(budget, justFetched, afterScan, false);
}

void AssetCacheRoot::evict(qint64 budget, const QString& justFetched,
                           const std::function<void()>& afterScan, bool fetchedFolderLocked) const {
    if (budget <= 0 || m_path.isEmpty()) {
        return;
    }
    struct Entry {
        QString path;
        QDateTime used;
        qint64 size;
    };
    std::vector<Entry> files;
    qint64 total = 0;
    QDirIterator it(m_path, QDir::Files, QDirIterator::Subdirectories);
    while (it.hasNext()) {
        const QFileInfo info(it.next());
        const QString name = info.fileName();
        // Payload files only: not locks, partials, bitmaps, raw documents or reports.
        if (name.startsWith(u'.') || name.endsWith(u".part") || name.endsWith(u".total") ||
            name.endsWith(u".json") || name.endsWith(u".pin") || name.endsWith(u".lock") ||
            name.endsWith(u".bitmap")) {
            continue;
        }
        files.push_back({info.absoluteFilePath(), (std::max)(info.lastRead(), info.lastModified()), info.size()});
        total += info.size();
    }
    if (total <= budget) {
        return;
    }
    std::sort(files.begin(), files.end(), [](const Entry& a, const Entry& b) { return a.used < b.used; });
    if (afterScan) {
        afterScan();
    }
    const QString fetchedPath = pathKey(justFetched);
    const QString fetchedFolder = pathKey(QFileInfo(justFetched).absolutePath());
    for (const Entry& e : files) {
        if (total <= budget) {
            break;
        }
        if (pathKey(e.path) == fetchedPath) {
            continue;
        }
        // A folder another worker holds is in use; leave it.
        const QString folder = QFileInfo(e.path).absolutePath();
        const bool ownFolder = fetchedFolderLocked && pathKey(folder) == fetchedFolder;
        const auto threadMutex = folderMutex(folder);
        std::unique_lock<std::mutex> threadLock(*threadMutex, std::defer_lock);
        if (!ownFolder && !threadLock.try_lock()) {
            continue;
        }
        QLockFile folderLock(folder + QStringLiteral("/.compat.lock"));
        folderLock.setStaleLockTime(0);
        if (!ownFolder && !folderLock.tryLock(0)) {
            continue;
        }
        // The Host cache publishes and evicts under this lock, in any process.
        const PayloadPin publishing(folder + QStringLiteral("/.lock"), true);
        if (!publishing) {
            continue;
        }
        if (removeIfUnprotected(e.path)) {
            total -= e.size;
        }
    }
}

}  // namespace nt::server
