#include <QFontInfo>
#include <QGuiApplication>
#include <QFontDatabase>
#include <QLibraryInfo>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQmlListReference>
#include <QQuickItem>
#include <QQuickWindow>
#include <QtTest>
#include <memory>

#include "FakeActivitySource.h"

class TestActivityPanel : public QObject {
    Q_OBJECT
private:
    static QQuickItem* find(QQuickItem* root, const QString& name) {
        if (root->objectName() == name) { return root; }
        for (auto* child : root->childItems()) {
            if (auto* result = find(child, name)) { return result; }
        }
        return nullptr;
    }
    static void click(QQuickWindow& window, QQuickItem* item) {
        QVERIFY(item);
        const auto point = item->mapToScene(QPointF(item->width() / 2, item->height() / 2)).toPoint();
        QTest::mouseClick(&window, Qt::LeftButton, Qt::NoModifier, point);
    }
private slots:
    // Any warning fails, except the swapchain warnings a CI runner's
    // graphics stack can print when the window is shown. Qt retries with a
    // software rasterizer after them.
    void init() { QTest::failOnWarning(QRegularExpression("^(?!.*swapchain).*")); }
    void initTestCase() {
        const auto fontId = QFontDatabase::addApplicationFont(QStringLiteral(":/qt/qml/NodeTool/UiPrimitives/fonts/inter-latin-400-normal.ttf"));
        QVERIFY(fontId >= 0);
        const auto families = QFontDatabase::applicationFontFamilies(fontId);
        QVERIFY(!families.isEmpty());
        QGuiApplication::setFont(QFont(families.first()));
    }
    void mountedNarrowFlow() {
        FakeActivitySource localSource;
        FakeActivitySource serverSource;
        serverSource.scopeValue = "Project activity";
        auto* server = &serverSource;
        auto* local = &localSource;
        QQmlEngine engine;
        QStringList imports;
        const auto buildRoot = QCoreApplication::applicationDirPath();
        for (const auto& path : engine.importPathList()) {
            if (path != buildRoot && !path.startsWith(buildRoot + '/')) { imports.append(path); }
        }
        engine.setImportPathList(imports);
        QQmlComponent component(&engine);
        component.setData(R"(import QtQuick
import NodeTool.Activity
Item {
    ActivityPanel { objectName: "mountedActivityPanel"; anchors.fill: parent }
})", QUrl(QStringLiteral("qrc:/activity-test/host.qml")));
        std::unique_ptr<QObject> object(component.create());
        QVERIFY2(object, qPrintable(component.errorString()));
        auto* host = qobject_cast<QQuickItem*>(object.get());
        QVERIFY(host);
        auto* panel = find(host, "mountedActivityPanel");
        QVERIFY(panel);
        QQmlListReference sources(panel, "sources");
        QVERIFY(sources.isValid());
        QVERIFY(sources.append(local));
        QVERIFY(sources.append(server));
        QCOMPARE(sources.count(), 2);
        QQuickWindow window;
        window.resize(320, 640);
        host->setParentItem(window.contentItem());
        host->setSize(QSizeF(320, 640));
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));
        QTRY_VERIFY(server->active());
        QVERIFY(local->active());
        const QString id = "0123456789abcdef0123456789abcdef";
        server->rowsValue = {FakeActivitySource::row(id, "Generation", "running", true)};
        server->lastUpdatedValue = "2026-10-30T12:00:00Z";
        server->update();
        QTRY_VERIFY(find(panel, "activityCancel_0"));
        auto* title = find(panel, "activityTitle");
        QVERIFY(title);
        QCOMPARE(QFontInfo(qvariant_cast<QFont>(title->property("font"))).family(), QStringLiteral("Inter"));
        auto* identity = find(panel, "activityId_0");
        QVERIFY(identity);
        QCOMPARE(identity->property("text").toString(), id);
        QVERIFY(!find(panel, "activityProgress_0")->isVisible());
        QVERIFY(identity->width() > 0);
        QVERIFY(identity->mapToItem(panel, QPointF(identity->width(), 0)).x() <= panel->width());
        click(window, find(panel, "activityCancel_0"));
        QCOMPARE(server->cancelled, QStringList{id});
        QCOMPARE(server->cancelledSources, QStringList{"Generation"});
        auto* filter = find(panel, "activityFilter");
        QVERIFY(filter);
        filter->forceActiveFocus();
        QTest::keyClick(&window, Qt::Key_Space);
        QTest::keyClick(&window, Qt::Key_Down);
        QTest::keyClick(&window, Qt::Key_Down);
        QTest::keyClick(&window, Qt::Key_Return);
        QCOMPARE(panel->property("filterState").toString(), QString("Failures"));
        QTRY_COMPARE(find(panel, "activityList")->property("count").toInt(), 0);
        filter->forceActiveFocus();
        QTest::keyClick(&window, Qt::Key_Space);
        QTest::keyClick(&window, Qt::Key_Up);
        QTest::keyClick(&window, Qt::Key_Return);
        QCOMPARE(panel->property("filterState").toString(), QString("Active"));
        QTRY_COMPARE(find(panel, "activityList")->property("count").toInt(), 1);
        click(window, find(panel, "activityRefresh"));
        QCOMPARE(server->refreshes, 1);
        server->connectedValue = false;
        server->errorValue = "Offline. Showing the last server result.";
        server->update();
        QTRY_VERIFY(!find(panel, "activityCancel_0")->isEnabled());
        QCOMPARE(find(panel, "activityError")->property("text").toString(), server->errorValue);
        const auto screenshot = qEnvironmentVariable("NT_ACTIVITY_SCREENSHOT");
        if (!screenshot.isEmpty()) { QVERIFY(window.grabWindow().save(screenshot)); }
        auto* search = find(panel, "activitySearch");
        QVERIFY(search);
        search->forceActiveFocus();
        for (const QChar letter : QStringLiteral("does not match")) QTest::keyClick(&window, static_cast<Qt::Key>(letter.toUpper().unicode()));
        QTRY_COMPARE(find(panel, "activityList")->property("count").toInt(), 0);
        QVERIFY(find(panel, "activityEmpty")->property("text").toString().contains("matches"));
        for (int index = 0; index < 14; ++index) QTest::keyClick(&window, Qt::Key_Backspace);
        server->rowsValue.clear();
        local->rowsValue = {FakeActivitySource::row("local-full-id", "Local", "running", true)};
        server->update(); local->update();
        QTRY_COMPARE(find(panel, "activityList")->property("count").toInt(), 1);
        QTRY_VERIFY(find(panel, "activityCancel_0")->isEnabled());
        click(window, find(panel, "activityCancel_0"));
        QCOMPARE(local->cancelled, QStringList{"local-full-id"});
        server->hasMoreValue = true; server->update();
        QTRY_VERIFY(find(panel, "activityMore")->isVisible());
        click(window, find(panel, "activityMore"));
        QCOMPARE(server->loads, 1);
    }
};
QTEST_MAIN(TestActivityPanel)
#include "tst_activity_panel.moc"
