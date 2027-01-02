// The asset write group of a host (nodetool/app_host/assets.h): the server
// shapes, the daemon shapes, a real daemon in a temporary data folder, and
// the streaming upload of a Remote host to a loopback server.

#include <nodetool/app_host/app_host.h>
#include <nodetool/app_host/assets.h>
#include <nodetool/daemon/client.h>
#include <nodetool/rows/rows.h>

#include "../../tests/TestHttpServer.h"

#include <nlohmann/json.hpp>

#include <QCryptographicHash>
#include <QDir>
#include <QDirIterator>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QScopeGuard>
#include <QTemporaryDir>
#include <QTest>

#include <filesystem>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace {

using nodetool::app::AssetImport;
using nodetool::app::AssetWrite;
using nodetool::app::ImportedAsset;
using Json = nlohmann::json;

template<class T> nodetool::Op<T> answer(nodetool::Result<T> value) {
    nodetool::Completion<T> done;
    auto op = done.operation();
    done.complete(std::move(value));
    return op;
}

nodetool::Bytes bytesOf(const std::string& text) {
    std::vector<std::byte> out(text.size());
    for (std::size_t i = 0; i < text.size(); ++i) { out[i] = static_cast<std::byte>(text[i]); }
    return nodetool::Bytes(std::move(out));
}

std::string textOf(const nodetool::Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};
}

QByteArray readAll(const QString& path) {
    QFile file(path);
    return file.open(QIODevice::ReadOnly) ? file.readAll() : QByteArray();
}

std::filesystem::path toFs(const QString& path) {
    const QByteArray utf8 = path.toUtf8();
    return std::filesystem::path(
        std::u8string_view(reinterpret_cast<const char8_t*>(utf8.constData()), static_cast<std::size_t>(utf8.size())));
}

// The calls a fake group received. Touched by the test thread only: the fakes complete at once.
struct CallLog {
    struct Entry {
        std::string name;
        Json input;
        bool mutation = false;
        std::string file;
        std::string contentType;
    };
    std::vector<Entry> entries;
    std::vector<std::string> names() const {
        std::vector<std::string> out;
        for (const auto& entry : entries) { out.push_back(entry.name); }
        return out;
    }
};

// Waits for `op` while the test thread spins its event loop, so a server on
// this thread can answer. Shared by the forward callback and the test.
template<class T> std::optional<nodetool::Result<T>> settle(nodetool::Op<T> op, int timeoutMs = 20000) {
    struct Box {
        std::mutex mutex;
        std::optional<nodetool::Result<T>> value;  // guarded by mutex
    };
    auto box = std::make_shared<Box>();
    (void)std::move(op).forward([box](nodetool::Result<T> value) {
        std::lock_guard lock(box->mutex);
        box->value.emplace(std::move(value));
    });
    QElapsedTimer timer;
    timer.start();
    while (timer.elapsed() < timeoutMs) {
        {
            std::lock_guard lock(box->mutex);
            if (box->value) { return std::move(box->value); }
        }
        QCoreApplication::processEvents(QEventLoop::AllEvents, 20);
    }
    return std::nullopt;
}

}  // namespace

