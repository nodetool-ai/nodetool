// The paid generation tools of the timeline's MCP server (src/mcp/TimelineMcpGenerate.h) on the
// timeline's real generation path: the command table of AssistantSession, GenerationController,
// a local host whose store is nodetool-daemon, the bundled provider sidecar
// (packages/sidecar/dist/sidecar.mjs) and a fake fal queue on a loopback port, which the sidecar
// reaches through NODETOOL_SIDECAR_FAL_ORIGIN. No request leaves this computer and none is paid.
#include "TestAssetCacheRoot.h"
#include "ai/GenerationController.h"
#include "aiassist/AssistantSession.h"
#include "mcp/TimelineMcpGenerate.h"
#include "model/TimelineJson.h"
#include "model/TimelineModel.h"
#include "server/BundledServer.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <nodetool/daemon/client.h>

#include <QBuffer>
#include <QDataStream>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QHash>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QRandomGenerator>
#include <QScopeGuard>
#include <QStandardPaths>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTemporaryDir>
#include <QUrl>
#include <QUuid>
#include <QtTest>

#include <filesystem>
#include <memory>
#include <optional>
#include <string_view>
#include <variant>

using nodetool::mcp::Json;

namespace {

constexpr int kAnswerWaitMs = 120000;
constexpr const char* kProvider = "fal_ai";
constexpr const char* kImageModel = "fal-ai/flux/schnell";
constexpr const char* kVideoModel = "fal-ai/ltx-2-19b/text-to-video";
constexpr const char* kEditModel = "fal-ai/ltx-2-19b/video-to-video";
// The runtime's fake provider in the sidecar: tiny media, a fixed text and a fixed transcript.
constexpr const char* kFake = "fake";
std::filesystem::path pathOf(const QString& folder) {
    const QByteArray u8 = folder.toUtf8();
    return std::filesystem::path(
        std::u8string_view(reinterpret_cast<const char8_t*>(u8.constData()), static_cast<std::size_t>(u8.size())));
}

QString newId() { return QUuid::createUuid().toString(QUuid::Id128); }

QByteArray pngBytes() {
    QImage image(64, 64, QImage::Format_RGB32);
    image.fill(Qt::darkCyan);
    QByteArray bytes;
    QBuffer buffer(&bytes);
    buffer.open(QIODevice::WriteOnly);
    image.save(&buffer, "PNG");
    return bytes;
}

// Half a second of 16-bit mono silence at 16 kHz, as a WAV file.
QByteArray wavBytes() {
    constexpr quint32 kRate = 16000;
    constexpr quint32 kSamples = kRate / 2;
    const quint32 data = kSamples * 2;
    QByteArray bytes;
    QDataStream out(&bytes, QIODevice::WriteOnly);
    out.setByteOrder(QDataStream::LittleEndian);
    out.writeRawData("RIFF", 4);
    out << quint32(36 + data);
    out.writeRawData("WAVEfmt ", 8);
    out << quint32(16) << quint16(1) << quint16(1) << kRate << quint32(kRate * 2) << quint16(2) << quint16(16);
    out.writeRawData("data", 4);
    out << data;
    bytes.append(QByteArray(static_cast<qsizetype>(data), '\0'));
    return bytes;
}

// An imported image clip on the video track that shows `assetId`.
QJsonObject imageClip(const QString& id, const QString& assetId) {
    return QJsonObject{{"id", id}, {"trackId", "track-v"}, {"name", "still"}, {"startMs", 0}, {"durationMs", 3000},
                       {"currentAssetId", assetId}, {"mediaType", "image"}, {"sourceType", "imported"}, {"status", "generated"},
                       {"locked", false}, {"versions", QJsonArray{}}};
}

// A fake fal on a loopback port: the storage upload of a source, the queue and the result files.
// UI thread only, the test thread. The server is a member; each accepted socket is a child of the
// server (Qt parent ownership) and deletes itself with deleteLater() once the peer disconnects.
class FakeFal final : public QObject {
public:
    FakeFal(QByteArray png, QByteArray mp4) : m_png(std::move(png)), m_mp4(std::move(mp4)) {
        connect(&m_server, &QTcpServer::newConnection, this, [self = QPointer<FakeFal>(this)] {
            if (self) self->accept();
        });
    }

    bool listen() { return m_server.listen(QHostAddress::LocalHost, 0); }
    QString origin() const { return QStringLiteral("http://127.0.0.1:%1").arg(m_server.serverPort()); }

    QStringList submits;  // the paths of the paid POSTs, the queue submissions
    int uploads = 0;
    int statusReads = 0;
    bool hold = false;  // the queue answers IN_PROGRESS while true

private:
    void accept() {
        while (QTcpSocket* socket = m_server.nextPendingConnection()) {
            const QPointer<QTcpSocket> guarded(socket);
            connect(socket, &QTcpSocket::readyRead, this, [self = QPointer<FakeFal>(this), guarded] {
                if (self && guarded) self->read(*guarded);
            });
            // The address is only a key here: a later socket at the same address starts empty.
            connect(socket, &QTcpSocket::disconnected, this, [self = QPointer<FakeFal>(this), key = static_cast<const QTcpSocket*>(socket)] {
                if (self) self->m_buffers.remove(key);
            });
            connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
        }
    }

    void read(QTcpSocket& socket) {
        QByteArray& buffer = m_buffers[&socket];
        buffer += socket.readAll();
        const auto headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd < 0) return;
        const QList<QByteArray> lines = buffer.left(headerEnd).split('\n');
        const QList<QByteArray> request = lines.value(0).trimmed().split(' ');
        qsizetype length = 0;
        bool chunked = false;
        for (const QByteArray& line : lines) {
            const QByteArray lower = line.trimmed().toLower();
            if (lower.startsWith("content-length:")) length = lower.mid(15).trimmed().toLongLong();
            if (lower.startsWith("transfer-encoding:") && lower.contains("chunked")) chunked = true;
        }
        const QByteArray body = buffer.mid(headerEnd + 4);
        if (chunked ? !body.endsWith("0\r\n\r\n") : body.size() < length) return;
        m_buffers.remove(&socket);
        route(socket, request.value(0), QUrl(QString::fromLatin1(request.value(1))).path());
    }

