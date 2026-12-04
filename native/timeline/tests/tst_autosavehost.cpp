// AutosaveController saves through Host Documents on the fake backend: the
// lost-reply recovery walkthrough of the native Host design, section 7.4.

#include <QElapsedTimer>
#include <QJsonArray>
#include <QJsonDocument>
#include <QMessageAuthenticationCode>
#include <QProcess>
#include <QScopeGuard>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTemporaryDir>
#include <QThread>
#include <QUndoStack>
#include <QtTest>

// Included after <QtTest> (<QObject>) to verify N-4: DocumentServer::publish has no Qt `emit` macro collision.
#include <nodetool/core/detail/thread_role.h>
#include <nodetool/documents/fake.h>

#include "server/AutosaveController.h"
#include "server/ServerSource.h"

#include <sqlite3.h>

#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#ifndef _WIN32
#include <sys/stat.h>
#endif

using namespace nt::server;
namespace host = nodetool;
namespace docs = nodetool::documents;

namespace {

class Bump : public QUndoCommand {
public:
    explicit Bump(int* value) : m_value(value) {}
    void redo() override { ++*m_value; }
    void undo() override { --*m_value; }

private:
    int* m_value;
};

QJsonObject rawDoc(int value) {
    return QJsonObject{{QStringLiteral("id"), QStringLiteral("seq")},
                       {QStringLiteral("projectId"), QStringLiteral("p")},
                       {QStringLiteral("name"), QStringLiteral("n")},
                       {QStringLiteral("fps"), 30},
                       {QStringLiteral("width"), 1920},
                       {QStringLiteral("height"), 1080},
                       {QStringLiteral("updatedAt"), QStringLiteral("r0")},
                       {QStringLiteral("tracks"), QJsonArray{}},
                       {QStringLiteral("clips"), QJsonArray{QJsonObject{{QStringLiteral("id"), QStringLiteral("a")},
                                                                        {QStringLiteral("startMs"), value}}}}};
}

int storedStart(const std::string& body) {
    const auto saved = QJsonDocument::fromJson(QByteArray::fromStdString(body)).object();
    return saved.value(u"document").toObject().value(u"clips").toArray().at(0).toObject().value(u"startMs").toInt(-1);
}

// Thread-safe post onto the test thread, timing each callback on it.
class TimedReceiver final : public host::Receiver {
public:
    void post(std::function<void()> fn) override {
        QMetaObject::invokeMethod(qApp, [this, fn = std::move(fn)] {  // the test keeps this receiver alive past its loop
            QElapsedTimer clock;
            clock.start();
            fn();
            samples.push_back(clock.nsecsElapsed());
        }, Qt::QueuedConnection);
    }
    std::vector<qint64> samples;
};

std::string queryTimelineDocument(const std::filesystem::path& dbPath, const std::string& timelineId) {
    sqlite3* raw = nullptr;
    const auto u8 = dbPath.u8string();
    const std::string utf8(reinterpret_cast<const char*>(u8.data()), u8.size());
    if (sqlite3_open_v2(utf8.c_str(), &raw, SQLITE_OPEN_READONLY, nullptr) != SQLITE_OK) return {};
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db.get(), "SELECT document FROM timeline_sequences WHERE id = ?", -1, &stmt, nullptr) != SQLITE_OK) {
        return {};
    }
    const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
    sqlite3_bind_text(stmt, 1, timelineId.c_str(), static_cast<int>(timelineId.size()), SQLITE_TRANSIENT);
    if (sqlite3_step(stmt) != SQLITE_ROW) return {};
    const auto* text = sqlite3_column_text(stmt, 0);
    if (!text) return {};
    return {reinterpret_cast<const char*>(text), static_cast<std::size_t>(sqlite3_column_bytes(stmt, 0))};
}

bool updateTimelineRowInDb(const std::filesystem::path& dbPath, const std::string& timelineId,
                           const std::string& docJson, const std::string& updatedAt) {
    sqlite3* raw = nullptr;
    const auto u8 = dbPath.u8string();
    const std::string utf8(reinterpret_cast<const char*>(u8.data()), u8.size());
    if (sqlite3_open_v2(utf8.c_str(), &raw, SQLITE_OPEN_READWRITE, nullptr) != SQLITE_OK) return false;
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db.get(),
                           "UPDATE timeline_sequences SET document = ?, updated_at = ? WHERE id = ?",
                           -1, &stmt, nullptr) != SQLITE_OK) {
        return false;
    }
    const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
    sqlite3_bind_text(stmt, 1, docJson.c_str(), static_cast<int>(docJson.size()), SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, updatedAt.c_str(), static_cast<int>(updatedAt.size()), SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 3, timelineId.c_str(), static_cast<int>(timelineId.size()), SQLITE_TRANSIENT);
    return sqlite3_step(stmt) == SQLITE_DONE;
}

