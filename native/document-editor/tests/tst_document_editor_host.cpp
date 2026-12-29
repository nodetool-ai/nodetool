#include "host/DocumentEditorHost.h"

#include "model/DocumentController.h"
#include "runtime/ChatSession.h"

#include <nodetool/datastore/datastore.h>
#include <nodetool/documents/documents.h>

#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
#include "host/DocumentBackend.h"

#include <nodetool/daemon/client.h>
#include <nodetool/daemon/text_documents.h>
#include <nodetool/daemon/document_versions.h>
#include <nodetool/qt/receiver.h>
#endif

#include <sqlite3.h>

#include <QFile>
#include <QHostAddress>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSignalSpy>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTemporaryDir>
#include <QUrl>
#include <QUrlQuery>
#include <QWebSocket>
#include <QWebSocketServer>
#include <QtTest>

#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

using namespace nt::document_editor;
using namespace nt::document_editor::host;

namespace {

constexpr auto kAssetId = "11111111111111111111111111111111";
constexpr auto kThreadId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
constexpr auto kDocId = "22222222222222222222222222222222";

std::string readFileBytes(const std::filesystem::path &path) {
    std::ifstream in(path, std::ios::binary);
    return {std::istreambuf_iterator<char>(in), {}};
}

nodetool::Bytes toBytes(const QByteArray &data) {
    std::vector<std::byte> out(static_cast<std::size_t>(data.size()));
    if (!out.empty()) {
        std::memcpy(out.data(), data.constData(), out.size());
    }
    return nodetool::Bytes(std::move(out));
}

QByteArray fromBytes(const nodetool::Bytes &bytes) {
    const auto view = bytes.view();
    if (view.empty()) {
        return {};
    }
    return QByteArray(
        reinterpret_cast<const char *>(view.data()),  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
        static_cast<qsizetype>(view.size()));
}

#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)

constexpr auto kMarkdownAssetId = "33333333333333333333333333333333";
constexpr auto kProjectId = "44444444444444444444444444444444";
constexpr auto kWorkspaceId = "55555555555555555555555555555555";
constexpr auto kScriptId = "66666666666666666666666666666666";
constexpr auto kTimelineId = "77777777777777777777777777777777";

// Runs one statement with text parameters. Test thread only.
bool execSql(sqlite3 *db, const char *sql, const std::vector<QByteArray> &values) {
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db, sql, -1, &stmt, nullptr) != SQLITE_OK) {
        return false;
    }
    int index = 0;
    for (const QByteArray &value : values) {
        sqlite3_bind_text(stmt, ++index, value.constData(), static_cast<int>(value.size()), SQLITE_TRANSIENT);
    }
    const bool ok = sqlite3_step(stmt) == SQLITE_DONE;
    sqlite3_finalize(stmt);
    return ok;
}

// The rows of a query on a read-only connection, each column as text. Test thread only.
QList<QStringList> queryRows(const std::filesystem::path &database, const char *sql) {
    QList<QStringList> out;
    sqlite3 *db = nullptr;
    if (sqlite3_open_v2(database.string().c_str(), &db, SQLITE_OPEN_READONLY, nullptr) != SQLITE_OK) {
        sqlite3_close(db);
        return out;
    }
    sqlite3_busy_timeout(db, 5000);
    sqlite3_stmt *stmt = nullptr;
    if (sqlite3_prepare_v2(db, sql, -1, &stmt, nullptr) == SQLITE_OK) {
        while (sqlite3_step(stmt) == SQLITE_ROW) {
            QStringList row;
            for (int column = 0; column < sqlite3_column_count(stmt); ++column) {
                const auto *text = reinterpret_cast<const char *>(  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 text
                    sqlite3_column_text(stmt, column));
                row.append(text ? QString::fromUtf8(text) : QString());
            }
            out.append(row);
        }
    }
    sqlite3_finalize(stmt);
    sqlite3_close(db);
    return out;
}

QStringList blockIdsOf(const DocumentController &controller) {
    QStringList ids;
    for (const auto &entry : controller.blocks()->entries()) {
        ids.append(entry.id);
    }
    return ids;
}

bool flushNow(DocumentController &controller, QString *error) {
    bool done = false;
    bool ok = false;
    controller.flushAsync([&](bool flushed, const QString &message) {
        ok = flushed;
        *error = message;
        done = true;
    });
    if (!QTest::qWaitFor([&] { return done; }, 20000)) {
        *error = QStringLiteral("the flush did not settle");
        return false;
    }
    return ok;
}

// Stops the daemon of one database, on every way out of a test. Test thread only.
class DaemonStopper {
public:
    explicit DaemonStopper(std::filesystem::path database) : m_database(std::move(database)) {}
    ~DaemonStopper() {
        try {
            (void)stop();
        } catch (...) {  // NOLINT(bugprone-empty-catch): a destructor of a test guard reports nothing
        }
    }
    DaemonStopper(const DaemonStopper &) = delete;
    DaemonStopper &operator=(const DaemonStopper &) = delete;

    // True when no daemon serves the database any more.
    bool stop() {
        for (int attempt = 0; attempt < 300; ++attempt) {
            nodetool::daemon::ConnectOptions probe;
            probe.database = m_database;
            probe.userId = "1";
            probe.startOnDemand = false;
            auto connected = nodetool::daemon::Client::connect(std::move(probe));
            if (!connected) {
                return true;
            }
            (void)connected.value()->call("daemon.stop").wait();
            (void)connected.value()->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
            QTest::qWait(100);
        }
        return false;
    }

private:
    std::filesystem::path m_database;
};

#endif  // NODETOOL_DOCUMENT_EDITOR_DAEMON

// Loopback HTTP server implementing tRPC scripts/assets/versions endpoints
// and `/api/assets/<id>` media download for remote ServerSession tests.
// Thread affinity: UI thread only (QtTest event loop).
class LoopbackDocumentServer : public QObject {
    Q_OBJECT

public:
    explicit LoopbackDocumentServer(QObject *parent = nullptr) : QObject(parent) {
        connect(&m_server, &QTcpServer::newConnection, this, &LoopbackDocumentServer::acceptClient);
    }

    bool listen() {
        return m_server.listen(QHostAddress::LocalHost, 0);
    }

    std::string baseUrl() const {
        return QStringLiteral("http://127.0.0.1:%1").arg(m_server.serverPort()).toStdString();
    }

    QString docId = QString::fromLatin1(kDocId);
    QString docName = QStringLiteral("RemoteSpec.md");
    QString docMarkdown = QStringLiteral("# Remote Title\n\nFirst paragraph.\n\nSecond paragraph.");
    QString docUpdatedAt = QStringLiteral("2026-12-01T00:00:00.000Z");
    int updateCount = 0;
    QString lastMutationId;
    QString lastBaseUpdatedAt;
    QByteArray assetPngBytes = QByteArrayLiteral("\x89PNG\r\n\x1a\nfake-png-payload-12345");

private:
    void acceptClient() {
        while (auto *socket = m_server.nextPendingConnection()) {
            auto buffer = std::make_shared<QByteArray>();
            connect(socket, &QTcpSocket::readyRead, socket, [this, socket, buffer]() {
                buffer->append(socket->readAll());
                const qsizetype headerEnd = buffer->indexOf("\r\n\r\n");
                if (headerEnd < 0) {
                    return;
                }
                const QByteArray headerBlock = buffer->left(headerEnd);
                const QList<QByteArray> lines = headerBlock.split('\n');
                if (lines.isEmpty()) {
                    return;
                }
                qsizetype contentLength = 0;
                for (qsizetype i = 1; i < lines.size(); ++i) {
                    const QByteArray line = lines[i].trimmed();
                    if (line.toLower().startsWith("content-length:")) {
                        contentLength = line.mid(15).trimmed().toLongLong();
                    }
                }
                const qsizetype totalNeeded = headerEnd + 4 + contentLength;
                if (buffer->size() < totalNeeded) {
                    return;
                }
                const QByteArray requestLine = lines[0].trimmed();
                const QList<QByteArray> parts = requestLine.split(' ');
                const QByteArray method = parts.size() >= 1 ? parts[0] : QByteArray();
                const QByteArray target = parts.size() >= 2 ? parts[1] : QByteArray();
                const QByteArray body = buffer->mid(headerEnd + 4, contentLength);
                buffer->remove(0, totalNeeded);
                handleHttp(socket, method, target, body);
            });
            connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
        }
    }

    void writeJson(QTcpSocket *socket, int status, const QByteArray &statusText, const QJsonObject &obj) {
        const QByteArray payload = QJsonDocument(obj).toJson(QJsonDocument::Compact);
        const QByteArray response =
            "HTTP/1.1 " + QByteArray::number(status) + " " + statusText + "\r\n"
            "Content-Type: application/json\r\n"
            "Content-Length: " + QByteArray::number(payload.size()) + "\r\n"
            "Connection: close\r\n\r\n" + payload;
        socket->write(response);
        socket->flush();
        socket->disconnectFromHost();
    }

