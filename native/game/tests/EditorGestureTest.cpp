#include "NativeGameJsonCodec.h"
#include "boundary/RuntimeJsonCodec.h"
#include "editor/EditorBootstrap.h"
#include "editor/EditorController.h"
#include <QCryptographicHash>
#include <QFile>
#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QQmlEngine>
#include <QQuickWindow>
#include <QSGRendererInterface>
#include <QTemporaryDir>
#include <QtTest>
#include <cmath>
#include <qpa/qwindowsysteminterface.h>
#if QT_CONFIG(vulkan)
#include <QVulkanInstance>
#endif
using namespace nodetool::game;
namespace {
QQuickItem *visualChild(QQuickItem *root, const QString &name) {
  if (!root) {
    return nullptr;
  }
  if (root->objectName() == name) {
    return root;
  }
  for (auto *item : root->childItems()) {
    if (auto *found = visualChild(item, name)) {
      return found;
    }
  }
  return nullptr;
}
void activateOffscreenWindow(QQuickWindow *window) {
  window->create();
  QWindowSystemInterface::handleApplicationStateChanged(Qt::ApplicationActive);
  QWindowSystemInterface::handleFocusWindowChanged(window, Qt::ActiveWindowFocusReason);
  QWindowSystemInterface::flushWindowSystemEvents();
  QCoreApplication::processEvents();
}
} // namespace
class EditorGestureTest final : public QObject {
  Q_OBJECT
private slots:
  void authored2DPreviewRendersAcrossOpenStopAndDrag() {
    QTemporaryDir dir;
    const auto imagePath = dir.filePath("white.png");
    QImage image(1, 1, QImage::Format_RGBA8888);
    image.fill(Qt::white);
    QVERIFY(image.save(imagePath));
    QFile file(imagePath);
    QVERIFY(file.open(QIODevice::ReadOnly));
    const auto bytes = file.readAll();
    EditorController editor;
    editor.setOverlaysMask(0);
    const Json doc{
        {"engine", "native-cpp-1"},
        {"schemaVersion", 5},
        {"dimension", "2d"},
        {"id", "preview"},
        {"title", "Preview"},
        {"initialSceneId", "scene"},
        {"assets",
         Json::array({{{"id", "white"},
                       {"kind", "image"},
                       {"path", "white.png"},
                       {"size", bytes.size()},
                       {"digest", QCryptographicHash::hash(bytes, QCryptographicHash::Sha256)
                                      .toHex()
                                      .toStdString()}}})},
        {"scenes",
         Json::array(
             {{{"id", "scene"},
               {"entities",
                Json::array(
                    {{{"id", "parent"}, {"transform", {{"x", 1}, {"y", 0}}}},
                     {{"id", "sprite"},
                      {"parentId", "parent"},
                      {"sprite", {{"assetId", "white"}, {"width", 1}, {"height", 1}}}}})}}})}};
    editor.openDocument(doc, dir.filePath("game.json"));
    QQmlEngine engine;
    OffscreenRenderHost host;
#if QT_CONFIG(vulkan)
    QVERIFY(host.initialize(QSize(1280, 800), vulkan_));
#else
    QVERIFY(host.initialize(QSize(1280, 800)));
#endif
    QVERIFY(host.rhi() != nullptr);
    auto content = loadGameEditorContent(engine, *host.window(), editor);
    QVERIFY(content != nullptr);
    GameViewport *viewport = nullptr;
    for (int i = 0; i < 20; ++i) {
      host.renderFrame();
      viewport = qobject_cast<GameViewport *>(
          visualChild(host.window()->contentItem(), QStringLiteral("editorViewport")));
      if (viewport && viewport->width() > 0 && viewport->height() > 0) {
        break;
      }
    }
    QVERIFY(viewport);
    auto latestFrameJson = [&]() {
      const auto f = editor.mailbox()->latestTyped();
      return f ? schema::toJson(*f) : Json::object();
    };
    QVERIFY(!latestFrameJson().contains("worldTransforms"));
    bool rendered = false;
    for (int i = 0; i < 30; ++i) {
      viewport->update();
      host.renderFrame();
      if (boundary::renderReportToJson(viewport->reportTyped()).value("vertices", 0) >= 6 ||
          !viewport->renderError().isEmpty()) {
        rendered = true;
        break;
      }
    }
    QVERIFY(rendered);
    QVERIFY2(viewport->renderError().isEmpty(), qPrintable(viewport->renderError()));
    const auto whiteCenter = [&]() {
      viewport->update();
      host.renderFrame();
      viewport->update();
      const auto capture = host.grabImage();
      const auto origin = viewport->mapToScene(QPointF(0, 0));
      const double scale = double(capture.width()) / host.window()->width();
      double sum = 0;
      int count = 0;
      for (int y = int((origin.y() + 10) * scale);
           y < int((origin.y() + viewport->height() - 10) * scale); ++y) {
        for (int x = int((origin.x() + 10) * scale);
             x < int((origin.x() + viewport->width() - 10) * scale); ++x) {
          const auto color = capture.pixelColor(x, y);
          if (color.red() > 250 && color.green() > 250 && color.blue() > 250) {
            sum += x;
            ++count;
          }
        }
      }
      return count > 50 ? sum / count : -1.;
    };
    const auto initialCenter = whiteCenter();
    QVERIFY(initialCenter >= 0);
    QVERIFY(editor.start());
    QVERIFY(editor.step());
    QVERIFY(latestFrameJson().contains("worldTransforms"));
    editor.stop();
    QVERIFY(!latestFrameJson().contains("worldTransforms"));
    QVERIFY(std::abs(whiteCenter() - initialCenter) < 1.);
    QVERIFY2(viewport->renderError().isEmpty(), qPrintable(viewport->renderError()));
    editor.select("parent");
    QVERIFY(editor.beginDrag("translate"));
    editor.previewDrag(2, 0, 0, 0);
    QVERIFY(!latestFrameJson().contains("worldTransforms"));
    QCOMPARE(latestFrameJson().at("entities")[0].at("transform").at("x"), Json(3));
    QVERIFY(whiteCenter() > initialCenter + 10);
    QVERIFY2(viewport->renderError().isEmpty(), qPrintable(viewport->renderError()));
    QVERIFY(editor.endDrag());
  }
  // The Assets tab renders through NodeTool.Media AssetGrid. Set
  // NODETOOL_ASSETS_SCREENSHOT to a PNG path to save the rendered window.
  void assetsTabRendersMediaGrid() {
    QTemporaryDir dir;
    const auto imagePath = dir.filePath("red.png");
    QImage image(32, 32, QImage::Format_RGBA8888);
    image.fill(Qt::red);
    QVERIFY(image.save(imagePath));
    QFile file(imagePath);
    QVERIFY(file.open(QIODevice::ReadOnly));
    const auto bytes = file.readAll();
    EditorController editor;
    editor.setOverlaysMask(0);
    const Json doc{
        {"engine", "native-cpp-1"},
        {"schemaVersion", 5},
        {"dimension", "2d"},
        {"id", "assets"},
        {"title", "Assets"},
        {"initialSceneId", "scene"},
        {"assets",
         Json::array({{{"id", "red"},
                       {"kind", "image"},
                       {"path", "red.png"},
                       {"size", bytes.size()},
                       {"digest", QCryptographicHash::hash(bytes, QCryptographicHash::Sha256)
                                      .toHex()
                                      .toStdString()}}})},
        {"scenes",
         Json::array({{{"id", "scene"},
                       {"entities",
                        Json::array({{{"id", "sprite"},
                                      {"sprite", {{"assetId", "red"}, {"width", 1}, {"height", 1}}}}})}}})}};
    editor.openDocument(doc, dir.filePath("game.json"));
    QQmlEngine engine;
    OffscreenRenderHost host;
#if QT_CONFIG(vulkan)
    QVERIFY(host.initialize(QSize(1280, 800), vulkan_));
#else
    QVERIFY(host.initialize(QSize(1280, 800)));
#endif
    auto content = loadGameEditorContent(engine, *host.window(), editor);
    QVERIFY(content != nullptr);
    host.renderFrame();
    QVERIFY(QMetaObject::invokeMethod(content.get(), "revealPanelInDock",
                                      Q_ARG(QString, QStringLiteral("assets"))));
    QQuickItem *grid = nullptr;
    QQuickItem *tile = nullptr;
    for (int i = 0; i < 40 && !tile; ++i) {
      host.renderFrame();
      QCoreApplication::processEvents();
      grid = visualChild(host.window()->contentItem(), QStringLiteral("assetsMediaGrid"));
      tile = visualChild(host.window()->contentItem(), QStringLiteral("libraryAsset_red"));
    }
    QVERIFY(grid);
    QVERIFY(grid->isVisible());
    QVERIFY(tile);
    // Hidden views are not loaded, so they hold no delegates or decoded images.
    QVERIFY(!visualChild(host.window()->contentItem(), QStringLiteral("assetsListView")));
    QVERIFY(!visualChild(host.window()->contentItem(), QStringLiteral("assetsGridView")));
    // Game tiles name themselves at rest.
    QQuickItem *caption = visualChild(tile, QStringLiteral("assetName"));
    QVERIFY(caption && caption->isVisible());
    const auto pump = [&] {
      host.renderFrame();
      QCoreApplication::processEvents();
    };
    const auto clickItem = [&](QQuickItem *item) {
      QTest::mouseClick(host.window(), Qt::LeftButton, Qt::NoModifier,
                        item->mapToScene(QPointF(item->width() / 2, item->height() / 2)).toPoint());
      for (int i = 0; i < 10; ++i) {
        pump();
      }
    };
    QQuickItem *panel = visualChild(host.window()->contentItem(), QStringLiteral("assetsPanel"));
    QVERIFY(panel);
    // A click selects the asset and opens the game detail pane with digest and usage.
    clickItem(tile);
    QVERIFY(tile->property("selected").toBool());
    QQuickItem *detail = visualChild(host.window()->contentItem(), QStringLiteral("assetDetailPane"));
    QVERIFY(detail && detail->isVisible());
    QCOMPARE(panel->property("selectedItemId").toString(), QStringLiteral("red"));
    if (const auto out = qEnvironmentVariable("NODETOOL_ASSETS_SCREENSHOT"); !out.isEmpty()) {
      QQuickItem *poster = visualChild(tile, QStringLiteral("assetPosterImage"));
      QVERIFY(poster);
      QTRY_VERIFY_WITH_TIMEOUT((pump(), poster->opacity() >= 1.0), 3000);
      QVERIFY(host.grabImage().save(out));
    }
    // Closing the detail pane clears the tile selection.
    QQuickItem *close = visualChild(host.window()->contentItem(), QStringLiteral("assetDetailClose"));
    QVERIFY(close);
    clickItem(close);
    QVERIFY(panel->property("selectedItemId").toString().isEmpty());
    QVERIFY(!detail->isVisible());
    QVERIFY(!tile->property("selected").toBool());
    // A tab switch with an equal row count drops the stale asset from the detail pane.
    clickItem(tile);
    QCOMPARE(panel->property("selectedItemId").toString(), QStringLiteral("red"));
    QCOMPARE(editor.assetBrowserModel()->rowCount(), 1);
    editor.assetBrowserModel()->setActiveTab(QStringLiteral("scenes"));
    for (int i = 0; i < 5; ++i) {
      pump();
    }
    QCOMPARE(editor.assetBrowserModel()->rowCount(), 1);
    QVERIFY(panel->property("selectedItemId").toString() != QStringLiteral("red"));
    QVERIFY(panel->property("selectedName").toString() != QStringLiteral("red"));
  }
  // Editor.qml and EditorContent.qml own the close path. Each check fails
  // when one handler is deleted.
  void closeWaitsForTheSaveAndFollowsTheCloseDialog() {
    QTemporaryDir dir;
    const auto path = dir.filePath("game.json");
    const Json document{{"id", "game"},          {"engine", "native-cpp-1"},
                        {"schemaVersion", 4},    {"dimension", "3d"},
                        {"title", "Closing"},    {"initialSceneId", "scene"},
                        {"scenes", Json::array({{{"id", "scene"}}})}};
    {
      EditorController editor;
      editor.setOverlaysMask(0);
      editor.openDocument(document, path);
      QQmlApplicationEngine engine;
      QVERIFY(loadGameEditorWindow(engine, editor));
      auto *window = qobject_cast<QQuickWindow *>(engine.rootObjects().constFirst());
      QVERIFY(window && window->isVisible());
      // Editor.qml onClosing: a close during a save keeps the window open.
      QVERIFY(editor.save(path));
      QVERIFY(editor.saving());
      window->close();
      QVERIFY(window->isVisible());
      // EditorContent.qml onIdleForClose: the save landed, the clean document closes.
      QTRY_VERIFY_WITH_TIMEOUT(!window->isVisible(), 10000);
      QVERIFY(QFile::exists(path));
    }
    {
      EditorController editor;
      editor.setOverlaysMask(0);
      editor.openDocument(document, path);
      QQmlApplicationEngine engine;
      QVERIFY(loadGameEditorWindow(engine, editor));
      auto *window = qobject_cast<QQuickWindow *>(engine.rootObjects().constFirst());
      QVERIFY(window && window->isVisible());
      const auto title = QString::fromStdString(
          Json::array({{{"kind", "setTitle"}, {"title", "Edited"}}}).dump());
      QVERIFY(editor.transact(title, editor.revision()));
      QVERIFY(editor.dirty());
      // Editor.qml onClosing: a dirty document opens the dialog instead.
      window->close();
      QVERIFY(window->isVisible());
      // EditorContent.qml onCloseReady: the dialog's action finished.
      emit editor.closeReady(false);
      QCoreApplication::processEvents();
      QVERIFY(window->isVisible());
      emit editor.closeReady(true);
      QTRY_VERIFY_WITH_TIMEOUT(!window->isVisible(), 10000);
    }
  }
  void pointerKeyboardAndAgentConflict_data() {
    QTest::addColumn<bool>("is2D");
    QTest::newRow("native3d") << false;
    QTest::newRow("native2d") << true;
  }
  void pointerKeyboardAndAgentConflict() {
    QFETCH(bool, is2D);
    QTemporaryDir dir;
    EditorController editor;
    auto document =
        Json({{"id", "game"},
              {"engine", "native-cpp-1"},
              {"schemaVersion", 4},
              {"dimension", "3d"},
              {"title", "Gesture fixture"},
              {"initialSceneId", "scene"},
              {"scenes",
               Json::array(
                   {{{"id", "scene"},
                     {"entities",
                      Json::array({{{"id", "cube"},
                                    {"name", "Cube"},
                                    {"visual", {{"kind", "primitive"}, {"shape", "box"}}}}})}}})}});
    if (is2D) {
      document["dimension"] = "2d";
      document["schemaVersion"] = 5;
      document["scenes"][0]["entities"][0].erase("visual");
    }
    editor.openDocument(document);
    const auto selectedX = [&]() {
      const auto transform = editor.document()["scenes"][0]["entities"][0]["transform"];
      return is2D ? transform["x"].get<double>() : transform["position"][0].get<double>();
    };
    {
      std::optional<bool> saved;
      editor.save(dir.filePath("game.json"), [&saved](bool ok) { saved = ok; });
      QTRY_VERIFY_WITH_TIMEOUT(saved.has_value(), 10000);
      QVERIFY(*saved);
    }
    QQmlEngine engine;
    OffscreenRenderHost host;
#if QT_CONFIG(vulkan)
    QVERIFY(host.initialize(QSize(1280, 800), vulkan_));
#else
    QVERIFY(host.initialize(QSize(1280, 800)));
#endif
    QVERIFY(host.rhi() != nullptr);
    auto content = loadGameEditorContent(engine, *host.window(), editor);
    QVERIFY(content != nullptr);
    auto *window = host.window();
    activateOffscreenWindow(window);
    QQuickItem *row = nullptr;
    for (int i = 0; i < 20; ++i) {
      host.renderFrame();
      row = visualChild(window->contentItem(), QStringLiteral("entity-cube"));
      if (row && row->width() > 0 && row->height() > 0) {
        break;
      }
    }
    QVERIFY(row);
    auto center = [&](QQuickItem *item) {
      return item->mapToScene(QPointF(item->width() / 2, item->height() / 2)).toPoint();
    };
    QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, center(row));
    QCOMPARE(editor.selectedId(), QString("cube"));
    auto *viewport = visualChild(window->contentItem(), QStringLiteral("editorViewport"));
    QVERIFY(viewport);
    const auto point = center(viewport);
    QTest::keyClick(window, Qt::Key_W);
    QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, point);
    QTest::mouseMove(window, point + QPoint(70, 0), 30);
    QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, point + QPoint(70, 0));
    QCOMPARE(editor.revision(), 1ULL);
    QVERIFY(selectedX() > 0);
    QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier);
    QTRY_COMPARE(editor.revision(), 2ULL);
    QCOMPARE(selectedX(), 0.);
    QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier | Qt::ShiftModifier);
    QTRY_COMPARE(editor.revision(), 3ULL);
    QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, point);
    QTest::mouseMove(window, point + QPoint(30, 0), 30);
    QTest::keyClick(window, Qt::Key_Escape);
    QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, point + QPoint(30, 0));
    QTRY_COMPARE(editor.revision(), 3ULL);
    QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, point);
    QTest::mouseMove(window, point + QPoint(30, 0), 30);
    editor.dispatch(
        {{"operation", "transaction"},
         {"expectedRevision", 3},
         {"operations", Json::array({{{"kind", "setTitle"}, {"title", "Agent edit"}}})}});
    QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, point + QPoint(30, 0));
    QCOMPARE(editor.revision(), 4ULL);
    QVERIFY(editor.diagnostic().contains("revision", Qt::CaseInsensitive));
    QTest::keyClick(window, Qt::Key_S, Qt::ControlModifier);
    QTRY_VERIFY_WITH_TIMEOUT(!editor.saving() && !editor.dirty(), 10000);
  }

  void panelDragShowsPreviewAndTracksPointerInEditor() {
    EditorController editor;
    editor.setOverlaysMask(0);
    editor.newDocument(false);
    QQmlEngine engine;
    OffscreenRenderHost host;
#if QT_CONFIG(vulkan)
    QVERIFY(host.initialize(QSize(1280, 800), vulkan_));
#else
    QVERIFY(host.initialize(QSize(1280, 800)));
#endif
    QVERIFY(host.rhi() != nullptr);
    auto content = loadGameEditorContent(engine, *host.window(), editor);
    QVERIFY(content != nullptr);
    auto *window = host.window();
    activateOffscreenWindow(window);

    QQuickItem *hierarchyTab = nullptr;
    QQuickItem *inspectorHost = nullptr;
    QQuickItem *viewport = nullptr;
    for (int i = 0; i < 20; ++i) {
      host.renderFrame();
      hierarchyTab = visualChild(window->contentItem(), QStringLiteral("dockTab_hierarchy"));
      inspectorHost = visualChild(window->contentItem(), QStringLiteral("host_inspector"));
      viewport = visualChild(window->contentItem(), QStringLiteral("editorViewport"));
      if (hierarchyTab && inspectorHost && viewport && hierarchyTab->width() > 0 &&
          inspectorHost->width() > 0 && viewport->width() > 0) {
        break;
      }
    }
    QVERIFY(hierarchyTab);
    QVERIFY(inspectorHost);
    QVERIFY(viewport);

    QQuickItem *dropOverlay = visualChild(window->contentItem(), QStringLiteral("dockDropOverlay"));
    QQuickItem *dragPreview = visualChild(window->contentItem(), QStringLiteral("dockDragPreview"));
    QVERIFY(dropOverlay);
    QVERIFY(dragPreview);
    QVERIFY(!dropOverlay->isVisible());
    QVERIFY(!dragPreview->isVisible());

    auto sendMouse = [&](QEvent::Type type, QPoint pos, Qt::MouseButton button,
                         Qt::MouseButtons buttons) {
      QMouseEvent event(type, QPointF(pos), QPointF(pos), button, buttons, Qt::NoModifier);
      QCoreApplication::sendEvent(window, &event);
      QCoreApplication::processEvents();
      host.renderFrame();
    };

    const QPoint tabStart =
        hierarchyTab->mapToScene(QPointF(hierarchyTab->width() / 2.0, hierarchyTab->height() / 2.0))
            .toPoint();
    const QPoint overViewport =
        viewport->mapToScene(QPointF(viewport->width() * 0.5, viewport->height() * 0.5)).toPoint();
    const QPoint overInspectorBottom =
        inspectorHost
            ->mapToScene(QPointF(inspectorHost->width() * 0.5, inspectorHost->height() * 0.85))
            .toPoint();

    // Drag across viewport: both previews become visible with non-empty geometry.
    sendMouse(QEvent::MouseButtonPress, tabStart, Qt::LeftButton, Qt::LeftButton);
    sendMouse(QEvent::MouseMove, overViewport, Qt::NoButton, Qt::LeftButton);

    QVERIFY(dropOverlay->isVisible());
    QVERIFY(dragPreview->isVisible());
    QVERIFY(dropOverlay->width() > 0.0 && dropOverlay->height() > 0.0);
    QVERIFY(dragPreview->width() > 0.0 && dragPreview->height() > 0.0);
    const QPointF previewAtViewport = dragPreview->mapToScene(QPointF(0.0, 0.0));

    // Move onto inspector bottom zone: floating preview tracks the pointer rightward/downward
    // and the drop overlay moves onto the inspector panel's lower half.
    sendMouse(QEvent::MouseMove, overInspectorBottom, Qt::NoButton, Qt::LeftButton);

    QVERIFY(dropOverlay->isVisible());
    QVERIFY(dragPreview->isVisible());
    const QPointF previewAtInspector = dragPreview->mapToScene(QPointF(0.0, 0.0));
    QVERIFY(previewAtInspector.x() > previewAtViewport.x() + 50.0);
    const QPointF overlayOrigin = dropOverlay->mapToScene(QPointF(0.0, 0.0));
    const QPointF inspectorOrigin = inspectorHost->mapToScene(QPointF(0.0, 0.0));
    QVERIFY(overlayOrigin.x() >= inspectorOrigin.x() - 1.0);
    QVERIFY(overlayOrigin.y() > inspectorOrigin.y() + inspectorHost->height() * 0.3);

    // Escape cancels the drag and hides both previews.
    QTest::keyClick(window, Qt::Key_Escape);
    QCoreApplication::processEvents();
    host.renderFrame();
    QVERIFY(!dropOverlay->isVisible());
    QVERIFY(!dragPreview->isVisible());
    sendMouse(QEvent::MouseButtonRelease, overInspectorBottom, Qt::LeftButton, Qt::NoButton);
    QVERIFY(!dropOverlay->isVisible());
    QVERIFY(!dragPreview->isVisible());

    // Drag and drop onto inspector's bottom zone: previews hide cleanly after drop.
    sendMouse(QEvent::MouseButtonPress, tabStart, Qt::LeftButton, Qt::LeftButton);
    sendMouse(QEvent::MouseMove, overInspectorBottom, Qt::NoButton, Qt::LeftButton);
    QVERIFY(dropOverlay->isVisible());
    QVERIFY(dragPreview->isVisible());
    sendMouse(QEvent::MouseButtonRelease, overInspectorBottom, Qt::LeftButton, Qt::NoButton);
    QVERIFY(!dropOverlay->isVisible());
    QVERIFY(!dragPreview->isVisible());
  }

#if QT_CONFIG(vulkan)
public:
  QVulkanInstance *vulkan_ = nullptr;
#endif
};
int main(int argc, char **argv) {
  QGuiApplication app(argc, argv);
  const bool useVulkan = qgetenv("QSG_RHI_BACKEND") == "vulkan";
#if QT_CONFIG(vulkan)
  QVulkanInstance vulkan;
  if (useVulkan) {
    QQuickWindow::setGraphicsApi(QSGRendererInterface::Vulkan);
    vulkan.setApiVersion(QVersionNumber(1, 1));
    if (!vulkan.create()) {
      return 1;
    }
  }
#else
  if (useVulkan) {
    qCritical("Vulkan was requested, but this Qt build has no Vulkan support");
    return 1;
  }
#endif
  registerGameEditorTypes();
  EditorGestureTest test;
#if QT_CONFIG(vulkan)
  if (useVulkan) {
    test.vulkan_ = &vulkan;
  }
#endif
  return QTest::qExec(&test, argc, argv);
}
#include "EditorGestureTest.moc"
