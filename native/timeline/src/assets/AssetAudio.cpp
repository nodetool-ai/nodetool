#include "assets/AssetAudio.h"

#include "assets/AssetMedia.h"
#include "assets/AssetWav.h"
#include "audio/AudioSource.h"

#include <nodetool/media/remote.h>

#include <QTemporaryDir>
#include <QThread>

#include <chrono>

namespace nt::assets {

QJsonObject extractLinkedAudio(nodetool::MediaStore& media, nt::server::SessionRpcClient& client,
                               const QJsonObject& video, std::stop_token stop) {
    const QJsonObject failed{{QStringLiteral("outcome"), QStringLiteral("failed")}};
    const auto interrupted = [&stop] {
        return stop.stop_requested() || QThread::currentThread()->isInterruptionRequested();
    };
    if (interrupted()) { return failed; }
    QTemporaryDir staging;
    if (!staging.isValid()) { return failed; }
    const auto resolved = resolveOriginalMedia(media, video.value(u"id").toString(), stop);
    if (!resolved.ok() || interrupted()) { return failed; }
    std::string error;
    auto source = nt::audio::AudioSource::open(resolved.path.toStdString(), 48000, &error);
    if (interrupted()) { return failed; }
    if (!source) { return error == "no audio stream" ? QJsonObject{{QStringLiteral("outcome"), QStringLiteral("silent")}} : failed; }
    const auto wav = staging.filePath(QStringLiteral("audio.wav"));
    const auto frames = writeStereoWavStream(
        wav,
        [&source](std::span<float> buffer) -> qint64 {
            const auto count = source->read(buffer.data(), static_cast<std::int64_t>(buffer.size() / 2));
            return source->decodeErrors() == 0 ? count : -1;
        },
        interrupted);
    if (!frames || interrupted()) { return failed; }
    QJsonObject fields{{QStringLiteral("name"), video.value(u"name").toString() + QStringLiteral(" (audio)")},
                       {QStringLiteral("content_type"), QStringLiteral("audio/wav")},
                       {QStringLiteral("parent_id"), video.value(u"id")}};
    for (const auto& key : {QStringLiteral("project_id"), QStringLiteral("workflow_id")}) {
        if (!video.value(key).toString().isEmpty()) { fields.insert(key, video.value(key)); }
    }
    const auto uploaded = client.upload(fields, wav, QStringLiteral("audio/wav"));
    if (!uploaded.ok() || interrupted()) { return failed; }
    auto asset = uploaded.data.toObject();
    if (asset.value(u"id").toString().isEmpty()) { return failed; }
    if (!asset.value(u"duration").isDouble()) { asset.insert(QStringLiteral("duration"), static_cast<double>(*frames) / 48000); }
    return {{QStringLiteral("outcome"), QStringLiteral("audio")}, {QStringLiteral("asset"), asset}};
}

QJsonObject extractLinkedAudio(nt::server::SessionRpcClient& client, const QJsonObject& video) {
    QTemporaryDir staging;
    if (!staging.isValid()) { return {{QStringLiteral("outcome"), QStringLiteral("failed")}}; }
    nodetool::media::remote::Options opts;
    opts.baseUrl = client.base().toEncoded().toStdString();
    opts.token = client.token().toStdString();
    opts.accountKey = client.userKey().toStdString();
    opts.cacheRoot = staging.path().toStdString();
    opts.workThreads = 1;
    nodetool::MediaGrants grants;
    grants.ownerId = opts.accountKey;
    grants.readAssetMedia = true;
    grants.readPackageMedia = true;
    auto opened = nodetool::media::remote::open(std::move(opts), std::move(grants));
    if (!opened) { return {{QStringLiteral("outcome"), QStringLiteral("failed")}}; }
    auto store = std::move(opened).value();
    auto out = extractLinkedAudio(*store, client, video);
    (void)store->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    return out;
}

}  // namespace nt::assets
