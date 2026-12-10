#include <ctime>
#include "server/TimelineHost.h"
#include "server/TimelineList/TimelineListController.h"
#include "TestHttpServer.h"
#include <QDir>
#include <QJsonArray>
#include <QDateTime>
#include <QJsonDocument>
#include <QPointer>
#include <QRegularExpression>
#include <QSignalSpy>
#include <QScopeGuard>
#include <QTemporaryDir>
#include <QTimer>
#include <QUrlQuery>
#include <QtTest>
#include <memory>
#include <sqlite3.h>
#include <filesystem>

namespace {
QByteArray answer(const QJsonValue& data) {
    return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}}).toJson(QJsonDocument::Compact);
}
}
class TestTimelineListClient : public QObject {
    Q_OBJECT
private slots:
    void defaultServer() {
        const auto saved = qgetenv("NODETOOL_SERVER_URL");
        const bool wasSet = qEnvironmentVariableIsSet("NODETOOL_SERVER_URL");
        const auto restore = qScopeGuard([saved, wasSet] {
            if (wasSet) {
                qputenv("NODETOOL_SERVER_URL", saved);
            } else {
                qunsetenv("NODETOOL_SERVER_URL");
            }
        });
        qunsetenv("NODETOOL_SERVER_URL");
        QCOMPARE(nt::server::TimelineListController().serverUrl(), QUrl("http://localhost:7777"));
        qputenv("NODETOOL_SERVER_URL", "http://127.0.0.1:17862");
        QCOMPARE(nt::server::TimelineListController().serverUrl(), QUrl("http://127.0.0.1:17862"));
    }
    void lifecycle() {
        TestHttpServer server;
        QVERIFY(server.base().port() > 0);
        QVERIFY(server.base().port() != 7777);
        QJsonObject stored;
        QJsonObject createInput;
        server.setJson([&](const QByteArray& path, const QUrl& url) {
            if (path == "/trpc/projects.list") {
                return answer(QJsonArray{QJsonObject{{"id", "personal:1"}, {"name", "Personal"}, {"isPersonal", true}}});
            }
            if (path == "/trpc/timeline.list") {
                const auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
                if (input.value("projectId") != "personal:1") {
                    return QByteArray(R"({"error":{"message":"wrong project","data":{"code":"BAD_REQUEST"}}})");
                }
                return answer(stored.isEmpty() ? QJsonArray{} : QJsonArray{stored});
            }
            return answer(stored);
        });
        server.setPost([&](const QByteArray& path, const QByteArray& body) {
            const auto input = QJsonDocument::fromJson(body).object();
            if (path == "/trpc/timeline.create") {
                createInput = input;
                stored = input;
                stored.insert("fps", 30);
                stored.insert("width", 1920);
                stored.insert("height", 1080);
                stored.insert("tracks", QJsonArray{});
                stored.insert("clips", QJsonArray{});
                stored.insert("markers", QJsonArray{});
                stored.insert("updatedAt", "2026-10-26T12:00:00Z");
            } else if (path == "/trpc/timeline.update") {
                stored.insert("name", input.value("name"));
            } else if (path == "/trpc/timeline.delete") {
                stored = {};
                return answer(QJsonObject{{"ok", true}});
            }
            return answer(stored);
        });
        nt::server::TimelineListController list(server.base(), "token", "");
        list.refresh();
        QCOMPARE(list.projectId(), QString("personal:1"));
        QVERIFY2(list.error().isEmpty(), qPrintable(list.error()));
        QCOMPARE(list.projects().size(), 1);
        const auto created = list.createTimeline();
        const auto id = created.value("id").toString();
        QVERIFY(QRegularExpression("^[0-9a-f]{32}$").match(id).hasMatch());
        QCOMPARE(created.value("name").toString(), QString("Untitled video"));
        QCOMPARE(created.value("width").toInt(), 1920);
        QCOMPARE(created.value("height").toInt(), 1080);
        QCOMPARE(created.value("fps").toInt(), 30);
        QCOMPARE(created.value("tracks").toList().size(), 0);
        QCOMPARE(createInput.keys(), QStringList({"id", "name", "projectId"}));
        QCOMPARE(list.documents().size(), 1);
        const auto writes = server.countRequests("POST", "/trpc/");
        QVERIFY(!list.renameTimeline(id, "   "));
        QVERIFY(!list.renameTimeline(id, " Untitled video "));
        QCOMPARE(server.countRequests("POST", "/trpc/"), writes);
        QVERIFY(list.renameTimeline(id, "  My timeline  "));
        QCOMPARE(list.documents().first().toMap().value("name").toString(), QString("My timeline"));
        QSignalSpy opened(&list, &nt::server::TimelineListController::openRequested);
        const auto label = server.base().toString() + "#timeline=" + id;
        QCOMPARE(list.openTimeline(id), label);
        QCOMPARE(opened.size(), 1);
        QVERIFY(list.openTimeline("missing").isEmpty());
        list.requestDelete(id);
        QCOMPARE(list.deleteTarget().value("name").toString(), QString("My timeline"));
        QCOMPARE(server.countRequests("POST", "/trpc/timeline.delete"), 0);
        list.cancelDelete();
        QVERIFY(!list.confirmDelete());
        list.requestDelete(id);
        QVERIFY(list.confirmDelete());
        QVERIFY(list.documents().isEmpty());
        QCOMPARE(server.countRequests("POST", "/trpc/timeline.delete"), 1);
    }
    void largeListIsSorted() {
        TestHttpServer server;
        QVERIFY(server.base().port() > 0);
        QJsonArray documents;
        const auto start = QDateTime::fromString("2026-01-01T00:00:00Z", Qt::ISODate);
        for (int index = 0; index < 10000; ++index) {
            documents.append(QJsonObject{{"id", QStringLiteral("%1").arg(index, 32, 16, QChar('0'))},
                {"name", QString::number(index)}, {"updatedAt", start.addSecs(index).toString(Qt::ISODateWithMs)}});
        }
        server.setJson([&](const QByteArray& path, const QUrl&) {
            return path == "/trpc/projects.list" ?
                answer(QJsonArray{QJsonObject{{"id", "personal:1"}, {"name", "Personal"}, {"isPersonal", true}}}) : answer(documents);
        });
        nt::server::TimelineListController list(server.base(), "", "");
        list.refresh();
        QVERIFY2(list.error().isEmpty(), qPrintable(list.error()));
        const auto rows = list.documents();
        QCOMPARE(rows.size(), 10000);
        for (int index = 0; index < rows.size(); ++index) {
            QCOMPARE(rows[index].toMap().value("name").toString(), QString::number(9999 - index));
        }
    }
    void dateGroupsFollowWeb() {
        const auto now = QDateTime::currentDateTime();
        const auto group = [&](int days) {
            return nt::server::TimelineListController::dateGroup(now.addDays(-days).toString(Qt::ISODateWithMs));
        };
        QCOMPARE(group(0), QString("Today"));
        QCOMPARE(group(1), QString("Yesterday"));
        QCOMPARE(group(3), QString("3 days ago"));
        QCOMPARE(group(7), QString("1 week ago"));
        QCOMPARE(nt::server::TimelineListController::dateGroup(now.addMonths(-1).toString(Qt::ISODateWithMs)), QString("1 month ago"));
        QCOMPARE(nt::server::TimelineListController::dateGroup(now.addYears(-1).toString(Qt::ISODateWithMs)), QString("1 year ago"));
    }
    void dateGroupsUseLocalDays() {
        // B80: a document saved just after local midnight is from today, even
        // where that instant is still yesterday in UTC.
        const QByteArray previous = qgetenv("TZ");
        qputenv("TZ", "Pacific/Auckland");
        tzset();
        const auto restore = qScopeGuard([&] {
            if (previous.isNull()) { qunsetenv("TZ"); } else { qputenv("TZ", previous); }
            tzset();
        });
        const auto today = QDate::currentDate();
        const auto at = [](QDate day, QTime time) {
            return QDateTime(day, time).toUTC().toString(Qt::ISODateWithMs);
        };
        QCOMPARE(nt::server::TimelineListController::dateGroup(at(today, QTime(0, 0, 30))), QString("Today"));
        QCOMPARE(nt::server::TimelineListController::dateGroup(at(today.addDays(-1), QTime(23, 59, 30))), QString("Yesterday"));
    }
    void noServerAndWrongInstance() {
        nt::server::TimelineListController absent(QUrl(), "", "");
        absent.refresh();
        QVERIFY(!absent.error().isEmpty());
        QVERIFY(absent.createTimeline().isEmpty());
        TestHttpServer server;
        server.setJson([](const QByteArray&, const QUrl&) {
            return answer(QJsonArray{QJsonObject{{"id", "personal:1"}, {"name", "Personal"}, {"isPersonal", true}}});
        });
        nt::server::TimelineListController list(server.base(), "", "expected");
        list.refresh();
        QVERIFY(list.createTimeline().isEmpty());
        QVERIFY(list.error().contains("WRONG_SERVER"));
        QCOMPARE(server.countRequests("POST", "/trpc/"), 0);
    }
    void preferredProjectSelectionAndArchivedFallback() {
        TestHttpServer server;
        QStringList listedProjects;
        server.setJson([&](const QByteArray& path, const QUrl& url) {
            if (path == "/trpc/projects.list") {
                return answer(QJsonArray{
                    QJsonObject{{"id", "personal:1"}, {"name", "Personal"}, {"isPersonal", true}},
                    QJsonObject{{"id", "p2"}, {"name", "Film"}, {"isPersonal", false}},
                });
            }
            if (path == "/trpc/projects.archived") {
                return answer(QJsonArray{
                    QJsonObject{{"id", "arch1"}, {"name", "Old Cut"}, {"isPersonal", false}},
                });
            }
            if (path == "/trpc/timeline.list") {
                const auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
                const auto pid = input.value("projectId").toString();
                listedProjects << pid;
                return answer(QJsonArray{QJsonObject{{"id", "tl-" + pid}, {"name", "Cut " + pid}, {"updatedAt", "2026-10-26T12:00:00Z"}}});
            }
            return answer(QJsonArray{});
        });

        nt::server::TimelineListController list(server.base(), "token", "");
        list.setPreferredProjectId("p2");
        list.refresh();
        QCOMPARE(list.projectId(), QString("p2"));
        QCOMPARE(listedProjects.last(), QString("p2"));

        // Browsing switches temporarily; reset returns to the preferred project.
        list.setProjectId("personal:1");
        QCOMPARE(list.projectId(), QString("personal:1"));
        list.resetProjectSelection();
        list.refresh();
        QCOMPARE(list.projectId(), QString("p2"));

        // Archived project is resolved via projects.archived and included in projects().
        list.setPreferredProjectId("arch1");
        list.resetProjectSelection();
        list.refresh();
        QCOMPARE(list.projectId(), QString("arch1"));
        QCOMPARE(list.projects().size(), 3);

        // Loose ("default") and unknown projects fall back to Personal.
        list.setPreferredProjectId("default");
        list.resetProjectSelection();
        list.refresh();
        QCOMPARE(list.projectId(), QString("personal:1"));

        list.setPreferredProjectId("unknown-project");
        list.resetProjectSelection();
        list.refresh();
        QCOMPARE(list.projectId(), QString("personal:1"));
    }
    void openTimelineRefusesUnreadableServerTimeline() {
        TestHttpServer server;
        server.setJson([&](const QByteArray& path, const QUrl& url) {
            if (path == "/trpc/projects.list") {
                return answer(QJsonArray{QJsonObject{{"id", "personal:1"}, {"name", "Personal"}, {"isPersonal", true}}});
            }
            if (path == "/trpc/timeline.list") {
                return answer(QJsonArray{
                    QJsonObject{{"id", "bad-id"}, {"name", "Broken"}, {"updatedAt", "2026-10-26T12:00:00Z"}},
                    QJsonObject{{"id", "future-color"}, {"name", "Future"}, {"updatedAt", "2026-10-26T11:00:00Z"}},
                    QJsonObject{{"id", "good-id"}, {"name", "Good"}, {"updatedAt", "2026-10-26T10:00:00Z"}},
                });
            }
            if (path == "/trpc/timeline.get") {
                const auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
                const auto id = input.value("id").toString();
                if (id == "bad-id") {
                    return QByteArray(R"({"error":{"message":"Output validation failed","data":{"code":"INTERNAL_SERVER_ERROR","httpStatus":500}}})");
                }
                if (id == "future-color") {
                    return answer(QJsonObject{{"id", "future-color"}, {"name", "Future"}, {"workingColorSpaceVersion", 2},
                                              {"fps", 30}, {"width", 1920}, {"height", 1080}, {"tracks", QJsonArray{}}, {"clips", QJsonArray{}}});
                }
                return answer(QJsonObject{{"id", "good-id"}, {"name", "Good"},
                                          {"fps", 30}, {"width", 1920}, {"height", 1080}, {"tracks", QJsonArray{}}, {"clips", QJsonArray{}}});
            }
            return answer(QJsonObject{});
        });

        nt::server::TimelineListController list(server.base(), "token", "");
        list.refresh();
        QCOMPARE(list.documents().size(), 3);
        QSignalSpy opened(&list, &nt::server::TimelineListController::openRequested);

        // A server output-validation failure must not emit openRequested or drop the list.
        QVERIFY(list.openTimeline("bad-id").isEmpty());
        QCOMPARE(opened.size(), 0);
        QVERIFY2(list.error().contains("Output validation failed"), qPrintable(list.error()));
        QCOMPARE(list.documents().size(), 3);

        // An unsupported workingColorSpaceVersion still opens so main can show its dedicated message.
        QCOMPARE(list.openTimeline("future-color"), server.base().toString() + "#timeline=future-color");
        QCOMPARE(opened.size(), 1);
        QVERIFY(list.error().isEmpty());

        // A valid timeline opens cleanly after a prior failure.
        QCOMPARE(list.openTimeline("good-id"), server.base().toString() + "#timeline=good-id");
        QCOMPARE(opened.size(), 2);
        QVERIFY(list.error().isEmpty());
        QVERIFY(list.canCreateTimeline());
        QVERIFY(list.canDeleteTimeline());
        QVERIFY(list.canCreateProject());
    }

