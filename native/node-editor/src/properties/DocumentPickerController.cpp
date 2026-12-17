#include "DocumentPickerController.h"
#include <QDesktopServices>
#include <QJsonArray> // json-boundary: document rows
#include <QJsonObject> // json-boundary: document rows
#include <optional>
#include <utility>
#include "../host/EditorHost.h"
#include "../host/RowJson.h"

namespace nodetool::node_editor {
namespace {
std::optional<nodetool::rows::Kind> rowKind(const QString& kind) {
    if (kind == "sketch") { return nodetool::rows::Kind::ImageDocument; }
    if (kind == "timeline") { return nodetool::rows::Kind::Timeline; }
    if (kind == "script") { return nodetool::rows::Kind::Script; }
    if (kind == "storyboard") { return nodetool::rows::Kind::Storyboard; }
    return std::nullopt;
}
}
DocumentPickerController::DocumentPickerController(QObject* parent) : QObject(parent) {}
void DocumentPickerController::cancel(const QString& key) {
    epochs_.remove(key);
    tasks_.remove(key);
    pending_.remove(key);
}
void DocumentPickerController::setHost(const std::shared_ptr<EditorHost>& host) {
    setRows(host ? host->rows() : nullptr, host ? host->baseUrl() : QUrl{});
}
void DocumentPickerController::setRows(std::shared_ptr<nodetool::rows::Rows> rows, const QUrl& base) {
    // In-flight requests end. Queued ones stay, so the cleared() handlers can still cancel them.
    epochs_.clear();
    tasks_.clear();
    rows_ = std::move(rows);
    rowsBase_ = base;
    emit cleared();
    if (!rows_) { return; }
    hostComing_ = false;
    const auto pending = std::exchange(pending_, {});
    for (auto item = pending.cbegin(); item != pending.cend(); ++item) { request(item.key(), item.value()); }
}
void DocumentPickerController::accept(const QString& key, const QJsonArray& rows) { // json-boundary: document rows
    for (const auto& row : rows) {
        if (row.toObject().value("id").toString().isEmpty()) {
            emit failed(key, tr("Server returned an invalid document reference."));
            return;
        }
    }
    emit listed(key, rows.toVariantList());
}
void DocumentPickerController::expectHost(bool coming) {
    hostComing_ = coming;
    if (!coming) { failWaiting(tr("Connect to a server to choose a document.")); }
}
void DocumentPickerController::failWaiting(const QString& message) {
    hostComing_ = false;
    const auto pending = std::exchange(pending_, {});
    for (auto it = pending.cbegin(); it != pending.cend(); ++it) { emit failed(it.key(), message); }
}
void DocumentPickerController::load(const QString& key, const QString& kind) {
    request(key, kind);
}
void DocumentPickerController::request(const QString& key, const QString& kind) {
    cancel(key);
    const auto parsedKind = rowKind(kind);
    if (key.isEmpty() || !parsedKind) {
        emit failed(key, tr("Choose a supported document."));
        return;
    }
    // A load asked for before the host arrives runs when setRows delivers one.
    if (!rows_) {
        if (hostComing_) { pending_.insert(key, kind); } else { emit failed(key, tr("Connect to a server to choose a document.")); }
        return;
    }
    const auto epoch = ++nextEpoch_;
    epochs_.insert(key, epoch);
    auto task = std::make_shared<nodetool::Task>();
    tasks_.insert(key, task);
    *task = rows_->list(*parsedKind, "{}").then(receiver_, [self = QPointer(this), key, epoch](nodetool::Result<nodetool::Bytes> body) {
        if (!self || self->epochs_.value(key) != epoch) { return; }
        self->epochs_.remove(key);
        self->tasks_.remove(key);
        auto rows = body ? rowjson::items(body.value(), "items") : nodetool::Result<QJsonArray>(body.error());
        if (!rows) {
            emit self->failed(key, tr("Could not load document (%1). Retry after checking the server.").arg(QString::fromStdString(rows.error().message)));
            return;
        }
        self->accept(key, rows.value());
    });
}
QUrl DocumentPickerController::targetUrl(const QString& kind, const QString& id) const {
    const auto& base = rowsBase_;
    if (!rows_ || base.isEmpty() || !rowKind(kind) || id.isEmpty()) { return {}; }
    const QString prefix = kind == "script" || kind == "storyboard" ? "/studio/" : "/";
    return base.resolved(QUrl(prefix + kind + "/" + QString::fromLatin1(QUrl::toPercentEncoding(id))));
}
bool DocumentPickerController::open(const QString& kind, const QString& id) {
    const auto url = targetUrl(kind, id);
    return !url.isEmpty() && QDesktopServices::openUrl(url);
}
}
