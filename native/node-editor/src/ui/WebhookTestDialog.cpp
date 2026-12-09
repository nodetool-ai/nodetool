#include "EditorWindow.h"
#include <QApplication>
#include <QDialog>
#include <QJsonObject>
#include <QJsonValue>
#include <QPointer>
#include <QQuickItem>
#include <QQuickWidget>
#include <QScreen>
#include <QVBoxLayout>
#include <algorithm>
#include <functional>

namespace nodetool {
namespace {

// UI thread only. Bridges QML's fireRequested(QVariant, QVariant) signal to C++
// without exposing an EditorWindow slot. Owned by its QDialog parent.
class WebhookTestBridge final : public QObject {
    Q_OBJECT
public:
    explicit WebhookTestBridge(QObject *parent) : QObject(parent) {}
    bool handled = false;
    std::function<void(const QVariant &, const QVariant &)> onFire;
public slots:
    void fire(const QVariant &payload, const QVariant &draft) {
        if (onFire) { onFire(payload, draft); }
    }
};

QString webhookNodeTitle(const WorkflowGraphModel &model, const QString &nodeId) {
    for (const auto graphId : model.allNodeIds()) {
        if (model.resourceId(graphId) == nodeId) {
            const auto caption = model.nodeData(graphId, QtNodes::NodeRole::Caption).toString().trimmed();
            if (!caption.isEmpty()) { return caption; }
            break;
        }
    }
    return QStringLiteral("Webhook Trigger");
}

} // namespace

void EditorWindow::fireTriggerWithPayload(const QString &nodeId, const QJsonObject &payload) { // json-boundary: trigger_event payload
    if (readOnly()) {
        message_ = readOnlyReason();
        schedulePanelChanged();
        return;
    }
    QPointer<EditorWindow> self(this);
    session_.checkpointBeforeRun([self, nodeId, payload](bool documentUnchanged) {
        if (!self || !documentUnchanged) { return; }
        const auto id = self->session_.fireTriggerNode(self->document_.snapshot(), nodeId, payload);
        if (!id.isEmpty()) { self->run_ = id; }
    });
}

void EditorWindow::showWebhookTestDialog(const QString &nodeId) {
    if (!tabOwner_) {
        activeEditor_->showWebhookTestDialog(nodeId);
        return;
    }
    if (!engine_ || readOnly()) { return; }
    const auto node = document_.typedNode(nodeId);
    if (!node) { return; }

    if (webhookTestDialog_) {
        webhookTestDialog_->reject();
    }

    const QString title = webhookNodeTitle(model_, nodeId);
    const QVariantMap saved = webhookTestDrafts_.value(nodeId);

    auto *dialog = new QDialog(this); // NOLINT(cppcoreguidelines-owning-memory): parented to EditorWindow
    webhookTestDialog_ = dialog;
    dialog->setObjectName(QStringLiteral("webhook-test-dialog-host"));
    dialog->setWindowTitle(tr("Test webhook — %1").arg(title));
    dialog->setAttribute(Qt::WA_DeleteOnClose);
    dialog->setModal(true);
    dialog->setMinimumSize(460, 400);

    auto *quick = new QQuickWidget(engine_, dialog); // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
    quick->setObjectName(QStringLiteral("webhook-test-dialog-view"));
    quick->setResizeMode(QQuickWidget::SizeRootObjectToView);
    quick->setInitialProperties({
        {QStringLiteral("nodeTitle"), title},
        {QStringLiteral("initialMethod"), saved.value(QStringLiteral("method"), QStringLiteral("POST")).toString()},
        {QStringLiteral("initialPath"), saved.value(QStringLiteral("path"), QStringLiteral("/webhook")).toString()},
        {QStringLiteral("initialBody"), saved.value(QStringLiteral("body"), QStringLiteral("{}")).toString()},
        {QStringLiteral("initialHeaders"), saved.value(QStringLiteral("headers"), QStringLiteral("{}")).toString()},
        {QStringLiteral("initialQuery"), saved.value(QStringLiteral("query"), QStringLiteral("{}")).toString()},
    });
    quick->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/WebhookTestDialog.qml")));
    if (!quick->rootObject()) {
        dialog->deleteLater();
        return;
    }

    auto *layout = new QVBoxLayout(dialog); // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
    layout->setContentsMargins(0, 0, 0, 0);
    layout->addWidget(quick);

    dialog->resize(560, 500);
    if (isVisible() && width() > 0 && height() > 0) {
        const QPoint center = mapToGlobal(rect().center());
        QPoint origin = center - QPoint(dialog->width() / 2, dialog->height() / 2);
        if (const auto *scr = screen()) {
            const QRect area = scr->availableGeometry();
            origin.setX(std::clamp(origin.x(), area.left(), std::max(area.left(), area.right() - dialog->width())));
            origin.setY(std::clamp(origin.y(), area.top(), std::max(area.top(), area.bottom() - dialog->height())));
        }
        dialog->move(origin);
    }

    const QPointer<QWidget> trigger(QApplication::focusWidget());
    const QPointer<EditorWindow> self(this);
    connect(dialog, &QDialog::finished, dialog, [trigger, self] {
        if (trigger && trigger->isVisible() && trigger->isEnabled()) {
            trigger->setFocus(Qt::OtherFocusReason);
        } else if (self) {
            self->focusCanvas();
        }
    });

    const quint64 epoch = documentEpoch_;
    const QPointer<QDialog> guardedDialog(dialog);
    auto *bridge = new WebhookTestBridge(dialog); // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
    const QPointer<WebhookTestBridge> guardedBridge(bridge);

    connect(this, &EditorWindow::documentEpochChanged, dialog, &QDialog::reject);
    connect(quick->rootObject(), SIGNAL(cancelRequested()), dialog, SLOT(reject()));

    bridge->onFire = [this, guardedDialog, guardedBridge, nodeId, epoch](const QVariant &payload, const QVariant &draft) {
        if (!guardedBridge || guardedBridge->handled) { return; }
        guardedBridge->handled = true;
        if (documentEpoch_ != epoch || !document_.typedNode(nodeId)) {
            if (guardedDialog) { guardedDialog->reject(); }
            return;
        }
        webhookTestDrafts_.insert(nodeId, draft.toMap());
        const auto payloadObj = QJsonValue::fromVariant(payload).toObject(); // json-boundary: trigger_event payload
        if (guardedDialog) { guardedDialog->accept(); }
        fireTriggerWithPayload(nodeId, payloadObj);
    };
    connect(quick->rootObject(), SIGNAL(fireRequested(QVariant, QVariant)), guardedBridge.data(), SLOT(fire(QVariant, QVariant)));

    dialog->show();
    quick->setFocus(Qt::PopupFocusReason);
    QMetaObject::invokeMethod(quick->rootObject(), "activate");
}

} // namespace nodetool

#include "WebhookTestDialog.moc"