    void localPickerPersonalArchivedCapabilitiesAndLocalUri() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const auto toFs = [](const QString& p) {
            const QByteArray u8 = p.toUtf8();
            return std::filesystem::path(
                std::u8string_view(reinterpret_cast<const char8_t*>(u8.constData()), static_cast<std::size_t>(u8.size())));
        };

        nodetool::datastore::DatastoreOptions dsOpts;
        dsOpts.dataDir = toFs(dir.path());
#ifdef NODETOOL_DATASTORE_MODULE_DIR
        {
            const std::filesystem::path builtDir(NODETOOL_DATASTORE_MODULE_DIR);
            if (std::filesystem::is_regular_file(builtDir / "documents.bin")) { dsOpts.writeModuleDir = builtDir; }
        }
#endif
        std::filesystem::path probe = toFs(QCoreApplication::applicationDirPath());
        for (int depth = 0; depth < 6 && dsOpts.writeModuleDir.empty() && !probe.empty(); ++depth) {
            for (const auto& candidate : {
                     probe / "documents" / "datastore" / "modules",
                     probe / "modules",
                     probe / "native" / "datastore" / "build" / "modules",
                     probe / "datastore" / "build" / "modules",
                 }) {
                if (std::filesystem::is_regular_file(candidate / "documents.bin")) { dsOpts.writeModuleDir = candidate; break; }
            }
            probe = probe.parent_path();
        }
        QVERIFY2(!dsOpts.writeModuleDir.empty(), "Could not locate datastore modules (documents.bin)");
        dsOpts.projectFolders = {dsOpts.dataDir};
        const auto migrated = nodetool::datastore::Datastore::migrateDatabase(dsOpts);
        QVERIFY2(migrated.has_value(), migrated ? "" : migrated.error().message.c_str());

