// LiveTransportPanel.qml on its own: fixture LiveSessionState, no EditorWindow,
// graph runner, or QtNodes. Verifies transport buttons (Play/Pause/Reset/Close),
// compiler live-node status, batch-pending indicator, and error display against
// NodeTool.UiPrimitives (realtime design 14.2, WP20).
#include "interfaces/LiveSessionState.h"

#include <QGuiApplication>
#include <QQuickItem>
#include <QQuickView>
#include <QSignalSpy>
#include <QtQml/QQmlExtensionPlugin>
#include <QtTest>

Q_IMPORT_QML_PLUGIN(NodeTool_NodeEditorPlugin)

using nodetool::node_editor::LiveSessionState;

namespace {

QQuickItem *named(QQuickItem *root, const QString &name) {
    if (!root) {
        return nullptr;
    }
    if (root->objectName() == name) {
        return root;
    }
    for (auto *child : root->childItems()) {
        if (auto *found = named(child, name)) {
            return found;
        }
    }
    return nullptr;
}

void click(QQuickView &view, QQuickItem *item) {
    QVERIFY(item);
    QTRY_VERIFY(item->isVisible() && item->width() > 0 && item->height() > 0);
    QTest::mouseClick(&view, Qt::LeftButton, Qt::NoModifier,
                      item->mapToScene(QPointF(item->width() / 2.0, item->height() / 2.0)).toPoint());
}

void show(QQuickView &view, LiveSessionState &state) {
    view.setInitialProperties({{QStringLiteral("live"), QVariant::fromValue(&state)}});
    view.setResizeMode(QQuickView::SizeViewToRootObject);
    view.setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/LiveTransportPanel.qml")));
    QCOMPARE(view.status(), QQuickView::Ready);
    view.show();
    QVERIFY(QTest::qWaitForWindowExposed(&view));
    QVERIFY(view.rootObject());
}

}  // namespace

class LiveTransportPanelComponentTest : public QObject {
    Q_OBJECT
private slots:
    void transportControlsAndLiveNodeStatus() {
        LiveSessionState state;
        QSignalSpy playSpy(&state, &LiveSessionState::playRequested);
        QSignalSpy pauseSpy(&state, &LiveSessionState::pauseRequested);
        QSignalSpy resetSpy(&state, &LiveSessionState::resetRequested);
        QSignalSpy stopSpy(&state, &LiveSessionState::stopRequested);
        QSignalSpy audioSettingsSpy(&state, &LiveSessionState::audioSettingsRequested);

        QQuickView view;
        show(view, state);
        auto *root = view.rootObject();

        auto *playBtn = named(root, QStringLiteral("live-play"));
        auto *pauseBtn = named(root, QStringLiteral("live-pause"));
        auto *resetBtn = named(root, QStringLiteral("live-reset"));
        auto *audioSettingsBtn = named(root, QStringLiteral("live-audio-settings"));
        auto *closeBtn = named(root, QStringLiteral("live-close"));
        auto *liveNodesText = named(root, QStringLiteral("live-nodes-status"));
        auto *stoppedText = named(root, QStringLiteral("live-stopped-status"));
        auto *batchChip = named(root, QStringLiteral("live-batch-pending"));
        auto *errorStatus = named(root, QStringLiteral("live-error-status"));

        QVERIFY(playBtn);
        QVERIFY(pauseBtn);
        QVERIFY(resetBtn);
        QVERIFY(audioSettingsBtn);
        QVERIFY(closeBtn);
        QVERIFY(liveNodesText);
        QVERIFY(stoppedText);
        QVERIFY(batchChip);
        QVERIFY(errorStatus);

        // Negative check: while inactive, transport buttons are disabled and clicks do nothing.
        QVERIFY(!playBtn->isEnabled());
        QVERIFY(!pauseBtn->isEnabled());
        QVERIFY(!resetBtn->isEnabled());
        QVERIFY(!batchChip->isVisible());
        QVERIFY(!errorStatus->isVisible());

        // Audio settings button stays enabled even while inactive and emits its signal.
        QVERIFY(audioSettingsBtn->isEnabled());
        click(view, audioSettingsBtn);
        QCOMPARE(audioSettingsSpy.size(), 1);

        // Active and playing: Pause and Reset enabled, Play disabled.
        state.setSessionState(true, true, QStringLiteral("Playing"));
        state.setCompileReport(
            {QStringLiteral("Tone"), QStringLiteral("Gain"), QStringLiteral("Exposure"), QStringLiteral("Video Out")},
            {QStringLiteral("Delayed Image: Runs in batch")},
            QStringLiteral("Live: Tone, Gain, Exposure, Video Out"),
            QStringLiteral("Delayed Image: Runs in batch"));
        state.setStats(QStringLiteral("1280×720"), QStringLiteral("0:01.5"), 90, 2, 1, 0, 3, 1, true, false);

        QVERIFY(!playBtn->isEnabled());
        QVERIFY(pauseBtn->isEnabled());
        QVERIFY(resetBtn->isEnabled());
        QCOMPARE(liveNodesText->property("text").toString(), QStringLiteral("Live: Tone, Gain, Exposure, Video Out"));
        QVERIFY(stoppedText->isVisible());
        QCOMPARE(stoppedText->property("text").toString(), QStringLiteral("Delayed Image: Runs in batch"));
        QVERIFY(batchChip->isVisible());

        click(view, pauseBtn);
        QCOMPARE(pauseSpy.size(), 1);
        click(view, resetBtn);
        QCOMPARE(resetSpy.size(), 1);

        // Paused: Play enabled, Pause disabled. Batch completed hides chip.
        state.setSessionState(true, false, QStringLiteral("Paused"));
        state.setStats(QStringLiteral("1280×720"), QStringLiteral("0:01.5"), 90, 2, 1, 0, 3, 0, true, false);
        QVERIFY(playBtn->isEnabled());
        QVERIFY(!pauseBtn->isEnabled());
        QVERIFY(!batchChip->isVisible());

        click(view, playBtn);
        QCOMPARE(playSpy.size(), 1);

        // Error state displays error status widget.
        state.setSessionState(true, true, QStringLiteral("Playing"), QStringLiteral("Shader compile failed"));
        QVERIFY(errorStatus->isVisible());
        QCOMPARE(errorStatus->property("message").toString(), QStringLiteral("Shader compile failed"));

        click(view, closeBtn);
        QCOMPARE(stopSpy.size(), 1);
    }
};

QTEST_MAIN(LiveTransportPanelComponentTest)
#include "LiveTransportPanelComponentTest.moc"
