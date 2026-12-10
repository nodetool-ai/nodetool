#include "aiassist/VoicingDuration.h"
#include "assets/AssetMedia.h"
#include "preview/FfmpegSource.h"
#include "server/GenerationTarget.h"
#include <QFile>
#include <QFileInfo>
#include <QTemporaryDir>
#include <QUrl>
#include <array>
#include <cmath>
#include <utility>

namespace nt::aiassist {
namespace {
QString extensionFor(const QUrl& url, const QString& contentType) {
    const QString suffix = QFileInfo(url.path()).suffix().toLower();
    if (!suffix.isEmpty() && suffix.size() <= 5) {
        return suffix;
    }
    const QString mime = contentType.section(QLatin1Char(';'), 0, 0).trimmed().toLower();
    constexpr std::array<std::pair<QLatin1StringView, QLatin1StringView>, 10> kByType = {{
        {QLatin1StringView("video/mp4"), QLatin1StringView("mp4")},
        {QLatin1StringView("video/webm"), QLatin1StringView("webm")},
        {QLatin1StringView("video/quicktime"), QLatin1StringView("mov")},
        {QLatin1StringView("audio/wav"), QLatin1StringView("wav")},
        {QLatin1StringView("audio/x-wav"), QLatin1StringView("wav")},
        {QLatin1StringView("audio/mpeg"), QLatin1StringView("mp3")},
        {QLatin1StringView("audio/mp4"), QLatin1StringView("m4a")},
        {QLatin1StringView("audio/ogg"), QLatin1StringView("ogg")},
        {QLatin1StringView("audio/flac"), QLatin1StringView("flac")},
        {QLatin1StringView("audio/webm"), QLatin1StringView("webm")},
    }};
    for (const auto& [type, ext] : kByType) {
        if (mime == type) {
            return QString(ext);
        }
    }
    return QStringLiteral("bin");
}
}  // namespace

double voicingDurationMs(nt::server::SessionRpcClient& client, const QJsonObject& asset) {
    const double seconds = asset.value("duration").toDouble();
    if (std::isfinite(seconds) && seconds > 0) {
        return seconds * 1000;
    }
    if (client.cancelled()) {
        return 0;
    }
    if (asset.value(u"content_type").toString() == u"folder" ||
        asset.value(u"offline").toBool(false)) {
        return 0;
    }
    const QString getUrl = asset.value(u"get_url").toString();
    if (getUrl.isEmpty()) {
        return 0;
    }
    QTemporaryDir staging;
    if (!staging.isValid()) {
        return 0;
    }
    const QUrl resolvedUrl = client.resolve(getUrl);
    const QString ext = extensionFor(resolvedUrl, asset.value(u"content_type").toString());
    const QString stagedPath = staging.filePath(QStringLiteral("original.") + ext);
    QFile out(stagedPath);
    if (!out.open(QIODevice::WriteOnly)) {
        return 0;
    }
    const auto resp = client.download(getUrl, out);
    const bool flushed = out.flush();
    out.close();
    if (!flushed || !resp.networkError.isEmpty() || resp.status < 200 || resp.status >= 300 || client.cancelled()) {
        return 0;
    }
    if (asset.value(u"size").isDouble()) {
        const double rawSize = asset.value(u"size").toDouble();
        if (std::isfinite(rawSize) && rawSize >= 0 && QFileInfo(stagedPath).size() != static_cast<qint64>(rawSize)) {
            return 0;
        }
    }
    const auto facts = nt::probeMedia(stagedPath.toStdString());
    return facts.opened && std::isfinite(facts.durationSec) && facts.durationSec > 0 ? facts.durationSec * 1000 : 0;
}

double voicingDurationMs(nt::server::TargetClient& client, const QJsonObject& asset) {
    if (auto* server = client.server()) {
        return voicingDurationMs(*server, asset);
    }
    const double seconds = asset.value("duration").toDouble();
    if (std::isfinite(seconds) && seconds > 0) {
        return seconds * 1000;
    }
    const auto media = client.media();
    if (!media) {
        return 0;
    }
    const auto original = nt::assets::resolveOriginalMedia(*media, asset.value(u"id").toString());
    if (!original.ok()) {
        return 0;
    }
    const auto facts = nt::probeMedia(original.path.toStdString());
    return facts.opened && std::isfinite(facts.durationSec) && facts.durationSec > 0 ? facts.durationSec * 1000 : 0;
}
}  // namespace nt::aiassist
