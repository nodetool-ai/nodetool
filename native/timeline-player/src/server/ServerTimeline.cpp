#include "server/ServerTimeline.h"

#include "model/DocumentFields.h"
#include "model/TimelineJson.h"
#include "qt-json/DocumentJson.h"
#include "server/FieldAudit.h"
#include "server/ServerTimelineMedia.h"
#include <nodetool/documents/server.h>
#include <nodetool/media/cache.h>
#include <nodetool/media/remote.h>
#include <nodetool/session/session.h>
#include <nodetool/session/transport.h>

#include <QCryptographicHash>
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

constexpr const char* kTimelineClientHeader = "native-timeline/0.1.0";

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

namespace {

struct DocumentReadResult {
    QJsonObject data;
    QString code;
    QString message;
    QByteArray sourceJson = {};

    bool ok() const { return code.isEmpty() && message.isEmpty(); }
    QString describe() const {
        if (ok()) { return {}; }
        if (!message.isEmpty() && !code.isEmpty()) { return QStringLiteral("%1 (%2)").arg(message, code); }
        return !message.isEmpty() ? message : code;
    }
};

DocumentReadResult mapDocumentError(const nodetool::Error& error) {
    DocumentReadResult failed;
    switch (error.code) {
    case nodetool::Errc::Cancelled: failed.code = QStringLiteral("CANCELLED"); break;
    case nodetool::Errc::NotFound: failed.code = QStringLiteral("NOT_FOUND"); break;
    case nodetool::Errc::Unauthorized: failed.code = QStringLiteral("UNAUTHORIZED"); break;
    case nodetool::Errc::NotGranted: failed.code = QStringLiteral("FORBIDDEN"); break;
    case nodetool::Errc::WrongServer: failed.code = QStringLiteral("WRONG_SERVER"); break;
    case nodetool::Errc::Invalid: failed.code = QStringLiteral("BAD_REQUEST"); break;
    case nodetool::Errc::SignedOut: failed.code = QStringLiteral("UNAUTHORIZED"); break;
    default: failed.code = QStringLiteral("NETWORK"); break;
    }
    failed.message = QString::fromStdString(error.message);
    return failed;
}

DocumentReadResult parseEnvelopeBody(const nodetool::documents::DocumentEnvelope& envelope) {
    const auto view = envelope.body.view();
    const QByteArrayView bytes(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size()));
    QJsonValue doc;
    const auto source = nt::qtjson::jsonAt(bytes, {}, &doc);
    if (source.isEmpty() || !doc.isObject()) {
        return {{}, QStringLiteral("CORRUPT"), QStringLiteral("invalid timeline JSON from Documents")};
    }
    return {doc.toObject(), {}, {}, source};
}

DocumentReadResult parseTrpcDocumentResponse(int status, const std::string& body) {
    const QByteArray raw(body.data(), static_cast<qsizetype>(body.size()));
    QJsonParseError err{};
    const auto doc = QJsonDocument::fromJson(raw, &err);
    if (err.error != QJsonParseError::NoError || !doc.isObject()) {
        if (status >= 200 && status < 300) {
            return {{}, QStringLiteral("INVALID_JSON"), err.errorString()};
        }
        return {{}, QStringLiteral("HTTP_%1").arg(status), QStringLiteral("HTTP %1").arg(status)};
    }
    const QJsonObject root = doc.object();
    if (root.contains(u"error")) {
        const QJsonObject errObj = root.value(u"error").toObject();
        const QJsonObject dataObj = errObj.value(u"data").toObject();
        QString code = dataObj.value(u"code").toString();
        if (code.isEmpty()) { code = QStringLiteral("HTTP_%1").arg(status); }
        QString msg = errObj.value(u"message").toString();
        if (msg.isEmpty()) { msg = QStringLiteral("HTTP %1").arg(status); }
        return {{}, code, msg};
    }
    if (status < 200 || status >= 300) {
        return {{}, QStringLiteral("HTTP_%1").arg(status), QStringLiteral("HTTP %1").arg(status)};
    }
    QJsonValue data;
    const auto source = nt::qtjson::jsonAt(raw, {"result", "data"}, &data);
    if (source.isEmpty() || !data.isObject()) {
        return {{}, QStringLiteral("INVALID_JSON"), QStringLiteral("invalid tRPC result.data object")};
    }
    return {data.toObject(), {}, {}, source};
}