    void route(QTcpSocket& socket, const QByteArray& method, const QString& path) {
        const QString origin = this->origin();
        if (method == "POST" && path == QLatin1String("/storage/upload/initiate")) {
            ++uploads;
            json(socket, QJsonObject{{"upload_url", origin + QStringLiteral("/upload/%1").arg(uploads)},
                                     {"file_url", origin + QStringLiteral("/files/source-%1.mp4").arg(uploads)}});
            return;
        }
        if (method == "PUT" && path.startsWith(QLatin1String("/upload/"))) {
            reply(socket, 200, "text/plain", {});
            return;
        }
        if (method == "GET" && path == QLatin1String("/media/image.png")) {
            reply(socket, 200, "image/png", m_png);
            return;
        }
        if (method == "GET" && path == QLatin1String("/media/video.mp4")) {
            reply(socket, 200, "video/mp4", m_mp4);
            return;
        }
        if (method == "POST") {
            // A queue submission: the application is the first two segments of the endpoint.
            submits.append(path);
            const QString id = QStringLiteral("fake-request-%1").arg(submits.size());
            m_endpoints.insert(id, path);
            const QString base = origin + QLatin1Char('/') + path.mid(1).section(QLatin1Char('/'), 0, 1) + QStringLiteral("/requests/") + id;
            json(socket, QJsonObject{{"request_id", id}, {"status_url", base + QStringLiteral("/status")}, {"response_url", base},
                                     {"cancel_url", base + QStringLiteral("/cancel")}});
            return;
        }
        if (method == "GET" && path.contains(QLatin1String("/requests/"))) {
            const bool status = path.endsWith(QLatin1String("/status"));
            const QString id = path.section(QLatin1Char('/'), status ? -2 : -1, status ? -2 : -1);
            if (!m_endpoints.contains(id)) {
                reply(socket, 404, "text/plain", {});
                return;
            }
            if (status) {
                ++statusReads;
                json(socket, QJsonObject{{"status", hold ? "IN_PROGRESS" : "COMPLETED"}, {"request_id", id}});
            } else if (m_endpoints.value(id).contains(QLatin1String("video"))) {
                json(socket, QJsonObject{{"video", QJsonObject{{"url", origin + QStringLiteral("/media/video.mp4")}, {"content_type", "video/mp4"}}}});
            } else {
                json(socket, QJsonObject{{"images", QJsonArray{QJsonObject{{"url", origin + QStringLiteral("/media/image.png")},
                                                                          {"content_type", "image/png"}, {"width", 64}, {"height", 64}}}}});
            }
            return;
        }
        reply(socket, 404, "text/plain", {});
    }

    static void json(QTcpSocket& socket, const QJsonObject& body) {
        reply(socket, 200, "application/json", QJsonDocument(body).toJson(QJsonDocument::Compact));
    }

    static void reply(QTcpSocket& socket, int code, const char* type, const QByteArray& body) {
        QByteArray head = "HTTP/1.1 " + QByteArray::number(code) + (code == 200 ? " OK" : " Not Found") + "\r\nContent-Type: " + type +
                          "\r\nContent-Length: " + QByteArray::number(body.size()) + "\r\nConnection: close\r\n\r\n";
        socket.write(head + body);
        socket.disconnectFromHost();
    }

    QByteArray m_png;
    QByteArray m_mp4;
    QTcpServer m_server;
    QHash<const QTcpSocket*, QByteArray> m_buffers;
    QHash<QString, QString> m_endpoints;  // queue request id -> endpoint path
};

// The editor of one case: a timeline, its generation controller, the assistant's command table and
// the generation tools over them. UI thread only, the test thread. Members are destroyed in reverse
// order: the tools first, the timeline last.
struct Editor {
    explicit Editor(const nt::server::AssetCacheRoot& cache) : controller(cache) {}

    TimelineModel model;
    GenerationController controller;
    AssistantSession session;
    std::unique_ptr<nt::mcp::TimelineMcpGenerate> generate;
    QString timelineId;

    bool load(const QJsonObject& document) {
        const auto parsed = nt::parseTimelineJson(QJsonDocument(document).toJson(QJsonDocument::Compact));
        if (!parsed.timeline) return false;
        model.setTimeline(*parsed.timeline);
        timelineId = document.value("id").toString();
        controller.setTimeline(&model);
        session.setTimeline(&model);
        session.setGenerationController(&controller);
        nt::mcp::TimelineMcpGenerate::Services services;
        services.runTimelineTool = [guarded = QPointer<AssistantSession>(&session)](const QString& tool, const QVariantMap& args,
                                                                                   const std::function<void(QVariantMap)>& reply) {
            if (!guarded) {
                reply(QVariantMap{{"ok", false}, {"error", "The editor closed."}});
                return;
            }
            reply(guarded->executeHostTool(tool, QJsonObject::fromVariantMap(args), QStringLiteral("mcp-call")).toVariantMap());
        };
        services.readGeneration = [](const std::string&, const std::function<void(Json)>& done) {
            done(Json{{"ok", false}, {"error", "Not used by the generation tools."}});
        };
        generate = std::make_unique<nt::mcp::TimelineMcpGenerate>(std::move(services));
        return true;
    }

    Json target() const { return Json{{"project", ""}, {"project_name", ""}, {"timeline_id", timelineId.toStdString()}}; }
    int undoIndex() const { return model.undoStack()->index(); }
};

QJsonObject timelineDocument(const QString& id, const QJsonArray& clips = {}) {
    QJsonArray tracks{QJsonObject{{"id", "track-v"}, {"name", "Video"}, {"type", "video"}, {"index", 0}, {"visible", true}, {"locked", false}}};
    for (const QJsonValue& clip : clips) {
        if (clip.toObject().value("trackId") == QLatin1String("track-a")) {
            tracks.append(QJsonObject{{"id", "track-a"}, {"name", "Audio"}, {"type", "audio"}, {"index", 1}, {"visible", true}, {"locked", false}});
            break;
        }
    }
    return QJsonObject{{"id", id}, {"name", "Generate"}, {"fps", 30}, {"width", 1280}, {"height", 720}, {"durationMs", 0},
                       {"tracks", tracks}, {"clips", clips}, {"markers", QJsonArray{}}};
}

// The clip `id` of the editor's timeline as JSON, or an empty object.
QJsonObject clipJson(const Editor& editor, const QString& id) {
    const nt::Clip* clip = editor.model.findClip(id);
    return clip ? editor.model.clipObject(*clip) : QJsonObject{};
}

QString trackType(const Editor& editor, const QString& id) {
    for (const auto& track : editor.model.timeline().document().tracks) {
        if (track.get().idOr() == id) return track.get().typeOr();
    }
    return {};
}

