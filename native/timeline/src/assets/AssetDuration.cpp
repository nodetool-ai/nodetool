#include "assets/AssetDuration.h"

#include "assets/AssetClip.h"
#include "assets/AssetMedia.h"
#include "preview/FfmpegSource.h"

#include <nodetool/media/remote.h>

#include <QTemporaryDir>

#include <chrono>
#include <cmath>

namespace nt::assets {

QJsonObject withProbedVideoDuration(nodetool::MediaStore& media, QJsonObject asset, std::stop_token stop) {
    const auto duration = asset.value(u"duration");
    if (assetMediaType(asset) != u"video" || (!duration.isNull() && !duration.isUndefined())) { return asset; }
    const auto resolved = resolveOriginalMedia(media, asset.value(u"id").toString(), stop);
    if (!resolved.ok()) { return asset; }
    const auto facts = nt::probeMedia(resolved.path.toStdString());
    if (facts.opened && std::isfinite(facts.durationSec) && facts.durationSec > 0) {
        asset.insert(QStringLiteral("duration"), facts.durationSec);
    }
    return asset;
}

QJsonObject withProbedVideoDurationFromRemote(const QUrl& base, const QString& token, const QString& accountKey,
                                              QJsonObject asset) {
    const auto duration = asset.value(u"duration");
    if (assetMediaType(asset) != u"video" || (!duration.isNull() && !duration.isUndefined())) { return asset; }
    QTemporaryDir staging;
    if (!staging.isValid()) { return asset; }
    nodetool::media::remote::Options opts;
    opts.baseUrl = base.toEncoded().toStdString();
    opts.token = token.toStdString();
    opts.accountKey = accountKey.toStdString();
    opts.cacheRoot = staging.path().toStdString();
    opts.workThreads = 1;
    nodetool::MediaGrants grants;
    grants.ownerId = opts.accountKey;
    grants.readAssetMedia = true;
    grants.readPackageMedia = true;
    auto opened = nodetool::media::remote::open(std::move(opts), std::move(grants));
    if (!opened) { return asset; }
    auto store = std::move(opened).value();
    auto out = withProbedVideoDuration(*store, std::move(asset));
    (void)store->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    return out;
}

}  // namespace nt::assets