// Caller worker only. Reads the timeline document through Host Documents
// (injected Local/Remote Documents facade or nodetool::documents::server), or
// through an injected test media::remote::Transport. Never starts a nested Qt event loop.
DocumentReadResult readDocument(const ServerOpenOptions& options, const RpcAuthorization& sessionAuth) {
    namespace h = nodetool;
    namespace docs = nodetool::documents;
    namespace remote = nodetool::media::remote;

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

    if (options.documents) {
        auto loaded = options.documents
                          ->load(docs::DocumentKind::Timeline, options.timelineId.toStdString(), h::Priority::Interactive)
                          .wait(stop.get_token());
        interruption.request_stop();
        if (!loaded) { return mapDocumentError(loaded.error()); }
        return parseEnvelopeBody(loaded.value());
    }

    if (!options.transport) {
        docs::server::ServerOptions docOpts;
        docOpts.baseUrl = options.server.toEncoded().toStdString();
        docOpts.token = options.token.toStdString();
        docOpts.accountKey = !options.accountKey.isEmpty() ? options.accountKey.toStdString()
                                                           : sessionAuth.accountKey.toStdString();
        docOpts.expectedInstance = options.expectedInstance.toStdString();
        docOpts.workThreads = 1;
        docOpts.session = options.session;
        if (options.authorizer) {
            docOpts.authorizer = [sessionAuth](std::stop_token stopToken)
                -> h::Result<nodetool::session::Authorization> {
                if (stopToken.stop_requested()) { return h::detail::cancelled(); }
                if (sessionAuth.signedOut && sessionAuth.signedOut()) {
                    return h::Error{h::Errc::SignedOut, "account signed out", {}};
                }
                return nodetool::session::Authorization{sessionAuth.token.toStdString(), sessionAuth.signedOut};
            };
        }
        docs::DocumentGrants grants;
        grants.ownerId = docOpts.accountKey.empty() ? std::string("1") : docOpts.accountKey;
        grants.readDocuments = {docs::DocumentKind::Timeline};
        auto openedDocs = docs::server::open(std::move(docOpts), std::move(grants));
        if (!openedDocs) {
            interruption.request_stop();
            return mapDocumentError(openedDocs.error());
        }
        auto docFacade = std::move(openedDocs).value();
        auto loaded = docFacade
                          ->load(docs::DocumentKind::Timeline, options.timelineId.toStdString(), h::Priority::Interactive)
                          .wait(stop.get_token());
        interruption.request_stop();
        (void)docFacade->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
        if (!loaded) { return mapDocumentError(loaded.error()); }
        return parseEnvelopeBody(loaded.value());
    }

    auto net = options.transport();
    h::Completion<remote::Response> completion;
    auto operation = completion.operation();
    auto url = options.server.resolved(QUrl("/trpc/timeline.get"));
    const auto json = QJsonDocument(QJsonObject{{"id", options.timelineId}}).toJson(QJsonDocument::Compact);
    url.setQuery("input=" + QString::fromLatin1(QUrl::toPercentEncoding(QString::fromUtf8(json))), QUrl::StrictMode);
    remote::Request request;
    request.url = url.toEncoded().toStdString();
    request.headers = {{"x-nodetool-client", kTimelineClientHeader}};
    request.priority = h::Priority::Interactive;
    if (sessionAuth.signedOut && sessionAuth.signedOut()) { stop.request_stop(); }
    if (!sessionAuth.token.isEmpty()) { request.headers["authorization"] = "Bearer " + sessionAuth.token.toStdString(); }
    if (sessionAuth.signedOut) {
        net->watchSession(sessionAuth.signedOut, [completion] { completion.cancel(); });
    }
    net->send(std::move(request), {}, [completion](h::Result<remote::Response> response) mutable {
        completion.complete(std::move(response));
    }, stop.get_token());
    auto response = std::move(operation).wait(stop.get_token());
    interruption.request_stop();
    (void)net->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
    if (!response) {
        return {{},
                response.error().code == h::Errc::Cancelled ? QStringLiteral("CANCELLED") : QStringLiteral("NETWORK"),
                QString::fromStdString(response.error().message)};
    }
    return parseTrpcDocumentResponse(response.value().status, response.value().body);
}
} // namespace

