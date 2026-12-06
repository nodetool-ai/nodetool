#include "host/EditorHost.h"
#include "ui/CanvasOverlay.h"
#include "EditorWindow.h"
#include "ui/CanvasSurface.h"
#include <QGuiApplication>
#include <QtQml/QQmlExtensionPlugin>
#include <QQmlContext>
#include <QQmlEngine>
#include <QQuickItem>
#include <QUuid>
#include <QSettings>

Q_IMPORT_QML_PLUGIN(NodeTool_ChatPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_ModelPickerPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_NodeEditorPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_FilesPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_ProjectFolderPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_WorkersPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_RunTracePlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_StoryboardPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_ScriptPlugin)

namespace nodetool {
nt::chat::ChatSession *EditorWindow::chatSession() {
    return activeEditor() == this ? &chat_ : activeEditor()->chatSession();
}

void EditorWindow::initializeChat() {
    QSettings settings;
    chatOffset_ = settings.value("canvas-chat-dock/position", QPoint()).toPoint();
    chatSize_ = settings.value("canvas-chat-dock/size", QSize(420, 2000)).toSize();
    chatVisible_ = !settings.value("canvas-chat-dock/collapsed", true).toBool();
    // The session owns its settings handle: reasoning level, permission modes and media settings.
    chat_.usePreferences(std::make_unique<QSettings>());
    chatOverlay_ = canvasOverlay("EditorChat", {{"session", QVariant::fromValue(&chat_)},
                                                {"frame", QVariant::fromValue(&chatWindow_)}}, 70);
    chatOverlay_->setObjectName("editor-chat-overlay");
    connect(&chatWindow_, &node_editor::ChatWindow::beginGeometryRequested, this, &EditorWindow::beginChatGeometry);
    connect(&chatWindow_, &node_editor::ChatWindow::changeGeometryRequested, this, &EditorWindow::changeChatGeometry);
    connect(&chatWindow_, &node_editor::ChatWindow::resetPositionRequested, this, &EditorWindow::resetChatPosition);
    chatOverlay_->hide();
    connect(chatOverlay_->rootObject(), SIGNAL(closeRequested()), this, SLOT(toggleChat()));
    connect(chatOverlay_->rootObject(), SIGNAL(reportRequested(QString,QString)), this, SLOT(reportError(QString,QString)));
    initializeChatTools();
    connect(this, &EditorWindow::panelChanged, this, &EditorWindow::syncChatContext);
    connect(this, &EditorWindow::tabsChanged, this, &EditorWindow::syncChatContext);
    // A load or a first save gives the document its id with no panel change.
    connect(&document_, &node_editor::WorkflowDocument::changed, this, &EditorWindow::syncChatContext);
    connect(&session_, &node_editor::WorkflowSession::serverChanged, this,
            [this] {
        chat_.disconnectFromServer();
        chatOrigin_ = session_.serverUrl();
        chatToken_ = session_.token();
        chatConnected_ = false;
        ensureChatConnected();
    });
    // The host names the account the chat connects to.
    connect(&session_, &node_editor::WorkflowSession::hostChanged, this,
            [this](const std::shared_ptr<node_editor::EditorHost> &host) {
        if (!host || !host->session() || (host->baseUrl() == chatOrigin_ && host->token() == chatToken_)) { return; }
        chat_.disconnectFromServer();
        chatOrigin_ = host->baseUrl();
        chatToken_ = host->token();
        chatConnected_ = false;
        ensureChatConnected();
    });
    syncChatContext();
}

// Chat holds its own socket, so a tab connects it only once its panel opens.
void EditorWindow::ensureChatConnected() {
    if (!chatVisible_ || chatConnected_ || chatOrigin_.isEmpty()) {
        return;
    }
    chatConnected_ = true;
    chat_.connectToServer(chatOrigin_, chatToken_);
}

void EditorWindow::syncChatContext() {
    const auto &workflowId = document_.workflowId();
    const auto &workflowName = document_.workflowName();
    chat_.setWorkflow(workflowId);
    const QVariantMap ref{{QStringLiteral("type"), QStringLiteral("workflow")},
                          {QStringLiteral("id"), workflowId},
                          {QStringLiteral("title"), workflowName}};
    QVariantList open;
    const auto owner = tabOwner_ ? tabOwner_ : this;
    for (const auto tab : owner->tabs_) {
        open.append(QVariantMap{{QStringLiteral("type"), QStringLiteral("workflow")},
                                {QStringLiteral("id"), tab->document_.workflowId()},
                                {QStringLiteral("title"), tab->document_.workflowName()}});
    }
    const auto ids = selectedIds();
    const QVariant selection = ids.isEmpty()
        ? QVariant::fromValue(nullptr)
        : QVariant(QVariantMap{{QStringLiteral("node_ids"), QVariant(ids)}});
    QVariantMap ui{{QStringLiteral("source"), QStringLiteral("workflow_canvas")},
                   {QStringLiteral("focused"), ref},
                   {QStringLiteral("open"), open},
                   {QStringLiteral("selection"), selection}};
    // Panel changes arrive in a later pass than askRunAgent. The run it attached
    // stays in the context while that run is still selected.
    const auto run = chat_.property("hostContext").toMap()["ui_context"].toMap()["run"].toMap();
    if (!run.isEmpty() && (run["run_id"].toString() == runOutput_.selectedRunId()
        || run["run_id"].toString() == runTrace_.selectedRunId())) {
        ui.insert(QStringLiteral("run"), run);
    }
    chat_.setProperty("hostContext", QVariantMap{{QStringLiteral("workflow_id"), workflowId},
                                                 {QStringLiteral("ui_context"), ui}});
}

void EditorWindow::toggleChat() {
    if (activeEditor() != this) {
        activeEditor()->toggleChat();
        return;
    }
    chatVisible_ = !chatVisible_;
    QSettings().setValue("canvas-chat-dock/collapsed", !chatVisible_);
    layoutOverlays();
    schedulePanelChanged();
}

void EditorWindow::newChatConversation() {
    if (activeEditor() != this) {
        activeEditor()->newChatConversation();
        return;
    }
    if (!chatVisible_) {
        toggleChat();
    }
    // The header's New conversation button needs a connection too.
    if (chat_.connectionStatus() == QStringLiteral("connected")) {
        chat_.createThread();
    }
}

void EditorWindow::focusChatComposer() {
    if (activeEditor() != this) {
        activeEditor()->focusChatComposer();
        return;
    }
    // ChatView.tsx handleFocusComposer never takes a keystroke from a field.
    const auto *focused = QGuiApplication::focusObject();
    if (focused && (focused->inherits("QQuickTextEdit") || focused->inherits("QQuickTextInput")
                    || focused->inherits("QLineEdit") || focused->inherits("QTextEdit") || focused->inherits("QPlainTextEdit"))) {
        return;
    }
    if (!chatVisible_) {
        toggleChat();
    }
    if (!chatOverlay_ || !chatOverlay_->rootObject()) {
        return;
    }
    auto *input = chatOverlay_->rootObject()->findChild<QQuickItem *>(QStringLiteral("chatInput"));
    if (!input) {
        return;
    }
    chatOverlay_->setFocus(Qt::ShortcutFocusReason);
    input->forceActiveFocus(Qt::ShortcutFocusReason);
}

void EditorWindow::askAgent(const QString &message) {
    if (activeEditor() != this) {
        activeEditor()->askAgent(message);
        return;
    }
    chatVisible_ = true;
    QSettings().setValue("canvas-chat-dock/collapsed", false);
    schedulePanelChanged();
    ensureChatConnected();
    if (chat_.selectedThreadId().isEmpty()) {
        chat_.createThread(message);
    } else {
        chat_.setDraft(message);
    }
    layoutOverlays();
}
void EditorWindow::askRunAgent(const QString &runId, const QString &spanId) {
    if (activeEditor() != this) {
        activeEditor()->askRunAgent(runId, spanId);
        return;
    }
    chatVisible_ = true;
    QSettings().setValue("canvas-chat-dock/collapsed", false);
    schedulePanelChanged();
    ensureChatConnected();
    syncChatContext();
    auto context = chat_.property("hostContext").toMap();
    auto ui = context["ui_context"].toMap();
    QVariantMap reference{{"run_id", runId}};
    if (!spanId.isEmpty()) { reference["span_id"] = spanId; }
    ui["run"] = reference;
    context["ui_context"] = ui;
    chat_.setProperty("hostContext", context);
    chat_.createThread(spanId.isEmpty() ? "Help me diagnose the selected run." : "Help me diagnose the selected span.");
    layoutOverlays();
}
void EditorWindow::layoutChat(const QSize &available) {
    if (!chatGeometryActive_) {
        QSettings settings;
        chatOffset_ = settings.value("canvas-chat-dock/position", chatOffset_).toPoint();
        chatSize_ = settings.value("canvas-chat-dock/size", chatSize_).toSize();
        // Until the user opens or closes it, the chat window starts open unless the
        // window is narrower than 1200 px (web stores/CanvasChatDockStore.ts).
        chatVisible_ = settings.contains("canvas-chat-dock/collapsed")
            ? !settings.value("canvas-chat-dock/collapsed").toBool()
            : window()->width() >= 1200;
    }
    const int width = std::min(std::clamp(chatSize_.width(), 320, 960), std::max(0, available.width() - 32));
    const int height = std::min(std::clamp(chatSize_.height(), 280, 2000), std::max(0, available.height() - 32));
    const int anchorX = available.width() - width - 16;
    const int x = std::clamp(anchorX + chatOffset_.x(), 8, std::max(8, available.width() - width - 8));
    const int y = std::clamp(16 + chatOffset_.y(), 8, std::max(8, available.height() - height - 8));
    chatOffset_ = QPoint(x - anchorX, y - 16);
    chatOverlay_->setGeometry(x, y, width, height);
    ensureChatConnected();
    if (!chatGeometryActive_ && isVisible()) {
        QSettings().setValue("canvas-chat-dock/position", chatOffset_);
    }
}
void EditorWindow::resetChatPosition() {
    QSettings().setValue("canvas-chat-dock/position", QPoint());
    layoutOverlays();
}
void EditorWindow::beginChatGeometry() {
    chatGeometryActive_ = true;
    chatGesture_ = chatOverlay_->geometry();
}
void EditorWindow::changeChatGeometry(int dx, int dy, int edges, bool finished) {
    auto rect = chatGesture_;
    if (edges == 0) {
        rect.translate(dx, dy);
    } else {
        if (edges & 1) {
            rect.setLeft(rect.right() - std::clamp(chatGesture_.width() - dx, 320, 960) + 1);
        }
        if (edges & 2) {
            rect.setHeight(std::clamp(chatGesture_.height() + dy, 280, 2000));
        }
        chatSize_ = rect.size();
    }
    chatOffset_ = QPoint(rect.x() - (canvas_->viewportWidget().width() - rect.width() - 16), rect.y() - 16);
    layoutOverlays();
    if (finished) {
        chatGeometryActive_ = false;
        QSettings settings;
        settings.setValue("canvas-chat-dock/position", chatOffset_);
        settings.setValue("canvas-chat-dock/size", chatSize_);
    }
}

}