// Loopback HTTP/1.1 keep-alive server on a dedicated QThread implementing /ready HMAC proof
// and POST /trpc/timeline.update (persisting to SQLite as a real same-folder server does).
// Thread-safe: m_mutex guards request counters.
class SameFolderLoopbackServer final : public QObject {
    Q_OBJECT
public:
    SameFolderLoopbackServer(QString secret, std::filesystem::path dbPath)
        : m_secret(std::move(secret)), m_dbPath(std::move(dbPath)) {}
    SameFolderLoopbackServer(const SameFolderLoopbackServer&) = delete;
    SameFolderLoopbackServer& operator=(const SameFolderLoopbackServer&) = delete;
    SameFolderLoopbackServer(SameFolderLoopbackServer&&) = delete;
    SameFolderLoopbackServer& operator=(SameFolderLoopbackServer&&) = delete;

    bool start() {
        m_thread = std::make_unique<QThread>();
        moveToThread(m_thread.get());
        bool ok = false;
        QObject::connect(m_thread.get(), &QThread::started, this, [this, &ok] {
            m_server = std::make_unique<QTcpServer>();
            QObject::connect(m_server.get(), &QTcpServer::newConnection, this, [this] {
                while (auto* socket = m_server->nextPendingConnection()) {
                    QObject::connect(socket, &QTcpSocket::readyRead, this, [this, socket] { handleSocket(socket); });
                    QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
                }
            });
            ok = m_server->listen(QHostAddress::LocalHost, 0);
            if (ok) m_port = m_server->serverPort();
            {
                std::lock_guard lock(m_startMutex);
                m_started = true;
            }
            m_startCv.notify_one();
        });
        m_thread->start();
        std::unique_lock lock(m_startMutex);
        m_startCv.wait(lock, [this] { return m_started; });
        return ok;
    }

    void stop() {
        if (!m_thread) return;
        QMetaObject::invokeMethod(
            this,
            [this] {
                if (m_server) {
                    m_server->close();
                    m_server.reset();
                }
                m_thread->quit();
            },
            Qt::QueuedConnection);
        m_thread->wait(5000);
        m_thread.reset();
    }

    ~SameFolderLoopbackServer() override { stop(); }

    quint16 port() const noexcept { return m_port; }
    QUrl baseUrl() const { return QUrl(QStringLiteral("http://127.0.0.1:%1").arg(m_port)); }
    int timelineUpdates() const { return m_updates.load(std::memory_order_acquire); }

private:
    void handleSocket(QTcpSocket* socket) {
        QByteArray buf = socket->property("buf").toByteArray() + socket->readAll();
        for (;;) {
            const qsizetype hdrEnd = buf.indexOf("\r\n\r\n");
            if (hdrEnd < 0) break;
            const QList<QByteArray> lines = buf.left(hdrEnd).split('\n');
            if (lines.isEmpty()) break;
            const QList<QByteArray> reqLine = lines.first().trimmed().split(' ');
            if (reqLine.size() < 2) break;
            const QByteArray method = reqLine[0];
            const QByteArray target = reqLine[1];
            qsizetype contentLength = 0;
            QByteArray nonce;
            for (qsizetype i = 1; i < lines.size(); ++i) {
                const QByteArray line = lines[i].trimmed();
                const qsizetype colon = line.indexOf(':');
                if (colon <= 0) continue;
                const QByteArray name = line.left(colon).trimmed().toLower();
                const QByteArray val = line.mid(colon + 1).trimmed();
                if (name == "content-length") contentLength = val.toLongLong();
                else if (name == "x-nodetool-instance-nonce") nonce = val;
            }
            if (buf.size() < hdrEnd + 4 + contentLength) break;
            const QByteArray body = buf.mid(hdrEnd + 4, contentLength);
            buf.remove(0, hdrEnd + 4 + contentLength);
            respond(socket, method, target, nonce, body);
        }
        socket->setProperty("buf", buf);
    }

