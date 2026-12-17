#include "DockLayoutStore.h"

#include <QImage>
#include <QMouseEvent>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <QQuickWindow>
#include <QtTest>
#include <cmath>
#include <memory>

namespace {

QQuickItem *named(QQuickItem *root, const QString &name) {
    if (root == nullptr) {
        return nullptr;
    }
    QList<QQuickItem *> pending{root};
    while (!pending.isEmpty()) {
        QQuickItem *item = pending.takeLast();
        if (item->objectName() == name) {
            return item;
        }
        pending.append(item->childItems());
    }
    return nullptr;
}

constexpr auto kHarnessQml = R"QML(
import QtQuick
import NodeTool.Dock
import NodeTool.UiPrimitives as Ui

Item {
    id: harness
    width: 1280
    height: 800
    required property DockLayoutStore store

    Component.onCompleted: {
        Ui.Theme.reducedMotion = true
    }

    Item {
        id: topBar
        width: parent.width
        height: 36
        DockLayoutMenu {
            id: menuButton
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            store: harness.store
        }
    }

    Item {
        id: dockArea
        anchors.top: topBar.bottom
        anchors.bottom: parent.bottom
        width: parent.width

        DockCanvas {
            id: canvas
            anchors.fill: parent
            store: harness.store
        }

        StablePanelHost {
            id: viewportHost
            objectName: "host_viewport"
            dock: canvas
            panelId: "viewport"
            sourceComponent: Rectangle {
                objectName: "panel_viewport"
                property int token: 101
            }
        }
        StablePanelHost {
            id: hierarchyHost
            objectName: "host_hierarchy"
            dock: canvas
            panelId: "hierarchy"
            sourceComponent: Rectangle {
                objectName: "panel_hierarchy"
                property int token: 202
            }
        }
        StablePanelHost {
            id: revisionsHost
            objectName: "host_revisions"
            dock: canvas
            panelId: "revisions"
            sourceComponent: Rectangle {
                objectName: "panel_revisions"
                property int token: 303
            }
        }
        StablePanelHost {
            id: inspectorHost
            objectName: "host_inspector"
            dock: canvas
            panelId: "inspector"
            sourceComponent: Rectangle {
                objectName: "panel_inspector"
                property int token: 404
            }
        }
        StablePanelHost {
            id: assistantHost
            objectName: "host_assistant"
            dock: canvas
            panelId: "assistant"
            sourceComponent: Rectangle {
                objectName: "panel_assistant"
                property int token: 505
            }
        }
        StablePanelHost {
            id: scriptsHost
            objectName: "host_scripts"
            dock: canvas
            panelId: "scripts"
            sourceComponent: Rectangle {
                objectName: "panel_scripts"
                property int token: 606
            }
        }
    }
}
)QML";

struct DockHarness {
    DockLayoutStore store;
    QQmlEngine engine;
    QQuickRenderControl control;
    QQuickWindow window{&control};
    std::unique_ptr<QObject> rootObject;
    QImage image{1280, 800, QImage::Format_ARGB32_Premultiplied};
    QString error;

    DockHarness() {
        store.setPolicy(makeGameDockPolicy());
        store.registerPanels({
            {QStringLiteral("viewport"), QStringLiteral("Viewport"), QStringLiteral("viewInAr"), QStringLiteral("viewport")},
            {QStringLiteral("hierarchy"), QStringLiteral("Hierarchy"), QStringLiteral("accountTree"), QStringLiteral("left")},
            {QStringLiteral("revisions"), QStringLiteral("Revisions"), QStringLiteral("history"), QStringLiteral("left")},
            {QStringLiteral("inspector"), QStringLiteral("Inspector"), QStringLiteral("tune"), QStringLiteral("right")},
            {QStringLiteral("assistant"), QStringLiteral("Assistant"), QStringLiteral("autoAwesome"), QStringLiteral("right")},
            {QStringLiteral("scripts"), QStringLiteral("Scripts"), QStringLiteral("code"), QStringLiteral("bottom")},
        });
        window.resize(1280, 800);

        QQmlComponent component(&engine);
        component.setData(kHarnessQml, QUrl(QStringLiteral("qrc:/tst_dock_ui/Harness.qml")));
        if (!component.isReady()) {
            error = component.errorString();
            return;
        }
        rootObject.reset(component.createWithInitialProperties({
            {QStringLiteral("store"), QVariant::fromValue(&store)},
        }));
        if (!rootObject) {
            error = component.errorString();
            return;
        }
        root()->setParentItem(window.contentItem());
        window.setRenderTarget(QQuickRenderTarget::fromPaintDevice(&image));
        render();
    }

