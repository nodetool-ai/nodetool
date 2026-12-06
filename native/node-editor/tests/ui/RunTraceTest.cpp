#include "RunTraceController.h"
#include "../../src/ui/EditorWindow.h"
#include <QDockWidget>
#include <QQuickWidget>
#include <QGuiApplication>
#include <QClipboard>
#include <QDir>
#include <QJsonDocument>
#include <QPointer>
#include <QQuickView>
#include <QQuickItem>
#include <QQmlContext>
#include <QQmlEngine>
#include <QTcpServer>
#include <QTcpSocket>
#include <QUrlQuery>
#include <QtTest>
using nodetool::runtrace::RunTraceController;

class TraceHttp final : public QTcpServer {
public:
    QList<QJsonObject> inputs;
    QList<QByteArray> requests;
    QPointer<QTcpSocket> pending;
    bool delay = false, invalid = false, empty = false, multipleSpans = false;
    int extraSpans = 0;
    int extraLogs = 0;
    bool pagedLogs = false;
    int lateDepth = 2;
    bool endpointSpan = false;
    TraceHttp() {
        listen(QHostAddress::LocalHost);
        connect(this, &QTcpServer::newConnection, this, [this] {
            auto *socket = nextPendingConnection();
            socket->setParent(this);
            connect(socket, &QTcpSocket::readyRead, this, [this, socket] {
                const auto bytes = socket->property("bytes").toByteArray() + socket->readAll();
                socket->setProperty("bytes", bytes);
                if (!bytes.contains("\r\n\r\n") || socket->property("done").toBool()) { return; }
                socket->setProperty("done", true);
                requests.append(bytes);
                const QUrl url(QStringLiteral("http://localhost") + QString::fromUtf8(bytes.split(' ').value(1)));
                const auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
                inputs.append(input);
                if (delay) { pending = socket; return; }
                if (invalid) { reply(socket, {}); return; }
                QJsonObject data;
                const auto run = QJsonObject{{"id", input["id"].toString("run-a")}, {"kind", "workflow"}, {"status", "failed"}, {"started_at", "2026-01-01T00:00:00Z"}, {"ended_at", "2026-01-01T00:00:01Z"}};
                if (url.path().endsWith("runs.list")) {
                    data = {{"runs", empty ? QJsonArray{} : QJsonArray{run, QJsonObject{{"id", "run-b"}, {"kind", "workflow"}, {"status", "completed"}}}}, {"next_cursor", QJsonValue::Null}};
                } else if (url.path().endsWith("runs.get")) {
                    data = {{"run", run}, {"summary", QJsonObject{{"span_count", 1 + extraSpans + (multipleSpans ? 2 : 0)}, {"first_failed_span_id", "1111111111111111"}}}};
                } else if (url.path().endsWith("runs.logs")) {
                    QJsonArray logs{QJsonObject{{"id", "log-a"}, {"span_id", "1111111111111111"}, {"span_name", "Failure <b>plain</b>"}, {"time_ms", 1000}, {"source", "worker"}, {"level", "error"}, {"attributes", QJsonObject{{"log.message", "<b>plain failure</b>"}}}}};
                    for (int i = 0; i < extraLogs; ++i) {
                        logs.append(QJsonObject{{"id", QString("log-%1").arg(i, 6, 10, QLatin1Char('0'))}, {"span_id", "2222222222222222"}, {"span_name", "Browser preparation"}, {"source", "browser"}, {"time_ms", 1001 + i}, {"level", i % 2 ? "info" : "warn"}, {"attributes", QJsonObject{{"log.message", QString("<b>Event %1</b>").arg(i)}}}});
                    }
                    if (pagedLogs && input.contains("cursor")) {
                        logs = QJsonArray{logs.first(), QJsonObject{{"id", "log-next"}, {"span_id", "3333333333333333"}, {"time_ms", 9999}, {"level", "debug"}, {"attributes", QJsonObject{{"log.message", "Next page"}}}}};
                    }
                    QJsonArray filtered;
                    for (const auto &value : logs) {
                        const auto log = value.toObject();
                        if ((!input.contains("level") || input["level"] == log["level"])
                            && (!input.contains("source") || input["source"] == log["source"])
                            && (!input.contains("span_id") || input["span_id"] == log["span_id"])) {
                            filtered.append(log);
                        }
                    }
                    data = {{"logs", filtered}, {"next_cursor", pagedLogs && !input.contains("cursor") ? QJsonValue("logs-next") : QJsonValue::Null}};
                } else {
                    const QJsonObject record{{"span_id", "1111111111111111"}, {"name", "Failure <b>plain</b>"}, {"start_time_ms", 1000}, {"end_time_ms", 2000}, {"duration_ms", 1000}, {"status", QJsonObject{{"code", "ERROR"}, {"message", "failed"}}}, {"attributes", QJsonObject{{"node.id", "node-a"}, {"large", QString(40000, 'x')}, {"a.literal", "<b>literal value</b>"}, {"gen_ai.usage.cost_usd", 0.125}}}};
                    auto detailedRecord = record;
                    detailedRecord["events"] = QJsonArray{QJsonObject{{"name", "<b>event</b>"}, {"time_ms", 1250}, {"attributes", QJsonObject{{"event.value", "<i>literal</i>"}}}}, QJsonObject{{"name", "No attributes"}, {"time_ms", 1500}, {"attributes", QJsonObject{}}}};
                    QJsonArray nodes{QJsonObject{{"record", detailedRecord}, {"depth", 0}}};
                    if (multipleSpans) {
                        auto browser = record;
                        browser["span_id"] = "2222222222222222";
                        browser["name"] = "Browser preparation";
                        browser["start_time_ms"] = 1250;
                        browser["end_time_ms"] = 1500;
                        browser["duration_ms"] = 250;
                        browser["status"] = QJsonObject{{"code", "OK"}};
                        browser["resource"] = QJsonObject{{"nodetool.trace.source", "browser"}};
                        nodes.append(QJsonObject{{"record", browser}, {"depth", 1}});
                        auto late = record;
                        late["span_id"] = "3333333333333333";
                        late["name"] = "Zero duration";
                        late["start_time_ms"] = endpointSpan ? 2000 : 1900;
                        late["end_time_ms"] = endpointSpan ? 2000 : 1900;
                        late["duration_ms"] = 0;
                        late["status"] = QJsonObject{{"code", "UNSET"}};
                        nodes.append(QJsonObject{{"record", late}, {"depth", lateDepth}});
                    }
                    for (int i = 0; i < extraSpans; ++i) {
                        auto child = record;
                        child["span_id"] = QString::number(i + 4, 16).rightJustified(16, '0');
                        child["name"] = QString("Server span %1").arg(i);
                        child["attributes"] = QJsonObject{};
                        child["start_time_ms"] = 1000 + i;
                        child["end_time_ms"] = 1001 + i;
                        child["duration_ms"] = 1;
                        nodes.append(QJsonObject{{"record", child}, {"depth", 1}});
                    }
                    data = {{"nodes", nodes}, {"limited", false}};
                }
                reply(socket, QJsonObject{{"result", QJsonObject{{"data", data}}}});
            });
        });
    }
    QUrl url() const { return QUrl(QStringLiteral("http://127.0.0.1:%1").arg(serverPort())); }
    static void reply(QTcpSocket *socket, const QJsonObject &object) {
        const auto body = QJsonDocument(object).toJson(QJsonDocument::Compact);
        socket->write("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: " + QByteArray::number(body.size()) + "\r\n\r\n" + body);
        socket->disconnectFromHost();
    }
};
// The run trace panel in the editor host. Panel behavior is tested in native/run-trace.
class RunTraceTest final : public QObject {
    Q_OBJECT
    static void polish(QQuickItem *item) {
        item->ensurePolished();
        for (auto *child : item->childItems()) { polish(child); }
    }
    static QQuickItem *findItem(QQuickItem *root, const QString &name) {
        if (root->objectName() == name) { return root; }
        for (auto *child : root->childItems()) {
            if (auto *match = findItem(child, name)) { return match; }
        }
        return nullptr;
    }
    static QQuickWidget *hostPanel(nodetool::EditorWindow &window, const QString &file) {
        for (auto *widget : window.findChildren<QQuickWidget *>()) {
            if (widget->source().fileName() == file) { return widget; }
        }
        return nullptr;
    }
    static void hostClick(QQuickWidget *widget, const char *name) {
        QVERIFY(widget);
        QVERIFY(widget->rootObject());
        QCoreApplication::processEvents();
        polish(widget->quickWindow()->contentItem());
        auto *item = findItem(widget->rootObject(), QString::fromLatin1(name));
        QVERIFY2(item, name);
        QVERIFY(item->isVisible());
        QTest::mouseClick(widget->quickWindow(), Qt::LeftButton, Qt::NoModifier,
            item->mapToScene(QPointF(item->width() / 2, item->height() / 2)).toPoint());
    }
private slots:
    // The wire contract (D9): EditorWindow binds the package controller to
    // EditorRpc, which speaks tRPC over HTTP to the session's server.
    void hostStatusInspectionAndIsolation() {
        TraceHttp server;
        nodetool::EditorWindow window;
        window.resize(1400, 1000);
        window.show();
        window.session()->connectToServer(server.url(), "host-secret", "owner");
        auto *status = hostPanel(window, "StatusBar.qml");
        QVERIFY(status);
        hostClick(status, "status-trace");
        QTRY_VERIFY(hostPanel(window, "RunTracePanel.qml"));
        auto *panel = hostPanel(window, "RunTracePanel.qml");
        QTRY_VERIFY(panel->rootObject());
        QTRY_VERIFY(panel->isVisible());
        auto *controller = qobject_cast<RunTraceController *>(panel->rootObject()->property("controller").value<QObject *>());
        QVERIFY(controller);
        QTRY_COMPARE(controller->runs().size(), 2);
        QTRY_VERIFY(controller->summary()["failureVisible"].toBool());
        hostClick(panel, "trace-failure");
        QTRY_VERIFY(!controller->focus().isEmpty());
        const auto selectedRun = controller->selectedRunId();
        const auto selectedSpan = controller->focusedSpanId();
        QSignalSpy panelChanged(&window, &nodetool::EditorWindow::panelChanged);
        hostClick(panel, "trace-ask-span");
        const auto chatRun = [&window] {
            return window.chatSession()->property("hostContext").toMap()["ui_context"].toMap()["run"].toMap();
        };
        QCOMPARE(chatRun()["run_id"].toString(), selectedRun);
        QCOMPARE(chatRun()["span_id"].toString(), selectedSpan);
        QTRY_VERIFY(!panelChanged.isEmpty());
        QCoreApplication::processEvents();
        QCOMPARE(chatRun()["run_id"].toString(), selectedRun);
        QCOMPARE(chatRun()["span_id"].toString(), selectedSpan);
        hostClick(panel, "trace-logs");
        QTRY_COMPARE(controller->logs().size(), 1);
        hostClick(panel, "trace-log-message-0");
        QCOMPARE(controller->selectedLog()["id"].toString(), QString("log-a"));
        auto *picker = panel->rootObject()->findChild<QQuickItem *>("trace-run");
        QVERIFY(picker);
        picker->forceActiveFocus();
        QTest::keyClick(panel->quickWindow(), Qt::Key_End);
        QTRY_COMPARE(controller->selectedRunId(), QString("run-b"));
        const auto original = window.document()->snapshot();
        auto other = original; other["id"] = "other-workflow";
        QVERIFY(window.document()->load(other));
        QTRY_VERIFY(!hostPanel(window, "RunTracePanel.qml"));
        hostClick(status, "status-trace");
        QTRY_VERIFY(hostPanel(window, "RunTracePanel.qml"));
        panel = hostPanel(window, "RunTracePanel.qml");
        QTRY_VERIFY(panel->isVisible());
        server.delay = true;
        hostClick(panel, "trace-refresh");
        QTRY_VERIFY(server.pending);
        window.session()->connectToServer(server.url(), "new-host-secret", "new-owner");
        QTRY_VERIFY(!hostPanel(window, "RunTracePanel.qml"));
        if (server.pending) { TraceHttp::reply(server.pending, {}); }
        server.delay = false;
        hostClick(status, "status-trace");
        QTRY_VERIFY(hostPanel(window, "RunTracePanel.qml"));
        panel = hostPanel(window, "RunTracePanel.qml");
        QTRY_VERIFY(panel->rootObject());
        controller = qobject_cast<RunTraceController *>(panel->rootObject()->property("controller").value<QObject *>());
        QVERIFY(controller);
        QTRY_COMPARE(controller->runs().size(), 2);
        QVERIFY(controller->error().isEmpty());
        QCOMPARE(window.document()->snapshot()["id"].toString(), QString("other-workflow"));
    }
};
QTEST_MAIN(RunTraceTest)
#include "RunTraceTest.moc"
