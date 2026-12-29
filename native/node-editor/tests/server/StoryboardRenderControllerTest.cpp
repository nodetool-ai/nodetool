#include "server/StoryDocumentSource.h"
#include "server/StoryboardMediaBrowser.h"
#include "server/StoryboardRenderController.h"

#include <nodetool/core/lane.h>
#include <nodetool/documents/fake.h>

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QSignalSpy>
#include <QWebSocket>
#include <QWebSocketServer>
#include <QtTest>

using namespace nodetool::node_editor;
namespace docs = nodetool::documents;

namespace {

const QString kBoardId = QStringLiteral("board-1");
const QString kShotId = QStringLiteral("123456789abc00000000000000000001");
const QString kAmbiguousShotId = QStringLiteral("123456789abc00000000000000000002");

QJsonObject sampleBoard(bool withKeyframe = false, bool withTwoVersions = false, bool withAmbiguous = false) {
    QJsonObject shot{
        {QStringLiteral("id"), kShotId},
        {QStringLiteral("index"), 0},
        {QStringLiteral("scene_id"), QStringLiteral("scene-1")},
        {QStringLiteral("slug"), QStringLiteral("Arrival")},
        {QStringLiteral("action"), QStringLiteral("A lone astronaut steps onto red dust")},
        {QStringLiteral("motion"), QStringLiteral("Slow dolly forward")},
        {QStringLiteral("duration_seconds"), 4.0},
        {QStringLiteral("render_mode"), QStringLiteral("keyframe")},
        {QStringLiteral("status"), withKeyframe ? QStringLiteral("keyframe_ready") : QStringLiteral("planned")},
        {QStringLiteral("camera"),
         QJsonObject{{QStringLiteral("framing"), QStringLiteral("wide")},
                     {QStringLiteral("angle"), QStringLiteral("low angle")},
                     {QStringLiteral("lens"), QStringLiteral("35mm")},
                     {QStringLiteral("movement"), QStringLiteral("dolly in")},
                     {QStringLiteral("equipment"), QStringLiteral("steadicam")}}},
        {QStringLiteral("production"),
         QJsonObject{{QStringLiteral("local_direction"), QStringLiteral("Keep horizon steady.")}}},
    };
    if (withKeyframe) {
        const QJsonObject take0{{QStringLiteral("type"), QStringLiteral("image")},
                                {QStringLiteral("asset_id"), QStringLiteral("still-v0")},
                                {QStringLiteral("uri"), QStringLiteral("asset://still-v0")}};
        const QJsonObject take1{{QStringLiteral("type"), QStringLiteral("image")},
                                {QStringLiteral("asset_id"), QStringLiteral("still-v1")},
                                {QStringLiteral("uri"), QStringLiteral("asset://still-v1")}};
        shot.insert(QStringLiteral("keyframe"), withTwoVersions ? take1 : take0);
        shot.insert(QStringLiteral("keyframe_versions"), withTwoVersions ? QJsonArray{take0, take1} : QJsonArray{take0});
    }
    QJsonArray shots{shot};
    if (withAmbiguous) {
        shots.append(QJsonObject{{QStringLiteral("id"), kAmbiguousShotId},
                                 {QStringLiteral("index"), 1},
                                 {QStringLiteral("action"), QStringLiteral("Second shot")}});
    }
    return QJsonObject{
        {QStringLiteral("id"), kBoardId},
        {QStringLiteral("name"), QStringLiteral("Mars Film")},
        {QStringLiteral("updatedAt"), QStringLiteral("r0")},
        {QStringLiteral("document"),
         QJsonObject{
             {QStringLiteral("aspectRatio"), QStringLiteral("16:9")},
             {QStringLiteral("style"), QStringLiteral("cinematic film grain")},
             {QStringLiteral("screenplay"),
              QJsonObject{{QStringLiteral("scenes"),
                           QJsonArray{QJsonObject{{QStringLiteral("id"), QStringLiteral("scene-1")},
                                                  {QStringLiteral("lighting"), QStringLiteral("golden hour")}}}}}},
             {QStringLiteral("shots"), shots},
         }},
    };
}

QJsonObject imageModel() {
    return QJsonObject{{QStringLiteral("id"), QStringLiteral("flux-pro")},
                       {QStringLiteral("provider"), QStringLiteral("fal_ai")},
                       {QStringLiteral("supported_tasks"), QJsonArray{QStringLiteral("text_to_image")}}};
}

QJsonObject videoModel() {
    return QJsonObject{{QStringLiteral("id"), QStringLiteral("kling-standard")},
                       {QStringLiteral("provider"), QStringLiteral("fal_ai")},
                       {QStringLiteral("supported_tasks"), QJsonArray{QStringLiteral("image_to_video")}}};
}

} // namespace

