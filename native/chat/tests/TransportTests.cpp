#include "runtime/ChatSession.h"
#include <QJsonDocument>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QWebSocket>
#include <QWebSocketServer>
#include <QTemporaryDir>
#include <QTemporaryFile>
#include <QSettings>
#include <QtTest>
#include <QTimer>
#include <algorithm>
#include <utility>
using namespace nt::chat;
namespace {
constexpr auto ThreadId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
class ChatServer : public QObject {
public:
    QTcpServer http;
    QWebSocketServer websocket{QStringLiteral("native-chat-test"), QWebSocketServer::NonSecureMode};
    QPointer<QWebSocket> peer;
    QList<QJsonObject> frames;
    QList<QByteArray> requests;
    bool paginateHistory = false;
    bool holdHistory = false;
    bool holdUploads = false;
    bool failUploads = false;
    // messages.list answers with these rows, messages.rewind with
    // `rewound` as deleted_ids and messages.versions with `forks`.
    QJsonArray history;
    QJsonArray rewound;
    QJsonArray forks;
    // threads.list answers with these rows and threads.create with `created`.
    QJsonArray threads{QJsonObject{{"id", ThreadId}, {"title", "Server conversation"}, {"project_id", "default"}}};
    QJsonObject created{{"id", ThreadId}, {"title", "Created"}, {"project_id", "default"}};
    QPointer<QTcpSocket> uploadSocket;
    ChatServer() {
        connect(&http, &QTcpServer::newConnection, this, [this] {
            while (http.hasPendingConnections()) {
                auto* socket = http.nextPendingConnection();
                connect(socket, &QTcpSocket::readyRead, this, [this, socket] {
                    const auto pending = socket->peek(socket->bytesAvailable());
                    const auto headerEnd = pending.indexOf("\r\n\r\n");
                    if (headerEnd < 0) { return; }
                    if (pending.toLower().contains("upgrade: websocket")) {
                        QObject::disconnect(socket, nullptr, this, nullptr);
                        websocket.handleConnection(socket);
                        return;
                    }
                    int length = 0;
                    for (const auto& line : pending.left(headerEnd).split('\n')) {
                        if (line.toLower().startsWith("content-length:")) {
                            length = line.mid(line.indexOf(':') + 1).trimmed().toInt();
                        }
                    }
                    if (pending.size() < headerEnd + 4 + length) { return; }
                    requests.append(socket->readAll());
                    const auto target = requests.last().split(' ').value(1);
                    if (holdHistory && target.startsWith("/trpc/messages.list")) { return; }
                    if (target.startsWith("/api/assets")) {
                        uploadSocket = socket;
                        if (holdUploads) { return; }
                        const auto body = failUploads ? QByteArray("{\"error\":\"Upload rejected\"}")
                            : QByteArray("{\"id\":\"cccccccccccccccccccccccccccccccc\",\"name\":\"brief.pdf\",\"content_type\":\"application/pdf\"}");
                        socket->write((failUploads ? QByteArray("HTTP/1.1 500 Internal Server Error\r\n") : QByteArray("HTTP/1.1 200 OK\r\n"))
                            + "Content-Type: application/json\r\nConnection: close\r\nContent-Length: " + QByteArray::number(body.size()) + "\r\n\r\n" + body);
                        socket->disconnectFromHost();
                        return;
                    }
                    QJsonValue data;
                    if (target.startsWith("/trpc/threads.list")) {
                        data = QJsonObject{{"threads", threads}, {"next", QJsonValue::Null}};
                    } else if (target.startsWith("/trpc/messages.list")) {
                        if (paginateHistory) {
                            const bool earlier = target.contains("cursor-one");
                            data = QJsonObject{{"messages", QJsonArray{QJsonObject{{"id", earlier ? "earlier" : "latest"}, {"role", "user"}, {"content", earlier ? "Earlier" : "Latest"}}}},
                                {"next", earlier ? QJsonValue(QJsonValue::Null) : QJsonValue("cursor-one")}};
                        } else {
                            data = QJsonObject{{"messages", history}, {"next", QJsonValue::Null}};
                        }
                    } else if (target.startsWith("/trpc/messages.rewind")) {
                        data = QJsonObject{{"deleted_ids", rewound}};
                    } else if (target.startsWith("/trpc/messages.versions")) {
                        data = QJsonObject{{"forks", forks}};
                    } else if (target.startsWith("/trpc/threads.create")) {
                        data = created;
                    } else {
                        data = QJsonObject{};
                    }
                    const auto body = QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}}).toJson(QJsonDocument::Compact);
                    socket->write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: " + QByteArray::number(body.size()) + "\r\n\r\n" + body);
                    socket->disconnectFromHost();
                });
            }
        });
        connect(&websocket, &QWebSocketServer::newConnection, this, [this] {
            peer = websocket.nextPendingConnection();
            peer->setParent(&websocket);
            connect(peer, &QWebSocket::textMessageReceived, this, [this](const QString& text) {
                const auto object = QJsonDocument::fromJson(text.toUtf8()).object();
                frames.append(object);
                if (object["command"] == "set_mode") {
                    // The server's first acknowledgement is still MsgPack.
                    peer->sendBinaryMessage(QByteArray::fromHex("81a76d657373616765b04d6f64652073657420746f2074657874"));
                }
            });
        });
    }
    bool listen() { return http.listen(QHostAddress::LocalHost, 0); }
    QUrl url() const { return QUrl(QStringLiteral("http://127.0.0.1:%1").arg(http.serverPort())); }
    void emitEvent(const QJsonObject& event, int delayMs = 0) {
        if (delayMs > 0) {
            QTimer::singleShot(delayMs, this, [this, event] { emitEvent(event); });
            return;
        }
        if (peer) { peer->sendTextMessage(QString::fromUtf8(QJsonDocument(event).toJson(QJsonDocument::Compact))); }
    }
    // Project ids of the set_open_project commands received from `from` on.
    QStringList openProjects(qsizetype from = 0) const {
        QStringList ids;
        for (auto i = from; i < frames.size(); ++i) {
            if (frames[i]["command"] == "set_open_project") {
                ids.append(frames[i]["data"].toObject()["project_id"].toString());
            }
        }
        return ids;
    }
    int count(const QString& field, const QString& value) const {
        return static_cast<int>(std::count_if(frames.cbegin(), frames.cend(), [&](const auto& frame) { return frame[field] == value; }));
    }
};
// True once the session has shown the action, so a test can answer it.
bool hasAction(ChatSession& session, const QString& id) {
    const auto* messages = qobject_cast<MessageModel*>(session.messages());
    if (!messages) { return false; }
    for (const auto& row : messages->snapshot()) {
        for (const auto& part : row.toObject()["parts"].toArray()) {
            if (part.toObject()["actionId"] == id) { return true; }
        }
    }
    return false;
}
}
class TransportTests : public QObject {
    Q_OBJECT
private slots:
    void realServerRoundTrip() {
        const auto address = qEnvironmentVariable("NODETOOL_CHAT_TEST_SERVER");
        if (address.isEmpty()) { QSKIP("Set NODETOOL_CHAT_TEST_SERVER for the isolated real-server round trip"); }
        ChatClient client;
        client.connectToServer(QUrl(address), {});
        QTRY_VERIFY_WITH_TIMEOUT(client.ready(), 10000);
        QString threadId;
        QString requestError;
        bool completed = false;
        client.call("threads.create", {{"project_id", "default"}, {"title", "Native contract verification"}}, true,
            [&](QJsonValue result, QString error) {
                threadId = result.toObject()["id"].toString(); requestError = error; completed = true;
            });
        QTRY_VERIFY_WITH_TIMEOUT(completed, 10000);
        QVERIFY2(requestError.isEmpty(), qPrintable(requestError));
        QVERIFY(!threadId.isEmpty());
        ChatSession session;
        session.connectToServer(QUrl(address), {});
        QTRY_COMPARE_WITH_TIMEOUT(session.connectionStatus(), QStringLiteral("connected"), 10000);
        QTRY_VERIFY_WITH_TIMEOUT(session.threads()->rowCount() > 0, 10000);
        session.selectThread(threadId);
        QCOMPARE(session.selectedThreadId(), threadId);
        session.setProvider("__native_chat_invalid_provider__");
        session.setModel("__native_chat_invalid_model__");
        session.setDraft("Native contract validation, no provider call expected");
        session.send();
        QTRY_VERIFY_WITH_TIMEOUT(!session.error().isEmpty() || session.turnStatus() == "error", 10000);
        QVERIFY(!session.error().isEmpty());
        session.disconnectFromServer();
        completed = false;
        client.call("threads.delete", {{"id", threadId}}, true,
            [&](QJsonValue, QString error) { requestError = error; completed = true; });
        QTRY_VERIFY_WITH_TIMEOUT(completed, 10000);
        QVERIFY2(requestError.isEmpty(), qPrintable(requestError));
    }
    void authenticatedHttpSocketSendStopAndActions() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), "synthetic-test-token");
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("connected"));
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(!session.historyLoading());
        QTRY_VERIFY(server.requests.size() >= 2);
        for (const auto& request : server.requests) {
            QVERIFY(request.contains("Authorization: Bearer synthetic-test-token"));
        }
        session.setProvider("test-provider");
        session.setModel("test-model");
        session.setProperty("hostContext", QVariantMap{
            {"workflow_id", "timeline-document"},
            {"ui_context", QVariantMap{{"source", "timeline_assistant"},
                                        {"selection", QVariantMap{{"clip_ids", QStringList{"clip-one"}}}}}}});
        session.setDraft("Hello server");
        session.send();
        QTRY_COMPARE(server.count("command", "chat_message"), 1);
        QCOMPARE(session.draft(), QString());
        QCOMPARE(session.turnStatus(), QStringLiteral("loading"));
        const auto sent = *std::find_if(server.frames.cbegin(), server.frames.cend(), [](const auto& frame) { return frame["command"] == "chat_message"; });
        QCOMPARE(sent["data"].toObject()["provider"].toString(), QStringLiteral("test-provider"));
        QCOMPARE(sent["data"].toObject()["model"].toString(), QStringLiteral("test-model"));
        QCOMPARE(sent["data"].toObject()["workflow_id"].toString(), QStringLiteral("timeline-document"));
        QCOMPARE(sent["data"].toObject()["ui_context"].toObject()["selection"].toObject()["clip_ids"].toArray().first().toString(), QStringLiteral("clip-one"));
        QSignalSpy hostResponses(&session, &ChatSession::hostResponseReceived);
        QVERIFY(session.sendHostRequest("generate_text", {{"prompt", "Plan"}}, "host-request"));
        QTRY_COMPARE(server.count("command", "generate_text"), 1);
        server.emitEvent({{"type", "rpc_response"}, {"request_id", "host-request"},
                          {"result", QJsonObject{{"text", "Plan ready"}}}});
        QTRY_COMPARE(hostResponses.size(), 1);
        session.disconnectFromServer();
        session.applyEvent({{"type", "rpc_response"}, {"request_id", "host-request"},
                            {"result", QJsonObject{{"text", "stale"}}}});
        QCOMPARE(hostResponses.size(), 1);
        session.connectToServer(server.url(), "synthetic-test-token");
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("connected"));
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        server.emitEvent({{"type", "chunk"}, {"thread_id", ThreadId}, {"content", "reply"}, {"chat_seq", 1}});
        QTRY_COMPARE(session.turnStatus(), QStringLiteral("streaming"));
        session.stop();
        QTRY_COMPARE(server.count("command", "stop"), 1);
        QCOMPARE(session.turnStatus(), QStringLiteral("stopping"));
        server.emitEvent({{"type", "generation_stopped"}, {"thread_id", ThreadId}, {"chat_seq", 2}});
        QTRY_COMPARE(session.turnStatus(), QStringLiteral("idle"));
        server.emitEvent({{"type", "tool_approval_request"}, {"thread_id", ThreadId}, {"approval_id", "approval-one"}, {"tool_name", "write"}, {"message", "Change document?"}, {"chat_seq", 3}}, 75);
        const auto approvalReceived = [&] {
            const auto* messages = qobject_cast<MessageModel*>(session.messages());
            if (!messages) { return false; }
            for (const auto& row : messages->snapshot()) {
                for (const auto& part : row.toObject()["parts"].toArray()) {
                    if (part.toObject()["actionId"] == "approval-one") { return true; }
                }
            }
            return false;
        };
        QTRY_VERIFY(approvalReceived());
        session.respondToAction("approval-one", true);
        session.respondToAction("approval-one", true);
        QTRY_COMPARE(server.count("type", "tool_approval_response"), 1);
        server.emitEvent({{"type", "tool_call"}, {"thread_id", ThreadId}, {"tool_call_id", "unsupported-call"}, {"name", "ui_not_implemented"}, {"args", QJsonObject{}}, {"chat_seq", 4}});
        QTRY_COMPARE(server.count("type", "tool_result"), 1);
        const auto result = server.frames.last();
        QCOMPARE(result["ok"].toBool(), false);
        QVERIFY(!result["error"].toString().isEmpty());
    }
    void historyPaginationExposesOnlyAvailableEarlierPages() {
        ChatServer server;
        server.paginateHistory = true;
        QVERIFY(server.listen());
        ChatSession session;
        QVERIFY(!session.hasMoreHistory());
        session.connectToServer(server.url(), {});
        QTRY_VERIFY(session.hasMoreHistory());
        QCOMPARE(session.messages()->rowCount(), 1);
        session.loadMore();
        QTRY_COMPARE(session.messages()->rowCount(), 2);
        QVERIFY(!session.hasMoreHistory());
        QCOMPARE(session.messages()->data(session.messages()->index(0, 0), MessageModel::MessageIdRole).toString(), QStringLiteral("earlier"));
        QCOMPARE(session.messages()->data(session.messages()->index(1, 0), MessageModel::MessageIdRole).toString(), QStringLiteral("latest"));
    }
    void attachmentUploadUsesServerIdAndCanFailOrCancel() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTemporaryFile file;
        QVERIFY(file.open());
        QCOMPARE(file.write(QByteArray(8192, 'x')), qint64(8192));
        QVERIFY(file.flush());
        const auto local = QUrl::fromLocalFile(file.fileName());
        session.addAttachment(local);
        QTRY_COMPARE(session.attachments().size(), 1);
        QTRY_COMPARE(session.attachments().first().toMap()["status"].toString(), QStringLiteral("ready"));
        QCOMPARE(session.attachments().first().toMap()["assetId"].toString(), QStringLiteral("cccccccccccccccccccccccccccccccc"));
        QVERIFY(session.attachments().first().toMap()["progress"].toDouble() > 0);
        session.setProvider("test-provider");
        session.setModel("test-model");
        session.setDraft("Use attached file");
        session.send();
        QTRY_COMPARE(server.count("command", "chat_message"), 1);
        const auto frame = *std::find_if(server.frames.cbegin(), server.frames.cend(), [](const auto& value) { return value["command"] == "chat_message"; });
        const auto content = frame["data"].toObject()["content"].toArray();
        QCOMPARE(content.size(), 2);
        // The stored asset record names the part and the extension, as web useDragAndDrop.ts does.
        QCOMPARE(content[1].toObject()["document"].toObject()["uri"].toString(), QStringLiteral("asset://cccccccccccccccccccccccccccccccc.pdf"));
        QCOMPARE(session.attachments().size(), 0);
        server.emitEvent({{"type", "generation_stopped"}, {"thread_id", ThreadId}});
        QTRY_COMPARE(session.turnStatus(), QStringLiteral("idle"));
        server.failUploads = true;
        session.addAttachment(local);
        QTRY_COMPARE(session.attachments().first().toMap()["status"].toString(), QStringLiteral("failed"));
        QVERIFY(!session.error().isEmpty());
        session.removeAttachment(session.attachments().first().toMap()["id"].toString());
        QCOMPARE(session.attachments().size(), 0);
        server.failUploads = false;
        server.holdUploads = true;
        server.uploadSocket.clear();
        session.addAttachment(local);
        QTRY_VERIFY(server.uploadSocket);
        const auto canceledId = session.attachments().first().toMap()["id"].toString();
        session.removeAttachment(canceledId);
        QCOMPARE(session.attachments().size(), 0);
        QTRY_COMPARE(server.uploadSocket->state(), QAbstractSocket::UnconnectedState);
        QTest::qWait(30);
        QCOMPARE(session.attachments().size(), 0);
    }
    void completedHostActionIsNotExecutedAgainAfterIncompleteReplay() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        session.setHostTools({QVariantMap{{"name", "ui_native_test"}}});
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(!session.historyLoading());
        QSignalSpy actions(&session, &ChatSession::hostToolRequested);
        const QJsonObject call{{"type", "tool_call"}, {"thread_id", ThreadId},
            {"tool_call_id", "once-only-edit"}, {"name", "ui_native_test"}, {"args", QJsonObject{}}};
        session.applyEvent(call);
        QCOMPARE(actions.count(), 1);
        session.completeHostTool("once-only-edit", {{"changed", true}});
        QTRY_COMPARE(server.count("type", "tool_result"), 1);
        session.applyEvent({{"type", "chat_resumed"}, {"thread_id", ThreadId},
            {"status", "running"}, {"replay_incomplete", true}});
        QTest::qWait(80);
        session.applyEvent(call);
        QTRY_COMPARE(server.count("type", "tool_result"), 2);
        QCOMPARE(actions.count(), 1);
    }
    // GlobalChatStore.ts setPermissionMode: Auto allows the thread's pending tool
    // approvals, the server hears set_permission_mode and the next send carries it.
    void permissionModeIsSentAndAutoAllowsPendingApprovals() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(!session.historyLoading());
        QCOMPARE(session.permissionMode(), QStringLiteral("default"));
        server.emitEvent({{"type", "tool_approval_request"}, {"thread_id", ThreadId}, {"approval_id", "approval-auto"},
                          {"tool_name", "write"}, {"message", "Change document?"}});
        server.emitEvent({{"type", "plan_approval_request"}, {"thread_id", ThreadId}, {"approval_id", "plan-kept"},
                          {"plan", QJsonObject{}}}, 20);
        // A prompt that asks even in Auto stays for the user.
        server.emitEvent({{"type", "tool_approval_request"}, {"thread_id", ThreadId}, {"approval_id", "approval-escalation"},
                          {"tool_name", "set_setting"}, {"message", "Changing setting FFMPEG_PATH"},
                          {"asks_in_auto", true}, {"always_ask", true}}, 40);
        QTRY_VERIFY(hasAction(session, "approval-auto"));
        QTRY_VERIFY(hasAction(session, "approval-escalation"));
        QTRY_VERIFY(hasAction(session, "plan-kept"));
        session.setPermissionMode("auto");
        QTRY_COMPARE(server.count("command", "set_permission_mode"), 1);
        const auto mode = *std::find_if(server.frames.cbegin(), server.frames.cend(), [](const auto& frame) { return frame["command"] == "set_permission_mode"; });
        QCOMPARE(mode["data"].toObject(), (QJsonObject{{"thread_id", ThreadId}, {"permission_mode", "auto"}}));
        QTRY_COMPARE(server.count("type", "tool_approval_response"), 1);
        const auto allowed = *std::find_if(server.frames.cbegin(), server.frames.cend(), [](const auto& frame) { return frame["type"] == "tool_approval_response"; });
        QCOMPARE(allowed["approval_id"].toString(), QStringLiteral("approval-auto"));
        QCOMPARE(allowed["decision"].toString(), QStringLiteral("allow"));
        // Only tool approvals are allowed. A plan still waits for its review.
        QCOMPARE(server.count("type", "plan_approval_response"), 0);
        QCOMPARE(server.count("approval_id", "approval-escalation"), 0);
        // always_ask: Always allow is not offered, so the session refuses it.
        session.allowActionAlways("approval-escalation");
        QCOMPARE(server.count("approval_id", "approval-escalation"), 0);
        session.setPermissionMode("everything");
        QCOMPARE(session.permissionMode(), QStringLiteral("auto"));
        session.setProvider("test-provider");
        session.setModel("test-model");
        session.setDraft("Go");
        session.send();
        QTRY_COMPARE(server.count("command", "chat_message"), 1);
        const auto sent = *std::find_if(server.frames.cbegin(), server.frames.cend(), [](const auto& frame) { return frame["command"] == "chat_message"; });
        QCOMPARE(sent["data"].toObject()["permission_mode"].toString(), QStringLiteral("auto"));
    }
    // ToolApprovalCard.tsx and SecretRequestCard.tsx: Always allow sends
    // allow_always, and a saved key goes to settings.secrets.upsert
    // before the request is answered with saved.
    void allowAlwaysAndSavedSecretReachTheServer() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(!session.historyLoading());
        server.emitEvent({{"type", "tool_approval_request"}, {"thread_id", ThreadId}, {"approval_id", "approval-chat"},
                          {"tool_name", "write"}, {"message", "Change document?"}});
        server.emitEvent({{"type", "secret_request"}, {"thread_id", ThreadId}, {"approval_id", "secret-one"},
                          {"key", "OPENAI_API_KEY"}, {"reason", "Needed for images"}}, 20);
        QTRY_VERIFY(hasAction(session, "approval-chat"));
        QTRY_VERIFY(hasAction(session, "secret-one"));
        session.allowActionAlways("secret-one");
        session.allowActionAlways("approval-chat");
        QTRY_COMPARE(server.count("type", "tool_approval_response"), 1);
        const auto allowed = *std::find_if(server.frames.cbegin(), server.frames.cend(), [](const auto& frame) { return frame["type"] == "tool_approval_response"; });
        QCOMPARE(allowed["approval_id"].toString(), QStringLiteral("approval-chat"));
        QCOMPARE(allowed["decision"].toString(), QStringLiteral("allow_always"));
        session.saveSecret("secret-one", "   ");
        session.saveSecret("secret-one", " sk-test ");
        QTRY_COMPARE(server.count("type", "secret_request_response"), 1);
        const auto upsert = std::find_if(server.requests.cbegin(), server.requests.cend(), [](const auto& request) { return request.contains("/trpc/settings.secrets.upsert"); });
        QVERIFY(upsert != server.requests.cend());
        QVERIFY(upsert->startsWith("POST "));
        QVERIFY(upsert->contains("\"key\":\"OPENAI_API_KEY\""));
        QVERIFY(upsert->contains("\"value\":\"sk-test\""));
        const auto saved = *std::find_if(server.frames.cbegin(), server.frames.cend(), [](const auto& frame) { return frame["type"] == "secret_request_response"; });
        QCOMPARE(saved["approval_id"].toString(), QStringLiteral("secret-one"));
        QCOMPARE(saved["status"].toString(), QStringLiteral("saved"));
        QVERIFY(!saved.contains("value"));
    }
    // GlobalChatStore.ts and MediaGenerationStore.ts persist the reasoning level,
    // permission modes and media parameters, but not the media mode.
    void preferencesSurviveANewSession() {
        QTemporaryDir directory;
        QVERIFY(directory.isValid());
        const auto file = directory.filePath("chat.ini");
        QVariant picked;
        {
            ChatSession session;
            session.usePreferences(std::make_unique<QSettings>(file, QSettings::IniFormat));
            session.setReasoningEffort("high");
            session.setPermissionMode("plan");
            session.setMediaMode("image");
            const auto initial = session.mediaSettings()["aspectRatio"];
            for (const auto &option : session.mediaOptions("aspectRatio")) {
                if (option.toMap()["value"] != initial) {
                    picked = option.toMap()["value"];
                }
            }
            QVERIFY(picked.isValid());
            session.setMediaSetting("aspectRatio", picked);
            QCOMPARE(session.mediaSettings()["aspectRatio"], picked);
        }
        ChatSession restored;
        QCOMPARE(restored.reasoningEffort(), QString());
        restored.usePreferences(std::make_unique<QSettings>(file, QSettings::IniFormat));
        QCOMPARE(restored.reasoningEffort(), QStringLiteral("high"));
        QCOMPARE(restored.permissionMode(), QStringLiteral("plan"));
        QCOMPARE(restored.mediaMode(), QStringLiteral("chat"));
        restored.setMediaMode("image");
        QCOMPARE(restored.mediaSettings()["aspectRatio"], picked);
    }
    // Each editor tab owns a session with its own settings handle. A save
    // from one tab keeps the preferences another tab saved.
    void preferencesFromTwoTabsKeepEachOther() {
        QTemporaryDir directory;
        QVERIFY(directory.isValid());
        const auto file = directory.filePath("chat.ini");
        ChatSession first;
        first.usePreferences(std::make_unique<QSettings>(file, QSettings::IniFormat));
        ChatSession second;
        second.usePreferences(std::make_unique<QSettings>(file, QSettings::IniFormat));
        first.setPermissionMode("plan");
        second.setReasoningEffort("high");
        second.setMediaMode("image");
        const auto initial = second.mediaSettings()["aspectRatio"];
        QVariant picked;
        for (const auto &option : second.mediaOptions("aspectRatio")) {
            if (option.toMap()["value"] != initial) {
                picked = option.toMap()["value"];
            }
        }
        QVERIFY(picked.isValid());
        second.setMediaSetting("aspectRatio", picked);
        first.setReasoningEffort("low");
        ChatSession restarted;
        restarted.usePreferences(std::make_unique<QSettings>(file, QSettings::IniFormat));
        QCOMPARE(restarted.permissionMode(), QStringLiteral("plan"));
        QCOMPARE(restarted.reasoningEffort(), QStringLiteral("low"));
        restarted.setMediaMode("image");
        QCOMPARE(restarted.mediaSettings()["aspectRatio"], picked);
    }
    void interruptedInitialHistoryCanReconnectAndSend() {
        ChatServer server;
        server.holdHistory = true;
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(std::any_of(server.requests.cbegin(), server.requests.cend(), [](const auto& request) { return request.contains("/trpc/messages.list"); }));
        QVERIFY(server.peer);
        QVERIFY(session.historyLoading());
        QCOMPARE(session.turnStatus(), QStringLiteral("idle"));
        session.selectThread(QString::fromLatin1(ThreadId));
        session.selectThread(QString::fromLatin1(ThreadId));
        QTest::qWait(30);
        QCOMPARE(std::count_if(server.requests.cbegin(), server.requests.cend(), [](const auto& request) { return request.contains("/trpc/messages.list"); }), 1);
        server.peer->close();
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("disconnected"));
        QVERIFY(!session.historyLoading());
        server.holdHistory = false;
        session.resumeConnection();
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("connected"));
        QTRY_VERIFY(std::count_if(server.requests.cbegin(), server.requests.cend(), [](const auto& request) { return request.contains("/trpc/messages.list"); }) >= 2);
        QTRY_VERIFY(!session.historyLoading());
        session.setProvider("test-provider");
        session.setModel("test-model");
        session.setDraft("Send after history reconnected");
        session.send();
        QTRY_COMPARE(server.count("command", "chat_message"), 1);
    }
    void abruptDisconnectDoesNotResendPrompt() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(!session.historyLoading());
        session.setProvider("test-provider");
        session.setModel("test-model");
        session.setDraft("run once");
        session.send();
        QTRY_COMPARE(server.count("command", "chat_message"), 1);
        QSignalSpy hostResponses(&session, &ChatSession::hostResponseReceived);
        QVERIFY(session.sendHostRequest("generate_text", {{"prompt", "Plan"}}, "reconnect-rpc"));
        QTRY_COMPARE(server.count("command", "generate_text"), 1);
        QVERIFY(server.peer);
        server.peer->close();
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("disconnected"));
        QTRY_COMPARE(hostResponses.size(), 1);
        QVERIFY(!hostResponses.at(0).at(0).toJsonObject()["error"].toObject().isEmpty());
        QCOMPARE(session.turnStatus(), QStringLiteral("interrupted"));
        QTest::qWait(50);
        QCOMPARE(server.count("command", "chat_message"), 1);
        session.resumeConnection();
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("connected"));
        session.applyEvent({{"type", "rpc_response"}, {"request_id", "reconnect-rpc"},
                            {"result", QJsonObject{{"text", "stale"}}}});
        QCOMPARE(hostResponses.size(), 1);
        QVERIFY(session.sendHostRequest("generate_text", {{"prompt", "Retry"}}, "reconnect-rpc"));
        QTRY_COMPARE(server.count("command", "generate_text"), 2);
        server.emitEvent({{"type", "rpc_response"}, {"request_id", "reconnect-rpc"},
                          {"result", QJsonObject{{"text", "fresh"}}}});
        QTRY_COMPARE(hostResponses.size(), 2);
        QCOMPARE(hostResponses.at(1).at(0).toJsonObject()["result"].toObject()["text"].toString(),
                 QStringLiteral("fresh"));
    }
    // Study 20: the server refuses a turn with no model and keeps nothing, so
    // the question stays in the composer and the key dialog opens instead.
    void sendWithNoUsableModelKeepsTheQuestion() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        QSignalSpy setup(&session, &ChatSession::providerSetupRequested);
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(!session.historyLoading());
        QTRY_VERIFY(session.modelCatalog()->loaded() && !session.modelCatalog()->loading());
        session.setDraft("What is the capital of France?");
        session.send();
        QCOMPARE(setup.size(), 1);
        QCOMPARE(session.draft(), QStringLiteral("What is the capital of France?"));
        QTest::qWait(100);
        QCOMPARE(server.count("command", "chat_message"), 0);
    }
    // Study 20: the "Chat message processing started" acknowledgement has no
    // type and showed as an "unknown" card holding JSON.
    void commandAcknowledgementIsNotAMessage() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(!session.historyLoading());
        server.emitEvent({{"chat_seq", 1}, {"message", "Chat message processing started"}, {"thread_id", ThreadId}});
        server.emitEvent({{"type", "chunk"}, {"chat_seq", 2}, {"thread_id", ThreadId}, {"content", "Paris"}, {"done", true}});
        QTRY_COMPARE(session.messages()->rowCount(), 1);
        QVERIFY(session.error().isEmpty());
    }
    // Edit rewinds the thread on the server, drops the replaced turns from the
    // view and sends the edited prompt. The versions the server reports put a
    // switcher on the first message after the fork.
    void editRewindsSendsAndShowsVersions() {
        ChatServer server;
        // Newest first, as messages.list answers with reverse set.
        server.history = QJsonArray{
            QJsonObject{{"id", "reply"}, {"role", "assistant"}, {"content", "A Quiet Harbour"}},
            QJsonObject{{"id", "prompt"}, {"role", "user"}, {"content", QJsonArray{QJsonObject{{"type", "text"}, {"text", "Draft a title"}},
                QJsonObject{{"type", "image_url"}, {"image", QJsonObject{{"uri", "asset://brief"}}}}}}}};
        server.rewound = QJsonArray{"prompt", "reply"};
        server.forks = QJsonArray{QJsonObject{{"after", ""}, {"first_message_id", "prompt"},
            {"versions", QJsonArray{"older", QJsonValue::Null}}, {"active", 1}}};
        QVERIFY(server.listen());
        ChatSession session;
        QSignalSpy versionsChanged(&session, &ChatSession::versionsChanged);
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_COMPARE(session.messages()->rowCount(), 2);
        QTRY_VERIFY(session.versions().contains("prompt"));
        QCOMPARE(session.versions()["prompt"].toMap()["index"].toInt(), 2);
        QCOMPARE(session.versions()["prompt"].toMap()["count"].toInt(), 2);
        QVERIFY(versionsChanged.size() > 0);
        session.setProvider("test-provider");
        session.setModel("test-model");
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("connected"));
        session.resendFrom("prompt", "Draft a shorter title");
        QTRY_COMPARE(server.count("command", "chat_message"), 1);
        const auto rewind = std::find_if(server.requests.cbegin(), server.requests.cend(),
                                         [](const auto& request) { return request.contains("/trpc/messages.rewind"); });
        QVERIFY(rewind != server.requests.cend());
        QVERIFY(rewind->contains("prompt"));
        const auto sent = *std::find_if(server.frames.cbegin(), server.frames.cend(), [](const auto& frame) { return frame["command"] == "chat_message"; });
        const auto content = sent["data"].toObject()["content"].toArray();
        QCOMPARE(content.size(), 2);
        QCOMPARE(content[0].toObject()["text"].toString(), QStringLiteral("Draft a shorter title"));
        QCOMPARE(content[1].toObject()["type"].toString(), QStringLiteral("image_url"));
        // The rewound rows left; only the edited prompt shows.
        QCOMPARE(session.messages()->rowCount(), 1);
        QCOMPARE(session.turnStatus(), QStringLiteral("loading"));
        // A second Edit while the turn runs does nothing.
        session.resendFrom(sent["data"].toObject()["id"].toString(), "Again");
        QTest::qWait(100);
        QCOMPARE(server.count("command", "chat_message"), 1);
    }
    // useThreadVersions isPending: a second click on a version arrow before
    // the switch answers sends nothing, so it cannot fail as "not found".
    void versionSwitchIgnoresASecondClickInFlight() {
        ChatServer server;
        server.history = QJsonArray{
            QJsonObject{{"id", "reply"}, {"role", "assistant"}, {"content", "A Quiet Harbour"}},
            QJsonObject{{"id", "prompt"}, {"role", "user"}, {"content", "Draft a title"}}};
        server.forks = QJsonArray{QJsonObject{{"after", ""}, {"first_message_id", "prompt"},
            {"versions", QJsonArray{"older", QJsonValue::Null}}, {"active", 1}}};
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(session.versions().contains("prompt"));
        session.selectVersion("prompt", 1);
        session.selectVersion("prompt", 1);
        const auto switches = [&] {
            return std::count_if(server.requests.cbegin(), server.requests.cend(),
                                 [](const auto& request) { return request.contains("/trpc/messages.switchVersion"); });
        };
        QTRY_COMPARE(switches(), 1);
        QTest::qWait(100);
        QCOMPARE(switches(), 1);
    }
    void retryLatestSendsTheLastPromptAgain() {
        ChatServer server;
        // messages.list is asked for newest first and the client flips it.
        server.history = QJsonArray{
            QJsonObject{{"id", "latest"}, {"role", "assistant"}, {"content", "Second answer"}},
            QJsonObject{{"id", "second"}, {"role", "user"}, {"content", "Two"}},
            QJsonObject{{"id", "answer"}, {"role", "assistant"}, {"content", "First answer"}},
            QJsonObject{{"id", "first"}, {"role", "user"}, {"content", "One"}}};
        server.rewound = QJsonArray{"second", "latest"};
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_COMPARE(session.messages()->rowCount(), 4);
        session.setProvider("test-provider");
        session.setModel("test-model");
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("connected"));
        session.retryLatest();
        QTRY_COMPARE(server.count("command", "chat_message"), 1);
        const auto sent = *std::find_if(server.frames.cbegin(), server.frames.cend(), [](const auto& frame) { return frame["command"] == "chat_message"; });
        QCOMPARE(sent["data"].toObject()["content"].toArray().first().toObject()["text"].toString(), QStringLiteral("Two"));
        QCOMPARE(session.messages()->rowCount(), 3);
    }
    // The server watches the folder of the project a connection has open. The
    // chat's open project is the selected thread's, sent right after the mode
    // acknowledgement on every connect and again when the selection moves to
    // another project.
    void openProjectFollowsTheSelectedThread() {
        constexpr auto First = "11111111111111111111111111111111";
        constexpr auto Second = "22222222222222222222222222222222";
        constexpr auto Loose = "33333333333333333333333333333333";
        ChatServer server;
        server.threads = QJsonArray{
            QJsonObject{{"id", First}, {"title", "First"}, {"project_id", "project-one"}, {"updated_at", "2026-02-01"}},
            QJsonObject{{"id", Second}, {"title", "Second"}, {"project_id", "project-two"}, {"updated_at", "2026-01-01"}},
            QJsonObject{{"id", Loose}, {"title", "Loose"}, {"project_id", QJsonValue::Null}, {"updated_at", "2025-12-01"}}};
        server.created = QJsonObject{{"id", ThreadId}, {"title", "Created"}, {"project_id", "project-three"}};
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(First));
        QTRY_COMPARE(server.openProjects(), (QStringList{"default", "project-one"}));
        QCOMPARE(server.frames.value(0)["command"].toString(), QStringLiteral("set_mode"));
        QCOMPARE(server.frames.value(1)["command"].toString(), QStringLiteral("set_open_project"));

        session.selectThread(Second);
        QTRY_COMPARE(server.openProjects().size(), 3);
        QCOMPARE(server.openProjects().last(), QStringLiteral("project-two"));
        session.selectThread(Second);
        session.selectThread(Loose);
        QTRY_COMPARE(server.openProjects().size(), 4);
        QCOMPARE(server.openProjects().last(), QStringLiteral("default"));
        session.selectThread(Second);
        QTRY_COMPARE(server.openProjects().size(), 5);
        QCOMPARE(server.openProjects().last(), QStringLiteral("project-two"));

        QVERIFY(server.peer);
        server.peer->close();
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("disconnected"));
        const auto reconnectedFrom = server.frames.size();
        session.resumeConnection();
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("connected"));
        QTRY_COMPARE(server.openProjects(reconnectedFrom), QStringList{"project-two"});
        QCOMPARE(server.frames.value(reconnectedFrom)["command"].toString(), QStringLiteral("set_mode"));
        QCOMPARE(server.frames.value(reconnectedFrom + 1)["command"].toString(), QStringLiteral("set_open_project"));

        session.createThread();
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_COMPARE(server.openProjects(reconnectedFrom), (QStringList{"project-two", "project-three"}));
        QTest::qWait(30);
        QCOMPARE(server.openProjects(reconnectedFrom).size(), 2);
    }
    void renameThreadUpdatesTheServerAndTheList() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        session.renameThread(ThreadId, "  Sister's visit  ");
        QTRY_COMPARE(session.threads()->data(session.threads()->index(0, 0), nt::chat::ThreadModel::TitleRole).toString(),
                     QStringLiteral("Sister's visit"));
        const auto update = std::find_if(server.requests.cbegin(), server.requests.cend(),
                                         [](const auto& request) { return request.contains("/trpc/threads.update"); });
        QVERIFY(update != server.requests.cend());
        QVERIFY(update->contains("Sister's visit"));
    }
    void documentProposalAndContextForwardingOverWebSocket() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("connected"));
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(!session.historyLoading());
        session.setProvider("test-provider");
        session.setModel("test-model");

        // Staged mode with top-level chat_source and nested ui_context document fields.
        session.setProperty("hostContext", QVariantMap{
            {"chat_source", "document_assistant"},
            {"ui_context", QVariantMap{
                {"focused", QVariantMap{{"type", "document"}, {"id", "doc-asset-1"}, {"title", "Spec.md"}}},
                {"selection", QVariantMap{{"text", "selected paragraph"}}},
                {"document_edit_mode", "staged"},
            }}});
        session.setDraft("Tighten the intro");
        session.send();
        QTRY_COMPARE(server.count("command", "chat_message"), 1);

        const auto stagedFrame = *std::find_if(server.frames.cbegin(), server.frames.cend(),
                                               [](const auto& frame) { return frame["command"] == "chat_message"; });
        const auto stagedUi = stagedFrame["data"].toObject()["ui_context"].toObject();
        QCOMPARE(stagedUi["source"].toString(), QStringLiteral("document_assistant"));
        QCOMPARE(stagedUi["document_edit_mode"].toString(), QStringLiteral("staged"));
        QCOMPARE(stagedUi["focused"].toObject()["type"].toString(), QStringLiteral("document"));
        QCOMPARE(stagedUi["focused"].toObject()["id"].toString(), QStringLiteral("doc-asset-1"));
        QCOMPARE(stagedUi["focused"].toObject()["title"].toString(), QStringLiteral("Spec.md"));
        QCOMPARE(stagedUi["selection"].toObject()["text"].toString(), QStringLiteral("selected paragraph"));
        QCOMPARE(stagedUi["open"].toArray().size(), 1);
        QCOMPARE(stagedUi["open"].toArray().at(0).toObject()["id"].toString(), QStringLiteral("doc-asset-1"));

        // Receive document_proposal frame over WebSocket.
        QSignalSpy proposals(&session, &ChatSession::documentProposalReceived);
        server.emitEvent({{"type", "document_proposal"},
                          {"proposal_id", "proposal-42"},
                          {"asset_id", "doc-asset-1"},
                          {"thread_id", ThreadId},
                          {"turn_id", "turn-99"},
                          {"base_content", "Old intro"},
                          {"proposed_content", "Tighter intro"},
                          {"chat_seq", 1}});
        QTRY_COMPARE(proposals.size(), 1);
        const auto received = proposals.at(0).at(0).toMap();
        QCOMPARE(received["proposal_id"].toString(), QStringLiteral("proposal-42"));
        QCOMPARE(received["asset_id"].toString(), QStringLiteral("doc-asset-1"));
        QCOMPARE(received["thread_id"].toString(), QString::fromLatin1(ThreadId));
        QCOMPARE(received["turn_id"].toString(), QStringLiteral("turn-99"));
        QCOMPARE(received["base_content"].toString(), QStringLiteral("Old intro"));
        QCOMPARE(received["proposed_content"].toString(), QStringLiteral("Tighter intro"));

        // Finish turn and switch to direct mode.
        server.emitEvent({{"type", "chunk"}, {"thread_id", ThreadId}, {"content", "Done"}, {"done", true}, {"chat_seq", 2}});
        QTRY_COMPARE(session.turnStatus(), QStringLiteral("idle"));
        QVERIFY(session.error().isEmpty());

        session.setProperty("hostContext", QVariantMap{
            {"ui_context", QVariantMap{
                {"source", "document_assistant"},
                {"focused", QVariantMap{{"type", "document"}, {"id", "doc-asset-1"}, {"title", "Spec.md"}}},
                {"document_edit_mode", "direct"},
            }}});
        session.setDraft("Apply directly");
        session.send();
        QTRY_COMPARE(server.count("command", "chat_message"), 2);
        const auto directFrame = server.frames.last();
        const auto directUi = directFrame["data"].toObject()["ui_context"].toObject();
        QCOMPARE(directUi["source"].toString(), QStringLiteral("document_assistant"));
        QCOMPARE(directUi["document_edit_mode"].toString(), QStringLiteral("direct"));
    }
    void beforeSendHookFlushesAbortsPreventsDoubleDispatchAndCancelsCleanly() {
        ChatServer server;
        QVERIFY(server.listen());
        auto session = std::make_unique<ChatSession>();
        session->connectToServer(server.url(), {});
        QTRY_COMPARE(session->connectionStatus(), QStringLiteral("connected"));
        QTRY_COMPARE(session->selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(!session->historyLoading());
        session->setProvider("test-provider");
        session->setModel("test-model");

        int hookCalls = 0;
        std::function<void(bool)> pendingDone;
        session->setBeforeSendHook([&](std::function<void(bool)> done) {
            ++hookCalls;
            pendingDone = std::move(done);
        });

        // First send triggers hook; a second send while pending does not double-invoke or dispatch.
        session->setDraft("First draft");
        session->send();
        session->send();
        QCOMPARE(hookCalls, 1);
        QVERIFY(pendingDone);
        QTest::qWait(30);
        QCOMPARE(server.count("command", "chat_message"), 0);
        QCOMPARE(session->draft(), QStringLiteral("First draft"));

        // Aborting with ok=false keeps the draft and allows a retry.
        auto firstDone = std::exchange(pendingDone, nullptr);
        firstDone(false);
        QTest::qWait(30);
        QCOMPARE(server.count("command", "chat_message"), 0);
        QCOMPARE(session->draft(), QStringLiteral("First draft"));

        // Retrying invokes the hook again; completing with ok=true dispatches once (duplicate ok ignored).
        session->send();
        QCOMPARE(hookCalls, 2);
        QVERIFY(pendingDone);
        auto secondDone = std::exchange(pendingDone, nullptr);
        secondDone(true);
        secondDone(true);
        QTRY_COMPARE(server.count("command", "chat_message"), 1);
        QCOMPARE(session->draft(), QString());

        server.emitEvent({{"type", "generation_stopped"}, {"thread_id", ThreadId}});
        QTRY_COMPARE(session->turnStatus(), QStringLiteral("idle"));

        // Disconnect cancels an in-flight beforeSend callback so a late ok=true does not dispatch.
        session->setDraft("Drop on disconnect");
        session->send();
        QCOMPARE(hookCalls, 3);
        auto disconnectedDone = std::exchange(pendingDone, nullptr);
        session->disconnectFromServer();
        disconnectedDone(true);
        QTest::qWait(30);
        QCOMPARE(server.count("command", "chat_message"), 1);

        // Reconnect, clear hook with nullptr, and verify immediate synchronous send.
        session->connectToServer(server.url(), {});
        QTRY_COMPARE(session->connectionStatus(), QStringLiteral("connected"));
        QTRY_COMPARE(session->selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(!session->historyLoading());
        session->setProvider("test-provider");
        session->setModel("test-model");
        session->setBeforeSendHook(nullptr);
        session->setDraft("No hook");
        session->send();
        QTRY_COMPARE(server.count("command", "chat_message"), 2);
        QCOMPARE(hookCalls, 3);

        server.emitEvent({{"type", "generation_stopped"}, {"thread_id", ThreadId}});
        QTRY_COMPARE(session->turnStatus(), QStringLiteral("idle"));

        // Destroying ChatSession while beforeSend is pending makes late callback a safe no-op.
        session->setBeforeSendHook([&](std::function<void(bool)> done) {
            ++hookCalls;
            pendingDone = std::move(done);
        });
        session->setDraft("Destroy mid-flush");
        session->send();
        QCOMPARE(hookCalls, 4);
        auto destroyedDone = std::exchange(pendingDone, nullptr);
        session.reset();
        destroyedDone(true);
        QTest::qWait(30);
        QCOMPARE(server.count("command", "chat_message"), 2);
    }
    void asyncSendPreservesNewerDraftAndAttachmentsAndRejectsOversizedPrompts() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("connected"));
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_VERIFY(!session.historyLoading());
        session.setProvider("test-provider");
        session.setModel("test-model");

        // ASTRA-NAT-APP-8: Typing a follow-up draft and adding a new attachment while
        // beforeSendHook is pending must survive when the earlier message dispatches.
        std::function<void(bool)> pendingDone;
        session.setBeforeSendHook([&](std::function<void(bool)> done) {
            pendingDone = std::move(done);
        });
        session.attachAsset({{"id", "asset-first"}, {"name", "first.png"}, {"content_type", "image/png"}});
        session.setDraft("First prompt");
        session.send();
        QVERIFY(pendingDone);

        session.setDraft("Follow-up prompt");
        session.attachAsset({{"id", "asset-second"}, {"name", "second.png"}, {"content_type", "image/png"}});

        auto done = std::exchange(pendingDone, nullptr);
        done(true);
        QTRY_COMPARE(server.count("command", "chat_message"), 1);
        QCOMPARE(session.draft(), QStringLiteral("Follow-up prompt"));
        QCOMPARE(session.attachments().size(), 1);
        QCOMPARE(session.attachments().first().toMap().value("assetId").toString(), QStringLiteral("asset-second"));

        // ASTRA-NAT-APP-9: Replacing/clearing beforeSendHook while pending unblocks future sends.
        server.emitEvent({{"type", "generation_stopped"}, {"thread_id", ThreadId}});
        QTRY_COMPARE(session.turnStatus(), QStringLiteral("idle"));
        session.send();
        QVERIFY(pendingDone);
        auto staleDone = std::exchange(pendingDone, nullptr);
        session.setBeforeSendHook(nullptr);
        staleDone(true);
        QTest::qWait(20);
        QCOMPARE(server.count("command", "chat_message"), 1);
        session.send();
        QTRY_COMPARE(server.count("command", "chat_message"), 2);

        // ASTRA-NAT-APP-10: Drafts > 64 KiB are preserved without silent truncation, and
        // oversized messages exceeding the transport byte limit are rejected with draft kept.
        server.emitEvent({{"type", "generation_stopped"}, {"thread_id", ThreadId}});
        QTRY_COMPARE(session.turnStatus(), QStringLiteral("idle"));
        const QString longDraft(70 * 1024, QLatin1Char('a'));
        session.setDraft(longDraft);
        QCOMPARE(session.draft().size(), 70 * 1024);

        session.setMaxMessageBytesForTest(1024);
        session.send();
        QCOMPARE(server.count("command", "chat_message"), 2);
        QVERIFY(!session.error().isEmpty());
        QCOMPARE(session.draft().size(), 70 * 1024);

        session.setMaxMessageBytesForTest(ChatSession::kDefaultMaxMessageBytes);
        session.send();
        QTRY_COMPARE(server.count("command", "chat_message"), 3);
    }
    void generateTextRpcSuccessErrorCancelAndDisconnectCleanup() {
        ChatServer server;
        QVERIFY(server.listen());
        ChatSession session;
        QSignalSpy generated(&session, &ChatSession::textGenerated);

        // Disconnected call returns empty id and emits nothing.
        QCOMPARE(session.generateText("openai", "gpt-4o", "sys", {}), QString());
        QCOMPARE(generated.size(), 0);

        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("connected"));

        const QVariantList messages{
            QVariantMap{{"role", "user"}, {"content", "Rewrite this sentence."}}};
        const QString reqOk = session.generateText("openai", "gpt-4o", "Be concise.", messages, 1500);
        QVERIFY(!reqOk.isEmpty());
        QTRY_COMPARE(server.count("command", "generate_text"), 1);

        const auto sent = *std::find_if(server.frames.cbegin(), server.frames.cend(),
                                        [](const auto& frame) { return frame["command"] == "generate_text"; });
        QCOMPARE(sent["request_id"].toString(), reqOk);
        const auto data = sent["data"].toObject();
        QCOMPARE(data["provider"].toString(), QStringLiteral("openai"));
        QCOMPARE(data["model"].toString(), QStringLiteral("gpt-4o"));
        QCOMPARE(data["system"].toString(), QStringLiteral("Be concise."));
        QCOMPARE(data["max_tokens"].toInt(), 1500);
        QCOMPARE(data["messages"].toArray().size(), 1);
        QCOMPARE(data["messages"].toArray().at(0).toObject()["role"].toString(), QStringLiteral("user"));
        QCOMPARE(data["messages"].toArray().at(0).toObject()["content"].toString(), QStringLiteral("Rewrite this sentence."));

        // Matching rpc_response emits textGenerated and cleans up request id.
        server.emitEvent({{"type", "rpc_response"}, {"request_id", reqOk}, {"command", "generate_text"},
                          {"result", QJsonObject{{"text", "Concise rewrite."}, {"data", QJsonValue::Null}}}});
        QTRY_COMPARE(generated.size(), 1);
        QCOMPARE(generated.at(0).at(0).toString(), reqOk);
        QCOMPARE(generated.at(0).at(1).toString(), QStringLiteral("Concise rewrite."));
        QCOMPARE(generated.at(0).at(2).toString(), QString());

        // Duplicate response for completed request is ignored.
        server.emitEvent({{"type", "rpc_response"}, {"request_id", reqOk},
                          {"result", QJsonObject{{"text", "Duplicate"}}}});
        QTest::qWait(30);
        QCOMPARE(generated.size(), 1);

        // Error rpc_response surfaces error text.
        const QString reqErr = session.generateText("openai", "gpt-4o", "", messages);
        QVERIFY(!reqErr.isEmpty());
        QTRY_COMPARE(server.count("command", "generate_text"), 2);
        const auto errFrame = server.frames.last();
        QCOMPARE(errFrame["data"].toObject()["max_tokens"].toInt(), 2000);
        server.emitEvent({{"type", "rpc_response"}, {"request_id", reqErr}, {"command", "generate_text"},
                          {"error", QJsonObject{{"code", "PROVIDER_ERROR"}, {"message", "Rate limit exceeded"}}}});
        QTRY_COMPARE(generated.size(), 2);
        QCOMPARE(generated.at(1).at(0).toString(), reqErr);
        QCOMPARE(generated.at(1).at(1).toString(), QString());
        QCOMPARE(generated.at(1).at(2).toString(), QStringLiteral("Rate limit exceeded"));

        // Cancelled request ignores subsequent response.
        const QString reqCancel = session.generateText("openai", "gpt-4o", "", messages);
        QVERIFY(!reqCancel.isEmpty());
        QTRY_COMPARE(server.count("command", "generate_text"), 3);
        session.cancelGenerateText(reqCancel);
        server.emitEvent({{"type", "rpc_response"}, {"request_id", reqCancel},
                          {"result", QJsonObject{{"text", "Late reply"}}}});
        QTest::qWait(30);
        QCOMPARE(generated.size(), 2);

        // Abrupt disconnect fails pending requests and clears them.
        const QString reqDrop = session.generateText("openai", "gpt-4o", "", messages);
        QVERIFY(!reqDrop.isEmpty());
        QTRY_COMPARE(server.count("command", "generate_text"), 4);
        QVERIFY(server.peer);
        server.peer->close();
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("disconnected"));
        QTRY_COMPARE(generated.size(), 3);
        QCOMPARE(generated.at(2).at(0).toString(), reqDrop);
        QCOMPARE(generated.at(2).at(1).toString(), QString());
        QVERIFY(!generated.at(2).at(2).toString().isEmpty());

        // Late response after disconnect is ignored.
        session.applyEvent({{"type", "rpc_response"}, {"request_id", reqDrop},
                            {"result", QJsonObject{{"text", "stale"}}}});
        QCOMPARE(generated.size(), 3);
    }

    // ASTRA-R2-NAT-1: An oversized edited prompt submitted via resendFrom() must fail
    // size validation BEFORE calling messages.rewind, preserving conversation history.
    void oversizedResendFromRejectsBeforeRewind() {
        ChatServer server;
        server.history = QJsonArray{
            QJsonObject{{"id", "reply"}, {"role", "assistant"}, {"content", "A Quiet Harbour"}},
            QJsonObject{{"id", "prompt"}, {"role", "user"}, {"content", "Draft a title"}}};
        server.rewound = QJsonArray{"prompt", "reply"};
        QVERIFY(server.listen());
        ChatSession session;
        session.setMaxMessageBytesForTest(512);
        session.connectToServer(server.url(), {});
        QTRY_COMPARE(session.selectedThreadId(), QString::fromLatin1(ThreadId));
        QTRY_COMPARE(session.messages()->rowCount(), 2);
        session.setProvider("test-provider");
        session.setModel("test-model");
        QTRY_COMPARE(session.connectionStatus(), QStringLiteral("connected"));

        const QString hugeEdit(600, QLatin1Char('x'));
        QVERIFY(!session.resendFrom("prompt", hugeEdit));
        QVERIFY(session.error().contains(QStringLiteral("too large")));
        QCOMPARE(session.turnStatus(), QStringLiteral("idle"));
        QCOMPARE(session.messages()->rowCount(), 2);
        QTest::qWait(50);
        const bool calledRewind = std::any_of(
            server.requests.cbegin(), server.requests.cend(),
            [](const auto& request) { return request.contains("/trpc/messages.rewind"); });
        QVERIFY(!calledRewind);
        QCOMPARE(server.count("command", "chat_message"), 0);
    }
};
QTEST_MAIN(TransportTests)
#include "TransportTests.moc"