    QJsonObject currentScriptRow() const {
        QJsonObject setup;
        setup.insert(QStringLiteral("stage"), QStringLiteral("done"));
        setup.insert(QStringLiteral("markdown"), docMarkdown);
        QJsonObject docObj;
        docObj.insert(QStringLiteral("cast"), QJsonArray{});
        docObj.insert(QStringLiteral("sections"), QJsonArray{});
        docObj.insert(QStringLiteral("setup"), setup);
        return QJsonObject{
            {QStringLiteral("id"), docId},
            {QStringLiteral("projectId"), QStringLiteral("default")},
            {QStringLiteral("name"), docName},
            {QStringLiteral("document"), docObj},
            {QStringLiteral("createdAt"), QStringLiteral("2026-12-01T00:00:00.000Z")},
            {QStringLiteral("updatedAt"), docUpdatedAt},
            {QStringLiteral("schemaVersion"), 1},
        };
    }

    void handleHttp(
        QTcpSocket *socket,
        const QByteArray &method,
        const QByteArray &target,
        const QByteArray &body) {
        const QUrl url(QStringLiteral("http://127.0.0.1") + QString::fromUtf8(target));
        const QString path = url.path();

        if (method == "GET" && path == QStringLiteral("/trpc/scripts.get")) {
            writeJson(
                socket, 200, "OK",
                QJsonObject{{QStringLiteral("result"), QJsonObject{{QStringLiteral("data"), currentScriptRow()}}}});
            return;
        }

        if (method == "POST" && path == QStringLiteral("/trpc/scripts.update")) {
            const QJsonObject req = QJsonDocument::fromJson(body).object();
            lastMutationId = req.value(QStringLiteral("mutationId")).toString();
            lastBaseUpdatedAt = req.value(QStringLiteral("baseUpdatedAt")).toString();
            if (!lastBaseUpdatedAt.isEmpty() && lastBaseUpdatedAt != docUpdatedAt) {
                QJsonObject errData{
                    {QStringLiteral("code"), QStringLiteral("CONFLICT")},
                    {QStringLiteral("httpStatus"), 409},
                    {QStringLiteral("currentUpdatedAt"), docUpdatedAt},
                };
                QJsonObject errObj{
                    {QStringLiteral("message"), QStringLiteral("Stale baseUpdatedAt")},
                    {QStringLiteral("data"), errData},
                };
                writeJson(socket, 409, "Conflict", QJsonObject{{QStringLiteral("error"), errObj}});
                return;
            }
            ++updateCount;
            const QJsonObject docObj = req.value(QStringLiteral("document")).toObject();
            const QJsonObject setupObj = docObj.value(QStringLiteral("setup")).toObject();
            if (setupObj.contains(QStringLiteral("markdown"))) {
                docMarkdown = setupObj.value(QStringLiteral("markdown")).toString();
            }
            if (req.contains(QStringLiteral("name"))) {
                docName = req.value(QStringLiteral("name")).toString();
            }
            docUpdatedAt = QStringLiteral("2026-12-01T00:00:%1.000Z").arg(updateCount, 2, 10, QLatin1Char('0'));
            writeJson(
                socket, 200, "OK",
                QJsonObject{{QStringLiteral("result"), QJsonObject{{QStringLiteral("data"), currentScriptRow()}}}});
            return;
        }

        if (method == "GET" && path == QStringLiteral("/trpc/assets.get")) {
            QJsonObject asset{
                {QStringLiteral("id"), QString::fromLatin1(kAssetId)},
                {QStringLiteral("user_id"), QStringLiteral("1")},
                {QStringLiteral("name"), QStringLiteral("hero-shot.png")},
                {QStringLiteral("content_type"), QStringLiteral("image/png")},
                {QStringLiteral("parent_id"), QStringLiteral("root")},
                {QStringLiteral("get_url"),
                 QStringLiteral("http://127.0.0.1:%1/api/assets/%2")
                     .arg(m_server.serverPort())
                     .arg(QString::fromLatin1(kAssetId))},
                {QStringLiteral("size"), static_cast<qint64>(assetPngBytes.size())},
                {QStringLiteral("etag"), QStringLiteral("etag-hero-1")},
                {QStringLiteral("created_at"), QStringLiteral("2026-12-01T00:00:00.000Z")},
                {QStringLiteral("updated_at"), QStringLiteral("2026-12-01T00:00:00.000Z")},
            };
            writeJson(
                socket, 200, "OK",
                QJsonObject{{QStringLiteral("result"), QJsonObject{{QStringLiteral("data"), asset}}}});
            return;
        }

        if (method == "GET" && path == QStringLiteral("/trpc/versions.list")) {
            QJsonArray versions{
                QJsonObject{
                    {QStringLiteral("version"), 2},
                    {QStringLiteral("name"), QStringLiteral("Checkpoint 2")},
                    {QStringLiteral("saveType"), QStringLiteral("checkpoint")},
                    {QStringLiteral("createdAt"), QStringLiteral("2026-12-01T00:02:00.000Z")},
                },
                QJsonObject{
                    {QStringLiteral("version"), 1},
                    {QStringLiteral("name"), QStringLiteral("Initial draft")},
                    {QStringLiteral("saveType"), QStringLiteral("autosave")},
                    {QStringLiteral("createdAt"), QStringLiteral("2026-12-01T00:01:00.000Z")},
                },
            };
            writeJson(
                socket, 200, "OK",
                QJsonObject{{QStringLiteral("result"), QJsonObject{{QStringLiteral("data"), QJsonObject{{QStringLiteral("versions"), versions}}}}}});
            return;
        }

        if (method == "GET" && path == QStringLiteral("/trpc/versions.get")) {
            QJsonObject snap{
                {QStringLiteral("version"), 1},
                {QStringLiteral("content"), QStringLiteral("# Snapshot One\n\nRestorable text.")},
            };
            writeJson(
                socket, 200, "OK",
                QJsonObject{{QStringLiteral("result"), QJsonObject{{QStringLiteral("data"), snap}}}});
            return;
        }

        if ((method == "GET" || method == "HEAD") && path.startsWith(QStringLiteral("/api/assets/"))) {
            const QByteArray bodyBytes = (method == "HEAD") ? QByteArray{} : assetPngBytes;
            const QByteArray response =
                "HTTP/1.1 200 OK\r\n"
                "Content-Type: image/png\r\n"
                "Accept-Ranges: bytes\r\n"
                "ETag: \"etag-hero-1\"\r\n"
                "Content-Length: " + QByteArray::number(assetPngBytes.size()) + "\r\n"
                "Connection: close\r\n\r\n" + bodyBytes;
            socket->write(response);
            socket->flush();
            socket->disconnectFromHost();
            return;
        }

        writeJson(
            socket, 404, "Not Found",
            QJsonObject{{QStringLiteral("error"), QJsonObject{{QStringLiteral("message"), QStringLiteral("Not found")}}}});
    }

    QTcpServer m_server;
};

// Loopback Chat HTTP+WS server for ChatSession nodetool_net round-trip tests.
// Thread affinity: UI thread only (QtTest event loop).
class LoopbackChatServer : public QObject {
    Q_OBJECT

public:
    explicit LoopbackChatServer(QObject *parent = nullptr)
        : QObject(parent),
          m_ws(QStringLiteral("chat-test"), QWebSocketServer::NonSecureMode, this) {
        connect(&m_http, &QTcpServer::newConnection, this, &LoopbackChatServer::acceptHttp);
        connect(&m_ws, &QWebSocketServer::newConnection, this, &LoopbackChatServer::acceptWs);
    }

    bool listen() {
        return m_http.listen(QHostAddress::LocalHost, 0);
    }

    QUrl url() const {
        return QUrl(QStringLiteral("http://127.0.0.1:%1").arg(m_http.serverPort()));
    }

    void emitEvent(const QJsonObject &event) {
        if (!m_peer) {
            return;
        }
        m_peer->sendTextMessage(QString::fromUtf8(QJsonDocument(event).toJson(QJsonDocument::Compact)));
    }

    int countCommand(const QString &command) const {
        int n = 0;
        for (const auto &frame : frames) {
            if (frame.value(QStringLiteral("command")).toString() == command) {
                ++n;
            }
        }
        return n;
    }