    void respond(QTcpSocket* socket, const QByteArray& method, const QByteArray& target,
                 const QByteArray& nonce, const QByteArray& body) {
        if (target == "/ready") {
            QByteArray extra;
            if (!nonce.isEmpty()) {
                const QByteArray proof = QMessageAuthenticationCode::hash(
                                             nonce, m_secret.toUtf8(), QCryptographicHash::Sha256)
                                             .toHex();
                extra = "x-nodetool-instance-proof: " + proof + "\r\n";
            }
            const QByteArray payload = R"({"ready":true})";
            socket->write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n" + extra +
                          "Content-Length: " + QByteArray::number(payload.size()) +
                          "\r\nConnection: keep-alive\r\n\r\n" + payload);
            socket->flush();
            return;
        }
        if (method == "POST" && target.startsWith("/trpc/timeline.update")) {
            const int seq = m_updates.fetch_add(1, std::memory_order_acq_rel) + 1;
            const QJsonObject input = QJsonDocument::fromJson(body).object();
            const QString id = input.value(u"id").toString();
            const QString nextUpdatedAt = QStringLiteral("2026-12-04T00:00:%1.000Z").arg(seq, 2, 10, QLatin1Char('0'));
            const QByteArray docBytes = QJsonDocument(input.value(u"document").toObject()).toJson(QJsonDocument::Compact);
            updateTimelineRowInDb(m_dbPath, id.toStdString(), docBytes.toStdString(), nextUpdatedAt.toStdString());
            const QJsonObject data{{QStringLiteral("id"), id}, {QStringLiteral("updatedAt"), nextUpdatedAt}};
            const QByteArray payload = QJsonDocument(QJsonObject{{QStringLiteral("result"), QJsonObject{{QStringLiteral("data"), data}}}})
                                           .toJson(QJsonDocument::Compact);
            socket->write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " +
                          QByteArray::number(payload.size()) + "\r\nConnection: keep-alive\r\n\r\n" + payload);
            socket->flush();
            return;
        }
        const QByteArray payload = R"({"error":{"message":"not found","data":{"code":"NOT_FOUND","httpStatus":404}}})";
        socket->write("HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: " +
                      QByteArray::number(payload.size()) + "\r\nConnection: keep-alive\r\n\r\n" + payload);
        socket->flush();
    }

    QString m_secret;
    std::filesystem::path m_dbPath;
    std::unique_ptr<QThread> m_thread;
    std::unique_ptr<QTcpServer> m_server;
    quint16 m_port = 0;
    std::mutex m_startMutex;
    std::condition_variable m_startCv;
    bool m_started = false;
    std::atomic<int> m_updates{0};
};

}  // namespace

class TestAutosaveHost : public QObject {
    Q_OBJECT

    QTemporaryDir m_dir;
    std::shared_ptr<docs::fake::DocumentServer> m_rows;
    std::shared_ptr<docs::Documents> m_documents;
    std::unique_ptr<QUndoStack> m_undo;
    int m_value = 0;
    std::unique_ptr<AutosaveController> m_save;

    int writes() const { return static_cast<int>(m_rows->writes(docs::DocumentKind::Timeline, "seq")); }
    void edit() { m_undo->push(std::make_unique<Bump>(&m_value).release()); }  // owned by the undo stack

private slots:
    void init() {
        m_rows = std::make_shared<docs::fake::DocumentServer>();
        m_rows->put(docs::DocumentKind::Timeline, "seq", "{}", "p");
        docs::DocumentGrants grants;
        grants.readDocuments = grants.writeDocuments = {docs::DocumentKind::Timeline};
        m_documents = docs::fake::make({std::make_shared<host::Lane>(2), "test", m_rows}, grants);
        m_undo = std::make_unique<QUndoStack>();
        m_value = 0;
        SaveTarget target{QUrl(QStringLiteral("http://127.0.0.1:1")), {}, QStringLiteral("seq"), m_dir.path(), {}, m_documents};
        m_save = std::make_unique<AutosaveController>(AssetCacheRoot(m_dir.path()), target, m_undo.get(),
                                                      [this] { return rootFromJson(rawDoc(m_value)); }, QStringLiteral("r0"));
        m_save->setQuitFallbackDirs({m_dir.filePath(QStringLiteral("fallback"))});
        m_save->setExternalSync(false);
        m_save->setAutosave(false);
        m_save->setRetryBaseMs(60000);
    }
    void cleanup() {
        QTRY_COMPARE_WITH_TIMEOUT(AutosaveController::liveFetchWorkers(), 0, 5000);
        m_save.reset();
        m_undo.reset();
        (void)m_documents->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
        m_documents.reset();
    }

