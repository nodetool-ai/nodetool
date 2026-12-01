#include "PackSetup.h"
#include <QJsonArray> // json-boundary: tRPC HTTP wire boundary
#include <QJsonDocument> // json-boundary: tRPC HTTP wire boundary
#include <QJsonObject> // json-boundary: tRPC HTTP wire boundary
#include <QNetworkReply>
#include <QUrlQuery>
#include <QSettings>
#include <QDesktopServices>

namespace nodetool::node_editor {
namespace {
#include "PackMapping.inc"
#include "nodetool/account/qt/ServerToken.h"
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
QVector<SecretEntry> decodeSecrets(const QJsonArray &array) { // json-boundary: tRPC settings.secrets.list reply decode
    QVector<SecretEntry> result;
    result.reserve(array.size());
    for (const auto &value : array) {
        const auto obj = value.toObject();
        result.append({obj["key"].toString(), obj["is_configured"].toBool()});
    }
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
void PackSetup::configure(const QUrl &origin, const QString &token, const QString &user) {
    if (origin_ == origin && token_ == token && user_ == user) {
        return;
    }
    ++epoch_;
    origin_ = origin;
    token_ = token;
    user_ = user;
    packs_.clear();
    secrets_.clear();
    secretsLoaded_ = false;
    pending_.clear();
    error_.clear();
    secretTimer_.stop();
    emit changed();
    if (!origin_.isEmpty()) {
        refresh();
        refreshSecrets();
        secretTimer_.start();
    }
}
void PackSetup::request(const QString &route, const QJsonObject &body, bool mutation, // json-boundary: tRPC HTTP wire boundary
                        std::function<void(QJsonObject)> done) { // json-boundary: tRPC HTTP wire boundary
    if (origin_.isEmpty()) {
        return;
    }
    auto url = origin_;
    url.setPath("/trpc/" + route);
    if (!mutation) {
        QUrlQuery query;
        query.addQueryItem("input", QString::fromUtf8(QJsonDocument(body).toJson(QJsonDocument::Compact))); // json-boundary: tRPC HTTP wire codec
        url.setQuery(query);
    }
    QNetworkRequest request(url);
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    nodetool::account::qt::attachServerToken(request, origin_, token_);
    request.setRawHeader("X-User-Id", user_.toUtf8());
    auto *reply = mutation ? network_.post(request, QJsonDocument(body).toJson(QJsonDocument::Compact)) : network_.get(request); // json-boundary: tRPC HTTP wire codec
    const auto epoch = epoch_;
    connect(reply, &QNetworkReply::finished, this, [this, reply, epoch, body, mutation, done] {
        reply->deleteLater();
        if (epoch != epoch_) {
            return;
        }
        if (mutation) {
            pending_.remove(body["id"].toString());
        }
        const auto response = QJsonDocument::fromJson(reply->readAll()).object(); // json-boundary: tRPC HTTP wire codec
        if (reply->error() != QNetworkReply::NoError || response.contains("error")) {
            error_ = tr("Could not update packs. Check the server connection and permissions, then retry.");
            emit changed();
            return;
        }
        done(response["result"].toObject()["data"].toObject());
        emit changed();
    });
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
    }
}
void PackSetup::refresh() {
    request("packs.listBuiltins", {}, false, [this](const QJsonObject &data) { // json-boundary: tRPC HTTP wire boundary
        packs_ = decodePacks(data["packs"].toArray());
        sync();
    });
}
void PackSetup::refreshSecrets() {
    request("settings.secrets.list", {}, false, [this](const QJsonObject &data) { // json-boundary: tRPC HTTP wire boundary
        const auto secrets = decodeSecrets(data["secrets"].toArray());
        secretsLoaded_ = true;
        if (secrets_ != secrets) {
            secrets_ = secrets;
            sync();
        }
    });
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
    request("packs.setBuiltinEnabled", {{"id", id}, {"enabled", enabled}}, true, [this](const QJsonObject &data) { // json-boundary: tRPC HTTP wire boundary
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
