#include "DockConformance.h"
#include "DockLayoutModel.h"
#include "DockLayoutStore.h"

#include <QtTest>

class TestDockModel : public QObject {
    Q_OBJECT

private slots:
    void gamePresetsMatchCanonicalSpec() {
        const DockHostPolicy policy = makeGameDockPolicy();
        QCOMPARE(policy.editorLabel, QStringLiteral("game"));
        QCOMPARE(policy.persistKeyPrefix, QStringLiteral("nodetool.game-layout.v1"));
        QCOMPARE(policy.requiredPanels, QStringList{QStringLiteral("viewport")});
        QCOMPARE(policy.presets, QStringList({QStringLiteral("Default"), QStringLiteral("Scripting"), QStringLiteral("Animation"), QStringLiteral("Wide")}));
        QCOMPARE(policy.bottomMaxRatio, 0.50);

        const DockLayoutState def = createDockLayout(policy, QStringLiteral("Default"));
        QVERIFY(isValid(def, policy));
        QCOMPARE(def.sizes.left, 280.0);
        QCOMPARE(def.sizes.right, 340.0);
        QCOMPARE(def.sizes.bottom, 240.0);
        QCOMPARE(def.regions.at(QStringLiteral("left")).front().id, QStringLiteral("left-main"));
        QCOMPARE(def.regions.at(QStringLiteral("left")).front().panels, QStringList({QStringLiteral("hierarchy"), QStringLiteral("revisions")}));
        QCOMPARE(def.regions.at(QStringLiteral("left")).front().activePanelId, QStringLiteral("hierarchy"));
        QCOMPARE(def.regions.at(QStringLiteral("right")).front().id, QStringLiteral("right-main"));
        QCOMPARE(def.regions.at(QStringLiteral("right")).front().panels, QStringList({QStringLiteral("inspector"), QStringLiteral("assistant")}));
        QCOMPARE(def.regions.at(QStringLiteral("right")).front().activePanelId, QStringLiteral("inspector"));
        QCOMPARE(def.regions.at(QStringLiteral("bottom")).front().id, QStringLiteral("bottom-main"));
        QCOMPARE(def.regions.at(QStringLiteral("bottom")).front().panels, QStringList({QStringLiteral("scripts")}));
        QCOMPARE(def.regions.at(QStringLiteral("viewport")).front().id, QStringLiteral("viewport-main"));
        QCOMPARE(def.regions.at(QStringLiteral("viewport")).front().panels, QStringList({QStringLiteral("viewport")}));
        QCOMPARE(def.hidden, QStringList{QStringLiteral("assistant")});

        const DockLayoutState scripting = createDockLayout(policy, QStringLiteral("Scripting"));
        QVERIFY(isValid(scripting, policy));
        QCOMPARE(scripting.sizes.bottom, 360.0);
        QCOMPARE(scripting.hidden, QStringList{QStringLiteral("assistant")});

        const DockLayoutState animation = createDockLayout(policy, QStringLiteral("Animation"));
        QVERIFY(isValid(animation, policy));
        QCOMPARE(animation.sizes.bottom, 320.0);

        const DockLayoutState wide = createDockLayout(policy, QStringLiteral("Wide"));
        QVERIFY(isValid(wide, policy));
        QCOMPARE(wide.hidden, QStringList({
            QStringLiteral("hierarchy"),
            QStringLiteral("revisions"),
            QStringLiteral("inspector"),
            QStringLiteral("assistant"),
            QStringLiteral("scripts")}));
    }