bool trackVisible(const Editor& editor, const QString& id) {
    for (const auto& track : editor.model.timeline().document().tracks) {
        if (track.get().idOr() == id) return track.get().visibleOr(true);
    }
    return false;
}

// One answer of a tool: the JSON of its text block and its isError flag. Value, UI thread only.
struct Answer {
    bool arrived = false;
    bool isError = false;
    Json body;
    QString text;
};

}  // namespace

class TimelineMcpGenerateTest : public QObject {
    Q_OBJECT
    TestAssetCacheRoot m_cache;
    QTemporaryDir m_scratch;
    QTemporaryDir m_data;
    std::unique_ptr<FakeFal> m_fal;
    std::shared_ptr<nt::server::TimelineHost> m_host;
    // Why the generation cases cannot run here. Empty: they can.
    QString m_skip;

    QString dataDir() const { return QFileInfo(m_data.path()).canonicalFilePath(); }

    // Runs one tool and waits for its answer.
    static Answer call(Editor& editor, const std::string& tool, Json arguments, int timeoutMs = kAnswerWaitMs) {
        // Shared with the answer callback, which outlives this frame when the wait times out.
        auto answer = std::make_shared<Answer>();
        editor.generate->callDirect(tool, std::move(arguments), editor.target(),
                                    [answer](std::variant<Json, nodetool::mcp::RpcError> result) {
                                        answer->arrived = true;
                                        if (const auto* error = std::get_if<nodetool::mcp::RpcError>(&result)) {
                                            answer->isError = true;
                                            answer->text = QString::fromStdString(error->message);
                                            return;
                                        }
                                        const Json& value = std::get<Json>(result);
                                        answer->isError = value.value("isError", false);
                                        const Json& content = value.value("content", Json::array());
                                        if (!content.empty()) answer->text = QString::fromStdString(content.back().value("text", ""));
                                        answer->body = Json::parse(answer->text.toStdString(), nullptr, false);
                                    });
        (void)QTest::qWaitFor([&answer] { return answer->arrived; }, timeoutMs);
        return *answer;
    }

    static QString field(const Json& body, const char* key) {
        const auto it = body.find(key);
        return it != body.end() && it->is_string() ? QString::fromStdString(it->get<std::string>()) : QString();
    }

    // The prediction row of `generationId`, through the daemon of the open host.
    Json predictionRow(const QString& generationId) const {
        const auto client = m_host->appHost()->daemonClient();
        if (!client) return {};
        auto reply = client
                         ->call("rows.list", Json{{"kind", "prediction"},
                                                  {"where", Json::array({Json{{"column", "id"}, {"op", "="}, {"value", generationId.toStdString()}}})},
                                                  {"limit", 1}})
                         .wait();
        if (!reply) return {};
        const auto bytes = reply.value().payload.view();
        const auto* text = reinterpret_cast<const char*>(bytes.data());
        const Json body = Json::parse(text, text + bytes.size(), nullptr, false);
        return body.is_object() && body.contains("rows") && !body["rows"].empty() ? body["rows"][0] : Json();
    }

    // One write of the daemon catalogue, its payload or result as JSON.
    Json daemonWrite(const char* method, const QJsonObject& params) const {
        auto reply = m_host->call(method, QJsonDocument(params).toJson(QJsonDocument::Compact).toStdString()).wait();
        if (!reply) {
            qWarning("%s: %s", method, reply.error().message.c_str());
            return {};
        }
        const auto bytes = reply.value().view();
        const auto* text = reinterpret_cast<const char*>(bytes.data());
        return Json::parse(text, text + bytes.size(), nullptr, false);
    }

    // A timeline saved in a new project, as a local project's timeline is: the generation takes
    // its project, and so its asset folder, from the saved document.
    QJsonObject savedTimeline() const {
        const Json project = daemonWrite("projects.create",
                                         QJsonObject{{"name", "Film"}, {"location", QDir(m_scratch.path()).filePath("projects")}});
        const QString projectId = QString::fromStdString(project.value("id", ""));
        const QJsonObject document = timelineDocument(newId());
        const Json created =
            daemonWrite("documents.create", QJsonObject{{"kind", "timeline"}, {"projectId", projectId}, {"body", document}});
        if (projectId.isEmpty() || created.is_discarded() || created.is_null()) return {};
        return document;
    }

    // A new project in the scratch folder, by id.
    QString newProject() const {
        const Json project = daemonWrite("projects.create",
                                         QJsonObject{{"name", "Film"}, {"location", QDir(m_scratch.path()).filePath("projects")}});
        return QString::fromStdString(project.value("id", ""));
    }

    // The id of a new asset of `projectId` with `bytes`, or empty.
    QString importAsset(const QString& projectId, const QString& name, const QString& contentType, const QByteArray& bytes) const {
        const QString file = QDir(m_scratch.path()).filePath(newId() + QLatin1Char('-') + name);
        QFile out(file);
        if (!out.open(QIODevice::WriteOnly) || out.write(bytes) != bytes.size()) return {};
        out.close();
        const Json staged = daemonWrite("assets.stage", QJsonObject{{"name", name}, {"contentType", contentType}, {"projectId", projectId}});
        const Json asset = daemonWrite("assets.import", QJsonObject{{"handle", QString::fromStdString(staged.value("handle", ""))}, {"source", file}});
        return QString::fromStdString(asset.value("id", ""));
    }

    // A timeline with `clips`, saved in `projectId`, or an empty object.
    QJsonObject savedTimelineIn(const QString& projectId, const QJsonArray& clips = {}) const {
        const QJsonObject document = timelineDocument(newId(), clips);
        const Json created = daemonWrite("documents.create", QJsonObject{{"kind", "timeline"}, {"projectId", projectId}, {"body", document}});
        if (projectId.isEmpty() || created.is_discarded() || created.is_null()) return {};
        return document;
    }