class TestAssetWrites : public QObject {
    Q_OBJECT

private slots:
    // The Remote group sends each write as the Library did with its own client.
    void serverWritesSendTheServerShapes() {
        CallLog log;
        Json videoRow = {{"id", "v1"}, {"name", "take.mp4"}, {"content_type", "video/mp4"}};
        auto group = nodetool::app::assets::server(
            [&log, &videoRow](std::string procedure, std::string input, bool mutation) -> nodetool::Op<std::string> {
                log.entries.push_back({procedure, Json::parse(input), mutation, {}, {}});
                if (procedure == "assets.get") {
                    Json fresh = videoRow;
                    fresh["proxy_status"] = "queued";
                    return answer<std::string>(fresh.dump());
                }
                return answer<std::string>(Json{{"id", Json::parse(input).value("id", "")}, {"ok", true}}.dump());
            },
            [&log, &videoRow](std::string fields, std::string file, std::string contentType) -> nodetool::Op<std::string> {
                log.entries.push_back({"POST /api/assets", Json::parse(fields), true, file, contentType});
                if (file.empty()) { return answer<std::string>(Json{{"id", "f1"}, {"content_type", "folder"}}.dump()); }
                return answer<std::string>(videoRow.dump());
            });
        for (const auto write : {AssetWrite::Import, AssetWrite::Rename, AssetWrite::Move, AssetWrite::Favorite,
                                 AssetWrite::Metadata, AssetWrite::CreateFolder, AssetWrite::Delete, AssetWrite::Relink}) {
            QVERIFY(group->supports(write));
        }

        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString file = dir.filePath("take.mp4");
        {
            QFile out(file);
            QVERIFY(out.open(QIODevice::WriteOnly));
            out.write(QByteArray(64, 'x'));
        }
        AssetImport request;
        request.file = file.toStdString();
        request.contentType = "video/mp4";
        request.projectId = "p1";
        request.parentId = "folder-1";
        request.metadata = R"({"nodetool_generation_context":true})";
        auto imported = std::move(group->importFile(request)).wait();
        QVERIFY2(imported.has_value(), imported ? "" : imported.error().message.c_str());
        QCOMPARE(Json::parse(imported.value().asset).value("proxy_status", ""), std::string("queued"));
        QVERIFY(imported.value().warning.empty());
        QCOMPARE(log.names(), (std::vector<std::string>{"POST /api/assets", "assets.ensureProxy", "assets.get"}));
        const Json fields = log.entries[0].input;
        QCOMPARE(fields.value("name", ""), std::string("take.mp4"));
        QCOMPARE(fields.value("content_type", ""), std::string("video/mp4"));
        QCOMPARE(fields.value("project_id", ""), std::string("p1"));
        QCOMPARE(fields.value("parent_id", ""), std::string("folder-1"));
        QVERIFY(!fields.contains("workflow_id"));
        QCOMPARE(fields["metadata"], Json({{"nodetool_generation_context", true}}));
        QCOMPARE(log.entries[0].file, file.toStdString());
        QCOMPARE(log.entries[0].contentType, std::string("video/mp4"));
        QCOMPARE(log.entries[1].input, Json({{"id", "v1"}}));
        QVERIFY(log.entries[1].mutation);
        QVERIFY(!log.entries[2].mutation);

        log.entries.clear();
        QVERIFY(std::move(group->rename("a", "New name")).wait());
        QVERIFY(std::move(group->move("a", "folder-2")).wait());
        QVERIFY(std::move(group->setFavorite("a", true)).wait());
        QVERIFY(std::move(group->updateMetadata("a", "null", R"({"tags":["x"]})")).wait());
        QVERIFY(std::move(group->createFolder("Shots", "p1", "")).wait());
        QVERIFY(std::move(group->remove("a")).wait());
        QVERIFY(std::move(group->relink("a", "/media/take.mp4")).wait());
        QCOMPARE(log.names(), (std::vector<std::string>{"assets.update", "assets.update", "assets.update", "assets.update",
                                                        "POST /api/assets", "assets.delete", "assets.relinkExternal"}));
        QCOMPARE(log.entries[0].input, Json({{"id", "a"}, {"name", "New name"}}));
        QCOMPARE(log.entries[1].input, Json({{"id", "a"}, {"parent_id", "folder-2"}}));
        QCOMPARE(log.entries[2].input, Json({{"id", "a"}, {"favorite", true}}));
        QCOMPARE(log.entries[3].input, Json({{"id", "a"}, {"metadata", {{"tags", {"x"}}}}, {"expected_metadata", nullptr}}));
        QCOMPARE(log.entries[4].input, Json({{"name", "Shots"}, {"content_type", "folder"}, {"parent_id", ""}, {"project_id", "p1"}}));
        QVERIFY(log.entries[4].file.empty());
        QCOMPARE(log.entries[5].input, Json({{"id", "a"}}));
        QCOMPARE(log.entries[6].input, Json({{"id", "a"}, {"path", "/media/take.mp4"}}));
        for (const auto& entry : log.entries) { QVERIFY(entry.mutation); }
    }

