#include "server/ServerSource.h"

#include "server/CacheRoot.h"
#include "server/ServerTimelineProbe.h"
#include "server/SessionRpc.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QStandardPaths>
#include <QUrlQuery>
#include <QVariant>

#include <cstdio>
#include <cstring>
#include <string>
#include <utility>


namespace nt::server {
namespace {

struct Args {
    bool active = false;
    bool list = false;
    QString server;
    QString timeline;
    QString cacheDir;
    QString token;
    QString reportPath;
    // A cloud timeline: `server` is the cloud origin and `token` the
    // account's access token, which main sets with setCloudToken.
    bool cloud = false;
    QString role;
    // Set with the token by setCloudToken.
    RpcAuthorizer authorizer;
    std::string label;  // the positional argument put into argv
};

Args& args() {
    // native-rules #14: function-local static mutable Args
    static Args a;
    return a;
}

// argv keeps a pointer into args().label, so loaded sources need separate storage.
std::optional<Args>& loadedSource() {
    // native-rules #14: function-local static mutable optional Args
    static std::optional<Args> source;
    return source;
}

QString defaultCacheDir() {
    const QString env = qEnvironmentVariable("NODETOOL_TIMELINE_CACHE_DIR");
    if (!env.isEmpty()) return env;
    const QString base = QStandardPaths::writableLocation(QStandardPaths::GenericCacheLocation);
    return QDir(base).filePath(QStringLiteral("nodetool-timeline/assets"));
}

bool isServerUrl(const QUrl& url) {
    return url.isValid() && (url.scheme() == u"http" || url.scheme() == u"https") && !url.host().isEmpty();
}

std::optional<SaveTarget> activeServerTargetFields() {
    if (args().active && args().cloud) return std::nullopt;
    const auto& loaded = loadedSource();
    const Args& a = loaded ? *loaded : args();
    if (!a.active || a.list || a.cloud) return std::nullopt;
    SaveTarget t;
    t.server = QUrl(a.server);
    t.token = a.token;
    t.timelineId = a.timeline;
    // Set by scripts/scratch-server.mjs: saves go only to that server instance.
    t.expectedInstance = qEnvironmentVariable("NODETOOL_TIMELINE_EXPECT_INSTANCE");
    t.backupDir = QDir(a.cacheDir).filePath(safePathPart(serverKeyFor(t.server)) + u'/' +
                                            safePathPart(userKeyFor({}, t.token)) + QStringLiteral("/timelines"));
    return t;
}

}  // namespace

int takeServerArgs(int& argc, char** argv) {
    Args& a = args();
    a.cloud = false;
    a.role.clear();
    bool tokenGiven = false;
    int out = 1;
    bool seen = false;
    for (int i = 1; i < argc; ++i) {
        const char* arg = argv[i];
        auto value = [&](QString& target) -> bool {
            if (i + 1 >= argc) {
                std::fprintf(stderr, "error: %s needs a value\n", arg);
                return false;
            }
            target = QString::fromLocal8Bit(argv[++i]);
            return true;
        };
        if (std::strcmp(arg, "--server") == 0) {
            if (!value(a.server)) return 2;
            seen = true;
        } else if (std::strcmp(arg, "--timeline") == 0) {
            if (!value(a.timeline)) return 2;
            seen = true;
        } else if (std::strcmp(arg, "--cache-dir") == 0) {
            if (!value(a.cacheDir)) return 2;
        } else if (std::strcmp(arg, "--token") == 0) {
            if (!value(a.token)) return 2;
            tokenGiven = true;
        } else if (std::strcmp(arg, "--loader-report") == 0) {
            if (!value(a.reportPath)) return 2;
        } else if (std::strcmp(arg, "--cloud-server") == 0) {
            if (!value(a.server)) return 2;
            a.cloud = true;
            seen = true;
        } else if (std::strcmp(arg, "--cloud-timeline") == 0) {
            if (!value(a.timeline)) return 2;
            a.cloud = true;
            seen = true;
        } else if (std::strcmp(arg, "--cloud-role") == 0) {
            if (!value(a.role)) return 2;
        } else if (std::strcmp(arg, "--list-timelines") == 0) {
            a.list = true;
            seen = true;
        } else {
            argv[out++] = argv[i];
        }
    }
    if (!seen) {
        if (!a.cacheDir.isEmpty() || !a.token.isEmpty() || !a.reportPath.isEmpty()) {
            std::fprintf(stderr, "error: --cache-dir, --token and --loader-report need --server\n");
            return 2;
        }
        argc = out;
        argv[argc] = nullptr;
        return 0;
    }
    if (a.server.isEmpty() || (a.timeline.isEmpty() && !a.list)) {
        std::fprintf(stderr, "usage: nodetool-timeline --server URL --timeline ID [--cache-dir DIR] [--token T] "
                             "[--loader-report FILE] [mode options]\n"
                             "       nodetool-timeline --server URL --list-timelines\n");
        return 2;
    }
    if (a.cloud && (a.list || tokenGiven)) {
        std::fprintf(stderr, "error: --cloud-server opens one timeline with the signed-in account\n");
        return 2;
    }
    const QUrl url(a.server);
    if (a.cloud && url.scheme() != u"https") {
        std::fprintf(stderr, "error: --cloud-server must be an https origin, got '%s'\n", qPrintable(a.server));
        return 2;
    }
    if (!isServerUrl(url)) {
        std::fprintf(stderr, "error: --server must be an http(s) URL, got '%s'\n", qPrintable(a.server));
        return 2;
    }
    if (a.cacheDir.isEmpty()) a.cacheDir = defaultCacheDir();
    if (a.cloud) {
        // Set by main from the account (setCloudToken), never from the environment.
        a.token.clear();
    } else if (a.token.isEmpty()) {
        a.token = qEnvironmentVariable("NODETOOL_API_TOKEN");
    }
    if (a.cloud && a.role.isEmpty()) a.role = QStringLiteral("owner");
    a.active = true;
    if (!a.list) {
        const auto key = a.cloud ? QStringLiteral("#cloud_timeline=") : QStringLiteral("#timeline=");
        a.label = (a.server + key + a.timeline).toStdString();
        // The removed options took at least two slots, so the label fits.
        argv[out++] = a.label.data();
    }
    argc = out;
    argv[argc] = nullptr;
    return 0;
}

bool listTimelinesRequested() { return args().active && args().list; }

int listTimelinesMain() {
    const Args& a = args();
    SessionRpcClient client(QUrl(a.server), a.token);
    const RpcResult r = client.listTimelines();
    if (!r.ok()) {
        std::fprintf(stderr, "error: timeline.list: %s\n", qPrintable(r.describe()));
        return 1;
    }
    std::printf("%s\n", QJsonDocument(r.data.toArray()).toJson(QJsonDocument::Compact).constData());
    return 0;
}

std::optional<CloudSource> cloudTimelineSource() {
    const Args& a = args();
    if (!a.active || !a.cloud) return std::nullopt;
    return CloudSource{QUrl(a.server), a.timeline, a.role};
}

void setCloudToken(const QString& token, RpcAuthorizer authorizer) {
    if (!args().cloud) return;
    args().token = token;
    args().authorizer = std::move(authorizer);
}

std::optional<SaveTarget> serverSaveTarget() {
    return activeServerTargetFields();
}

QString timelineCacheDirectory() {
    return args().active ? args().cacheDir : defaultCacheDir();
}

std::unique_ptr<SessionRpcClient> MediaSource::client(int timeoutMs) const {
    auto result = std::make_unique<SessionRpcClient>(server, token, timeoutMs);
    result->setExpectedInstance(expectedInstance);
    if (authorizer) result->setAuthorizer(authorizer);
    return result;
}

std::optional<MediaSource> mediaSource() {
    if (args().active && args().cloud) {
        const Args& a = args();
        return MediaSource{QUrl(a.server), a.token, a.authorizer, QString()};
    }
    const auto target = activeServerTargetFields();
    if (!target) return std::nullopt;
    return MediaSource{target->server, target->token, {}, target->expectedInstance};
}

void setActiveServerTarget(const QUrl& server, const QString& timelineId, const QString& token,
                           const QString& cacheDir) {
    Args next;
    next.active = true;
    next.server = server.toString();
    next.timeline = timelineId;
    next.token = token;
    next.cacheDir = cacheDir;
    loadedSource() = std::move(next);
}

void clearActiveServerTarget() {
    loadedSource().reset();
    args().active = false;
}

void writeLoaderReport(const QUrl& server, const QString& timelineId, const QJsonObject& report,
                       const QString& explicitReportPath) {
    QString reportPath = explicitReportPath;
    if (reportPath.isEmpty()) {
        const QString raw = report.value(u"rawDocument").toString();
        reportPath = raw.isEmpty() ? QString() : QFileInfo(raw).absolutePath() + u'/' +
                                                     QFileInfo(raw).completeBaseName() + QStringLiteral(".report.json");
    }
    if (!reportPath.isEmpty()) {
        QDir().mkpath(QFileInfo(reportPath).absolutePath());
        QFile f(reportPath);
        if (f.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
            f.write(QJsonDocument(report).toJson(QJsonDocument::Indented));
        }
    }
    if (report.contains(QStringLiteral("rawDocumentError"))) {
        std::fprintf(stderr, "loader: warning: raw document backup failed: %s\n",
                     qPrintable(report.value(u"rawDocumentError").toString()));
    }
    const QJsonObject s = report.value(u"summary").toObject();
    const QJsonObject t = report.value(u"timings").toObject();
    std::fprintf(stderr,
                 "loader: %s timeline %s: %d clips, %d media clips, %d unsupported fields, %d missing assets, "
                 "%d rejected media, %d downloads, %d cache hits, %.0f ms; report %s\n",
                 qPrintable(server.toString()), qPrintable(timelineId), s.value(u"clips").toInt(),
                 s.value(u"mediaClips").toInt(), s.value(u"unsupportedFields").toInt(),
                 s.value(u"missingAssets").toInt(), s.value(u"rejectedMedia").toInt(),
                 s.value(u"downloads").toInt(), s.value(u"cacheHits").toInt(),
                 t.value(u"totalMs").toDouble(), qPrintable(reportPath));
}

ParseResult loadTimelineSource(const QString& source, const AssetCacheRoot& cache) {
    static constexpr QLatin1StringView kLocalTimelinePrefix("local://timeline/");
    if (source.startsWith(kLocalTimelinePrefix)) {
        const QString timelineId = source.sliced(kLocalTimelinePrefix.size());
        ParseResult result;
        if (timelineId.isEmpty()) {
            result.error = QStringLiteral("Local timeline URI is missing a timeline ID.");
            return result;
        }
        auto host = activeTimelineHost();
        auto docs = host ? host->documents() : nullptr;
        if (!host || !host->isLocal() || !docs) {
            result.error = QStringLiteral("Open a local datastore to load %1.").arg(source);
            return result;
        }
        clearActiveServerTarget();
        ServerOpenOptions options;
        options.timelineId = timelineId;
        options.cacheRoot = cache;
        options.documents = std::move(docs);
        options.media = host->media();
        options.rawBackupSubdir = localAutosaveSubdir(*host);
        ServerOpenResult opened = openProbedServerTimeline(options);
        if (!opened.timeline) {
            result.error = opened.error;
            result.unsupportedColorSpaceVersion = opened.unsupportedColorSpaceVersion;
            result.unsupportedColorSpaceVersionText = opened.unsupportedColorSpaceVersionText;
            return result;
        }
        result.timeline = std::move(opened.timeline);
        return result;
    }

    Args selected = args();
    if (!selected.active || source.toStdString() != selected.label) {
        QUrl url(source);
        const auto fragment = QUrlQuery(url.fragment()).queryItems(QUrl::FullyDecoded);
        if (!isServerUrl(url) || fragment.size() != 1 || fragment.front().first != u"timeline" ||
            fragment.front().second.isEmpty()) {
            return loadTimelineFile(source);
        }
        url.setFragment(QString());
        selected = Args{};
        selected.active = true;
        selected.server = url.toString();
        selected.timeline = fragment.front().second;
        selected.token = qEnvironmentVariable("NODETOOL_API_TOKEN");
    }
    selected.cacheDir = cache.path();
    const Args& a = loadedSource().emplace(std::move(selected));

    const ServerOpenOptions options{
        .server = QUrl(a.server), .timelineId = a.timeline, .cacheRoot = cache,
        .token = a.token, .expectedInstance = {}, .authorizer = a.authorizer,
    };
    ServerOpenResult opened = openProbedServerTimeline(options);
    writeLoaderReport(QUrl(a.server), a.timeline, opened.report, a.reportPath);

    ParseResult result;
    if (!opened.timeline) {
        result.error = opened.error;
        result.unsupportedColorSpaceVersion = opened.unsupportedColorSpaceVersion;
        result.unsupportedColorSpaceVersionText = opened.unsupportedColorSpaceVersionText;
        return result;
    }
    result.timeline = std::move(opened.timeline);
    return result;
}

}  // namespace nt::server