    QString sidecarLog() const {
        QFile log(nt::server::sidecarLogPath());
        return log.open(QIODevice::ReadOnly) ? QString::fromUtf8(log.readAll().right(4000)) : QString();
    }

private slots:
    void initTestCase() {
        QStandardPaths::setTestModeEnabled(true);
        QVERIFY(m_scratch.isValid());
        QVERIFY(m_data.isValid());
        const QString daemon = qEnvironmentVariable("NODETOOL_DAEMON_PATH");
        const QString node = qEnvironmentVariableIsEmpty("NODETOOL_NODE") ? QStandardPaths::findExecutable(QStringLiteral("node"))
                                                                          : qEnvironmentVariable("NODETOOL_NODE");
        if (daemon.isEmpty() || !QFileInfo(daemon).isExecutable()) {
            m_skip = QStringLiteral("No nodetool-daemon: NODETOOL_DAEMON_PATH is unset or names no executable. Build the nodetool-daemon target.");
            return;
        }
        if (!QFileInfo::exists(QStringLiteral(NT_SIDECAR_BUNDLE))) {
            m_skip = QStringLiteral("No provider sidecar bundle at %1. Run `npm run bundle --workspace=packages/sidecar`.")
                         .arg(QStringLiteral(NT_SIDECAR_BUNDLE));
            return;
        }
        if (node.isEmpty()) {
            m_skip = QStringLiteral("No Node runtime for the provider sidecar: set NODETOOL_NODE or put node on PATH.");
            return;
        }
        QFile video(QStringLiteral(NT_MEDIA_FIXTURE));
        QVERIFY2(video.open(QIODevice::ReadOnly), NT_MEDIA_FIXTURE);
        m_fal = std::make_unique<FakeFal>(pngBytes(), video.readAll());
        QVERIFY(m_fal->listen());

        // The daemon and the sidecar inherit this environment. The master key comes from here, so
        // no process reads the keychain.
        QByteArray key(32, '\0');
        for (auto& byte : key) byte = static_cast<char>(QRandomGenerator::global()->bounded(256));
        qputenv("SECRETS_MASTER_KEY", key.toBase64());
        qputenv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
        qputenv("NODETOOL_DAEMON", "1");
        qputenv("NT_SIDECAR_SCRIPT", QByteArray(NT_SIDECAR_BUNDLE));
        qputenv("NODETOOL_NODE", node.toUtf8());
        qputenv("NODETOOL_SIDECAR_FAL_ORIGIN", m_fal->origin().toUtf8());
        // The fake's result files are on a loopback address, which the checked fetch refuses otherwise.
        qputenv("NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH", "1");
        qputenv("PROJECTS_DIR", QDir(m_scratch.path()).filePath("projects").toUtf8());
        qputenv("NODETOOL_TIMELINE_CACHE_DIR", QDir(m_scratch.path()).filePath("cache").toUtf8());
        qunsetenv("NODETOOL_SERVER_URL");
        qunsetenv("NODETOOL_LOCAL_DATASTORE");
        QVERIFY(QDir().mkpath(QDir(m_scratch.path()).filePath("projects")));

        nt::server::LocalHostOptions options;
        options.dataDir = pathOf(dataDir());
        // The app's default local user, "1", which the sidecar uses too.
        auto opened = nt::server::TimelineHost::openLocal(std::move(options));
        QVERIFY2(opened, opened ? "" : opened.error().message.c_str());
        m_host = std::move(opened).value();
        nt::server::setActiveTimelineHost(m_host);
        QVERIFY(m_host->appHost()->usesDaemon());
        const auto client = m_host->appHost()->daemonClient();
        QVERIFY(client);
        auto stored = client->call("secrets.set", Json{{"name", "FAL_API_KEY"}, {"value", "fal-test-key"}}).wait();
        QVERIFY2(stored, stored ? "" : stored.error().message.c_str());

        // The sidecar must start here, else no case can generate.
        QObject context;
        std::optional<QString> started;
        nt::server::requestSidecar(dataDir(), &context, [&started](const nt::server::SidecarEndpoint&, const QString& error) { started = error; });
        (void)QTest::qWaitFor([&started] { return started.has_value(); }, 60000);
        if (!started || !started->isEmpty()) {
            m_skip = QStringLiteral("The provider sidecar did not start: %1").arg(started.value_or(QStringLiteral("no answer in 60 s")));
        }
    }

    void cleanupTestCase() {
        nt::server::stopSidecar();
        nt::server::setActiveTimelineHost(nullptr);
        if (m_host) {
            (void)m_host->shutdown();
            m_host.reset();
        }
        m_fal.reset();
        qunsetenv("NODETOOL_DAEMON");
    }

    // Each tool is its own MCP tool that never destroys and reaches the outside world, so a
    // client's approval of execute_code never covers money. Each names find_model for its
    // provider and model. The media tools put a clip on the timeline and can run in background.
    void listsPaidToolsAsOpenWorld() {
        const Json tools = nt::mcp::TimelineMcpGenerate::directTools();
        QStringList names;
        const QStringList media{"generate_image", "generate_video", "generate_speech", "edit_video", "generate_music",
                                "animate_image", "generate_video_from_references", "edit_image"};
        for (const Json& tool : tools) {
            const QString name = QString::fromStdString(tool.value("name", ""));
            names.append(name);
            const Json& hints = tool.at("annotations");
            QVERIFY2(hints.value("openWorldHint", false), tool.dump().c_str());
            QVERIFY2(!hints.value("readOnlyHint", true), tool.dump().c_str());
            QVERIFY2(!hints.value("destructiveHint", true), tool.dump().c_str());
            const Json& properties = tool.at("inputSchema").at("properties");
            QCOMPARE(properties.contains("background"), media.contains(name));
            if (name != QLatin1String("cancel_generation")) {
                QVERIFY2(properties.contains("provider") && properties.contains("model"), tool.dump().c_str());
                QVERIFY2(QString::fromStdString(tool.value("description", "")).contains(QStringLiteral("find_model")), tool.dump().c_str());
            }
            QVERIFY(nt::mcp::TimelineMcpGenerate::handles(tool.value("name", "")));
        }
        QCOMPARE(names, (media + QStringList{"generate_text", "transcribe_audio", "cancel_generation"}));
        QVERIFY(!nt::mcp::TimelineMcpGenerate::handles("generate_3d"));
    }

