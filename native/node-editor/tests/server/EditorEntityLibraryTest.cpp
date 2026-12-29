#include "entities/EditorEntityLibrary.h"
#include "interfaces/PanelLayout.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QSignalSpy>
#include <QtQml/qqmlextensionplugin.h>
#include <QtTest>

Q_IMPORT_QML_PLUGIN(NodeTool_EntitiesPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_NodeEditorPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_StoryboardPlugin)

using namespace nodetool::node_editor;

namespace {

QJsonObject makeAsset(const QString &id, const QString &name, const QString &projectId, const QJsonObject &metadata = {}) {
    QJsonObject obj{
        {QStringLiteral("id"), id},
        {QStringLiteral("name"), name},
        {QStringLiteral("content_type"), QStringLiteral("image/png")},
        {QStringLiteral("project_id"), projectId},
        {QStringLiteral("thumb_url"), QStringLiteral("/api/assets/") + id + QStringLiteral("/thumb")},
    };
    if (!metadata.isEmpty()) {
        obj.insert(QStringLiteral("metadata"), metadata);
    }
    return obj;
}

QJsonObject entityMarker(const QString &kind, const QString &name, const QString &descriptor,
                         const QStringList &tags = {}, const QString &voiceId = {}) {
    QJsonArray tagArray;
    for (const auto &tag : tags) { tagArray.append(tag); }
    QJsonObject marker{
        {QStringLiteral("kind"), kind},
        {QStringLiteral("name"), name},
        {QStringLiteral("descriptor"), descriptor},
        {QStringLiteral("tags"), tagArray},
    };
    if (!voiceId.isEmpty()) { marker.insert(QStringLiteral("voice_id"), voiceId); }
    return marker;
}

template <class T>
nodetool::Op<T> readyOp(T value) {
    nodetool::Completion<T> done;
    auto op = done.operation();
    done.complete(std::move(value));
    return op;
}

template <class T>
nodetool::Op<T> failedOp(nodetool::Error error) {
    nodetool::Completion<T> done;
    auto op = done.operation();
    done.complete(std::move(error));
    return op;
}

} // namespace

class EditorEntityLibraryTest final : public QObject {
    Q_OBJECT

private slots:
    void disconnectedReportsErrorAndValidatesDrafts() {
        EditorEntityLibrary lib;
        QVERIFY(!lib.configured());
        lib.reload();
        QVERIFY(!lib.loading());
        QVERIFY(lib.error().contains(QStringLiteral("Connect"), Qt::CaseInsensitive));

        lib.save({{QStringLiteral("kind"), QStringLiteral("invalid")},
                  {QStringLiteral("name"), QStringLiteral("")}});
        QVERIFY(!lib.saveError().isEmpty());
    }

