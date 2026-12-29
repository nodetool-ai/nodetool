#include "EditorModelCatalogController.h"

#include "../host/EditorHost.h"
#include "../host/EditorHostContext.h"

#include <QJsonArray>    // json-boundary: tRPC response codec
#include <QJsonDocument> // json-boundary: tRPC response codec
#include <QJsonObject>   // json-boundary: tRPC wire values
#include <QQmlEngine>
#include <QTimer>

#include <algorithm>
#include <string>
#include <utility>

namespace nodetool::node_editor {
namespace {

namespace app = nodetool::app;

QString errorMessageOf(const nodetool::Error &error) {
    QString message = QString::fromStdString(error.message);
    if (error.code == nodetool::Errc::SidecarFailed && !error.subject.empty()) {
        const QString log = QString::fromStdString(error.subject);
        if (!message.contains(log)) { message += QStringLiteral(" See %1.").arg(log); }
    }
    return message;
}

QJsonArray toJsonStrings(const std::vector<std::string> &values) { // json-boundary: tRPC response codec
    QJsonArray out;
    for (const auto &value : values) { out.append(QString::fromStdString(value)); }
    return out;
}

QJsonValue toJsonValue(const std::vector<app::ProviderInfo> &providers) { // json-boundary: tRPC response codec
    QJsonArray out;
    for (const auto &provider : providers) {
        QJsonObject entry{{"provider", QString::fromStdString(provider.id)},
                          {"capabilities", toJsonStrings(provider.capabilities)}};
        if (!provider.displayName.empty()) { entry.insert("display_name", QString::fromStdString(provider.displayName)); }
        if (!provider.access.empty()) { entry.insert("access", QString::fromStdString(provider.access)); }
        out.append(entry);
    }
    return out;
}

QJsonValue toJsonValue(const std::vector<app::ProviderSetup> &catalog) { // json-boundary: tRPC response codec
    QJsonArray out;
    for (const auto &setup : catalog) {
        out.append(QJsonObject{{"provider", QString::fromStdString(setup.id)},
                               {"name", QString::fromStdString(setup.name)},
                               {"configured", setup.configured},
                               {"keys", toJsonStrings(setup.keys)}});
    }
    return out;
}

QJsonValue toJsonValue(const std::vector<std::string> &keys) { return toJsonStrings(keys); }

QJsonValue toJsonValue(const std::vector<app::ModelInfo> &models) { // json-boundary: tRPC response codec
    QJsonArray out;
    for (const auto &model : models) {
        QJsonObject entry = model.entry;
        const auto fill = [&entry](const char *key, const std::string &value) {
            if (!value.empty() && !entry.contains(QLatin1StringView(key))) {
                entry.insert(QLatin1StringView(key), QString::fromStdString(value));
            }
        };
        fill("id", model.id);
        fill("provider", model.provider);
        fill("name", model.name);
        fill("type", model.type);
        if (model.execution && !entry.contains(QLatin1StringView("execution"))) {
            entry.insert("execution", QJsonObject{{"state", QString::fromStdString(model.execution->state)},
                                                  {"kind", QString::fromStdString(model.execution->kind)},
                                                  {"label", QString::fromStdString(model.execution->label)}});
        }
        out.append(entry);
    }
    return out;
}

QJsonValue toJsonValue(const std::string &json) { // json-boundary: tRPC response codec
    const auto doc = QJsonDocument::fromJson(QByteArray::fromStdString(json));
    if (doc.isArray()) { return doc.array(); }
    return doc.object();
}

template <class T>
void trackTask(std::vector<nodetool::Task> &tasks, const std::shared_ptr<nodetool::qt::Receiver> &receiver,
               nodetool::Op<T> op, const nt::modelpicker::Catalog::Completion &done) {
    std::erase_if(tasks, [](const nodetool::Task &task) { return !task.pending(); });
    tasks.push_back(std::move(op).then(receiver, [done](nodetool::Result<T> result) {
        if (!result) {
            done({}, errorMessageOf(result.error()));
            return;
        }
        done(toJsonValue(result.value()), {});
    }));
}

} // namespace

EditorModelCatalogController::EditorModelCatalogController(QObject *parent)
    : nt::modelpicker::Catalog(parent), m_receiver(nodetool::qt::Receiver::create(this)) {
    const QPointer<EditorModelCatalogController> guard(this);
    setQuery([guard](const QString &procedure, QJsonObject input, Completion done) { // json-boundary: tRPC wire values
        if (guard) { guard->runQuery(procedure, input, done); }
    });
    QTimer::singleShot(0, this, [guard] {
        if (!guard) { return; }
        guard->attachEngineContext();
        guard->reload();
    });
}

EditorModelCatalogController::~EditorModelCatalogController() {
    m_tasks.clear();
}

void EditorModelCatalogController::setHost(const std::shared_ptr<EditorHost> &host) {
    m_explicitHost = host;
    m_explicitServices.reset();
    reload();
}

void EditorModelCatalogController::setServices(std::shared_ptr<const app::Services> services) {
    m_explicitServices = std::move(services);
    m_explicitHost.reset();
    reload();
}

void EditorModelCatalogController::attachEngineContext() {
    if (m_engineContext) { return; }
    auto *ctx = EditorHostContext::forEngine(qmlEngine(this));
    if (!ctx) { return; }
    m_engineContext = ctx;
    connect(ctx, &EditorHostContext::hostChanged, this, [this] {
        if (!m_explicitServices && m_explicitHost.expired()) { reload(); }
    });
}

std::shared_ptr<const app::Services> EditorModelCatalogController::resolveServices() const {
    if (m_explicitServices) { return m_explicitServices; }
    if (const auto host = m_explicitHost.lock()) { return host->app().services(); }
    if (m_engineContext) {
        if (const auto host = m_engineContext->host()) { return host->app().services(); }
    }
    if (auto *ctx = EditorHostContext::forEngine(qmlEngine(this))) {
        if (const auto host = ctx->host()) { return host->app().services(); }
    }
    return nullptr;
}

void EditorModelCatalogController::reload() {
    attachEngineContext();
    m_tasks.clear();
    const auto services = resolveServices();
    if (!services || !services->providers()) {
        setIdentity({});
        setUnavailable(tr("Connect to a server or local daemon to load models."));
        return;
    }
    setIdentity(QString::fromStdString(services->accountKey()));
    if (!m_mayStart && !services->providers()->ready()) {
        return;
    }
    Catalog::reload();
}

void EditorModelCatalogController::prepareOpen() {
    m_mayStart = true;
    Catalog::prepareOpen();
    if (!loaded() && !loading()) { reload(); }
}

void EditorModelCatalogController::runQuery(const QString &procedure, const QJsonObject &input, const Completion &done) { // json-boundary: tRPC wire values
    const auto services = resolveServices();
    const auto providers = services ? services->providers() : nullptr;
    if (!providers) {
        done({}, tr("Connect to a server or local daemon to load models."));
        return;
    }
    const std::string proc = procedure.toStdString();
    if (!providers->supports(proc)) {
        if (proc == "models.recommended" || proc == "models.huggingfaceByType" ||
            proc == "models.transformersJsByType" || proc == "models.ollama") {
            done(QJsonArray{}, {});
            return;
        }
        if (proc == "models.huggingfaceCacheStatus") {
            done(QJsonObject{}, {});
            return;
        }
        done({}, tr("This model query (%1) is not available in local mode.").arg(procedure));
        return;
    }
    if (proc == "models.providers") {
        trackTask(m_tasks, m_receiver, providers->listProviders(), done);
        return;
    }
    if (proc == "settings.providerCatalog") {
        trackTask(m_tasks, m_receiver, providers->providerCatalog(), done);
        return;
    }
    if (proc == "models.rankedKeys") {
        trackTask(m_tasks, m_receiver, providers->rankedModelKeys(), done);
        return;
    }
    if (const auto kind = app::modelKindOf(proc)) {
        app::ModelQuery query;
        query.kind = *kind;
        query.provider = input.value(QLatin1String("provider")).toString().toStdString();
        query.modelType = input.value(QLatin1String("model_type")).toString().toStdString();
        query.scope = input.value(QLatin1String("scope")).toString().toStdString();
        trackTask(m_tasks, m_receiver, providers->listModels(std::move(query)), done);
        return;
    }
    const std::string encoded = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: tRPC request codec
    trackTask(m_tasks, m_receiver, providers->call(proc, encoded, false), done);
}

} // namespace nodetool::node_editor