static ServerOpenResult openServerTimelineImpl(const ServerOpenOptions& options,
                                               const std::optional<QJsonObject>& sourceDocument,
                                               const MediaProbe&) {
    QElapsedTimer total;
    total.start();
    ServerOpenResult out;
    const auto sessionAuth = options.authorizer ? options.authorizer(options.stop) : RpcAuthorization{options.token, {}};
    const QString effectiveAccountKey = !options.accountKey.isEmpty() ? options.accountKey : sessionAuth.accountKey;
    const QString sKey = serverKeyFor(options.server);
    const QString uKey = userKeyFor(effectiveAccountKey, options.token);
    QJsonObject report{
        {QStringLiteral("source"),
         QJsonObject{{QStringLiteral("server"), options.server.toString()},
                     {QStringLiteral("timelineId"), options.timelineId},
                     {QStringLiteral("user"), uKey},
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
    QByteArray rawBytes;
    if (sourceDocument) {
        raw = *sourceDocument;
        rawBytes = nt::qtjson::exactJson(raw);
    } else {
        const DocumentReadResult got = readDocument(options, sessionAuth);
        timings.insert(QStringLiteral("getMs"), static_cast<double>(step.elapsed()));
        if (!got.ok()) return fail(QStringLiteral("timeline.get: %1").arg(got.describe()));
        raw = got.data;
        rawBytes = got.sourceJson;
    }
    if (rawBytes.isEmpty()) { return fail(QStringLiteral("Invalid timeline document.")); }

    // D4: the raw document of the last load stays on disk next to the cache.
    if (!sourceDocument && !options.cacheRoot.path().isEmpty()) {
        const QString subdir = !options.rawBackupSubdir.isEmpty()
                                   ? options.rawBackupSubdir
                                   : (safePathPart(sKey) + u'/' + safePathPart(uKey));
        const QString userDir = QDir(options.cacheRoot.path()).filePath(subdir);
        const QString rawPath = QDir(userDir).filePath(QStringLiteral("timelines/%1.json").arg(safePathPart(options.timelineId)));
        // Written to a temporary file and renamed into place, so a failure keeps
        // the previous backup whole. A failure is reported, not a load error.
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

    ParseResult parsed = parseTimeline(raw);
    if (parsed.timeline) { parsed.timeline->sourceJson = rawBytes; }
    if (!parsed.timeline) {
        out.unsupportedColorSpaceVersion = parsed.unsupportedColorSpaceVersion;
        out.unsupportedColorSpaceVersionText = parsed.unsupportedColorSpaceVersionText;
        return fail(QStringLiteral("parse: %1").arg(parsed.error));
    }
    Timeline tl = std::move(*parsed.timeline);

    // Which clips need which asset. Derive initial slot load states from the
    // exact same validated references that ServerTimelineMedia::acquire() queues
    // so invalid or intentionally absent slots never remain Pending forever.
    std::set<QString> needs;
    QJsonArray missing;
    int mediaClips = 0;
    const auto expectsNoAsset = [](const QString& status) {
        return status == u"draft" || status == u"queued";
    };
    for (size_t i = 0; i < tl.clips.size(); ++i) {
        Clip& clip = tl.clips[i];
        const schema::TimelineClip& node = clip.node.get();
        const QString matteId = nt::doc::generatedMatteAssetId(node).trimmed();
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
        if (matteId.isEmpty()) {
            clip.matteLoadState = (!matteMediaPath.isEmpty() && matteStatus == u"ready")
                ? MediaLoadState::Ready
                : MediaLoadState::Unresolved;
            clip.matteLoadError.clear();
        } else if (!matteMediaPath.isEmpty()) {
            if (matteStatus == u"ready") {
                clip.matteLoadState = MediaLoadState::Ready;
                clip.matteLoadError.clear();
            } else if (matteStatus == u"failed" || matteStatus == u"missing") {
                clip.matteLoadState = MediaLoadState::Failed;
                clip.matteLoadError = "Invalid";
                clip.generatedMattePath.clear();
            } else {
                clip.matteLoadState = MediaLoadState::Unresolved;
                clip.matteLoadError.clear();
                clip.generatedMattePath.clear();
            }
        } else if (matteStatus != u"ready") {
            clip.generatedMattePath.clear();
            if (matteStatus == u"failed" || matteStatus == u"missing") {
                clip.matteLoadState = MediaLoadState::Failed;
                clip.matteLoadError = "Invalid";
            } else {
                clip.matteLoadState = MediaLoadState::Unresolved;
                clip.matteLoadError.clear();
            }
        } else {
            const auto ref = parseRef(matteId);
            if (ref.kind != AssetRef::Invalid) {
                needs.insert(ref.id);
                clip.matteLoadState = MediaLoadState::Pending;
                clip.matteLoadError.clear();
                clip.generatedMattePath.clear();
            } else {
                clip.matteLoadState = MediaLoadState::Failed;
                clip.matteLoadError = "Invalid";
                clip.generatedMattePath.clear();
                missing.append(QJsonObject{{QStringLiteral("clipId"), QString::fromStdString(clip.id)},
                    {QStringLiteral("assetId"), matteId}, {QStringLiteral("kind"), QStringLiteral("generatedMatte")},
                    {QStringLiteral("reason"), QStringLiteral("not an asset id or package URI")}});
            }
        }
        const bool pic = needsPicture(clip.mediaType);
        const bool aud = needsAudio(clip.mediaType);
        if (!pic && !aud) continue;
        ++mediaClips;
        const QString refText = clip.node.get().currentAssetIdOr().trimmed();
        const QString status = clip.node.get().statusOr();
        const auto setPrimary = [&](MediaLoadState state, const std::string& err) {
            if (pic) {
                clip.pictureLoadState = state;
                clip.pictureLoadError = err;
                clip.mediaPath.clear();
            }
            if (aud) {
                clip.audioLoadState = state;
                clip.audioLoadError = err;
                clip.audioPath.clear();
            }
        };
        if (refText.isEmpty() || !showsAsset(status)) {
            const bool noAssetExpected = !showsAsset(status) && expectsNoAsset(status);
            setPrimary(noAssetExpected ? MediaLoadState::Unresolved : MediaLoadState::Failed,
                       noAssetExpected ? std::string() : std::string("Invalid"));
            missing.append(QJsonObject{{QStringLiteral("clipId"), QString::fromStdString(clip.id)},
                                       {QStringLiteral("assetId"), refText},
                                       {QStringLiteral("reason"),
                                        refText.isEmpty() ? QStringLiteral("no currentAssetId")
                                                          : QStringLiteral("status %1 shows no asset").arg(status)}});
            continue;
        }
        const AssetRef ref = parseRef(refText);
        if (ref.kind == AssetRef::Invalid) {
            setPrimary(MediaLoadState::Failed, "Invalid");
            missing.append(QJsonObject{{QStringLiteral("clipId"), QString::fromStdString(clip.id)},
                                       {QStringLiteral("assetId"), refText},
                                       {QStringLiteral("reason"), QStringLiteral("not an asset id or package URI")}});
            continue;
        }
        needs.insert(ref.id);
        setPrimary(MediaLoadState::Pending, {});
    }

    std::map<std::string, QJsonObject> missingByClip;
    for (const auto& value : missing) {
        const auto error = value.toObject();
        if (error.value(u"kind").toString() == u"generatedMatte") { continue; }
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
    // The result and model binding can finish independently.
    std::shared_ptr<nodetool::MediaStore> session = options.media;
    if (!session) {
        nodetool::media::remote::Options mediaOptions;
        mediaOptions.baseUrl = options.server.toEncoded().toStdString();
        mediaOptions.token = options.token.toStdString();
        mediaOptions.accountKey = effectiveAccountKey.toStdString();
        mediaOptions.cacheRoot = options.cacheRoot.path().toStdString();
        if (options.authorizer) {
            mediaOptions.authorizer = [authorize = options.authorizer](std::stop_token stop)
                -> nodetool::Result<nodetool::media::remote::Authorization> {
                if (stop.stop_requested()) { return nodetool::detail::cancelled(); }
                auto auth = authorize(stop);
                return nodetool::media::remote::Authorization{auth.token.toStdString(), std::move(auth.signedOut)};
            };
        }
        if (options.transport) {
            mediaOptions.transport = options.transport();
        } else if (options.session) {
            mediaOptions.transport = nodetool::session::makeTransport(
                options.session->client(),
                /*ownsClientShutdown=*/false,
                std::chrono::seconds(30),
                options.session->egressPolicy());
        }
        auto store = nodetool::media::remote::open(std::move(mediaOptions), {.readAssetMedia = true, .readPackageMedia = true});
        if (store) {
            session = shareMediaStore(std::move(store).value());
        } else {
            const std::string code = mediaErrorCode(store.error().code).toStdString();
            for (auto& clip : tl.clips) {
                if (clip.pictureLoadState == MediaLoadState::Pending) {
                    clip.pictureLoadState = MediaLoadState::Failed;
                    clip.pictureLoadError = code;
                }
                if (clip.audioLoadState == MediaLoadState::Pending) {
                    clip.audioLoadState = MediaLoadState::Failed;
                    clip.audioLoadError = code;
                }
                if (clip.matteLoadState == MediaLoadState::Pending) {
                    clip.matteLoadState = MediaLoadState::Failed;
                    clip.matteLoadError = code;
                }
            }
            for (auto entry = assetsReport.begin(); entry != assetsReport.end(); ++entry) {
                auto error = entry->toObject();
                error.insert("state", "error");
                error.insert("code", mediaErrorCode(store.error().code));
                error.insert("error", QString::fromStdString(store.error().message));
                *entry = error;
            }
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