    void hydrateSerializeRoundTripAndValidation() {
        const DockHostPolicy policy = makeGameDockPolicy();
        const DockLayoutState def = createDockLayout(policy);
        const QByteArray bytes = serializeToJsonString(def).toUtf8();
        const DockLayoutState hydrated = hydrateFromJson(bytes, policy);
        QVERIFY(sameDockLayout(def, hydrated));

        // Corrupt JSON or schema violations fall back to default preset.
        QVERIFY(sameDockLayout(hydrateFromJson(QByteArrayLiteral("not json"), policy), def));

        QJsonObject badVersion = serializeToJson(def);
        badVersion.insert(QStringLiteral("version"), 2);
        QVERIFY(sameDockLayout(hydrateFromJson(QJsonValue(badVersion), policy), def));

        QJsonObject hiddenRequired = serializeToJson(def);
        hiddenRequired.insert(QStringLiteral("hidden"), QJsonArray{QStringLiteral("viewport")});
        QVERIFY(sameDockLayout(hydrateFromJson(QJsonValue(hiddenRequired), policy), def));

        QJsonObject extraField = serializeToJson(def);
        extraField.insert(QStringLiteral("unexpected"), true);
        QVERIFY(sameDockLayout(hydrateFromJson(QJsonValue(extraField), policy), def));

        QJsonObject badSize = serializeToJson(def);
        QJsonObject sizes = badSize.value(QStringLiteral("sizes")).toObject();
        sizes.insert(QStringLiteral("left"), 50.0);
        badSize.insert(QStringLiteral("sizes"), sizes);
        QVERIFY(sameDockLayout(hydrateFromJson(QJsonValue(badSize), policy), def));
    }

    void registerMissingPanelsAndTransitions() {
        const DockHostPolicy policy = makeGameDockPolicy();
        DockLayoutState layout = createDockLayout(policy);

        // Register an extra panel into bottom region.
        layout = registerMissingPanels(
            layout,
            {DockPanelMeta{QStringLiteral("console"), QStringLiteral("Console"), QStringLiteral("code"), QStringLiteral("bottom")}},
            policy);
        QCOMPARE(layout.regions.at(QStringLiteral("bottom")).front().panels, QStringList({QStringLiteral("scripts"), QStringLiteral("console")}));

        // Activate & reveal & hide.
        QString err;
        layout = activatePanel(layout, QStringLiteral("revisions"), policy, &err);
        QVERIFY(err.isEmpty());
        QCOMPARE(layout.regions.at(QStringLiteral("left")).front().activePanelId, QStringLiteral("revisions"));

        layout = revealPanel(layout, QStringLiteral("assistant"), policy, &err);
        QVERIFY(err.isEmpty());
        QVERIFY(!layout.hidden.contains(QStringLiteral("assistant")));
        QCOMPARE(layout.regions.at(QStringLiteral("right")).front().activePanelId, QStringLiteral("assistant"));

        // Required panel cannot be hidden.
        const DockLayoutState afterHideViewport = hidePanel(layout, QStringLiteral("viewport"), policy, &err);
        QVERIFY(err.isEmpty());
        QVERIFY(sameDockLayout(layout, afterHideViewport));

        // Non-required panel hides cleanly.
        layout = hidePanel(layout, QStringLiteral("revisions"), policy, &err);
        QVERIFY(err.isEmpty());
        QVERIFY(layout.hidden.contains(QStringLiteral("revisions")));

        // Move panel to another region and split.
        layout = movePanelToRegion(layout, QStringLiteral("console"), QStringLiteral("right"), policy, &err);
        QVERIFY(err.isEmpty());
        QCOMPARE(dockGroupOfPanel(layout, QStringLiteral("console"))->id, QStringLiteral("right-main"));

        layout = movePanel(
            layout,
            QStringLiteral("console"),
            QStringLiteral("right"),
            QStringLiteral("right-dock-0"),
            0,
            policy,
            DockMoveAnchor{QStringLiteral("right-main"), QStringLiteral("after")},
            &err);
        QVERIFY(err.isEmpty());
        QCOMPARE(layout.regions.at(QStringLiteral("right")).size(), size_t{2});

        // Resize group pair.
        layout = resizeGroupPair(layout, QStringLiteral("right"), QStringLiteral("right-main"), 1.5, QStringLiteral("right-dock-0"), 0.5, policy, &err);
        QVERIFY(err.isEmpty());
        QCOMPARE(layout.regions.at(QStringLiteral("right")).at(0).weight, std::optional<double>(1.5));
        QCOMPARE(layout.regions.at(QStringLiteral("right")).at(1).weight, std::optional<double>(0.5));

        // Preset preserves extension panel.
        const DockLayoutState preset = applyPreset(layout, QStringLiteral("Scripting"), policy, &err);
        QVERIFY(err.isEmpty());
        QCOMPARE(preset.sizes.bottom, 360.0);
        QVERIFY(dockGroupOfPanel(preset, QStringLiteral("console")) != nullptr);
    }