        sqlite3* db = nullptr;
        const QString dbPath = QDir(dir.path()).filePath(QStringLiteral("nodetool.sqlite3"));
        QCOMPARE(sqlite3_open(dbPath.toUtf8().constData(), &db), SQLITE_OK);
        const auto closeDb = qScopeGuard([db] { sqlite3_close(db); });

        const char* seedSql =
            "INSERT INTO projects (id, user_id, name, kind, archived_at, created_at, updated_at) VALUES "
            "('personal:local-u', 'local-u', 'Personal', 'personal', NULL, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),"
            "('arch-local', 'local-u', 'Archived Film', '', '2026-10-02T00:00:00.000Z', '2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z');"
            "INSERT INTO timeline_sequences (id, user_id, project_id, name, fps, width, height, duration_ms, document, created_at, updated_at) VALUES "
            "('tl-personal-1', 'local-u', 'personal:local-u', 'Personal Cut', 30, 1920, 1080, 0, "
            "'{\"id\":\"tl-personal-1\",\"projectId\":\"personal:local-u\",\"name\":\"Personal Cut\",\"fps\":30,\"width\":1920,\"height\":1080,\"tracks\":[],\"clips\":[],\"markers\":[]}', "
            "'2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),"
            "('tl-arch-1', 'local-u', 'arch-local', 'Archived Cut', 30, 1920, 1080, 0, "
            "'{\"id\":\"tl-arch-1\",\"projectId\":\"arch-local\",\"name\":\"Archived Cut\",\"fps\":30,\"width\":1920,\"height\":1080,\"tracks\":[],\"clips\":[],\"markers\":[]}', "
            "'2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z');";
        char* errMsg = nullptr;
        const int rc = sqlite3_exec(db, seedSql, nullptr, nullptr, &errMsg);
        QVERIFY2(rc == SQLITE_OK, errMsg ? errMsg : "sqlite3_exec failed");
        sqlite3_free(errMsg);

