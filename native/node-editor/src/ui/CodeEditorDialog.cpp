#include "EditorWindow.h"
#include "properties/PropertyFields.h"
#include <QApplication>
#include <QDialog>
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

// UI thread only. Bridges QML's saveRequested(QString) signal to C++ without
// exposing an EditorWindow slot. Owned by its QDialog parent.
class CodeDialogBridge final : public QObject {
    Q_OBJECT
public:
    explicit CodeDialogBridge(QObject *parent) : QObject(parent) {}
    bool handled = false;
    std::function<void(const QString &)> onSave;
public slots:
    void save(const QString &code) {
        if (onSave) { onSave(code); }
    }
};

struct CodePropertyInfo {
    bool found = false;
    bool writable = false;
    QString committed;
    QString label;
};

CodePropertyInfo resolveCodeProperty(const node_editor::WorkflowDocument &document,
                                     const QHash<QString, node_editor::schema::NodeMetadata> &metadataByType,
                                     const QString &nodeId,
                                     const QString &propName,
                                     bool windowReadOnly) {
    CodePropertyInfo info;
    const auto node = document.typedNode(nodeId);
    if (!node) { return info; }
    const auto metaIt = metadataByType.constFind(node->type);
    const auto rows = node_editor::propertyFields(
        *node, metaIt != metadataByType.cend() ? *metaIt : node_editor::schema::NodeMetadata{},
        document.typedGraph().edges);
    for (const auto &entry : rows) {
        const auto row = entry.toMap();
        if (row.value(QStringLiteral("name")).toString() != propName) { continue; }
        info.found = true;
        const bool connected = row.value(QStringLiteral("connected")).toBool();
        const bool appendStatic = row.value(QStringLiteral("appendStatic")).toBool();
        info.writable = !windowReadOnly && row.value(QStringLiteral("editable")).toBool() && (!connected || appendStatic);
        const QVariant raw = row.value(QStringLiteral("hasValue")).toBool()
            ? row.value(QStringLiteral("value"))
            : row.value(QStringLiteral("hasDefault")).toBool()
                ? row.value(QStringLiteral("defaultValue"))
                : QVariant{};
        info.committed = raw.typeId() == QMetaType::QString ? raw.toString() : QString{};
        info.label = row.value(QStringLiteral("label")).toString();
        return info;
    }
    return info;
}

QString formatDialogTitle(const QString &rawPropLabel, const QString &nodeTitle) {
    QString propLabel = rawPropLabel.trimmed();
    if (propLabel.isEmpty()) {
        propLabel = QStringLiteral("Code");
    } else if (propLabel.at(0).isLower()) {
        propLabel[0] = propLabel.at(0).toUpper();
    }
    const QString trimmedNode = nodeTitle.trimmed();
    if (!trimmedNode.isEmpty() && trimmedNode.compare(propLabel, Qt::CaseInsensitive) != 0) {
        return QStringLiteral("%1 — %2").arg(propLabel, trimmedNode);
    }
    return propLabel;
}

QString resolveNodeTitle(const WorkflowGraphModel &model,
                         const node_editor::schema::GraphNode &node,
                         const QHash<QString, node_editor::schema::NodeMetadata> &metadataByType,
                         const QString &nodeId) {
    for (const auto graphId : model.allNodeIds()) {
        if (model.resourceId(graphId) == nodeId) {
            const auto caption = model.nodeData(graphId, QtNodes::NodeRole::Caption).toString().trimmed();
            if (!caption.isEmpty()) { return caption; }
            break;
        }
    }
    if (const auto metaIt = metadataByType.constFind(node.type); metaIt != metadataByType.cend()) {
        return metaIt->title;
    }
    return {};
}

} // namespace