class StoryboardRenderControllerTest final : public QObject {
    Q_OBJECT
    std::shared_ptr<docs::fake::DocumentServer> m_docServer;
    std::shared_ptr<docs::Documents> m_documents;

private slots:
    void init() {
        m_docServer = std::make_shared<docs::fake::DocumentServer>();
        docs::DocumentGrants grants;
        grants.ownerId = "u1";
        grants.readDocuments = {docs::DocumentKind::Storyboard};
        grants.writeDocuments = {docs::DocumentKind::Storyboard};
        m_documents = docs::fake::make({std::make_shared<nodetool::Lane>(1), "fake", m_docServer}, grants);
    }

    void cleanup() {
        (void)m_documents->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        m_documents.reset();
    }

    void disconnectedDegradesGracefully() {
        StoryboardRenderController renders;
        QSignalSpy stateSpy(&renders, &StoryboardRenderController::stateChanged);
        renders.render(sampleBoard(), kShotId, QStringLiteral("image"), imageModel());
        QCOMPARE(renders.state(), QStringLiteral("failed"));
        QVERIFY(!renders.busy());
        QVERIFY(renders.error().contains(QStringLiteral("Connect"), Qt::CaseInsensitive));
        QVERIFY(stateSpy.size() >= 1);

        renders.accept(sampleBoard(true, true), kShotId, QStringLiteral("image"), 0);
        QCOMPARE(renders.state(), QStringLiteral("failed"));
        QVERIFY(renders.error().contains(QStringLiteral("Connect"), Qt::CaseInsensitive));
    }

    void promptCompilesStillAndClipDescriptions() {
        StoryboardRenderController renders;
        const auto board = sampleBoard(true);
        const auto doc = board.value(QStringLiteral("document")).toObject();
        const auto shot = doc.value(QStringLiteral("shots")).toArray().first().toObject();

        const QString stillPrompt = renders.prompt(doc, shot, QStringLiteral("image"));
        QVERIFY(stillPrompt.contains(QStringLiteral("lone astronaut")));
        QVERIFY(stillPrompt.contains(QStringLiteral("wide shot")));
        QVERIFY(stillPrompt.contains(QStringLiteral("low angle")));
        QVERIFY(stillPrompt.contains(QStringLiteral("35mm lens")));
        QVERIFY(stillPrompt.contains(QStringLiteral("golden hour")));
        QVERIFY(stillPrompt.contains(QStringLiteral("cinematic film grain")));

        const QString clipPrompt = renders.prompt(doc, shot, QStringLiteral("video"));
        QVERIFY(clipPrompt.contains(QStringLiteral("Slow dolly forward")));
        QVERIFY(clipPrompt.contains(QStringLiteral("dolly in")));
        QVERIFY(clipPrompt.contains(QStringLiteral("steadicam")));
        QVERIFY(clipPrompt.contains(QStringLiteral("Keep horizon steady.")));
    }

    void validatesShotAndModelBeforeStarting() {
        StoryboardRenderController renders;
        renders.setDocumentsForTest(m_documents);
        renders.setEndpointForTest(QUrl(QStringLiteral("http://127.0.0.1:9")));

        renders.render(sampleBoard(), kShotId, QStringLiteral("image"), {});
        QCOMPARE(renders.state(), QStringLiteral("failed"));
        QVERIFY(renders.error().contains(QStringLiteral("model"), Qt::CaseInsensitive));

        renders.render(sampleBoard(false, false, true), kShotId.left(12), QStringLiteral("image"), imageModel());
        QCOMPARE(renders.state(), QStringLiteral("failed"));
        QVERIFY(renders.error().contains(QStringLiteral("ambiguous"), Qt::CaseInsensitive));

        // Keyframe video mode requires an existing keyframe still.
        renders.render(sampleBoard(false), kShotId, QStringLiteral("video"), videoModel());
        QCOMPARE(renders.state(), QStringLiteral("failed"));
        QVERIFY(renders.error().contains(QStringLiteral("still"), Qt::CaseInsensitive));

        // Model that lacks text_to_image is rejected for still renders.
        renders.render(sampleBoard(), kShotId, QStringLiteral("image"), videoModel());
        QCOMPARE(renders.state(), QStringLiteral("failed"));
        QVERIFY(renders.error().contains(QStringLiteral("text_to_image")));
    }