    // generate_music puts a music clip on a new audio track with the take: the clip carries the
    // text-to-music binding, the music role and the length asked for.
    void generatesMusic() {
        if (!m_skip.isEmpty()) QSKIP(qPrintable(m_skip));
        Editor editor(m_cache.root());
        const QJsonObject saved = savedTimeline();
        QVERIFY2(!saved.isEmpty(), "the project or the timeline was not saved");
        QVERIFY(editor.load(saved));
        const int undoBefore = editor.undoIndex();

        const Answer answer = call(editor, "generate_music",
                                   Json{{"provider", kFake}, {"model", "fake-music"}, {"prompt", "warm synth pads"}, {"duration_seconds", 4}});
        QVERIFY2(answer.arrived, qPrintable(sidecarLog()));
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        const Json& body = answer.body;
        QCOMPARE(field(body, "status"), QStringLiteral("completed"));
        QCOMPARE(field(body, "type"), QStringLiteral("audio"));
        QCOMPARE(field(body, "capability"), QStringLiteral("text_to_music"));
        QVERIFY(!field(body, "asset_id").isEmpty());
        const QJsonObject clip = clipJson(editor, field(body, "clip_id"));
        QCOMPARE(clip.value("mediaType").toString(), QStringLiteral("audio"));
        QCOMPARE(clip.value("bindingKind").toString(), QStringLiteral("text-to-music"));
        QCOMPARE(clip.value("audioRole").toString(), QStringLiteral("music"));
        QCOMPARE(clip.value("durationMs").toDouble(), 4000.0);
        QCOMPARE(trackType(editor, clip.value("trackId").toString()), QStringLiteral("audio"));
        QCOMPARE(editor.undoIndex(), undoBefore + 1);
    }

    // animate_image on an image clip puts a video clip whose source is that clip, with the take.
    void animatesImageClip() {
        if (!m_skip.isEmpty()) QSKIP(qPrintable(m_skip));
        const QString projectId = newProject();
        const QString image = importAsset(projectId, "still.png", "image/png", pngBytes());
        QVERIFY(!image.isEmpty());
        const QJsonObject still = imageClip("clip-still", image);
        Editor editor(m_cache.root());
        QVERIFY(editor.load(savedTimelineIn(projectId, QJsonArray{still})));
        const int undoBefore = editor.undoIndex();

        const Answer answer = call(editor, "animate_image",
                                   Json{{"provider", kFake}, {"model", "fake-i2v"}, {"clip_id", "clip-still"}, {"prompt", "the camera drifts"},
                                        {"duration_seconds", 2}});
        QVERIFY2(answer.arrived, qPrintable(sidecarLog()));
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        const Json& body = answer.body;
        QCOMPARE(field(body, "status"), QStringLiteral("completed"));
        QCOMPARE(field(body, "type"), QStringLiteral("video"));
        QCOMPARE(field(body, "capability"), QStringLiteral("image_to_video"));
        const QJsonObject clip = clipJson(editor, field(body, "clip_id"));
        QCOMPARE(clip.value("bindingKind").toString(), QStringLiteral("image-to-video"));
        QCOMPARE(clip.value("sourceClipId").toString(), QStringLiteral("clip-still"));
        QCOMPARE(clip.value("mediaType").toString(), QStringLiteral("video"));
        QCOMPARE(clip.value("durationMs").toDouble(), 2000.0);
        QVERIFY(field(body, "asset_id") != image);
        QCOMPARE(editor.undoIndex(), undoBefore + 1);
    }

    // animate_image on an asset places the image as the source clip on a hidden track, in the
    // same undo step as the video clip.
    void animatesImageAsset() {
        if (!m_skip.isEmpty()) QSKIP(qPrintable(m_skip));
        const QString projectId = newProject();
        const QString image = importAsset(projectId, "still.png", "image/png", pngBytes());
        QVERIFY(!image.isEmpty());
        Editor editor(m_cache.root());
        QVERIFY(editor.load(savedTimelineIn(projectId)));
        const int undoBefore = editor.undoIndex();

        const Answer answer = call(editor, "animate_image",
                                   Json{{"provider", kFake}, {"model", "fake-i2v"}, {"input_file", ("asset://" + image).toStdString()},
                                        {"prompt", "leaves move in the wind"}, {"track_id", "track-v"}, {"start_ms", 1000}});
        QVERIFY2(answer.arrived, qPrintable(sidecarLog()));
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        const QJsonObject clip = clipJson(editor, field(answer.body, "clip_id"));
        QCOMPARE(clip.value("trackId").toString(), QStringLiteral("track-v"));
        QCOMPARE(clip.value("startMs").toDouble(), 1000.0);
        const QJsonObject source = clipJson(editor, clip.value("sourceClipId").toString());
        QCOMPARE(source.value("mediaType").toString(), QStringLiteral("image"));
        QCOMPARE(source.value("currentAssetId").toString(), image);
        QCOMPARE(source.value("startMs").toDouble(), 1000.0);
        QVERIFY(source.value("trackId").toString() != QLatin1String("track-v"));
        QVERIFY(!trackVisible(editor, source.value("trackId").toString()));
        QCOMPARE(editor.undoIndex(), undoBefore + 1);
        editor.model.undoStack()->undo();
        QVERIFY(editor.model.timeline().clips.empty());
    }

    // edit_image on an image clip puts a new image clip whose source is that clip, with the take.
    void editsImageClip() {
        if (!m_skip.isEmpty()) QSKIP(qPrintable(m_skip));
        const QString projectId = newProject();
        const QString image = importAsset(projectId, "still.png", "image/png", pngBytes());
        QVERIFY(!image.isEmpty());
        Editor editor(m_cache.root());
        QVERIFY(editor.load(savedTimelineIn(projectId, QJsonArray{imageClip("clip-still", image)})));

        const Answer answer = call(editor, "edit_image",
                                   Json{{"provider", kFake}, {"model", "fake-edit"}, {"clip_id", "clip-still"}, {"prompt", "make it snow"},
                                        {"aspect_ratio", "1:1"}});
        QVERIFY2(answer.arrived, qPrintable(sidecarLog()));
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        const Json& body = answer.body;
        QCOMPARE(field(body, "status"), QStringLiteral("completed"));
        QCOMPARE(field(body, "type"), QStringLiteral("image"));
        QCOMPARE(field(body, "capability"), QStringLiteral("image_to_image"));
        const QJsonObject clip = clipJson(editor, field(body, "clip_id"));
        QCOMPARE(clip.value("bindingKind").toString(), QStringLiteral("image-to-image"));
        QCOMPARE(clip.value("sourceClipId").toString(), QStringLiteral("clip-still"));
        QCOMPARE(clip.value("aspectRatio").toString(), QStringLiteral("1:1"));
        QVERIFY(field(body, "asset_id") != image);
    }

