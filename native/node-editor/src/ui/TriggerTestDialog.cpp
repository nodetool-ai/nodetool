#include "EditorWindow.h"
#include <QApplication>
#include <QDialog>
#include <QDir>
#include <QJSValue>
#include <QJsonObject>
#include <QJsonValue>
#include <QPointer>
#include <QQuickItem>
#include <QQuickWidget>
#include <QScreen>
#include <QVBoxLayout>
#include <algorithm>
#include <cmath>
#include <functional>

namespace nodetool {
namespace {

// UI thread only. Bridges QML's fireRequested(QVariant, QVariant) signal to C++
// without exposing an EditorWindow slot. Owned by its QDialog parent.
class TriggerTestBridge final : public QObject {
    Q_OBJECT
public:
    explicit TriggerTestBridge(QObject *parent) : QObject(parent) {}
    bool handled = false;
    std::function<void(const QVariant &, const QVariant &)> onFire;
public slots:
    void fire(const QVariant &payload, const QVariant &draft) {
        if (onFire) { onFire(payload, draft); }
    }
};

QString triggerKindForNodeType(const QString &type) {
    if (type == QLatin1String("nodetool.triggers.WebhookTrigger")) { return QStringLiteral("webhook"); }
    if (type == QLatin1String("lib.mail.EmailTrigger")) { return QStringLiteral("email"); }
    if (type == QLatin1String("nodetool.triggers.FileWatchTrigger")) { return QStringLiteral("file_watch"); }
    return {};
}

QString triggerNodeTitle(const WorkflowGraphModel &model, const QString &nodeId, const QString &kind) {
    for (const auto graphId : model.allNodeIds()) {
        if (model.resourceId(graphId) == nodeId) {
            const auto caption = model.nodeData(graphId, QtNodes::NodeRole::Caption).toString().trimmed();
            if (!caption.isEmpty()) { return caption; }
            break;
        }
    }
    if (kind == QLatin1String("email")) { return QStringLiteral("Email Trigger"); }
    if (kind == QLatin1String("file_watch")) { return QStringLiteral("File Watch Trigger"); }
    return QStringLiteral("Webhook Trigger");
}

QString defaultFileWatchPath(const node_editor::schema::GraphNode &node) {
    const auto raw = node.data.has_value()
        ? node.data->toObject().value(QStringLiteral("path")).toString().trimmed()
        : QString{};
    if (raw.isEmpty() || raw == QLatin1String(".")) { return QStringLiteral("/tmp/sample.txt"); }
    return QDir::cleanPath(raw + QStringLiteral("/sample.txt"));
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

void EditorWindow::showTriggerTestDialog(const QString &nodeId) {
    if (!tabOwner_) {
        activeEditor_->showTriggerTestDialog(nodeId);
        return;
    }
    if (!engine_ || readOnly()) { return; }
    const auto node = document_.typedNode(nodeId);
    if (!node) { return; }
    const QString kind = triggerKindForNodeType(node->type);
    if (kind.isEmpty()) {
        fireTriggerWithPayload(nodeId, {});
        return;
    }

    if (triggerTestDialog_) {
        triggerTestDialog_->reject();
    }

    const QString title = triggerNodeTitle(model_, nodeId, kind);
    const QVariantMap saved = triggerTestDrafts_.value(nodeId);
    const QString defaultFilePath = defaultFileWatchPath(*node);

    auto *dialog = new QDialog(this); // NOLINT(cppcoreguidelines-owning-memory): parented to EditorWindow
    triggerTestDialog_ = dialog;
    dialog->setObjectName(QStringLiteral("trigger-test-dialog-host"));
    dialog->setWindowTitle(tr("Test trigger — %1").arg(title));
    dialog->setAttribute(Qt::WA_DeleteOnClose);
    dialog->setModal(true);

    auto *quick = new QQuickWidget(engine_, dialog); // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
    quick->setObjectName(QStringLiteral("trigger-test-dialog-view"));
    quick->setResizeMode(QQuickWidget::SizeRootObjectToView);
    quick->setInitialProperties({
        {QStringLiteral("triggerKind"), kind},
        {QStringLiteral("nodeTitle"), title},
        {QStringLiteral("initialMethod"), saved.value(QStringLiteral("method"), QStringLiteral("POST")).toString()},
        {QStringLiteral("initialPath"), saved.value(QStringLiteral("path"), QStringLiteral("/webhook")).toString()},
        {QStringLiteral("initialBody"), saved.value(QStringLiteral("body"), QStringLiteral("{}")).toString()},
        {QStringLiteral("initialHeaders"), saved.value(QStringLiteral("headers"), QStringLiteral("{}")).toString()},
        {QStringLiteral("initialQuery"), saved.value(QStringLiteral("query"), QStringLiteral("{}")).toString()},
        {QStringLiteral("initialEmailFrom"), saved.value(QStringLiteral("emailFrom"), QStringLiteral("sender@example.com")).toString()},
        {QStringLiteral("initialEmailSubject"), saved.value(QStringLiteral("emailSubject"), QStringLiteral("Test email")).toString()},
        {QStringLiteral("initialEmailBody"), saved.value(QStringLiteral("emailBody"), QStringLiteral("Hello from test trigger")).toString()},
        {QStringLiteral("initialEmailMessageId"), saved.value(QStringLiteral("emailMessageId"), QString{}).toString()},
        {QStringLiteral("initialFileEvent"), saved.value(QStringLiteral("fileEvent"), QStringLiteral("created")).toString()},
        {QStringLiteral("initialFilePath"), saved.value(QStringLiteral("filePath"), defaultFilePath).toString()},
        {QStringLiteral("initialFileDestPath"), saved.value(QStringLiteral("fileDestPath"), QString{}).toString()},
        {QStringLiteral("initialFileIsDirectory"), saved.value(QStringLiteral("fileIsDirectory"), false).toBool()},
    });
    quick->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/TriggerTestDialog.qml")));
    if (!quick->rootObject()) {
        dialog->deleteLater();
        return;
    }

    auto *layout = new QVBoxLayout(dialog); // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
    layout->setContentsMargins(0, 0, 0, 0);
    layout->addWidget(quick);

    const QSize targetSize = kind == QLatin1String("file_watch")
        ? QSize(500, 340)
        : kind == QLatin1String("email")
            ? QSize(540, 440)
            : QSize(560, 500);
    dialog->setMinimumSize(440, kind == QLatin1String("file_watch") ? 280 : 380);
    dialog->resize(targetSize);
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
    auto *bridge = new TriggerTestBridge(dialog); // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
    const QPointer<TriggerTestBridge> guardedBridge(bridge);

    connect(this, &EditorWindow::documentEpochChanged, dialog, &QDialog::reject);
    connect(quick->rootObject(), SIGNAL(cancelRequested()), dialog, SLOT(reject()));

    bridge->onFire = [this, guardedDialog, guardedBridge, nodeId, epoch](const QVariant &payload, const QVariant &draft) {
        if (!guardedBridge || guardedBridge->handled) { return; }
        guardedBridge->handled = true;
        if (documentEpoch_ != epoch || !document_.typedNode(nodeId)) {
            if (guardedDialog) { guardedDialog->reject(); }
            return;
        }
        const auto unwrap = [](const auto &self, const QVariant &v) -> QVariant {
            const QVariant base = v.metaType() == QMetaType::fromType<QJSValue>() ? v.value<QJSValue>().toVariant() : v;
            if (base.metaType().id() == QMetaType::QVariantMap) {
                QVariantMap out;
                const auto map = base.toMap();
                for (auto it = map.cbegin(); it != map.cend(); ++it) {
                    out.insert(it.key(), self(self, it.value()));
                }
                return out;
            }
            if (base.metaType().id() == QMetaType::QVariantList) {
                QVariantList out;
                const auto list = base.toList();
                out.reserve(list.size());
                for (const auto &entry : list) {
                    out.append(self(self, entry));
                }
                return out;
            }
            return base;
        };
        const auto allFinite = [](const auto &self, const QVariant &v) -> bool {
            if (v.metaType().id() == QMetaType::Double || v.metaType().id() == QMetaType::Float) {
                return std::isfinite(v.toDouble());
            }
            if (v.metaType().id() == QMetaType::QVariantMap) {
                const auto map = v.toMap();
                for (auto it = map.cbegin(); it != map.cend(); ++it) {
                    if (!self(self, it.value())) { return false; }
                }
                return true;
            }
            if (v.metaType().id() == QMetaType::QVariantList) {
                const auto list = v.toList();
                for (const auto &entry : list) {
                    if (!self(self, entry)) { return false; }
                }
                return true;
            }
            return true;
        };
        const QVariant cleanDraft = unwrap(unwrap, draft);
        const QVariant cleanPayload = unwrap(unwrap, payload);
        if (!allFinite(allFinite, cleanPayload)) {
            guardedBridge->handled = false;
            return;
        }
        triggerTestDrafts_.insert(nodeId, cleanDraft.toMap());
        const auto payloadObj = QJsonValue::fromVariant(cleanPayload).toObject(); // json-boundary: trigger_event payload
        if (guardedDialog) { guardedDialog->accept(); }
        fireTriggerWithPayload(nodeId, payloadObj);
    };
    connect(quick->rootObject(), SIGNAL(fireRequested(QVariant, QVariant)), guardedBridge.data(), SLOT(fire(QVariant, QVariant)));

    dialog->show();
    quick->setFocus(Qt::PopupFocusReason);
    QMetaObject::invokeMethod(quick->rootObject(), "activate");
}

} // namespace nodetool

#include "TriggerTestDialog.moc"