    void storeResizeCancelPersistenceAndClamping() {
        QByteArray persistedBlob;
        int saveCount = 0;

        DockHostPolicy policy = makeGameDockPolicy();
        policy.loadPersisted = [&persistedBlob](const QString &) { return persistedBlob; };
        policy.savePersisted = [&persistedBlob, &saveCount](const QString &, const QByteArray &data) {
            persistedBlob = data;
            ++saveCount;
        };

        DockLayoutStore store;
        store.setPolicy(policy);
        store.registerPanels({
            {QStringLiteral("viewport"), QStringLiteral("Viewport"), QStringLiteral("viewInAr"), QStringLiteral("viewport")},
            {QStringLiteral("hierarchy"), QStringLiteral("Hierarchy"), QStringLiteral("accountTree"), QStringLiteral("left")},
            {QStringLiteral("revisions"), QStringLiteral("Revisions"), QStringLiteral("history"), QStringLiteral("left")},
            {QStringLiteral("inspector"), QStringLiteral("Inspector"), QStringLiteral("tune"), QStringLiteral("right")},
            {QStringLiteral("assistant"), QStringLiteral("Assistant"), QStringLiteral("autoAwesome"), QStringLiteral("right")},
            {QStringLiteral("scripts"), QStringLiteral("Scripts"), QStringLiteral("code"), QStringLiteral("bottom")},
        });

        // bottomMaxRatio = 0.50 clamps bottom to <= 50% of viewport height.
        QCOMPARE(store.displayBottomSize(800.0, 600.0), 400.0);
        QCOMPARE(store.displaySideSize(1200.0, 500.0), 400.0);
        QCOMPARE(store.displaySideSize(200.0, 50.0), 100.0);
        QCOMPARE(store.displayBottomSize(100.0, 40.0), 80.0);

        // Live resize does not persist until finishResize(false), and finishResize(true) rolls back.
        const int savesBefore = saveCount;
        store.beginResize();
        store.resizeRegion(QStringLiteral("bottom"), 500.0, 1200.0, 800.0);
        QCOMPARE(store.requestedBottom(), 400.0); // clamped by 800 * 0.50
        QCOMPARE(saveCount, savesBefore);
        store.finishResize(true);
        QCOMPARE(store.requestedBottom(), 240.0);
        QCOMPARE(saveCount, savesBefore);

        store.beginResize();
        store.resizeRegion(QStringLiteral("left"), 320.0, 1200.0, 800.0);
        QCOMPARE(store.requestedLeft(), 320.0);
        store.finishResize(false);
        QCOMPARE(saveCount, savesBefore + 1);
        QVERIFY(!persistedBlob.isEmpty());

        // Reload into a fresh store restores persisted size.
        DockLayoutStore restored;
        restored.setPolicy(policy);
        QCOMPARE(restored.requestedLeft(), 320.0);
        QCOMPARE(restored.isPanelClosable(QStringLiteral("viewport")), false);
        QCOMPARE(restored.isPanelClosable(QStringLiteral("inspector")), true);
    }
};

int main(int argc, char **argv) {
    for (int i = 1; i < argc; ++i) {
        if (QString::fromLatin1(argv[i]) == QStringLiteral("--conformance")) {
            return runDockConformanceCli(makeGameDockPolicy());
        }
    }
    TestDockModel test;
    return QTest::qExec(&test, argc, argv);
}

#include "tst_dock_model.moc"