    // generate_video_from_references keeps the reference images on the clip, which sends them
    // to the provider as reference_to_video.
    void generatesVideoFromReferences() {
        if (!m_skip.isEmpty()) QSKIP(qPrintable(m_skip));
        const QString projectId = newProject();
        const QString image = importAsset(projectId, "face.png", "image/png", pngBytes());
        QVERIFY(!image.isEmpty());
        Editor editor(m_cache.root());
        QVERIFY(editor.load(savedTimelineIn(projectId)));

        const Answer answer = call(editor, "generate_video_from_references",
                                   Json{{"provider", kFake}, {"model", "fake-r2v"}, {"prompt", "she walks to the door"},
                                        {"reference_files", Json::array({("asset://" + image).toStdString()})}, {"duration_seconds", 2}});
        QVERIFY2(answer.arrived, qPrintable(sidecarLog()));
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        const Json& body = answer.body;
        QCOMPARE(field(body, "status"), QStringLiteral("completed"));
        QCOMPARE(field(body, "capability"), QStringLiteral("reference_to_video"));
        const QJsonObject clip = clipJson(editor, field(body, "clip_id"));
        QCOMPARE(clip.value("bindingKind").toString(), QStringLiteral("text-to-video"));
        QCOMPARE(clip.value("referenceImageIds").toArray(), QJsonArray{image});
    }

    // generate_text answers the model's text and touches no clip.
    void generatesText() {
        if (!m_skip.isEmpty()) QSKIP(qPrintable(m_skip));
        Editor editor(m_cache.root());
        const QJsonObject saved = savedTimeline();
        QVERIFY2(!saved.isEmpty(), "the project or the timeline was not saved");
        QVERIFY(editor.load(saved));
        const int undoBefore = editor.undoIndex();

        const Answer answer = call(editor, "generate_text",
                                   Json{{"provider", kFake}, {"model", "fake-model"}, {"prompt", "Name a color."}, {"system", "Answer in one word."}});
        QVERIFY2(answer.arrived, qPrintable(sidecarLog()));
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        QCOMPARE(field(answer.body, "type"), QStringLiteral("text"));
        QCOMPARE(field(answer.body, "provider"), QString::fromLatin1(kFake));
        QCOMPARE(field(answer.body, "model"), QStringLiteral("fake-model"));
        QCOMPARE(field(answer.body, "text"), QStringLiteral("Hello, this is a fake response!"));
        QVERIFY(editor.model.timeline().clips.empty());
        QCOMPARE(editor.undoIndex(), undoBefore);
    }

    // A reasoning model can spend its whole budget before it writes: an empty text is an error
    // that says so. The sidecar's fake provider always writes, so this checks the answer alone.
    void anEmptyTextIsAnError() {
        const Json base{{"type", "text"}, {"provider", "openrouter"}, {"model", "deepseek/deepseek-v4-flash"}, {"target", Json::object()}};
        const auto message = [](const Json& result) { return QString::fromStdString(result["content"][0]["text"].get<std::string>()); };
        Json result = nt::mcp::TimelineMcpGenerate::textAnswer(base, QJsonObject{{"text", ""}, {"data", QJsonValue()}}, 200);
        QVERIFY(result.value("isError", false));
        QCOMPARE(message(result),
                 QStringLiteral("The model openrouter/deepseek/deepseek-v4-flash returned no text. A reasoning model can spend the whole "
                                "max_tokens of 200 on reasoning before it writes the answer. Raise max_tokens or leave it out, then retry."));
        result = nt::mcp::TimelineMcpGenerate::textAnswer(base, QJsonObject{{"text", " \n"}}, std::nullopt);
        QVERIFY(result.value("isError", false));
        QVERIFY2(message(result).contains("Pass a max_tokens larger than the model's default"), qPrintable(message(result)));
        result = nt::mcp::TimelineMcpGenerate::textAnswer(base, QJsonObject{{"text", "Blue"}}, 200);
        QVERIFY(!result.value("isError", true));
        const Json body = Json::parse(result["content"][0]["text"].get<std::string>());
        QCOMPARE(body.value("text", ""), std::string("Blue"));
        QCOMPARE(body.value("model", ""), std::string("deepseek/deepseek-v4-flash"));
    }

    // transcribe_audio answers the text of an audio asset, or of the asset an audio clip shows.
    void transcribesAudio() {
        if (!m_skip.isEmpty()) QSKIP(qPrintable(m_skip));
        const QString projectId = newProject();
        const QString audio = importAsset(projectId, "line.wav", "audio/wav", wavBytes());
        QVERIFY(!audio.isEmpty());
        const QJsonObject line{{"id", "clip-line"}, {"trackId", "track-a"}, {"name", "line"}, {"startMs", 0}, {"durationMs", 500},
                               {"inPointMs", 0}, {"outPointMs", 500}, {"currentAssetId", audio}, {"mediaType", "audio"},
                               {"sourceType", "imported"}, {"status", "generated"}, {"locked", false}, {"versions", QJsonArray{}}};
        Editor editor(m_cache.root());
        QVERIFY(editor.load(savedTimelineIn(projectId, QJsonArray{line})));

        Answer answer = call(editor, "transcribe_audio", Json{{"provider", kFake}, {"model", "fake-asr"}, {"input_file", audio.toStdString()}});
        QVERIFY2(answer.arrived, qPrintable(sidecarLog()));
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        QCOMPARE(field(answer.body, "type"), QStringLiteral("transcription"));
        QCOMPARE(field(answer.body, "text"), QStringLiteral("fake transcript"));
        QCOMPARE(field(answer.body, "asset_id"), audio);

        answer = call(editor, "transcribe_audio", Json{{"provider", kFake}, {"model", "fake-asr"}, {"clip_id", "clip-line"}, {"language", "en"}});
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        QCOMPARE(field(answer.body, "text"), QStringLiteral("fake transcript"));
        QCOMPARE(field(answer.body, "clip_id"), QStringLiteral("clip-line"));
        QCOMPARE(field(answer.body, "asset_id"), audio);
    }

