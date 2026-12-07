// The UI remote control of the timeline's MCP server end to end: an MCP
// client speaks to the built nodetool-mcp-relay over its stdio, the relay
// reaches TimelineMcpUiServer in this process over its endpoint, and the ui_*
// tools act on a small QML window on the offscreen platform. The test thread
// is the UI thread: each wait runs its event loop, so the server answers
// meanwhile.
#include "mcp/TimelineMcpUi.h"

#include "nodetool/mcp/local.h"

#include <QElapsedTimer>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QTemporaryDir>
#include <QUuid>
#include <QtTest>

#include <filesystem>
#include <memory>
#include <optional>

namespace {

// An MCP client over the relay's stdio. Test thread only.
class RelayClient {
public:
    explicit RelayClient(const QString& app) {
        m_process.setProgram(QStringLiteral(NT_MCP_RELAY));
        m_process.setArguments({QStringLiteral("--app"), app, QStringLiteral("--title"), QStringLiteral("NodeTool Timeline (UI control)")});
        m_process.setProcessChannelMode(QProcess::ForwardedErrorChannel);
        m_process.start();
    }
    ~RelayClient() {
        m_process.closeWriteChannel();
        if (!m_process.waitForFinished(5000)) {
            m_process.kill();
            m_process.waitForFinished(2000);
        }
    }
    RelayClient(const RelayClient&) = delete;
    RelayClient& operator=(const RelayClient&) = delete;
    RelayClient(RelayClient&&) = delete;
    RelayClient& operator=(RelayClient&&) = delete;

    bool start() {
        if (!m_process.waitForStarted(5000)) return false;
        const QJsonObject init = call(QStringLiteral("initialize"), {{"protocolVersion", "2025-06-18"}});
        m_process.write(R"({"jsonrpc":"2.0","method":"notifications/initialized"})" "\n");
        return init.contains(QStringLiteral("result"));
    }
    QJsonObject call(const QString& method, const QJsonObject& params = {}, int timeoutMs = 20000) {
        const int id = ++m_nextId;
        const QJsonObject message{{"jsonrpc", "2.0"}, {"id", id}, {"method", method}, {"params", params}};
        m_process.write(QJsonDocument(message).toJson(QJsonDocument::Compact) + '\n');
        QElapsedTimer timer;
        timer.start();
        while (timer.elapsed() < timeoutMs) {
            if (auto found = take(id)) return *found;
            QCoreApplication::processEvents(QEventLoop::AllEvents, 10);
            m_process.waitForReadyRead(5);
        }
        return {};
    }
    QJsonObject tool(const QString& name, const QJsonObject& arguments = {}, int timeoutMs = 20000) {
        return call(QStringLiteral("tools/call"), {{"name", name}, {"arguments", arguments}}, timeoutMs);
    }

private:
    std::optional<QJsonObject> take(int id) {
        m_buffer += m_process.readAllStandardOutput();
        for (qsizetype end = m_buffer.indexOf('\n'); end >= 0; end = m_buffer.indexOf('\n')) {
            const auto document = QJsonDocument::fromJson(m_buffer.left(end));
            m_buffer.remove(0, end + 1);
            if (document.isObject() && document.object().contains(QStringLiteral("id"))) m_answers.append(document.object());
        }
        for (qsizetype i = 0; i < m_answers.size(); ++i) {
            if (m_answers[i].value(QStringLiteral("id")).toInt() == id) return m_answers.takeAt(i);
        }
        return std::nullopt;
    }

