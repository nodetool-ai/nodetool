#include <QFontDatabase>
#include <QGuiApplication>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QSignalSpy>
#include <QtTest>
#include <memory>

#include "FakeEntitySource.h"

namespace {
QObject* byName(QObject* root, const QString& name) {
    if (!root) { return nullptr; }
    if (root->objectName() == name) { return root; }
    if (auto* item = qobject_cast<QQuickItem*>(root)) {
        QList<QQuickItem*> pending = item->childItems();
        while (!pending.isEmpty()) {
            auto* child = pending.takeFirst();
            if (child->objectName() == name) { return child; }
            pending.append(child->childItems());
        }
    }
    return root->findChild<QObject*>(name);
}
QVariantList threeEntities() {
    return {FakeEntitySource::entity("e1", "character", "Mara Vale", "Weathered navy peacoat"),
        FakeEntitySource::entity("e2", "location", "Harbor Street", "A narrow cobbled street at dusk"),
        FakeEntitySource::entity("e3", "prop", "Brass Lantern", "A dented brass storm lantern")};
}
}

// The NodeTool.Entities panel over a fake source at 320 px, offscreen, with no host app.
class TestEntityPanel : public QObject {
    Q_OBJECT
    std::unique_ptr<QQmlEngine> engine;
    std::unique_ptr<QQuickWindow> window;
    // Declared first, so the panel goes before the source it reads.
    std::unique_ptr<FakeEntitySource> fake;
    std::unique_ptr<QObject> root;
    QQuickItem* panel = nullptr;
    FakeEntitySource& fresh() {
        fake = std::make_unique<FakeEntitySource>();
        return *fake;
    }
    void mount(FakeEntitySource& source) {
        engine = std::make_unique<QQmlEngine>();
        QQmlComponent component(engine.get());
        component.setData(R"(import QtQuick
import NodeTool.Entities
Item {
    required property EntitySource source
    property int edits: 0
    EntityPanel { objectName: "panel"; anchors.fill: parent; library: source; onEntitiesEdited: edits++ }
})", QUrl(QStringLiteral("qrc:/entities-test/host.qml")));
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        root.reset(component.createWithInitialProperties({{"source", QVariant::fromValue(static_cast<QObject*>(&source))}}));
        QVERIFY2(root, qPrintable(component.errorString()));
        auto* host = qobject_cast<QQuickItem*>(root.get());
        QVERIFY(host);
        panel = qobject_cast<QQuickItem*>(byName(host, "panel"));
        QVERIFY(panel);
        window = std::make_unique<QQuickWindow>();
        window->resize(320, 640);
        host->setParentItem(window->contentItem());
        host->setSize(QSizeF(320, 640));
        window->show();
        QVERIFY(QTest::qWaitForWindowExposed(window.get()));
    }
    QObject* find(const QString& name) {
        if (auto* found = byName(window->contentItem(), name)) { return found; }
        return byName(panel, name);
    }
    QString countText() { return find("entityCount")->property("text").toString(); }
private slots:
    // Any warning fails, except the swapchain warnings a CI runner's graphics stack can print.
    void init() { QTest::failOnWarning(QRegularExpression("^(?!.*swapchain).*")); }
    void initTestCase() {
        const auto fontId = QFontDatabase::addApplicationFont(QStringLiteral(":/qt/qml/NodeTool/UiPrimitives/fonts/inter-latin-400-normal.ttf"));
        QVERIFY(fontId >= 0);
        QGuiApplication::setFont(QFont(QFontDatabase::applicationFontFamilies(fontId).first()));
    }
    void cleanup() {
        root.reset();
        window.reset();
        engine.reset();
        fake.reset();
        panel = nullptr;
    }
    void listsAndFilters() {
        FakeEntitySource& source = fresh();
        source.entitiesValue = threeEntities();
        mount(source);
        QCOMPARE(source.ensures, 1);
        QTRY_VERIFY(find("entityCard_e1"));
        QVERIFY(find("entityCard_e3"));
        QCOMPARE(countText(), QStringLiteral("3"));
        panel->setProperty("searchText", "  brass   LANTERN ");
        QTRY_COMPARE(countText(), QStringLiteral("1 of 3"));
        panel->setProperty("searchText", "");
        panel->setProperty("kindFilter", "location");
        QTRY_COMPARE(countText(), QStringLiteral("1 of 3"));
        panel->setProperty("kindFilter", "style");
        QTRY_VERIFY(find("entityNoMatches")->property("visible").toBool());
        QMetaObject::invokeMethod(panel, "clearFilters");
        QTRY_COMPARE(countText(), QStringLiteral("3"));
        source.setEntities({});
        QTRY_VERIFY(find("entityEmpty")->property("visible").toBool());
    }
    void notConfigured() {
        FakeEntitySource& source = fresh();
        source.configuredValue = false;
        mount(source);
        QVERIFY(find("entityNotConfigured")->property("visible").toBool());
        QVERIFY(!find("entityNewButton")->property("enabled").toBool());
    }
    void createSaveAndRemove() {
        FakeEntitySource& source = fresh();
        source.entitiesValue = threeEntities();
        mount(source);
        QTRY_VERIFY(find("entityCard_e1"));
        QMetaObject::invokeMethod(panel, "useAsEntity", Q_ARG(QVariant, QVariant(QStringLiteral("img9"))));
        QCOMPARE(source.resolved, QStringList{QStringLiteral("img9")});
        auto* editor = find("entityEditorDialog");
        QTRY_VERIFY(editor->property("opened").toBool());
        QCOMPARE(editor->property("title").toString(), QStringLiteral("New entity"));
        // Without a host assistant both AI buttons stay off.
        QVERIFY(!find("entityNewPicture")->property("enabled").toBool());
        QVERIFY(!find("entityAssistButton")->property("enabled").toBool());
        find("entityNameField")->setProperty("text", "Fog Bank");
        find("entityDescriptorField")->setProperty("text", "A low grey fog over the water");
        QTRY_VERIFY(find("entitySave")->property("enabled").toBool());
        QVERIFY(QMetaObject::invokeMethod(find("entitySave"), "clicked"));
        QCOMPARE(source.saves.size(), 1);
        QCOMPARE(source.saves.first().value("referenceAssetId").toString(), QStringLiteral("img9"));
        QCOMPARE(source.saves.first().value("name").toString(), QStringLiteral("Fog Bank"));
        auto rows = threeEntities();
        rows.append(FakeEntitySource::entity("img9", "character", "Fog Bank", "A low grey fog over the water"));
        source.finishSave(rows.last().toMap());
        source.setEntities(rows);
        QTRY_VERIFY(!editor->property("visible").toBool());
        QCOMPARE(root->property("edits").toInt(), 1);
        QTRY_VERIFY(find("entityCard_img9") && find("entityCard_img9")->property("selected").toBool());
        QVERIFY(QMetaObject::invokeMethod(find("entityCard_e2"), "removeRequested"));
        QCOMPARE(source.removes, QStringList{QStringLiteral("e2")});
    }
    void resetForDocument() {
        FakeEntitySource& source = fresh();
        source.entitiesValue = threeEntities();
        mount(source);
        panel->setProperty("kindFilter", "prop");
        panel->setProperty("selectedId", "e3");
        QMetaObject::invokeMethod(panel, "resetForDocument");
        QCOMPARE(panel->property("kindFilter").toString(), QString());
        QCOMPARE(panel->property("selectedId").toString(), QString());
        QCOMPARE(source.resets, QList<bool>{true});
    }
};

QTEST_MAIN(TestEntityPanel)
#include "tst_entity_panel.moc"
