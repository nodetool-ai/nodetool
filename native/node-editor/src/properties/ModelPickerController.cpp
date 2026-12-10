#include "ModelPickerController.h"
#include "CatalogRules.h"
#include "ModelLabels.h"
#include "document/WorkflowDocument.h"
#include "graph/NodeCreation.h"
#include "PropertyFields.h"
#include "host/EditorHost.h"
#include "host/HostCall.h"
#include "host/RowJson.h"
#include <nodetool/app_host/services.h>
#include <QCryptographicHash>
#include <QJsonDocument> // json-boundary: sidecar provider JSON codec
#include <QSettings>
#include <QTimer>
#include <limits>
#include <QDesktopServices>
#include <QJsonArray> // json-boundary: tRPC response values
namespace nodetool::node_editor {
ModelPickerController::ModelPickerController(QObject* parent, nt::modelpicker::Host* sharedPicker)
    : QObject(parent),
      m_ownedPicker(sharedPicker ? nullptr : std::make_unique<nt::modelpicker::Host>(nullptr)),
      m_picker(sharedPicker ? sharedPicker : m_ownedPicker.get()),
      m_sharedPicker(sharedPicker != nullptr) {
 if (m_picker) {
  connect(m_picker, &nt::modelpicker::Host::changed, this, &ModelPickerController::changed);
 }
}
QString ModelPickerController::identity() const {
 if (!m_account.origin.isEmpty()) {
  return m_account.origin.toString() + QChar(0x1f) + m_account.userId;
 }
 return m_localIdentity;
}
void ModelPickerController::reset() {
 m_recommendedKeys.clear();
 m_recommendationsRequested = false;
 m_recommendationsLoaded = false;
 m_error.clear();
 m_account = {};
 m_localIdentity.clear();
 m_defaultCatalogs.clear();
 if (!m_sharedPicker && m_picker) {
  m_picker->configure({}, {}, {});
 }
}
void ModelPickerController::setHost(const std::shared_ptr<EditorHost>& host) {
 reset();
 if (!m_picker) { return; }
 if (!host) {
  if (m_document) { fillWorkflowDefaultsTyped(m_document, m_metadata); }
  emit changed();
  return;
 }
 if (host && host->session()) {
  connectAccount({host->baseUrl(), host->token(), host->userId()}, trpcCall(host), host->session()->client());
  return;
 }
 if (host && host->isLocal()) {
  const auto providers = host->app().services() ? host->app().services()->providers() : nullptr;
  if (providers) {
   m_localIdentity = QStringLiteral("local") + QChar(0x1f) + host->userId();
   if (m_picker->connected() && m_picker->identity() == m_localIdentity) {
    if (m_document) { fillWorkflowDefaultsTyped(m_document, m_metadata); }
    emit changed();
    return;
   }
   std::weak_ptr<nodetool::app::Providers> weakProviders = providers;
   nt::modelpicker::Host::Rpc rpc = [weakProviders](const QString& procedure, const QJsonValue& input, bool mutation) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
    const auto live = weakProviders.lock();
    if (!live) {
     return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
    }
    const std::string proc = procedure.toStdString();
    if (!live->supports(proc)) {
     // Repository pickers and recommended-model endpoints are not served by the local sidecar;
     // return an empty array for list queries so catalogs finish loading instead of erroring.
     if (proc == "models.recommended" || proc == "models.huggingfaceByType" || proc == "models.transformersJsByType" ||
         proc == "models.ollama" || proc == "models.huggingfaceCacheStatus") {
      nodetool::Completion<QJsonValue> done;
      auto op = done.operation();
      done.complete(proc == "models.huggingfaceCacheStatus" ? QJsonValue(QJsonObject{}) : QJsonValue(QJsonArray{}));
      return op;
     }
     return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "not served by provider sidecar", proc});
    }
    const std::string inputJson = input.isObject()
        ? QJsonDocument(input.toObject()).toJson(QJsonDocument::Compact).toStdString() // json-boundary: sidecar provider JSON codec
        : (input.isArray() ? QJsonDocument(input.toArray()).toJson(QJsonDocument::Compact).toStdString() : std::string("{}")); // json-boundary: sidecar provider JSON codec
    nodetool::Completion<QJsonValue> completion;
    auto op = completion.operation();
    auto stopCall = std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
    auto inner = live->call(proc, inputJson, mutation).forward([completion, stopCall](nodetool::Result<std::string> reply) mutable {
     if (!reply) { completion.complete(reply.error()); return; }
     QJsonParseError err{};
     const QJsonDocument doc = QJsonDocument::fromJson(QByteArray::fromStdString(reply.value()), &err); // json-boundary: sidecar provider JSON codec
     if (err.error != QJsonParseError::NoError) {
      completion.complete(nodetool::Error{nodetool::Errc::Corrupt, "invalid JSON from provider sidecar", {}});
      return;
     }
     if (doc.isArray()) { completion.complete(QJsonValue(doc.array())); }
     else if (doc.isObject()) { completion.complete(QJsonValue(doc.object())); }
     else { completion.complete(QJsonValue()); }
    });
    stopCall->emplace(completion.stopToken(), std::function<void()>([inner] {
     if (auto state = inner.lock()) { state->cancel(false); }
    }));
    return op;
   };
   m_picker->configure(m_localIdentity, std::move(rpc), {});
  }
 }
 if (m_document) { fillWorkflowDefaultsTyped(m_document, m_metadata); }
 emit changed();
}
void ModelPickerController::connectAccount(Account account, nt::modelpicker::Host::Rpc rpc, std::shared_ptr<nodetool::net::Client> client) {
 reset();
 if (!m_picker) { return; }
 if (!account.origin.isEmpty() && rpc) {
  m_account = std::move(account);
  const auto nextIdentity = identity();
  if (!m_picker->connected() || m_picker->identity() != nextIdentity) {
   auto request = nt::modelpicker::downloadRequest(m_account.origin.toString().toStdString(), m_account.token.toStdString(), m_account.userId.toStdString());
   m_picker->configure(nextIdentity, std::move(rpc), [request = std::move(request), client = std::move(client)](nt::modelpicker::DownloadHandlers handlers) {
    return nt::modelpicker::openWebSocket(request, std::move(handlers), client);
   });
  }
 }
 if (m_document) { fillWorkflowDefaultsTyped(m_document, m_metadata); }
 emit changed();
}
QObject* ModelPickerController::catalogFor(const QString& modelType, const QStringList& allowedProviders, const QStringList& tasks, const QString& nodeType) {
 return m_picker ? m_picker->catalogFor(modelType, allowedProviders, tasks, nodeType) : nullptr;
}
void ModelPickerController::fillWorkflowDefaults(WorkflowDocument* document, const QJsonArray& metadata) { // json-boundary: legacy JSON facade
    QHash<QString, schema::NodeMetadata> decoded;
    for (const auto& entry : metadata) {
        const auto obj = entry.toObject();
        auto meta = schema::NodeMetadata::fromJson(obj);
        const auto key = meta.node_type.isEmpty() ? obj.value(QLatin1String("type")).toString() : meta.node_type;
        if (!key.isEmpty()) { decoded.insert(key, std::move(meta)); }
    }
    fillWorkflowDefaultsTyped(document, decoded);
}
void ModelPickerController::fillWorkflowDefaultsTyped(WorkflowDocument* document, const QHash<QString, schema::NodeMetadata>& metadata) {
    const bool reset = m_document != document || m_documentReplaced;
    disconnect(m_documentConnection);
    disconnect(m_documentChangedConnection);
    m_document = document;
    m_metadata = metadata;
    ++m_documentEpoch;
    if (!document) { return; }
    if (reset) {
        m_documentBaseline.clear();
        m_touchedProperties.clear();
        m_documentReplaced = false;
    }
    static const QSet<QString> types{"language_model", "image_model", "embedding_model", "tts_model", "asr_model", "video_model"};
    QSet<QString> neededModelTypes;
    for (const auto& box : document->typedNodes()) {
        const auto& node = box.get();
        const auto metaIt = m_metadata.constFind(node.type);
        if (metaIt == m_metadata.cend()) { continue; }
        const auto& properties = metaIt->properties;
        if (!properties.has_value()) { continue; }
        bool hasModelProp = false;
        for (const auto& property : *properties) {
            const auto propType = scalarPropertyType(property);
            if (types.contains(propType)) {
                hasModelProp = true;
                neededModelTypes.insert(propType);
            }
        }
        if (hasModelProp && !m_documentBaseline.contains(node.id)) {
            m_documentBaseline.insert(node.id, node.data.has_value() ? node.data->toObject() : QJsonObject{}); // json-boundary: dynamic node data map
        }
    }
    m_documentConnection = connect(document, &WorkflowDocument::replaced, this, [this] {
        ++m_documentEpoch;
        m_documentReplaced = true;
    });
    m_documentChangedConnection = connect(document, &WorkflowDocument::changed, this, [this] {
        if (!m_document || m_documentReplaced) { return; }
        for (auto baseline = m_documentBaseline.begin(); baseline != m_documentBaseline.end(); ++baseline) {
            const auto id = baseline.key();
            const auto* node = m_document->typedNode(id);
            const auto current = (node && node->data.has_value()) ? node->data->toObject() : QJsonObject{}; // json-boundary: dynamic node data map
            const auto previous = baseline.value();
            for (auto it = current.begin(); it != current.end(); ++it) {
                if (it.value() != previous.value(it.key())) { m_touchedProperties[id].insert(it.key()); }
            }
            for (auto it = previous.begin(); it != previous.end(); ++it) {
                if (!current.contains(it.key())) { m_touchedProperties[id].insert(it.key()); }
            }
            baseline.value() = current;
        }
    });
    if (!m_picker || !m_picker->connected() || identity().isEmpty() || neededModelTypes.isEmpty()) { return; }
    if (!m_recommendationsRequested) {
        m_recommendationsRequested = true;
        QPointer<ModelPickerController> self(this);
        m_picker->query("models.recommended", QJsonObject{{"check_servers", false}}, [self](QJsonValue value, QString) { // json-boundary: tRPC HTTP response
            if (!self) { return; }
            for (const auto& entry : value.toArray()) {
                const auto model = entry.toObject();
                self->m_recommendedKeys.append(model.value("provider").toString() + ":" + model.value("id").toString());
            }
            self->m_recommendationsLoaded = true;
            self->applyWorkflowDefaults();
        });
    }
    for (const auto& type : neededModelTypes) {
        if (m_defaultCatalogs.value(type)) { continue; }
        auto* catalog = qobject_cast<nt::modelpicker::Catalog*>(catalogFor(type, {}, {}));
        if (!catalog) { continue; }
        m_defaultCatalogs.insert(type, catalog);
        connect(catalog, &nt::modelpicker::Catalog::changed, this, [this] {
            const auto epoch = m_documentEpoch;
            QTimer::singleShot(0, this, [this, epoch] {
                if (epoch == m_documentEpoch) { applyWorkflowDefaults(); }
            });
        });
    }
    applyWorkflowDefaults();
}
void ModelPickerController::applyWorkflowDefaults() {
    if (!m_document || m_documentReplaced || !m_picker || !m_picker->connected() || identity().isEmpty() || m_document->isReadOnly()) { return; }
    QJsonObject defaults; // json-boundary: NodeCreationOptions default model map
    const auto account = QString::fromLatin1(QCryptographicHash::hash(identity().toUtf8(), QCryptographicHash::Sha256).toHex());
    QSettings settings(QSettings::IniFormat, QSettings::UserScope, "NodeTool", "ModelPicker");
    for (auto it = m_defaultCatalogs.cbegin(); it != m_defaultCatalogs.cend(); ++it) {
        auto* catalog = it.value().data();
        if (!catalog || !catalog->loaded() || catalog->loading()) { continue; }
        const auto pinned = settings.value("modelPicker/" + account + "/" + it.key() + "/default").toString();
        QVariantMap selected;
        QVariantMap local;
        // Domain priority from protocol/nodetool-models.ts, in source order.
        const QStringList curated{"nodetool:nodetool/director", "nodetool:nodetool/flux-schnell",
            "nodetool:nodetool/nano-banana", "nodetool:nodetool/seedream", "nodetool:nodetool/hailuo-fast",
            "nodetool:nodetool/kling-turbo", "nodetool:nodetool/kling-standard", "nodetool:nodetool/kokoro"};
        const auto preferred = curated + m_picker->rankedKeys() + m_recommendedKeys;
        const auto rank = [&preferred](const QVariantMap& model) {
            const auto index = preferred.indexOf(model.value("provider").toString() + ":" + model.value("id").toString());
            return index < 0 ? std::numeric_limits<int>::max() : index;
        };
        for (const auto& value : catalog->models()) {
            const auto model = value.toMap();
            const auto id = model.value("id").toString();
            const auto provider = model.value("provider").toString();
            if (!pinned.isEmpty()) {
                if (provider + QChar(0x1f) + id == pinned) { selected = {{"provider", provider}, {"id", id}, {"name", model.value("name")}}; break; }
                continue;
            }
            if (!m_recommendationsLoaded) { continue; }
            if (it.key() != "language_model" && it.key() != "image_model" && it.key() != "tts_model") { continue; }
            if (id.isEmpty() || !catalog->hasAvailable(id, provider)) { continue; }
            if (it.key() == "image_model") {
                const auto tasks = model.value("supported_tasks").toStringList();
                if (!tasks.isEmpty() && !tasks.contains("text_to_image")) { continue; }
            }
            if (nt::modelpicker::isLocalProvider(provider)) {
                if (local.isEmpty() || (it.key() == "language_model" && rank(model) < rank(local))) { local = model; }
            } else if (selected.isEmpty() || (it.key() == "language_model" && rank(model) < rank(selected))) { selected = model; }
        }
        if (selected.isEmpty() && !pinned.isEmpty()) {
            const auto separator = pinned.indexOf(QChar(0x1f));
            if (separator > 0 && separator < pinned.size() - 1) {
                selected = {{"provider", pinned.left(separator)}, {"id", pinned.mid(separator + 1)}};
            }
        }
        if (selected.isEmpty() && pinned.isEmpty()) { selected = local; }
        if (!selected.isEmpty()) {
            const auto tasksKey = "modelPicker/" + account + "/" + it.key() + "/defaultTasks";
            if (!pinned.isEmpty() && settings.contains(tasksKey)) {
                selected.insert("supported_tasks", settings.value(tasksKey).toStringList());
            }
            if (selected.value("name").toString().isEmpty()) { selected.insert("name", selected.value("id")); }
            defaults.insert(it.key(), QJsonObject::fromVariantMap(selected)); // json-boundary: NodeCreationOptions default model map
            if (pinned.isEmpty()) {
                catalog->setDefault(selected.value("id").toString(), selected.value("provider").toString());
                if (selected.contains("supported_tasks")) {
                    settings.setValue(tasksKey, selected.value("supported_tasks").toStringList());
                }
            }
        }
    }
    // Task pins are optional overrides. Reuse the global image catalog and never
    // seed task defaults or fetch a catalog for each node type.
    for (const auto& task : {QStringLiteral("upscale"), QStringLiteral("remove_background")}) {
        const auto key = "image_model:" + task;
        const auto pinned = settings.value("modelPicker/" + account + "/" + key + "/default").toString();
        const auto separator = pinned.indexOf(QChar(0x1f));
        if (separator > 0 && separator < pinned.size() - 1) {
            defaults.insert(key, QJsonObject{{"provider", pinned.left(separator)}, {"id", pinned.mid(separator + 1)}, {"name", pinned.mid(separator + 1)}}); // json-boundary: NodeCreationOptions default model map
        }
    }
    QHash<QString, QJsonObject> changes; // json-boundary: dynamic node property patch map
    for (const auto& box : m_document->typedNodes()) {
        const auto& node = box.get();
        const auto metaIt = m_metadata.constFind(node.type);
        if (metaIt == m_metadata.cend()) { continue; }
        const auto& descriptor = *metaIt;
        const auto current = node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: dynamic node property map
        auto overrides = current;
        if (descriptor.properties.has_value()) {
            for (const auto& prop : *descriptor.properties) {
                if (m_defaultCatalogs.contains(scalarPropertyType(prop)) && !overrides.contains(prop.name)) {
                    overrides.insert(prop.name, QJsonValue::Null); // json-boundary: dynamic node property map
                }
            }
        }
        nodetool::NodeCreationOptions options;
        options.defaultModels = defaults;
        const auto filled = nodetool::createNativeNode(descriptor.toJson(), {}, {}, overrides, options).value("data").toObject(); // json-boundary: NodeCreation bridge until Slice 8
        QJsonObject patch; // json-boundary: dynamic node property patch map
        if (descriptor.properties.has_value()) {
            for (const auto& prop : *descriptor.properties) {
                if (m_touchedProperties.value(node.id).contains(prop.name)
                    || !m_defaultCatalogs.contains(scalarPropertyType(prop)) || filled.value(prop.name) == current.value(prop.name)) { continue; }
                const auto allowed = modelAllowedProviders(prop);
                if (!allowed.isEmpty() && !allowed.contains(filled.value(prop.name).toObject().value("provider").toString())) { continue; }
                if (!validatePropertyValue(prop, filled.value(prop.name)).isEmpty()) { continue; }
                patch.insert(prop.name, filled.value(prop.name));
            }
        }
        if (!patch.isEmpty()) { changes.insert(node.id, patch); }
    }
    m_document->applyPropertyDefaults(changes);
}
void ModelPickerController::openProviderSettings(const QString& provider) {
    if (m_account.origin.isEmpty()) {
        emit providerSettingsRequested({}, provider);
        return;
    }
    const auto url = m_account.origin.resolved(QUrl(QStringLiteral("/settings?tab=1")));
    emit providerSettingsRequested(url, provider);
    QDesktopServices::openUrl(url);
}
}