    ~DockHarness() {
        window.setRenderTarget(QQuickRenderTarget{});
    }

    QQuickItem *root() const { return qobject_cast<QQuickItem *>(rootObject.get()); }

    void render() {
        QCoreApplication::processEvents();
        control.polishItems();
        control.sync();
        control.render();
        QCoreApplication::processEvents();
        control.polishItems();
        control.sync();
        control.render();
    }

    void sendMouse(QEvent::Type type, QPoint position, Qt::MouseButton button, Qt::MouseButtons buttons) {
        QMouseEvent event(type, QPointF(position), QPointF(position), button, buttons, Qt::NoModifier);
        QCoreApplication::sendEvent(&window, &event);
        QCoreApplication::processEvents();
    }

    void click(QQuickItem *item) {
        const QPoint center = item->mapToScene(QPointF(item->width() / 2.0, item->height() / 2.0)).toPoint();
        sendMouse(QEvent::MouseButtonPress, center, Qt::LeftButton, Qt::LeftButton);
        sendMouse(QEvent::MouseButtonRelease, center, Qt::LeftButton, Qt::NoButton);
        render();
    }
};

} // namespace

class TestDockUi : public QObject {
    Q_OBJECT

private slots:
    void tabSwitchingHideRevealAndStablePanelIdentity() {
        DockHarness h;
        QVERIFY2(h.rootObject != nullptr, qPrintable(h.error));

        QQuickItem *canvas = named(h.root(), QStringLiteral("dockCanvas"));
        QVERIFY(canvas != nullptr);

        QQuickItem *viewportPanel = named(h.root(), QStringLiteral("panel_viewport"));
        QQuickItem *hierarchyPanel = named(h.root(), QStringLiteral("panel_hierarchy"));
        QQuickItem *revisionsPanel = named(h.root(), QStringLiteral("panel_revisions"));
        QQuickItem *inspectorPanel = named(h.root(), QStringLiteral("panel_inspector"));
        QQuickItem *assistantPanel = named(h.root(), QStringLiteral("panel_assistant"));
        QQuickItem *scriptsPanel = named(h.root(), QStringLiteral("panel_scripts"));
        QVERIFY(viewportPanel && hierarchyPanel && revisionsPanel && inspectorPanel && assistantPanel && scriptsPanel);

        // Initial Default preset visibility and geometry.
        QVERIFY(viewportPanel->isVisible());
        QVERIFY(hierarchyPanel->isVisible());
        QVERIFY(!revisionsPanel->isVisible());
        QVERIFY(inspectorPanel->isVisible());
        QVERIFY(!assistantPanel->isVisible());
        QVERIFY(scriptsPanel->isVisible());
        QCOMPARE(hierarchyPanel->width(), 280.0);
        QCOMPARE(inspectorPanel->width(), 340.0);

        // Click Revisions tab in left group -> switches active tab without recreating items.
        QQuickItem *revisionsTab = named(h.root(), QStringLiteral("dockTab_revisions"));
        QVERIFY(revisionsTab != nullptr);
        h.click(revisionsTab);
        QVERIFY(!hierarchyPanel->isVisible());
        QVERIFY(revisionsPanel->isVisible());
        QCOMPARE(revisionsPanel->width(), 280.0);
        QCOMPARE(named(h.root(), QStringLiteral("panel_hierarchy")), hierarchyPanel);
        QCOMPARE(named(h.root(), QStringLiteral("panel_revisions")), revisionsPanel);

        // Hide inspector, reveal assistant.
        QVERIFY(h.store.hidePanel(QStringLiteral("inspector")));
        h.render();
        QVERIFY(!inspectorPanel->isVisible());
        QCOMPARE(canvas->property("rightExtent").toDouble(), 0.0);

        QVERIFY(h.store.revealPanel(QStringLiteral("assistant")));
        h.render();
        QVERIFY(assistantPanel->isVisible());
        QCOMPARE(assistantPanel->width(), 340.0);
        QCOMPARE(named(h.root(), QStringLiteral("panel_assistant")), assistantPanel);

        // Viewport is required and cannot be hidden.
        QVERIFY(!h.store.hidePanel(QStringLiteral("viewport")));
        h.render();
        QVERIFY(viewportPanel->isVisible());
    }