    QProcess m_process;
    QByteArray m_buffer;
    QList<QJsonObject> m_answers;
    int m_nextId = 0;
};

QJsonArray content(const QJsonObject& answer) { return answer.value("result").toObject().value("content").toArray(); }
QString text(const QJsonObject& answer) {
    for (const auto& block : content(answer)) {
        if (block.toObject().value("type").toString() == u"text") return block.toObject().value("text").toString();
    }
    return {};
}
QJsonObject json(const QJsonObject& answer) { return QJsonDocument::fromJson(text(answer).toUtf8()).object(); }
bool isError(const QJsonObject& answer) { return answer.value("result").toObject().value("isError").toBool(); }

// The lines of a ui_tree answer after its header, as objects.
QList<QJsonObject> treeRows(const QJsonObject& answer) {
    QList<QJsonObject> rows;
    const QStringList lines = text(answer).split(QLatin1Char('\n'));
    for (qsizetype i = 1; i < lines.size(); ++i) rows << QJsonDocument::fromJson(lines[i].toUtf8()).object();
    return rows;
}

const char* const kWindowQml = R"(
import QtQuick
import QtQuick.Controls.Basic

Window {
    id: root
    width: 400
    height: 300
    visible: true
    property int clicks: 0
    property int doubles: 0
    property string accepted: ""
    Column {
        objectName: "column"
        property bool late: false
        function add(a, b) { return a + b }
        Timer { interval: 300; running: true; onTriggered: parent.late = true }
        Button { objectName: "countButton"; text: "Count"; onClicked: root.clicks++ }
        Button { text: "Disabled"; enabled: false }
        TextField { objectName: "field"; width: 200; placeholderText: "Name"; onAccepted: root.accepted = text }
        Rectangle {
            objectName: "box"
            width: 50
            height: 20
            color: "red"
            MouseArea { anchors.fill: parent; onDoubleClicked: root.doubles++ }
        }
        Popup {
            objectName: "namedPopup"
            x: 250
            width: 120
            height: 40
            closePolicy: Popup.NoAutoClose
            Text { text: "In popup" }
        }
        ListView {
            objectName: "list"
            width: 200
            height: 60
            clip: true
            model: 50
            delegate: Text { text: "Row " + index; height: 20 }
        }
    }
}
)";

}  // namespace

class TestTimelineMcpUi : public QObject {
    Q_OBJECT
private slots:
    void initTestCase() {
        m_engine = std::make_unique<QQmlEngine>();
        QQmlComponent component(m_engine.get());
        component.setData(kWindowQml, QUrl(QStringLiteral("qrc:/tst_timeline_mcp_ui/Window.qml")));
        m_root.reset(component.create());
        QVERIFY2(m_root != nullptr, qPrintable(component.errorString()));
        m_window = qobject_cast<QQuickWindow*>(m_root.get());
        QVERIFY(m_window != nullptr);
        QVERIFY(QTest::qWaitForWindowExposed(m_window));
        m_app = QStringLiteral("tst-mcp-ui-%1").arg(QUuid::createUuid().toString(QUuid::Id128).left(8));
        m_server = std::make_unique<nt::mcp::TimelineMcpUiServer>(m_app);
        QVERIFY(m_server->listening());
        m_relay = std::make_unique<RelayClient>(m_app);
        QVERIFY(m_relay->start());
    }

    void cleanupTestCase() {
        m_relay.reset();
        m_server.reset();
        m_root.reset();
        m_engine.reset();
        if (!m_app.isEmpty()) {
            if (auto folder = nodetool::mcp::privateFolder(false)) {
                std::error_code error;
                std::filesystem::remove(folder.value() / (m_app.toStdString() + ".tools.json"), error);
            }
        }
    }

    void enabledFollowsTheEnvironment() {
        qunsetenv("NT_UI_CONTROL");
        QVERIFY(!nt::mcp::TimelineMcpUi::enabled());
        QCOMPARE(nt::mcp::TimelineMcpUi::appName(QStringLiteral("timeline")), QStringLiteral("timeline"));
        QVERIFY(nt::mcp::TimelineMcpUiServer::startIfEnabled(QStringLiteral("timeline")) == nullptr);
        qputenv("NT_UI_CONTROL", "0");
        QVERIFY(!nt::mcp::TimelineMcpUi::enabled());
        qputenv("NT_UI_CONTROL", "1");
        QVERIFY(nt::mcp::TimelineMcpUi::enabled());
        QCOMPARE(nt::mcp::TimelineMcpUi::appName(QStringLiteral("timeline")), QStringLiteral("timelineui"));
        qunsetenv("NT_UI_CONTROL");
    }

