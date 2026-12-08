#include "ai/catalog/ModelCatalogController.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"
#include <nodetool/qt/receiver.h>
#include <QJsonArray>
#include <QJsonDocument>
#include <QPointer>
#include <QSettings>
#include <QTimer>

#include <algorithm>
#include <string>
#include <utility>

namespace {

namespace app = nodetool::app;

QString messageOf(const nodetool::Error& error) {
    QString message = QString::fromStdString(error.message);
    if (error.code == nodetool::Errc::SidecarFailed && !error.subject.empty()) {
        const QString log = QString::fromStdString(error.subject);
        if (!message.contains(log)) message += QStringLiteral(" See %1.").arg(log);
    }
    return message;
}

QJsonArray strings(const std::vector<std::string>& values) {
    QJsonArray out;
    for (const auto& value : values) out.append(QString::fromStdString(value));
    return out;
}

QJsonValue toJson(const std::vector<app::ProviderInfo>& providers) {
    QJsonArray out;
    for (const auto& provider : providers) {
        QJsonObject entry{{"provider", QString::fromStdString(provider.id)}, {"capabilities", strings(provider.capabilities)}};
        if (!provider.displayName.empty()) entry.insert("display_name", QString::fromStdString(provider.displayName));
        if (!provider.access.empty()) entry.insert("access", QString::fromStdString(provider.access));
        out.append(entry);
    }
    return out;
}

QJsonValue toJson(const std::vector<app::ProviderSetup>& catalog) {
    QJsonArray out;
    for (const auto& setup : catalog) {
        out.append(QJsonObject{{"provider", QString::fromStdString(setup.id)}, {"name", QString::fromStdString(setup.name)},
                               {"configured", setup.configured}, {"keys", strings(setup.keys)}});
    }
    return out;
}

QJsonValue toJson(const std::vector<std::string>& keys) { return strings(keys); }

// The entry as the server sent it, with the typed fields that a fake gives alone.
QJsonValue toJson(const std::vector<app::ModelInfo>& models) {
    QJsonArray out;
    for (const auto& model : models) {
        QJsonObject entry = model.entry;
        const auto fill = [&entry](const char* key, const std::string& value) {
            if (!value.empty() && !entry.contains(QLatin1StringView(key))) entry.insert(QLatin1StringView(key), QString::fromStdString(value));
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

// The answer of a raw call, parsed once here.
QJsonValue toJson(const std::string& json) {
    const auto document = QJsonDocument::fromJson(QByteArray::fromStdString(json));
    if (document.isArray()) return document.array();
    return document.object();
}

// Keeps the Task of `op`, whose answer reaches `done` on the receiver's thread.
template <class T>
void track(std::vector<nodetool::Task>& tasks, const std::shared_ptr<nodetool::qt::Receiver>& receiver, nodetool::Op<T> op,
           const nt::modelpicker::Catalog::Completion& done) {
    std::erase_if(tasks, [](const nodetool::Task& task) { return !task.pending(); });
    tasks.push_back(std::move(op).then(receiver, [done](nodetool::Result<T> result) {
        if (!result) {
            done({}, messageOf(result.error()));
            return;
        }
        done(toJson(result.value()), {});
    }));
}

}  // namespace

ModelCatalogController::ModelCatalogController(QObject* parent)
    : Catalog(parent), m_receiver(nodetool::qt::Receiver::create(this)) {
    const QPointer<ModelCatalogController> guard(this);
    setQuery([guard](const QString& procedure, QJsonObject input, Completion done) {
        if (guard) guard->query(procedure, input, done);
    });
    connect(this, &Catalog::changed, this, [this] {
        if (loading() || !selectedModelId().isEmpty() || models().isEmpty()) return;
        QSettings legacy;
        const auto prefix = "generation/" + mode() + "/";
        const auto id = legacy.value(prefix + "model").toString();
        const auto provider = legacy.value(prefix + "provider").toString();
        if (id.isEmpty() || provider.isEmpty()) return;
        for (const auto& entry : models()) {
            const auto model = entry.toMap();
            if (model.value("id") == id && model.value("provider") == provider) {
                selectModel(id, provider);
                legacy.remove(prefix + "model");
                legacy.remove(prefix + "provider");
                return;
            }
        }
    });
    if (auto* hostSignals = nt::server::activeHostSignals()) {
        connect(hostSignals, &nt::server::ActiveHostSignals::servicesChanged, this, [this] {
            if (!m_explicit) reload();
        });
    }
    QTimer::singleShot(0, this, &ModelCatalogController::reload);
}

ModelCatalogController::~ModelCatalogController() {
    // Cancels the queries in flight before the receiver goes.
    m_tasks.clear();
}

void ModelCatalogController::configure(const QUrl& server, const QString& token) {
    auto services = app::serverServices(server.toString(QUrl::RemoveUserInfo).toStdString(), token.toStdString());
    if (!services) {
        // A URL that no session accepts: every query answers with the reason.
        services = std::make_shared<const app::Services>(
            app::providersClient(app::noResolver(nodetool::Error{
                nodetool::Errc::Invalid, "The model list needs an http or https server URL.", "server"})),
            (server.toString(QUrl::RemoveUserInfo) + QChar(0x1f) + token).toStdString());
    }
    setServices(std::move(services));
}

void ModelCatalogController::setServices(std::shared_ptr<const app::Services> services) {
    m_explicit = std::move(services);
    reload();
}

std::shared_ptr<const app::Services> ModelCatalogController::services() const {
    if (m_explicit) return m_explicit;
    const auto host = nt::server::activeTimelineHost();
    return host ? host->appHost()->services() : nullptr;
}

void ModelCatalogController::reload() {
    // A new load: the answers of the last one are not needed.
    m_tasks.clear();
    const auto services = this->services();
    if (!services || !services->providers()) {
        setIdentity({});
        Catalog::reload();
        return;
    }
    setIdentity(QString::fromStdString(services->accountKey()));
    if (!m_mayStart && !services->providers()->ready()) {
        // Nothing to ask yet, and no error: the list loads when a picker opens.
        return;
    }
    Catalog::reload();
}

void ModelCatalogController::query(const QString& procedure, const QJsonObject& input, const Completion& done) {
    const auto services = this->services();
    const auto providers = services ? services->providers() : nullptr;
    if (!providers) {
        done({}, QStringLiteral("Open a project or a server timeline to browse models."));
        return;
    }
    const std::string name = procedure.toStdString();
    if (name == "models.providers") {
        track(m_tasks, m_receiver, providers->listProviders(), done);
    } else if (name == "settings.providerCatalog") {
        track(m_tasks, m_receiver, providers->providerCatalog(), done);
    } else if (name == "models.rankedKeys") {
        track(m_tasks, m_receiver, providers->rankedModelKeys(), done);
    } else if (const auto kind = app::modelKindOf(name)) {
        app::ModelQuery query{*kind, input.value("provider").toString().toStdString(),
                              input.value("model_type").toString().toStdString(),
                              input.value("scope").toString().toStdString()};
        track(m_tasks, m_receiver, providers->listModels(std::move(query)), done);
    } else {
        const auto json = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString();
        track(m_tasks, m_receiver, providers->call(name, json, false), done);
    }
}

void ModelCatalogController::prepareOpen() {
    m_mayStart = true;
    Catalog::prepareOpen();
}

void ModelCatalogController::activate() {
    m_mayStart = true;
    reload();
}