    // A failed proxy request keeps the import and names the failure.
    void serverImportKeepsTheAssetWhenTheProxyFails() {
        auto group = nodetool::app::assets::server(
            [](std::string procedure, std::string, bool) -> nodetool::Op<std::string> {
                if (procedure == "assets.ensureProxy") {
                    return answer<std::string>(nodetool::Error{nodetool::Errc::Internal, "No proxy worker", {}});
                }
                return answer<std::string>(std::string(R"({"id":"v1","content_type":"video/mp4","duration":2})"));
            },
            [](std::string, std::string, std::string) {
                return answer<std::string>(std::string(R"({"id":"v1","content_type":"video/mp4"})"));
            });
        QTemporaryDir dir;
        const QString file = dir.filePath("take.mp4");
        QFile out(file);
        QVERIFY(out.open(QIODevice::WriteOnly));
        out.write("x");
        out.close();
        auto imported = std::move(group->importFile({file.toStdString(), {}, "video/mp4", {}, {}, {}, {}})).wait();
        QVERIFY(imported.has_value());
        QCOMPARE(imported.value().warning, std::string("No proxy worker"));
        QCOMPARE(Json::parse(imported.value().asset).value("duration", 0), 2);
        // A file that is not there fails before any request.
        auto missing = std::move(group->importFile({dir.filePath("gone.wav").toStdString(), {}, {}, {}, {}, {}, {}})).wait();
        QVERIFY(!missing.has_value());
        QCOMPARE(missing.error().code, nodetool::Errc::NotFound);
    }

    // The Local group stages, copies through assets.import, and discards a
    // handle whose import failed. The Library writes go to the methods of
    // assets.manage.v1. A daemon without them answers each write at once,
    // without a call.
    void localWritesUseTheDaemonMethods() {
        CallLog log;
        bool failImport = false;
        auto group = nodetool::app::assets::local(
            [&log, &failImport](std::string method, std::string params) -> nodetool::Op<nodetool::Bytes> {
                log.entries.push_back({method, Json::parse(params), true, {}, {}});
                if (method == "assets.stage") {
                    return answer<nodetool::Bytes>(bytesOf(Json{{"handle", "h1"}, {"assetId", "h1"}, {"path", "/x/h1.part"}}.dump()));
                }
                if (method == "assets.import" && failImport) {
                    return answer<nodetool::Bytes>(nodetool::Error{nodetool::Errc::Internal, "disk full", {}});
                }
                if (method == "assets.import") {
                    return answer<nodetool::Bytes>(bytesOf(Json{{"id", "h1"}, {"name", "tone.wav"}}.dump()));
                }
                return answer<nodetool::Bytes>(bytesOf(Json{{"id", "a"}, {"metadata", {{"tags", {"x"}}}}}.dump()));
            },
            [](std::string_view method) { return method.starts_with("assets."); });
        for (const auto write : {AssetWrite::Import, AssetWrite::Rename, AssetWrite::Move, AssetWrite::Favorite,
                                 AssetWrite::Metadata, AssetWrite::CreateFolder, AssetWrite::Delete, AssetWrite::Relink}) {
            QVERIFY(group->supports(write));
        }

        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const std::string file = toFs(dir.filePath("tone.wav")).string();
        {
            QFile out(QString::fromStdString(file));
            QVERIFY(out.open(QIODevice::WriteOnly));
            out.write("RIFF");
        }
        AssetImport request;
        request.file = file;
        request.contentType = "audio/wav";
        request.projectId = "p1";
        request.parentId = "folder-1";
        request.metadata = R"({"k":1})";
        auto imported = std::move(group->importFile(request)).wait();
        QVERIFY2(imported.has_value(), imported ? "" : imported.error().message.c_str());
        QCOMPARE(Json::parse(imported.value().asset).value("id", ""), std::string("h1"));
        QCOMPARE(log.names(), (std::vector<std::string>{"assets.stage", "assets.import"}));
        QCOMPARE(log.entries[0].input, Json({{"projectId", "p1"}, {"name", "tone.wav"}, {"contentType", "audio/wav"}}));
        QCOMPARE(log.entries[1].input,
                 Json({{"handle", "h1"}, {"source", file}, {"parentId", "folder-1"}, {"metadata", {{"k", 1}}}}));

        // A file that is not there fails before the daemon is asked.
        log.entries.clear();
        AssetImport gone = request;
        gone.file = toFs(dir.filePath("gone.wav")).string();
        auto missing = std::move(group->importFile(gone)).wait();
        QVERIFY(!missing.has_value());
        QCOMPARE(missing.error().code, nodetool::Errc::NotFound);
        QVERIFY(log.entries.empty());

        log.entries.clear();
        failImport = true;
        auto failed = std::move(group->importFile(request)).wait();
        QVERIFY(!failed.has_value());
        QVERIFY(QString::fromStdString(failed.error().message).contains("disk full"));
        QCOMPARE(log.names(), (std::vector<std::string>{"assets.stage", "assets.import", "assets.discard"}));
        QCOMPARE(log.entries[2].input, Json({{"handle", "h1"}}));

        log.entries.clear();
        auto updated = std::move(group->updateMetadata("a", "null", R"({"tags":["x"]})")).wait();
        QVERIFY(updated.has_value());
        QCOMPARE(log.names(), (std::vector<std::string>{"assets.updateMetadata"}));
        QCOMPARE(log.entries[0].input, Json({{"id", "a"}, {"expectedMetadata", nullptr}, {"metadata", {{"tags", {"x"}}}}}));

        log.entries.clear();
        QCOMPARE(Json::parse(std::move(group->rename("a", "b")).wait().value()).value("id", ""), std::string("a"));
        QVERIFY(std::move(group->move("a", "dir:p1:Shots")).wait());
        QVERIFY(std::move(group->setFavorite("a", true)).wait());
        QVERIFY(std::move(group->createFolder("Shots", "p1", "")).wait());
        QVERIFY(std::move(group->remove("a")).wait());
        QVERIFY(std::move(group->relink("a", "/media/take.wav")).wait());
        QCOMPARE(log.names(), (std::vector<std::string>{"assets.updateMetadata", "assets.updateMetadata", "assets.updateMetadata",
                                                        "assets.createFolder", "assets.delete", "assets.relinkExternal"}));
        QCOMPARE(log.entries[0].input, Json({{"id", "a"}, {"name", "b"}}));
        QCOMPARE(log.entries[1].input, Json({{"id", "a"}, {"parentId", "dir:p1:Shots"}}));
        QCOMPARE(log.entries[2].input, Json({{"id", "a"}, {"favorite", true}}));
        QCOMPARE(log.entries[3].input, Json({{"name", "Shots"}, {"projectId", "p1"}, {"parentId", ""}}));
        QCOMPARE(log.entries[4].input, Json({{"id", "a"}}));
        QCOMPARE(log.entries[5].input, Json({{"id", "a"}, {"path", "/media/take.wav"}}));
    }