    QList<QJsonObject> frames;
    QPointer<QWebSocket> m_peer;

private:
    void acceptHttp() {
        while (auto *socket = m_http.nextPendingConnection()) {
            connect(socket, &QTcpSocket::readyRead, this, [this, socket]() {
                const QByteArray pending = socket->peek(socket->bytesAvailable());
                const qsizetype headerEnd = pending.indexOf("\r\n\r\n");
                if (headerEnd < 0) {
                    return;
                }
                if (pending.toLower().contains("upgrade: websocket")) {
                    QObject::disconnect(socket, nullptr, this, nullptr);
                    m_ws.handleConnection(socket);
                    return;
                }
                qsizetype length = 0;
                for (const auto &line : pending.left(headerEnd).split('\n')) {
                    if (line.toLower().startsWith("content-length:")) {
                        length = line.mid(line.indexOf(':') + 1).trimmed().toLongLong();
                    }
                }
                if (pending.size() < headerEnd + 4 + length) {
                    return;
                }
                const QByteArray raw = socket->readAll();
                const QList<QByteArray> lines = raw.split('\n');
                const QList<QByteArray> parts = lines.isEmpty() ? QList<QByteArray>{} : lines[0].trimmed().split(' ');
                const QByteArray target = parts.size() >= 2 ? parts[1] : QByteArray();

                QJsonObject data;
                if (target.contains("threads.list")) {
                    data.insert(
                        QStringLiteral("threads"),
                        QJsonArray{QJsonObject{
                            {QStringLiteral("id"), QString::fromLatin1(kThreadId)},
                            {QStringLiteral("title"), QStringLiteral("Doc Chat")},
                            {QStringLiteral("project_id"), QStringLiteral("default")},
                            {QStringLiteral("created_at"), QStringLiteral("2026-12-01T00:00:00Z")},
                            {QStringLiteral("updated_at"), QStringLiteral("2026-12-01T00:00:00Z")},
                        }});
                    data.insert(QStringLiteral("next"), QJsonValue::Null);
                } else if (target.contains("messages.list")) {
                    data.insert(QStringLiteral("messages"), QJsonArray{});
                    data.insert(QStringLiteral("next"), QJsonValue::Null);
                } else if (target.contains("models.list")) {
                    data.insert(QStringLiteral("models"), QJsonArray{});
                }
                const QByteArray payload = QJsonDocument(
                    QJsonObject{{QStringLiteral("result"), QJsonObject{{QStringLiteral("data"), data}}}})
                                               .toJson(QJsonDocument::Compact);
                const QByteArray response =
                    "HTTP/1.1 200 OK\r\n"
                    "Content-Type: application/json\r\n"
                    "Content-Length: " + QByteArray::number(payload.size()) + "\r\n"
                    "Connection: close\r\n\r\n" + payload;
                socket->write(response);
                socket->flush();
                socket->disconnectFromHost();
            });
        }
    }

    void acceptWs() {
        while (auto *ws = m_ws.nextPendingConnection()) {
            m_peer = ws;
            ws->setParent(&m_ws);
            connect(ws, &QWebSocket::textMessageReceived, this, [this](const QString &msg) {
                const QJsonObject frame = QJsonDocument::fromJson(msg.toUtf8()).object();
                frames.append(frame);
                if (frame.value(QStringLiteral("command")).toString() == QStringLiteral("set_mode") &&
                    m_peer) {
                    // Server's initial set_mode acknowledgement is MsgPack.
                    m_peer->sendBinaryMessage(
                        QByteArray::fromHex("81a76d657373616765b04d6f64652073657420746f2074657874"));
                }
            });
            connect(ws, &QWebSocket::disconnected, ws, &QObject::deleteLater);
        }
    }

    QTcpServer m_http;
    QWebSocketServer m_ws;
};

}  // namespace