    void listsTheUiTools() {
        const auto answer = m_relay->call(QStringLiteral("tools/list"));
        QStringList names;
        for (const auto& tool : answer.value("result").toObject().value("tools").toArray()) names << tool.toObject().value("name").toString();
        for (const char* name : {"ui_tree", "ui_screenshot", "ui_click", "ui_type", "ui_key", "ui_scroll", "ui_get", "ui_set", "ui_invoke", "ui_wait"}) {
            QVERIFY2(names.contains(QLatin1String(name)), name);
        }
    }

    void treeListsNamedItemsAndControls() {
        const auto answer = m_relay->tool(QStringLiteral("ui_tree"));
        QVERIFY2(!isError(answer), qPrintable(text(answer)));
        const QJsonObject header = QJsonDocument::fromJson(text(answer).split(QLatin1Char('\n')).front().toUtf8()).object();
        QCOMPARE(header.value("windows").toArray().size(), 1);
        const auto rows = treeRows(answer);
        const auto row = [&](const QString& path) {
            for (const auto& entry : rows) {
                if (entry.value("path").toString() == path) return entry;
            }
            return QJsonObject();
        };
        const QJsonObject count = row(QStringLiteral("#countButton"));
        QCOMPARE(count.value("type").toString(), QStringLiteral("Button"));
        QCOMPARE(count.value("text").toString(), QStringLiteral("Count"));
        QCOMPARE(count.value("geo").toArray().size(), 4);
        QVERIFY(count.value("geo").toArray().at(2).toInt() > 0);
        // The Button's own Text repeats its text, so it is not listed again.
        int counts = 0;
        for (const auto& entry : rows) counts += entry.value("text").toString() == u"Count" ? 1 : 0;
        QVERIFY2(counts == 1, qPrintable(text(answer)));
        bool disabled = false;
        for (const auto& entry : rows) disabled |= entry.value("text").toString() == u"Disabled" && entry.value("disabled").toBool();
        QVERIFY(disabled);
        QCOMPARE(row(QStringLiteral("#field")).value("placeholder").toString(), QStringLiteral("Name"));
        // Clipped list rows outside the view are not listed.
        bool visibleRow = false;
        bool hiddenRow = false;
        for (const auto& entry : rows) {
            visibleRow |= entry.value("text").toString() == u"Row 1";
            hiddenRow |= entry.value("text").toString() == u"Row 9";
        }
        QVERIFY(visibleRow);
        QVERIFY(!hiddenRow);

        const auto matched = m_relay->tool(QStringLiteral("ui_tree"), {{"match", "count"}});
        const auto matchedRows = treeRows(matched);
        QCOMPARE(matchedRows.size(), 1);
        QCOMPARE(matchedRows.front().value("path").toString(), QStringLiteral("#countButton"));

        const auto limited = m_relay->tool(QStringLiteral("ui_tree"), {{"limit", 2}});
        QCOMPARE(treeRows(limited).size(), 2);
        QVERIFY(text(limited).contains(QStringLiteral("truncated")));

        // An unnamed item has a path from its named ancestor that works as a target.
        const auto list = m_relay->tool(QStringLiteral("ui_tree"), {{"root", "#list"}, {"match", "Row 2"}});
        const auto listRows = treeRows(list);
        QVERIFY2(listRows.size() >= 2, qPrintable(text(list)));
        const QString rowPath = listRows.back().value("path").toString();
        QVERIFY2(rowPath.startsWith(QStringLiteral("#list/")), qPrintable(rowPath));
        const auto read = m_relay->tool(QStringLiteral("ui_get"), {{"target", rowPath}, {"property", "text"}});
        QCOMPARE(json(read).value("value").toString(), QStringLiteral("Row 2"));
    }