    // Walkthrough steps 1 to 5, no other writer: B survives and A is written once.
    void lostReplyThenEditKeepsB() {
        edit();
        m_rows->loseNextReply(host::Errc::Timeout);
        QVERIFY(!m_save->saveNow().ok);
        const QString pending = m_save->pendingMutationId();
        QCOMPARE(pending.size(), 32);
        QCOMPARE(writes(), 1);
        QCOMPARE(m_save->baseUpdatedAt(), QStringLiteral("r0"));
        edit();
        const auto saved = m_save->saveNow();
        QVERIFY2(saved.ok, qPrintable(saved.error));
        QCOMPARE(writes(), 2);
        QCOMPARE(storedStart(m_rows->body(docs::DocumentKind::Timeline, "seq")), 2);
        QCOMPARE(m_save->baseUpdatedAt(), QStringLiteral("r2"));
        QVERIFY(m_save->pendingMutationId().isEmpty());
        QVERIFY(!m_save->dirty());
        QVERIFY(!m_save->conflict());
    }

    // Another writer after A: the repeat returns R1, B on R1 conflicts and never overwrites R2.
    void lostReplyThenConcurrentWriterConflicts() {
        edit();
        m_rows->loseNextReply(host::Errc::Offline);
        QVERIFY(!m_save->saveNow().ok);
        m_rows->writeConcurrently(docs::DocumentKind::Timeline, "seq", "{\"other\":true}");
        edit();
        const auto saved = m_save->saveNow();
        QVERIFY(!saved.ok);
        QVERIFY(saved.conflict);
        QVERIFY(m_save->conflict());
        QCOMPARE(m_rows->body(docs::DocumentKind::Timeline, "seq"), std::string("{\"other\":true}"));
        QCOMPARE(writes(), 1);
        QVERIFY(m_save->pendingMutationId().isEmpty());
    }

    // A lost reply, then an undo back to the acknowledged root: quitting must
    // still settle the pending save, or the server keeps the undone edit (F11).
    void quitSettlesAPendingSaveAfterUndo() {
        edit();
        m_rows->loseNextReply(host::Errc::Timeout);
        QVERIFY(!m_save->saveNow().ok);
        QCOMPARE(storedStart(m_rows->body(docs::DocumentKind::Timeline, "seq")), 1);
        m_undo->undo();
        QVERIFY(!m_save->dirty());
        QVERIFY(m_save->flushBeforeQuit(2000));
        QCOMPARE(storedStart(m_rows->body(docs::DocumentKind::Timeline, "seq")), 0);
        QVERIFY(m_save->pendingMutationId().isEmpty());
    }

    void concurrentWriterConflicts() {
        m_rows->writeConcurrently(docs::DocumentKind::Timeline, "seq", "{\"other\":true}");
        edit();
        const auto saved = m_save->saveNow();
        QVERIFY(saved.conflict);
        QCOMPARE(m_rows->body(docs::DocumentKind::Timeline, "seq"), std::string("{\"other\":true}"));
        QCOMPARE(writes(), 0);
    }

    void outcomeUnknownKeepsThePendingSave_data() {
        QTest::addColumn<int>("code");
        QTest::addColumn<bool>("kept");
        QTest::newRow("timeout") << int(host::Errc::Timeout) << true;
        QTest::newRow("offline") << int(host::Errc::Offline) << true;
        QTest::newRow("cancelled") << int(host::Errc::Cancelled) << true;
        QTest::newRow("server-error") << int(host::Errc::Internal) << true;
        QTest::newRow("busy") << int(host::Errc::Busy) << true;
        QTest::newRow("invalid") << int(host::Errc::Invalid) << false;
    }
    void outcomeUnknownKeepsThePendingSave() {
        QFETCH(int, code);
        QFETCH(bool, kept);
        edit();
        m_rows->failNext(static_cast<host::Errc>(code));
        QVERIFY(!m_save->saveNow().ok);
        const QString pending = m_save->pendingMutationId();
        QCOMPARE(!pending.isEmpty(), kept);
        if (!kept) return;
        m_rows->failNext(static_cast<host::Errc>(code));
        QVERIFY(!m_save->saveNow().ok);
        QCOMPARE(m_save->pendingMutationId(), pending);
        QVERIFY(m_save->saveNow().ok);
        QCOMPARE(writes(), 1);
        QVERIFY(m_save->pendingMutationId().isEmpty());
    }

