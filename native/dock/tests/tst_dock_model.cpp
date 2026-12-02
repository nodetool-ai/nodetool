#include "DockLayoutModel.h"
#include "DockLayoutStore.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTextStream>
#include <QtTest>
#include <iostream>
#include <string>

namespace {

QJsonObject serializeDropMove(const std::optional<DockDropMove> &move) {
    if (!move.has_value()) {
        return {};
    }
    QJsonObject obj;
    obj.insert(QStringLiteral("type"), QStringLiteral("move"));
    obj.insert(QStringLiteral("panelId"), move->panelId);
    obj.insert(QStringLiteral("region"), move->region);
    obj.insert(QStringLiteral("groupId"), move->groupId);
    obj.insert(QStringLiteral("index"), move->index);
    if (move->anchor.has_value()) {
        QJsonObject anchorObj;
        anchorObj.insert(QStringLiteral("groupId"), move->anchor->groupId);
        anchorObj.insert(QStringLiteral("side"), move->anchor->side);
        obj.insert(QStringLiteral("anchor"), anchorObj);
    }
    return obj;
}

int runConformanceCli() {
    const DockHostPolicy policy = makeGameDockPolicy();
    std::string line;
    if (!std::getline(std::cin, line)) {
        return 1;
    }
    const QJsonDocument reqDoc = QJsonDocument::fromJson(QByteArray::fromStdString(line));
    if (!reqDoc.isObject()) {
        std::cout << R"({"error":"Invalid request JSON"})" << '\n';
        return 0;
    }
    const QJsonObject req = reqDoc.object();
    const QString method = req.value(QStringLiteral("method")).toString();
    const QJsonArray args = req.value(QStringLiteral("args")).toArray();
    const bool identity = req.value(QStringLiteral("identity")).toBool(false);

    QJsonObject response;
    QString error;

    if (method == QStringLiteral("createLayout")) {
        const QString name = args.isEmpty() ? QString() : args.at(0).toString();
        response.insert(QStringLiteral("value"), serializeToJson(createDockLayout(policy, name)));
    } else if (method == QStringLiteral("presets")) {
        QJsonArray arr;
        for (const QString &preset : policy.presets) {
            arr.append(preset);
        }
        response.insert(QStringLiteral("value"), arr);
    } else if (method == QStringLiteral("hydrate")) {
        const QJsonValue raw = args.isEmpty() ? QJsonValue(QJsonValue::Null) : args.at(0);
        response.insert(QStringLiteral("value"), serializeToJson(hydrateFromJson(raw, policy)));
    } else if (method == QStringLiteral("registerMissingPanels")) {
        const DockLayoutState layout = hydrateFromJson(args.at(0), policy);
        std::vector<DockPanelMeta> panels;
        for (const QJsonValue &entryVal : args.at(1).toArray()) {
            const QJsonObject obj = entryVal.toObject();
            panels.push_back(DockPanelMeta{
                obj.value(QStringLiteral("id")).toString(),
                obj.value(QStringLiteral("title")).toString(),
                obj.value(QStringLiteral("icon")).toString(),
                obj.value(QStringLiteral("defaultRegion")).toString()});
        }
        response.insert(QStringLiteral("value"), serializeToJson(registerMissingPanels(layout, panels, policy)));
    } else if (method == QStringLiteral("transition")) {
        const DockLayoutState initial = hydrateFromJson(args.at(0), policy);
        const QJsonObject action = args.at(1).toObject();
        const QString type = action.value(QStringLiteral("type")).toString();
        DockLayoutState next = initial;

        if (type == QStringLiteral("preset")) {
            next = applyPreset(initial, action.value(QStringLiteral("name")).toString(), policy, &error);
        } else if (type == QStringLiteral("resize")) {
            next = resizeRegion(
                initial,
                action.value(QStringLiteral("region")).toString(),
                action.value(QStringLiteral("size")).toDouble(),
                policy,
                &error);
        } else if (type == QStringLiteral("resizeGroups")) {
            std::map<QString, double> weights;
            const QJsonObject weightsObj = action.value(QStringLiteral("weights")).toObject();
            for (auto it = weightsObj.constBegin(); it != weightsObj.constEnd(); ++it) {
                weights.emplace(it.key(), it.value().toDouble());
            }
            next = resizeGroups(initial, action.value(QStringLiteral("region")).toString(), weights, policy, &error);
        } else if (type == QStringLiteral("hide")) {
            next = hidePanel(initial, action.value(QStringLiteral("panelId")).toString(), policy, &error);
        } else if (type == QStringLiteral("activate")) {
            next = activatePanel(initial, action.value(QStringLiteral("panelId")).toString(), policy, &error);
        } else if (type == QStringLiteral("reveal")) {
            next = revealPanel(initial, action.value(QStringLiteral("panelId")).toString(), policy, &error);
        } else if (type == QStringLiteral("move")) {
            const QJsonValue indexVal = action.value(QStringLiteral("index"));
            const double indexDouble = indexVal.toDouble(-1.0);
            if (!indexVal.isDouble() || std::floor(indexDouble) != indexDouble) {
                error = QStringLiteral("Invalid panel insertion index");
            } else {
                std::optional<DockMoveAnchor> anchor;
                if (action.contains(QStringLiteral("anchor")) && action.value(QStringLiteral("anchor")).isObject()) {
                    const QJsonObject anchorObj = action.value(QStringLiteral("anchor")).toObject();
                    anchor = DockMoveAnchor{
                        anchorObj.value(QStringLiteral("groupId")).toString(),
                        anchorObj.value(QStringLiteral("side")).toString()};
                }
                next = movePanel(
                    initial,
                    action.value(QStringLiteral("panelId")).toString(),
                    action.value(QStringLiteral("region")).toString(),
                    action.value(QStringLiteral("groupId")).toString(),
                    static_cast<int>(indexDouble),
                    policy,
                    anchor,
                    &error);
            }
        } else {
            error = QStringLiteral("Unknown action type: ") + type;
        }

        if (!error.isEmpty()) {
            response.insert(QStringLiteral("error"), error);
        } else if (identity) {
            response.insert(QStringLiteral("value"), sameDockLayout(initial, next));
        } else {
            response.insert(QStringLiteral("value"), serializeToJson(next));
        }
    } else if (method == QStringLiteral("dockDropAction")) {
        const DockLayoutState layout = hydrateFromJson(args.at(0), policy);
        const QString panelId = args.at(1).toString();
        const QJsonObject target = args.at(2).toObject();
        QStringList available;
        for (const QJsonValue &idVal : args.at(3).toArray()) {
            available.append(idVal.toString());
        }
        const auto move = computeDockDropMove(
            layout,
            panelId,
            target.value(QStringLiteral("kind")).toString(),
            target.value(QStringLiteral("region")).toString(),
            target.value(QStringLiteral("groupId")).toString(),
            target.value(QStringLiteral("zone")).toString(),
            target.value(QStringLiteral("index")).toInt(),
            [&available](const QString &id) { return available.contains(id); });
        if (!move.has_value()) {
            response.insert(QStringLiteral("value"), QJsonValue::Null);
        } else {
            response.insert(QStringLiteral("value"), serializeDropMove(move));
        }
    } else if (method == QStringLiteral("dockMoveToRegion")) {
        const DockLayoutState layout = hydrateFromJson(args.at(0), policy);
        const QString panelId = args.at(1).toString();
        const QString region = args.at(2).toString();
        const DockDropMove move = computeDockMoveToRegion(layout, panelId, region);
        response.insert(QStringLiteral("value"), serializeDropMove(move));
    } else {
        response.insert(QStringLiteral("error"), QStringLiteral("Unknown method: ") + method);
    }

    std::cout << QJsonDocument(response).toJson(QJsonDocument::Compact).toStdString() << '\n';
    return 0;
}

} // namespace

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
            return runConformanceCli();
        }
    }
    TestDockModel test;
    return QTest::qExec(&test, argc, argv);
}

#include "tst_dock_model.moc"