    void workspaceSwitchMenuAndMaximizeRestore() {
        DockHarness h;
        QVERIFY2(h.rootObject != nullptr, qPrintable(h.error));

        QQuickItem *canvas = named(h.root(), QStringLiteral("dockCanvas"));
        QQuickItem *viewportPanel = named(h.root(), QStringLiteral("panel_viewport"));
        QQuickItem *scriptsPanel = named(h.root(), QStringLiteral("panel_scripts"));
        QQuickItem *hierarchyPanel = named(h.root(), QStringLiteral("panel_hierarchy"));
        QVERIFY(canvas && viewportPanel && scriptsPanel && hierarchyPanel);

        // Switch via DockLayoutMenu: Default -> Scripting.
        QQuickItem *menuBtn = named(h.root(), QStringLiteral("dockLayoutMenu"));
        QVERIFY(menuBtn != nullptr);
        h.click(menuBtn);
        QQuickItem *scriptingItem = named(h.window.contentItem(), QStringLiteral("dockWorkspace_Scripting"));
        QVERIFY(scriptingItem != nullptr);
        h.click(scriptingItem);
        QCOMPARE(h.store.workspace(), QStringLiteral("Scripting"));
        QCOMPARE(canvas->property("bottomExtent").toDouble(), 360.0);
        QCOMPARE(named(h.root(), QStringLiteral("panel_viewport")), viewportPanel);
        QCOMPARE(named(h.root(), QStringLiteral("panel_scripts")), scriptsPanel);

        // Switch Scripting -> Wide (hides all non-viewport panels).
        h.store.switchWorkspace(3);
        h.render();
        QCOMPARE(h.store.workspace(), QStringLiteral("Wide"));
        QCOMPARE(canvas->property("leftExtent").toDouble(), 0.0);
        QCOMPARE(canvas->property("rightExtent").toDouble(), 0.0);
        QCOMPARE(canvas->property("bottomExtent").toDouble(), 0.0);
        QVERIFY(viewportPanel->isVisible());
        QVERIFY(!hierarchyPanel->isVisible());
        QVERIFY(!scriptsPanel->isVisible());
        QCOMPARE(viewportPanel->width(), canvas->width());
        QCOMPARE(named(h.root(), QStringLiteral("panel_viewport")), viewportPanel);

        // Switch back to Default and test group maximize / restore.
        h.store.switchWorkspace(0);
        h.render();
        QCOMPARE(h.store.workspace(), QStringLiteral("Default"));
        QVERIFY(hierarchyPanel->isVisible());

        const double normalViewportWidth = viewportPanel->width();
        QVERIFY(normalViewportWidth < canvas->width());

        QQuickItem *maxBtn = named(h.root(), QStringLiteral("dockMaximize_viewport-main"));
        QVERIFY(maxBtn != nullptr);
        h.click(maxBtn);
        QCOMPARE(canvas->property("maximizedGroup").toString(), QStringLiteral("viewport-main"));
        QCOMPARE(viewportPanel->width(), canvas->width());
        QVERIFY(!hierarchyPanel->isVisible());
        QCOMPARE(named(h.root(), QStringLiteral("panel_viewport")), viewportPanel);

        // Restore layout.
        h.click(maxBtn);
        QCOMPARE(canvas->property("maximizedGroup").toString(), QString());
        QCOMPARE(viewportPanel->width(), normalViewportWidth);
        QVERIFY(hierarchyPanel->isVisible());
        QCOMPARE(named(h.root(), QStringLiteral("panel_viewport")), viewportPanel);
    }

