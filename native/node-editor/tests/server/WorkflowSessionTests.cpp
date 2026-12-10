#include "../support/MsgPack.h"
#include <QWebSocket>
#include "../../src/server/WorkflowSession.h"
#include "../../src/host/EditorHost.h"
#include "AccountJobs.h"
#include "../../src/server/CatalogSource.h"
#include <QTemporaryDir>
#include <QJsonArray>
#include <QJsonDocument>
#include <QTcpServer>
#include <QTcpSocket>
#include <QNetworkReply>
#include <QWebSocketServer>
#include <QtTest>
using namespace nodetool::node_editor;
namespace {
// Every socket open sends the open-project signal, which
// openProjectGoesWithEverySocketOpen checks. The run tests record the rest.
bool openProjectSignal(const QJsonObject &command) { return command["command"] == "set_open_project"; }
}
class Tests : public QObject {
  Q_OBJECT
private slots:
    void catalogWithoutServerReadsTheGuestSnapshot() {
        // A7d: without a server the catalog comes from guest.assets/types.json.
        // Types whose flags list `requires` cannot run here and are left out.
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QFile file(dir.filePath("types.json"));
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write(R"({"buildId":"b","types":{
          "nodetool.text.Concat":{"nodeType":"nodetool.text.Concat","propertyTypes":{"a":"str","items":"list[union[int, float]]"},
            "outputs":{"output":"str"},"supportsDynamicInputs":false,
            "descriptorDefaults":{"name":"Concat","is_streaming_input":false,"propertyMeta":{"a":{"description":"First","min":1}}}},
          "lib.browser.Fetch":{"nodeType":"lib.browser.Fetch","propertyTypes":{},"outputs":{},"descriptorDefaults":{"name":"Fetch"}}},
          "flags":{"lib.browser.Fetch":{"requires":[{"spec":"playwright","name":"chromium","reason":"no browser"}]}}})");
        file.close();
        CatalogSource source;
        source.setSnapshotDir(dir.path());
        QSignalSpy loaded(&source, &CatalogSource::loaded);
        source.load();
        QTRY_COMPARE(loaded.size(), 1);
        const auto nodes = loaded.first().first().toJsonObject()["nodes"].toArray();
        QCOMPARE(nodes.size(), 1);
        const auto node = nodes[0].toObject();
        QCOMPARE(node["node_type"].toString(), QString("nodetool.text.Concat"));
        QCOMPARE(node["title"].toString(), QString("Concat"));
        QCOMPARE(node["namespace"].toString(), QString("nodetool.text"));
        const auto properties = node["properties"].toArray();
        QCOMPARE(properties[0].toObject()["description"].toString(), QString("First"));
        const auto items = properties[1].toObject()["type"].toObject();
        QCOMPARE(items["type"].toString(), QString("list"));
        const auto unionType = items["type_args"].toArray()[0].toObject();
        QCOMPARE(unionType["type"].toString(), QString("union"));
        QCOMPARE(unionType["type_args"].toArray()[1].toObject()["type"].toString(), QString("float"));
        // A missing snapshot fails with a message.
        QTemporaryDir empty;
        source.setSnapshotDir(empty.path());
        QSignalSpy failed(&source, &CatalogSource::failed);
        source.load();
        QTRY_COMPARE(failed.size(), 1);
    }
    void liveSnapshotsAreCachedPerEdit() {
        WorkflowSession session;
        QJsonObject current{{"name", "initial"}};
        int reads = 0;
        session.setSnapshot(current);
        session.setSnapshotProvider([&] {
            ++reads;
            return current;
        });
        current["name"] = "edited";
        session.documentChanged();
        QVERIFY(session.dirty());
        QCOMPARE(reads, 0);
        QCOMPARE(session.workflow(), current);
        QCOMPARE(session.workflow(), current);
        QCOMPARE(reads, 1);
        current["name"] = "latest";
        session.documentChanged();
        QCOMPARE(reads, 1);
        QCOMPARE(session.workflow(), current);
        QCOMPARE(reads, 2);
        session.detachServerWorkflow();
        QCOMPARE(session.workflow(), current);
        QCOMPARE(reads, 2);
        session.disconnectFromServer();
        QCOMPARE(session.workflow(), current);
        QCOMPARE(reads, 3);
    }
  void rejectsUnsafeServerUrls_data() {
    QTest::addColumn<QUrl>("url");
    QTest::addColumn<QString>("token");
    QTest::newRow("scheme") << QUrl("file:///tmp/server") << QString();
    QTest::newRow("credentials") << QUrl("https://user:secret@example.com") << QString();
    QTest::newRow("query") << QUrl("https://example.com?token=secret") << QString();
    QTest::newRow("fragment") << QUrl("https://example.com#secret") << QString();
    QTest::newRow("remote-http-token") << QUrl("http://example.com") << QString("secret");
  }
  void rejectsUnsafeServerUrls() {
    QFETCH(QUrl, url);
    QFETCH(QString, token);
    WorkflowSession session;
    QSignalSpy errors(&session, &WorkflowSession::errorOccurred);
    session.connectToServer(url, token);
    QCOMPARE(errors.count(), 1);
    QVERIFY(session.serverUrl().isEmpty());
    QVERIFY(!session.connected());
    QVERIFY(!errors.first().first().toString().contains("secret"));
  }
  void codec() {
    QJsonObject value{
        {"command", "run_job"},
        {"data", QJsonObject{{"job_id", "abcdef"}, {"seq", 12}, {"ok", true}}}};
    QCOMPARE(decodeMsgPack(encodeMsgPack(value)).value().toObject(), value);
    QVERIFY(!decodeMsgPack(QByteArray::fromHex("df7fffffff")));
    QVERIFY(!decodeMsgPack(QByteArray::fromHex("81a178")));
    QVERIFY(!decodeMsgPack(QByteArray::fromHex("a1ff")));
    QVERIFY(!decodeMsgPack(QByteArray::fromHex("82a17801a17802")));
    QVERIFY(!decodeMsgPack(QByteArray::fromHex("cb7ff0000000000000")));
    QVERIFY(!decodeMsgPack(QByteArray::fromHex("c000")));
  }
  void selectedRunValidationDependenciesAndConstants() {
    QWebSocketServer server("selected run", QWebSocketServer::NonSecureMode);
    QVERIFY(server.listen(QHostAddress::LocalHost));
    QList<QJsonObject> commands;
    connect(&server, &QWebSocketServer::newConnection, this, [&] {
      auto peer = server.nextPendingConnection(); peer->setParent(&server);
      connect(peer, &QWebSocket::binaryMessageReceived, this, [&](const QByteArray &bytes) {
        const auto message = decodeMsgPack(bytes); QVERIFY(message); if (!openProjectSignal(message->toObject())) { commands.append(message->toObject()); }
      });
    });
    WorkflowSession session;
    QSignalSpy errors(&session, &WorkflowSession::errorOccurred);
    session.connectToServer(QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())), {});
    QTRY_VERIFY(session.connected());
    const auto node = [](const QString &id, const QString &type) { return QJsonObject{{"id", id}, {"type", type}, {"future", true}, {"data", QJsonObject{{"value", id}}}}; };
    const auto edge = [](const QString &source, const QString &target, const QString &handle = "input") { return QJsonObject{{"id", source + target}, {"source", source}, {"target", target}, {"sourceHandle", "value"}, {"targetHandle", handle}, {"futureEdge", true}}; };
    auto constant = node("constant", "nodetool.constant.String");
    constant["dynamic_properties"] = QJsonObject{{"value", "live dynamic constant"}};
    auto disabled = node("disabled", "computed"); disabled["ui_properties"] = QJsonObject{{"bypassed", true}, {"future", true}};
    const QJsonArray metadata{QJsonObject{{"node_type", "computed"}}, QJsonObject{{"node_type", "generative"}, {"auto_save_asset", true}, {"title", "Generator"}}};
    const QJsonObject graph{{"nodes", QJsonArray{constant, node("upstream", "computed"), node("target", "computed"), node("downstream", "computed"), node("unrelated", "computed"), disabled}},
      {"edges", QJsonArray{edge("constant", "upstream"), edge("upstream", "target"), edge("target", "downstream"), edge("disabled", "target", "other")}}, {"futureGraph", true}};
    const QJsonObject snapshot{{"id", "workflow"}, {"name", "Selection"}, {"futureWorkflow", true}, {"graph", graph}};
    QVERIFY(session.runSelected(snapshot, {}, metadata).isEmpty());
    QVERIFY(session.runSelected(snapshot, {"missing"}, metadata).isEmpty());
    QVERIFY(session.runSelected(snapshot, {"target", "missing"}, metadata).isEmpty());
    QVERIFY(session.runSelected(snapshot, {"disabled"}, metadata).isEmpty());
    QVERIFY(errors.count() >= 4); QTest::qWait(20); QVERIFY(commands.isEmpty());
    auto id = session.runSelected(snapshot, {"target", "target"}, metadata, {{"parameter", 7}}); QVERIFY(!id.isEmpty());
    QTRY_COMPARE(commands.size(), 1);
    const auto data = commands.last()["data"].toObject(); const auto submitted = data["graph"].toObject();
    QCOMPARE(data["params"].toObject()["parameter"].toInt(), 7);
    QCOMPARE(submitted["nodes"].toArray().size(), 2); QCOMPARE(submitted["edges"].toArray(), QJsonArray{edge("upstream", "target")});
    const auto upstream = submitted["nodes"].toArray().first().toObject();
    QCOMPARE(upstream["id"].toString(), QString("upstream")); QCOMPARE(upstream["data"].toObject()["input"].toString(), QString("live dynamic constant")); QVERIFY(upstream["future"].toBool());
    QCOMPARE(snapshot["graph"].toObject(), graph);
    auto generated = snapshot; auto generatedGraph = graph; auto nodes = graph["nodes"].toArray();
    auto generator = nodes[1].toObject(); generator["type"] = "generative"; nodes[1] = generator; generatedGraph["nodes"] = nodes; generated["graph"] = generatedGraph;
    QVERIFY(session.runSelected(generated, {"target"}, metadata).isEmpty());
    QVERIFY(errors.last().first().toString().contains("generative")); QTest::qWait(20); QCOMPARE(commands.size(), 1);
    QVERIFY(!session.runSelected(generated, {"target", "upstream"}, metadata).isEmpty()); QTRY_COMPARE(commands.size(), 2);
    QCOMPARE(commands.last()["data"].toObject()["graph"].toObject()["nodes"].toArray().size(), 2);
    QVERIFY(!session.runSelected(snapshot, {"disabled", "target"}, metadata).isEmpty()); QTRY_COMPARE(commands.size(), 3);
    QCOMPARE(commands.last()["data"].toObject()["graph"].toObject()["nodes"].toArray().size(), 2);
    auto first = node("first", "nodetool.constant.String"); first["data"] = QJsonObject{{"value", QJsonValue::Null}};
    auto second = node("second", "nodetool.input.String");
    auto target = node("collect", "computed"); target["dynamic_properties"] = QJsonObject{{"input", "old"}};
    auto collectMetadata = metadata;
    collectMetadata[0] = QJsonObject{{"node_type", "computed"}, {"properties", QJsonArray{QJsonObject{{"name", "input"}, {"type", QJsonObject{{"type", "list"}, {"type_args", QJsonArray{QJsonObject{{"type", "str"}}}}}}}}}};
    const QJsonObject collect{{"graph", QJsonObject{{"nodes", QJsonArray{first, second, target}}, {"edges", QJsonArray{edge("first", "collect"), edge("second", "collect")}}}}};
    QVERIFY(!session.runSelected(collect, {"collect"}, collectMetadata).isEmpty()); QTRY_COMPARE(commands.size(), 4);
    const auto submittedCollect = commands.last()["data"].toObject()["graph"].toObject();
    QCOMPARE(submittedCollect["nodes"].toArray().size(), 1); QVERIFY(submittedCollect["edges"].toArray().isEmpty());
    QCOMPARE(submittedCollect["nodes"].toArray().first().toObject()["dynamic_properties"].toObject()["input"].toArray(), (QJsonArray{QJsonValue::Null, "second"}));
    QJsonArray chain, chainEdges;
    for (int i = 0; i < 1000; ++i) { chain.append(node(QString::number(i), "computed")); if (i > 0) { chainEdges.append(edge(QString::number(i-1), QString::number(i))); } }
    chainEdges.append(edge("999", "0"));
    const QJsonObject cyclic{{"graph", QJsonObject{{"nodes", chain}, {"edges", chainEdges}}}};
    QVERIFY(!session.runSelected(cyclic, {"999"}, metadata).isEmpty()); QTRY_COMPARE(commands.size(), 5);
    QCOMPARE(commands.last()["data"].toObject()["graph"].toObject()["nodes"].toArray().size(), 1000);
  }
  void authoritativeGenerationReuseOnTheWire() {
    QWebSocketServer server("generation reuse", QWebSocketServer::NonSecureMode);
    QVERIFY(server.listen(QHostAddress::LocalHost));
    QList<QJsonObject> commands; QPointer<QWebSocket> peer;
    connect(&server,&QWebSocketServer::newConnection,this,[&]{peer=server.nextPendingConnection();peer->setParent(&server);connect(peer,&QWebSocket::binaryMessageReceived,this,[&](const QByteArray &bytes){const auto message=decodeMsgPack(bytes);QVERIFY(message);if(!openProjectSignal(message->toObject())){commands.append(message->toObject());}});});
    WorkflowSession session; QSignalSpy events(&session,&WorkflowSession::runEvent);
    session.connectToServer(QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())),{}); QTRY_VERIFY(session.connected());
    const QJsonArray metadata{QJsonObject{{"node_type","generator"},{"auto_save_asset",true}},QJsonObject{{"node_type","target"}}}; session.setNodeMetadata(metadata);
    const QJsonObject snapshot{{"id","workflow"},{"graph",QJsonObject{{"nodes",QJsonArray{QJsonObject{{"id","g"},{"type","generator"},{"data",QJsonObject{{"prompt","first"}}}},QJsonObject{{"id","t"},{"type","target"}},QJsonObject{{"id","unrelated"},{"type","target"}}}},{"edges",QJsonArray{QJsonObject{{"id","edge"},{"source","g"},{"target","t"},{"sourceHandle","out"},{"targetHandle","input"}}}}}}};
    const auto full=session.run(snapshot); QVERIFY(!full.isEmpty()); QTRY_COMPARE(commands.size(),1);
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{{"type","output_update"},{"job_id",full},{"job_seq",1},{"node_id","g"},{"output_name","out"},{"value","incomplete preview"}})); QTRY_COMPARE(events.count(),1);
    QVERIFY(session.runSelected(snapshot,{"t"},metadata).isEmpty()); QCOMPARE(commands.size(),1);
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{{"type","generation_complete"},{"job_id",full},{"job_seq",2},{"index",0},{"node_id","g"},{"outputs",QJsonObject{{"out","complete authoritative value"}}}}));
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{{"type","job_update"},{"job_id",full},{"job_seq",3},{"status","completed"}})); QTRY_COMPARE(events.count(),3);
    const auto partial=session.runSelected(snapshot,{"t"},metadata); QVERIFY(!partial.isEmpty()); QTRY_COMPARE(commands.size(),2);
    const auto graph=commands.last()["data"].toObject()["graph"].toObject(); QCOMPARE(graph["nodes"].toArray().size(),1); QVERIFY(graph["edges"].toArray().isEmpty());
    const auto target=graph["nodes"].toArray().first().toObject(); QCOMPARE(target["id"].toString(),QString("t")); QCOMPARE(target["data"].toObject()["input"].toString(),QString("complete authoritative value"));
    QCOMPARE(session.lastPartialPlan().reused,QStringList{"g"});
    auto pinned=snapshot; auto pinnedGraph=pinned["graph"].toObject(); auto nodes=pinnedGraph["nodes"].toArray(); auto g=nodes[0].toObject(); g["ui_properties"]=QJsonObject{{"selected_generation","missing"}}; nodes[0]=g; pinnedGraph["nodes"]=nodes; pinned["graph"]=pinnedGraph;
    QVERIFY(session.runSelected(pinned,{"t"},metadata).isEmpty()); QTest::qWait(20); QCOMPARE(commands.size(),2);
    session.clearGenerations(); QVERIFY(session.runSelected(snapshot,{"t"},metadata).isEmpty()); QCOMPARE(commands.size(),2);
  }
  void liveDeterministicSubsetAndCache() {
    const auto base=qEnvironmentVariable("NODETOOL_PARTIAL_LIVE_URL");
    if(base.isEmpty()){QSKIP("Set NODETOOL_PARTIAL_LIVE_URL to a disposable backend for live partial execution");}
    WorkflowSession session; QSignalSpy events(&session,&WorkflowSession::runEvent),errors(&session,&WorkflowSession::errorOccurred);
    session.connectToServer(QUrl(base),{}); QTRY_VERIFY_WITH_TIMEOUT(session.connected(),10000); QTRY_VERIFY_WITH_TIMEOUT(!session.catalog().isEmpty(),10000);
    const auto metadata=session.catalog()["nodes"].toArray(); QVERIFY(!metadata.isEmpty()); session.setNodeMetadata(metadata);
    const auto textNode=[](QString id,QString type,QJsonObject data){return QJsonObject{{"id",id},{"type",type},{"data",data},{"future",true}};};
    auto constant=textNode("source","nodetool.constant.String",{{"value","native"}});
    auto transform=textNode("transform","nodetool.text.Prompt",{{"prompt","{{ input|upper }}"}});
    auto target=textNode("target","nodetool.text.Prompt",{{"prompt","Result {{ input }}"}});
    const QJsonObject input{{"input",QJsonObject{{"type",QJsonObject{{"type","str"},{"type_args",QJsonArray{}}}},{"required",true}}}};
    transform["dynamic_inputs"]=input; transform["dynamic_properties"]=QJsonObject{{"input",""}};
    target["dynamic_inputs"]=input; target["dynamic_properties"]=QJsonObject{{"input",""}};
    auto disabled=textNode("disabled","nodetool.text.Prompt",{{"prompt","must not execute"}}); disabled["ui_properties"]=QJsonObject{{"bypassed",true}};
    const auto edge=[](QString source,QString target,QString handle="input"){return QJsonObject{{"id",source+target},{"source",source},{"sourceHandle","output"},{"target",target},{"targetHandle",handle}};};
    QJsonObject snapshot{{"name","Native deterministic partial execution"},{"graph",QJsonObject{{"nodes",QJsonArray{constant,transform,target,textNode("unrelated","nodetool.text.Prompt",{{"prompt","unrelated"}}),disabled}},{"edges",QJsonArray{edge("source","transform"),edge("transform","target"),edge("disabled","target","ignored")}}}}};
    QNetworkAccessManager network;
    const auto request=[&](const QByteArray &method,const QString &path,const QJsonObject &body){QNetworkRequest req(QUrl(base).resolved(QUrl(path)));req.setHeader(QNetworkRequest::ContentTypeHeader,"application/json");auto reply=network.sendCustomRequest(req,method,(method=="GET" || method=="DELETE") ? QByteArray{} : QJsonDocument(body).toJson(QJsonDocument::Compact));QSignalSpy done(reply,&QNetworkReply::finished);if(!reply->isFinished()){done.wait(10000);}const auto bytes=reply->readAll();const auto status=reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();reply->deleteLater();return qMakePair(status,QJsonDocument::fromJson(bytes).object());};
    const auto created=request("POST","/api/workflows",snapshot); QVERIFY2(created.first>=200 && created.first<300,qPrintable(QString::number(created.first))); const auto workflowId=created.second["id"].toString(); QVERIFY(!workflowId.isEmpty()); snapshot["id"]=workflowId;
    const auto persistedBefore=request("GET","/api/workflows/"+workflowId,{}); QCOMPARE(persistedBefore.first,200);
    const auto authored=snapshot;
    const auto terminal=[&](const QString &job){for(const auto &row:events){const auto event=row[1].toJsonObject();if(row[0].toString()==job && event["type"]=="job_update" && (event["status"]=="completed" || event["status"]=="failed" || event["status"]=="cancelled")){return true;}}return false;};
    const auto executed=[&](const QString &job){QSet<QString> result;for(const auto &row:events){const auto event=row[1].toJsonObject();if(row[0].toString()==job && (event["type"]=="generation_complete" || (event["type"]=="node_update" && event["status"]=="completed"))){result.insert(event["node_id"].toString());}}return result;};
    const auto output=[&](const QString &job){QString result;for(const auto &row:events){const auto event=row[1].toJsonObject();if(row[0].toString()==job && event["type"]=="generation_complete" && event["node_id"]=="target"){result=event["outputs"].toObject()["output"].toString();}}return result;};
    const auto full=session.run(snapshot); QVERIFY(!full.isEmpty()); QTRY_VERIFY_WITH_TIMEOUT(terminal(full),20000); QCOMPARE(output(full),QString("Result NATIVE")); QCOMPARE(executed(full),(QSet<QString>{"transform","target","unrelated"}));
    const auto cached=session.runSelected(snapshot,{"target"},metadata); QVERIFY2(!cached.isEmpty(),qPrintable(session.lastPartialPlan().error)); QTRY_VERIFY_WITH_TIMEOUT(terminal(cached),20000); QCOMPARE(executed(cached),(QSet<QString>{"target"})); QCOMPARE(output(cached),QString("Result NATIVE")); QCOMPARE(snapshot,authored);
    auto graph=snapshot["graph"].toObject(); auto nodes=graph["nodes"].toArray(); constant["data"]=QJsonObject{{"value","changed"}}; nodes[0]=constant; graph["nodes"]=nodes; snapshot["graph"]=graph; const auto edited=snapshot;
    const auto fresh=session.runSelected(snapshot,{"target"},metadata); QVERIFY2(!fresh.isEmpty(),qPrintable(session.lastPartialPlan().error)); QTRY_VERIFY_WITH_TIMEOUT(terminal(fresh),20000); QCOMPARE(executed(fresh),(QSet<QString>{"transform","target"})); QCOMPARE(output(fresh),QString("Result CHANGED")); QCOMPARE(snapshot,edited);
    // Use deterministic Prompt outputs as a generative-metadata fixture to
    // verify the real ForEach replay protocol without a provider-paid call.
    auto replayMetadata=metadata;
    for(qsizetype i=0;i<replayMetadata.size();++i){auto entry=replayMetadata[i].toObject();if(entry["node_type"]=="nodetool.text.Prompt"){entry["auto_save_asset"]=true;replayMetadata[i]=entry;}}
    auto replay=snapshot; auto replayGraph=replay["graph"].toObject(); auto replayNodes=replayGraph["nodes"].toArray(); auto replaySource=replayNodes[1].toObject(); replaySource["ui_properties"]=QJsonObject{{"selected_generations",QJsonArray{fresh,full}}}; replayNodes[1]=replaySource; replayGraph["nodes"]=replayNodes; replay["graph"]=replayGraph; const auto replayOriginal=replay;
    const auto replayJob=session.runSelected(replay,{"target"},replayMetadata); QVERIFY2(!replayJob.isEmpty(),qPrintable(session.lastPartialPlan().error)); QTRY_VERIFY_WITH_TIMEOUT(terminal(replayJob),20000);
    QStringList replayValues; for(const auto &row:events){const auto event=row[1].toJsonObject();if(row[0].toString()==replayJob && event["type"]=="generation_complete" && event["node_id"]=="target"){replayValues.append(event["outputs"].toObject()["output"].toString());}}
    QCOMPARE(replayValues,(QStringList{"Result CHANGED","Result NATIVE"})); const auto replayExecuted=executed(replayJob); QVERIFY(replayExecuted.contains("target")); QVERIFY(!replayExecuted.contains("transform")); QVERIFY(!replayExecuted.contains("disabled")); QVERIFY(!replayExecuted.contains("unrelated")); QCOMPARE(replay,replayOriginal);
    const auto persistedAfter=request("GET","/api/workflows/"+workflowId,{}); QCOMPARE(persistedAfter.first,200); QCOMPARE(persistedAfter.second["graph"],persistedBefore.second["graph"]);
    const auto removed=request("DELETE","/api/workflows/"+workflowId,{}); QVERIFY(removed.first>=200 && removed.first<300);
    qInfo()<<"Live partial execution verified cached target only, edited dependency rerun, ordered replay via deterministic generative-metadata fixture, correct output, disabled/unrelated omission, unchanged local/server workflow";
  }
  void websocketRunsAreIndependent() {
    QWebSocketServer server("test", QWebSocketServer::NonSecureMode);
    QVERIFY(server.listen(QHostAddress::LocalHost));
    QPointer<QWebSocket> peer;
    QList<QJsonObject> commands;
    connect(&server, &QWebSocketServer::newConnection, this, [&] {
      peer = server.nextPendingConnection();
      peer->setParent(&server);
      connect(peer, &QWebSocket::binaryMessageReceived, this,
              [&](QByteArray bytes) {
                auto v = decodeMsgPack(bytes);
                QVERIFY(v.has_value());
                if (!openProjectSignal(v->toObject())) { commands.append(v->toObject()); }
              });
    });
    WorkflowSession session;
    QSignalSpy events(&session, &WorkflowSession::runEvent);
    QSignalSpy errors(&session, &WorkflowSession::errorOccurred);
    session.connectToServer(
        QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())),
        "secret");
    QTRY_VERIFY(session.connected());
    const QJsonObject graph{
        {"nodes", QJsonArray{QJsonObject{{"id", "on"}, {"type", "x"}},
                             QJsonObject{{"id", "off"},
                                         {"ui_properties",
                                          QJsonObject{{"bypassed", true}}}}}},
        {"edges",
         QJsonArray{QJsonObject{{"source", "on"}, {"target", "off"}}}}};
    const QJsonObject snapshot{
        {"id", "workflow"}, {"name", "Test"}, {"graph", graph}};
    auto first = session.run(snapshot);
    auto second = session.run(snapshot);
    QVERIFY(first != second);
    QTRY_COMPARE(commands.size(), 2);
    QCOMPARE(commands[0]["command"].toString(), QString("run_job"));
    const auto data = commands[0]["data"].toObject();
    QCOMPARE(data["type"].toString(), QString("run_job_request"));
    QVERIFY(data["concurrent"].toBool());
    QCOMPARE(data["execution_strategy"].toString(), QString("threaded"));
    QCOMPARE(data["params"].toObject(), QJsonObject{});
    QCOMPARE(data["settings"].toObject(), QJsonObject{});
    QVERIFY(!data["explicit_types"].toBool());
    const auto submitted = commands[0]["data"].toObject()["graph"].toObject();
    QCOMPARE(submitted["nodes"].toArray().size(), 1);
    QVERIFY(submitted["edges"].toArray().isEmpty());
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{{"type", "node_update"},
                                                      {"job_id", first},
                                                      {"node_id", "on"},
                                                      {"job_seq", 1}}));
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{{"type", "node_update"},
                                                      {"job_id", second},
                                                      {"node_id", "on"},
                                                      {"job_seq", 1}}));
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{
        {"type", "node_update"}, {"job_id", first}, {"job_seq", 1}}));
    QTRY_COMPARE(events.count(), 2);
    QCOMPARE(events[0][0].toString(), first);
    QCOMPARE(events[1][0].toString(), second);
    // The run backend drops a frame that is not one complete MsgPack value.
    const auto priorErrors = errors.count();
    peer->sendBinaryMessage(QByteArray::fromHex("81a178"));
    QTest::qWait(50);
    QCOMPARE(errors.count(), priorErrors);
    QCOMPARE(events.count(), 2);
    session.stop(first);
    session.reconnectRuns();
    QTRY_COMPARE(commands.size(), 5);
    QCOMPARE(commands[2]["command"].toString(), QString("cancel_job"));
    QCOMPARE(commands[2]["data"].toObject()["job_id"].toString(), first);
    QCOMPARE(commands[3]["data"].toObject()["last_seq"].toInt(), 1);
    peer->close();
    QTRY_VERIFY(!session.connected());
    QVERIFY(session.run(snapshot).isEmpty());
    session.reconnectTransport();
    QTRY_VERIFY(session.connected());
    QTRY_VERIFY(peer);
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{
        {"type", "node_update"}, {"job_id", first}, {"job_seq", 1}}));
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{
        {"type", "node_update"}, {"job_id", second}, {"job_seq", 1}}));
    QTest::qWait(20);
    QVERIFY(session.run(snapshot).isEmpty());
    QCOMPARE(events.count(), 2);
    for (const auto &id : {first, second}) {
      peer->sendBinaryMessage(
          encodeMsgPack(QJsonObject{{"type", "job_resumed"},
                                    {"job_id", id},
                                    {"status", "finished"},
                                    {"last_seq", 1},
                                    {"replay_count", 0},
                                    {"replay_incomplete", false}}));
    }
    QTRY_COMPARE(events.count(), 4);
    QVERIFY(!session.run(snapshot).isEmpty());
  }
  // timed_out is terminal on the server and in the web's SETTLED_JOB_STATUSES.
  void timedOutRunSettlesAsFailed() {
    QWebSocketServer server("timed out", QWebSocketServer::NonSecureMode);
    QVERIFY(server.listen(QHostAddress::LocalHost));
    QPointer<QWebSocket> peer;
    int commands = 0;
    connect(&server, &QWebSocketServer::newConnection, this, [&] {
      peer = server.nextPendingConnection();
      peer->setParent(&server);
      connect(peer, &QWebSocket::binaryMessageReceived, this, [&](QByteArray bytes) {
        const auto message = decodeMsgPack(bytes);
        if (message && !openProjectSignal(message->toObject())) { ++commands; }
      });
    });
    WorkflowSession session;
    const QJsonObject snapshot{{"id", "workflow"}, {"name", "Test"},
                               {"graph", QJsonObject{{"nodes", QJsonArray{QJsonObject{{"id", "a"}, {"type", "x"}}}}, {"edges", QJsonArray{}}}}};
    session.connectToServer(QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())), "secret");
    QTRY_VERIFY(session.connected());
    const auto job = session.run(snapshot);
    QVERIFY(!job.isEmpty());
    QTRY_COMPARE(commands, 1);
    const auto row = [&session, &job] {
      for (const auto &value : session.queue()) {
        if (value.toMap()["jobId"].toString() == job) { return value.toMap(); }
      }
      return QVariantMap{};
    };
    QVERIFY(!row()["terminal"].toBool());
    QSignalSpy events(&session, &WorkflowSession::runEvent);
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{{"type", "job_update"}, {"job_id", job}, {"status", "timed_out"}, {"job_seq", 1}}));
    QTRY_COMPARE(events.count(), 1);
    QCOMPARE(row()["status"].toString(), QString("failed"));
    QVERIFY(row()["terminal"].toBool());
  }
  // A live property change of a server run goes out as the web's
  // update_node_properties command, and only while the run is in progress.
  void livePropertyChangeGoesToTheServer() {
    QWebSocketServer server("live properties", QWebSocketServer::NonSecureMode);
    QVERIFY(server.listen(QHostAddress::LocalHost));
    QPointer<QWebSocket> peer;
    QList<QJsonObject> commands;
    connect(&server, &QWebSocketServer::newConnection, this, [&] {
      peer = server.nextPendingConnection();
      peer->setParent(&server);
      connect(peer, &QWebSocket::binaryMessageReceived, this, [&](QByteArray bytes) {
        auto v = decodeMsgPack(bytes);
        QVERIFY(v.has_value());
        if (!openProjectSignal(v->toObject())) { commands.append(v->toObject()); }
      });
    });
    WorkflowSession session;
    QStringList errors;
    connect(&session, &WorkflowSession::errorOccurred, this, [&errors](const QString &message) { errors.append(message); });
    const QJsonObject snapshot{{"id", "workflow"}, {"name", "Test"},
                               {"graph", QJsonObject{{"nodes", QJsonArray{QJsonObject{{"id", "knob"}, {"type", "x"}}}}, {"edges", QJsonArray{}}}}};
    QVERIFY(!session.updateNodeProperties("missing", "knob", {{"level", 1}}));
    session.connectToServer(QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())), "secret");
    QTRY_VERIFY(session.connected());
    const auto job = session.run(snapshot);
    QVERIFY(!job.isEmpty());
    QVERIFY(!session.runsInProcess(job));
    QTRY_COMPARE(commands.size(), 1);
    QVERIFY(session.updateNodeProperties(job, "knob", {{"level", 0.5}, {"on", true}}));
    QTRY_COMPARE(commands.size(), 2);
    QCOMPARE(commands[1]["type"].toString(), QString("update_node_properties"));
    QCOMPARE(commands[1]["command"].toString(), QString("update_node_properties"));
    const auto data = commands[1]["data"].toObject();
    QCOMPARE(data["job_id"].toString(), job);
    QCOMPARE(data["workflow_id"].toString(), QString("workflow"));
    QCOMPARE(data["node_id"].toString(), QString("knob"));
    QCOMPARE(data["properties"].toObject(), (QJsonObject{{"level", 0.5}, {"on", true}}));
    // Refused: no node, no values, and another run.
    QVERIFY(!session.updateNodeProperties(job, "", {{"level", 1}}));
    QVERIFY(!session.updateNodeProperties(job, "knob", {}));
    QVERIFY(!session.updateNodeProperties("other", "knob", {{"level", 1}}));
    const auto second = session.run(snapshot);
    QTRY_COMPARE(commands.size(), 3);
    // A finished run takes none.
    QSignalSpy events(&session, &WorkflowSession::runEvent);
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{{"type", "job_update"}, {"job_id", job}, {"status", "completed"}, {"job_seq", 1}}));
    QTRY_COMPARE(events.count(), 1);
    QVERIFY(!session.updateNodeProperties(job, "knob", {{"level", 1}}));
    // A change that cannot reach the server is dropped, with no error: the
    // document holds the value for the next run.
    peer->close();
    QTRY_VERIFY(!session.connected());
    QVERIFY(!session.updateNodeProperties(second, "knob", {{"level", 1}}));
    QTest::qWait(50);
    QCOMPARE(commands.size(), 3);
    QVERIFY2(!errors.contains("Connect before sending a run command"), qPrintable(errors.join('\n')));
  }
  void rejectedWebsocketAuthentication() {
    QTcpServer server;
    QVERIFY(server.listen(QHostAddress::LocalHost));
    connect(&server, &QTcpServer::newConnection, this, [&] {
      auto *socket = server.nextPendingConnection();
      socket->setParent(&server);
      connect(socket, &QTcpSocket::readyRead, this, [socket] {
        socket->readAll();
        socket->write("HTTP/1.1 401 Unauthorized\r\nConnection: "
                      "close\r\nContent-Length: 2\r\n\r\n{}");
        socket->disconnectFromHost();
      });
    });
    WorkflowSession session;
    QSignalSpy errors(&session, &WorkflowSession::errorOccurred);
    session.connectToServer(
        QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())),
        "invalid");
    QTRY_VERIFY(errors.count() >= 2);
    QVERIFY(!session.connected());
    QVERIFY(session.run({}).isEmpty());
  }
  void delayedLoadsAndCreateSave() {
    QTcpServer server;
    QVERIFY(server.listen(QHostAddress::LocalHost));
    QList<QByteArray> requests;
    QList<QPointer<QTcpSocket>> sockets;
    auto respond = [](QTcpSocket *socket, QByteArray body, int status = 200) {
      socket->write("HTTP/1.1 " + QByteArray::number(status) +
                    " Response\r\nConnection: close\r\nContent-Length: " +
                    QByteArray::number(body.size()) + "\r\n\r\n" + body);
      socket->disconnectFromHost();
    };
    connect(&server, &QTcpServer::newConnection, this, [&] {
      auto *socket = server.nextPendingConnection();
      socket->setParent(&server);
      connect(socket, &QTcpSocket::readyRead, this, [&, socket] {
        auto bytes =
            socket->property("bytes").toByteArray() + socket->readAll();
        socket->setProperty("bytes", bytes);
        const auto end = bytes.indexOf("\r\n\r\n");
        if (end < 0 || socket->property("handled").toBool()) {
          return;
        }
        int length = 0;
        for (auto line : bytes.left(end).split('\n')) {
          if (line.toLower().startsWith("content-length:")) {
            length = line.mid(15).trimmed().toInt();
          }
        }
        if (bytes.size() - end - 4 < length) {
          return;
        }
        socket->setProperty("handled", true);
        if (bytes.startsWith("GET /ws")) {
          socket->disconnectFromHost();
          return;
        }
        if (bytes.startsWith("GET /api/nodes")) {
          respond(socket, "[]");
          return;
        }
        if (bytes.startsWith("GET /trpc/jobs.list")) {
          respond(socket, R"({"result":{"data":{"jobs":[]}}})");
          return;
        }
        requests.append(bytes);
        sockets.append(socket);
      });
    });
    WorkflowSession session;
    QSignalSpy errors(&session, &WorkflowSession::errorOccurred);
    QSignalSpy saved(&session, &WorkflowSession::saved);
    const QUrl base(QString("http://127.0.0.1:%1").arg(server.serverPort()));
    session.connectToServer(base, "secret");
    session.setSnapshot({{"name", "new"},
                         {"graph", QJsonObject{{"nodes", QJsonArray{}},
                                               {"edges", QJsonArray{}}}}});
    session.save();
    QTRY_COMPARE(requests.size(), 1);
    QVERIFY(requests[0].startsWith("POST /trpc/workflows.create "));
    QVERIFY(!requests[0].contains("expected_updated_at"));
    QVERIFY(requests[0].contains("\"access\":\"private\""));
    auto edited = session.workflow();
    edited.insert("name", "newer");
    session.setSnapshot(edited);
    respond(
        sockets[0],
        R"({"result":{"data":{"id":"created","updated_at":"r1","name":"new","graph":{"nodes":[],"edges":[]}}}})");
    QTRY_COMPARE(saved.count(), 1);
    QVERIFY(session.dirty());
    QCOMPARE(session.workflow()["id"].toString(), QString("created"));
    QCOMPARE(session.workflow()["name"].toString(), QString("newer"));
    session.openWorkflow("forbidden");
    QTRY_COMPARE(requests.size(), 2);
    respond(sockets[1], R"({"error":{"message":"Unauthorized","data":{"code":"UNAUTHORIZED","httpStatus":401}}})", 401);
    QTRY_VERIFY(!session.saving());
    QTest::qWait(20);
    session.save();
    QTRY_COMPARE(requests.size(), 3);
    QVERIFY(requests[2].startsWith("POST /trpc/workflows.update "));
    QVERIFY(requests[2].contains("\"expected_updated_at\":\"r1\""));
    respond(sockets[2], R"({"error":{"message":"Forbidden","data":{"code":"FORBIDDEN","httpStatus":403}}})", 403);
    QTRY_VERIFY(!session.saving());
    QVERIFY(session.dirty());
    session.openWorkflow("old");
    QTRY_COMPARE(requests.size(), 4);
    session.openWorkflow("latest");
    QTRY_COMPARE(requests.size(), 5);
    respond(
        sockets[4],
        R"({"result":{"data":{"id":"latest","updated_at":"r8","graph":{"nodes":[],"edges":[]}}}})");
    QTRY_COMPARE(session.workflow()["id"].toString(), QString("latest"));
    respond(
        sockets[3],
        R"({"result":{"data":{"id":"old","updated_at":"r2","graph":{"nodes":[],"edges":[]}}}})");
    QTest::qWait(20);
    QCOMPARE(session.workflow()["id"].toString(), QString("latest"));
    session.openWorkflow("old-account");
    QTRY_COMPARE(requests.size(), 6);
    session.connectToServer(base, "other-token", "other-user");
    if (sockets[5]) {
      respond(
          sockets[5],
          R"({"result":{"data":{"id":"old-account","updated_at":"r2","graph":{"nodes":[],"edges":[]}}}})");
    }
    QTest::qWait(20);
    QVERIFY(session.workflow().isEmpty());
    QVERIFY(!session.dirty());
    QVERIFY(!session.saving());
    QVERIFY(errors.count() >= 2);
  }
  void authenticatedSaveRetainsNewerEdits() {
    QTcpServer server;
    QVERIFY(server.listen(QHostAddress::LocalHost));
    WorkflowSession session;
    QSignalSpy loaded(&session, &WorkflowSession::workflowChanged);
    QSignalSpy saved(&session, &WorkflowSession::saved);
    QByteArray put;
    QPointer<QTcpSocket> pending;
    connect(&server, &QTcpServer::newConnection, this, [&] {
      auto *socket = server.nextPendingConnection();
      connect(socket, &QTcpSocket::readyRead, this, [&, socket] {
        auto b = socket->property("bytes").toByteArray() + socket->readAll();
        socket->setProperty("bytes", b);
        if (!b.contains("\r\n\r\n")) {
          return;
        }
        if (b.startsWith("POST /trpc/workflows.update")) {
          const auto header = b.left(b.indexOf("\r\n\r\n"));
          int length = 0;
          for (const auto &line : header.split('\n')) {
            if (line.toLower().startsWith("content-length:")) {
              length = line.mid(15).trimmed().toInt();
            }
          }
          if (b.size() - b.indexOf("\r\n\r\n") - 4 < length) {
            return;
          }
          put = b;
          pending = socket;
          return;
        }
        if (b.startsWith("GET /ws")) {
          socket->disconnectFromHost();
          return;
        }
        const QByteArray body =
            b.startsWith("GET /api/nodes")
                ? R"([{"node_type":"test.node","properties":[{"name":"value","default":7}]}])"
                : R"({"result":{"data":{"id":"test","updated_at":"r1","name":"old","graph":{"nodes":[],"edges":[]}}}})";
        socket->write(
            "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: " +
            QByteArray::number(body.size()) + "\r\n\r\n" + body);
        socket->disconnectFromHost();
      });
    });
    session.connectToServer(
        QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())),
        "secret");
    session.openWorkflow("test");
    QTRY_VERIFY(session.catalog().contains("nodes"));
    QCOMPARE(session.catalog()["nodes"]
                 .toArray()[0]
                 .toObject()["properties"]
                 .toArray()[0]
                 .toObject()["default"]
                 .toInt(),
             7);
    QTRY_COMPARE(session.workflow()["updated_at"].toString(), QString("r1"));
    auto snapshot = session.workflow();
    snapshot.insert("name", "first");
    session.setSnapshot(snapshot);
    session.save();
    QTRY_VERIFY(!put.isEmpty());
    QVERIFY(put.toLower().contains("authorization: bearer secret"));
    QVERIFY(put.contains("\"expected_updated_at\":\"r1\""));
    snapshot.insert("name", "second");
    session.setSnapshot(snapshot);
    const QByteArray response =
        R"({"result":{"data":{"id":"test","name":"first","updated_at":"r2"}}})";
    pending->write("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: " +
                   QByteArray::number(response.size()) + "\r\n\r\n" + response);
    pending->disconnectFromHost();
    QTRY_COMPARE(saved.count(), 1);
    QVERIFY(session.dirty());
    QCOMPARE(session.workflow()["name"].toString(), QString("second"));
    QSignalSpy conflicts(&session, &WorkflowSession::saveConflict);
    put.clear();
    session.save();
    QTRY_VERIFY(!put.isEmpty());
    QVERIFY(put.contains("\"expected_updated_at\":\"r2\""));
    const QByteArray conflict = R"({"error":{"message":"Conflict","data":{"code":"CONFLICT","httpStatus":409}}})";
    pending->write("HTTP/1.1 409 Conflict\r\nConnection: close\r\nContent-Length: " +
                   QByteArray::number(conflict.size()) + "\r\n\r\n" + conflict);
    pending->disconnectFromHost();
    QTRY_COMPARE(conflicts.count(), 1);
    QVERIFY(session.dirty());
    QCOMPARE(session.workflow()["name"].toString(), QString("second"));
    put.clear();
    session.save();
    QTest::qWait(20);
    QVERIFY(put.isEmpty()); // An unresolved conflict cannot silently overwrite.
    session.setSnapshot({{"id", "other"},
                         {"name", "local"},
                         {"graph", QJsonObject{{"nodes", QJsonArray{}},
                                               {"edges", QJsonArray{}}}}});
    QTest::qWait(20);
    QCOMPARE(saved.count(), 1);
    QCOMPARE(session.workflow()["id"].toString(), QString("other"));
    QVERIFY(session.dirty());
    QVERIFY(!session.saving());
    session.disconnectFromServer();
    QVERIFY(session.workflow().isEmpty());
  }
  // web/src/lib/websocket/openProjectSignal.ts: the project goes with every
  // socket open, and again whenever it changes while the socket is open.
  void openProjectGoesWithEverySocketOpen() {
    QWebSocketServer server("open project", QWebSocketServer::NonSecureMode);
    QVERIFY(server.listen(QHostAddress::LocalHost));
    QList<QJsonObject> commands;
    QPointer<QWebSocket> peer;
    connect(&server, &QWebSocketServer::newConnection, this, [&] {
      peer = server.nextPendingConnection();
      peer->setParent(&server);
      connect(peer, &QWebSocket::binaryMessageReceived, this, [&](const QByteArray &bytes) {
        const auto message = decodeMsgPack(bytes);
        QVERIFY(message);
        commands.append(message->toObject());
      });
    });
    // The web's envelope: type and command name the signal.
    const auto projects = [&commands] {
      QStringList ids;
      for (const auto &command : commands) {
        if (command["command"] == "set_open_project" && command["type"] == "set_open_project") {
          ids.append(command["data"].toObject()["project_id"].toString());
        }
      }
      return ids;
    };
    const QUrl origin(QString("http://127.0.0.1:%1").arg(server.serverPort()));
    WorkflowSession session;
    // Before a socket opens, a project change sends nothing.
    session.setOpenProject("p1");
    session.setOpenProject({});
    session.connectToServer(origin, {});
    QTRY_VERIFY(session.connected());
    // Personal is the loose bucket's id.
    QTRY_COMPARE(projects(), QStringList{"default"});
    session.setOpenProject("p1");
    QTRY_COMPARE(projects(), (QStringList{"default", "p1"}));
    // The same project sends nothing again.
    session.setOpenProject("p1");
    session.setOpenProject("personal:1");
    QTRY_COMPARE(projects(), (QStringList{"default", "p1", "default"}));
    session.setOpenProject("p2");
    QTRY_COMPARE(projects(), (QStringList{"default", "p1", "default", "p2"}));
    // A new socket starts without an open project, so it gets the current one.
    commands.clear();
    session.connectToServer(origin, {});
    QTRY_VERIFY(session.connected());
    QTRY_COMPARE(projects(), QStringList{"p2"});
    QCOMPARE(session.openProject(), QString("p2"));
    // A socket the server dropped sends it again when it reopens.
    ReconnectPolicy fast;
    fast.intervalMs = 10;
    fast.jitter = [] { return 0.0; };
    session.setReconnectPolicy(fast);
    commands.clear();
    QVERIFY(peer);
    // The 10 ms reconnect is shorter than a QTRY poll step, so polling for the
    // disconnected state could miss it. The scheduled reconnect proves the drop.
    QSignalSpy reconnects(&session, &WorkflowSession::reconnectScheduled);
    peer->close();
    QTRY_COMPARE(reconnects.count(), 1);
    QTRY_VERIFY(session.connected());
    QTRY_COMPARE(projects(), QStringList{"p2"});
  }
  // packages/websocket/src/lib/workflow-workspace.ts pushes these two changes.
  void folderFileChangesReachTheirSignals() {
    QWebSocketServer server("file changes", QWebSocketServer::NonSecureMode);
    QVERIFY(server.listen(QHostAddress::LocalHost));
    QPointer<QWebSocket> peer;
    connect(&server, &QWebSocketServer::newConnection, this, [&] {
      peer = server.nextPendingConnection();
      peer->setParent(&server);
    });
    WorkflowSession session;
    QSignalSpy files(&session, &WorkflowSession::workspaceFilesChanged);
    QSignalSpy documents(&session, &WorkflowSession::documentFileChanged);
    QSignalSpy workflowChanges(&session, &WorkflowSession::workflowChanged);
    session.connectToServer(QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())), {});
    QTRY_VERIFY(session.connected());
    QTRY_VERIFY(peer);
    workflowChanges.clear();
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{{"type", "resource_change"}, {"event", "updated"},
      {"resource_type", "workspacefile"}, {"resource", QJsonObject{{"id", "ws-1"}}}}));
    QTRY_COMPARE(files.count(), 1);
    QCOMPARE(files.first().first().toString(), QString("ws-1"));
    // A change that names no workspace still arrives, with an empty id.
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{{"type", "resource_change"}, {"event", "updated"},
      {"resource_type", "workspacefile"}, {"resource", QJsonObject{}}}));
    QTRY_COMPARE(files.count(), 2);
    QVERIFY(files.last().first().toString().isEmpty());
    const QJsonObject resource{{"id", "wf-1"}, {"type", "workflow"}, {"project_id", "p1"},
                               {"file_path", "Workflows/x.workflow.json"}, {"file_error", "Unexpected token"}};
    peer->sendBinaryMessage(encodeMsgPack(QJsonObject{{"type", "resource_change"}, {"event", "updated"},
      {"resource_type", "documentfile"}, {"resource", resource}}));
    QTRY_COMPARE(documents.count(), 1);
    QCOMPARE(documents.first().first().toJsonObject(), resource);
    QCOMPARE(files.count(), 2);
    // Neither change touches the open workflow.
    QCOMPARE(workflowChanges.count(), 0);
  }
  void jobChangeOnTheRunSocketRefreshesAccountJobs() {
    // One /ws per session: the host's change feed takes its events from the
    // run socket, and a job resource_change refreshes AccountJobs through
    // Rows::watch(Kind::Job).
    QTcpServer server;
    QVERIFY(server.listen(QHostAddress::LocalHost));
    QWebSocketServer wsServer("run socket", QWebSocketServer::NonSecureMode);
    // Shared between the test body and the nested server/socket callbacks.
    auto wsConnections = std::make_shared<int>(0);
    auto jobLists = std::make_shared<int>(0);
    auto jobExists = std::make_shared<bool>(false);
    auto peer = std::make_shared<QPointer<QWebSocket>>();
    connect(&wsServer, &QWebSocketServer::newConnection, &wsServer, [wsServerPtr = &wsServer, wsConnections, peer] {
      ++(*wsConnections);
      *peer = wsServerPtr->nextPendingConnection();
      (*peer)->setParent(wsServerPtr);
    });
    connect(&server, &QTcpServer::newConnection, &server, [serverPtr = &server, wsServerPtr = &wsServer, jobLists, jobExists] {
      auto *socket = serverPtr->nextPendingConnection();
      connect(socket, &QTcpSocket::readyRead, socket, [serverPtr, wsServerPtr, jobLists, jobExists, socket] {
        if (socket->property("handled").toBool()) { return; }
        const auto head = socket->peek(socket->bytesAvailable());
        const auto end = head.indexOf("\r\n\r\n");
        if (end < 0) { return; }
        socket->setProperty("handled", true);
        if (head.startsWith("GET /ws")) {
          disconnect(socket, &QTcpSocket::readyRead, socket, nullptr);
          wsServerPtr->handleConnection(socket);
          return;
        }
        socket->setParent(serverPtr);
        QByteArray body = "[]";
        if (head.startsWith("GET /trpc/jobs.list")) {
          ++(*jobLists);
          body = !(*jobExists) ? R"({"result":{"data":{"jobs":[]}}})"
                               : R"({"result":{"data":{"jobs":[{"id":"j1","user_id":"1","job_type":"workflow","status":"running","workflow_id":"","name":"Run"}]}}})";
        }
        socket->write("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: " +
                      QByteArray::number(body.size()) + "\r\n\r\n" + body);
        socket->disconnectFromHost();
      });
    });
    const QUrl base(QString("http://127.0.0.1:%1").arg(server.serverPort()));
    WorkflowSession session;
    QSignalSpy hosts(&session, &WorkflowSession::hostChanged);
    session.connectToServer(base, {});
    QTRY_VERIFY(session.connected());
    QTRY_COMPARE(hosts.size(), 1);
    auto jobs = nodetool::activity::AccountJobs::acquire(base, {}, QStringLiteral("1"));
    QTRY_VERIFY(*jobLists >= 1);
    QTest::qWait(400);
    const auto listsBefore = *jobLists;
    QVERIFY(jobs->typedRows().isEmpty());
    QVERIFY(*peer);
    *jobExists = true;
    (*peer)->sendBinaryMessage(encodeMsgPack(QJsonObject{{"type", "resource_change"}, {"event", "created"},
      {"resource_type", "job"}, {"resource", QJsonObject{{"id", "j1"}, {"updated_at", "r1"}}}}));
    QTRY_COMPARE(jobs->typedRows().size(), 1);
    QVERIFY(*jobLists > listsBefore);
    QTest::qWait(300);
    QCOMPARE(*wsConnections, 1);
    session.disconnectFromServer();
  }
  void tokenOverRemoteHttpShowsHostError() {
    // A token over non-loopback plain http:// opens no host. The status bar
    // detail names the reason. A loopback http:// server with a token opens one.
    WorkflowSession session;
    QSignalSpy hosts(&session, &WorkflowSession::hostChanged);
    QSignalSpy errors(&session, &WorkflowSession::errorOccurred);
    session.connectToServer(QUrl("http://192.0.2.10:9"), "secret-token");
    QTRY_VERIFY(session.connectionDetail().contains("https://"));
    QVERIFY(errors.count() >= 1);
    QCOMPARE(hosts.count(), 0);
    session.disconnectFromServer();
    QVERIFY(!session.connectionDetail().contains("https://"));
    QTcpServer server;
    QVERIFY(server.listen(QHostAddress::LocalHost));
    session.connectToServer(QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())), "secret-token");
    QTRY_VERIFY(hosts.count() >= 1 && hosts.last().first().value<std::shared_ptr<nodetool::node_editor::EditorHost>>());
    QVERIFY(session.connectionDetail().isEmpty());
    // A refused connect drops the live connection, so the state matches the detail.
    session.connectToServer(QUrl("http://192.0.2.10:9"), "secret-token");
    QTRY_VERIFY(hosts.last().first().value<std::shared_ptr<nodetool::node_editor::EditorHost>>() == nullptr);
    QCOMPARE(session.connectionState(), QString("idle"));
    QVERIFY(session.connectionDetail().contains("https://"));
    // Every loopback name ServerSession accepts passes, and a remote server without a token opens a host.
    const auto before = hosts.count();
    session.connectToServer(QUrl(QString("http://127.0.0.2:%1").arg(server.serverPort())), "secret-token");
    QVERIFY(!session.connectionDetail().contains("https://"));
    session.disconnectFromServer();
    session.connectToServer(QUrl("http://192.0.2.10:9"), {});
    QTRY_VERIFY(hosts.count() > before && hosts.last().first().value<std::shared_ptr<nodetool::node_editor::EditorHost>>());
    session.disconnectFromServer();
  }
  void connectOpensHostBesideCredentials() {
    // A1d: Connect opens an EditorHost off the UI thread and announces it with
    // hostChanged beside serverChanged. A disconnect revokes and drops it.
    QTcpServer server;
    QVERIFY(server.listen(QHostAddress::LocalHost));
    const QUrl origin(QString("http://127.0.0.1:%1").arg(server.serverPort()));
    WorkflowSession session;
    QSignalSpy hosts(&session, &WorkflowSession::hostChanged);
    QSignalSpy credentials(&session, &WorkflowSession::serverChanged);
    session.connectToServer(origin, "local-token", "user-7");
    QCOMPARE(credentials.size(), 1);
    QTRY_COMPARE(hosts.size(), 1);
    auto host = hosts.first().first().value<std::shared_ptr<EditorHost>>();
    QVERIFY(host);
    QCOMPARE(session.host(), host);
    QVERIFY(host->matches(origin, "local-token", "user-7"));
    QVERIFY(!host->revoked());

    // A reconnect replaces the host and revokes the old one, with no null report.
    session.connectToServer(origin, "other-token", "user-7");
    QVERIFY(host->revoked());
    QTRY_COMPARE(hosts.size(), 2);
    QVERIFY(hosts.at(1).first().value<std::shared_ptr<EditorHost>>());
    host = session.host();
    QVERIFY(host);

    session.disconnectFromServer();
    QVERIFY(host->revoked());
    QVERIFY(!session.host());
    QCOMPARE(hosts.size(), 3);
    QVERIFY(!hosts.at(2).first().value<std::shared_ptr<EditorHost>>());
  }
};
QTEST_GUILESS_MAIN(Tests)
#include "WorkflowSessionTests.moc"