    void noSaveRunsOnTheUiThread() {
        edit();
        m_rows->loseNextReply(host::Errc::Timeout);
        QVERIFY(!m_save->saveNow().ok);
        edit();
        QVERIFY(m_save->saveNow().ok);
        const auto roles = m_rows->saveRoles();
        QCOMPARE(roles.size(), std::size_t(3));
        for (const auto role : roles) QVERIFY(role == host::ThreadRole::HostLane);
    }

    // T6: Host work on the UI thread per event: submission and the delivered callback.
    void t6UiThreadHostWork() {
        auto receiver = std::make_shared<TimedReceiver>();
        const QByteArray body = QJsonDocument(rawDoc(0)).toJson(QJsonDocument::Compact).repeated(20000);
        auto shared = std::make_shared<const QByteArray>(body);
        const auto view = std::as_bytes(std::span(shared->constData(), static_cast<std::size_t>(shared->size())));
        std::vector<qint64> submits;
        int wrongThread = 0;
        QString base = QStringLiteral("r0");
        for (int i = 0; i < 200; ++i) {
            QElapsedTimer clock;
            clock.start();
            const auto id = QUuid::createUuid().toString(QUuid::Id128).toStdString();
            auto op = m_documents->save({docs::DocumentKind::Timeline, "seq", id, {base.toStdString(), 0},
                                         host::Bytes::adopt(shared, view), {}});
            bool done = false;
            auto task = std::move(op).then(receiver, [&done, &base, &wrongThread](host::Result<docs::SaveResult> r) {
                if (!r && r.error().code == host::Errc::WrongThread) ++wrongThread;
                if (r) base = QString::fromStdString(r.value().revision.updatedAt);
                done = true;
            });
            submits.push_back(clock.nsecsElapsed());
            QTRY_VERIFY(done);
        }
        QCOMPARE(wrongThread, 0);
#ifdef NT_AUTOSAVE_BENCH
        std::sort(submits.begin(), submits.end());
        auto& callbacks = receiver->samples;
        std::sort(callbacks.begin(), callbacks.end());
        const auto ms = [](const std::vector<qint64>& v, std::size_t percent) {
            return double(v[std::min(v.size() - 1, v.size() * percent / 100)]) / 1e6;
        };
        std::printf("T6 body_bytes=%lld submit_ms p50=%.4f p99=%.4f max=%.4f callback_ms p50=%.4f p99=%.4f max=%.4f\n",
                    static_cast<long long>(body.size()), ms(submits, 50), ms(submits, 99), ms(submits, 100),
                    ms(callbacks, 50), ms(callbacks, 99), ms(callbacks, 100));
        QVERIFY2(ms(submits, 99) <= 0.2 && ms(callbacks, 99) <= 0.2, "T6: at most 0.2 ms of Host work per UI event");
#endif
    }