class DocumentEditorHostTests : public QObject {
    Q_OBJECT

private slots:
    void localDatastoreOpenEditSaveConflictAndWatch() {
        QTemporaryDir tempDir;
        QVERIFY(tempDir.isValid());

        const std::filesystem::path rootDir(tempDir.path().toStdString());
        const std::filesystem::path dbPath = rootDir / "nodetool.sqlite3";
        const std::filesystem::path projectDir = rootDir / "project";
        const std::filesystem::path mediaDir = rootDir / "media";
        std::filesystem::create_directories(projectDir);
        std::filesystem::create_directories(mediaDir);

        // Write a local asset file for MediaStore embed preview test.
        const std::filesystem::path samplePng = mediaDir / "diagram.png";
        {
            std::ofstream out(samplePng, std::ios::binary);
            out << "\x89PNG\r\n\x1a\nlocal-diagram-bytes";
        }

        const std::filesystem::path moduleDir(NODETOOL_DOCUMENTS_MODULE_DIR);
        const std::string bytecodeStr = readFileBytes(moduleDir / "documents.bin");
        const std::string manifestStr = readFileBytes(moduleDir / "documents.manifest.json");
        QVERIFY(!bytecodeStr.empty());
        QVERIFY(!manifestStr.empty());

        std::vector<std::uint8_t> bytecode(bytecodeStr.begin(), bytecodeStr.end());

        nodetool::datastore::DatastoreOptions migrateOpts;
        migrateOpts.database = dbPath;
        migrateOpts.writeBytecode = bytecode;
        migrateOpts.writeManifest = manifestStr;
        migrateOpts.userId = "u1";
        migrateOpts.projectFolders = {projectDir};
        const auto migrated = nodetool::datastore::Datastore::migrateDatabase(migrateOpts);
        QVERIFY2(migrated.has_value(), migrated ? "" : migrated.error().message.c_str());

        // Seed a real Script row in SQLite before opening LocalDocuments.
        const QString createdId = QString::fromLatin1(kDocId);
        {
            sqlite3 *db = nullptr;
            QCOMPARE(sqlite3_open(dbPath.string().c_str(), &db), SQLITE_OK);
            QJsonObject initialDoc{
                {QStringLiteral("cast"), QJsonArray{}},
                {QStringLiteral("sections"), QJsonArray{}},
                {QStringLiteral("setup"),
                 QJsonObject{
                     {QStringLiteral("stage"), QStringLiteral("done")},
                     {QStringLiteral("markdown"),
                      QStringLiteral("# Local Heading\n\nAlpha paragraph.\n\nBeta paragraph.")},
                 }},
            };
            const QByteArray docJson = QJsonDocument(initialDoc).toJson(QJsonDocument::Compact);
            sqlite3_stmt *stmt = nullptr;
            const char *sql =
                "INSERT INTO scripts (id, user_id, project_id, name, document, created_at, updated_at) "
                "VALUES (?, 'u1', 'default', 'LocalNotes.md', ?, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')";
            QCOMPARE(sqlite3_prepare_v2(db, sql, -1, &stmt, nullptr), SQLITE_OK);
            sqlite3_bind_text(stmt, 1, kDocId, -1, SQLITE_STATIC);
            sqlite3_bind_text(stmt, 2, docJson.constData(), static_cast<int>(docJson.size()), SQLITE_TRANSIENT);
            QCOMPARE(sqlite3_step(stmt), SQLITE_DONE);
            sqlite3_finalize(stmt);
            sqlite3_close(db);
        }

        LocalDocumentHostOptions hostOpts;
        hostOpts.owner = LocalOwner::InProcess;
        hostOpts.database = dbPath;
        hostOpts.writeBytecode = bytecode;
        hostOpts.writeManifest = manifestStr;
        hostOpts.userId = "u1";
        hostOpts.projectId = "default";
        hostOpts.projectFolders = {projectDir};
        hostOpts.mediaRoots = {mediaDir};
        const auto samplePngPtr = std::make_shared<const std::filesystem::path>(samplePng);
        hostOpts.resolveAsset = [samplePngPtr](const nodetool::MediaRef &ref,
                                               nodetool::MediaUse,
                                               std::stop_token)
            -> nodetool::Result<nodetool::media::local::ResolvedFile> {
            if (ref.id == kAssetId) {
                return nodetool::media::local::ResolvedFile{
                    *samplePngPtr, nodetool::MediaVariant::Original, "image/png"};
            }
            return nodetool::Error{nodetool::Errc::NotFound, "asset not found", ref.id};
        };

        auto openedServices = openLocalDocumentServices(std::move(hostOpts));
        QVERIFY2(openedServices.has_value(),
                 openedServices ? "" : openedServices.error().message.c_str());
        DocumentHostServices services = std::move(openedServices).value();
        auto docsHandle = services.documents;
        QVERIFY(docsHandle != nullptr);

        DocumentController controller;
        controller.syncController()->setDebounceMs(20);
        DocumentEditorHost host(&controller);
        host.attachServices(std::move(services));

        // 1. Open from local Datastore.
        QSignalSpy openedSpy(&host, &DocumentEditorHost::documentOpened);
        QSignalSpy failedSpy(&host, &DocumentEditorHost::documentOpenFailed);
        host.openDocument(createdId, nodetool::documents::DocumentKind::Script);
        QTRY_VERIFY_WITH_TIMEOUT(openedSpy.size() == 1 || failedSpy.size() == 1, 15000);
        QVERIFY2(failedSpy.isEmpty(),
                 failedSpy.isEmpty() ? "" : failedSpy.at(0).at(1).toString().toUtf8().constData());
        QCOMPARE(openedSpy.size(), 1);
        QCOMPARE(controller.documentId(), createdId);
        QCOMPARE(controller.fileName(), QStringLiteral("LocalNotes.md"));
        QCOMPARE(controller.blocks()->rowCount(), 3);

        // 2. Edit and flush to local SQLite.
        controller.blocks()->updateBlockSource(1, QStringLiteral("Alpha edited locally."));
        QVERIFY(controller.dirty());
        bool flushOk = false;
        bool flushDone = false;
        controller.flushAsync([&](bool ok, const QString &) {
            flushOk = ok;
            flushDone = true;
        });
        QTRY_VERIFY(flushDone);
        QVERIFY(flushOk);
        QVERIFY(!controller.dirty());

        const auto loadedAfterSave = docsHandle->load(
            nodetool::documents::DocumentKind::Script, createdId.toStdString()).wait();
        QVERIFY(loadedAfterSave.has_value());
        const QJsonObject savedRoot = QJsonDocument::fromJson(fromBytes(loadedAfterSave.value().body)).object();
        const QString savedMd = savedRoot.value(QStringLiteral("document")).toObject()
                                    .value(QStringLiteral("setup")).toObject()
                                    .value(QStringLiteral("markdown")).toString();
        QVERIFY(savedMd.contains(QStringLiteral("Alpha edited locally.")));

        // 3. Live watch reload from an external writer when editor is clean.
        QSignalSpy reloadSpy(&controller, &DocumentController::externalReloaded);
        nodetool::documents::SaveRequest extReq;
        extReq.kind = nodetool::documents::DocumentKind::Script;
        extReq.id = createdId.toStdString();
        extReq.mutationId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        extReq.base = loadedAfterSave.value().revision;
        extReq.editingInstance = "dddddddddddddddddddddddddddddddd";
        QJsonObject extBody{
            {QStringLiteral("name"), QStringLiteral("LocalNotes.md")},
            {QStringLiteral("document"),
             QJsonObject{
                 {QStringLiteral("cast"), QJsonArray{}},
                 {QStringLiteral("sections"), QJsonArray{}},
                 {QStringLiteral("setup"),
                  QJsonObject{
                      {QStringLiteral("stage"), QStringLiteral("done")},
                      {QStringLiteral("markdown"),
                       QStringLiteral("# Local Heading\n\nAlpha edited locally.\n\nBeta updated externally.")},
                  }},
             }},
        };
        extReq.body = toBytes(QJsonDocument(extBody).toJson(QJsonDocument::Compact));
        const auto extSaved = docsHandle->save(std::move(extReq)).wait();
        QVERIFY2(extSaved.has_value(), extSaved ? "" : extSaved.error().message.c_str());

        QTRY_COMPARE(reloadSpy.size(), 1);
        QVERIFY(controller.sourceMarkdown().contains(QStringLiteral("Beta updated externally.")));

        // 4. Optimistic CAS conflict recovery (advance DB behind controller's back, then edit & flush).
        // Pause watch delivery by making an edit first, then writing externally with a different block.
        controller.blocks()->updateBlockSource(1, QStringLiteral("Alpha conflict-free local edit."));
        QVERIFY(controller.dirty());
        nodetool::documents::SaveRequest conflictReq;
        conflictReq.kind = nodetool::documents::DocumentKind::Script;
        conflictReq.id = createdId.toStdString();
        conflictReq.mutationId = "cccccccccccccccccccccccccccccccc";
        conflictReq.base = extSaved.value().revision;
        conflictReq.editingInstance = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
        QJsonObject conflictBody{
            {QStringLiteral("name"), QStringLiteral("LocalNotes.md")},
            {QStringLiteral("document"),
             QJsonObject{
                 {QStringLiteral("cast"), QJsonArray{}},
                 {QStringLiteral("sections"), QJsonArray{}},
                 {QStringLiteral("setup"),
                  QJsonObject{
                      {QStringLiteral("stage"), QStringLiteral("done")},
                      {QStringLiteral("markdown"),
                       QStringLiteral("# Local Heading\n\nAlpha edited locally.\n\nBeta concurrent remote edit.")},
                  }},
             }},
        };
        conflictReq.body = toBytes(QJsonDocument(conflictBody).toJson(QJsonDocument::Compact));
        const auto conflictSaved = docsHandle->save(std::move(conflictReq)).wait();
        QVERIFY2(conflictSaved.has_value(),
                 conflictSaved ? "" : conflictSaved.error().message.c_str());

        bool casFlushDone = false;
        bool casFlushOk = false;
        QString casFlushError;
        controller.flushAsync([&](bool ok, const QString &err) {
            casFlushOk = ok;
            casFlushError = err;
            casFlushDone = true;
        });
        QTRY_VERIFY(casFlushDone);
        QVERIFY2(casFlushOk, casFlushError.toUtf8().constData());
        QVERIFY(controller.sourceMarkdown().contains(QStringLiteral("Alpha conflict-free local edit.")));
        QVERIFY(controller.sourceMarkdown().contains(QStringLiteral("Beta concurrent remote edit.")));

        // 5. Local MediaStore embed preview resolution.
        QSignalSpy mediaSpy(&host, &DocumentEditorHost::embedMediaResolved);
        host.resolveEmbedPreview(QStringLiteral("asset://%1").arg(QString::fromLatin1(kAssetId)));
        QTRY_COMPARE(mediaSpy.size(), 1);
        QCOMPARE(mediaSpy.at(0).at(0).toString(), QString::fromLatin1(kAssetId));
        QVERIFY(!mediaSpy.at(0).at(1).toString().isEmpty());
        QCOMPARE(mediaSpy.at(0).at(2).toString(), QStringLiteral("image/png"));
        QVERIFY(mediaSpy.at(0).at(3).toLongLong() > 0);
    }

#if defined(NODETOOL_DOCUMENT_EDITOR_DAEMON)
    // A Markdown asset on the daemon (document editor PRD R11, daemon.md 7.8):
    // load, autosave with its cause, block ids across sessions, watch, the
    // conflict reload, and the version actions. Then the DocumentKind backend
    // on the same daemon.
    void daemonMarkdownAssetAndScript() {
        QTemporaryDir tempDir;
        QVERIFY(tempDir.isValid());
        const std::filesystem::path rootDir =
            std::filesystem::canonical(std::filesystem::path(tempDir.path().toStdString()));
        const std::filesystem::path dataDir = rootDir / "data";
        const std::filesystem::path projectDir = rootDir / "project";
        std::filesystem::create_directories(dataDir);
        std::filesystem::create_directories(projectDir);
        const std::filesystem::path dbPath = dataDir / "nodetool.sqlite3";
        const std::filesystem::path notesPath = projectDir / "Notes.md";
        // After tempDir, so the daemon stops before its folder goes.
        DaemonStopper stopper(dbPath);
        const QString initial = QStringLiteral("# Notes\n\nAlpha paragraph.\n\nBeta paragraph.\n");
        {
            std::ofstream out(notesPath, std::ios::binary);
            out << initial.toStdString();
        }

        const std::filesystem::path moduleDir(NODETOOL_DOCUMENTS_MODULE_DIR);
        const std::string bytecodeStr = readFileBytes(moduleDir / "documents.bin");
        const std::string manifestStr = readFileBytes(moduleDir / "documents.manifest.json");
        QVERIFY(!bytecodeStr.empty());
        nodetool::datastore::DatastoreOptions migrateOpts;
        migrateOpts.database = dbPath;
        migrateOpts.writeBytecode = std::vector<std::uint8_t>(bytecodeStr.begin(), bytecodeStr.end());
        migrateOpts.writeManifest = manifestStr;
        migrateOpts.userId = "1";
        migrateOpts.projectFolders = {projectDir};
        const auto migrated = nodetool::datastore::Datastore::migrateDatabase(migrateOpts);
        QVERIFY2(migrated.has_value(), migrated ? "" : migrated.error().message.c_str());

        const QByteArray seededAt("2026-12-01T00:00:00.000Z");
        {
            sqlite3 *db = nullptr;
            QCOMPARE(sqlite3_open(dbPath.string().c_str(), &db), SQLITE_OK);
            QVERIFY(execSql(db,
                            "INSERT INTO nodetool_workspaces (id, user_id, name, path, is_default, created_at, updated_at) "
                            "VALUES (?, '1', 'Notes', ?, 0, ?, ?)",
                            {kWorkspaceId, QByteArray::fromStdString(projectDir.string()), seededAt, seededAt}));
            QVERIFY(execSql(db,
                            "INSERT INTO projects (id, user_id, name, kind, created_at, updated_at, workspace_id) "
                            "VALUES (?, '1', 'Notes', '', ?, ?, ?)",
                            {kProjectId, seededAt, seededAt, kWorkspaceId}));
            QVERIFY(execSql(db,
                            "INSERT INTO nodetool_assets (id, user_id, name, content_type, size, created_at, updated_at, "
                            "project_id, workspace_path) VALUES (?, '1', 'Notes.md', 'text/markdown', ?, ?, ?, ?, 'Notes.md')",
                            {kMarkdownAssetId, QByteArray::number(initial.toUtf8().size()), seededAt, seededAt, kProjectId}));
            const QByteArray scriptDoc = QJsonDocument(QJsonObject{
                {QStringLiteral("cast"), QJsonArray{}},
                {QStringLiteral("sections"), QJsonArray{}},
                {QStringLiteral("setup"),
                 QJsonObject{{QStringLiteral("stage"), QStringLiteral("done")},
                             {QStringLiteral("markdown"), QStringLiteral("# Script\n\nOne.")}}},
            }).toJson(QJsonDocument::Compact);
            QVERIFY(execSql(db,
                            "INSERT INTO scripts (id, user_id, project_id, name, document, created_at, updated_at) "
                            "VALUES (?, '1', ?, 'Script.md', ?, ?, ?)",
                            {kScriptId, kProjectId, scriptDoc, seededAt, seededAt}));
            QVERIFY(execSql(db,
                            "INSERT INTO timeline_sequences (id, user_id, project_id, name, document, created_at, updated_at) "
                            "VALUES (?, '1', ?, 'Cut', '{\"tracks\":[],\"clips\":[],\"markers\":[]}', ?, ?)",
                            {kTimelineId, kProjectId, seededAt, seededAt}));
            sqlite3_close(db);
        }

        const auto openServices = [&]() {
            LocalDocumentHostOptions options;
            options.owner = LocalOwner::Daemon;
            options.database = dbPath;
            options.userId = "1";
            options.projectId.clear();
            options.projectFolders = {projectDir};
            options.appName = "tst-document-editor-host";
            return openLocalDocumentServices(std::move(options));
        };
        const QString assetId = QString::fromLatin1(kMarkdownAssetId);
        std::shared_ptr<nodetool::daemon::Client> daemonHandle;
        {
            auto openedA = openServices();
            QVERIFY2(openedA.has_value(), openedA ? "" : openedA.error().message.c_str());
            DocumentHostServices servicesA = std::move(openedA).value();
            daemonHandle = servicesA.daemon;
            QVERIFY(daemonHandle != nullptr);
            QVERIFY(daemonHandle->supports(nodetool::daemon::kTextDocumentsCapability));
            QVERIFY(servicesA.media != nullptr);
            const auto rowsHandle = servicesA.rows;
            const auto mediaHandle = servicesA.media;

            DocumentController controller;
            controller.syncController()->setDebounceMs(20);
            DocumentEditorHost host(&controller);
            host.attachServices(std::move(servicesA));

            // 1. Load: the row from Rows, the bytes of the file from the media store.
            QSignalSpy openedSpy(&host, &DocumentEditorHost::documentOpened);
            QSignalSpy failedSpy(&host, &DocumentEditorHost::documentOpenFailed);
            QSignalSpy versionFailedSpy(&host, &DocumentEditorHost::snapshotOperationFailed);
            host.openMarkdownAsset(assetId);
            QTRY_VERIFY_WITH_TIMEOUT(openedSpy.size() == 1 || failedSpy.size() == 1, 30000);
            QVERIFY2(failedSpy.isEmpty(),
                     failedSpy.isEmpty() ? "" : failedSpy.at(0).at(1).toString().toUtf8().constData());
            QVERIFY(host.isMarkdownAsset());
            QCOMPARE(controller.fileName(), QStringLiteral("Notes.md"));
            QCOMPARE(controller.sourceMarkdown(), initial);
            QCOMPARE(controller.blocks()->rowCount(), 3);
            QCOMPARE(openedSpy.at(0).at(1).toString(), QString::fromLatin1(seededAt));

            // 2. Autosave: the file, and the replaced content as an `autosave` version.
            QString error;
            controller.blocks()->updateBlockSource(1, QStringLiteral("Alpha edited natively."));
            QVERIFY2(flushNow(controller, &error), error.toUtf8().constData());
            QVERIFY(!controller.dirty());
            QCOMPARE(QString::fromStdString(readFileBytes(notesPath)),
                     QStringLiteral("# Notes\n\nAlpha edited natively.\n\nBeta paragraph.\n"));
            auto versions = queryRows(
                dbPath, "SELECT version, save_type, content FROM text_document_versions WHERE asset_id = "
                        "'33333333333333333333333333333333' ORDER BY version");
            QCOMPARE(versions.size(), 1);
            QCOMPARE(versions.at(0), (QStringList{QStringLiteral("1"), QStringLiteral("autosave"), initial}));

            // The revision of the editor is the revision of the row, block ids included,
            // so the next save sends no stale base.
            const auto assetRow = [&]() {
                return queryRows(dbPath, "SELECT updated_at, metadata FROM nodetool_assets WHERE id = "
                                         "'33333333333333333333333333333333'");
            };
            QCOMPARE(assetRow().at(0).at(0), controller.syncController()->revision());
            const QJsonObject storedBlocks = QJsonDocument::fromJson(assetRow().at(0).at(1).toUtf8())
                                                 .object()
                                                 .value(QStringLiteral("document_blocks"))
                                                 .toObject();
            QCOMPARE(storedBlocks.value(QStringLiteral("version")).toInt(), 1);
            QCOMPARE(storedBlocks.value(QStringLiteral("blocks")).toArray().size(), 3);
            QCOMPARE(storedBlocks.value(QStringLiteral("blocks")).toArray().at(1).toObject().value(QStringLiteral("id")).toString(),
                     blockIdsOf(controller).at(1));
            QSignalSpy failedSaveSpy(controller.syncController(), &DocumentSyncController::saveFailed);
            controller.blocks()->updateBlockSource(2, QStringLiteral("Beta edited natively."));
            QVERIFY2(flushNow(controller, &error), error.toUtf8().constData());
            QCOMPARE(failedSaveSpy.size(), 0);

            // 3. A second editor on its own connection keeps the block ids, and its
            // save reaches the first editor through the asset events of the daemon.
            QSignalSpy reloadSpy(&controller, &DocumentController::externalReloaded);
            {
                auto openedB = openServices();
                QVERIFY2(openedB.has_value(), openedB ? "" : openedB.error().message.c_str());
                DocumentController controllerB;
                controllerB.syncController()->setDebounceMs(20);
                DocumentEditorHost hostB(&controllerB);
                hostB.attachServices(std::move(openedB).value());
                QSignalSpy openedB2(&hostB, &DocumentEditorHost::documentOpened);
                hostB.openMarkdownAsset(assetId);
                QTRY_COMPARE_WITH_TIMEOUT(openedB2.size(), 1, 30000);
                QCOMPARE(blockIdsOf(controllerB), blockIdsOf(controller));
                // Own saves of the first editor made no reload there.
                QCOMPARE(reloadSpy.size(), 0);
                controllerB.blocks()->updateBlockSource(0, QStringLiteral("# Notes from B"));
                QVERIFY2(flushNow(controllerB, &error), error.toUtf8().constData());
                // The text and the block ids are two writes of the row, so one or two reloads.
                QTRY_VERIFY_WITH_TIMEOUT(
                    controller.sourceMarkdown().startsWith(QStringLiteral("# Notes from B\n")), 20000);
                QVERIFY(reloadSpy.size() >= 1);
                QTRY_COMPARE_WITH_TIMEOUT(controller.syncController()->revision(),
                                          controllerB.syncController()->revision(), 20000);
                QCOMPARE(blockIdsOf(controller), blockIdsOf(controllerB));
            }

            // 4. A stale base answers `conflict` with the current revision and no text...
            {
                QObject anchor;
                MarkdownAssetBackendOptions options;
                options.assetId = assetId;
                options.rows = rowsHandle;
                options.media = mediaHandle;
                options.daemon = daemonHandle;
                options.receiver = nodetool::qt::Receiver::create(&anchor);
                const auto backend = makeMarkdownAssetBackend(std::move(options));
                DocumentSaveRequest stale;
                stale.documentId = assetId;
                stale.markdown = QStringLiteral("stale\n");
                stale.expectedUpdatedAt = QString::fromLatin1(seededAt);
                bool settled = false;
                DocumentSaveResult result;
                backend->save(stale, {}, [&](const DocumentSaveResult &saved) {
                    result = saved;
                    settled = true;
                });
                QTRY_VERIFY_WITH_TIMEOUT(settled, 20000);
                QVERIFY(!result.ok);
                QVERIFY(result.conflict);
                QVERIFY(result.latestMarkdown.isNull());
                QCOMPARE(result.updatedAt, assetRow().at(0).at(0));
            }
            // ...and the editor takes that answer to its reload path. The other
            // write lands while this thread delivers no event, so the save of the
            // edit goes out with the old revision.
            const QString beforeConflict = controller.sourceMarkdown();
            QVERIFY(!controller.dirty());
            const auto outside = nodetool::daemon::writeTextDocument(
                                     *daemonHandle,
                                     nodetool::daemon::TextWrite{
                                         kMarkdownAssetId,
                                         QString(beforeConflict).replace(QStringLiteral("Beta edited natively."),
                                                                         QStringLiteral("Beta from outside.")).toStdString(),
                                         std::nullopt, {}})
                                     .wait();
            QVERIFY2(outside.has_value(), outside ? "" : outside.error().message.c_str());
            const QString staleRevision = controller.syncController()->revision();
            QVERIFY(staleRevision != assetRow().at(0).at(0));
            controller.blocks()->updateBlockSource(1, QStringLiteral("Alpha after the conflict."));
            QVERIFY2(flushNow(controller, &error), error.toUtf8().constData());
            QVERIFY(!controller.dirty());
            const QString merged = QString::fromStdString(readFileBytes(notesPath));
            QVERIFY2(merged.contains(QStringLiteral("Alpha after the conflict.")) &&
                         merged.contains(QStringLiteral("Beta from outside.")),
                     merged.toUtf8().constData());
            QCOMPARE(controller.sourceMarkdown(), merged);
            QCOMPARE(assetRow().at(0).at(0), controller.syncController()->revision());

            // 5. The manual version action saves the draft and makes a `manual` version.
            const auto versionRows = [&]() {
                return queryRows(dbPath, "SELECT version, save_type, COALESCE(name, '') FROM text_document_versions "
                                         "WHERE asset_id = '33333333333333333333333333333333' ORDER BY version");
            };
            QSignalSpy refreshedSpy(&host, &DocumentEditorHost::snapshotsRefreshed);
            controller.blocks()->updateBlockSource(1, QStringLiteral("Alpha of the manual version."));
            controller.requestManualSnapshot();
            QTRY_COMPARE_WITH_TIMEOUT(refreshedSpy.size(), 1, 20000);
            QVERIFY2(versionFailedSpy.isEmpty(),
                     versionFailedSpy.isEmpty() ? "" : versionFailedSpy.at(0).at(0).toString().toUtf8().constData());
            const QString manualText = QString::fromStdString(readFileBytes(notesPath));
            QVERIFY(manualText.contains(QStringLiteral("Alpha of the manual version.")));
            versions = versionRows();
            QCOMPARE(versions.last().at(1), QStringLiteral("manual"));
            const int manualVersion = versions.last().at(0).toInt();
            QCOMPARE(refreshedSpy.last().at(0).toInt(), static_cast<int>(versions.size()));
            QCOMPARE(controller.snapshots()->rowCount(), static_cast<int>(versions.size()));

            // The content of a version loads when the list selects it.
            controller.selectSnapshot(1, QString());
            QTRY_VERIFY_WITH_TIMEOUT(controller.snapshotBlocks()->rowCount() == 3, 20000);
            QCOMPARE(controller.selectedSnapshotVersion(), 1);

            // 6. Rename, then restore: the file, the editor and a new newest version.
            controller.requestRenameSnapshot(1, QStringLiteral("First"));
            QTRY_COMPARE_WITH_TIMEOUT(refreshedSpy.size(), 2, 20000);
            QCOMPARE(versionRows().at(0).at(2), QStringLiteral("First"));
            const int openedBefore = static_cast<int>(openedSpy.size());
            controller.requestRestoreSnapshot(1);
            QTRY_COMPARE_WITH_TIMEOUT(openedSpy.size(), openedBefore + 1, 20000);
            QCOMPARE(controller.sourceMarkdown(), initial);
            QCOMPARE(QString::fromStdString(readFileBytes(notesPath)), initial);
            versions = versionRows();
            QCOMPARE(versions.last().at(1), QStringLiteral("restore"));
            QCOMPARE(versions.last().at(2), QStringLiteral("Restored from First"));
            QCOMPARE(assetRow().at(0).at(0), controller.syncController()->revision());
            // The editor saves on after the restore.
            controller.blocks()->updateBlockSource(1, QStringLiteral("Alpha after the restore."));
            QVERIFY2(flushNow(controller, &error), error.toUtf8().constData());
            QCOMPARE(failedSaveSpy.size(), 0);

            // 7. Delete.
            const int refreshedBefore = static_cast<int>(refreshedSpy.size());
            controller.requestDeleteSnapshot(manualVersion);
            QTRY_VERIFY_WITH_TIMEOUT(refreshedSpy.size() > refreshedBefore, 20000);
            for (const QStringList &row : versionRows()) {
                QVERIFY(row.at(0).toInt() != manualVersion);
            }
            QVERIFY2(versionFailedSpy.isEmpty(),
                     versionFailedSpy.isEmpty() ? "" : versionFailedSpy.at(0).at(0).toString().toUtf8().constData());

            // 8. The DocumentKind backend on the same daemon: load and save a
            // script. It keeps no versions there, and says so.
            host.openDocument(QString::fromLatin1(kScriptId), nodetool::documents::DocumentKind::Script);
            QTRY_VERIFY_WITH_TIMEOUT(openedSpy.size() == openedBefore + 2 || !failedSpy.isEmpty(), 20000);
            QVERIFY2(failedSpy.isEmpty(),
                     failedSpy.isEmpty() ? "" : failedSpy.at(0).at(1).toString().toUtf8().constData());
            QVERIFY(!host.isMarkdownAsset());
            QCOMPARE(controller.fileName(), QStringLiteral("Script.md"));
            controller.blocks()->updateBlockSource(1, QStringLiteral("One edited."));
            QVERIFY2(flushNow(controller, &error), error.toUtf8().constData());
            const auto scriptRows = queryRows(
                dbPath, "SELECT document FROM scripts WHERE id = '66666666666666666666666666666666'");
            QVERIFY(scriptRows.at(0).at(0).contains(QStringLiteral("One edited.")));
            controller.requestRestoreSnapshot(1);
            QTRY_COMPARE_WITH_TIMEOUT(versionFailedSpy.size(), 1, 20000);

            // 9. A kind that keeps versions: the version actions go to the
            // daemon (documents.versions.v2), and a restore is a save there.
            QVERIFY(daemonHandle->supports(nodetool::daemon::kDocumentVersionsCapability));
            const auto timelineVersions = [&]() {
                return queryRows(dbPath, "SELECT version, save_type, COALESCE(name, ''), fps FROM timeline_sequence_versions "
                                         "WHERE timeline_id = '77777777777777777777777777777777' ORDER BY version");
            };
            const auto timelineRow = [&]() {
                return queryRows(dbPath, "SELECT fps, updated_at FROM timeline_sequences "
                                         "WHERE id = '77777777777777777777777777777777'");
            };
            host.openDocument(QString::fromLatin1(kTimelineId), nodetool::documents::DocumentKind::Timeline);
            QTRY_VERIFY_WITH_TIMEOUT(openedSpy.size() == openedBefore + 3 || !failedSpy.isEmpty(), 20000);
            QVERIFY2(failedSpy.isEmpty(),
                     failedSpy.isEmpty() ? "" : failedSpy.at(0).at(1).toString().toUtf8().constData());
            int refreshed = static_cast<int>(refreshedSpy.size());
            controller.requestManualSnapshot();
            QTRY_VERIFY_WITH_TIMEOUT(refreshedSpy.size() > refreshed || versionFailedSpy.size() > 1, 20000);
            QVERIFY2(versionFailedSpy.size() == 1, versionFailedSpy.last().at(0).toString().toUtf8().constData());
            QCOMPARE(timelineVersions().size(), 1);
            QCOMPARE(timelineVersions().at(0).at(1), QStringLiteral("manual"));
            QCOMPARE(controller.snapshots()->rowCount(), 1);
            refreshed = static_cast<int>(refreshedSpy.size());
            controller.requestRenameSnapshot(1, QStringLiteral("  First cut "));
            QTRY_VERIFY_WITH_TIMEOUT(refreshedSpy.size() > refreshed || versionFailedSpy.size() > 1, 20000);
            QCOMPARE(timelineVersions().at(0).at(2), QStringLiteral("First cut"));
            // Another writer changes the row. The restore keeps that revision and writes version 1.
            {
                sqlite3 *db = nullptr;
                QCOMPARE(sqlite3_open(dbPath.string().c_str(), &db), SQLITE_OK);
                QVERIFY(execSql(db, "UPDATE timeline_sequences SET fps = 12 WHERE id = ?", {kTimelineId}));
                sqlite3_close(db);
            }
            const QString revisionBefore = timelineRow().at(0).at(1);
            controller.requestRestoreSnapshot(1);
            QTRY_VERIFY_WITH_TIMEOUT(openedSpy.size() == openedBefore + 4 || versionFailedSpy.size() > 1, 20000);
            QVERIFY2(versionFailedSpy.size() == 1, versionFailedSpy.last().at(0).toString().toUtf8().constData());
            QCOMPARE(timelineRow().at(0).at(0), QStringLiteral("30"));
            QVERIFY(timelineRow().at(0).at(1) > revisionBefore);
            QCOMPARE(timelineRow().at(0).at(1), controller.syncController()->revision());
            auto kept = timelineVersions();
            QCOMPARE(kept.size(), 2);
            QCOMPARE(kept.at(1).at(1), QStringLiteral("restore"));
            QCOMPARE(kept.at(1).at(2), QStringLiteral("Before restore to v1"));
            QCOMPARE(kept.at(1).at(3), QStringLiteral("12"));
            refreshed = static_cast<int>(refreshedSpy.size());
            controller.requestDeleteSnapshot(1);
            QTRY_VERIFY_WITH_TIMEOUT(refreshedSpy.size() > refreshed || versionFailedSpy.size() > 1, 20000);
            kept = timelineVersions();
            QCOMPARE(kept.size(), 1);
            QCOMPARE(kept.at(0).at(0), QStringLiteral("2"));
            QCOMPARE(versionFailedSpy.size(), 1);
            host.closeDocument();
        }

        // No daemon stays.
        if (daemonHandle) {
            (void)daemonHandle->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
            daemonHandle.reset();
        }
        QVERIFY(stopper.stop());
    }
#endif  // NODETOOL_DOCUMENT_EDITOR_DAEMON