    void rendersStillOverWebSocketAndAdoptsSavedBoard() {
        const auto initial = sampleBoard();
        m_docServer->put(docs::DocumentKind::Storyboard, kBoardId.toStdString(),
                         QJsonDocument(initial).toJson(QJsonDocument::Compact).toStdString());

        QWebSocketServer wsServer(QStringLiteral("storyboard-test"), QWebSocketServer::NonSecureMode);
        QVERIFY(wsServer.listen(QHostAddress::LocalHost));
        QList<QJsonObject> receivedCommands;
        auto *receivedCommandsPtr = &receivedCommands;
        auto *wsServerPtr = &wsServer;
        connect(&wsServer, &QWebSocketServer::newConnection, &wsServer, [wsServerPtr, receivedCommandsPtr] {
            auto *peer = wsServerPtr->nextPendingConnection();
            peer->setParent(wsServerPtr);
            connect(peer, &QWebSocket::textMessageReceived, peer, [peer, receivedCommandsPtr](const QString &msg) {
                const auto obj = QJsonDocument::fromJson(msg.toUtf8()).object();
                receivedCommandsPtr->append(obj);
                const QString cmd = obj.value(QStringLiteral("command")).toString();
                if (cmd == QLatin1String("set_mode")) {
                    peer->sendTextMessage(QStringLiteral(R"({"message":"Mode set to text"})"));
                } else if (cmd == QLatin1String("generate_media")) {
                    const QString reqId = obj.value(QStringLiteral("request_id")).toString();
                    peer->sendTextMessage(QString::fromUtf8(QJsonDocument(QJsonObject{
                        {QStringLiteral("type"), QStringLiteral("generation_progress")},
                        {QStringLiteral("request_id"), reqId},
                        {QStringLiteral("progress"), 0.5},
                    }).toJson(QJsonDocument::Compact)));
                    peer->sendTextMessage(QString::fromUtf8(QJsonDocument(QJsonObject{
                        {QStringLiteral("type"), QStringLiteral("rpc_response")},
                        {QStringLiteral("request_id"), reqId},
                        {QStringLiteral("result"),
                         QJsonObject{{QStringLiteral("asset_ids"), QJsonArray{QStringLiteral("still-generated-1")}}}},
                    }).toJson(QJsonDocument::Compact)));
                }
            });
        });

        StoryDocumentSource source(QStringLiteral("storyboards"));
        source.setDocuments(m_documents);
        QVERIFY(source.load(kBoardId));
        QTRY_VERIFY(!source.busy());

        StoryboardRenderController renders;
        renders.setDocumentsForTest(m_documents);
        renders.setStorySource(&source);
        renders.setEndpointForTest(QUrl(QStringLiteral("http://127.0.0.1:%1").arg(wsServer.serverPort())));

        QSignalSpy savedSpy(&renders, &StoryboardRenderController::saved);
        QSignalSpy progressSpy(&renders, &StoryboardRenderController::progressChanged);

        renders.render(QJsonObject::fromVariantMap(source.result().toMap()), kShotId, QStringLiteral("image"), imageModel());
        QTRY_COMPARE_WITH_TIMEOUT(renders.state(), QStringLiteral("completed"), 5000);
        QVERIFY(!renders.busy());
        QVERIFY(renders.error().isEmpty());
        QCOMPARE(savedSpy.size(), 1);
        QVERIFY(progressSpy.size() >= 1);

        const auto adopted = QJsonObject::fromVariantMap(source.result().toMap());
        QCOMPARE(adopted.value(QStringLiteral("updatedAt")).toString(), QStringLiteral("r1"));
        const auto shot = adopted.value(QStringLiteral("document")).toObject()
                              .value(QStringLiteral("shots")).toArray().first().toObject();
        QCOMPARE(shot.value(QStringLiteral("status")).toString(), QStringLiteral("keyframe_ready"));
        QCOMPARE(shot.value(QStringLiteral("keyframe")).toObject().value(QStringLiteral("asset_id")).toString(),
                 QStringLiteral("still-generated-1"));
        QCOMPARE(shot.value(QStringLiteral("keyframe_versions")).toArray().size(), 1);
    }

