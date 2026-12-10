#include "PackSetup.h"
#include "host/EditorHost.h"
#include "host/RowJson.h"
#include <QJsonArray> // json-boundary: tRPC wire values
#include <QJsonObject> // json-boundary: tRPC wire values
#include <QPointer>
#include <QSettings>
#include <QDesktopServices>

namespace nodetool::node_editor {
namespace {
#include "PackMapping.inc"
QString keyFor(const QString &id) {
    for (const auto &mapping : mappings) {
        if (id == QLatin1String(mapping.id)) {
            return QLatin1String(mapping.key);
        }
    }
    return {};
}
QVector<BuiltinPack> decodePacks(const QJsonArray &array) { // json-boundary: tRPC packs.listBuiltins reply decode
    QVector<BuiltinPack> result;
    result.reserve(array.size());
    for (const auto &value : array) {
        const auto obj = value.toObject();
        result.append({obj["id"].toString(), obj["required"].toBool(), obj["enabled"].toBool(), obj.toVariantMap()});
    }
    return result;
}
QVector<SecretEntry> secretEntries(const std::vector<nodetool::SecretInfo> &infos) {
    QVector<SecretEntry> result;
    result.reserve(static_cast<qsizetype>(infos.size()));
    for (const auto &info : infos) { result.append({QString::fromStdString(info.name), info.configured}); }
    return result;
}
}
PackSetup::PackSetup(QObject *parent) : QObject(parent) {
    enabledCategories_ = QSettings().value("catalog/optionalCategories").toStringList();
    showNodesWithoutKey_ = QSettings().value("catalog/showNodesWithoutKey", false).toBool();
    secretTimer_.setInterval(30000);
    connect(&secretTimer_, &QTimer::timeout, this, &PackSetup::refreshSecrets);
}
QVariantList PackSetup::packs() const {
    QVariantList result;
    for (const auto &entry : packs_) {
        auto pack = entry.fields;
        const auto key = keyFor(entry.id);
        pack["requiredKey"] = key;
        pack["pending"] = pending_.contains(entry.id);
        bool configured = false;
        for (const auto &secret : secrets_) {
            configured |= secret.key == key && secret.configured;
        }
        pack["keySet"] = configured;
        result.append(pack);
    }
    return result;
}
void PackSetup::setHost(const std::shared_ptr<EditorHost> &host) {
    const auto current = host_.lock();
    if (host ? host == current : !call_) {
        return;
    }
    host_ = host;
    if (!host) { setServices({}, nullptr, {}); return; }
    auto makeCall = [&host]() -> TrpcCall {
        if (!host->isLocal()) { return trpcCall(host); }
        if (!hasSidecarProcedure(host, QStringLiteral("packs.listBuiltins"))) { return {}; }
        std::weak_ptr<EditorHost> weak = host;
        return [weak](const QString &procedure, const QJsonValue &input, bool mutation) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
            auto live = weak.lock();
            if (!live) {
                return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
            }
            return sidecarCallJson(live, procedure, input, mutation);
        };
    };
    TrpcCall call = makeCall();
    // Tabs on the same server and account each own a host. A switch between
    // them keeps the state and its pending changes, as one account's packs.
    if (current && call_ && current->matches(host->baseUrl(), host->token(), host->userId())) {
        secretStore_ = host->secrets();
        call_ = std::move(call);
        return;
    }
    setServices(host->baseUrl(), host->secrets(), std::move(call));
}
void PackSetup::setServices(QUrl origin, std::shared_ptr<nodetool::Secrets> secrets, TrpcCall call) {
    ++epoch_;
    tasks_.clear();
    origin_ = std::move(origin);
    secretStore_ = std::move(secrets);
    call_ = std::move(call);
    packs_.clear();
    secrets_.clear();
    secretsLoaded_ = false;
    pending_.clear();
    error_.clear();
    secretTimer_.stop();
    emit changed();
    if (call_) {
        refresh();
    }
    if (secretStore_) {
        refreshSecrets();
        secretTimer_.start();
    }
}
void PackSetup::request(const QString &route, const QJsonObject &body, bool mutation, // json-boundary: tRPC wire values
                        std::function<void(QJsonObject)> done) { // json-boundary: tRPC wire values
    if (!call_) {
        return;
    }
    const auto epoch = epoch_;
    tasks_.add(call_(route, body, mutation).then(receiver_, [self = QPointer(this), epoch, body, mutation, done = std::move(done)](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire value
        if (!self || epoch != self->epoch_) {
            return;
        }
        if (mutation) {
            self->pending_.remove(body["id"].toString());
        }
        if (!data) {
            self->error_ = tr("Could not update packs. Check the server connection and permissions, then retry.");
            emit self->changed();
            return;
        }
        done(data.value().toObject());
        emit self->changed();
    }));
}
QStringList PackSetup::configuredKeys() const {
    QStringList keys;
    for (const auto &secret : secrets_) {
        if (secret.configured) {
            keys.append(secret.key);
        }
    }
    return keys;
}
QStringList PackSetup::secretKeys() const {
    QStringList keys;
    for (const auto &secret : secrets_) { keys.append(secret.key); }
    return keys;
}
void PackSetup::setShowNodesWithoutKey(bool show) {
    if (showNodesWithoutKey_ == show) {
        return;
    }
    showNodesWithoutKey_ = show;
    QSettings().setValue("catalog/showNodesWithoutKey", show);
    emit changed();
}
void PackSetup::openProviderSettings() {
    if (!origin_.isEmpty()) {
        QDesktopServices::openUrl(origin_.resolved(QUrl("/settings?tab=1")));
        return;
    }
    emit providerSettingsRequested();
}
void PackSetup::refresh() {
    request("packs.listBuiltins", {}, false, [this](const QJsonObject &data) { // json-boundary: tRPC wire value
        packs_ = decodePacks(data["packs"].toArray());
        sync();
    });
}
void PackSetup::refreshSecrets() {
    if (!secretStore_) {
        return;
    }
    const auto epoch = epoch_;
    tasks_.add(secretStore_->list().then(receiver_, [self = QPointer(this), epoch](nodetool::Result<std::vector<nodetool::SecretInfo>> listed) {
        if (!self || epoch != self->epoch_) {
            return;
        }
        if (!listed) {
            self->error_ = tr("Could not update packs. Check the server connection and permissions, then retry.");
            emit self->changed();
            return;
        }
        const auto secrets = secretEntries(listed.value());
        self->secretsLoaded_ = true;
        if (self->secrets_ != secrets) {
            self->secrets_ = secrets;
            self->sync();
        }
        emit self->changed();
    }));
}
void PackSetup::setNodeTypes(const QStringList &types) {
    if (nodeTypes_ == types) {
        return;
    }
    nodeTypes_ = types;
    sync();
}
void PackSetup::sync() {
    QSet<QString> used;
    for (const auto &type : nodeTypes_) {
        const auto head = type.section('.', 0, 0);
        for (const auto &mapping : mappings) {
            if (!mapping.required && mapping.namespaces.contains(head)) {
                used.insert(QLatin1String(mapping.id));
                break;
            }
        }
    }
    for (const auto &value : packs()) {
        const auto pack = value.toMap();
        if (!pack["required"].toBool() && !pack["enabled"].toBool()
            && (pack["keySet"].toBool() || used.contains(pack["id"].toString()))) {
            setEnabled(pack["id"].toString(), true);
        }
    }
}
void PackSetup::setEnabled(const QString &id, bool enabled) {
    if (pending_.contains(id)) {
        return;
    }
    bool allowed = false;
    for (const auto &pack : packs_) {
        allowed |= pack.id == id && !pack.required && pack.enabled != enabled;
    }
    if (!allowed) {
        return;
    }
    pending_.insert(id);
    error_.clear();
    emit changed();
    request("packs.setBuiltinEnabled", {{"id", id}, {"enabled", enabled}}, true, [this](const QJsonObject &data) { // json-boundary: tRPC wire value
        packs_ = decodePacks(data["packs"].toArray());
        emit registryRefreshRequested();
        sync();
    });
}
}