    void resizeHandleLiveDragAndEscapeCancel() {
        DockHarness h;
        QVERIFY2(h.rootObject != nullptr, qPrintable(h.error));

        QQuickItem *canvas = named(h.root(), QStringLiteral("dockCanvas"));
        QQuickItem *hierarchyPanel = named(h.root(), QStringLiteral("panel_hierarchy"));
        QQuickItem *leftHandle = named(h.root(), QStringLiteral("dockResize_left"));
        QVERIFY(canvas && hierarchyPanel && leftHandle);
        QVERIFY(leftHandle->isVisible());

        const double initialLeft = canvas->property("leftExtent").toDouble();
        QCOMPARE(initialLeft, 280.0);

        const QPoint start = leftHandle->mapToScene(QPointF(leftHandle->width() / 2.0, leftHandle->height() / 2.0)).toPoint();
        h.sendMouse(QEvent::MouseButtonPress, start, Qt::LeftButton, Qt::LeftButton);
        h.sendMouse(QEvent::MouseMove, start + QPoint(40, 0), Qt::NoButton, Qt::LeftButton);
        h.render();
        QCOMPARE(canvas->property("leftExtent").toDouble(), 320.0);
        QCOMPARE(hierarchyPanel->width(), 320.0);

        // Commit on release.
        h.sendMouse(QEvent::MouseButtonRelease, start + QPoint(40, 0), Qt::LeftButton, Qt::NoButton);
        h.render();
        QCOMPARE(h.store.requestedLeft(), 320.0);
        QCOMPARE(named(h.root(), QStringLiteral("panel_hierarchy")), hierarchyPanel);

        // Start a second drag and cancel with Escape -> reverts to 320.
        const QPoint secondStart = leftHandle->mapToScene(QPointF(leftHandle->width() / 2.0, leftHandle->height() / 2.0)).toPoint();
        h.sendMouse(QEvent::MouseButtonPress, secondStart, Qt::LeftButton, Qt::LeftButton);
        h.sendMouse(QEvent::MouseMove, secondStart + QPoint(-50, 0), Qt::NoButton, Qt::LeftButton);
        h.render();
        QCOMPARE(canvas->property("leftExtent").toDouble(), 270.0);

        QTest::keyClick(&h.window, Qt::Key_Escape);
        h.render();
        QCOMPARE(canvas->property("leftExtent").toDouble(), 320.0);
        h.sendMouse(QEvent::MouseButtonRelease, secondStart + QPoint(-50, 0), Qt::LeftButton, Qt::NoButton);
        h.render();
        QCOMPARE(h.store.requestedLeft(), 320.0);
    }

    // A new title for a registered panel reaches its tab without a layout change.
    void renamedPanelUpdatesItsTab() {
        DockHarness h;
        QVERIFY2(h.rootObject != nullptr, qPrintable(h.error));
        QQuickItem *tab = named(h.root(), QStringLiteral("dockTab_revisions"));
        QVERIFY(tab);
        const auto hasText = [](QQuickItem *item, const QString &text) {
            QList<QQuickItem *> pending{item};
            while (!pending.isEmpty()) {
                QQuickItem *next = pending.takeLast();
                if (next->property("text").toString() == text) { return true; }
                pending.append(next->childItems());
            }
            return false;
        };
        QVERIFY(hasText(tab, QStringLiteral("Revisions")));
        const int revision = h.store.layoutRevision();
        h.store.registerPanel(QStringLiteral("revisions"), QStringLiteral("History"), QStringLiteral("history"), QStringLiteral("left"));
        h.render();
        QVERIFY(h.store.layoutRevision() > revision);
        QVERIFY(hasText(tab, QStringLiteral("History")));
    }