    void clickChangesAProperty() {
        const int before = m_root->property("clicks").toInt();
        const auto byName = m_relay->tool(QStringLiteral("ui_click"), {{"target", "countButton"}});
        QVERIFY2(!isError(byName), qPrintable(text(byName)));
        QCOMPARE(m_root->property("clicks").toInt(), before + 1);
        // A second call at once is a second click, not a double click.
        m_relay->tool(QStringLiteral("ui_click"), {{"target", QJsonObject{{"text", "Count"}}}});
        QCOMPARE(m_root->property("clicks").toInt(), before + 2);
        const QJsonArray at = json(byName).value("at").toArray();
        m_relay->tool(QStringLiteral("ui_click"), {{"x", at.at(0)}, {"y", at.at(1)}});
        QCOMPARE(m_root->property("clicks").toInt(), before + 3);
        QCOMPARE(m_root->property("doubles").toInt(), 0);
        const auto twice = m_relay->tool(QStringLiteral("ui_click"), {{"target", "#box"}, {"double", true}});
        QVERIFY2(!isError(twice), qPrintable(text(twice)));
        QCOMPARE(m_root->property("doubles").toInt(), 1);
        m_relay->tool(QStringLiteral("ui_click"), {{"target", "#box"}});
        m_relay->tool(QStringLiteral("ui_click"), {{"target", "#box"}});
        QCOMPARE(m_root->property("doubles").toInt(), 1);
    }

    void clickRefusesADisabledItem() {
        const auto answer = m_relay->tool(QStringLiteral("ui_click"), {{"target", QJsonObject{{"text", "Disabled"}}}});
        QVERIFY(isError(answer));
        QVERIFY2(text(answer).contains(QStringLiteral("disabled")), qPrintable(text(answer)));
    }

    void errorsNameNearMatches() {
        const auto answer = m_relay->tool(QStringLiteral("ui_click"), {{"target", "countButon"}});
        QVERIFY(isError(answer));
        QVERIFY2(text(answer).contains(QStringLiteral("#countButton")), qPrintable(text(answer)));
        const auto child = m_relay->tool(QStringLiteral("ui_get"), {{"target", "#column/Nope"}, {"property", "x"}});
        QVERIFY(isError(child));
        QVERIFY2(text(child).contains(QStringLiteral("countButton")) && text(child).contains(QStringLiteral("Button")), qPrintable(text(child)));
        const auto property = m_relay->tool(QStringLiteral("ui_get"), {{"target", "#field"}, {"property", "txt"}});
        QVERIFY(isError(property));
        QVERIFY2(text(property).contains(QStringLiteral("text")), qPrintable(text(property)));
    }

    void typeAndKeyReachTheField() {
        const auto typed = m_relay->tool(QStringLiteral("ui_type"), {{"target", "#field"}, {"text", "hello"}});
        QVERIFY2(!isError(typed), qPrintable(text(typed)));
        QObject* field = m_root->findChild<QObject*>(QStringLiteral("field"));
        QVERIFY(field != nullptr);
        QCOMPARE(field->property("text").toString(), QStringLiteral("hello"));
        QCOMPARE(json(typed).value("focus").toObject().value("path").toString(), QStringLiteral("#field"));
        const auto key = m_relay->tool(QStringLiteral("ui_key"), {{"key", "Return"}});
        QVERIFY2(!isError(key), qPrintable(text(key)));
        QCOMPARE(m_root->property("accepted").toString(), QStringLiteral("hello"));
        m_relay->tool(QStringLiteral("ui_key"), {{"key", "Backspace"}});
        QCOMPARE(field->property("text").toString(), QStringLiteral("hell"));
    }

