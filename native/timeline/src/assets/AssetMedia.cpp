#include "assets/AssetMedia.h"

#include "assets/AssetClip.h"
#include "preview/FfmpegSource.h"

#include "model/DocumentFields.h"
#include "server/CacheRoot.h"
#include "server/ServerTimelineMedia.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"
#include "server/WorkerStopBridge.h"

#include <nodetool/media/remote.h>

#include <QDir>

#include <array>
#include <chrono>
#include <cmath>
#include <iterator>
#include <utility>

namespace nt::assets {
namespace {

QString sanitizePart(const QString& input) {
    QString out;
    out.reserve(std::min<qsizetype>(input.size(), 64));
    for (const QChar ch : input) {
        if (out.size() >= 64) { break; }
        const ushort u = ch.unicode();
        const bool ok = (u >= 'A' && u <= 'Z') || (u >= 'a' && u <= 'z') || (u >= '0' && u <= '9') ||
                        u == '.' || u == '_' || u == '-';
        out.append(ok ? ch : QChar('_'));
    }
    if (out.isEmpty() || out == u"." || out == u"..") { return QStringLiteral("_"); }
    return out;
}

nodetool::MediaRef mediaRefFor(QString raw) {
    raw = raw.trimmed();
    if (raw.startsWith(u"package://")) {
        return {nodetool::MediaRef::Kind::Package, raw.toStdString()};
    }
    if (raw.startsWith(u"asset://")) {
        raw.remove(0, 8);
    }
    return {nodetool::MediaRef::Kind::Asset, raw.toStdString()};
}

struct AcquiredFile {
    std::shared_ptr<const nodetool::MediaLease> lease;
    std::string path;
    QString error;
    bool ok() const { return lease != nullptr && !path.empty(); }
};

AcquiredFile acquireComplete(nodetool::MediaStore& media, const nodetool::MediaRef& ref, nodetool::MediaUse use,
                             std::stop_token stop) {
    auto acquired = media.acquire(ref, {use, nodetool::Priority::Interactive}).wait(stop);
    if (!acquired) {
        return {{}, {}, QString::fromStdString(acquired.error().message)};
    }
    // Shared across Clip media handles and MediaProtection pins.
    auto lease = std::make_shared<const nodetool::MediaLease>(std::move(acquired).value());
    if (!lease->complete()) {
        auto done = lease->whenComplete().wait(stop);
        if (!done) {
            return {{}, {}, QString::fromStdString(done.error().message)};
        }
    }
    const auto compat = media.compatibilityPath(*lease);
    if (compat.empty()) {
        return {{}, {}, QStringLiteral("media lease has no local compatibility path")};
    }
    return {std::move(lease), compat.string(), {}};
}

std::shared_ptr<nodetool::MediaStore> openRemoteStoreFor(const QUrl& base, const QString& token,
                                                         const QString& accountKey, const QString& cacheDir) {
    nodetool::media::remote::Options opts;
    opts.baseUrl = base.toEncoded().toStdString();
    opts.token = token.toStdString();
    opts.accountKey = !accountKey.isEmpty() ? accountKey.toStdString()
                                            : nt::server::userKeyFor({}, token).toStdString();
    opts.cacheRoot = cacheDir.toStdString();
    opts.workThreads = 1;
    nodetool::MediaGrants grants;
    grants.ownerId = opts.accountKey;
    grants.readAssetMedia = true;
    grants.readPackageMedia = true;
    auto opened = nodetool::media::remote::open(std::move(opts), std::move(grants));
    if (!opened) { return nullptr; }
    return nt::server::shareMediaStore(std::move(opened).value());
}

}  // namespace

std::shared_ptr<const nodetool::MediaLease> bindLeaseToStore(
    std::shared_ptr<const nodetool::MediaLease> lease,
    std::shared_ptr<nodetool::MediaStore> store) {
    if (!lease || !store) {
        return lease;
    }
    struct LeaseAndStore {
        // Declared before `lease` so `lease` is destroyed first while `store` is still alive.
        std::shared_ptr<nodetool::MediaStore> store;
        std::shared_ptr<const nodetool::MediaLease> lease;
    };
    // Shared across clips, decoders, and MediaProtection pins so the MediaStore shuts down
    // asynchronously only after every lease consumer has finished reading.
    auto holder = std::make_shared<LeaseAndStore>(LeaseAndStore{std::move(store), std::move(lease)});
    const nodetool::MediaLease* ptr = holder->lease.get();
    return std::shared_ptr<const nodetool::MediaLease>(std::move(holder), ptr);
}

void bindClipLeasesToStore(nt::Clip& clip, const std::shared_ptr<nodetool::MediaStore>& store) {
    if (!store) { return; }
    clip.media.picture = bindLeaseToStore(std::move(clip.media.picture), store);
    clip.media.audio = bindLeaseToStore(std::move(clip.media.audio), store);
    clip.media.original = bindLeaseToStore(std::move(clip.media.original), store);
}

MediaProtection::MediaProtection(QString cachePath, LeaseFn leaseFn, EvictFn evictFn)
    : m_cachePath(std::move(cachePath)), m_leaseFn(std::move(leaseFn)), m_evictFn(std::move(evictFn)) {}

void MediaProtection::evictIfConfigured(const QString& justFetched) const {
    if (!m_evictFn) { return; }
    bool ok = false;
    const qint64 mb = qEnvironmentVariable("NODETOOL_TIMELINE_CACHE_BUDGET_MB").toLongLong(&ok);
    const qint64 budget = ok ? mb * 1024 * 1024 : qint64(20) * 1024 * 1024 * 1024;
    if (budget > 0) {
        m_evictFn(budget, justFetched);
    }
}

MediaProtection::Lease MediaProtection::makeLease(const QString& path) const {
    if (m_leaseFn) { return m_leaseFn(path); }
    return std::make_shared<const QString>(path);
}

void MediaProtection::reset(QSet<QString> paths) {
    std::map<QString, Lease> replacement;
    for (const auto& path : paths) {
        if (!path.isEmpty()) {
            auto held = makeLease(path);
            const QString key = *held;
            replacement.try_emplace(key, std::move(held));
        }
    }
    const std::lock_guard lock(m_mutex);
    ++m_generation;
    m_paths.swap(replacement);
    m_fetched.clear();
    m_mediaLeases.clear();
}

void MediaProtection::replaceCurrent(QSet<QString> paths) {
    std::map<QString, Lease> replacement;
    for (const auto& path : paths) {
        if (!path.isEmpty()) {
            auto held = makeLease(path);
            const QString key = *held;
            replacement.try_emplace(key, std::move(held));
        }
    }
    const std::lock_guard lock(m_mutex);
    m_paths.swap(replacement);
    for (auto it = m_fetched.begin(); it != m_fetched.end();) {
        it = m_paths.contains(it->first) ? m_fetched.erase(it) : std::next(it);
    }
}

quint64 MediaProtection::generation() const {
    const std::lock_guard lock(m_mutex);
    return m_generation;
}

void MediaProtection::protect(const QString& path, std::optional<quint64> generation) {
    if (path.isEmpty()) { return; }
    const std::lock_guard lock(m_mutex);
    if (generation && *generation != m_generation) { return; }
    auto held = makeLease(path);
    const QString key = *held;
    if (!m_paths.contains(key) && !m_fetched.contains(key)) {
        m_fetched.emplace(key, std::move(held));
    }
}

void MediaProtection::pinLease(std::shared_ptr<const nodetool::MediaLease> lease,
                               std::optional<quint64> generation) {
    if (!lease) { return; }
    const std::lock_guard lock(m_mutex);
    if (generation && *generation != m_generation) { return; }
    m_mediaLeases.push_back(std::move(lease));
}

ResolvedMediaFile resolveOriginalMedia(nodetool::MediaStore& media, const QString& assetId, std::stop_token stop) {
    if (assetId.isEmpty()) {
        return {{}, QStringLiteral("missing asset id"), false, {}};
    }
    nt::server::WorkerStopBridge bridge(stop);
    const auto ref = mediaRefFor(assetId);
    const std::array<nodetool::MediaRef, 1> refs{ref};
    auto resolved = media.resolve(refs, nodetool::Priority::Interactive).wait(bridge.token());
    if (!resolved) {
        return {{}, QString::fromStdString(resolved.error().message), false, {}};
    }
    auto acquired = acquireComplete(media, ref, nodetool::MediaUse::Export, bridge.token());
    if (!acquired.ok()) {
        return {{}, acquired.error, false, {}};
    }
    return {QString::fromStdString(acquired.path), {}, false, std::move(acquired.lease)};
}

nt::Clip resolveDroppedMedia(nodetool::MediaStore& media, const QJsonObject& asset, const QJsonObject& raw,
                             const QString& cacheDir, std::stop_token stop) {
    nt::Clip clip;
    clip.node = nt::doc::clipNode(raw);
    const auto type = raw.value(u"mediaType").toString();
    clip.mediaType = type == u"image"    ? nt::MediaType::Image
                     : type == u"audio"  ? nt::MediaType::Audio
                     : type == u"model3d" ? nt::MediaType::Model3d
                                         : nt::MediaType::Video;
    const bool picture = clip.mediaType == nt::MediaType::Video || clip.mediaType == nt::MediaType::Image ||
                         clip.mediaType == nt::MediaType::Model3d;
    const bool audio = clip.mediaType == nt::MediaType::Video || clip.mediaType == nt::MediaType::Audio;
    const QString id = asset.value(u"id").toString();

    nt::server::WorkerStopBridge bridge(stop);
    bool failed = id.isEmpty();
    const auto ref = mediaRefFor(id);

    if (!failed) {
        const std::array<nodetool::MediaRef, 1> refs{ref};
        auto resolved = media.resolve(refs, nodetool::Priority::Interactive).wait(bridge.token());
        if (!resolved) { failed = true; }
    }

    if (!failed && picture) {
        auto acquired = acquireComplete(media, ref, nodetool::MediaUse::Picture, bridge.token());
        if (!acquired.ok()) {
            acquired = acquireComplete(media, ref, nodetool::MediaUse::Export, bridge.token());
        }
        if (acquired.ok()) {
            clip.mediaPath = acquired.path;
            clip.media.picture = acquired.lease;
            clip.pictureLoadState = nt::MediaLoadState::Ready;
            clip.pictureLoadError.clear();
            if (acquired.lease->variant() == nodetool::MediaVariant::Original ||
                acquired.lease->variant() == nodetool::MediaVariant::Package) {
                clip.originalMediaPath = acquired.path;
                clip.media.original = acquired.lease;
            }
        } else {
            failed = true;
        }
    }

    if (!failed && audio) {
        auto acquired = acquireComplete(media, ref, nodetool::MediaUse::Audio, bridge.token());
        if (!acquired.ok()) {
            acquired = acquireComplete(media, ref, nodetool::MediaUse::Export, bridge.token());
        }
        if (acquired.ok()) {
            clip.audioPath = acquired.path;
            clip.media.audio = acquired.lease;
            clip.audioLoadState = nt::MediaLoadState::Ready;
            clip.audioLoadError.clear();
            if (picture && clip.originalMediaPath.empty()) {
                clip.originalMediaPath = acquired.path;
                clip.media.original = acquired.lease;
            }
        } else {
            failed = true;
        }
    } else if (!failed && picture && clip.originalMediaPath.empty()) {
        auto acquired = acquireComplete(media, ref, nodetool::MediaUse::Export, bridge.token());
        if (acquired.ok()) {
            clip.originalMediaPath = acquired.path;
            clip.media.original = acquired.lease;
        } else {
            failed = true;
        }
    }

    if (failed) {
        if (picture && !cacheDir.isEmpty()) {
            clip.mediaPath = QDir(cacheDir).filePath(QStringLiteral("missing/") + sanitizePart(id)).toStdString();
        } else {
            clip.mediaPath.clear();
        }
        clip.audioPath.clear();
        clip.originalMediaPath.clear();
        clip.media = {};
        if (picture) {
            clip.pictureLoadState = nt::MediaLoadState::Failed;
        }
        if (audio) {
            clip.audioLoadState = nt::MediaLoadState::Failed;
        }
    }
    return clip;
}

namespace {
bool needsDuration(const QJsonObject& asset) {
    const auto type = assetMediaType(asset);
    const auto duration = asset.value(u"duration");
    return (type == u"video" || type == u"audio") && (duration.isNull() || duration.isUndefined());
}
}  // namespace

QJsonObject withProbedFileDuration(QJsonObject asset, const QString& localPath) {
    if (localPath.isEmpty() || !needsDuration(asset)) { return asset; }
    const auto facts = nt::probeMedia(localPath.toStdString());
    if (facts.opened && std::isfinite(facts.durationSec) && facts.durationSec > 0) {
        asset.insert(QStringLiteral("duration"), facts.durationSec);
    }
    return asset;
}

QJsonObject withProbedMediaDuration(nodetool::MediaStore& media, QJsonObject asset, std::stop_token stop) {
    if (!needsDuration(asset)) { return asset; }
    const auto resolved = resolveOriginalMedia(media, asset.value(u"id").toString(), std::move(stop));
    return resolved.ok() ? withProbedFileDuration(std::move(asset), resolved.path) : asset;
}

ResolvedMediaFile resolveOriginalMediaFromRemote(const QUrl& base, const QString& token, const QString& accountKey,
                                                 std::function<bool()> cancelled, const QString& assetId,
                                                 MediaProtection& protection) {
    auto store = openRemoteStoreFor(base, token, accountKey, protection.cachePath());
    if (!store) {
        return {{}, QStringLiteral("could not open remote media store"), false, {}};
    }
    nt::server::WorkerStopBridge bridge({}, std::move(cancelled));
    auto result = resolveOriginalMedia(*store, assetId, bridge.token());
    if (result.ok()) {
        // Keep the shareMediaStore-wrapped store alive until every lease consumer drops it.
        result.lease = bindLeaseToStore(std::move(result.lease), store);
        protection.protect(result.path);
        protection.pinLease(result.lease);
        protection.evictIfConfigured(result.path);
    }
    return result;
}

nt::Clip resolveDroppedMediaFromRemote(const QUrl& base, const QString& token, const QString& accountKey,
                                       std::function<bool()> cancelled, const QJsonObject& asset,
                                       const QJsonObject& raw, MediaProtection& protection, quint64 generation) {
    auto store = openRemoteStoreFor(base, token, accountKey, protection.cachePath());
    if (!store) {
        nt::Clip empty;
        empty.node = nt::doc::clipNode(raw);
        return empty;
    }
    nt::server::WorkerStopBridge bridge({}, std::move(cancelled));
    auto clip = resolveDroppedMedia(*store, asset, raw, protection.cachePath(), bridge.token());
    // Bind clip leases to `store` so playback reads succeed without cancelled-lease errors,
    // and `store` shuts down asynchronously via shareMediaStore on last lease drop.
    bindClipLeasesToStore(clip, store);
    if (!clip.mediaPath.empty()) { protection.protect(QString::fromStdString(clip.mediaPath), generation); }
    if (!clip.audioPath.empty()) { protection.protect(QString::fromStdString(clip.audioPath), generation); }
    if (!clip.originalMediaPath.empty()) {
        protection.protect(QString::fromStdString(clip.originalMediaPath), generation);
    }
    protection.pinLease(clip.media.picture, generation);
    protection.pinLease(clip.media.audio, generation);
    protection.pinLease(clip.media.original, generation);
    if (!clip.mediaPath.empty()) {
        protection.evictIfConfigured(QString::fromStdString(clip.mediaPath));
    } else if (!clip.audioPath.empty()) {
        protection.evictIfConfigured(QString::fromStdString(clip.audioPath));
    }
    return clip;
}

}  // namespace nt::assets
