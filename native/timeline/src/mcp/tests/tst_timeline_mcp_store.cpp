// The store namespaces and the direct tools of the timeline's MCP server
// against a real nodetool-daemon on a temporary data folder. Runs when
// NODETOOL_DAEMON_PATH names a built daemon; no case calls a paid model.

#include "mcp/TimelineMcpStore.h"
#include "server/TimelineHost.h"

#include <nodetool/daemon/client.h>
#include <nodetool/mcp/commands.h>

#include <QBuffer>
#include <QColor>
#include <QDir>
#include <QElapsedTimer>
#include <QFileInfo>
#include <QImage>
#include <QProcess>
#include <QStandardPaths>
#include <QTemporaryDir>
#include <QThread>
#include <QUuid>
#include <QtTest>

#include <sqlite3.h>

#include <algorithm>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <variant>
#include <vector>

using nodetool::mcp::Json;

namespace {

constexpr int kWaitMs = 30000;
constexpr const char* kCreated = "2026-12-06T10:00:00.000Z";

std::filesystem::path pathOf(const QString& folder) {
    const QByteArray u8 = folder.toUtf8();
    return std::filesystem::path(std::u8string_view(reinterpret_cast<const char8_t*>(u8.constData()), static_cast<std::size_t>(u8.size())));
}

std::string newId() { return QUuid::createUuid().toString(QUuid::Id128).toStdString(); }

bool waitFor(const std::function<bool()>& done, int ms = kWaitMs) {
    QElapsedTimer timer;
    timer.start();
    while (!done() && timer.elapsed() < ms) QTest::qWait(10);
    return done();
}

// The JSON of the first text block of a CallToolResult, or the text itself.
Json textOf(const Json& result) {
    for (const auto& block : result.value("content", Json::array())) {
        if (block.value("type", std::string()) != "text") continue;
        const auto text = block.value("text", std::string());
        Json parsed = Json::parse(text, nullptr, false);
        return parsed.is_discarded() ? Json(text) : parsed;
    }
    return nullptr;
}

// The first image block of a CallToolResult, as a copy.
std::optional<Json> imageBlock(const Json& result) {
    for (const auto& block : result.value("content", Json::array())) {
        if (block.value("type", std::string()) == "image") return block;
    }
    return std::nullopt;
}

QImage decodeBlock(const Json& block) {
    QImage image;
    image.loadFromData(QByteArray::fromBase64(QByteArray::fromStdString(block.value("data", std::string()))));
    return image;
}

std::string errorOf(const Json& reply) { return reply.is_object() ? reply.value("error", std::string()) : std::string(); }

}  // namespace

// UI thread only, as Qt Test runs it.
class McpStoreTest : public QObject {
    Q_OBJECT
    QTemporaryDir m_files;
    std::unique_ptr<QTemporaryDir> m_data;
    std::shared_ptr<nt::server::TimelineHost> m_host;
    nodetool::mcp::CommandCatalog m_catalog;
    std::unique_ptr<nt::mcp::TimelineMcpStore> m_store;
    Json m_target;
    std::string m_projectId;
    std::string m_imageId;
    std::string m_videoId;
    std::string m_smallId;
    QString m_imagePath;
    QString m_videoPath;
    // Replies that arrived on a thread other than the UI thread.
    std::shared_ptr<int> m_offThreadCount = std::make_shared<int>(0);

    Json run(const char* object, const char* name, Json args) {
        const auto* command = m_catalog.find(object, name);
        if (command == nullptr) return Json{{"ok", false}, {"error", std::string("unknown command ") + object + "." + name}};
        auto out = std::make_shared<std::optional<Json>>();
        const auto off = m_offThreadCount;
        const bool ran = m_store->dispatch(*command, std::move(args), m_target, [out, off](Json reply) {
            if (QThread::currentThread() != QCoreApplication::instance()->thread()) ++*off;
            *out = std::move(reply);
        });
        if (!ran) return Json{{"ok", false}, {"error", "not dispatched"}};
        (void)waitFor([&out] { return out->has_value(); });
        return out->value_or(Json{{"ok", false}, {"error", "no reply in time"}});
    }

