#include "server/ServerTimeline.h"

#include "model/DocumentFields.h"
#include "model/TimelineJson.h"
#include "server/FieldAudit.h"
#include "server/ServerClient.h"
#include "server/ServerTimelineMedia.h"
#include <nodetool/media/remote.h>

#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QRegularExpression>
#include <QSaveFile>
#include <QUrlQuery>

#include <map>
#include <set>
#include <QThread>
#include <QPointer>
#include <condition_variable>
#include <thread>

namespace nt::server {
namespace {


QString extensionFor(const QUrl& url, const QString& contentType) {
    const QString suffix = QFileInfo(url.path()).suffix().toLower();
    if (!suffix.isEmpty() && suffix.size() <= 5) return suffix;
    static const std::map<QString, QString> byType = {
        {QStringLiteral("video/mp4"), QStringLiteral("mp4")},   {QStringLiteral("video/webm"), QStringLiteral("webm")},
        {QStringLiteral("video/quicktime"), QStringLiteral("mov")}, {QStringLiteral("image/png"), QStringLiteral("png")},
        {QStringLiteral("image/jpeg"), QStringLiteral("jpg")},  {QStringLiteral("image/webp"), QStringLiteral("webp")},
        {QStringLiteral("audio/wav"), QStringLiteral("wav")},   {QStringLiteral("audio/mpeg"), QStringLiteral("mp3")},
        {QStringLiteral("model/gltf-binary"), QStringLiteral("glb")},
        {QStringLiteral("model/gltf+json"), QStringLiteral("gltf")},
    };
    const auto it = byType.find(contentType.toLower());
    return it != byType.end() ? it->second : QStringLiteral("bin");
}

// `currentAssetId` forms: a server asset id, `asset://<id>`, or a
// `package://<pkg>/<path>` file that ships with a node package.
struct AssetRef {
    enum Kind { Asset, Package, Invalid } kind = Invalid;
    QString id;     // asset id, or the package URI
};

AssetRef parseRef(const QString& raw) {
    static const QRegularExpression assetId(QStringLiteral("^[0-9a-f]{32}$"));
    AssetRef ref;
    QString s = raw.trimmed();
    if (s.startsWith(u"package://")) {
        const QString rest = s.mid(10);
        const int slash = rest.indexOf(u'/');
        if (slash > 0 && slash < rest.size() - 1) {
            ref.kind = AssetRef::Package;
            ref.id = s;
        }
        return ref;
    }
    if (s.startsWith(u"asset://")) s = s.mid(8);
    if (assetId.match(s).hasMatch()) {
        ref.kind = AssetRef::Asset;
        ref.id = s;
    }
    return ref;
}


bool showsAsset(const QString& status) {
    return status == u"generated" || status == u"stale" || status == u"locked" || status == u"generating";
}

bool needsPicture(MediaType t) { return t == MediaType::Video || t == MediaType::Image || t == MediaType::Model3d; }
bool needsAudio(MediaType t) { return t == MediaType::Video || t == MediaType::Audio; }

}  // namespace

QString assetIdForReference(const QString& reference) {
    const auto ref = parseRef(reference);
    return ref.kind == AssetRef::Asset ? ref.id : QString{};
}

QString originalVersion(const QJsonObject& asset) {
    const auto revision = asset.value("updated_at").toString().toStdString() + ":" +
        std::to_string(asset.value("size").toDouble(-1)) + ":" + asset.value("content_type").toString().toStdString();
    return QString::fromStdString(nodetool::media::cache::digest(revision));
}

std::optional<RemoteFile> originalFile(const ServerClient& client, const QJsonObject& asset, QString* why) {
    if (asset.value(u"content_type").toString() == u"folder") {
        *why = QStringLiteral("the asset is a folder");
        return std::nullopt;
    }
    if (asset.value(u"offline").toBool(false)) {
        *why = QStringLiteral("the asset's file is offline");
        return std::nullopt;
    }
    const QString getUrl = asset.value(u"get_url").toString();
    if (getUrl.isEmpty()) {
        *why = QStringLiteral("the asset has no get_url");
        return std::nullopt;
    }
    RemoteFile f;
    f.url = client.resolve(getUrl);
    f.version = originalVersion(asset);
    f.expectedSize = asset.value(u"size").isDouble() ? static_cast<qint64>(asset.value(u"size").toDouble()) : -1;
    f.ext = extensionFor(f.url, asset.value(u"content_type").toString());
    return f;
}

std::optional<RemoteFile> proxyFile(const ServerClient& client, const QJsonObject& asset, QString* why) {
    if (!asset.contains(u"proxy_status")) {
        *why = QStringLiteral("no proxy on this server");
        return std::nullopt;
    }
    const QString status = asset.value(u"proxy_status").toString();
    if (status != u"ready") {
        *why = status == u"queued" || status == u"running" ? QStringLiteral("proxy pending (%1)").arg(status)
                                                            : QStringLiteral("proxy %1").arg(status);
        return std::nullopt;
    }
    const QString proxyUrl = asset.value(u"proxy_url").toString();
    if (proxyUrl.isEmpty()) {
        *why = QStringLiteral("proxy ready but proxy_url is empty");
        return std::nullopt;
    }
    RemoteFile f;
    f.url = client.resolve(proxyUrl);
    f.version = QUrlQuery(f.url).queryItemValue(QStringLiteral("v"));
    if (f.version.isEmpty()) {
        *why = QStringLiteral("proxy_url has no ?v= version");
        return std::nullopt;
    }
    f.ext = extensionFor(f.url, QString());
    return f;
}

namespace {
// Caller worker only. Net completes an Op and never runs a nested event loop here.
QueryResult readDocument(const ServerOpenOptions& options) {
    namespace h = nodetool;
    namespace remote = nodetool::media::remote;
    auto net = options.transport ? options.transport() : remote::makeNetTransport();
    h::Completion<remote::Response> completion;
    auto operation = completion.operation();
    std::stop_source stop;
    std::stop_callback stopped(options.stop, [&stop] { stop.request_stop(); });
    // Interruption remains supported for older QThread-owned loading callers.
    const QPointer<QThread> caller(QThread::currentThread());
    std::jthread interruption([caller, &stop](std::stop_token monitorStop) {
        std::mutex mutex;
        std::condition_variable_any wake;
        std::unique_lock lock(mutex);
        while (!monitorStop.stop_requested() && !stop.stop_requested()) {
            if (caller && caller->isInterruptionRequested()) { stop.request_stop(); break; }
            (void)wake.wait_for(lock, monitorStop, std::chrono::milliseconds(5), [] { return false; });
        }
    });
    auto url = options.server.resolved(QUrl("/trpc/timeline.get"));
    const auto json = QJsonDocument(QJsonObject{{"id", options.timelineId}}).toJson(QJsonDocument::Compact);
    url.setQuery("input=" + QString::fromLatin1(QUrl::toPercentEncoding(QString::fromUtf8(json))), QUrl::StrictMode);
    remote::Request request{url.toEncoded().toStdString(), {{"x-nodetool-client", kClientHeader}}, h::Priority::Interactive};
    auto authorization = options.authorizer ? options.authorizer(stop.get_token()) : RequestAuthorization{options.token, {}};
    if (authorization.signedOut && authorization.signedOut()) { stop.request_stop(); }
    if (!authorization.token.isEmpty()) { request.headers["authorization"] = "Bearer " + authorization.token.toStdString(); }
    if (authorization.signedOut) {
        net->watchSession(authorization.signedOut, [completion] { completion.cancel(); });
    }
    net->send(std::move(request), {}, [completion](h::Result<remote::Response> response) mutable {
        completion.complete(std::move(response));
    }, stop.get_token());
    auto response = std::move(operation).wait(stop.get_token());
    interruption.request_stop();
    (void)net->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
    if (!response) {
        QueryResult failed;
        failed.error.code = response.error().code == h::Errc::Cancelled ? "CANCELLED" : "NETWORK";
        failed.error.message = QString::fromStdString(response.error().message);
        return failed;
    }
    HttpResponse wire;
    wire.status = response.value().status;
    wire.body = QByteArray::fromStdString(response.value().body);
    return parseTrpcResponse(wire);
}
} // namespace

static ServerOpenResult openServerTimelineImpl(const ServerOpenOptions& options,
                                               const std::optional<QJsonObject>& sourceDocument,
                                               const MediaProbe&) {
    QElapsedTimer total;
    total.start();
    ServerOpenResult out;
    const auto sessionAuth = options.authorizer ? options.authorizer(options.stop) : RequestAuthorization{options.token, {}};
    ServerClient client(options.server, options.token);
    client.setExpectedInstance(options.expectedInstance);
    if (options.authorizer) { client.setAuthorizer([sessionAuth](std::stop_token) { return sessionAuth; }); }
    QJsonObject report{
        {QStringLiteral("source"),
         QJsonObject{{QStringLiteral("server"), options.server.toString()},
                     {QStringLiteral("timelineId"), options.timelineId},
                     {QStringLiteral("user"), client.userKey()},
                     {QStringLiteral("cacheRoot"), options.cacheRoot.path()}}},
    };
    QJsonObject timings;
    auto fail = [&](const QString& error) {
        timings.insert(QStringLiteral("totalMs"), static_cast<double>(total.elapsed()));
        report.insert(QStringLiteral("timings"), timings);
        report.insert(QStringLiteral("error"), error);
        out.error = error;
        out.report = report;
        return out;
    };

    QElapsedTimer step;
    step.start();
    QJsonObject raw;
    if (sourceDocument) {
        raw = *sourceDocument;
    } else {
        auto readOptions = options;
        if (options.authorizer) { readOptions.authorizer = [sessionAuth](std::stop_token) { return sessionAuth; }; }
        const QueryResult got = readDocument(readOptions);
        timings.insert(QStringLiteral("getMs"), static_cast<double>(step.elapsed()));
        if (!got.ok()) return fail(QStringLiteral("timeline.get: %1").arg(got.describe()));
        raw = got.data.toObject();
    }
    const QByteArray rawBytes = QJsonDocument(raw).toJson(QJsonDocument::Compact);

    // D4: the raw document of the last load stays on disk next to the cache.
    const QString userDir = QDir(options.cacheRoot.path())
                                .filePath(safePathPart(client.serverKey()) + u'/' + safePathPart(client.userKey()));
    const QString rawPath = QDir(userDir).filePath(QStringLiteral("timelines/%1.json").arg(safePathPart(options.timelineId)));
    // Written to a temporary file and renamed into place, so a failure keeps
    // the previous backup whole. A failure is reported, not a load error.
    if (!sourceDocument) {
        QString backupError;
        if (!QDir().mkpath(QFileInfo(rawPath).absolutePath())) {
            backupError = QStringLiteral("cannot create %1").arg(QFileInfo(rawPath).absolutePath());
        } else {
            QSaveFile f(rawPath);
            if (!f.open(QIODevice::WriteOnly)) {
                backupError = QStringLiteral("cannot open %1: %2").arg(rawPath, f.errorString());
            } else if (f.write(rawBytes) != rawBytes.size()) {
                backupError = QStringLiteral("cannot write %1: %2").arg(rawPath, f.errorString());
                f.cancelWriting();
            } else if (!f.commit()) {
                backupError = QStringLiteral("cannot save %1: %2").arg(rawPath, f.errorString());
            }
        }
        if (backupError.isEmpty()) {
            report.insert(QStringLiteral("rawDocument"), rawPath);
        } else {
            report.insert(QStringLiteral("rawDocumentError"), backupError);
        }
    }
    report.insert(QStringLiteral("fields"), auditTimelineFields(raw));

    ParseResult parsed = parseTimelineJson(rawBytes);
    if (!parsed.timeline) {
        out.unsupportedColorSpaceVersion = parsed.unsupportedColorSpaceVersion;
        out.unsupportedColorSpaceVersionText = parsed.unsupportedColorSpaceVersionText;
        return fail(QStringLiteral("parse: %1").arg(parsed.error));
    }
    Timeline tl = std::move(*parsed.timeline);

    // Which clips need which asset.
    std::set<QString> needs;
    QJsonArray missing;
    int mediaClips = 0;
    for (size_t i = 0; i < tl.clips.size(); ++i) {
        const Clip& clip = tl.clips[i];
        const schema::TimelineClip& node = clip.node.get();
        const QString matteId = nt::doc::generatedMatteAssetId(node);
        QString matteStatus = QStringLiteral("ready");
        QString matteMediaPath;
        if (node.generatedMatte()) {
            const auto& matte = node.generatedMatte()->get();
            matteStatus = matte.statusOr(QStringLiteral("ready"));
            matteMediaPath = matte.extras.value(u"mediaPath").toString();
        } else {
            const QJsonObject matte = node.extras.value(u"generatedMatte").toObject();
            matteStatus = matte.value(u"status").toString(QStringLiteral("ready"));
            matteMediaPath = matte.value(u"mediaPath").toString();
        }
        if (matteStatus == "ready" && !matteId.isEmpty() && matteMediaPath.isEmpty()) {
            const auto ref = parseRef(matteId);
            if (ref.kind != AssetRef::Invalid) {
                needs.insert(ref.id);
            } else {
                missing.append(QJsonObject{{QStringLiteral("clipId"), QString::fromStdString(clip.id)},
                    {QStringLiteral("assetId"), matteId}, {QStringLiteral("kind"), QStringLiteral("generatedMatte")},
                    {QStringLiteral("reason"), QStringLiteral("not an asset id or package URI")}});
            }
        }
        const bool pic = needsPicture(clip.mediaType);
        const bool aud = needsAudio(clip.mediaType);
        if (!pic && !aud) continue;
        ++mediaClips;
        const QString refText = clip.node.get().currentAssetIdOr();
        const QString status = clip.node.get().statusOr();
        if (refText.isEmpty() || !showsAsset(status)) {
            missing.append(QJsonObject{{QStringLiteral("clipId"), QString::fromStdString(clip.id)},
                                       {QStringLiteral("assetId"), refText},
                                       {QStringLiteral("reason"),
                                        refText.isEmpty() ? QStringLiteral("no currentAssetId")
                                                          : QStringLiteral("status %1 shows no asset").arg(status)}});
            continue;
        }
        const AssetRef ref = parseRef(refText);
        if (ref.kind == AssetRef::Invalid) {
            missing.append(QJsonObject{{QStringLiteral("clipId"), QString::fromStdString(clip.id)},
                                       {QStringLiteral("assetId"), refText},
                                       {QStringLiteral("reason"), QStringLiteral("not an asset id or package URI")}});
            continue;
        }
        needs.insert(ref.id);
    }

    std::map<std::string, QJsonObject> missingByClip;
    for (const auto& value : missing) {
        const auto error = value.toObject();
        missingByClip.try_emplace(error.value("clipId").toString().toStdString(), error);
    }
    QJsonArray assetsReport;
    for (const auto& clip : tl.clips) {
        if (!needsPicture(clip.mediaType) && !needsAudio(clip.mediaType)) { continue; }
        QJsonObject entry{{"clipId", QString::fromStdString(clip.id)},
            {"assetId", clip.node.get().currentAssetIdOr()}, {"state", "pending"}};
        if (const auto error = missingByClip.find(clip.id); error != missingByClip.end()) {
            entry.insert("state", "error");
            entry.insert("code", "Invalid");
            entry.insert("error", error->second.value("reason"));
        }
        assetsReport.append(entry);
    }
    for (auto& clip : tl.clips) {
        if (needsPicture(clip.mediaType)) { clip.mediaPath = "pending://" + clip.id; }
    }
    nodetool::media::remote::Options mediaOptions;
    mediaOptions.baseUrl = options.server.toEncoded().toStdString();
    mediaOptions.token = options.token.toStdString();
    mediaOptions.accountKey = options.accountKey.toStdString();
    if (mediaOptions.accountKey.empty()) { mediaOptions.accountKey = sessionAuth.accountKey.toStdString(); }
    mediaOptions.cacheRoot = options.cacheRoot.path().toStdString();
    if (options.authorizer) {
        mediaOptions.authorizer = [authorize = options.authorizer](std::stop_token stop)
            -> nodetool::Result<nodetool::media::remote::Authorization> {
            if (stop.stop_requested()) { return nodetool::detail::cancelled(); }
            auto auth = authorize(stop);
            return nodetool::media::remote::Authorization{auth.token.toStdString(), std::move(auth.signedOut)};
        };
    }
    if (options.transport) { mediaOptions.transport = options.transport(); }
    auto store = nodetool::media::remote::open(std::move(mediaOptions), {.readAssetMedia = true, .readPackageMedia = true});
    // The result and model binding can finish independently.
    std::shared_ptr<nodetool::MediaStore> session;
    if (store) {
        session = shareMediaStore(std::move(store).value());
    } else {
        for (auto entry = assetsReport.begin(); entry != assetsReport.end(); ++entry) {
            auto error = entry->toObject();
            error.insert("state", "error");
            error.insert("code", mediaErrorCode(store.error().code));
            error.insert("error", QString::fromStdString(store.error().message));
            *entry = error;
        }
    }
    timings.insert("metadataMs", 0);
    timings.insert("downloadMs", 0);
    timings.insert("probeMs", 0);
    timings.insert("totalMs", static_cast<double>(total.elapsed()));
    report.insert("timings", timings);
    report.insert("assets", assetsReport);
    report.insert("missingAssets", missing);
    report.insert("rejectedMedia", QJsonArray{});
    report.insert("summary", QJsonObject{{"tracks", static_cast<int>(tl.tracks.size())},
        {"clips", static_cast<int>(tl.clips.size())}, {"mediaClips", mediaClips},
        {"downloads", 0}, {"downloadsBeforeDocument", 0}, {"cacheHits", 0},
        {"missingAssets", missing.size()}, {"rejectedMedia", 0},
        {"assets", static_cast<int>(needs.size())},
        {"unsupportedFields", report.value("fields").toObject().value("fields").toObject().size()}});
    if (session) { tl.pendingMedia = timelineMedia(std::move(session), tl.clips, report, sessionAuth.signedOut); }
    out.timeline = std::move(tl);
    out.report = std::move(report);
    return out;
}

ServerOpenResult openServerTimeline(const ServerOpenOptions& options, const MediaProbe& probe) {
    return openServerTimelineImpl(options, std::nullopt, probe);
}

ServerOpenResult resolveTimelineDocumentMedia(const ServerOpenOptions& options, const QJsonObject& raw,
                                              const MediaProbe& probe) {
    return openServerTimelineImpl(options, raw, probe);
}

}  // namespace nt::server
