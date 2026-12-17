#include "ExampleGallery.h"
#include "host/EditorHost.h"
#include "host/RowJson.h"

#include <algorithm>
#include <array>

#include <QFile>
#include <QJsonDocument> // json-boundary: REST and bundled example JSON I/O
#include <QJsonObject>   // json-boundary: REST and bundled example JSON I/O
#include <QPointer>
#include <QRegularExpression>
#include <QUrlQuery>

namespace nodetool::node_editor {
namespace {
constexpr std::array<const char *, 2> ServerGroups{"workflows", "comfy"};
// The reason a call failed, for the panel.
QString reason(const nodetool::Error &error) {
    return error.code == nodetool::Errc::Offline ? QObject::tr("the server did not answer") : QObject::tr("the server refused it");
}

QString groupLabel(const QString &group) {
    if (group == QLatin1String("workflows")) { return QObject::tr("Workflows"); }
    if (group == QLatin1String("comfy")) { return QObject::tr("ComfyUI"); }
    return QObject::tr("Built in");
}

QString plural(qsizetype count, const QString &noun) {
    return QStringLiteral("%1 %2%3").arg(count).arg(noun, count == 1 ? QString() : QStringLiteral("s"));
}
}  // namespace

ExampleGallery::ExampleGallery(QObject *parent) : QObject(parent) {}
ExampleGallery::~ExampleGallery() = default;

void ExampleGallery::setHost(const std::shared_ptr<EditorHost> &host) {
    if (!host) { setRest({}); return; }
    if (!host->isLocal()) { setRest(restCall(host)); return; }
    if (!hasDaemon(host)) { setRest({}); return; }
    std::weak_ptr<EditorHost> weak = host;
    setRest([weak](const QByteArray &method, const QString &path, const QByteArray &body) -> nodetool::Op<QByteArray> {
        auto live = weak.lock();
        if (!live) {
            return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
        }
        if (method == "GET" && path == QLatin1String("/api/workflows/examples")) {
            // Bundled examples are already loaded locally via setBundled(); daemon v2 does not serve server examples.
            nodetool::Completion<QByteArray> done;
            auto op = done.operation();
            done.complete(QByteArrayLiteral("{\"workflows\":[]}"));
            return op;
        }
        if (method == "POST" && path.startsWith(QLatin1String("/api/workflows"))) {
            const QUrl url(path);
            const QUrlQuery query(url);
            QJsonObject input = QJsonDocument::fromJson(body).object(); // json-boundary: example copy payload merge
            const QString pkg = query.queryItemValue(QStringLiteral("from_example_package"), QUrl::FullyDecoded);
            const QString name = query.queryItemValue(QStringLiteral("from_example_name"), QUrl::FullyDecoded);
            if (!pkg.isEmpty()) { input.insert(QStringLiteral("from_example_package"), pkg); }
            if (!name.isEmpty()) { input.insert(QStringLiteral("from_example_name"), name); }
            return daemonCallBytes(live, QStringLiteral("workflows.create"), {},
                                   QJsonDocument(input).toJson(QJsonDocument::Compact)); // json-boundary: daemon RPC body
        }
        return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Unsupported, "unsupported local example call", {}});
    });
}

void ExampleGallery::setRest(RestCall rest) {
    ++epoch_;
    tasks_.clear();
    rest_ = std::move(rest);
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
    if (!rest_) { return; }
    const auto epoch = epoch_;
    const auto serial = ++listSerial_;
    loading_ = true;
    error_.clear();
    emit listChanged();
    emit changed();
    tasks_.add(rest_("GET", QStringLiteral("/api/workflows/examples"), {}).then(receiver_, [self = QPointer(this), epoch, serial](nodetool::Result<QByteArray> reply) {
        if (!self || epoch != self->epoch_ || serial != self->listSerial_) { return; }
        self->loading_ = false;
        const auto document = reply ? QJsonDocument::fromJson(reply.value()) : QJsonDocument(); // json-boundary: REST response decode
        if (!reply || !document.object()["workflows"].isArray()) {
            self->error_ = tr("Could not load the examples: %1").arg(reply ? tr("invalid reply") : reason(reply.error()));
            emit self->listChanged();
            emit self->changed();
            return;
        }
        self->setServerExamples(document.object()["workflows"].toArray());
    }));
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
    if (!rest_) { return; }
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
    QUrlQuery query;
    query.addQueryItem(QStringLiteral("from_example_package"), row.packageName);
    query.addQueryItem(QStringLiteral("from_example_name"), row.seed);
    const auto path = QStringLiteral("/api/workflows?") + query.toString(QUrl::FullyEncoded);
    const auto epoch = epoch_;
    tasks_.add(rest_("POST", path, QJsonDocument(body).toJson(QJsonDocument::Compact)) // json-boundary: REST POST request body
                   .then(receiver_, [self = QPointer(this), epoch, name = row.name](nodetool::Result<QByteArray> reply) {
                       if (!self || epoch != self->epoch_) { return; }
                       self->openingKey_.clear();
                       emit self->changed();
                       const auto id = reply ? QJsonDocument::fromJson(reply.value()).object()["id"].toString() : QString(); // json-boundary: REST response decode
                       if (id.isEmpty()) {
                           emit self->copyFailed(tr("Could not add a copy of “%1”: %2").arg(name, reply ? tr("invalid reply") : reason(reply.error())));
                           return;
                       }
                       emit self->workflowCopied(id, name);
                   }));
}

}  // namespace nodetool::node_editor