    void getSetAndInvoke() {
        const auto set = m_relay->tool(QStringLiteral("ui_set"), {{"target", "#field"}, {"property", "text"}, {"value", "abc"}});
        QVERIFY2(!isError(set), qPrintable(text(set)));
        QCOMPARE(json(set).value("value").toString(), QStringLiteral("abc"));
        const auto count = m_relay->tool(QStringLiteral("ui_get"), {{"target", "#list"}, {"property", "count"}});
        QCOMPARE(json(count).value("value").toInt(), 50);
        const auto color = m_relay->tool(QStringLiteral("ui_get"), {{"target", "#box"}, {"property", "color"}});
        QCOMPARE(json(color).value("value").toString(), QStringLiteral("#ff0000"));
        const auto sum = m_relay->tool(QStringLiteral("ui_invoke"), {{"target", "#column"}, {"method", "add"}, {"args", QJsonArray{2, 3}}});
        QVERIFY2(!isError(sum), qPrintable(text(sum)));
        QCOMPARE(json(sum).value("result").toInt(), 5);
        const auto missing = m_relay->tool(QStringLiteral("ui_invoke"), {{"target", "#column"}, {"method", "ad"}});
        QVERIFY(isError(missing));
        QVERIFY2(text(missing).contains(QStringLiteral("add")), qPrintable(text(missing)));
    }

    void scrollMovesTheList() {
        const auto answer = m_relay->tool(QStringLiteral("ui_scroll"), {{"target", "#list"}, {"dy", 3}});
        QVERIFY2(!isError(answer), qPrintable(text(answer)));
        const QJsonObject result = json(answer);
        QCOMPARE(result.value("flickable").toString(), QStringLiteral("#list"));
        QObject* list = m_root->findChild<QObject*>(QStringLiteral("list"));
        QTRY_VERIFY_WITH_TIMEOUT(list->property("contentY").toDouble() > result.value("before").toArray().at(1).toDouble(), 3000);
    }

    void screenshotIsAPng() {
        QTemporaryDir dir;
        const QString path = dir.filePath(QStringLiteral("shots/window.png"));
        const auto answer = m_relay->tool(QStringLiteral("ui_screenshot"), {{"path", path}});
        QVERIFY2(!isError(answer), qPrintable(text(answer)));
        const QJsonObject image = content(answer).at(0).toObject();
        QCOMPARE(image.value("type").toString(), QStringLiteral("image"));
        QCOMPARE(image.value("mimeType").toString(), QStringLiteral("image/png"));
        const QImage decoded = QImage::fromData(QByteArray::fromBase64(image.value("data").toString().toLatin1()), "PNG");
        QCOMPARE(decoded.size(), QSize(400, 300));
        // Not one flat color: the controls drew.
        QSet<QRgb> colors;
        for (int y = 0; y < decoded.height(); y += 7) {
            for (int x = 0; x < decoded.width(); x += 7) colors.insert(decoded.pixel(x, y));
        }
        QVERIFY(colors.size() > 3);
        QVERIFY(QImage(path).size() == QSize(400, 300));
        const auto box = m_relay->tool(QStringLiteral("ui_screenshot"), {{"item", "#box"}});
        const QImage boxImage = QImage::fromData(QByteArray::fromBase64(content(box).at(0).toObject().value("data").toString().toLatin1()), "PNG");
        QCOMPARE(boxImage.size(), QSize(50, 20));
        QCOMPARE(QColor(boxImage.pixel(25, 10)), QColor(Qt::red));
    }

