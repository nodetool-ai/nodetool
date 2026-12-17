#include "../support/OverlayProbe.h"
#include "ui/CanvasSurface.h"
#include "ui/EditorWindow.h"
#include "canvas/CanvasStyle.h"
#include "PropertyFixture.h"
#include "../support/MsgPack.h"
#include <QWebSocketServer>
#include <QWebSocket>
#include <QApplication>
#include <QDialog>
#include <QDir>
#include <QDragEnterEvent>
#include <QMenu>
#include <QMimeData>
#include <QQuickItem>
#include <QQuickWidget>
#include <QQuickWindow>
#include <QTimer>
#include <QTemporaryDir>
#include <QtTest>
using namespace nodetool;
namespace {
QJsonObject node(const QString &id) {
  auto n = property_fixture::node(id);
  n["data"] = QJsonObject{{"Text", "baseline"}, {"Count", 2}, {"Ratio", 0.5}};
  n["ui_properties"] = QJsonObject{{"position", QJsonObject{{"x", 450}, {"y", 400}}}};
  n["future"] = QJsonObject{{"preserved", true}};
  return n;
}
QJsonArray compactCatalog() {
  auto metadata = property_fixture::catalog().first().toObject();
  const auto properties = metadata["properties"].toArray();
  metadata["properties"] = QJsonArray{properties[0], properties[2], properties[3]};
  return {metadata};
}
QJsonObject workflow() {
  QJsonArray nodes;
  for (int i = 0; i < 8; ++i) { nodes.append(node(QString("n%1").arg(i))); }
  QJsonArray edges;
  for (int i = 1; i < 7; ++i) { edges.append(QJsonObject{{"id", QString("e%1").arg(i)}, {"source", QString("n%1").arg((i - 1) / 2)}, {"target", QString("n%1").arg(i)}, {"sourceHandle", "out"}, {"targetHandle", "Text"}}); }
  return {{"name", "Canvas authoring fixture"}, {"graph", QJsonObject{{"nodes", nodes}, {"edges", edges}}}};
}
QPointF position(const QJsonObject &node) {
  const auto p = node["ui_properties"].toObject()["position"].toObject();
  return {p["x"].toDouble(), p["y"].toDouble()};
}
QQuickItem *find(QQuickItem *root, const QString &name) {
  if (root->objectName() == name) { return root; }
  for (auto child : root->childItems()) { if (auto found = find(child, name)) { return found; } }
  return nullptr;
}
}
class CanvasAuthoringTest final : public QObject {
 Q_OBJECT
private slots:
 void runSelectionTransmitsOnlyRequestedRegion() {
  QWebSocketServer server("native selected run", QWebSocketServer::NonSecureMode);
  QVERIFY(server.listen(QHostAddress::LocalHost));
  QList<QJsonObject> commands;
  QPointer<QWebSocket> peer;
  connect(&server, &QWebSocketServer::newConnection, this, [&] {
    peer = server.nextPendingConnection(); peer->setParent(&server);
    connect(peer, &QWebSocket::binaryMessageReceived, this, [&](const QByteArray &bytes) {
      // The open-project signal goes with every socket open. WorkflowSessionTests checks it.
      const auto value = node_editor::decodeMsgPack(bytes); QVERIFY(value); if (value->toObject()["command"] != "set_open_project") { commands.append(value->toObject()); }
    });
  });
  EditorWindow window; window.setCatalog(property_fixture::catalog());
  QVERIFY(window.document()->load(workflow())); window.show(); QTest::qWait(60);
  window.session()->connectToServer(QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())), {});
  QTRY_VERIFY(window.session()->connected());
  window.setCatalog(compactCatalog());
  window.action("Run selected"); QTest::qWait(20); QVERIFY(commands.isEmpty());
  window.action("Auto layout"); QTest::qWait(60);
  const auto authored = window.document()->snapshot();
  QVERIFY(window.selectNode("n1"));
  test::OverlayProbe toolbar;
  QTRY_VERIFY((toolbar = test::overlay(window, "SelectionToolbar.qml", true))); QTest::qWait(50);
  const auto control = find(toolbar->rootObject(), "selection-run-selected"); QVERIFY(control); QVERIFY(control->isVisible());
  QSignalSpy clicked(control, SIGNAL(clicked()));
  QTest::mouseClick(toolbar->quickWindow(), Qt::LeftButton, Qt::NoModifier, control->mapToScene(QPointF(control->width()/2, control->height()/2)).toPoint());
  QCOMPARE(clicked.count(), 1);
  QTRY_COMPARE_WITH_TIMEOUT(commands.size(), 1, 1000);
  QCOMPARE(commands.first()["command"].toString(), QString("run_job"));
  const auto graph = commands.first()["data"].toObject()["graph"].toObject();
  QSet<QString> actual;
  for (const auto &value : graph["nodes"].toArray()) { actual.insert(value.toObject()["id"].toString()); }
  QCOMPARE(actual, (QSet<QString>{"n0", "n1"}));
  QCOMPARE(graph["edges"].toArray().size(), 1);
  QCOMPARE(window.runOutput()->runs().size(), 1);
  const auto job = commands.first()["data"].toObject()["job_id"].toString(); QVERIFY(!job.isEmpty());
  // Several cards wait for the active run. A lone card is Run node, an independent job that the web never blocks
  // (useRunFromHere.ts returns isWorkflowRunning: false), which NodeActionsTest covers.
  auto authoringModel = window.findChild<WorkflowGraphModel *>(); QVERIFY(authoringModel);
  for (const auto id : authoringModel->allNodeIds()) { if (authoringModel->resourceId(id) == "n0") { window.canvas().selection().setNode(id, true); } }
  QCOMPARE(window.selectedCount(), 2);
  window.action("Run selected"); QTest::qWait(20); QCOMPARE(commands.size(), 1);
  QVERIFY(window.selectNode("n1"));
  window.action("Stop"); QTRY_COMPARE(commands.size(), 2);
  QCOMPARE(commands[1]["command"].toString(), QString("cancel_job")); QCOMPARE(commands[1]["data"].toObject()["job_id"].toString(), job);
  window.session()->reconnectRuns(); QTRY_COMPARE(commands.size(), 3);
  QCOMPARE(commands[2]["command"].toString(), QString("reconnect_job")); QCOMPARE(commands[2]["data"].toObject()["job_id"].toString(), job);
  peer->sendBinaryMessage(node_editor::encodeMsgPack(QJsonObject{{"type", "generation_complete"}, {"job_id", job}, {"job_seq", 1}, {"node_id", "n0"}, {"outputs", QJsonObject{{"out", "cached upstream"}}}}));
  peer->sendBinaryMessage(node_editor::encodeMsgPack(QJsonObject{{"type", "node_update"}, {"job_id", job}, {"job_seq", 2}, {"node_id", "n1"}, {"status", "completed"}, {"result", QJsonObject{{"out", "selected result"}}}}));
  peer->sendBinaryMessage(node_editor::encodeMsgPack(QJsonObject{{"type", "job_update"}, {"job_id", job}, {"job_seq", 3}, {"status", "completed"}}));
  QTRY_VERIFY(!window.runActive()); QCOMPARE(window.runOutput()->runs().size(), 1);
  QTRY_COMPARE(window.message(), QString("Run completed"));
  QTRY_VERIFY([&] { for (const auto &entry : window.runOutput()->entries()) { if (entry.toMap()["text"].toString().contains("selected result")) { return true; } } return false; }());
  QCOMPARE(window.document()->snapshot(), authored);
  auto cacheMetadata=compactCatalog().first().toObject(); cacheMetadata["cache_ttl"]="forever"; window.setCatalog({cacheMetadata});
  window.action("Run selected"); QTRY_COMPARE(commands.size(),4);
  const auto reusedGraph=commands.last()["data"].toObject()["graph"].toObject();
  QCOMPARE(reusedGraph["nodes"].toArray().size(),1); QVERIFY(reusedGraph["edges"].toArray().isEmpty());
  QCOMPARE(reusedGraph["nodes"].toArray().first().toObject()["data"].toObject()["Text"].toString(),QString("cached upstream"));
  QVERIFY(window.message().contains("Reused upstream nodes: 1")); QCOMPARE(window.document()->snapshot(),authored);
  QQuickItem *history=nullptr;
  for(auto panel:window.findChildren<QQuickWidget *>()){if(panel->source().fileName()=="RunOutput.qml"){history=find(panel->rootObject(),"run-history");}}
  QVERIFY(history);
  QTRY_COMPARE(history->property("currentValue").toString(),window.runOutput()->selectedRunId());
  for (const bool dark : {true, false}) {
    window.setDarkTheme(dark); window.fit(); QTest::qWait(100);
    const auto output = qEnvironmentVariable("NODETOOL_CANVAS_CAPTURE_DIR");
    if (!output.isEmpty()) { QVERIFY(QDir().mkpath(output)); QVERIFY(window.grab().save(output + (dark ? "/run-selected-reuse-dark.png" : "/run-selected-reuse-light.png"))); }
  }
  const auto reusedJob=commands.last()["data"].toObject()["job_id"].toString();
  peer->sendBinaryMessage(node_editor::encodeMsgPack(QJsonObject{{"type","job_update"},{"job_id",reusedJob},{"job_seq",1},{"status","completed"}}));
  QTRY_VERIFY(!window.runActive());
 }
 void bypassSelectionUndoAndReopen() {
  EditorWindow window; window.setCatalog(compactCatalog());
  QVERIFY(window.document()->load(workflow())); window.show(); QTest::qWait(80);
  window.action("Auto layout"); QTest::qWait(60);
  const auto original = window.document()->snapshot();
  QVERIFY(window.selectNode("n1"));
  auto model = window.findChild<WorkflowGraphModel *>(); QVERIFY(model);
  for (const auto id : model->allNodeIds()) { if (model->resourceId(id) == "n2") { window.canvas().selection().setNode(id, true); } }
  QCOMPARE(window.selectedCount(), 2); QVERIFY(!window.selectionDisabled());
  test::OverlayProbe toolbar;
  QTRY_VERIFY((toolbar = test::overlay(window, "SelectionToolbar.qml", true))); QTest::qWait(60);
  auto control = find(toolbar->rootObject(), "selection-disable-selected"); QVERIFY(control); QVERIFY(control->isVisible());
  const auto count = window.document()->undoStack()->count();
  QTest::mouseClick(toolbar->quickWindow(), Qt::LeftButton, Qt::NoModifier, control->mapToScene(QPointF(control->width()/2, control->height()/2)).toPoint());
  QTRY_VERIFY(window.selectionDisabled()); QCOMPARE(window.document()->undoStack()->count(), count + 1);
  const auto disabled = window.document()->snapshot();
  for (const auto &value : original["graph"].toObject()["nodes"].toArray()) {
    auto expected = value.toObject(); const auto id = expected["id"].toString();
    if (id == "n1" || id == "n2") { auto ui = expected["ui_properties"].toObject(); ui["bypassed"] = true; expected["ui_properties"] = ui; }
    QCOMPARE(window.document()->node(id), expected); QVERIFY(!window.document()->node(id).contains("disabled"));
  }
  QTRY_VERIFY([&] { for (const auto id : model->allNodeIds()) { if (model->resourceId(id) == "n1") { return model->bypassed(id); } } return false; }());
  QTemporaryDir directory; QVERIFY(directory.isValid()); const auto path = directory.filePath("disabled.json");
  QVERIFY(window.saveFile(path));
  EditorWindow reopened; reopened.setCatalog(compactCatalog()); QVERIFY(reopened.openFile(path)); QCOMPARE(reopened.document()->snapshot(), disabled);
  window.action("Undo"); QCOMPARE(window.document()->snapshot(), original);
  window.action("Redo"); QCOMPARE(window.document()->snapshot(), disabled);
  QTest::qWait(80); control = find(toolbar->rootObject(), "selection-enable-selected"); QVERIFY(control);
  QTest::mouseClick(toolbar->quickWindow(), Qt::LeftButton, Qt::NoModifier, control->mapToScene(QPointF(control->width()/2, control->height()/2)).toPoint());
  QTRY_VERIFY(!window.selectionDisabled());
  QVERIFY(!window.document()->node("n1")["ui_properties"].toObject()["bypassed"].toBool());
  window.action("Undo"); QCOMPARE(window.document()->snapshot(), disabled);
  window.action("Disable selected");
  QVERIFY(window.selectNode("n1"));
  for (const bool dark : {true, false}) {
    window.setDarkTheme(dark); window.fit(); QTest::qWait(120);
    const auto output = qEnvironmentVariable("NODETOOL_CANVAS_CAPTURE_DIR");
    if (!output.isEmpty()) { QVERIFY(QDir().mkpath(output)); QVERIFY(window.grab().save(output + (dark ? "/disabled-selected-dark.png" : "/disabled-selected-light.png"))); }
  }
 }
 void layoutMenuUndoAndSelection() {
  EditorWindow window;
  window.setCatalog(compactCatalog());
  const auto original = workflow();
  QVERIFY(window.document()->load(original)); window.show(); QTest::qWait(100);
  auto menu = window.findChild<QMenu *>("application-menu-node"); QVERIFY(menu);
  QAction *layout = nullptr;
  for (auto action : menu->actions()) { if (action->text() == "Auto Layout") { layout = action; } }
  QVERIFY(layout);
  emit menu->aboutToShow();
  QVERIFY(layout->isEnabled());
  layout->trigger();
  QTRY_COMPARE(window.document()->undoStack()->count(), 1);
  QTRY_VERIFY(position(window.document()->node("n0")) != QPointF(450, 400));
    // Document commands precede the coalesced canvas projection.
    QCoreApplication::processEvents();
  auto model = window.findChild<WorkflowGraphModel *>(); QVERIFY(model);
  const auto ids = model->allNodeIds();
  for (const auto a : ids) {
    const auto rectA = window.canvas().nodeBounds(a);
    for (const auto b : ids) { if (a != b) { QVERIFY(!rectA.intersects(window.canvas().nodeBounds(b))); } }
  }
  QCOMPARE(window.document()->graph()["edges"], original["graph"].toObject()["edges"]);
  window.action("Undo"); QCOMPARE(window.document()->snapshot(), original);
  window.action("Redo");
  QTest::qWait(60);
  const auto arranged = window.document()->snapshot();
  QVERIFY(window.selectNode("n1"));
  for (const auto id : model->allNodeIds()) { if (model->resourceId(id) == "n5") { window.canvas().selection().setNode(id, true); } }
  const auto beforeCount = window.document()->undoStack()->count();
  window.action("Layout selection");
  QCOMPARE(window.document()->undoStack()->count(), beforeCount + 1);
  for (const auto &value : arranged["graph"].toObject()["nodes"].toArray()) {
    const auto n = value.toObject(); const auto id = n["id"].toString();
    if (id != "n1" && id != "n5") { QCOMPARE(window.document()->node(id), n); }
  }
  window.action("Undo"); QCOMPARE(window.document()->snapshot(), arranged);
  window.action("Clear selection");
  window.action("Layout selection"); QCOMPARE(window.document()->snapshot(), arranged);
  QVERIFY(window.message().contains("Select nodes"));
  window.action("Auto layout");
  for (const bool dark : {true, false}) {
    window.setDarkTheme(dark); window.fit(); QVERIFY(window.selectNode("n1")); QTest::qWait(150);
    const auto directory = qEnvironmentVariable("NODETOOL_CANVAS_CAPTURE_DIR");
    if (!directory.isEmpty()) { QVERIFY(QDir().mkpath(directory)); QVERIFY(window.grab().save(directory + (dark ? "/layout-selected-dark.png" : "/layout-selected-light.png"))); }
  }
 }
 void dropCoordinatesDefaultsAndUndo() {
  EditorWindow window; window.setCatalog(property_fixture::catalog()); window.show(); QTest::qWait(80);
  auto view = &window.canvas(); QVERIFY(view);
  view->scaleBy(0.63, CanvasSurface::ZoomAnchor::Center); view->centerOn(QPointF(721, -213));
  const QPoint point(173, 219); const auto expected = view->mapToScene(point);
  QMimeData mime; mime.setData("application/x-nodetool-node-type", "fixture.Properties");
  QDragEnterEvent enter(QPointF(point), Qt::CopyAction, &mime, Qt::LeftButton, Qt::NoModifier);
  QApplication::sendEvent(&view->viewportWidget(), &enter); QVERIFY(enter.isAccepted());
  QDragMoveEvent move(QPointF(point), Qt::CopyAction, &mime, Qt::LeftButton, Qt::NoModifier);
  QApplication::sendEvent(&view->viewportWidget(), &move); QVERIFY(move.isAccepted());
  QDropEvent drop(point, Qt::CopyAction, &mime, Qt::LeftButton, Qt::NoModifier);
  QApplication::sendEvent(&view->viewportWidget(), &drop); QVERIFY(drop.isAccepted());
  QCOMPARE(window.document()->nodes().size(), 1); QCOMPARE(window.document()->undoStack()->count(), 1);
  const auto added = window.document()->nodes().first().toObject();
  QCOMPARE(position(added), expected); QCOMPARE(added["data"].toObject()["Count"].toInt(), 2);
  window.action("Undo"); QVERIFY(window.document()->nodes().isEmpty());
  window.action("Redo"); QCOMPARE(window.document()->nodes().first().toObject(), added);
 }
 void invalidDropAndReadOnly() {
  EditorWindow window; window.setCatalog(property_fixture::catalog()); window.show(); QTest::qWait(60);
  auto view = &window.canvas(); QVERIFY(view);
  const auto initial = window.document()->snapshot();
  for (const auto bytes : {QByteArray("unknown.Type"), QByteArray("fixture.Properties\0suffix", 25), QByteArray(5000, 'x'), QByteArray("{\"type\":\"fixture.Properties\"}")}) {
    QMimeData mime; mime.setData("application/x-nodetool-node-type", bytes);
    QDragEnterEvent enter(QPointF(30,30), Qt::CopyAction, &mime, Qt::LeftButton, Qt::NoModifier);
    QApplication::sendEvent(&view->viewportWidget(), &enter); QVERIFY(!enter.isAccepted());
    QDropEvent drop(QPointF(30,30), Qt::CopyAction, &mime, Qt::LeftButton, Qt::NoModifier);
    QApplication::sendEvent(&view->viewportWidget(), &drop); QVERIFY(!drop.isAccepted());
    QCOMPARE(window.document()->snapshot(), initial);
  }
  auto locked = workflow(); auto graph = locked["graph"].toObject(); graph["links"] = QJsonArray{QJsonObject{{"future", true}}}; locked["graph"] = graph;
  QVERIFY(window.document()->load(locked)); QVERIFY(window.readOnly());
  window.action("Auto layout"); window.action("Layout selection");
  window.action("Run selected"); window.action("Disable selected"); window.action("Enable selected");
  window.addNode("fixture.Properties");
  QMimeData mime; mime.setData("application/x-nodetool-node-type", "fixture.Properties");
  QDragEnterEvent enter(QPointF(30,30), Qt::CopyAction, &mime, Qt::LeftButton, Qt::NoModifier);
  QApplication::sendEvent(&view->viewportWidget(), &enter); QVERIFY(!enter.isAccepted());
  QCOMPARE(window.document()->snapshot(), locked); QCOMPARE(window.document()->undoStack()->count(), 0);
 }
 void catalogDragGestureDoesNotClick() {
  EditorWindow window; window.setCatalog(property_fixture::catalog()); window.show(); window.action("Toggle nodes"); QTest::qWait(100);
  QQuickWidget *catalog = nullptr;
  for (auto panel : window.findChildren<QQuickWidget *>()) { if (panel->source().fileName() == "Catalog.qml") { catalog = panel; } }
  QVERIFY(catalog); auto row = find(catalog->rootObject(), "catalog-node-fixture.Properties"); QVERIFY(row);
  auto handler = row->findChild<QObject *>("catalog-drag-fixture.Properties"); QVERIFY(handler);
  QSignalSpy activation(handler, SIGNAL(activeChanged())); QVERIFY(activation.isValid());
  const auto point = row->mapToScene(QPointF(row->width()/2,row->height()/2)).toPoint();
  QTest::mousePress(catalog->quickWindow(), Qt::LeftButton, Qt::NoModifier, point);
  QTest::mouseMove(catalog->quickWindow(), point + QPoint(35, 0), 30);
  QTest::mouseMove(catalog->quickWindow(), point + QPoint(70, 0), 30);
  QTest::mouseRelease(catalog->quickWindow(), Qt::LeftButton, Qt::NoModifier, point + QPoint(70, 0));
  QVERIFY(activation.count() >= 1);
  QVERIFY(window.document()->nodes().isEmpty()); QCOMPARE(window.document()->undoStack()->count(), 0);
 }
 void catalogClickStillAdds() {
  EditorWindow window; window.setCatalog(property_fixture::catalog()); window.show(); window.action("Toggle nodes"); QTest::qWait(100);
  QQuickWidget *catalog = nullptr;
  for (auto panel : window.findChildren<QQuickWidget *>()) { if (panel->source().fileName() == "Catalog.qml") { catalog = panel; } }
  QVERIFY(catalog); auto row = find(catalog->rootObject(), "catalog-node-fixture.Properties"); QVERIFY(row);
  const auto point = row->mapToScene(QPointF(row->width()/2,row->height()/2)).toPoint();
  QTest::mouseClick(catalog->quickWindow(), Qt::LeftButton, Qt::NoModifier, point);
  QTRY_COMPARE(window.document()->nodes().size(), 1); QCOMPARE(window.document()->undoStack()->count(), 1);
 }
 // web/src/stores/NodeStore.ts autoLayout and core/graph.ts: the top left of the top-level nodes stays
 // where it was, a group is resized to fit its laid out children plus 50, and it is one undo step.
 void autoLayoutKeepsTheAnchorFitsGroupsAndUndoesOnce() {
  EditorWindow window; window.setCatalog(compactCatalog());
  QJsonObject group{{"id", "g"}, {"type", "nodetool.workflows.base_node.Group"},
      {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", 320}, {"y", 240}}}, {"width", 1400}, {"height", 1200}, {"future", true}}}};
  auto first = node("c1"); first["parent_id"] = "g"; first["ui_properties"] = QJsonObject{{"position", QJsonObject{{"x", 700}, {"y", 700}}}};
  auto second = node("c2"); second["parent_id"] = "g"; second["ui_properties"] = QJsonObject{{"position", QJsonObject{{"x", 10}, {"y", 10}}}};
  auto outside = node("o"); outside["ui_properties"] = QJsonObject{{"position", QJsonObject{{"x", 900}, {"y", 1500}}}};
  const QJsonArray edges{QJsonObject{{"id", "inner"}, {"source", "c1"}, {"target", "c2"}, {"sourceHandle", "out"}, {"targetHandle", "Text"}}};
  QVERIFY(window.document()->load({{"graph", QJsonObject{{"nodes", QJsonArray{group, first, second, outside}}, {"edges", edges}}}}));
  window.resize(1500, 900); window.show(); window.fit(); QTest::qWait(80);
  const auto original = window.document()->snapshot();
  window.action("Auto layout"); QTest::qWait(80);
  QCOMPARE(window.document()->undoStack()->count(), 1);
  // The top left of the top-level nodes is where it was: the group at 320, 240 and the node at 900, 1500.
  const auto g = window.document()->node("g"), c1 = window.document()->node("c1"), c2 = window.document()->node("c2"), o = window.document()->node("o");
  QCOMPARE(std::min(position(g).x(), position(o).x()), 320.0);
  QCOMPARE(std::min(position(g).y(), position(o).y()), 240.0);
  // The padding of 50 leads the children and trails them inside the resized group.
  QCOMPARE(position(c1), QPointF(50, 50));
  const auto right = std::max(position(c1).x() + 280.0, position(c2).x() + 280.0);
  QVERIFY(position(c2).x() > position(c1).x());
  const auto ui = g["ui_properties"].toObject();
  QVERIFY2(ui["width"].toDouble() >= right + 50 && ui["width"].toDouble() < right + 50 + 400, qPrintable(QString::number(ui["width"].toDouble())));
  QVERIFY(ui["width"].toDouble() < 1400 && ui["height"].toDouble() < 1200);
  QCOMPARE(ui["future"].toBool(), true);
  const auto directory = qEnvironmentVariable("NODETOOL_CANVAS_CAPTURE_DIR");
  for (const bool dark : {true, false}) {
    window.setDarkTheme(dark); window.fit(); QTest::qWait(150);
    if (!directory.isEmpty()) { QVERIFY(QDir().mkpath(directory)); QVERIFY(window.grab().save(directory + (dark ? "/layout-group-dark.png" : "/layout-group-light.png"))); }
  }
  window.action("Undo"); QCOMPARE(window.document()->snapshot(), original);
  window.action("Redo"); QCOMPARE(window.document()->node("g")["ui_properties"].toObject()["width"].toDouble(), ui["width"].toDouble());
 }

 void stopCancelsOldestActiveRunWhenSecondRunIsQueued() {
  QWebSocketServer server("runs", QWebSocketServer::NonSecureMode);
  QVERIFY(server.listen(QHostAddress::LocalHost, 0));
  QList<QJsonObject> commands;
  QPointer<QWebSocket> peer;
  QObject::connect(&server, &QWebSocketServer::newConnection, &server, [&] {
    peer = server.nextPendingConnection();
    QObject::connect(peer, &QWebSocket::binaryMessageReceived, peer, [&](const QByteArray &bytes) {
      const auto decoded = node_editor::decodeMsgPack(bytes);
      if (!decoded) { return; }
      const auto frame = decoded->toObject();
      if (frame["command"].toString() == "run_job" || frame["command"].toString() == "cancel_job") {
        commands.append(frame);
      }
    });
  });
  EditorWindow window;
  window.setCatalog(compactCatalog());
  QVERIFY(window.document()->load({{"id", "wf-q"}, {"name", "Queued"}, {"graph", QJsonObject{{"nodes", QJsonArray{node("n0")}}, {"edges", QJsonArray{}}}}}));
  window.session()->connectToServer(QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())), "tok");
  QTRY_VERIFY(window.session()->connected());

  window.action("Run");
  QTRY_COMPARE_WITH_TIMEOUT(commands.size(), 1, 1000);
  const auto firstJob = commands[0]["data"].toObject()["job_id"].toString();
  QVERIFY(!firstJob.isEmpty());
  peer->sendBinaryMessage(node_editor::encodeMsgPack(QJsonObject{{"type", "job_update"}, {"job_id", firstJob}, {"job_seq", 1}, {"status", "running"}}));
  QTRY_VERIFY(window.runActive());

  // Queue a second run while the first is still active.
  window.action("Run");
  QTRY_COMPARE_WITH_TIMEOUT(commands.size(), 2, 1000);
  const auto secondJob = commands[1]["data"].toObject()["job_id"].toString();
  QVERIFY(!secondJob.isEmpty());
  QVERIFY(secondJob != firstJob);

  // Stop must cancel the oldest (running) job first, matching Toolbar.qml's currentJob.
  window.action("Stop");
  QTRY_COMPARE_WITH_TIMEOUT(commands.size(), 3, 1000);
  QCOMPARE(commands[2]["command"].toString(), QString("cancel_job"));
  QCOMPARE(commands[2]["data"].toObject()["job_id"].toString(), firstJob);

  // Once the first job settles as cancelled, Stop cancels the second job.
  peer->sendBinaryMessage(node_editor::encodeMsgPack(QJsonObject{{"type", "job_update"}, {"job_id", firstJob}, {"job_seq", 2}, {"status", "cancelled"}}));
  QTRY_VERIFY([&] {
    for (const auto &item : window.session()->queue()) {
      const auto row = item.toMap();
      if (row["jobId"].toString() == firstJob) { return row["terminal"].toBool(); }
    }
    return false;
  }());

  window.action("Stop");
  QTRY_COMPARE_WITH_TIMEOUT(commands.size(), 4, 1000);
  QCOMPARE(commands[3]["command"].toString(), QString("cancel_job"));
  QCOMPARE(commands[3]["data"].toObject()["job_id"].toString(), secondJob);
 }

 void triggerTestDialogHandlesWebhookEmailAndFileWatch() {
  QWebSocketServer server("runs", QWebSocketServer::NonSecureMode);
  QVERIFY(server.listen(QHostAddress::LocalHost, 0));
  auto commands = std::make_shared<QList<QJsonObject>>();
  QObject::connect(&server, &QWebSocketServer::newConnection, &server, [serverPtr = &server, commands] {
    auto *peer = serverPtr->nextPendingConnection();
    QObject::connect(peer, &QWebSocket::binaryMessageReceived, peer, [commands](const QByteArray &bytes) {
      const auto decoded = node_editor::decodeMsgPack(bytes);
      if (!decoded) { return; }
      const auto frame = decoded->toObject();
      if (frame["command"].toString() == "run_job") { commands->append(frame); }
    });
  });
  QJsonObject hookMeta{
      {"node_type", "nodetool.triggers.WebhookTrigger"},
      {"title", "Webhook Trigger"},
      {"is_trigger", true},
      {"properties", QJsonArray{}},
      {"outputs", QJsonArray{QJsonObject{{"name", "body"}, {"type", QJsonObject{{"type", "any"}}}}}},
  };
  QJsonObject emailMeta{
      {"node_type", "lib.mail.EmailTrigger"},
      {"title", "Email Trigger"},
      {"is_trigger", true},
      {"properties", QJsonArray{}},
      {"outputs", QJsonArray{QJsonObject{{"name", "subject"}, {"type", QJsonObject{{"type", "str"}}}}}},
  };
  QJsonObject watchMeta{
      {"node_type", "nodetool.triggers.FileWatchTrigger"},
      {"title", "File Watch Trigger"},
      {"is_trigger", true},
      {"properties", QJsonArray{QJsonObject{{"name", "path"}, {"type", QJsonObject{{"type", "str"}}}, {"default", "."}}}},
      {"outputs", QJsonArray{QJsonObject{{"name", "path"}, {"type", QJsonObject{{"type", "str"}}}}}},
  };
  EditorWindow window;
  window.setCatalog({hookMeta, emailMeta, watchMeta});
  QJsonObject hookNode{{"id", "hook"}, {"type", "nodetool.triggers.WebhookTrigger"}, {"data", QJsonObject{}},
                       {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", 0}, {"y", 0}}}}}};
  QJsonObject emailNode{{"id", "mail"}, {"type", "lib.mail.EmailTrigger"}, {"data", QJsonObject{}},
                        {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", 320}, {"y", 0}}}}}};
  QJsonObject watchNode{{"id", "watch"}, {"type", "nodetool.triggers.FileWatchTrigger"}, {"data", QJsonObject{{"path", "/data/inbox"}}},
                        {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", 640}, {"y", 0}}}}}};
  QVERIFY(window.document()->load({{"id", "wf-trig"}, {"name", "Triggers"}, {"graph", QJsonObject{{"nodes", QJsonArray{hookNode, emailNode, watchNode}}, {"edges", QJsonArray{}}}}}));
  window.session()->connectToServer(QUrl(QString("http://127.0.0.1:%1").arg(server.serverPort())), "tok");
  QTRY_VERIFY(window.session()->connected());

  // 1. WebhookTrigger: validates JSON and fires webhook envelope.
  window.showTriggerTestDialog(QStringLiteral("hook"));
  auto *dialog = window.findChild<QDialog *>(QStringLiteral("trigger-test-dialog-host"));
  QVERIFY(dialog != nullptr);
  auto *view = dialog->findChild<QQuickWidget *>(QStringLiteral("trigger-test-dialog-view"));
  QVERIFY(view != nullptr);
  auto *root = view->rootObject();
  QVERIFY(root != nullptr);
  auto *body = root->findChild<QQuickItem *>(QStringLiteral("webhook-test-body"));
  auto *headers = root->findChild<QQuickItem *>(QStringLiteral("webhook-test-headers"));
  auto *query = root->findChild<QQuickItem *>(QStringLiteral("webhook-test-query"));
  auto *path = root->findChild<QQuickItem *>(QStringLiteral("webhook-test-path"));
  QVERIFY(body && headers && query && path);
  body->setProperty("text", QStringLiteral("{broken"));
  QVERIFY(QMetaObject::invokeMethod(root, "submit"));
  QVERIFY(!root->property("validationError").toString().isEmpty());
  QCOMPARE(commands->size(), 0);
  path->setProperty("text", QStringLiteral("/orders"));
  body->setProperty("text", QStringLiteral("{\"order\":7}"));
  headers->setProperty("text", QStringLiteral("{\"x-sig\":\"ok\"}"));
  query->setProperty("text", QStringLiteral("{\"dry\":\"1\"}"));
  QVERIFY(QMetaObject::invokeMethod(root, "submit"));
  QTRY_COMPARE_WITH_TIMEOUT(commands->size(), 1, 2000);
  {
    const auto trigger = commands->at(0)["data"].toObject()["trigger_event"].toObject();
    QCOMPARE(trigger["node_id"].toString(), QStringLiteral("hook"));
    const auto payload = trigger["payload"].toObject();
    QCOMPARE(payload["method"].toString(), QStringLiteral("POST"));
    QCOMPARE(payload["path"].toString(), QStringLiteral("/orders"));
    QCOMPARE(payload["body"].toObject()["order"].toInt(), 7);
    QCOMPARE(payload["headers"].toObject()["x-sig"].toString(), QStringLiteral("ok"));
    QCOMPARE(payload["query"].toObject()["dry"].toString(), QStringLiteral("1"));
  }

  // 2. EmailTrigger: fires { source: "email", email: { from, subject, body, date, message_id } }.
  window.showTriggerTestDialog(QStringLiteral("mail"));
  dialog = window.findChild<QDialog *>(QStringLiteral("trigger-test-dialog-host"));
  QVERIFY(dialog != nullptr);
  view = dialog->findChild<QQuickWidget *>(QStringLiteral("trigger-test-dialog-view"));
  QVERIFY(view != nullptr);
  root = view->rootObject();
  QVERIFY(root != nullptr);
  auto *from = root->findChild<QQuickItem *>(QStringLiteral("email-test-from"));
  auto *subject = root->findChild<QQuickItem *>(QStringLiteral("email-test-subject"));
  auto *emailBody = root->findChild<QQuickItem *>(QStringLiteral("email-test-body"));
  auto *msgId = root->findChild<QQuickItem *>(QStringLiteral("email-test-message-id"));
  QVERIFY(from && subject && emailBody && msgId);
  from->setProperty("text", QStringLiteral("alice@example.com"));
  subject->setProperty("text", QStringLiteral("Invoice #9"));
  emailBody->setProperty("text", QStringLiteral("Attached."));
  msgId->setProperty("text", QStringLiteral("msg-9"));
  QVERIFY(QMetaObject::invokeMethod(root, "submit"));
  QTRY_COMPARE_WITH_TIMEOUT(commands->size(), 2, 2000);
  {
    const auto trigger = commands->at(1)["data"].toObject()["trigger_event"].toObject();
    QCOMPARE(trigger["node_id"].toString(), QStringLiteral("mail"));
    const auto payload = trigger["payload"].toObject();
    QCOMPARE(payload["source"].toString(), QStringLiteral("email"));
    const auto email = payload["email"].toObject();
    QCOMPARE(email["from"].toString(), QStringLiteral("alice@example.com"));
    QCOMPARE(email["subject"].toString(), QStringLiteral("Invoice #9"));
    QCOMPARE(email["body"].toString(), QStringLiteral("Attached."));
    QCOMPARE(email["message_id"].toString(), QStringLiteral("msg-9"));
    QVERIFY(!email["date"].toString().isEmpty());
  }

  // 3. FileWatchTrigger: prefills path from node.data.path and fires { event, path, dest_path, is_directory }.
  window.showTriggerTestDialog(QStringLiteral("watch"));
  dialog = window.findChild<QDialog *>(QStringLiteral("trigger-test-dialog-host"));
  QVERIFY(dialog != nullptr);
  view = dialog->findChild<QQuickWidget *>(QStringLiteral("trigger-test-dialog-view"));
  QVERIFY(view != nullptr);
  root = view->rootObject();
  QVERIFY(root != nullptr);
  auto *filePath = root->findChild<QQuickItem *>(QStringLiteral("filewatch-test-path"));
  QVERIFY(filePath != nullptr);
  QCOMPARE(filePath->property("text").toString(), QStringLiteral("/data/inbox/sample.txt"));
  filePath->setProperty("text", QStringLiteral("/data/inbox/report.pdf"));
  QVERIFY(QMetaObject::invokeMethod(root, "submit"));
  QTRY_COMPARE_WITH_TIMEOUT(commands->size(), 3, 2000);
  {
    const auto trigger = commands->at(2)["data"].toObject()["trigger_event"].toObject();
    QCOMPARE(trigger["node_id"].toString(), QStringLiteral("watch"));
    const auto payload = trigger["payload"].toObject();
    QCOMPARE(payload["event"].toString(), QStringLiteral("created"));
    QCOMPARE(payload["path"].toString(), QStringLiteral("/data/inbox/report.pdf"));
    QCOMPARE(payload["dest_path"].toString(), QString());
    QCOMPARE(payload["is_directory"].toBool(), false);
  }
 }
};
QTEST_MAIN(CanvasAuthoringTest)
#include "CanvasAuthoringTest.moc"
