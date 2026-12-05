#pragma once

#include "model/TimelineTypes.h"

#include <nodetool/media/media.h>

#include <QJsonObject>
#include <QSet>
#include <QString>
#include <QUrl>

#include <concepts>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <stop_token>
#include <vector>

namespace nt::assets {

// Result of acquiring an original media file through MediaStore.
struct ResolvedMediaFile {
    QString path;
    QString error;
    bool hit = false;
    // Shared with callers/models that keep the acquired file pinned after return.
    std::shared_ptr<const nodetool::MediaLease> lease;
    bool ok() const { return !path.isEmpty(); }
};

// Thread-safe. The mutex guards the current document paths, compatibility leases,
// and MediaStore leases.
class MediaProtection {
public:
    using Lease = std::shared_ptr<const QString>;
    using LeaseFn = std::function<Lease(const QString&)>;
    using EvictFn = std::function<void(qint64, const QString&)>;

    explicit MediaProtection(QString cachePath = {}, LeaseFn leaseFn = {}, EvictFn evictFn = {});

    template <typename CacheLike>
        requires requires(const CacheLike& cache, const QString& path) {
            { cache.path() } -> std::convertible_to<QString>;
            { cache.lease(path) } -> std::convertible_to<Lease>;
            cache.evict(qint64{}, path);
        }
    explicit MediaProtection(const CacheLike& cache)
        : MediaProtection(
              QString(cache.path()),
              [cache](const QString& path) { return cache.lease(path); },
              [cache](qint64 budget, const QString& keep) { cache.evict(budget, keep); }) {}

    const QString& cachePath() const noexcept { return m_cachePath; }
    void evictIfConfigured(const QString& justFetched) const;
    ~MediaProtection() = default;
    MediaProtection(const MediaProtection&) = delete;
    MediaProtection& operator=(const MediaProtection&) = delete;

    void reset(QSet<QString> paths);
    void replaceCurrent(QSet<QString> paths);
    quint64 generation() const;
    void protect(const QString& path, std::optional<quint64> generation = std::nullopt);
    void pinLease(std::shared_ptr<const nodetool::MediaLease> lease,
                  std::optional<quint64> generation = std::nullopt);

    template <typename CacheLike>
        requires requires(const CacheLike& cache, const QString& path) {
            { cache.lease(path) } -> std::convertible_to<Lease>;
        }
    static std::vector<Lease> leasePaths(const CacheLike& cache, const QSet<QString>& paths) {
        std::vector<Lease> leases;
        leases.reserve(paths.size());
        for (const auto& path : paths) {
            if (!path.isEmpty()) { leases.push_back(cache.lease(path)); }
        }
        return leases;
    }

private:
    Lease makeLease(const QString& path) const;

    const QString m_cachePath;
    const LeaseFn m_leaseFn;
    const EvictFn m_evictFn;
    // Guards m_paths, m_fetched, m_mediaLeases, and m_generation.
    mutable std::mutex m_mutex;
    std::map<QString, Lease> m_paths;
    std::map<QString, Lease> m_fetched;
    std::vector<std::shared_ptr<const nodetool::MediaLease>> m_mediaLeases;
    quint64 m_generation = 0;
};

// Binds a MediaLease's lifetime to the shared MediaStore that produced it so
// the store stays alive (and never cancels the lease) until the last reference
// to this lease drops.
std::shared_ptr<const nodetool::MediaLease> bindLeaseToStore(
    std::shared_ptr<const nodetool::MediaLease> lease,
    std::shared_ptr<nodetool::MediaStore> store);

// Binds every non-null lease on `clip.media` to `store`.
void bindClipLeasesToStore(nt::Clip& clip, const std::shared_ptr<nodetool::MediaStore>& store);

// Host MediaStore-backed media acquisition (works in Local Datastore and Remote modes).
ResolvedMediaFile resolveOriginalMedia(nodetool::MediaStore& media, const QString& assetId,
                                       std::stop_token stop = {});
nt::Clip resolveDroppedMedia(nodetool::MediaStore& media, const QJsonObject& asset, const QJsonObject& clip,
                             const QString& cacheDir = {}, std::stop_token stop = {});

// The asset with `duration` (seconds) from FFmpeg's probe of its file, when it is a video or
// audio asset that has none. The first reads a file on this machine, the second acquires the
// original through MediaStore. An asset that already has a duration, another media type, or a
// file that does not open comes back unchanged. Blocking: call them off the UI thread.
QJsonObject withProbedFileDuration(QJsonObject asset, const QString& localPath);
QJsonObject withProbedMediaDuration(nodetool::MediaStore& media, QJsonObject asset, std::stop_token stop = {});

// Remote-endpoint helpers backed internally by nodetool::media::remote::open (MediaStore).
ResolvedMediaFile resolveOriginalMediaFromRemote(const QUrl& base, const QString& token, const QString& accountKey,
                                                 std::function<bool()> cancelled, const QString& assetId,
                                                 MediaProtection& protection);
nt::Clip resolveDroppedMediaFromRemote(const QUrl& base, const QString& token, const QString& accountKey,
                                       std::function<bool()> cancelled, const QJsonObject& asset,
                                       const QJsonObject& clip, MediaProtection& protection, quint64 generation);

template <typename ClientLike>
    requires requires(const ClientLike& client) {
        { client.base() } -> std::convertible_to<QUrl>;
        { client.token() } -> std::convertible_to<QString>;
        { client.userKey() } -> std::convertible_to<QString>;
        { client.cancelled() } -> std::convertible_to<bool>;
    }
inline ResolvedMediaFile resolveOriginalMedia(ClientLike& client, const QString& assetId,
                                              MediaProtection& protection) {
    return resolveOriginalMediaFromRemote(client.base(), client.token(), client.userKey(),
                                          [&client] { return client.cancelled(); }, assetId, protection);
}

template <typename ClientLike>
    requires requires(const ClientLike& client) {
        { client.base() } -> std::convertible_to<QUrl>;
        { client.token() } -> std::convertible_to<QString>;
        { client.userKey() } -> std::convertible_to<QString>;
        { client.cancelled() } -> std::convertible_to<bool>;
    }
inline nt::Clip resolveDroppedMedia(ClientLike& client, const QJsonObject& asset, const QJsonObject& clip,
                                    MediaProtection& protection, quint64 generation) {
    return resolveDroppedMediaFromRemote(client.base(), client.token(), client.userKey(),
                                         [&client] { return client.cancelled(); }, asset, clip, protection, generation);
}

}  // namespace nt::assets