    // cancel_generation stops the timeline's running generation through its controller, and
    // answers the status of a request the controller does not run from the generation record.
    // The fake fal has no cancel route, so the durable record waits for the provider's
    // confirmation: the answer is "cancelling" until it comes, or "cancelled".
    void cancelsGeneration() {
        if (!m_skip.isEmpty()) QSKIP(qPrintable(m_skip));
        Editor editor(m_cache.root());
        const QJsonObject saved = savedTimeline();
        QVERIFY2(!saved.isEmpty(), "the project or the timeline was not saved");
        QVERIFY(editor.load(saved));
        m_fal->hold = true;
        const auto release = qScopeGuard([this] { m_fal->hold = false; });

        const Answer started = call(editor, "generate_video",
                                    Json{{"provider", kProvider}, {"model", kVideoModel}, {"prompt", "rain on glass"},
                                         {"duration_seconds", 2}, {"background", true}});
        QVERIFY2(!started.isError, qPrintable(started.text + "\n" + sidecarLog()));
        QVERIFY(editor.controller.busy());
        const QString requestId = field(started.body, "request_id");
        QVERIFY(!requestId.isEmpty());

        Answer answer = call(editor, "cancel_generation", Json{{"request_id", requestId.toStdString()}});
        QVERIFY2(answer.arrived, qPrintable(sidecarLog()));
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        QCOMPARE(field(answer.body, "request_id"), requestId);
        QVERIFY(answer.body.value("cancelled", false));
        const QStringList stopped{QStringLiteral("cancelled"), QStringLiteral("cancelling")};
        QVERIFY2(stopped.contains(field(answer.body, "status")), qPrintable(answer.text));

        // A request id no generation opened: nothing to cancel.
        answer = call(editor, "cancel_generation", Json{{"request_id", newId().toStdString()}});
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        QVERIFY(!answer.body.value("cancelled", true));
        QCOMPARE(field(answer.body, "status"), QStringLiteral("not_found"));

        // The generation id names the same record, which stays cancelled.
        const QString generationId = field(started.body, "generation_id");
        if (!generationId.isEmpty()) {
            answer = call(editor, "cancel_generation", Json{{"generation_id", generationId.toStdString()}});
            QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
            QCOMPARE(field(answer.body, "request_id"), requestId);
            QVERIFY2(stopped.contains(field(answer.body, "status")), qPrintable(answer.text));
        }
    }

    // generate_image with a track and a start puts a clip there with the generated take. The answer
    // names the generation record, the target, the asset and the clip, and one undo removes the clip.
    void generatesImageOntoTrack() {
        if (!m_skip.isEmpty()) QSKIP(qPrintable(m_skip));
        Editor editor(m_cache.root());
        const QJsonObject saved = savedTimeline();
        QVERIFY2(!saved.isEmpty(), "the project or the timeline was not saved");
        QVERIFY(editor.load(saved));
        const int undoBefore = editor.undoIndex();
        const qsizetype submitsBefore = m_fal->submits.size();

        const Answer answer = call(editor, "generate_image",
                                   Json{{"provider", kProvider}, {"model", kImageModel}, {"prompt", "a lighthouse at dusk"},
                                        {"track_id", "track-v"}, {"start_ms", 2000}, {"duration_ms", 4000}});
        QVERIFY2(answer.arrived, qPrintable(sidecarLog()));
        const Json& body = answer.body;
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        QCOMPARE(field(body, "status"), QStringLiteral("completed"));
        const QString generationId = field(body, "generation_id");
        const QString assetId = field(body, "asset_id");
        const QString clipId = field(body, "clip_id");
        QVERIFY2(!generationId.isEmpty(), qPrintable(answer.text));
        QVERIFY(!assetId.isEmpty());
        QVERIFY(!clipId.isEmpty());
        QVERIFY(!field(body, "take_id").isEmpty());
        QCOMPARE(field(body, "asset_uri"), QStringLiteral("asset://") + assetId);
        QCOMPARE(field(body.value("target", Json::object()), "timeline_id"), editor.timelineId);
        QVERIFY(field(body, "next").contains(QStringLiteral("timeline.apply_take")));

        QCOMPARE(m_fal->submits.size(), submitsBefore + 1);
        QCOMPARE(m_fal->submits.last(), QStringLiteral("/") + kImageModel);
        // The generation_id is the record of this request, and the record holds the asset.
        const Json row = predictionRow(generationId);
        QVERIFY2(row.is_object(), qPrintable(generationId));
        QCOMPARE(QString::fromStdString(row.value("request_id", "")), field(body, "request_id"));
        QVERIFY2(QString::fromStdString(row.dump()).contains(assetId), row.dump().c_str());

        const nt::Clip* clip = editor.model.findClip(clipId);
        QVERIFY(clip);
        QCOMPARE(clip->node.get().trackIdOr(), QStringLiteral("track-v"));
        QCOMPARE(clip->node.get().startMsOr(), 2000.0);
        QCOMPARE(clip->node.get().durationMsOr(), 4000.0);
        QCOMPARE(editor.undoIndex(), undoBefore + 1);
        editor.model.undoStack()->undo();
        QVERIFY(!editor.model.findClip(clipId));
    }

    // background: true answers while the provider still runs, with the generation_id and the
    // hint to call await_generation. The take arrives later on the placed clip.
    void backgroundAnswersAtOnce() {
        if (!m_skip.isEmpty()) QSKIP(qPrintable(m_skip));
        Editor editor(m_cache.root());
        const QJsonObject saved = savedTimeline();
        QVERIFY2(!saved.isEmpty(), "the project or the timeline was not saved");
        QVERIFY(editor.load(saved));
        const int undoBefore = editor.undoIndex();
        m_fal->hold = true;
        const auto release = qScopeGuard([this] { m_fal->hold = false; });

        const Answer answer = call(editor, "generate_video",
                                   Json{{"provider", kProvider}, {"model", kVideoModel}, {"prompt", "waves on a pier"},
                                        {"track_id", "track-v"}, {"start_ms", 0}, {"duration_seconds", 2}, {"background", true}});
        QVERIFY2(answer.arrived, qPrintable(sidecarLog()));
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        // The fake still holds the queue: the answer came before the take.
        QVERIFY(editor.controller.busy());
        const Json& body = answer.body;
        QCOMPARE(field(body, "status"), QStringLiteral("running"));
        QVERIFY(body.value("background", false));
        QVERIFY2(!field(body, "generation_id").isEmpty(), qPrintable(answer.text));
        QVERIFY(field(body, "next").contains(QStringLiteral("await_generation")));
        const QString clipId = field(body, "clip_id");
        const QString takeId = field(body, "take_id");
        QVERIFY(editor.model.findClip(clipId));
        QCOMPARE(field(body.value("target", Json::object()), "timeline_id"), editor.timelineId);

        m_fal->hold = false;
        QTRY_VERIFY_WITH_TIMEOUT(!editor.controller.busy(), 60000);
        bool landed = false;
        for (const QVariant& value : editor.controller.candidates()) {
            const QVariantMap take = value.toMap();
            if (take.value("id").toString() == takeId && take.value("clipId").toString() == clipId) {
                landed = take.value("status").toString() == QLatin1String("success");
            }
        }
        QVERIFY2(landed, qPrintable(editor.controller.error() + "\n" + sidecarLog()));
        QCOMPARE(editor.undoIndex(), undoBefore + 1);
    }

