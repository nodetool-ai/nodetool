#pragma once
#include "document/ChildSources.h"
#include <QJsonObject> // json-boundary: opaque ComfyUI prompt/schema payload
#include "host/HostCall.h"
#include <nodetool/qt/receiver.h>
#include <QObject>
#include <QPointer>
#include <QTimer>
#include <QUrl>
#include <QVariantList>
#include <optional>

namespace nodetool::node_editor {
// The Load ComfyUI workflow dialog's state, as ComfyWorkflowLoader.tsx: the
// server parses pasted API-format JSON or a ComfyUI PNG, and the dialog shows
// the summary and the parameters the user can expose before applying.
// The parse is POST /api/comfy/resolve-workflow through an injected REST
// call (EditorRpc, A6 of docs/plans/native-apps/node-editor-migration.md).
// UI thread only. The dialog's QQuickWidget owns it as its Qt child, and the
// request in flight is cancelled when it is destroyed.
class ComfyWorkflowLoader final : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString summary READ summary NOTIFY changed)
    Q_PROPERTY(QVariantList parameters READ parameters NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
    Q_PROPERTY(bool ready READ ready NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
public:
    explicit ComfyWorkflowLoader(QObject *parent = nullptr);
    ~ComfyWorkflowLoader() override;
    // Null: every parse fails with "Connect to a server". A new call drops
    // the parse in flight, so a reply from the old host never lands.
    void setRest(RestCall rest);
    QString summary() const { return summary_; }
    QVariantList parameters() const;
    QString error() const { return error_; }
    bool ready() const { return resolved_.has_value(); }
    bool busy() const { return busy_; }
    QJsonObject schema() const { return schema_; } // json-boundary: opaque ComfyUI schema payload
    const std::optional<ComfyResolvedSchema> &resolvedSchema() const { return resolved_; }
    // Pasted text is sent once typing pauses for 300 ms. A newer edit cancels
    // the request still in flight, and empty text clears the result.
    Q_INVOKABLE void setText(const QString &text);
    // A .png is sent as its embedded prompt. Any other file becomes the text.
    Q_INVOKABLE void loadFile(const QUrl &file);
    Q_INVOKABLE void apply(const QStringList &exposedHandles);
signals:
    void changed();
    void textLoaded(const QString &text);
    void applied(const QJsonObject &schema, const QStringList &exposedHandles); // json-boundary: opaque ComfyUI schema payload
private:
    void resolve(const QJsonObject &source); // json-boundary: REST Comfy resolve request
    void fail(const QString &message);
    void onResolved(nodetool::Result<QByteArray> reply);
    RestCall rest_;
    QTimer debounce_;
    QString text_, summary_, error_;
    bool busy_ = false;
    // Bumped by setRest and each parse. A reply of an older epoch is dropped.
    quint64 epoch_ = 0;
    std::optional<ComfyResolvedSchema> resolved_;
    QJsonObject schema_; // json-boundary: opaque ComfyUI schema payload
    std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
    // The parse in flight. Declared after receiver_, so destroyed first.
    nodetool::Task request_;
};
} // namespace nodetool::node_editor