    // A daemon that started before assets.manage.v1 still serves the app that
    // reuses it: the Library writes it has no method for answer a clear error
    // at once, without a call, and import and metadata still work.
    void localWritesOnAnOldDaemon() {
        CallLog log;
        auto group = nodetool::app::assets::local(
            [&log](std::string method, std::string params) -> nodetool::Op<nodetool::Bytes> {
                log.entries.push_back({method, Json::parse(params), true, {}, {}});
                return answer<nodetool::Bytes>(bytesOf(Json{{"id", "a"}}.dump()));
            },
            [](std::string_view method) {
                return method.starts_with("assets.") && method != "assets.createFolder" && method != "assets.delete" &&
                       method != "assets.relinkExternal";
            });
        QVERIFY(group->supports(AssetWrite::Import));
        QVERIFY(group->supports(AssetWrite::Metadata));
        for (const auto write : {AssetWrite::Rename, AssetWrite::Move, AssetWrite::Favorite, AssetWrite::CreateFolder,
                                 AssetWrite::Delete, AssetWrite::Relink}) {
            QVERIFY(!group->supports(write));
        }
        const auto refused = [](auto result, const char* method) {
            QVERIFY(!result.has_value());
            QCOMPARE(result.error().code, nodetool::Errc::Unsupported);
            QVERIFY(!result.error().message.empty());
            QCOMPARE(result.error().subject, std::string(method));
        };
        refused(std::move(group->rename("a", "b")).wait(), "assets.updateMetadata:name");
        refused(std::move(group->move("a", "f")).wait(), "assets.updateMetadata:parentId");
        refused(std::move(group->setFavorite("a", true)).wait(), "assets.updateMetadata:favorite");
        refused(std::move(group->createFolder("Shots", "p1", "")).wait(), "assets.createFolder");
        refused(std::move(group->remove("a")).wait(), "assets.delete");
        refused(std::move(group->relink("a", "/x")).wait(), "assets.relinkExternal");
        QVERIFY(log.entries.empty());
        QVERIFY(std::move(group->updateMetadata("a", "null", R"({"tags":["x"]})")).wait());
        QCOMPARE(log.names(), (std::vector<std::string>{"assets.updateMetadata"}));
    }