    void rendersClipWithRecoveryPollingAndAcceptsTake() {
        auto initial = QJsonDocument(sampleBoard(true, true)).toJson(QJsonDocument::Compact);
        const QByteArray ordered = R"("document":{"extension":{"z":9007199254740993,"a":1e-7},)";
        initial.replace(R"("document":{)", ordered);
        QVERIFY(initial.contains(ordered));
        m_docServer->put(docs::DocumentKind::Storyboard, kBoardId.toStdString(), initial.toStdString());

        QWebSocketServer wsServer(QStringLiteral("storyboard-poll-test"), QWebSocketServer::NonSecureMode);
        QVERIFY(wsServer.listen(QHostAddress::LocalHost));
        QString generatedReqId;
        bool droppedOnce = false;
        auto *generatedReqIdPtr = &generatedReqId;
        auto *droppedOncePtr = &droppedOnce;
        auto *wsServerPtr = &wsServer;
        connect(&wsServer, &QWebSocketServer::newConnection, &wsServer, [wsServerPtr, generatedReqIdPtr, droppedOncePtr] {
            auto *peer = wsServerPtr->nextPendingConnection();
            peer->setParent(wsServerPtr);
            connect(peer, &QWebSocket::textMessageReceived, peer, [peer, generatedReqIdPtr, droppedOncePtr](const QString &msg) {
                const auto obj = QJsonDocument::fromJson(msg.toUtf8()).object();
                const QString cmd = obj.value(QStringLiteral("command")).toString();
                if (cmd == QLatin1String("set_mode")) {
                    peer->sendTextMessage(QStringLiteral(R"({"message":"Mode set to text"})"));
                } else if (cmd == QLatin1String("generate_media")) {
                    *generatedReqIdPtr = obj.value(QStringLiteral("request_id")).toString();
                    // Verify keyframe source_asset_id was included in the image_to_video request.
                    QCOMPARE(obj.value(QStringLiteral("data")).toObject().value(QStringLiteral("source_asset_id")).toString(),
                             QStringLiteral("still-v1"));
                    if (!*droppedOncePtr) {
                        *droppedOncePtr = true;
                        peer->close();
                    }
                } else if (cmd == QLatin1String("lookup_generations")) {
                    const QString lookupId = obj.value(QStringLiteral("request_id")).toString();
                    peer->sendTextMessage(QString::fromUtf8(QJsonDocument(QJsonObject{
                        {QStringLiteral("type"), QStringLiteral("rpc_response")},
                        {QStringLiteral("request_id"), lookupId},
                        {QStringLiteral("result"),
                         QJsonObject{{QStringLiteral("generations"),
                                      QJsonArray{QJsonObject{
                                          {QStringLiteral("request_id"), *generatedReqIdPtr},
                                          {QStringLiteral("status"), QStringLiteral("completed")},
                                          {QStringLiteral("asset_ids"), QJsonArray{QStringLiteral("clip-generated-1")}},
                                      }}}}},
                    }).toJson(QJsonDocument::Compact)));
                }
            });
        });

        StoryDocumentSource source(QStringLiteral("storyboards"));
        source.setDocuments(m_documents);
        QVERIFY(source.load(kBoardId));
        QTRY_VERIFY(!source.busy());

        StoryboardRenderController renders;
        renders.setDocumentsForTest(m_documents);
        renders.setStorySource(&source);
        renders.setPollIntervalForTest(50);
        renders.setEndpointForTest(QUrl(QStringLiteral("http://127.0.0.1:%1").arg(wsServer.serverPort())));

        renders.render(QJsonObject::fromVariantMap(source.result().toMap()), kShotId, QStringLiteral("video"), videoModel());
        QTRY_COMPARE_WITH_TIMEOUT(renders.state(), QStringLiteral("completed"), 5000);
        QVERIFY(droppedOnce);

        const auto savedBytes = [this] {
            return QByteArray::fromStdString(m_docServer->body(docs::DocumentKind::Storyboard, kBoardId.toStdString()));
        };
        QVERIFY(savedBytes().contains(ordered));
        auto afterClip = QJsonObject::fromVariantMap(source.result().toMap());
        const auto shotAfterClip = afterClip.value(QStringLiteral("document")).toObject()
                                       .value(QStringLiteral("shots")).toArray().first().toObject();
        QCOMPARE(shotAfterClip.value(QStringLiteral("status")).toString(), QStringLiteral("rendered"));
        QCOMPARE(shotAfterClip.value(QStringLiteral("clip")).toObject().value(QStringLiteral("asset_id")).toString(),
                 QStringLiteral("clip-generated-1"));

        // Accept earlier still take index 0 using exact 12-hex prefix.
        // A QML caller may return a rounded copy of the loaded document.
        auto projection = afterClip.value("document").toObject();
        projection.insert("extension", QJsonObject{{"z", 9007199254740992.0}, {"a", 1e-7}});
        afterClip.insert("document", projection);
        renders.accept(afterClip, kShotId.left(12), QStringLiteral("image"), 0);
        QTRY_COMPARE_WITH_TIMEOUT(renders.state(), QStringLiteral("completed"), 5000);
        QVERIFY(savedBytes().contains(ordered));
        QVERIFY(!source.documentBytes().isEmpty());
        QVERIFY(savedBytes().contains(source.documentBytes()));
        const auto afterAccept = QJsonObject::fromVariantMap(source.result().toMap());
        const auto shotAfterAccept = afterAccept.value(QStringLiteral("document")).toObject()
                                         .value(QStringLiteral("shots")).toArray().first().toObject();
        QCOMPARE(shotAfterAccept.value(QStringLiteral("keyframe")).toObject().value(QStringLiteral("asset_id")).toString(),
                 QStringLiteral("still-v0"));
    }