        nt::server::LocalHostOptions hostOpts;
        hostOpts.owner = nodetool::app::LocalOwner::InProcess;
        hostOpts.dataDir = toFs(dir.path());
        hostOpts.userId = "local-u";
        auto opened = nt::server::TimelineHost::openLocal(std::move(hostOpts));
        QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
        auto host = std::move(opened).value();
        const auto hostCleanup = qScopeGuard([&] { (void)host->shutdown(); });

        nt::server::TimelineListController list(host);
        // Local write module exposes documents.create/remove; projects.create requires the daemon.
        QCOMPARE(list.canCreateTimeline(), host->supports("documents.create"));
        QCOMPARE(list.canDeleteTimeline(), host->supports("documents.remove"));
        QCOMPARE(list.canCreateProject(), host->supports("projects.create"));
        QVERIFY(list.canCreateTimeline());
        QVERIFY(list.canDeleteTimeline());
        QVERIFY(!list.canCreateProject());

        // AT-7: kind == "personal" is normalized and selected as default.
        list.refresh();
        QVERIFY2(list.error().isEmpty(), qPrintable(list.error()));
        QCOMPARE(list.projectId(), QStringLiteral("personal:local-u"));
        QCOMPARE(list.projects().size(), 1);
        QVERIFY(list.projects().first().toMap().value(QStringLiteral("isPersonal")).toBool());
        QCOMPARE(list.documents().size(), 1);
        QCOMPARE(list.documents().first().toMap().value(QStringLiteral("id")).toString(),
                 QStringLiteral("tl-personal-1"));