    // A local host owned by a real daemon in a temporary data folder: the
    // import lands in the project's Imported folder with its row, the tags
    // write checks the stored metadata, and the Library writes rename, move,
    // relink and delete the file of the project folder with its row.
    void localDaemonWrites() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) { QSKIP("NODETOOL_DAEMON_PATH is not set"); }
        QTemporaryDir data;
        QTemporaryDir projects;
        QTemporaryDir sources;
        QVERIFY(data.isValid() && projects.isValid() && sources.isValid());
        qputenv("NODETOOL_DAEMON", "1");
        // The daemon of this test never reads the keychain: a build with test hooks gets a key store with no
        // answer, and every build takes this test key first. No case of this test asks for a secret.
        qputenv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
        qputenv("SECRETS_MASTER_KEY", QByteArray(32, '\x07').toBase64());
        const auto envGuard = qScopeGuard([] {
            qunsetenv("NODETOOL_DAEMON");
            qunsetenv("NODETOOL_DAEMON_TEST_KEY_STORE");
            qunsetenv("SECRETS_MASTER_KEY");
        });
        nodetool::app::LocalOptions options;
        options.dataDir = std::filesystem::canonical(toFs(data.path()));
        options.userId = "local-u";
        options.appName = "tst-assetwrites";
        auto opened = nodetool::app::AppHost::openLocal(std::move(options));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        const auto hostGuard = qScopeGuard([&host] { (void)host->shutdown(); });
        QVERIFY(host->usesDaemon());
        auto group = host->assets();
        QVERIFY(group);
        for (const auto write : {AssetWrite::Import, AssetWrite::Rename, AssetWrite::Move, AssetWrite::Favorite,
                                 AssetWrite::Metadata, AssetWrite::CreateFolder, AssetWrite::Delete, AssetWrite::Relink}) {
            QVERIFY(group->supports(write));
        }

        auto created = host->call("projects.create", Json{{"name", "Shoot"}, {"location", toFs(projects.path()).string()}}.dump()).wait();
        QVERIFY2(created.has_value(), created ? "" : created.error().message.c_str());
        const std::string projectId = Json::parse(textOf(created.value())).value("id", "");
        QVERIFY(!projectId.empty());

        const QString source = sources.filePath("tone.wav");
        const QByteArray bytes(2048, 'w');
        {
            QFile out(source);
            QVERIFY(out.open(QIODevice::WriteOnly));
            QCOMPARE(out.write(bytes), bytes.size());
        }
        AssetImport request;
        request.file = toFs(source).string();
        request.projectId = projectId;
        auto imported = std::move(group->importFile(request)).wait();
        QVERIFY2(imported.has_value(), imported ? "" : imported.error().message.c_str());
        const Json row = Json::parse(imported.value().asset);
        const std::string id = row.value("id", "");
        QVERIFY(!id.empty());
        QCOMPARE(row.value("name", ""), std::string("tone.wav"));
        QVERIFY(QString::fromStdString(row.value("content_type", "")).startsWith("audio/"));
        // The source stays, and the copy is a file of the project folder.
        QVERIFY(QFileInfo::exists(source));
        auto located = host->daemonClient()->call("assets.localPath", {{"id", id}}).wait();
        QVERIFY2(located.has_value(), located ? "" : located.error().message.c_str());
        const QString copy = QString::fromStdString(located.value().result.value("path", ""));
        QVERIFY2(QDir::fromNativeSeparators(copy).contains("/Imported/"), qPrintable(copy));
        QFile copied(copy);
        QVERIFY(copied.open(QIODevice::ReadOnly));
        QCOMPARE(copied.readAll(), bytes);

        // Tags: the stored metadata must still be what the caller read.
        auto fresh = host->rows()->get(nodetool::rows::Kind::Asset, id, nodetool::Priority::Interactive).wait();
        QVERIFY(fresh.has_value());
        const Json stored = Json::parse(textOf(fresh.value())).value("metadata", Json(nullptr));
        Json tagged = stored.is_object() ? stored : Json::object();
        tagged["tags"] = {"drums"};
        auto updated = std::move(group->updateMetadata(id, stored.dump(), tagged.dump())).wait();
        QVERIFY2(updated.has_value(), updated ? "" : updated.error().message.c_str());
        auto reread = host->rows()->get(nodetool::rows::Kind::Asset, id, nodetool::Priority::Interactive).wait();
        QVERIFY(reread.has_value());
        QCOMPARE(Json::parse(textOf(reread.value()))["metadata"]["tags"], Json({"drums"}));
        auto stale = std::move(group->updateMetadata(id, stored.dump(), tagged.dump())).wait();
        QVERIFY(!stale.has_value());
        QCOMPARE(stale.error().code, nodetool::Errc::Conflict);

        // A file that is not there leaves no staged file behind.
        AssetImport missing = request;
        missing.file = toFs(sources.filePath("gone.wav")).string();
        auto failed = std::move(group->importFile(missing)).wait();
        QVERIFY(!failed.has_value());
        QDirIterator staged(projects.path(), {"*.part", "*.json"}, QDir::Files | QDir::Hidden, QDirIterator::Subdirectories);
        while (staged.hasNext()) {
            const QString path = staged.next();
            QVERIFY2(!path.contains(".nodetool/staging"), qPrintable(path));
        }

        // The project folder holds Imported/, where the import put its copy.
        const QDir folder = QFileInfo(QFileInfo(copy).absolutePath()).absolutePath();
        const auto rowOf = [&host](const std::string& assetId) -> Json {
            auto read = host->rows()->get(nodetool::rows::Kind::Asset, assetId, nodetool::Priority::Interactive).wait();
            return read ? Json::parse(textOf(read.value())) : Json();
        };
        const auto answered = [](const nodetool::Result<std::string>& result) -> Json {
            if (!result) { return Json{{"error", result.error().message}}; }
            return Json::parse(result.value());
        };

        // A rename renames the file in its directory, with its extension. The
        // import named the extension after the content type of the file.
        const std::string kick = "Kick-Drum." + QFileInfo(copy).suffix().toStdString();
        const Json renamed = answered(std::move(group->rename(id, "Kick Drum")).wait());
        QCOMPARE(renamed.value("name", ""), std::string("Kick Drum"));
        QCOMPARE(renamed.value("workspace_path", ""), "Imported/" + kick);
        QVERIFY(QFileInfo::exists(folder.filePath(QString::fromStdString("Imported/" + kick))));
        QVERIFY(!QFileInfo::exists(copy));

        const Json starred = answered(std::move(group->setFavorite(id, true)).wait());
        QCOMPARE(starred.value("favorite", false), true);

        // A folder of a project is a directory of its folder, and a move takes the file there.
        const Json made = answered(std::move(group->createFolder("Shots", projectId, "")).wait());
        const std::string shots = "dir:" + projectId + ":Shots";
        QCOMPARE(made.value("id", ""), shots);
        QCOMPARE(made.value("content_type", ""), std::string("folder"));
        QVERIFY(QFileInfo(folder.filePath("Shots")).isDir());
        const Json moved = answered(std::move(group->move(id, shots)).wait());
        QCOMPARE(moved.value("workspace_path", ""), "Shots/" + kick);
        QVERIFY(QFileInfo::exists(folder.filePath(QString::fromStdString("Shots/" + kick))));
        // The owner's id is the root of the library: the file moves to the top of the folder.
        const Json home = answered(std::move(group->move(id, "local-u")).wait());
        QCOMPARE(home.value("workspace_path", ""), kick);
        QCOMPARE(readAll(folder.filePath(QString::fromStdString(kick))), bytes);

        // A relink to a file outside the folder copies it next to the old file, which stays.
        const QString take = sources.filePath("take 2.wav");
        const QByteArray takeBytes(1024, 't');
        {
            QFile out(take);
            QVERIFY(out.open(QIODevice::WriteOnly));
            QCOMPARE(out.write(takeBytes), takeBytes.size());
        }
        const Json relinked = answered(std::move(group->relink(id, toFs(take).string())).wait());
        QCOMPARE(relinked.value("workspace_path", ""), std::string("take 2.wav"));
        QCOMPARE(relinked.value("size", 0), 1024);
        QCOMPARE(readAll(folder.filePath("take 2.wav")), takeBytes);
        QVERIFY(QFileInfo::exists(folder.filePath(QString::fromStdString(kick))));

        // A delete takes the row and its file. An empty directory leaves with its delete.
        auto removed = std::move(group->remove(id)).wait();
        QVERIFY2(removed.has_value(), removed ? "" : removed.error().message.c_str());
        QVERIFY(rowOf(id).is_null());
        QVERIFY(!QFileInfo::exists(folder.filePath("take 2.wav")));
        auto gone = std::move(group->remove(shots)).wait();
        QVERIFY2(gone.has_value(), gone ? "" : gone.error().message.c_str());
        QVERIFY(!QFileInfo::exists(folder.filePath("Shots")));
        // The refusals of the server reach the caller.
        auto missingRow = std::move(group->rename(id, "x")).wait();
        QVERIFY(!missingRow.has_value());
        QCOMPARE(missingRow.error().code, nodetool::Errc::NotFound);
    }

    // A Remote host streams the file to POST /api/assets as multipart, after
    // the server proved its instance, and creates a folder with a JSON body.
    void remoteHostUploadsToItsServer() {
        TestHttpServer http;
        http.setInstanceSecret("instance-1");
        http.setFile("/ready", ServedFile(QByteArray("{}")));
        http.setPost([](const QByteArray& path, const QByteArray& body) -> QByteArray {
            if (path != "/api/assets") { return R"({"result":{"data":{}}})"; }
            if (body.startsWith("{")) { return R"({"id":"f1","name":"Shots","content_type":"folder"})"; }
            return R"({"id":"a1","name":"tone.wav","content_type":"audio/wav"})";
        });
        nodetool::app::RemoteOptions options;
        options.baseUrl = http.base();
        options.token = "secret-token";
        options.expectedInstance = "instance-1";
        auto opened = nodetool::app::AppHost::openRemote(std::move(options));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        const auto hostGuard = qScopeGuard([&host] { (void)host->shutdown(); });
        auto group = host->assets();
        QVERIFY(group);
        QVERIFY(group->supports(AssetWrite::Delete));

        QTemporaryDir dir;
        const QString file = dir.filePath("tone.wav");
        const QByteArray bytes(100000, 'z');
        {
            QFile out(file);
            QVERIFY(out.open(QIODevice::WriteOnly));
            out.write(bytes);
        }
        auto imported = settle(group->importFile({file.toStdString(), {}, "audio/wav", "p1", {}, {}, {}}));
        QVERIFY(imported.has_value());
        QVERIFY2(imported->has_value(), imported->has_value() ? "" : imported->error().message.c_str());
        QCOMPARE(Json::parse(imported->value().asset).value("id", ""), std::string("a1"));

        const auto requests = http.requests();
        int ready = -1;
        int upload = -1;
        for (int i = 0; i < static_cast<int>(requests.size()); ++i) {
            if (requests[i].target.startsWith("/ready")) { ready = i; }
            if (requests[i].target == "/api/assets") { upload = i; }
        }
        QVERIFY(ready >= 0 && upload > ready);
        QVERIFY(!requests[ready].headers.contains("authorization"));
        const auto& post = requests[upload];
        QCOMPARE(post.headers.value("authorization"), QByteArray("Bearer secret-token"));
        QVERIFY(post.headers.value("content-type").startsWith("multipart/form-data; boundary="));
        QVERIFY(post.body.contains(R"("project_id":"p1")"));
        QVERIFY(post.body.contains("name=\"file\"; filename=\"tone.wav\""));
        QVERIFY(post.body.contains(bytes));

        http.clearRequests();
        auto folder = settle(group->createFolder("Shots", "p1", ""));
        QVERIFY(folder.has_value() && folder->has_value());
        bool sawFolder = false;
        for (const auto& request : http.requests()) {
            if (request.target != "/api/assets") { continue; }
            sawFolder = true;
            QCOMPARE(request.headers.value("content-type"), QByteArray("application/json"));
            QCOMPARE(Json::parse(request.body.toStdString()),
                     Json({{"name", "Shots"}, {"content_type", "folder"}, {"parent_id", ""}, {"project_id", "p1"}}));
        }
        QVERIFY(sawFolder);

        // A server that cannot prove the instance gets no file.
        http.setInstanceSecret("someone-else");
        http.clearRequests();
        auto refused = settle(group->importFile({file.toStdString(), {}, "audio/wav", "p1", {}, {}, {}}));
        QVERIFY(refused.has_value());
        QVERIFY(!refused->has_value());
        QCOMPARE(refused->error().code, nodetool::Errc::WrongServer);
        QCOMPARE(http.countRequests("POST", "/api/assets"), 0);
    }
};

QTEST_MAIN(TestAssetWrites)
#include "tst_assetwrites.moc"