void EditorWindow::showCodeEditorDialog(const QString &nodeId,
                                        const QString &name,
                                        const QString &draft,
                                        const QString &nodeType,
                                        const QString &title,
                                        bool writable) {
    if (!tabOwner_) {
        activeEditor_->showCodeEditorDialog(nodeId, name, draft, nodeType, title, writable);
        return;
    }
    if (!engine_) { return; }
    const QString targetNodeId = nodeId.isEmpty() ? selected_ : nodeId;
    const QString propName = name.isEmpty() ? QStringLiteral("code") : name;
    const auto node = document_.typedNode(targetNodeId);
    if (targetNodeId.isEmpty() || !node) { return; }

    if (codeEditorDialog_) {
        codeEditorDialog_->reject();
    }

    const auto propInfo = resolveCodeProperty(document_, metadataByType_, targetNodeId, propName, readOnly());
    const bool effectiveWritable = writable && (propInfo.found ? propInfo.writable : !readOnly());
    const QString committed = propInfo.found ? propInfo.committed : QString{};
    const QString resolvedNodeType = !node->type.isEmpty() ? node->type : nodeType;
    const QString nodeTitle = resolveNodeTitle(model_, *node, metadataByType_, targetNodeId);
    const QString propLabel = !title.isEmpty() ? title : (!propInfo.label.isEmpty() ? propInfo.label : propName);
    const QString headerTitle = formatDialogTitle(propLabel, nodeTitle);

    auto *dialog = new QDialog(this); // NOLINT(cppcoreguidelines-owning-memory): parented to EditorWindow
    codeEditorDialog_ = dialog;
    dialog->setObjectName(QStringLiteral("code-editor-dialog-host"));
    dialog->setWindowTitle(headerTitle);
    dialog->setAttribute(Qt::WA_DeleteOnClose);
    dialog->setModal(true);
    dialog->setMinimumSize(520, 380);

    auto *quick = new QQuickWidget(engine_, dialog); // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
    quick->setObjectName(QStringLiteral("code-editor-dialog-view"));
    quick->setResizeMode(QQuickWidget::SizeRootObjectToView);
    quick->setInitialProperties({
        {QStringLiteral("value"), draft},
        {QStringLiteral("originalValue"), committed},
        {QStringLiteral("writable"), effectiveWritable},
        {QStringLiteral("nodeType"), resolvedNodeType},
        {QStringLiteral("title"), headerTitle},
    });
    quick->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/CodeEditorDialog.qml")));
    if (!quick->rootObject()) {
        dialog->deleteLater();
        return;
    }

    auto *layout = new QVBoxLayout(dialog); // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
    layout->setContentsMargins(0, 0, 0, 0);
    layout->addWidget(quick);

    const QSize preferred = size().isValid() && width() >= 640 && height() >= 480
        ? QSize(std::clamp(int(std::round(width() * 0.8)), 720, 1200),
                std::clamp(int(std::round(height() * 0.8)), 520, 860))
        : QSize(860, 640);
    QSize bounded = preferred;
    if (const auto *scr = screen()) {
        const QSize avail = scr->availableGeometry().size();
        if (avail.isValid() && avail.width() >= 520 && avail.height() >= 380) {
            bounded = preferred.boundedTo(QSize(int(avail.width() * 0.9), int(avail.height() * 0.9)));
        }
    }
    dialog->resize(bounded);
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
    const quint64 creds = credentialsEpoch_;
    const bool requestedWritable = writable;
    const QPointer<QDialog> guardedDialog(dialog);
    const QPointer<QQuickItem> guardedRoot(quick->rootObject());
    auto *bridge = new CodeDialogBridge(dialog); // NOLINT(cppcoreguidelines-owning-memory): parented to dialog
    const QPointer<CodeDialogBridge> guardedBridge(bridge);

    connect(this, &EditorWindow::documentEpochChanged, dialog, &QDialog::reject);
    connect(this, &EditorWindow::credentialsEpochChanged, dialog, &QDialog::reject);

    const auto syncScope = [this, guardedDialog, guardedRoot, guardedBridge, targetNodeId, propName, epoch, creds, requestedWritable] {
        if (!guardedBridge || guardedBridge->handled || !guardedDialog || !guardedRoot) { return; }
        if (documentEpoch_ != epoch || credentialsEpoch_ != creds || !document_.typedNode(targetNodeId)) {
            guardedBridge->handled = true;
            guardedDialog->reject();
            return;
        }
        const auto currentInfo = resolveCodeProperty(document_, metadataByType_, targetNodeId, propName, readOnly());
        const bool nowWritable = requestedWritable && (currentInfo.found ? currentInfo.writable : !readOnly());
        guardedRoot->setProperty("writable", nowWritable);
    };
    connect(&document_, &node_editor::WorkflowDocument::changed, dialog, syncScope);
    connect(&model_, &WorkflowGraphModel::projectionChanged, dialog, syncScope);
    connect(this, &EditorWindow::panelChanged, dialog, syncScope);

    connect(quick->rootObject(), SIGNAL(cancelRequested()), dialog, SLOT(reject()));
    bridge->onSave = [this, guardedDialog, guardedBridge, targetNodeId, propName, epoch, creds, requestedWritable](const QString &code) {
        if (!guardedBridge || guardedBridge->handled) { return; }
        guardedBridge->handled = true;
        const auto currentInfo = resolveCodeProperty(document_, metadataByType_, targetNodeId, propName, readOnly());
        const bool canCommit = requestedWritable
            && documentEpoch_ == epoch
            && credentialsEpoch_ == creds
            && document_.typedNode(targetNodeId) != nullptr
            && (currentInfo.found ? currentInfo.writable : !readOnly());
        if (!canCommit) {
            if (guardedDialog) { guardedDialog->reject(); }
            return;
        }
        commitFinishedEdit(targetNodeId, propName, code);
        if (guardedDialog) { guardedDialog->accept(); }
    };
    connect(quick->rootObject(), SIGNAL(saveRequested(QString)), guardedBridge.data(), SLOT(save(QString)));

    dialog->show();
    quick->setFocus(Qt::PopupFocusReason);
    QMetaObject::invokeMethod(quick->rootObject(), "activate");
}

} // namespace nodetool

#include "CodeEditorDialog.moc"