    Json direct(const char* name, Json args) {
        auto out = std::make_shared<std::optional<Json>>();
        const auto off = m_offThreadCount;
        m_store->callDirect(name, std::move(args), m_target, [out, off](std::variant<Json, nodetool::mcp::RpcError> result) {
            if (QThread::currentThread() != QCoreApplication::instance()->thread()) ++*off;
            if (auto* json = std::get_if<Json>(&result)) {
                *out = std::move(*json);
            } else {
                *out = nodetool::mcp::errorResult("rpc error");
            }
        });
        (void)waitFor([&out] { return out->has_value(); });
        return out->value_or(nodetool::mcp::errorResult("no reply in time"));
    }

    // Puts one row of a rows.generic.v1 kind through the daemon connection.
    bool put(const char* kind, const Json& row) {
        const auto client = m_host->appHost()->daemonClient();
        if (!client) return false;
        auto done = client->call("rows.put", {{"kind", kind}, {"row", row}}).wait();
        if (!done) qWarning("rows.put %s: %s", kind, done.error().message.c_str());
        return static_cast<bool>(done);
    }

    // Runs one statement on the daemon's database file beside the daemon.
    bool exec(const QByteArray& sql) {
        const QString dbPath = QDir(QFileInfo(m_data->path()).canonicalFilePath()).filePath(QStringLiteral("nodetool.sqlite3"));
        sqlite3* db = nullptr;
        bool ok = false;
        if (sqlite3_open(dbPath.toUtf8().constData(), &db) == SQLITE_OK) {
            sqlite3_busy_timeout(db, 5000);
            char* message = nullptr;
            ok = sqlite3_exec(db, sql.constData(), nullptr, nullptr, &message) == SQLITE_OK;
            if (!ok) qWarning("sqlite: %s", message != nullptr ? message : "?");
            sqlite3_free(message);
        }
        sqlite3_close(db);
        return ok;
    }

private slots:
    void initTestCase() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QStandardPaths::setTestModeEnabled(true);
        QVERIFY(m_files.isValid());
        qputenv("NODETOOL_DAEMON", "1");
        // The daemon of this test gets a master key store with no answer, so no case reads the keychain.
        qputenv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
        m_data = std::make_unique<QTemporaryDir>();
        QVERIFY(m_data->isValid());
        nt::server::LocalHostOptions options;
        options.dataDir = pathOf(QFileInfo(m_data->path()).canonicalFilePath());
        options.userId = "local-u";
        auto opened = nt::server::TimelineHost::openLocal(std::move(options));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        m_host = std::move(opened).value();
        QVERIFY(m_host->appHost()->usesDaemon());

        const QString location = QFileInfo(m_files.path()).canonicalFilePath();
        auto created = m_host->call("projects.create", Json{{"name", "MCP store"}, {"location", location.toStdString()}}.dump()).wait();
        QVERIFY2(created.has_value(), created ? "" : created.error().message.c_str());
        const auto view = created.value().view();
        const Json project = Json::parse(reinterpret_cast<const char*>(view.data()), reinterpret_cast<const char*>(view.data()) + view.size(), nullptr, false);
        m_projectId = project.value("id", std::string());
        QVERIFY2(m_projectId.size() == 32, project.dump().c_str());
        m_target = Json{{"project", m_projectId}, {"project_name", "MCP store"}, {"timeline_id", ""}};

        nt::mcp::TimelineMcpStore::addTo(m_catalog);
        nt::mcp::TimelineMcpStore::Services services;
        services.host = [this] { return m_host; };
        services.captureFrame = [](double atMs, std::function<void(Json)> done) {
            // A 640x360 frame stands in for the composited timeline.
            QImage frame(640, 360, QImage::Format_RGB32);
            frame.fill(QColor(20, 40, 200));
            QByteArray jpeg;
            QBuffer buffer(&jpeg);
            buffer.open(QIODevice::WriteOnly);
            frame.save(&buffer, "JPEG");
            done(Json{{"ok", true},
                      {"frames", Json::array({Json{{"timelineTimeMs", atMs}, {"width", 640}, {"height", 360},
                                                   {"dataUrl", "data:image/jpeg;base64," + jpeg.toBase64().toStdString()}}})}});
        };
        m_store = std::make_unique<nt::mcp::TimelineMcpStore>(std::move(services));