namespace nodetool::node_editor {
namespace {
// Port of web/src/config/optionalNodePacks.ts. Visibility never changes registration.
struct OptionalCategory {
    QString id;
    QString label;
    QString description;
    QStringList namespaces;
};
const QVector<OptionalCategory> &categoryCatalog() {
    static const QVector<OptionalCategory> catalog{
        {QStringLiteral("imaging"), QStringLiteral("Image & graphics"),
         QStringLiteral("Pixel-level image processing — filters, effects, masks, warps — plus SVG and charts."),
         {QStringLiteral("lib.image"), QStringLiteral("lib.svg"), QStringLiteral("lib.charts")}},
        {QStringLiteral("audio_dsp"), QStringLiteral("Audio processing"),
         QStringLiteral("Low-level audio analysis and signal-processing utilities."),
         {QStringLiteral("lib.audio")}},
        {QStringLiteral("web"), QStringLiteral("Web & scraping"),
         QStringLiteral("Headless browser and media download."),
         {QStringLiteral("lib.browser"), QStringLiteral("lib.video.download")}},
        {QStringLiteral("data_stores"), QStringLiteral("Files, Cloud & Databases"),
         QStringLiteral("Local filesystem and SQLite."),
         {QStringLiteral("lib.os"), QStringLiteral("lib.sqlite")}},
        {QStringLiteral("integrations"), QStringLiteral("Integrations & messaging"),
         QStringLiteral("Discord / Telegram message triggers."),
         {QStringLiteral("messaging")}},
        {QStringLiteral("text_data"), QStringLiteral("Text & data utilities"),
         QStringLiteral("Image grid slicing."),
         {QStringLiteral("lib.grid")}},
        {QStringLiteral("developer"), QStringLiteral("Developer tools"),
         QStringLiteral("Run code, ComfyUI, and internal test nodes."),
         {QStringLiteral("nodetool.code"), QStringLiteral("lib.comfy"), QStringLiteral("nodetool.test")}},
    };
    return catalog;
}
}
QVariantList PackSetup::categories() const {
    const auto &enabled = enabledCategories_;
    QVariantList result;
    for (const auto &category : categoryCatalog()) {
        result.append(QVariantMap{
            {QStringLiteral("id"), category.id},
            {QStringLiteral("label"), category.label},
            {QStringLiteral("description"), category.description},
            {QStringLiteral("namespaces"), category.namespaces},
            {QStringLiteral("enabled"), enabled.contains(category.id)},
        });
    }
    return result;
}
void PackSetup::setCategory(const QString &id, bool enabled) {
    auto ids = enabledCategories_;
    ids.removeAll(id);
    if (enabled) {
        ids.append(id);
    }
    enabledCategories_ = ids;
    QSettings().setValue("catalog/optionalCategories", ids);
    emit changed();
}
void PackSetup::setAllCategories(bool enabled) {
    QStringList ids;
    if (enabled) {
        for (const auto &category : categoryCatalog()) {
            ids.append(category.id);
        }
    }
    enabledCategories_ = ids;
    QSettings().setValue("catalog/optionalCategories", ids);
    emit changed();
}
bool PackSetup::namespaceVisible(const QString &name) const {
    for (const auto &category : categoryCatalog()) {
        for (const auto &prefix : category.namespaces) {
            if (name == prefix || name.startsWith(prefix + '.')) {
                return enabledCategories_.contains(category.id);
            }
        }
    }
    return true;
}
}
