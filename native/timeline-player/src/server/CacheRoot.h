#pragma once

// Local asset cache root, lease pins, path sanitization, and server/user keys.
// Qt-Network-free: completed payloads use MediaStore's .media files and .pin
// locks, while AssetCacheRoot tracks in-process leases and eviction.

#include <QString>
#include <QUrl>

#include <functional>
#include <memory>
#include <mutex>
#include <stop_token>

namespace nt::server {

inline constexpr const char* kClientHeader = "native-timeline/0.1.0";

struct RpcAuthorization {
    QString token;
    std::function<bool()> signedOut;
    QString accountKey = {};
};

using RpcAuthorizer = std::function<RpcAuthorization(std::stop_token)>;

// Thread-safe. Cache handles and leases share a root's state. The registry
// mutex guards lease counts and per-folder mutex lookup. The owner may go away
// while a worker still holds a lease.
class AssetCacheRoot {
public:
    // Shared ownership: multiple decoders and models may pin the same cached path.
    using Lease = std::shared_ptr<const QString>;

    explicit AssetCacheRoot(QString path = {});
    const QString& path() const { return m_path; }
    [[nodiscard]] Lease lease(const QString& path) const;
    void evict(qint64 budget, const QString& justFetched,
               const std::function<void()>& afterScan = {}) const;

private:
    struct Registry;
    struct LeaseHolder;
    void evict(qint64 budget, const QString& justFetched,
               const std::function<void()>& afterScan, bool fetchedFolderLocked) const;
    QString leaseKey(const QString& path) const;
    bool removeIfUnprotected(const QString& path) const;
    std::shared_ptr<std::mutex> folderMutex(const QString& dir) const;

    QString m_path;
    QString m_canonicalPath;
    // Shared between copies of AssetCacheRoot and outstanding LeaseHolder pins
    // so decoders may finish after the cache root handle is destroyed.
    std::shared_ptr<Registry> m_registry;
};

// A path-safe form of an id: [A-Za-z0-9._-], at most 64 chars, never "." or "..".
QString safePathPart(const QString& s);

// Stable cache namespace keys for a server origin and user/account credential.
QString serverKeyFor(const QUrl& base);
QString userKeyFor(const QString& accountKey, const QString& token);

}  // namespace nt::server