        // A picture larger than the 1568-pixel cap, and a two-second video when ffmpeg is installed.
        m_imagePath = QDir(m_files.path()).filePath(QStringLiteral("wide.png"));
        QImage wide(2400, 1200, QImage::Format_RGB32);
        wide.fill(QColor(200, 30, 30));
        QVERIFY(wide.save(m_imagePath, "PNG"));
        const QString ffmpeg = QStandardPaths::findExecutable(QStringLiteral("ffmpeg"));
        if (!ffmpeg.isEmpty()) {
            m_videoPath = QDir(m_files.path()).filePath(QStringLiteral("clip.mp4"));
            QProcess process;
            process.start(ffmpeg, {"-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=8", "-t", "2", "-pix_fmt", "yuv420p", m_videoPath});
            QVERIFY(process.waitForFinished(60000));
            if (process.exitCode() != 0) m_videoPath.clear();
        }
    }

    void cleanupTestCase() {
        m_store.reset();
        if (m_host) (void)m_host->shutdown();
        m_host.reset();
        qunsetenv("NODETOOL_DAEMON");
        qunsetenv("NODETOOL_DAEMON_TEST_KEY_STORE");
        QCOMPARE(*m_offThreadCount, 0);
    }

    void listsTheStoreObjects() {
        for (const char* object : {"assets", "generations", "entities", "storyboards"}) {
            QVERIFY2(std::find(m_catalog.objects().begin(), m_catalog.objects().end(), object) != m_catalog.objects().end(), object);
        }
        QVERIFY(m_catalog.find("assets", "localPath") != nullptr);
        QVERIFY(m_catalog.find("storyboards", "render_stills") != nullptr);
        QCOMPARE(m_catalog.find("assets", "get")->positional, std::string("asset_id"));
        QVERIFY(m_catalog.find("entities", "list")->hints.readOnly);
        QVERIFY(!m_catalog.find("entities", "delete")->hints.readOnly);
        const Json tools = nt::mcp::TimelineMcpStore::directTools();
        std::vector<std::string> names;
        for (const auto& tool : tools) names.push_back(tool.value("name", std::string()));
        QCOMPARE(names, (std::vector<std::string>{"upload_asset", "view_image", "await_generation"}));
    }

    void refusesWithoutLocalHost() {
        nt::mcp::TimelineMcpStore::Services none;
        none.host = [] { return std::shared_ptr<nt::server::TimelineHost>(); };
        nt::mcp::TimelineMcpStore store(std::move(none));
        std::optional<Json> reply;
        QVERIFY(store.dispatch(*m_catalog.find("assets", "list"), Json::object(), m_target, [&reply](Json r) { reply = std::move(r); }));
        QVERIFY(waitFor([&reply] { return reply.has_value(); }));
        QVERIFY2(errorOf(*reply).find("local project") != std::string::npos, reply->dump().c_str());
        std::optional<Json> server;
        QVERIFY(store.dispatch(*m_catalog.find("storyboards", "render_stills"), Json{{"storyboard_id", "x"}}, m_target,
                               [&server](Json r) { server = std::move(r); }));
        QVERIFY(waitFor([&server] { return server.has_value(); }));
        QCOMPARE(errorOf(*server), std::string("This needs a NodeTool server."));
    }

    void uploadsFilesAndBase64() {
        const Json image = direct("upload_asset", Json{{"file_path", m_imagePath.toStdString()}});
        QVERIFY2(!image.value("isError", false), image.dump().c_str());
        const Json imageFacts = textOf(image);
        m_imageId = imageFacts.value("asset_id", std::string());
        QCOMPARE(m_imageId.size(), std::size_t(32));
        QCOMPARE(imageFacts.value("content_type", std::string()), std::string("image/png"));
        QCOMPARE(imageFacts.value("size", 0.0), double(QFileInfo(m_imagePath).size()));

        const Json row = run("assets", "get", Json{{"asset_id", m_imageId}});
        QVERIFY2(errorOf(row).empty(), row.dump().c_str());
        QCOMPARE(row.value("content_type", std::string()), std::string("image/png"));
        QCOMPARE(row.value("project_id", std::string()), m_projectId);
        const Json path = run("assets", "localPath", Json{{"asset_id", m_imageId}});
        QVERIFY2(path.value("path", std::string()).find("/Imported/") != std::string::npos, path.dump().c_str());

        QImage small(8, 8, QImage::Format_RGB32);
        small.fill(Qt::green);
        QByteArray png;
        QBuffer buffer(&png);
        buffer.open(QIODevice::WriteOnly);
        QVERIFY(small.save(&buffer, "PNG"));
        const Json encoded = direct("upload_asset", Json{{"content_base64", png.toBase64().toStdString()}, {"name", "small.png"}});
        QVERIFY2(!encoded.value("isError", false), encoded.dump().c_str());
        m_smallId = textOf(encoded).value("asset_id", std::string());
        QCOMPARE(m_smallId.size(), std::size_t(32));
        QCOMPARE(textOf(encoded).value("size", 0.0), double(png.size()));

        // F37: assets.list (both unfiltered and with `query`) searches project subdirectories such as Imported/.
        const Json allAssets = run("assets", "list", Json::object());
        QVERIFY2(errorOf(allAssets).empty(), allAssets.dump().c_str());
        QCOMPARE(allAssets.value("count", 0), 2);
        const Json queried = run("assets", "list", Json{{"query", "small"}});
        QVERIFY2(errorOf(queried).empty(), queried.dump().c_str());
        QCOMPARE(queried.value("count", 0), 1);
        QCOMPARE(queried.at("assets").at(0).at("id").get<std::string>(), m_smallId);

        const Json both = direct("upload_asset", Json{{"file_path", m_imagePath.toStdString()}, {"content_base64", "AAAA"}});
        QVERIFY(both.value("isError", false));
        const Json relative = direct("upload_asset", Json{{"file_path", "wide.png"}});
        QVERIFY(relative.value("isError", false));

        if (m_videoPath.isEmpty()) QSKIP("ffmpeg is not installed: no test video");
        const Json video = direct("upload_asset", Json{{"file_path", m_videoPath.toStdString()}});
        QVERIFY2(!video.value("isError", false), video.dump().c_str());
        const Json videoFacts = textOf(video);
        m_videoId = videoFacts.value("asset_id", std::string());
        QVERIFY2(videoFacts.value("duration", 0.0) > 0.0, videoFacts.dump().c_str());
        QVERIFY2(videoFacts.value("width", 0) > 0 && videoFacts.value("height", 0) > 0, videoFacts.dump().c_str());
        const Json videoRow = run("assets", "get", Json{{"asset_id", m_videoId}});
        QCOMPARE(videoRow.value("content_type", std::string()), std::string("video/mp4"));
        QVERIFY2(videoRow.value("duration", 0.0) > 0.0, videoRow.dump().c_str());
        const Json listed = run("assets", "list", Json{{"content_type", "video/"}});
        QCOMPARE(listed.value("count", 0), 1);
        QVERIFY2(listed.at("assets").at(0).value("duration", 0.0) > 0.0, listed.dump().c_str());
    }

    void viewsImagesAndFrames() {
        QVERIFY(!m_imageId.empty());
        const Json image = direct("view_image", Json{{"asset_id", m_imageId}});
        const auto block = imageBlock(image);
        QVERIFY2(block.has_value(), image.dump().substr(0, 400).c_str());
        const QImage decoded = decodeBlock(*block);
        QCOMPARE(decoded.width(), 1568);
        QCOMPARE(decoded.height(), 784);
        const Json facts = textOf(image);
        QCOMPARE(facts.value("asset_id", std::string()), m_imageId);
        QCOMPARE(facts.value("width", 0), 1568);

        const Json frame = direct("view_image", Json{{"time", 1.5}});
        const auto frameBlock = imageBlock(frame);
        QVERIFY2(frameBlock.has_value(), frame.dump().substr(0, 400).c_str());
        QCOMPARE(decodeBlock(*frameBlock).width(), 640);
        QCOMPARE(textOf(frame).value("time", 0.0), 1.5);

        QVERIFY(direct("view_image", Json::object()).value("isError", false));
        QVERIFY(direct("view_image", Json{{"asset_id", m_imageId}, {"time", 1}}).value("isError", false));

        if (m_videoId.empty()) QSKIP("ffmpeg is not installed: no test video");
        const Json poster = direct("view_image", Json{{"asset_id", m_videoId}});
        const auto posterBlock = imageBlock(poster);
        QVERIFY2(posterBlock.has_value(), poster.dump().substr(0, 400).c_str());
        const QImage posterImage = decodeBlock(*posterBlock);
        QCOMPARE(posterImage.width(), 320);
        QVERIFY(posterImage.height() > 0);
    }

    void resolvesIdPrefixes() {
        QVERIFY(!m_imageId.empty());
        const Json byPrefix = run("assets", "get", Json{{"asset_id", m_imageId.substr(0, 12)}});
        QVERIFY2(errorOf(byPrefix).empty(), byPrefix.dump().c_str());
        QCOMPARE(byPrefix.value("id", std::string()), m_imageId);

        // Two assets of the project whose ids share their first 12 characters.
        const std::string prefix = "abcdef012345";
        const std::string first = prefix + "00000000000000000001";
        const std::string second = prefix + "00000000000000000002";
        for (const auto& id : {first, second}) {
            const QByteArray sql = QByteArray("INSERT INTO nodetool_assets (id, user_id, parent_id, project_id, name, content_type, metadata, "
                                              "created_at, updated_at) VALUES ('") +
                                   QByteArray::fromStdString(id) + "', 'local-u', 'local-u', '" + QByteArray::fromStdString(m_projectId) +
                                   "', 'seeded.png', 'image/png', '{}', '" + kCreated + "', '" + kCreated + "')";
            QVERIFY(exec(sql));
        }
        const Json ambiguous = run("assets", "get", Json{{"asset_id", prefix}});
        QVERIFY2(errorOf(ambiguous).find("ambiguous") != std::string::npos, ambiguous.dump().c_str());
        const Json full = run("assets", "get", Json{{"asset_id", second}});
        QCOMPARE(full.value("id", std::string()), second);
        const Json none = run("assets", "get", Json{{"asset_id", "ffffffffffff"}});
        QVERIFY2(errorOf(none).find("starts with") != std::string::npos, none.dump().c_str());
        const Json named = run("assets", "list", Json{{"query", "SEEDED"}});
        QCOMPARE(named.value("count", 0), 2);
    }

    void readsAndAwaitsGenerations() {
        QVERIFY(!m_imageId.empty());
        const std::string done = newId();
        const std::string attempt = newId();
        const std::string output = newId();
        QVERIFY(put("prediction", Json{{"id", done}, {"provider", "fal_ai"}, {"model", "fal-ai/image"}, {"lifecycle_owner", "durable"},
                                       {"status", "completed"}, {"provider_status", "succeeded"}, {"output_status", "ready"},
                                       {"asset_ids", Json::array({m_imageId})}, {"created_at", kCreated}}));
        QVERIFY(put("generation_attempt", Json{{"id", attempt}, {"generation_id", done}, {"attempt_number", 1}, {"provider", "fal_ai"},
                                               {"provider_status", "succeeded"}, {"created_at", kCreated}, {"updated_at", kCreated}}));
        QVERIFY(put("generation_output", Json{{"id", output}, {"generation_id", done}, {"attempt_id", attempt}, {"output_key", "image"},
                                              {"asset_id", m_imageId}, {"status", "ready"}, {"created_at", kCreated}, {"updated_at", kCreated}}));
        QVERIFY(put("generation_attachment", Json{{"id", newId()}, {"generation_id", done}, {"output_id", output}, {"target_type", "timeline_clip"},
                                                  {"target_id", "clip-1"}, {"status", "attached"}, {"selected", true},
                                                  {"created_at", kCreated}, {"updated_at", kCreated}}));
        const std::string running = newId();
        QVERIFY(put("prediction", Json{{"id", running}, {"provider", "fal_ai"}, {"model", "fal-ai/video"}, {"lifecycle_owner", "durable"},
                                       {"status", "running"}, {"created_at", kCreated}}));

        const Json listed = run("generations", "list", Json{{"limit", 10}});
        QVERIFY2(errorOf(listed).empty(), listed.dump().c_str());
        QCOMPARE(listed.value("generations", Json::array()).size(), std::size_t(2));

        const Json record = run("generations", "get", Json{{"generation_id", done.substr(0, 12)}});
        QVERIFY2(errorOf(record).empty(), record.dump().c_str());
        QCOMPARE(record.value("generation_id", std::string()), done);
        QCOMPARE(record.value("status", std::string()), std::string("completed"));
        QVERIFY2(record.value("asset_ids", Json::array()) == Json::array({m_imageId}), record.dump().c_str());
        const Json landed = record.value("attached_to", Json::array());
        QCOMPARE(landed.size(), std::size_t(1));
        QCOMPARE(landed.at(0).value("clip_id", std::string()), std::string("clip-1"));

        const Json awaited = direct("await_generation", Json{{"generation_id", done}});
        QCOMPARE(textOf(awaited).value("status", std::string()), std::string("completed"));
        QVERIFY(!textOf(awaited).contains("waited_seconds"));

        QElapsedTimer timer;
        timer.start();
        const Json timedOut = direct("await_generation", Json{{"generation_id", running}, {"timeout_seconds", 2}});
        QVERIFY2(!timedOut.value("isError", false), timedOut.dump().c_str());
        QCOMPARE(textOf(timedOut).value("status", std::string()), std::string("pending"));
        QVERIFY(textOf(timedOut).contains("waited_seconds"));
        QVERIFY(timer.elapsed() >= 900);
        QVERIFY(timer.elapsed() < 10000);
    }

    // generations.list filters on status, provider, capability and the clip
    // a generation landed on. `limit` counts matching rows: a status filter
    // reads older pages until enough rows match.
    void filtersGenerations() {
        const std::string failed = newId();
        QVERIFY(put("prediction", Json{{"id", failed}, {"provider", "kie"}, {"model", "flux-2-pro"}, {"capability", "text_to_image"},
                                       {"lifecycle_owner", "durable"}, {"status", "failed"}, {"provider_status", "failed"},
                                       {"created_at", "2026-12-06T09:00:00.000Z"}}));
        // Newer than every other row: a page of these holds no completed generation.
        for (int i = 0; i < 120; ++i) {
            QVERIFY(put("prediction", Json{{"id", newId()}, {"provider", "fal_ai"}, {"model", "fal-ai/video"}, {"capability", "text_to_video"},
                                           {"lifecycle_owner", "durable"}, {"status", "running"}, {"created_at", "2026-12-06T11:00:00.000Z"}}));
        }
        const auto ids = [](const Json& reply) {
            std::vector<std::string> out;
            for (const auto& record : reply.value("generations", Json::array())) out.push_back(record.value("generation_id", std::string()));
            return out;
        };

        const Json completed = run("generations", "list", Json{{"status", "completed"}, {"limit", 1}});
        QVERIFY2(errorOf(completed).empty(), completed.dump().c_str());
        QCOMPARE(completed.value("generations", Json::array()).size(), std::size_t(1));
        QCOMPARE(completed.at("generations").at(0).value("status", std::string()), std::string("completed"));
        QCOMPARE(run("generations", "list", Json{{"status", "failed"}}).at("generations").at(0).value("generation_id", std::string()), failed);
        QCOMPARE(ids(run("generations", "list", Json{{"provider", "kie"}})), std::vector<std::string>{failed});
        QCOMPARE(ids(run("generations", "list", Json{{"capability", "text_to_image"}})), std::vector<std::string>{failed});
        QCOMPARE(run("generations", "list", Json{{"capability", "text_to_video"}, {"limit", 500}}).at("generations").size(), std::size_t(120));
        const Json pending = run("generations", "list", Json{{"status", "pending"}, {"provider", "fal_ai"}, {"limit", 3}});
        QCOMPARE(pending.at("generations").size(), std::size_t(3));
        for (const auto& record : pending.at("generations")) QCOMPARE(record.value("status", std::string()), std::string("pending"));

        const Json onClip = run("generations", "list", Json{{"clip_id", "clip-1"}});
        QVERIFY2(errorOf(onClip).empty(), onClip.dump().c_str());
        QCOMPARE(onClip.at("generations").size(), std::size_t(1));
        QCOMPARE(onClip.at("generations").at(0).value("status", std::string()), std::string("completed"));
        QCOMPARE(onClip.at("generations").at(0).value("clip_id", std::string()), std::string("clip-1"));
        QCOMPARE(run("generations", "list", Json{{"clip_id", "no-such-clip"}}).at("generations").size(), std::size_t(0));
        // A generated clip id, by its first 12 characters.
        const std::string clip = newId();
        const std::string attempt = newId();
        const std::string output = newId();
        QVERIFY(put("generation_attempt", Json{{"id", attempt}, {"generation_id", failed}, {"attempt_number", 1}, {"provider", "kie"},
                                               {"provider_status", "failed"}, {"created_at", kCreated}, {"updated_at", kCreated}}));
        QVERIFY(put("generation_output", Json{{"id", output}, {"generation_id", failed}, {"attempt_id", attempt}, {"output_key", "image"},
                                              {"status", "failed"}, {"created_at", kCreated}, {"updated_at", kCreated}}));
        QVERIFY(put("generation_attachment", Json{{"id", newId()}, {"generation_id", failed}, {"output_id", output}, {"target_type", "timeline_clip"},
                                                  {"target_id", clip}, {"status", "attached"}, {"selected", false},
                                                  {"created_at", kCreated}, {"updated_at", kCreated}}));
        const Json byPrefix = run("generations", "list", Json{{"clip_id", clip.substr(0, 12)}});
        QVERIFY2(errorOf(byPrefix).empty(), byPrefix.dump().c_str());
        QCOMPARE(ids(byPrefix), std::vector<std::string>{failed});
        QCOMPARE(byPrefix.at("generations").at(0).value("clip_id", std::string()), clip);

        QVERIFY(!errorOf(run("generations", "list", Json{{"status", "done"}})).empty());
    }

    void writesEntitiesAndStoryboards() {
        QVERIFY(!m_imageId.empty() && !m_smallId.empty());
        const Json created = run("entities", "create", Json{{"asset_id", m_imageId}, {"kind", "character"}, {"name", "Hero"}, {"descriptor", "Red coat"}});
        QVERIFY2(errorOf(created).empty(), created.dump().c_str());
        QCOMPARE(created.value("entity_id", std::string()), m_imageId);
        QVERIFY(!errorOf(run("entities", "create", Json{{"asset_id", m_imageId}, {"kind", "character"}, {"name", "Other"}, {"descriptor", "x"}})).empty());
        const Json sameName = run("entities", "create", Json{{"asset_id", m_smallId}, {"kind", "character"}, {"name", " hero "}, {"descriptor", "x"}});
        QVERIFY2(errorOf(sameName).find("exists already") != std::string::npos, sameName.dump().c_str());
        QVERIFY(!errorOf(run("entities", "create", Json{{"asset_id", m_smallId}, {"kind", "style"}, {"name", "Look"}, {"descriptor", "x"}, {"lora", "a"}})).empty());

        const Json read = run("entities", "get", Json{{"entity_id", m_imageId.substr(0, 12)}});
        QVERIFY2(errorOf(read).empty(), read.dump().c_str());
        QCOMPARE(read.at("entity").value("name", std::string()), std::string("Hero"));
        const Json listed = run("entities", "list", Json{{"kind", "character"}});
        QCOMPARE(listed.value("count", 0), 1);
        const Json applied = run("entities", "apply", Json{{"text", "Hero walks in the rain"}});
        QVERIFY2(applied.value("prompt", std::string()).find("Consistency references:\n- Hero: Red coat") != std::string::npos, applied.dump().c_str());
        QVERIFY2(applied.value("referenceAssetIds", Json::array()) == Json::array({m_imageId}), applied.dump().c_str());
        const Json updated = run("entities", "update", Json{{"entity_id", m_imageId}, {"descriptor", "Blue coat"}, {"tags", nullptr}});
        QVERIFY2(errorOf(updated).empty(), updated.dump().c_str());
        QCOMPARE(updated.at("entity").value("descriptor", std::string()), std::string("Blue coat"));
        QVERIFY(!errorOf(run("entities", "update", Json{{"entity_id", m_imageId}})).empty());
        const Json removed = run("entities", "delete", Json{{"entity_id", m_imageId}});
        QVERIFY2(removed.value("ok", false), removed.dump().c_str());
        QVERIFY(!errorOf(run("entities", "get", Json{{"entity_id", m_imageId}})).empty());

        const Json board = run("storyboards", "create", Json{{"name", "Fox board"}, {"brief", "A fox in winter"}});
        QVERIFY2(board.value("ok", false), board.dump().c_str());
        const std::string boardId = board.value("storyboard_id", std::string());
        QCOMPARE(boardId.size(), std::size_t(32));
        const Json added = run("storyboards", "edit",
                               Json{{"storyboard_id", boardId}, {"ops", Json::array({Json{{"op", "add_shot"}, {"action", "A fox runs"}},
                                                                                     Json{{"op", "add_shot"}, {"action", "A fox stops"}}})}});
        QVERIFY2(added.value("ok", false) && added.value("failed", -1) == 0, added.dump().c_str());
        const Json before = run("storyboards", "get", Json{{"storyboard_id", boardId.substr(0, 12)}});
        QVERIFY2(errorOf(before).empty(), before.dump().c_str());
        QCOMPARE(before.value("brief", std::string()), std::string("A fox in winter"));
        QCOMPARE(before.value("shots", Json::array()).size(), std::size_t(2));
        const std::string revision = before.value("revision", std::string());

        const Json edited = run("storyboards", "edit",
                                Json{{"storyboard_id", boardId},
                                     {"expected_revision", revision},
                                     {"ops", Json::array({Json{{"op", "update_shot"}, {"target", 0}, {"action", "A fox sleeps"}, {"camera", {{"framing", "wide"}}}},
                                                          Json{{"op", "render_shot"}, {"target", 0}}})}});
        QVERIFY2(edited.value("ok", false), edited.dump().c_str());
        QCOMPARE(edited.value("failed", -1), 1);
        QCOMPARE(edited.at("results").at(1).value("error", std::string()), std::string("This op needs a NodeTool server"));
        const Json after = run("storyboards", "get", Json{{"storyboard_id", boardId}});
        QCOMPARE(after.at("shots").at(0).value("action", std::string()), std::string("A fox sleeps"));
        QCOMPARE(after.at("shots").at(0).at("camera").value("framing", std::string()), std::string("wide"));
        const Json stale = run("storyboards", "edit", Json{{"storyboard_id", boardId}, {"expected_revision", revision},
                                                           {"ops", Json::array({Json{{"op", "remove_shot"}, {"target", 1}}})}});
        QVERIFY2(errorOf(stale).find("changed since") != std::string::npos, stale.dump().c_str());
        const Json listedBoards = run("storyboards", "list", Json::object());
        QCOMPARE(listedBoards.value("storyboards", Json::array()).size(), std::size_t(1));

        const Json deleted = run("storyboards", "delete", Json{{"storyboard_id", boardId}});
        QVERIFY2(deleted.value("ok", false), deleted.dump().c_str());
        QVERIFY(!errorOf(run("storyboards", "get", Json{{"storyboard_id", boardId}})).empty());
    }

    void replacesRescansAndDeletesAssets() {
        QVERIFY(!m_smallId.empty());
        // Overwrite by name replaces the existing asset in place instead of creating a duplicate.
        QImage bigger(16, 16, QImage::Format_RGB32);
        bigger.fill(Qt::blue);
        QByteArray png2;
        QBuffer buf2(&png2);
        buf2.open(QIODevice::WriteOnly);
        QVERIFY(bigger.save(&buf2, "PNG"));
        const Json overwritten = direct("upload_asset", Json{{"content_base64", png2.toBase64().toStdString()},
                                                             {"name", "small.png"},
                                                             {"overwrite", true}});
        QVERIFY2(!overwritten.value("isError", false), overwritten.dump().c_str());
        QCOMPARE(textOf(overwritten).value("asset_id", std::string()), m_smallId);
        QCOMPARE(textOf(overwritten).value("size", 0.0), double(png2.size()));

        // assets.replace updates bytes in place by asset_id.
        QImage replacedImg(24, 24, QImage::Format_RGB32);
        replacedImg.fill(Qt::red);
        QByteArray png3;
        QBuffer buf3(&png3);
        buf3.open(QIODevice::WriteOnly);
        QVERIFY(replacedImg.save(&buf3, "PNG"));
        const Json replaced = run("assets", "replace",
                                  Json{{"asset_id", m_smallId.substr(0, 12)},
                                       {"content_base64", png3.toBase64().toStdString()},
                                       {"name", "small.png"}});
        QVERIFY2(errorOf(replaced).empty(), replaced.dump().c_str());
        QCOMPARE(replaced.value("asset_id", std::string()), m_smallId);
        QCOMPARE(replaced.value("size", 0.0), double(png3.size()));

        // Editing the file on disk and calling assets.rescan refreshes the catalog size.
        const Json loc = run("assets", "localPath", Json{{"asset_id", m_smallId}});
        const QString diskPath = QString::fromStdString(loc.value("path", std::string()));
        QVERIFY(!diskPath.isEmpty());
        {
            QFile f(diskPath);
            QVERIFY(f.open(QIODevice::WriteOnly | QIODevice::Truncate));
            QVERIFY(f.write(png2) == png2.size());
        }
        const Json rescanned = run("assets", "rescan", Json{{"prune_missing", false}});
        QVERIFY2(errorOf(rescanned).empty(), rescanned.dump().c_str());
        QVERIFY2(rescanned.value("updated", 0) >= 1, rescanned.dump().c_str());
        const Json refreshed = run("assets", "get", Json{{"asset_id", m_smallId}});
        QCOMPARE(refreshed.value("size", 0.0), double(png2.size()));

        // assets.delete removes the asset row and its file.
        const Json del = run("assets", "delete", Json{{"asset_id", m_smallId.substr(0, 12)}});
        QVERIFY2(del.value("ok", false) && del.value("deleted", false), del.dump().c_str());
        QVERIFY(!errorOf(run("assets", "get", Json{{"asset_id", m_smallId}})).empty());
    }
};

QTEST_MAIN(McpStoreTest)
#include "tst_timeline_mcp_store.moc"
