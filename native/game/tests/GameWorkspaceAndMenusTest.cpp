#include "editor/EditorBootstrap.h"
#include "editor/EditorController.h"
#include "editor/GameAppMenu.h"
#include "editor/host/GameHost.h"
#include "editor/host/GameWorkspaceModel.h"

#include <QDir>
#include <QFile>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QSet>
#include <QTemporaryDir>
#include <QtTest/QtTest>
#include <nodetool/core/lane.h>
#include <nodetool/rows/fake.h>
#include <sqlite3.h>

using namespace nodetool::game;
namespace rows = nodetool::rows;

namespace {

const GameMenuItemSpec *findSpec(const std::vector<GameMenuItemSpec> &items, const QString &id) {
  for (const auto &item : items) {
    if (!item.separator && item.submenu.empty() && item.id == id) {
      return &item;
    }
    if (!item.submenu.empty()) {
      if (const auto *nested = findSpec(item.submenu, id)) {
        return nested;
      }
    }
  }
  return nullptr;
}

const GameMenuItemSpec *findMenuSpec(const std::vector<GameMenuSpec> &menus, const QString &id) {
  for (const auto &menu : menus) {
    if (const auto *found = findSpec(menu.items, id)) {
      return found;
    }
  }
  return nullptr;
}

void collectShortcuts(const std::vector<GameMenuItemSpec> &items, QMap<QString, QString> &seen,
                      QStringList &duplicates) {
  for (const auto &item : items) {
    if (item.separator) {
      continue;
    }
    if (!item.submenu.empty()) {
      collectShortcuts(item.submenu, seen, duplicates);
      continue;
    }
    if (item.shortcut.isEmpty()) {
      continue;
    }
    const QString normalized =
        QKeySequence::fromString(item.shortcut, QKeySequence::PortableText)
            .toString(QKeySequence::PortableText);
    if (seen.contains(normalized)) {
      duplicates << QStringLiteral("%1 (%2 vs %3)").arg(normalized, seen.value(normalized), item.id);
    } else {
      seen.insert(normalized, item.id);
    }
  }
}

} // namespace