    // A group pair drag keeps the total weight, so the groups must follow the
    // weights themselves, not only their sum.
    void groupPairResizeFollowsTheDrag() {
        DockHarness h;
        QVERIFY2(h.rootObject != nullptr, qPrintable(h.error));
        QVERIFY(h.store.splitPanelZone(QStringLiteral("revisions"), QStringLiteral("left"), QStringLiteral("left-main"), QStringLiteral("bottom")));
        h.render();
        QQuickItem *hierarchyPanel = named(h.root(), QStringLiteral("panel_hierarchy"));
        QQuickItem *revisionsPanel = named(h.root(), QStringLiteral("panel_revisions"));
        QQuickItem *handle = named(h.root(), QStringLiteral("dockResizeGroups_left_0"));
        QVERIFY(hierarchyPanel && revisionsPanel && handle);
        QVERIFY(hierarchyPanel->isVisible() && revisionsPanel->isVisible());
        const double hierarchyHeight = hierarchyPanel->height();
        const double revisionsHeight = revisionsPanel->height();
        const QPoint start = handle->mapToScene(QPointF(handle->width() / 2.0, handle->height() / 2.0)).toPoint();
        h.sendMouse(QEvent::MouseButtonPress, start, Qt::LeftButton, Qt::LeftButton);
        h.sendMouse(QEvent::MouseMove, start + QPoint(0, 30), Qt::NoButton, Qt::LeftButton);
        h.render();
        QVERIFY2(std::abs(hierarchyPanel->height() - hierarchyHeight - 30) < 0.001,
            qPrintable(QString("hierarchy %1 -> %2").arg(hierarchyHeight).arg(hierarchyPanel->height())));
        QVERIFY(std::abs(revisionsPanel->height() - revisionsHeight + 30) < 0.001);
        h.sendMouse(QEvent::MouseButtonRelease, start + QPoint(0, 30), Qt::LeftButton, Qt::NoButton);
        h.render();
    }