    void cancelSendsCancelCommandAndStops() {
        const auto initial = sampleBoard();
        m_docServer->put(docs::DocumentKind::Storyboard, kBoardId.toStdString(),
                         QJsonDocument(initial).toJson(QJsonDocument::Compact).toStdString());

        QWebSocketServer wsServer(QStringLiteral("storyboard-cancel-test"), QWebSocketServer::NonSecureMode);
        QVERIFY(wsServer.listen(QHostAddress::LocalHost));
        QString startedReqId;
        QString cancelledReqId;
        auto *startedReqIdPtr = &startedReqId;
        auto *cancelledReqIdPtr = &cancelledReqId;
        auto *wsServerPtr = &wsServer;
        connect(&wsServer, &QWebSocketServer::newConnection, &wsServer, [wsServerPtr, startedReqIdPtr, cancelledReqIdPtr] {
            auto *peer = wsServerPtr->nextPendingConnection();
            peer->setParent(wsServerPtr);
            connect(peer, &QWebSocket::textMessageReceived, peer, [peer, startedReqIdPtr, cancelledReqIdPtr](const QString &msg) {
                const auto obj = QJsonDocument::fromJson(msg.toUtf8()).object();
                const QString cmd = obj.value(QStringLiteral("command")).toString();
                if (cmd == QLatin1String("set_mode")) {
                    peer->sendTextMessage(QStringLiteral(R"({"message":"Mode set to text"})"));
                } else if (cmd == QLatin1String("generate_media")) {
                    *startedReqIdPtr = obj.value(QStringLiteral("request_id")).toString();
                } else if (cmd == QLatin1String("cancel_generation")) {
                    const auto ids = obj.value(QStringLiteral("data")).toObject()
                                         .value(QStringLiteral("request_ids")).toArray();
                    if (!ids.isEmpty()) { *cancelledReqIdPtr = ids.first().toString(); }
                }
            });
        });

        StoryboardRenderController renders;
        renders.setDocumentsForTest(m_documents);
        renders.setPollIntervalForTest(60000);
        renders.setEndpointForTest(QUrl(QStringLiteral("http://127.0.0.1:%1").arg(wsServer.serverPort())));

        renders.render(initial, kShotId, QStringLiteral("image"), imageModel());
        QTRY_VERIFY_WITH_TIMEOUT(!startedReqId.isEmpty(), 5000);
        QCOMPARE(renders.state(), QStringLiteral("rendering"));
        QVERIFY(renders.busy());

        renders.cancel();
        QCOMPARE(renders.state(), QStringLiteral("cancelled"));
        QVERIFY(!renders.busy());
        QTRY_COMPARE_WITH_TIMEOUT(cancelledReqId, startedReqId, 5000);
    }
};

QTEST_GUILESS_MAIN(StoryboardRenderControllerTest)
#include "StoryboardRenderControllerTest.moc"