class GameWorkspaceAndMenusTest final : public QObject {
  Q_OBJECT

private slots:
  void projectsAndLibraryLoadOverFakeRows() {
    QTemporaryDir projectDir;
    QVERIFY(projectDir.isValid());
    {
      QFile scriptFile(projectDir.filePath(QStringLiteral("player.luau")));
      QVERIFY(scriptFile.open(QIODevice::WriteOnly));
      scriptFile.write("return {}\n");
    }

    auto server = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {rows::Kind::Project, rows::Kind::Asset};
    std::shared_ptr<rows::Rows> fakeRows =
        rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server}, grants);

    server->put(rows::Kind::Project, "personal:u1",
                R"({"id":"personal:u1","name":"Personal","is_personal":true})");
    const QJsonObject alphaFolder{{QStringLiteral("path"), projectDir.path()},
                                  {QStringLiteral("workspace_id"), QStringLiteral("ws-alpha")},
                                  {QStringLiteral("is_accessible"), true}};
    const QJsonObject alphaProject{{QStringLiteral("id"), QStringLiteral("proj-alpha")},
                                   {QStringLiteral("name"), QStringLiteral("Alpha Game")},
                                   {QStringLiteral("is_personal"), false},
                                   {QStringLiteral("folder"), alphaFolder}};
    server->put(rows::Kind::Project, "proj-alpha",
                QJsonDocument(alphaProject).toJson(QJsonDocument::Compact).toStdString());

    server->put(rows::Kind::Asset, "hero-img",
                R"({"id":"hero-img","user_id":"u1","parent_id":"u1","project_id":"proj-alpha","name":"hero.png","content_type":"image/png","created_at":"2026-01-02T00:00:00Z"})",
                "proj-alpha");
    server->put(rows::Kind::Asset, "bgm-wav",
                R"({"id":"bgm-wav","user_id":"u1","parent_id":"u1","project_id":"proj-alpha","name":"bgm.wav","content_type":"audio/wav","created_at":"2026-01-01T00:00:00Z"})",
                "proj-alpha");

    EditorController controller;
    auto host = GameHost::adopt(nullptr, nullptr, nullptr, nullptr, fakeRows, QUrl{},
                                QStringLiteral("u1"));
    controller.workspace()->setHost(host);

    QTRY_COMPARE_WITH_TIMEOUT(controller.workspace()->projectsModel()->count(), 2, 5000);
    auto *pm = controller.workspace()->projectsModel();
    QCOMPARE(pm->data(pm->index(0, 0), ProjectListModel::NameRole).toString(),
             QStringLiteral("Personal"));
    QCOMPARE(pm->data(pm->index(1, 0), ProjectListModel::NameRole).toString(),
             QStringLiteral("Alpha Game"));
    QCOMPARE(pm->data(pm->index(0, 0), ProjectListModel::SelectedRole).toBool(), true);

    // Switch to Alpha Game project and verify Files & Library update.
    controller.workspace()->selectProject(QStringLiteral("proj-alpha"));
    QCOMPARE(controller.workspace()->activeProjectId(), QStringLiteral("proj-alpha"));
    QCOMPARE(controller.workspace()->activeProjectName(), QStringLiteral("Alpha Game"));
    QCOMPARE(controller.workspace()->folderState(), QStringLiteral("ok"));
    QVERIFY(controller.workspace()->revealable());
    QCOMPARE(pm->data(pm->index(1, 0), ProjectListModel::SelectedRole).toBool(), true);
    QCOMPARE(controller.workspace()->assetLibrary()->project(), QStringLiteral("proj-alpha"));

    // Files panel lists the selected project's local folder.
    QTRY_VERIFY_WITH_TIMEOUT(controller.workspace()->projectFiles()->rowCount() >= 1, 5000);
    QCOMPARE(controller.workspace()->projectFiles()->projectName(), QStringLiteral("Alpha Game"));

    // Library lists assets through Rows.
    controller.workspace()->assetLibrary()->refresh();
    QTRY_COMPARE_WITH_TIMEOUT(controller.workspace()->assetLibrary()->assetModel()->rowCount(), 2,
                              5000);

    controller.workspace()->setHost(nullptr);
    (void)fakeRows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
  }

  void personalWorkspaceIdResolvesFromLocalSqliteDatabase() {
    QTemporaryDir dbDir;
    QTemporaryDir personalDir;
    QVERIFY(dbDir.isValid());
    QVERIFY(personalDir.isValid());
    {
      QFile note(personalDir.filePath(QStringLiteral("level.json")));
      QVERIFY(note.open(QIODevice::WriteOnly));
      note.write("{}");
    }

    const QString dbPath = dbDir.filePath(QStringLiteral("nodetool.sqlite3"));
    sqlite3 *raw = nullptr;
    QCOMPARE(sqlite3_open(dbPath.toUtf8().constData(), &raw), SQLITE_OK);
    const std::string sql =
        "CREATE TABLE nodetool_workspaces (id TEXT PRIMARY KEY, path TEXT);"
        "INSERT INTO nodetool_workspaces (id, path) VALUES ('ws-personal', '" +
        personalDir.path().toStdString() + "');";
    QCOMPARE(sqlite3_exec(raw, sql.c_str(), nullptr, nullptr, nullptr), SQLITE_OK);
    sqlite3_close(raw);

    auto server = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "1";
    grants.readRows = {rows::Kind::Project, rows::Kind::Asset};
    std::shared_ptr<rows::Rows> fakeRows =
        rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server}, grants);

    // LocalRows emits SQLite columns (workspace_id in extras, no nested folder object).
    server->put(
        rows::Kind::Project, "personal:1",
        R"({"id":"personal:1","name":"Personal","kind":"personal","workspace_id":"ws-personal"})");

    EditorController controller;
    auto host = GameHost::adopt(nullptr, nullptr, nullptr, nullptr, fakeRows, QUrl{},
                                QStringLiteral("1"),
                                std::filesystem::path(dbPath.toStdU16String()));
    controller.workspace()->setHost(host);

    QTRY_COMPARE_WITH_TIMEOUT(controller.workspace()->folderState(), QStringLiteral("ok"), 5000);
    QCOMPARE(controller.workspace()->activeProjectName(), QStringLiteral("Personal"));
    QCOMPARE(controller.workspace()->activeProjectFolderPath(), personalDir.path());
    QCOMPARE(controller.workspace()->activeProjectWorkspaceId(), QStringLiteral("ws-personal"));
    QVERIFY(controller.workspace()->revealable());
    QCOMPARE(controller.workspace()->assetLibrary()->project(), QStringLiteral("personal:1"));
    QTRY_VERIFY_WITH_TIMEOUT(controller.workspace()->projectFiles()->rowCount() >= 1, 5000);

    controller.workspace()->setHost(nullptr);
    (void)fakeRows->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
  }

  void localFolderSelectionAndGameFileOpen() {
    QTemporaryDir tmp;
    QVERIFY(tmp.isValid());
    const QString gameFile = tmp.filePath(QStringLiteral("arena.json"));
    {
      QFile out(gameFile);
      QVERIFY(out.open(QIODevice::WriteOnly));
      out.write(R"({
        "engine": "native-cpp-1",
        "schemaVersion": 4,
        "dimension": "3d",
        "id": "0123456789abcdef0123456789abcdef",
        "title": "Opened From Files Panel",
        "initialSceneId": "main",
        "scenes": [{"id": "main", "name": "Main", "entities": []}]
      })");
    }

    EditorController controller;
    controller.workspace()->openLocalFolder(QUrl::fromLocalFile(tmp.path()));
    QCOMPARE(controller.workspace()->folderState(), QStringLiteral("ok"));
    QTRY_COMPARE_WITH_TIMEOUT(controller.workspace()->projectFiles()->rowCount(), 1, 5000);

    // Activating the .json file in FilesPanel opens it in EditorController.
    controller.workspace()->projectFiles()->activate(0);
    QTRY_COMPARE_WITH_TIMEOUT(controller.documentTitle(), QStringLiteral("Opened From Files Panel"),
                              5000);
  }

  void appMenusStructureAndUniqueShortcuts() {
    EditorController controller;
    controller.newDocument(false);
    auto *menu = controller.appMenu();

    QCOMPARE(menu->menuIds(),
             QStringList({QStringLiteral("file"), QStringLiteral("edit"), QStringLiteral("entity"),
                          QStringLiteral("scene"), QStringLiteral("play"), QStringLiteral("view"),
                          QStringLiteral("window"), QStringLiteral("help")}));
    QCOMPARE(menu->menuTitles().size(), 8);

    const auto menus = menu->buildMenus();
    QCOMPARE(menus.size(), std::size_t{8});

    QMap<QString, QString> seenShortcuts;
    QStringList duplicates;
    for (const auto &m : menus) {
      collectShortcuts(m.items, seenShortcuts, duplicates);
      const QByteArray json = menu->menuEntriesJson(m.id).toUtf8();
      QJsonParseError err{};
      const QJsonDocument doc = QJsonDocument::fromJson(json, &err);
      QCOMPARE(err.error, QJsonParseError::NoError);
      QVERIFY(doc.isArray());
      QVERIFY(!doc.array().isEmpty());
    }
    QVERIFY2(duplicates.isEmpty(), qPrintable(duplicates.join(QStringLiteral(", "))));
  }

  void appMenusDynamicStateAndActions() {
    EditorController controller;
    auto *menu = controller.appMenu();

    // New 3D game
    QVERIFY(menu->trigger(QStringLiteral("file.new3d")));
    QVERIFY(controller.hasDocument());
    QVERIFY(!controller.is2D());
    QCOMPARE(controller.documentTitle(), QStringLiteral("Untitled 3D Game"));

    // Add entity via menu, verify undo/redo enabled and work
    const int beforeCount = controller.entityCount();
    QVERIFY(menu->trigger(QStringLiteral("entity.add.box")));
    QCOMPARE(controller.entityCount(), beforeCount + 1);
    QVERIFY(controller.hasSelection());

    auto menus = menu->buildMenus();
    const auto *undoSpec = findMenuSpec(menus, QStringLiteral("editor.undo"));
    QVERIFY(undoSpec && undoSpec->enabled);
    QVERIFY(menu->trigger(QStringLiteral("editor.undo")));
    QCOMPARE(controller.entityCount(), beforeCount);
    QVERIFY(menu->trigger(QStringLiteral("editor.redo")));
    QCOMPARE(controller.entityCount(), beforeCount + 1);

    // Transform tools & check marks
    QVERIFY(menu->trigger(QStringLiteral("tool.rotate")));
    QCOMPARE(controller.transformTool(), QStringLiteral("rotate"));
    QVERIFY(menu->trigger(QStringLiteral("tool.toggleSpace")));
    QCOMPARE(controller.coordinateSpace(), QStringLiteral("local"));
    QVERIFY(menu->trigger(QStringLiteral("tool.toggleSnap")));
    QCOMPARE(controller.snapEnabled(), true);

    menus = menu->buildMenus();
    QVERIFY(findMenuSpec(menus, QStringLiteral("tool.rotate"))->checked);
    QVERIFY(!findMenuSpec(menus, QStringLiteral("tool.move"))->checked);
    QVERIFY(findMenuSpec(menus, QStringLiteral("tool.toggleSpace"))->checked);
    QVERIFY(findMenuSpec(menus, QStringLiteral("tool.toggleSnap"))->checked);

    // Scene add & environment preset
    QCOMPARE(controller.sceneModel()->rowCount(), 1);
    QVERIFY(menu->trigger(QStringLiteral("scene.add")));
    QCOMPARE(controller.sceneModel()->rowCount(), 2);
    QVERIFY(menu->trigger(QStringLiteral("scene.env.sunset")));
    QCOMPARE(controller.activeSceneEnvironmentPreset(), QStringLiteral("sunset"));
    menus = menu->buildMenus();
    QVERIFY(findMenuSpec(menus, QStringLiteral("scene.env.sunset"))->checked);

    // Overlays
    QVERIFY(menu->trigger(QStringLiteral("view.overlay.allOff")));
    QCOMPARE(controller.overlaysMask(), 0);
    QVERIFY(menu->trigger(QStringLiteral("view.overlay.grid")));
    QCOMPARE(controller.overlaysMask(), 1);
    QVERIFY(menu->trigger(QStringLiteral("view.overlay.allOn")));
    QCOMPARE(controller.overlaysMask(), 63);

    // Playback controls
    QVERIFY(menu->trigger(QStringLiteral("play.toggle")));
    QVERIFY(controller.playing());
    menus = menu->buildMenus();
    QCOMPARE(findMenuSpec(menus, QStringLiteral("play.toggle"))->label, QStringLiteral("Pause"));
    QVERIFY(findMenuSpec(menus, QStringLiteral("play.stop"))->enabled);
    QVERIFY(menu->trigger(QStringLiteral("play.stop")));
    QVERIFY(!controller.playing());

    // Switch to 2D and confirm Entity menu switches presets
    QVERIFY(menu->trigger(QStringLiteral("file.new2d")));
    QVERIFY(controller.is2D());
    menus = menu->buildMenus();
    QVERIFY(findMenuSpec(menus, QStringLiteral("entity.add.sprite")) != nullptr);
    QVERIFY(findMenuSpec(menus, QStringLiteral("entity.add.box")) == nullptr);
  }

  void qmlShellLoadsFilesLibraryProjectSelectorAndMenuBar() {
    EditorController controller;
    controller.newDocument(false);

    QQmlEngine engine;
    OffscreenRenderHost renderHost;
    QVERIFY(renderHost.initialize(QSize(1024, 640)));
    auto content = loadGameEditorContent(engine, *renderHost.window(), controller);
    QVERIFY(content != nullptr);

    QVERIFY(content->findChild<QObject *>(QStringLiteral("projectSelectorButton")) != nullptr);
    QVERIFY(content->findChild<QObject *>(QStringLiteral("gameMenuBar")) != nullptr);
    QVERIFY(content->findChild<QObject *>(QStringLiteral("toggleFilesButton")) != nullptr);
    QVERIFY(content->findChild<QObject *>(QStringLiteral("toggleLibraryButton")) != nullptr);

    // Toggle Files and Library panels off and back on through the application menu.
    auto panelShown = [&](const QString &panelId) {
      bool shown = false;
      QMetaObject::invokeMethod(controller.dockStore(), "isPanelShown", Qt::DirectConnection,
                                Q_RETURN_ARG(bool, shown), Q_ARG(QString, panelId));
      return shown;
    };

    const bool filesInitial = panelShown(QStringLiteral("files"));
    const bool libraryInitial = panelShown(QStringLiteral("library"));
    QVERIFY(controller.appMenu()->trigger(QStringLiteral("panel.files")));
    QVERIFY(controller.appMenu()->trigger(QStringLiteral("panel.library")));
    renderHost.renderFrame();
    QCOMPARE(panelShown(QStringLiteral("files")), !filesInitial);
    QCOMPARE(panelShown(QStringLiteral("library")), !libraryInitial);

    if (!panelShown(QStringLiteral("files"))) {
      QVERIFY(controller.appMenu()->trigger(QStringLiteral("panel.files")));
    }
    if (!panelShown(QStringLiteral("library"))) {
      QVERIFY(controller.appMenu()->trigger(QStringLiteral("panel.library")));
    }
    renderHost.renderFrame();
    QVERIFY(panelShown(QStringLiteral("files")));
    QVERIFY(panelShown(QStringLiteral("library")));

    const auto menus = controller.appMenu()->buildMenus();
    QVERIFY(findMenuSpec(menus, QStringLiteral("panel.files"))->checked);
    QVERIFY(findMenuSpec(menus, QStringLiteral("panel.library"))->checked);

    // Shell action signal fires for dialogs.
    QSignalSpy shellSpy(controller.appMenu(), &GameAppMenu::shellActionRequested);
    QVERIFY(controller.appMenu()->trigger(QStringLiteral("help.about")));
    QCOMPARE(shellSpy.count(), 1);
    QCOMPARE(shellSpy.at(0).at(0).toString(), QStringLiteral("help.about"));
  }
};

int main(int argc, char **argv) {
  if (qgetenv("QT_QPA_PLATFORM") == "offscreen") {
    qunsetenv("QSG_RHI_BACKEND");
  }
  QGuiApplication app(argc, argv);
  GameWorkspaceAndMenusTest test;
  return QTest::qExec(&test, argc, argv);
}
#include "GameWorkspaceAndMenusTest.moc"