    // Dragging a panel tab over sibling StablePanelHost panels must show both the
    // drop-zone overlay and floating drag preview above the panels, track the pointer,
    // and hide cleanly on Escape cancel or drop.
    void panelDragShowsPreviewAboveSiblingPanelsAndHidesOnCancelOrDrop() {
        DockHarness h;
        QVERIFY2(h.rootObject != nullptr, qPrintable(h.error));

        QQuickItem *hierarchyTab = named(h.root(), QStringLiteral("dockTab_hierarchy"));
        QQuickItem *hierarchyPanel = named(h.root(), QStringLiteral("panel_hierarchy"));
        QQuickItem *inspectorPanel = named(h.root(), QStringLiteral("panel_inspector"));
        QQuickItem *dropOverlay = named(h.window.contentItem(), QStringLiteral("dockDropOverlay"));
        QQuickItem *dragPreview = named(h.window.contentItem(), QStringLiteral("dockDragPreview"));
        QVERIFY(hierarchyTab && hierarchyPanel && inspectorPanel && dropOverlay && dragPreview);

        // Give the inspector panel a solid dark fill so framebuffer checks prove
        // the drag overlay paints on top of sibling StablePanelHost panels.
        inspectorPanel->setProperty("color", QColor(QStringLiteral("#101113")));
        h.render();

        QVERIFY(!dropOverlay->isVisible());
        QVERIFY(!dragPreview->isVisible());

        const QPoint tabStart = hierarchyTab->mapToScene(
            QPointF(hierarchyTab->width() / 2.0, hierarchyTab->height() / 2.0)).toPoint();
        const QPoint inspectorTop = inspectorPanel->mapToScene(
            QPointF(inspectorPanel->width() / 2.0, inspectorPanel->height() * 0.15)).toPoint();
        const QPoint inspectorBottom = inspectorPanel->mapToScene(
            QPointF(inspectorPanel->width() / 2.0, inspectorPanel->height() * 0.85)).toPoint();

        h.sendMouse(QEvent::MouseButtonPress, tabStart, Qt::LeftButton, Qt::LeftButton);
        h.sendMouse(QEvent::MouseMove, inspectorTop, Qt::NoButton, Qt::LeftButton);
        h.render();

        QVERIFY(dropOverlay->isVisible());
        QVERIFY(dragPreview->isVisible());
        QVERIFY(dropOverlay->width() > 0.0 && dropOverlay->height() > 0.0);
        QVERIFY(dragPreview->width() > 0.0 && dragPreview->height() > 0.0);

        const QPointF previewAtTop = dragPreview->mapToScene(QPointF(0.0, 0.0));
        const double topOverlayY = dropOverlay->mapToScene(QPointF(0.0, 0.0)).y();
        const double topOverlayHeight = dropOverlay->height();
        QVERIFY(topOverlayHeight < inspectorPanel->height() * 0.6);

        // Check rendered pixels along the top edge of the drop overlay inside the
        // inspector panel to confirm the accent border paints above the opaque panel.
        const QPointF overlaySceneOrigin = dropOverlay->mapToScene(QPointF(0.0, 0.0));
        const int sampleX = qRound(overlaySceneOrigin.x() + dropOverlay->width() / 2.0);
        const int sampleY = qRound(overlaySceneOrigin.y() + 1.0);
        const QColor borderPixel = h.image.pixelColor(sampleX, sampleY);
        QVERIFY2(borderPixel.blue() > borderPixel.red() + 40,
            qPrintable(QStringLiteral("Expected accent border pixel above inspector panel at (%1,%2), got %3")
                .arg(sampleX).arg(sampleY).arg(borderPixel.name())));

        // Move to the inspector tab strip: preview stays visible and drop overlay
        // covers the full inspector body.
        QQuickItem *inspectorTab = named(h.root(), QStringLiteral("dockTab_inspector"));
        QVERIFY(inspectorTab);
        const QPoint inspectorTabCenter = inspectorTab->mapToScene(
            QPointF(inspectorTab->width() / 2.0, inspectorTab->height() / 2.0)).toPoint();
        h.sendMouse(QEvent::MouseMove, inspectorTabCenter, Qt::NoButton, Qt::LeftButton);
        h.render();
        QVERIFY(dropOverlay->isVisible());
        QVERIFY(dragPreview->isVisible());
        QCOMPARE(dropOverlay->height(), inspectorPanel->height());

        // Move to the bottom split zone of the inspector panel: preview tracks pointer
        // and drop overlay moves to the lower half.
        h.sendMouse(QEvent::MouseMove, inspectorBottom, Qt::NoButton, Qt::LeftButton);
        h.render();

        QVERIFY(dropOverlay->isVisible());
        QVERIFY(dragPreview->isVisible());
        const QPointF previewAtBottom = dragPreview->mapToScene(QPointF(0.0, 0.0));
        const double bottomOverlayY = dropOverlay->mapToScene(QPointF(0.0, 0.0)).y();
        QVERIFY(previewAtBottom.y() > previewAtTop.y() + 50.0);
        QVERIFY(bottomOverlayY > topOverlayY + topOverlayHeight * 0.5);

        // Escape cancels drag, hides both previews, and leaves layout unchanged.
        QTest::keyClick(&h.window, Qt::Key_Escape);
        h.render();
        QVERIFY(!dropOverlay->isVisible());
        QVERIFY(!dragPreview->isVisible());
        h.sendMouse(QEvent::MouseButtonRelease, inspectorBottom, Qt::LeftButton, Qt::NoButton);
        h.render();
        QCOMPARE(h.store.regionOfGroup(h.store.groupIdOfPanel(QStringLiteral("hierarchy"))),
                 QStringLiteral("left"));

        // Drag again and drop onto inspector's bottom zone: previews hide and panel moves.
        h.sendMouse(QEvent::MouseButtonPress, tabStart, Qt::LeftButton, Qt::LeftButton);
        h.sendMouse(QEvent::MouseMove, inspectorBottom, Qt::NoButton, Qt::LeftButton);
        h.render();
        QVERIFY(dropOverlay->isVisible());
        QVERIFY(dragPreview->isVisible());

        h.sendMouse(QEvent::MouseButtonRelease, inspectorBottom, Qt::LeftButton, Qt::NoButton);
        h.render();
        QVERIFY(!dropOverlay->isVisible());
        QVERIFY(!dragPreview->isVisible());
        QCOMPARE(h.store.regionOfGroup(h.store.groupIdOfPanel(QStringLiteral("hierarchy"))),
                 QStringLiteral("right"));
        QCOMPARE(named(h.root(), QStringLiteral("panel_hierarchy")), hierarchyPanel);
    }
};

QTEST_MAIN(TestDockUi)

#include "tst_dock_ui.moc"
