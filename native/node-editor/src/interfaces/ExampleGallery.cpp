#include "ExampleGallery.h"

#include <algorithm>
#include <array>

#include <QFile>
#include <QJsonDocument> // json-boundary: HTTP and bundled example JSON I/O
#include <QJsonObject>   // json-boundary: HTTP and bundled example JSON I/O
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QRegularExpression>
#include <QUrlQuery>
#include "nodetool/account/qt/ServerToken.h"

namespace nodetool::node_editor {
namespace {
constexpr std::array<const char *, 2> ServerGroups{"workflows", "comfy"};
// The cap WorkflowBrowser applies to a server answer.
constexpr qint64 MaxResponseBytes = 32 * 1024 * 1024;

QString groupLabel(const QString &group) {
    if (group == QLatin1String("workflows")) { return QObject::tr("Workflows"); }
    if (group == QLatin1String("comfy")) { return QObject::tr("ComfyUI"); }
    return QObject::tr("Built in");
}

QString plural(qsizetype count, const QString &noun) {
    return QStringLiteral("%1 %2%3").arg(count).arg(noun, count == 1 ? QString() : QStringLiteral("s"));
}
}  // namespace

ExampleGallery::ExampleGallery(QObject *parent) : QObject(parent), network_(this) {}
ExampleGallery::~ExampleGallery() {
    // Replies are children of the manager. Disconnecting first keeps an abort
    // from calling back into a half-destroyed gallery.
    for (auto *reply : network_.findChildren<QNetworkReply *>()) {
        reply->disconnect(this);
        reply->abort();
    }
}

void ExampleGallery::configure(const QUrl &origin, const QString &token, const QString &userId) {
    ++epoch_;
    for (auto *reply : network_.findChildren<QNetworkReply *>()) { reply->abort(); }
    origin_ = origin;
    token_ = token;
    user_ = userId;
    server_.clear();
    error_.clear();
    openingKey_.clear();
    loading_ = false;
    emit listChanged();
    emit changed();
}

void ExampleGallery::setBundled(const QVariantList &examples) {
    bundled_.clear();
    for (const auto &value : examples) {
        const auto example = value.toMap();
        const auto resource = example.value("resource").toString();
        if (resource.isEmpty()) { continue; }
        Row row{.key = QStringLiteral("builtin:") + resource,
                .group = QStringLiteral("builtin"),
                .name = example.value("name").toString(),
                .description = example.value("description").toString(),
                .resource = resource,
                .tags = example.value("tags").toStringList()};
        row.secondary = row.description.isEmpty() ? tr("Runs on this computer") : row.description;
        bundled_.append(row);
    }
    std::ranges::sort(bundled_, [](const Row &a, const Row &b) { return a.name.localeAwareCompare(b.name) < 0; });
    emit listChanged();
    emit changed();
}

void ExampleGallery::setServerExamples(const QJsonArray &workflows) { // json-boundary: decode server examples list
    server_.clear();
    for (const auto &value : workflows) {
        const auto workflow = schema::WorkflowResponse::fromJson(value.toObject());
        if (workflow.id.isEmpty()) { continue; }
        QStringList tags;
        if (workflow.tags().has_value() && workflow.tags()->value.has_value()) {
            for (const auto &tag : *workflow.tags()->value) { tags.append(tag); }
        }
        std::optional<schema::Graph> parsedGraph;
        if (workflow.graph.has_value() && workflow.graph->value.has_value()) {
            parsedGraph = workflow.graph->value->get();
        }
        Row row{.key = QStringLiteral("server:") + workflow.id,
                .name = workflow.name,
                .description = workflow.descriptionOr(),
                .thumbnail = workflow.thumbnail_urlOr(),
                .tags = std::move(tags),
                .graph = std::move(parsedGraph)};
        // isComfyExample in web/src/components/examples/useExampleGroups.ts.
        row.group = row.tags.contains(QStringLiteral("comfy")) ? QStringLiteral("comfy") : QStringLiteral("workflows");
        const auto nodeCount = row.graph ? static_cast<qsizetype>(row.graph->nodes.size()) : qsizetype{0};
        row.secondary = row.description.isEmpty()
                            ? plural(nodeCount, QStringLiteral("node"))
                            : row.description;
        // examplePackageName and exampleSeedRef in web/src/utils/exampleWorkflow.ts.
        row.packageName = workflow.package_name().has_value() ? *workflow.package_name() : QStringLiteral("nodetool-base");
        row.seed = workflow.id.endsWith(QStringLiteral(".json"), Qt::CaseInsensitive) ? workflow.id.chopped(5) : row.name;
        server_.append(std::move(row));
    }
    emit listChanged();
    emit changed();
}

bool ExampleGallery::matchesSearch(const QString &text, const QString &query) {
    static const QStringList endings{"ing", "ify", "ed", "es", "e", "s"};
    if (query.isEmpty()) { return true; }
    const auto haystack = text.toLower();
    static const QRegularExpression whitespace(QStringLiteral("\\s+"));
    const auto words = query.toLower().split(whitespace, Qt::SkipEmptyParts);
    for (auto word : words) {
        for (const auto &ending : endings) {
            if (word.endsWith(ending) && word.size() - ending.size() >= 4) {
                word.chop(ending.size());
                break;
            }
        }
        if (!haystack.contains(word)) { return false; }
    }
    return true;
}

bool ExampleGallery::shown(const Row &row) const {
    if (filter_ != QLatin1String("all") && filter_ != row.group) { return false; }
    return matchesSearch(row.name + QLatin1Char(' ') + row.secondary, search_.trimmed());
}

QVariantMap ExampleGallery::rowMap(const Row &row) const {
    return {{"key", row.key},
            {"group", row.group},
            {"name", row.name},
            {"secondary", row.secondary},
            {"description", row.description},
            {"thumbnail", row.thumbnail},
            {"tags", row.tags}};
}

QVariantList ExampleGallery::rows() const {
    QVariantList result;
    for (const char *group : ServerGroups) {
        for (const auto &row : server_) {
            if (row.group == QLatin1String(group) && shown(row)) { result.append(rowMap(row)); }
        }
    }
    for (const auto &row : bundled_) {
        if (shown(row)) { result.append(rowMap(row)); }
    }
    return result;
}

QVariantList ExampleGallery::groups() const {
    QVariantList result;
    const auto add = [&](const QString &group, const QList<Row> &source, bool fromServer) {
        int count = 0;
        for (const auto &row : source) {
            if (row.group == group && shown(row)) { ++count; }
        }
        result.append(QVariantMap{{"key", group},
                                  {"label", groupLabel(group)},
                                  {"count", count},
                                  {"loading", fromServer && loading_},
                                  {"error", fromServer ? error_ : QString()}});
    };
    for (const char *group : ServerGroups) { add(QString::fromLatin1(group), server_, true); }
    add(QStringLiteral("builtin"), bundled_, false);
    return result;
}

void ExampleGallery::setFilter(const QString &filter) {
    if (filter_ == filter) { return; }
    filter_ = filter;
    emit listChanged();
    emit changed();
}

void ExampleGallery::setSearch(const QString &search) {
    if (search_ == search) { return; }
    search_ = search;
    emit listChanged();
    emit changed();
}

void ExampleGallery::refresh() {
    if (origin_.isEmpty()) { return; }
    const auto epoch = epoch_;
    const auto serial = ++listSerial_;
    loading_ = true;
    error_.clear();
    emit listChanged();
    emit changed();
    QNetworkRequest request(origin_.resolved(QUrl(QStringLiteral("/api/workflows/examples"))));
    request.setTransferTimeout(30000);
    // As the other server clients: a redirect never carries the token elsewhere.
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    nodetool::account::qt::attachServerToken(request, origin_, token_);
    request.setRawHeader("x-user-id", user_.toUtf8());
    auto *reply = network_.get(request);
    connect(reply, &QNetworkReply::readyRead, this, [reply] {
        if (reply->bytesAvailable() > MaxResponseBytes) { reply->abort(); }
    });
    connect(reply, &QNetworkReply::finished, this, [this, reply, epoch, serial] {
        reply->deleteLater();
        if (epoch != epoch_ || serial != listSerial_) { return; }
        loading_ = false;
        const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        const auto document = QJsonDocument::fromJson(reply->readAll()); // json-boundary: HTTP response decode
        if (reply->error() != QNetworkReply::NoError || status < 200 || status >= 300 ||
            !document.object()["workflows"].isArray()) {
            error_ = tr("Could not load the examples (HTTP %1)").arg(status);
            emit listChanged();
            emit changed();
            return;
        }
        setServerExamples(document.object()["workflows"].toArray());
    });
}

std::optional<schema::Graph> ExampleGallery::typedGraph(const QString &key) const {
    for (const auto &row : server_) {
        if (row.key == key) { return row.graph; }
    }
    for (const auto &row : bundled_) {
        if (row.key != key) { continue; }
        QFile file(row.resource);
        if (!file.open(QIODevice::ReadOnly)) { return std::nullopt; }
        const auto doc = QJsonDocument::fromJson(file.readAll()).object(); // json-boundary: bundled example file decode
        if (!doc.value(QLatin1String("graph")).isObject()) { return std::nullopt; }
        return schema::Graph::fromJson(doc.value(QLatin1String("graph")).toObject());
    }
    return std::nullopt;
}

QJsonObject ExampleGallery::graph(const QString &key) const { // json-boundary: drag-drop graph snapshot export
    const auto g = typedGraph(key);
    return g ? g->toJson() : QJsonObject{}; // json-boundary: drag-drop graph snapshot export
}

void ExampleGallery::open(const QString &key) {
    if (!openingKey_.isEmpty()) { return; }
    for (const auto &row : bundled_) {
        if (row.key == key) {
            emit bundledRequested(row.resource);
            return;
        }
    }
    for (const auto &row : server_) {
        if (row.key == key) {
            copy(row);
            return;
        }
    }
}

void ExampleGallery::copy(const Row &row) {
    if (origin_.isEmpty()) { return; }
    openingKey_ = row.key;
    emit changed();
    // handleExampleClick in web/src/hooks/useWorkflowActions.ts. The server
    // fills the empty graph from the example.
    auto tags = row.tags;
    if (!tags.contains(QStringLiteral("example"))) { tags.append(QStringLiteral("example")); }
    const QJsonObject body{{"name", row.name}, // json-boundary: HTTP POST request body
                           {"description", row.description},
                           {"package_name", row.packageName},
                           {"tags", QJsonArray::fromStringList(tags)}, // json-boundary: HTTP POST request body
                           {"access", "private"},
                           {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}}; // json-boundary: HTTP POST request body
    auto url = origin_.resolved(QUrl(QStringLiteral("/api/workflows")));
    QUrlQuery query;
    query.addQueryItem(QStringLiteral("from_example_package"), row.packageName);
    query.addQueryItem(QStringLiteral("from_example_name"), row.seed);
    url.setQuery(query);
    QNetworkRequest request(url);
    request.setTransferTimeout(30000);
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    nodetool::account::qt::attachServerToken(request, origin_, token_);
    request.setRawHeader("x-user-id", user_.toUtf8());
    auto *reply = network_.post(request, QJsonDocument(body).toJson(QJsonDocument::Compact)); // json-boundary: HTTP POST request body
    const auto epoch = epoch_;
    connect(reply, &QNetworkReply::finished, this, [this, reply, epoch, name = row.name] {
        reply->deleteLater();
        if (epoch != epoch_) { return; }
        openingKey_.clear();
        emit changed();
        const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        const auto id = QJsonDocument::fromJson(reply->readAll()).object()["id"].toString(); // json-boundary: HTTP response decode
        if (reply->error() != QNetworkReply::NoError || status < 200 || status >= 300 || id.isEmpty()) {
            emit copyFailed(tr("Could not add a copy of “%1” (HTTP %2)").arg(name).arg(status));
            return;
        }
        emit workflowCopied(id, name);
    });
}

}  // namespace nodetool::node_editor
