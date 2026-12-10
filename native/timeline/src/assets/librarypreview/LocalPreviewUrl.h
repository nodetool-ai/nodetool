#pragma once

// The URL of the Library picture of a local asset, which
// LocalAssetPreviewProvider answers (LocalAssetPreviews.h). QtCore only, so
// the browser and its tests need no Qt Quick for it.

#include <QString>
#include <QUrl>
#include <QUrlQuery>

namespace nt::assets {

inline constexpr auto kLocalPreviewProvider = "localasset";

// image://localasset/<assetId>?kind=<image|video|audio>&v=<version>. The
// version (the row's updated_at) gives a changed asset a new URL, so the QML
// image cache does not show the old picture.
inline QString localPreviewUrl(const QString& assetId, const QString& kind, const QString& version) {
    QUrl url;
    url.setScheme(QStringLiteral("image"));
    url.setHost(QString::fromLatin1(kLocalPreviewProvider));
    url.setPath(QLatin1Char('/') + assetId);
    QUrlQuery query;
    query.addQueryItem(QStringLiteral("kind"), kind);
    if (!version.isEmpty()) { query.addQueryItem(QStringLiteral("v"), version); }
    url.setQuery(query);
    return url.toString(QUrl::FullyEncoded);
}

}  // namespace nt::assets