    void remoteLoopbackOpenSaveConflictSnapshotsAndEmbeds() {
        LoopbackDocumentServer server;
        QVERIFY(server.listen());

        QTemporaryDir cacheDir;
        QVERIFY(cacheDir.isValid());

        RemoteDocumentHostOptions opts;
        opts.baseUrl = server.baseUrl();
        opts.token = "test-token";
        opts.accountKey = "acc-test";
        opts.ownerId = "1";
        opts.projectId = "default";
        opts.cacheRoot = std::filesystem::path(cacheDir.path().toStdString());

        auto openedServices = openRemoteDocumentServices(std::move(opts));
        QVERIFY2(openedServices.has_value(),
                 openedServices ? "" : openedServices.error().message.c_str());

        DocumentController controller;
        controller.syncController()->setDebounceMs(20);
        DocumentEditorHost host(&controller);
        host.attachServices(std::move(openedServices).value());

        // 1. Open remote document via ServerDocuments.
        QSignalSpy openedSpy(&host, &DocumentEditorHost::documentOpened);
        host.openDocument(QString::fromLatin1(kDocId), nodetool::documents::DocumentKind::Script);
        QTRY_COMPARE(openedSpy.size(), 1);
        QCOMPARE(controller.fileName(), QStringLiteral("RemoteSpec.md"));
        QCOMPARE(controller.blocks()->rowCount(), 3);

        // 2. Edit and save via tRPC scripts.update.
        controller.blocks()->updateBlockSource(1, QStringLiteral("First paragraph updated."));
        bool saveDone = false;
        bool saveOk = false;
        controller.flushAsync([&](bool ok, const QString &) {
            saveOk = ok;
            saveDone = true;
        });
        QTRY_VERIFY(saveDone);
        QVERIFY(saveOk);
        QCOMPARE(server.updateCount, 1);
        QCOMPARE(server.lastMutationId.size(), 32);
        QVERIFY(server.docMarkdown.contains(QStringLiteral("First paragraph updated.")));

        // 3. Simulate remote revision advance -> HTTP 409 CONFLICT -> FetchLatest -> 3-way merge -> retry save.
        server.docMarkdown = QStringLiteral("# Remote Title\n\nFirst paragraph updated.\n\nSecond paragraph remote edit.");
        server.docUpdatedAt = QStringLiteral("2026-12-01T00:05:00.000Z");

        controller.blocks()->updateBlockSource(1, QStringLiteral("First paragraph local merge edit."));
        bool mergeDone = false;
        bool mergeOk = false;
        controller.flushAsync([&](bool ok, const QString &) {
            mergeOk = ok;
            mergeDone = true;
        });
        QTRY_VERIFY(mergeDone);
        QVERIFY(mergeOk);
        QCOMPARE(server.updateCount, 2);
        QVERIFY(server.docMarkdown.contains(QStringLiteral("First paragraph local merge edit.")));
        QVERIFY(server.docMarkdown.contains(QStringLiteral("Second paragraph remote edit.")));

        // 4. Snapshots list and snapshot content loading via ServerSession::callTrpc.
        QSignalSpy snapSpy(&host, &DocumentEditorHost::snapshotsRefreshed);
        host.refreshSnapshots();
        QTRY_COMPARE(snapSpy.size(), 1);
        QCOMPARE(snapSpy.at(0).at(0).toInt(), 2);
        QCOMPARE(controller.snapshots()->count(), 2);

        host.loadSnapshotContent(1);
        QTRY_COMPARE(controller.selectedSnapshotVersion(), 1);
        QVERIFY(controller.snapshotBlocks()->rowCount() >= 2);

        // 5. Embed metadata via ServerRows + media bytes via Remote MediaStore.
        QSignalSpy metaSpy(&host, &DocumentEditorHost::embedMetadataResolved);
        QSignalSpy mediaSpy(&host, &DocumentEditorHost::embedMediaResolved);
        host.resolveEmbedPreview(QStringLiteral("asset://%1").arg(QString::fromLatin1(kAssetId)));
        QTRY_COMPARE(metaSpy.size(), 1);
        QCOMPARE(metaSpy.at(0).at(1).toString(), QStringLiteral("hero-shot.png"));
        QCOMPARE(metaSpy.at(0).at(2).toString(), QStringLiteral("image/png"));
        QTRY_COMPARE(mediaSpy.size(), 1);
        QCOMPARE(mediaSpy.at(0).at(0).toString(), QString::fromLatin1(kAssetId));
        QCOMPARE(mediaSpy.at(0).at(3).toLongLong(), static_cast<qint64>(server.assetPngBytes.size()));
    }

