#include "ComfyWorkflowLoader.h"
#include "document/ChildSources.h"
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument> // json-boundary: REST Comfy resolve endpoint
#include <QPointer>

namespace nodetool::node_editor {
ComfyWorkflowLoader::ComfyWorkflowLoader(QObject *parent) : QObject(parent) {
    debounce_.setSingleShot(true);
    debounce_.setInterval(300);
    connect(&debounce_, &QTimer::timeout, this, [this] { resolve({{"workflow", text_}}); });
}

ComfyWorkflowLoader::~ComfyWorkflowLoader() = default;

void ComfyWorkflowLoader::setRest(RestCall rest) {
    ++epoch_;
    request_ = {};
    rest_ = std::move(rest);
    if (busy_) {
        busy_ = false;
        emit changed();
    }
}

QVariantList ComfyWorkflowLoader::parameters() const {
    QVariantList rows;
    if (!resolved_.has_value()) { return rows; }
    for (const auto &param : resolved_->availableParams) {
        rows.append(QVariantMap{{"handle", param.handle},
                                {"label", QStringLiteral("%1 (%2)").arg(param.label, param.type)}});
    }
    return rows;
}

void ComfyWorkflowLoader::setText(const QString &text) {
    text_ = text;
    request_ = {};
    busy_ = false;
    if (text.trimmed().isEmpty()) {
        debounce_.stop();
        resolved_.reset();
        schema_ = {};
        summary_.clear();
        error_.clear();
        emit changed();
        return;
    }
    debounce_.start();
}

void ComfyWorkflowLoader::loadFile(const QUrl &file) {
    const auto path = file.isLocalFile() ? file.toLocalFile() : file.toString();
    QFile source(path);
    if (!source.open(QIODevice::ReadOnly)) {
        fail(tr("Failed to load file"));
        return;
    }
    const auto bytes = source.readAll();
    if (QFileInfo(path).suffix().compare(QStringLiteral("png"), Qt::CaseInsensitive) == 0) {
        text_.clear();
        debounce_.stop();
        emit textLoaded({});
        resolve({{"png_base64", QString::fromLatin1(bytes.toBase64())}});
        return;
    }
    const auto text = QString::fromUtf8(bytes);
    emit textLoaded(text);
    setText(text);
}

void ComfyWorkflowLoader::apply(const QStringList &exposedHandles) {
    if (resolved_.has_value()) { emit applied(schema_, exposedHandles); }
}

void ComfyWorkflowLoader::fail(const QString &message) {
    resolved_.reset();
    schema_ = {};
    summary_.clear();
    error_ = message;
    emit changed();
}

void ComfyWorkflowLoader::resolve(const QJsonObject &source) { // json-boundary: REST Comfy resolve endpoint
    request_ = {};
    busy_ = false;
    if (!rest_) {
        fail(tr("Connect to a server to load a ComfyUI workflow."));
        return;
    }
    request_ = rest_("POST", QStringLiteral("/api/comfy/resolve-workflow"), QJsonDocument(source).toJson(QJsonDocument::Compact)) // json-boundary: REST Comfy resolve endpoint
                   .then(receiver_, [self = QPointer(this), epoch = ++epoch_](nodetool::Result<QByteArray> reply) {
                       if (!self || epoch != self->epoch_) { return; }
                       self->onResolved(std::move(reply));
                   });
    busy_ = true;
    emit changed();
}

void ComfyWorkflowLoader::onResolved(nodetool::Result<QByteArray> reply) {
        busy_ = false;
        if (!reply && reply.error().code == nodetool::Errc::Cancelled) {
            emit changed();
            return;
        }
        // EditorRpc carries an error reply's body as the message.
        const auto bytes = reply ? reply.value() : QByteArray::fromStdString(reply.error().message);
        const auto body = QJsonDocument::fromJson(bytes).object(); // json-boundary: REST Comfy resolve endpoint
        if (!reply || !body["prompt"].isObject()) {
            // resolveComfyWorkflow reads the server's detail, then the text.
            auto message = body["detail"].toString();
            if (message.isEmpty()) { message = QString::fromUtf8(bytes).trimmed(); }
            fail(message.isEmpty() ? tr("Failed to parse") : message);
            return;
        }
        schema_ = body;
        resolved_ = ComfyResolvedSchema::fromJson(body);
        summary_ = comfySchemaSummary(*resolved_);
        error_.clear();
        emit changed();
}
} // namespace nodetool::node_editor