    void popupsGoByTheirPopupsName() {
        const auto closed = m_relay->tool(QStringLiteral("ui_get"), {{"target", "namedPopup"}, {"property", "opened"}});
        QVERIFY2(!isError(closed), qPrintable(text(closed)));
        QCOMPARE(json(closed).value("value").toBool(), false);
        const auto opened = m_relay->tool(QStringLiteral("ui_invoke"), {{"target", "namedPopup"}, {"method", "open"}});
        QVERIFY2(!isError(opened), qPrintable(text(opened)));
        const auto shown = m_relay->tool(QStringLiteral("ui_wait"), {{"target", "#namedPopup"}, {"property", "opened"}, {"equals", true}});
        QVERIFY2(!isError(shown), qPrintable(text(shown)));
        const auto rows = treeRows(m_relay->tool(QStringLiteral("ui_tree"), {{"match", "In popup"}}));
        QCOMPARE(rows.size(), 1);
        QVERIFY2(rows.front().value("path").toString().startsWith(QStringLiteral("#namedPopup/")), qPrintable(rows.front().value("path").toString()));
        // The hit test names the popup, not the empty overlay elsewhere.
        const auto click = m_relay->tool(QStringLiteral("ui_click"), {{"target", QJsonObject{{"text", "In popup"}}}});
        QVERIFY2(json(click).value("hit").toString().startsWith(QStringLiteral("#namedPopup")), qPrintable(text(click)));
        const auto box = m_relay->tool(QStringLiteral("ui_click"), {{"target", "#box"}});
        QVERIFY2(json(box).value("hit").toString().startsWith(QStringLiteral("#box")), qPrintable(text(box)));
        m_relay->tool(QStringLiteral("ui_invoke"), {{"target", "namedPopup"}, {"method", "close"}});
        const auto gone = m_relay->tool(QStringLiteral("ui_wait"), {{"target", QJsonObject{{"text", "In popup"}}}, {"visible", false}});
        QVERIFY2(!isError(gone), qPrintable(text(gone)));
        // A closed popup stays reachable by its name, and reads as not visible.
        const auto closedWait = m_relay->tool(QStringLiteral("ui_wait"), {{"target", "namedPopup"}, {"visible", false}, {"timeout_ms", 1000}});
        QVERIFY2(!isError(closedWait), qPrintable(text(closedWait)));
        QVERIFY2(text(closedWait).contains(QStringLiteral("is not visible")), qPrintable(text(closedWait)));
        const auto reopened = m_relay->tool(QStringLiteral("ui_invoke"), {{"target", "namedPopup"}, {"method", "open"}});
        QVERIFY2(!isError(reopened), qPrintable(text(reopened)));
        QVERIFY(!isError(m_relay->tool(QStringLiteral("ui_wait"), {{"target", "namedPopup"}, {"property", "opened"}, {"equals", true}})));
        m_relay->tool(QStringLiteral("ui_invoke"), {{"target", "namedPopup"}, {"method", "close"}});
    }

    void waitAnswersWhenTheConditionHolds() {
        const auto answer = m_relay->tool(QStringLiteral("ui_wait"), {{"target", "#column"}, {"property", "late"}, {"equals", true}, {"timeout_ms", 3000}});
        QVERIFY2(!isError(answer), qPrintable(text(answer)));
        QCOMPARE(json(answer).value("value").toBool(), true);
        const auto shown = m_relay->tool(QStringLiteral("ui_wait"), {{"target", QJsonObject{{"text", "Count"}}}});
        QVERIFY2(!isError(shown), qPrintable(text(shown)));
    }

    void waitTimesOutWithAnError() {
        QElapsedTimer timer;
        timer.start();
        const auto missing = m_relay->tool(QStringLiteral("ui_wait"), {{"target", "#nothing"}, {"timeout_ms", 200}});
        QVERIFY(isError(missing));
        QVERIFY2(text(missing).contains(QStringLiteral("timed out")) && text(missing).contains(QStringLiteral("nothing")), qPrintable(text(missing)));
        QVERIFY(timer.elapsed() >= 200);
        const auto stillThere = m_relay->tool(QStringLiteral("ui_wait"), {{"target", "#countButton"}, {"visible", false}, {"timeout_ms", 150}});
        QVERIFY(isError(stillThere));
        QVERIFY2(text(stillThere).contains(QStringLiteral("is visible")), qPrintable(text(stillThere)));
        // The UI thread kept running during the waits: a click right after works.
        const int before = m_root->property("clicks").toInt();
        m_relay->tool(QStringLiteral("ui_click"), {{"target", "#countButton"}});
        QCOMPARE(m_root->property("clicks").toInt(), before + 1);
    }

private:
    std::unique_ptr<QQmlEngine> m_engine;
    std::unique_ptr<QObject> m_root;
    QQuickWindow* m_window = nullptr;  // m_root
    QString m_app;
    std::unique_ptr<nt::mcp::TimelineMcpUiServer> m_server;
    std::unique_ptr<RelayClient> m_relay;
};

QTEST_MAIN(TestTimelineMcpUi)
#include "tst_timeline_mcp_ui.moc"