    void chatSessionAssistAndProposalRoundTrip() {
        LoopbackChatServer chatServer;
        QVERIFY(chatServer.listen());

        nt::chat::ChatSession chatSession;
        chatSession.connectToServer(chatServer.url(), {});
        QTRY_COMPARE(chatSession.connectionStatus(), QStringLiteral("connected"));
        QTRY_COMPARE(chatSession.selectedThreadId(), QString::fromLatin1(kThreadId));
        QTRY_VERIFY(!chatSession.historyLoading());
        chatSession.setProvider(QStringLiteral("openai"));
        chatSession.setModel(QStringLiteral("gpt-4o"));

        DocumentController controller;
        controller.loadDocument(
            QString::fromLatin1(kDocId),
            QStringLiteral("Spec.md"),
            QStringLiteral("# Spec\n\nOriginal intro sentence."),
            QStringLiteral("2026-12-01T00:00:00.000Z"));

        int flushedCount = 0;
        controller.setSaveCallback([&flushedCount](const DocumentSaveRequest &, SaveCompletion done) {
            ++flushedCount;
            DocumentSaveResult res;
            res.ok = true;
            res.updatedAt = QStringLiteral("2026-12-01T00:00:05.000Z");
            done(res);
        });

        DocumentEditorHost host(&controller);
        // Attach a lightweight save callback after host construction to verify beforeSend flush order.
        controller.setSaveCallback([&flushedCount](const DocumentSaveRequest &, SaveCompletion done) {
            ++flushedCount;
            DocumentSaveResult res;
            res.ok = true;
            res.updatedAt = QStringLiteral("2026-12-01T00:00:05.000Z");
            done(res);
        });
        host.attachChatSession(&chatSession);

        // 1. Verify hostContext sync.
        const QVariantMap uiCtx =
            chatSession.property("hostContext").toMap().value(QStringLiteral("ui_context")).toMap();
        QCOMPARE(uiCtx.value(QStringLiteral("source")).toString(), QStringLiteral("document_assistant"));
        QCOMPARE(uiCtx.value(QStringLiteral("document_edit_mode")).toString(), QStringLiteral("staged"));
        QCOMPARE(
            uiCtx.value(QStringLiteral("focused")).toMap().value(QStringLiteral("id")).toString(),
            QString::fromLatin1(kDocId));

        // 2. Dirty document is flushed via beforeSendHook before chat_message sends over nodetool_net.
        controller.blocks()->updateBlockSource(1, QStringLiteral("Edited intro sentence."));
        QVERIFY(controller.dirty());
        chatSession.setDraft(QStringLiteral("Tighten the intro"));
        chatSession.send();
        QTRY_COMPARE(chatServer.countCommand(QStringLiteral("chat_message")), 1);
        QCOMPARE(flushedCount, 1);
        QVERIFY(!controller.dirty());

        // 3. Receive document_proposal over nodetool_net WS and accept it in DocumentController.
        chatServer.emitEvent(QJsonObject{
            {QStringLiteral("type"), QStringLiteral("document_proposal")},
            {QStringLiteral("proposal_id"), QStringLiteral("prop-101")},
            {QStringLiteral("asset_id"), QString::fromLatin1(kDocId)},
            {QStringLiteral("thread_id"), QString::fromLatin1(kThreadId)},
            {QStringLiteral("turn_id"), QStringLiteral("turn-7")},
            {QStringLiteral("base_content"), QStringLiteral("# Spec\n\nEdited intro sentence.")},
            {QStringLiteral("proposed_content"), QStringLiteral("# Spec\n\nTighter intro sentence.")},
            {QStringLiteral("chat_seq"), 1},
        });
        QTRY_VERIFY(controller.hasProposal());
        QCOMPARE(controller.proposalId(), QStringLiteral("prop-101"));
        QVERIFY(controller.acceptProposal());
        QVERIFY(!controller.hasProposal());
        QVERIFY(controller.sourceMarkdown().contains(QStringLiteral("Tighter intro sentence.")));

        // 4. Inline selection assist via ChatSession::generateText over nodetool_net.
        controller.setBlockSelection(1, 0, 22, QStringLiteral("Tighter intro sentence."));
        controller.openSelectionAssist();
        QSignalSpy assistSpy(&host, &DocumentEditorHost::assistFinished);
        const QString reqId = host.requestSelectionAssist(
            QStringLiteral("openai"),
            QStringLiteral("gpt-4o"),
            QStringLiteral("Make it even punchier"),
            1200);
        QVERIFY(!reqId.isEmpty());
        QVERIFY(controller.assistBusy());
        QTRY_COMPARE(chatServer.countCommand(QStringLiteral("generate_text")), 1);

        chatServer.emitEvent(QJsonObject{
            {QStringLiteral("type"), QStringLiteral("rpc_response")},
            {QStringLiteral("request_id"), reqId},
            {QStringLiteral("command"), QStringLiteral("generate_text")},
            {QStringLiteral("result"),
             QJsonObject{
                 {QStringLiteral("text"),
                  QStringLiteral("<mode>replace</mode>\n<text>Punchy intro.</text>")},
             }},
        });
        QTRY_COMPARE(assistSpy.size(), 1);
        QCOMPARE(assistSpy.at(0).at(0).toString(), reqId);
        QCOMPARE(assistSpy.at(0).at(1).toBool(), true);
        QVERIFY(!controller.assistBusy());
        QCOMPARE(controller.assistMode(), QStringLiteral("replace"));
        QCOMPARE(controller.assistProposedText(), QStringLiteral("Punchy intro."));

        // 5. Cancel in-flight assist cleanly.
        const QString cancelId = host.requestSelectionAssist(
            QStringLiteral("openai"),
            QStringLiteral("gpt-4o"),
            QStringLiteral("Expand"),
            800);
        QVERIFY(!cancelId.isEmpty());
        QVERIFY(controller.assistBusy());
        host.cancelSelectionAssist();
        QVERIFY(!controller.assistBusy());
        QVERIFY(host.activeAssistRequestId().isEmpty());

        // 6. ASTRA-NAT-APP-9: Loading a new document while a before-send flush is in flight
        // must cancel the flush callback and leave ChatSession able to send again.
        SaveCompletion pendingSave;
        controller.setSaveCallback([&pendingSave](const DocumentSaveRequest &, SaveCompletion done) {
            pendingSave = std::move(done);
        });
        controller.blocks()->updateBlockSource(1, QStringLiteral("Unsaved before reset."));
        chatServer.emitEvent(QJsonObject{
            {QStringLiteral("type"), QStringLiteral("generation_stopped")},
            {QStringLiteral("thread_id"), QString::fromLatin1(kThreadId)},
        });
        QTRY_COMPARE(chatSession.turnStatus(), QStringLiteral("idle"));
        chatSession.setDraft(QStringLiteral("Blocked until reset"));
        chatSession.send();
        QVERIFY(pendingSave != nullptr);

        // Resetting the document cancels the in-flight flush, unblocking chatSession.
        controller.loadDocument(
            QStringLiteral("99999999999999999999999999999999"),
            QStringLiteral("Next.md"),
            QStringLiteral("# Next\n\nClean body."),
            QStringLiteral("2026-12-01T00:10:00.000Z"));
        QCOMPARE(chatServer.countCommand(QStringLiteral("chat_message")), 1);

        // Next send on the new clean document must succeed immediately.
        chatSession.send();
        QTRY_COMPARE(chatServer.countCommand(QStringLiteral("chat_message")), 2);
    }