        // Local create and delete round-trip through the local datastore write module.
        const QVariantMap created = list.createTimeline();
        QVERIFY2(!created.isEmpty(), qPrintable(list.error()));
        const QString createdId = created.value(QStringLiteral("id")).toString();
        QVERIFY(!createdId.isEmpty());
        list.requestDelete(createdId);
        QCOMPARE(list.deleteTarget().value(QStringLiteral("id")).toString(), createdId);
        QVERIFY2(list.confirmDelete(), qPrintable(list.error()));
        QCOMPARE(list.documents().size(), 1);

        // AT-6: Local openTimeline emits local://timeline/<id>.
        QSignalSpy openedSpy(&list, &nt::server::TimelineListController::openRequested);
        QCOMPARE(list.openTimeline(QStringLiteral("tl-personal-1")),
                 QStringLiteral("local://timeline/tl-personal-1"));
        QCOMPARE(openedSpy.size(), 1);

        // AT-7: Archived preferred project is resolved via projects.list with {"archived":true}.
        list.setPreferredProjectId(QStringLiteral("arch-local"));
        list.resetProjectSelection();
        list.refresh();
        QVERIFY2(list.error().isEmpty(), qPrintable(list.error()));
        QCOMPARE(list.projectId(), QStringLiteral("arch-local"));
        QCOMPARE(list.documents().size(), 1);
        QCOMPARE(list.documents().first().toMap().value(QStringLiteral("id")).toString(),
                 QStringLiteral("tl-arch-1"));
    }

    // F8: Destroying TimelineListController or clearing its host mid-awaitOnUi must not UAF or crash.
    void destroyAndClearHostMidRefreshAreSafe() {
        QTcpServer silentServer;
        QVERIFY(silentServer.listen(QHostAddress::LocalHost, 0));
        const QUrl silentUrl(QStringLiteral("http://127.0.0.1:%1").arg(silentServer.serverPort()));

        // Case 1: destroy controller while refresh() is suspended in awaitOnUi().
        {
            auto list = std::make_unique<nt::server::TimelineListController>(silentUrl, "token", "");
            QPointer<nt::server::TimelineListController> guard(list.get());
            QTimer::singleShot(25, [&list] { list.reset(); });
            list->refresh();
            QVERIFY(guard.isNull());
        }

        // Case 2: setHost(nullptr) while refresh() is suspended in awaitOnUi().
        {
            nt::server::TimelineListController list(silentUrl, "token", "");
            QTimer::singleShot(25, [&list] { list.setHost(nullptr); });
            list.refresh();
            QVERIFY(!list.busy());
            QVERIFY(!list.host());
        }
    }
};
QTEST_GUILESS_MAIN(TestTimelineListClient)
#include "tst_timelinelistclient.moc"