    void listsCreatesEditsRemovesAndUndoesEntities() {
        auto store = std::make_shared<QHash<QString, QJsonObject>>();
        store->insert(QStringLiteral("a1"),
                      makeAsset(QStringLiteral("a1"), QStringLiteral("mara.png"), QStringLiteral("proj-1"),
                                {{QStringLiteral("nodetool_entity"),
                                  entityMarker(QStringLiteral("character"), QStringLiteral("Mara Vale"),
                                               QStringLiteral("Weathered navy peacoat"), {QStringLiteral("lead")},
                                               QStringLiteral("alloy"))}}));
        store->insert(QStringLiteral("a2"),
                      makeAsset(QStringLiteral("a2"), QStringLiteral("lantern.png"), QStringLiteral("default")));

        QStringList assignedProjects;
        bool failAssign = false;

        EditorEntityLibrary::Backend backend;
        backend.isLocal = false;
        backend.baseUrl = QUrl(QStringLiteral("http://127.0.0.1:7777"));
        backend.trpc = [store](const QString &procedure, const QJsonObject &input, bool mutation) -> nodetool::Op<QJsonValue> {
            if (!mutation && procedure == QLatin1String("assets.search")) {
                const QString kind = input.value(QLatin1String("kind")).toString();
                const QString project = input.value(QLatin1String("project_id")).toString();
                QJsonArray out;
                for (auto it = store->cbegin(); it != store->cend(); ++it) {
                    const auto asset = it.value();
                    if (!project.isEmpty() && asset.value(QLatin1String("project_id")).toString() != project) { continue; }
                    if (kind == QLatin1String("entity") &&
                        !asset.value(QLatin1String("metadata")).toObject().contains(QLatin1String("nodetool_entity"))) {
                        continue;
                    }
                    out.append(asset);
                }
                return readyOp<QJsonValue>(QJsonObject{{QStringLiteral("assets"), out},
                                                       {QStringLiteral("next"), QJsonValue::Null}});
            }
            if (!mutation && procedure == QLatin1String("assets.get")) {
                const QString id = input.value(QLatin1String("id")).toString();
                if (!store->contains(id)) {
                    return failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::NotFound, "not found", {}});
                }
                return readyOp<QJsonValue>(store->value(id));
            }
            if (mutation && procedure == QLatin1String("assets.update")) {
                const QString id = input.value(QLatin1String("id")).toString();
                if (!store->contains(id)) {
                    return failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::NotFound, "not found", {}});
                }
                auto current = store->value(id);
                const QJsonValue existingMeta = current.contains(QLatin1String("metadata"))
                    ? current.value(QLatin1String("metadata"))
                    : QJsonValue(QJsonValue::Null);
                if (existingMeta != input.value(QLatin1String("expected_metadata"))) {
                    return failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Conflict, "conflict", {}});
                }
                current.insert(QStringLiteral("metadata"), input.value(QLatin1String("metadata")));
                store->insert(id, current);
                return readyOp<QJsonValue>(current);
            }
            return failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "unsupported", {}});
        };
        backend.assignProject = [store, &assignedProjects, &failAssign](const QString &projectId, const QString &id) -> nodetool::Op<void> {
            if (failAssign) {
                return failedOp<void>(nodetool::Error{nodetool::Errc::Internal, "assign failed", {}});
            }
            assignedProjects.append(projectId + QLatin1Char(':') + id);
            if (store->contains(id)) {
                auto asset = store->value(id);
                asset.insert(QStringLiteral("project_id"), projectId);
                store->insert(id, asset);
            }
            nodetool::Completion<void> done;
            auto op = done.operation();
            done.complete(nodetool::Result<void>{});
            return op;
        };

        EditorEntityLibrary lib;
        lib.setBackendForTest(backend);
        lib.setProjectId(QStringLiteral("proj-1"));
        QVERIFY(lib.configured());

        // 1. Initial load lists proj-1 entities and resolves thumbnail URLs.
        lib.reload();
        QTRY_COMPARE(lib.entities().size(), 1);
        const auto first = lib.entities().first().toMap();
        QCOMPARE(first.value(QStringLiteral("id")).toString(), QStringLiteral("a1"));
        QCOMPARE(first.value(QStringLiteral("name")).toString(), QStringLiteral("Mara Vale"));
        QCOMPARE(lib.imageUrls().value(QStringLiteral("a1")).toString(),
                 QStringLiteral("http://127.0.0.1:7777/api/assets/a1/thumb"));

        // 2. Create a new entity on image a2 (auto-filed into proj-1).
        QSignalSpy savedSpy(&lib, &EntitySource::saved);
        lib.save({{QStringLiteral("referenceAssetId"), QStringLiteral("a2")},
                  {QStringLiteral("kind"), QStringLiteral("prop")},
                  {QStringLiteral("name"), QStringLiteral("Brass Lantern")},
                  {QStringLiteral("descriptor"), QStringLiteral("Dented storm lantern")},
                  {QStringLiteral("tags"), QStringList{QStringLiteral("hero"), QStringLiteral("hero")}}});
        QTRY_COMPARE(savedSpy.size(), 1);
        QCOMPARE(assignedProjects, QStringList{QStringLiteral("proj-1:a2")});
        QTRY_COMPARE(lib.entities().size(), 2);

        // 3. Edit existing entity a1.
        lib.save({{QStringLiteral("id"), QStringLiteral("a1")},
                  {QStringLiteral("referenceAssetId"), QStringLiteral("a1")},
                  {QStringLiteral("kind"), QStringLiteral("character")},
                  {QStringLiteral("name"), QStringLiteral("Mara Vale")},
                  {QStringLiteral("descriptor"), QStringLiteral("Updated peacoat")},
                  {QStringLiteral("voiceId"), QStringLiteral("nova")},
                  {QStringLiteral("tags"), QStringList{QStringLiteral("lead")}}});
        QTRY_COMPARE(savedSpy.size(), 2);
        QCOMPARE(savedSpy.last().first().toMap().value(QStringLiteral("descriptor")).toString(),
                 QStringLiteral("Updated peacoat"));

        // 4. Remove entity a2 and undo removal.
        QSignalSpy removedSpy(&lib, &EntitySource::removed);
        lib.remove(QStringLiteral("a2"));
        QTRY_COMPARE(removedSpy.size(), 1);
        QTRY_COMPARE(lib.entities().size(), 1);
        QVERIFY(lib.canUndo());
        QCOMPARE(lib.removedName(), QStringLiteral("Brass Lantern"));

        lib.undoRemove();
        QTRY_VERIFY(!lib.canUndo());
        QTRY_COMPARE(lib.entities().size(), 2);

        // 5. Failed project assignment rolls back entity metadata cleanly.
        store->insert(QStringLiteral("a3"),
                      makeAsset(QStringLiteral("a3"), QStringLiteral("cup.png"), QStringLiteral("default")));
        failAssign = true;
        lib.save({{QStringLiteral("referenceAssetId"), QStringLiteral("a3")},
                  {QStringLiteral("kind"), QStringLiteral("prop")},
                  {QStringLiteral("name"), QStringLiteral("Tin Cup")},
                  {QStringLiteral("descriptor"), QStringLiteral("Scratched tin cup")}});
        QTRY_VERIFY(!lib.saving());
        QVERIFY(lib.saveError().contains(QStringLiteral("assign failed")));
        QVERIFY(!store->value(QStringLiteral("a3")).value(QLatin1String("metadata")).toObject()
                     .contains(QLatin1String("nodetool_entity")));
    }

    void entitiesDockAndStoryboardDocumentEditorLoadCleanly() {
        QQmlEngine engine;
        PanelLayout panels;
        EditorEntityLibrary lib;

        // EntitiesDock hosts NodeTool.Entities EntityPanel cleanly.
        QQmlComponent dockComp(&engine, QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/EntitiesDock.qml")));
        QVERIFY2(dockComp.isReady(), qPrintable(dockComp.errorString()));
        QScopedPointer<QObject> dockObj(dockComp.createWithInitialProperties({
            {QStringLiteral("panels"), QVariant::fromValue(&panels)},
            {QStringLiteral("library"), QVariant::fromValue<EntitySource *>(&lib)},
        }));
        QVERIFY2(dockObj != nullptr, qPrintable(dockComp.errorString()));
        QCOMPARE(dockObj->objectName(), QStringLiteral("entitiesDock"));

        // StoryboardDocumentEditor loads without injected renders (standalone fallback).
        QObject dummyController;
        QQmlComponent sbComp(&engine, QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/Storyboard/qml/StoryboardDocumentEditor.qml")));
        QVERIFY2(sbComp.isReady(), qPrintable(sbComp.errorString()));
        QScopedPointer<QObject> sbObj(sbComp.createWithInitialProperties({
            {QStringLiteral("controller"), QVariant::fromValue(&dummyController)},
        }));
        QVERIFY2(sbObj != nullptr, qPrintable(sbComp.errorString()));
        auto *activeRenders = sbObj->property("activeRenders").value<QObject *>();
        QVERIFY(activeRenders != nullptr);
        QVERIFY(QMetaObject::invokeMethod(activeRenders, "render"));
        QCOMPARE(activeRenders->property("state").toString(), QStringLiteral("failed"));
        QVERIFY(activeRenders->property("error").toString().contains(QStringLiteral("Connect")));
    }
};

QTEST_MAIN(EditorEntityLibraryTest)
#include "EditorEntityLibraryTest.moc"