    void emptyCanonicalMarkdownIgnoresLegacyFallback() {
        // ASTRA-NAT-APP-11: An explicitly empty document.setup.markdown must never
        // fall back to stale document.markdown or top-level markdown fields.
        class StaticEnvelopeDocuments final : public nodetool::documents::Documents {
        public:
            QByteArray body;
            QByteArray lastSavedBody;

            nodetool::Op<nodetool::documents::DocumentEnvelope> load(
                nodetool::documents::DocumentKind kind,
                std::string id,
                nodetool::Priority) override {
                nodetool::Completion<nodetool::documents::DocumentEnvelope> c;
                nodetool::documents::DocumentEnvelope env;
                env.kind = kind;
                env.id = std::move(id);
                env.revision.updatedAt = "2026-12-01T00:00:00.000Z";
                env.body = toBytes(body);
                c.complete(std::move(env));
                return c.operation();
            }
            nodetool::Op<nodetool::documents::DocumentEnvelope> create(
                nodetool::documents::DocumentKind,
                nodetool::Bytes) override {
                nodetool::Completion<nodetool::documents::DocumentEnvelope> c;
                c.complete(nodetool::Error{nodetool::Errc::Unsupported, "unsupported", {}});
                return c.operation();
            }
            nodetool::Op<nodetool::documents::SaveResult> save(nodetool::documents::SaveRequest req) override {
                lastSavedBody = fromBytes(req.body);
                nodetool::Completion<nodetool::documents::SaveResult> c;
                nodetool::documents::SaveResult res;
                res.revision.updatedAt = "2026-12-01T00:01:00.000Z";
                c.complete(std::move(res));
                return c.operation();
            }
            nodetool::Op<void> remove(nodetool::documents::DocumentKind, std::string) override {
                nodetool::Completion<void> c;
                c.complete(nodetool::Error{nodetool::Errc::Unsupported, "unsupported", {}});
                return c.operation();
            }
            nodetool::Subscription watch(
                nodetool::documents::DocumentKind,
                std::string,
                std::shared_ptr<nodetool::Receiver>,
                std::function<void(const nodetool::documents::DocumentEvent &)>) override {
                return {};
            }
            std::string_view backend() const noexcept override { return "test"; }
            std::string_view instanceId() const noexcept override { return "test-inst"; }
            nodetool::documents::DocumentGrants grants() const override { return {}; }
            void setProject(std::string) override {}
            nodetool::ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override {
                return nodetool::ShutdownStatus::Complete;
            }
        protected:
            std::shared_ptr<nodetool::Lane> codecLane() const override { return nullptr; }
            std::function<nodetool::Op<nodetool::documents::SaveResult>(nodetool::documents::SaveRequest)> saver() const override {
                return {};
            }
        };

        auto docs = std::make_shared<StaticEnvelopeDocuments>();
        docs->body = QJsonDocument(QJsonObject{
            {QStringLiteral("name"), QStringLiteral("Cleared.md")},
            {QStringLiteral("markdown"), QStringLiteral("obsolete top-level text")},
            {QStringLiteral("document"),
             QJsonObject{
                 {QStringLiteral("setup"), QJsonObject{{QStringLiteral("markdown"), QStringLiteral("")}}},
                 {QStringLiteral("markdown"), QStringLiteral("obsolete nested text")},
                 {QStringLiteral("sections"), QJsonArray{}},
                 {QStringLiteral("cast"), QJsonArray{}},
             }},
        }).toJson(QJsonDocument::Compact);

        DocumentController controller;
        DocumentEditorHost host(&controller);
        DocumentHostServices services;
        services.documents = docs;
        host.attachServices(std::move(services));

        QSignalSpy openedSpy(&host, &DocumentEditorHost::documentOpened);
        host.openDocument(QString::fromLatin1(kDocId), nodetool::documents::DocumentKind::Script);
        QTRY_COMPARE(openedSpy.size(), 1);
        QCOMPARE(controller.sourceMarkdown(), QStringLiteral(""));

        // Saving an updated script strips legacy document.markdown so clearing and reloading stays empty.
        controller.setSourceMarkdown(QStringLiteral("# Temp"));
        bool saved = false;
        controller.flushAsync([&](bool ok, const QString &) { saved = ok; });
        QTRY_VERIFY(saved);
        const QJsonObject savedObj = QJsonDocument::fromJson(docs->lastSavedBody).object();
        QVERIFY(!savedObj.value(QStringLiteral("document")).toObject().contains(QStringLiteral("markdown")));
    }
};

QTEST_MAIN(DocumentEditorHostTests)
#include "tst_document_editor_host.moc"