    // E-18: Opening a verified same-folder loopback server target through serverSaveTarget()
    // uses the server while running and fails over to local SQLite via T19 when the server stops.
    void sameFolderServerStopFailsOverToLocalSqlite() {
        QTemporaryDir temp;
        QVERIFY(temp.isValid());
        const QString dataDir = temp.filePath(QStringLiteral("data"));
        const QString dbPath = dataDir + QStringLiteral("/nodetool.sqlite3");
        const QString projectDir = dataDir + QStringLiteral("/projects/demo");
        const QString cacheDir = temp.filePath(QStringLiteral("cache"));
        QVERIFY(QDir().mkpath(dataDir));

        // Seed a migrated SQLite database with one timeline row.
        QProcess fixture;
        fixture.start(QStringLiteral(NODETOOL_NODE_EXECUTABLE),
                      {QStringLiteral(NODETOOL_WRITE_FIXTURE_SCRIPT), dbPath, projectDir, QStringLiteral("1")});
        QVERIFY2(fixture.waitForFinished(30000), qPrintable(fixture.errorString()));
        QCOMPARE(fixture.exitCode(), 0);
        const QJsonObject seeded = QJsonDocument::fromJson(fixture.readAllStandardOutput()).object();
        const QString timelineId = seeded.value(u"timelineId").toString();
        const QString projectId = seeded.value(u"projectId").toString();
        const QString initialUpdatedAt = seeded.value(u"updatedAt").toString();
        QVERIFY(!timelineId.isEmpty());
        QVERIFY(!initialUpdatedAt.isEmpty());

        const QString secret = QStringLiteral("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
        const std::filesystem::path canonicalDb = std::filesystem::canonical(dbPath.toStdString());
        SameFolderLoopbackServer localServer(secret, canonicalDb);
        QVERIFY(localServer.start());

        const std::filesystem::path instancePath = std::filesystem::path(dataDir.toStdString()) / "server.instance.json";
        const QJsonObject instanceJson{
            {QStringLiteral("secret"), secret},
            {QStringLiteral("port"), static_cast<int>(localServer.port())},
            {QStringLiteral("baseUrl"), localServer.baseUrl().toString()},
            {QStringLiteral("dbPath"), QString::fromStdString(canonicalDb.string())},
        };
        {
            std::ofstream out(instancePath, std::ios::binary);
            const QByteArray bytes = QJsonDocument(instanceJson).toJson(QJsonDocument::Compact);
            out.write(bytes.constData(), bytes.size());
        }
#ifndef _WIN32
        QCOMPARE(::chmod(instancePath.c_str(), 0600), 0);
#endif

        const QByteArray prevDbPath = qgetenv("DB_PATH");
        const auto restoreEnv = qScopeGuard([&] {
            clearActiveServerTarget();
            if (prevDbPath.isEmpty()) qunsetenv("DB_PATH");
            else qputenv("DB_PATH", prevDbPath);
        });
        qputenv("DB_PATH", dbPath.toUtf8());

        // Editor entry point: setActiveServerTarget + serverSaveTarget.
        setActiveServerTarget(localServer.baseUrl(), timelineId, {}, cacheDir);
        auto target = serverSaveTarget();
        QVERIFY(target.has_value());
        QVERIFY(!target->documents);

        QUndoStack undo;
        int clipStart = 0;
        auto makeDoc = [&] {
            return rootFromJson(QJsonObject{
                {QStringLiteral("id"), timelineId},
                {QStringLiteral("projectId"), projectId},
                {QStringLiteral("name"), QStringLiteral("n")},
                {QStringLiteral("fps"), 30},
                {QStringLiteral("width"), 1920},
                {QStringLiteral("height"), 1080},
                {QStringLiteral("updatedAt"), initialUpdatedAt},
                {QStringLiteral("tracks"), QJsonArray{}},
                {QStringLiteral("clips"), QJsonArray{}},
                {QStringLiteral("markers"),
                 QJsonArray{QJsonObject{{QStringLiteral("id"), QStringLiteral("m1")},
                                        {QStringLiteral("timeMs"), clipStart},
                                        {QStringLiteral("label"), QStringLiteral("edit-%1").arg(clipStart)}}}},
            });
        };
        AutosaveController controller(AssetCacheRoot(cacheDir), *target, &undo, makeDoc, initialUpdatedAt);
        controller.setQuitFallbackDirs({temp.filePath(QStringLiteral("fallback"))});
        controller.setExternalSync(false);
        controller.setAutosave(false);
        controller.setRetryBaseMs(60000);

        // Save 1: routes to the running same-folder local server.
        undo.push(std::make_unique<Bump>(&clipStart).release());
        const auto firstSave = controller.saveNow();
        QVERIFY2(firstSave.ok, qPrintable(firstSave.error));
        QCOMPARE(localServer.timelineUpdates(), 1);

        // Stop the same-folder local server: next save must fail over to local SQLite via T19.
        localServer.stop();
        std::error_code ec;
        std::filesystem::remove(instancePath, ec);

        undo.push(std::make_unique<Bump>(&clipStart).release());
        const auto failoverSave = controller.saveNow();
        QVERIFY2(failoverSave.ok, qPrintable(failoverSave.error));
        QCOMPARE(localServer.timelineUpdates(), 1);
        const std::string stored = queryTimelineDocument(canonicalDb, timelineId.toStdString());
        QVERIFY2(stored.find("edit-2") != std::string::npos, stored.c_str());
    }
};

int main(int argc, char** argv) {
    QCoreApplication app(argc, argv);
    host::setThreadRole(host::ThreadRole::Ui);
    TestAutosaveHost test;
#ifdef NT_AUTOSAVE_BENCH
    if (argc == 1) {
        QStringList args{QString::fromLocal8Bit(argv[0]), QStringLiteral("t6UiThreadHostWork")};
        return QTest::qExec(&test, args);
    }
#endif
    return QTest::qExec(&test, argc, argv);
}

#include "tst_autosavehost.moc"