    // edit_video runs the clip's generative edit: the source goes up to the fake fal's storage,
    // the take lands on the same clip, and the timeline gets no undo entry until an apply.
    void editsVideoClip() {
        if (!m_skip.isEmpty()) QSKIP(qPrintable(m_skip));
        const Json project = daemonWrite("projects.create",
                                         QJsonObject{{"name", "Film"}, {"location", QDir(m_scratch.path()).filePath("projects")}});
        const std::string projectId = project.value("id", "");
        QVERIFY2(!projectId.empty(), project.dump().c_str());
        const QString source = QDir(m_scratch.path()).filePath("source.mp4");
        QVERIFY(QFile::copy(QStringLiteral(NT_MEDIA_FIXTURE), source));
        const Json staged = daemonWrite("assets.stage", QJsonObject{{"name", "source.mp4"}, {"contentType", "video/mp4"},
                                                                    {"projectId", QString::fromStdString(projectId)}});
        const Json asset = daemonWrite("assets.import", QJsonObject{{"handle", QString::fromStdString(staged.value("handle", ""))},
                                                                    {"source", source}});
        const QString sourceAsset = QString::fromStdString(asset.value("id", ""));
        QVERIFY2(!sourceAsset.isEmpty(), asset.dump().c_str());

        // A saved timeline with one clip that shows its whole three-second source.
        const QJsonObject clip{{"id", "clip-edit"}, {"trackId", "track-v"}, {"name", "source"}, {"startMs", 0}, {"durationMs", 3000},
                               {"inPointMs", 0}, {"outPointMs", 3000}, {"currentAssetId", sourceAsset}, {"mediaType", "video"},
                               {"sourceType", "imported"}, {"status", "generated"}, {"locked", false}, {"versions", QJsonArray{}}};
        const QJsonObject document = timelineDocument(newId(), QJsonArray{clip});
        const Json created = daemonWrite("documents.create", QJsonObject{{"kind", "timeline"},
                                                                         {"projectId", QString::fromStdString(projectId)},
                                                                         {"body", document}});
        QVERIFY2(!created.is_discarded() && !created.is_null(), "documents.create failed");
        Editor editor(m_cache.root());
        QVERIFY(editor.load(document));
        const int undoBefore = editor.undoIndex();
        const int uploadsBefore = m_fal->uploads;

        const Answer answer = call(editor, "edit_video",
                                   Json{{"provider", kProvider}, {"model", kEditModel}, {"clip_id", "clip-edit"}, {"prompt", "make it night"}});
        QVERIFY2(answer.arrived, qPrintable(sidecarLog()));
        QVERIFY2(!answer.isError, qPrintable(answer.text + "\n" + sidecarLog()));
        const Json& body = answer.body;
        QCOMPARE(field(body, "status"), QStringLiteral("completed"));
        QCOMPARE(field(body, "clip_id"), QStringLiteral("clip-edit"));
        QVERIFY2(!field(body, "generation_id").isEmpty(), qPrintable(answer.text));
        QVERIFY(!field(body, "take_id").isEmpty());
        const QString assetId = field(body, "asset_id");
        QVERIFY(!assetId.isEmpty());
        QVERIFY(assetId != sourceAsset);
        QCOMPARE(m_fal->submits.last(), QStringLiteral("/") + kEditModel);
        QVERIFY(m_fal->uploads > uploadsBefore);
        QCOMPARE(editor.undoIndex(), undoBefore);
    }

    // A bad call is refused before anything starts: no command, no money.
    void refusesMissingArguments() {
        Editor editor(m_cache.root());
        QVERIFY(editor.load(timelineDocument(newId())));
        const qsizetype submitsBefore = m_fal ? m_fal->submits.size() : 0;
        Answer answer = call(editor, "generate_speech", Json{{"provider", kProvider}, {"model", "fal-ai/tts"}, {"text", "Hello"}});
        QVERIFY(answer.arrived);
        QVERIFY(answer.isError);
        QVERIFY2(answer.text.contains(QStringLiteral("voice")), qPrintable(answer.text));
        answer = call(editor, "generate_image", Json{{"prompt", "a fox"}});
        QVERIFY(answer.isError);
        QVERIFY2(answer.text.contains(QStringLiteral("provider and model")), qPrintable(answer.text));
        answer = call(editor, "generate_image", Json{{"provider", kProvider}, {"model", kImageModel}, {"prompt", "a fox"}, {"start_ms", -5}});
        QVERIFY(answer.isError);
        answer = call(editor, "animate_image", Json{{"provider", kFake}, {"model", "fake-i2v"}, {"prompt", "move"}});
        QVERIFY(answer.isError);
        QVERIFY2(answer.text.contains(QStringLiteral("clip_id")) && answer.text.contains(QStringLiteral("input_file")), qPrintable(answer.text));
        answer = call(editor, "edit_image", Json{{"provider", kFake}, {"model", "fake-edit"}, {"prompt", "snow"}, {"input_file", "photos/a.png"}});
        QVERIFY(answer.isError);
        QVERIFY2(answer.text.contains(QStringLiteral("asset")), qPrintable(answer.text));
        answer = call(editor, "generate_video_from_references", Json{{"provider", kFake}, {"model", "fake-r2v"}, {"prompt", "walk"}});
        QVERIFY(answer.isError);
        QVERIFY2(answer.text.contains(QStringLiteral("reference_files")), qPrintable(answer.text));
        answer = call(editor, "generate_text", Json{{"provider", kFake}, {"model", "fake-model"}});
        QVERIFY(answer.isError);
        QVERIFY2(answer.text.contains(QStringLiteral("prompt")), qPrintable(answer.text));
        answer = call(editor, "transcribe_audio", Json{{"provider", kFake}, {"model", "fake-asr"}});
        QVERIFY(answer.isError);
        QVERIFY2(answer.text.contains(QStringLiteral("input_file")), qPrintable(answer.text));
        answer = call(editor, "cancel_generation", Json::object());
        QVERIFY(answer.isError);
        QVERIFY2(answer.text.contains(QStringLiteral("request_id")), qPrintable(answer.text));
        QVERIFY(editor.model.timeline().clips.empty());
        QCOMPARE(m_fal ? m_fal->submits.size() : 0, submitsBefore);
    }
};

QTEST_MAIN(TimelineMcpGenerateTest)
#include "tst_timeline_mcp_generate.moc"
