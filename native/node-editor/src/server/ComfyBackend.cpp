#include "ComfyBackend.h"
#include "host/EditorHost.h"
#include "host/HostCall.h"
#include "host/RowJson.h"
#include <nodetool/app_host/services.h>
#include <QDateTime>
#include <QHash>
#include <QJsonDocument> // json-boundary: REST JSON codec
#include <QPointer>
#include <QRandomGenerator>
#include <QRegularExpression>
#include <QSet>

namespace nodetool::node_editor {
namespace {
const QString comfyPrefix = QStringLiteral("comfy.");

QString hostOf(const QString &url) {
    const QUrl parsed(url.contains(QStringLiteral("://")) ? url : QStringLiteral("http://") + url);
    if (!parsed.isValid() || parsed.host().isEmpty()) { return url; }
    return parsed.port() < 0 ? parsed.host() : QStringLiteral("%1:%2").arg(parsed.host()).arg(parsed.port());
}

QString plural(qsizetype count, const QString &one, const QString &many) {
    return QStringLiteral("%1 %2").arg(count).arg(count == 1 ? one : many);
}

QString errorMessage(const QJsonObject &body, const QString &fallback) { // json-boundary: HTTP/tRPC error payload decode
    const auto message = body["error"].toObject()["message"].toString();
    if (!message.isEmpty()) { return message; }
    const auto detail = body["detail"];
    return detail.isString() && !detail.toString().isEmpty() ? detail.toString() : fallback;
}

QStringList stringList(const QJsonValue &value) { // json-boundary: HTTP/tRPC JSON array decode
    QStringList list;
    for (const auto &entry : value.toArray()) { list.append(entry.toString()); }
    return list;
}
QString dollars(double value) { return QStringLiteral("$") + QString::number(value, 'f', 2); }

// "NVIDIA GeForce RTX 5090" reads as "RTX 5090".
QString gpuName(QString name) {
    name.remove(QStringLiteral("NVIDIA "));
    name.remove(QStringLiteral("GeForce "));
    return name.trimmed();
}

bool billing(const QString &status) {
    return status != QLatin1String("terminated") && status != QLatin1String("error");
}
}  // namespace

ComfyServerStatus ComfyServerStatus::fromJson(const QJsonObject &status) { // json-boundary: Comfy server-status HTTP wire decode
    ComfyServerStatus parsed;
    parsed.version = status["version"].toString();
    parsed.device = status["device"].toString();
    const auto models = status["models"].toObject();
    if (models["checkpoints"].isArray()) {
        parsed.hasCheckpoints = true;
        parsed.checkpoints = stringList(models["checkpoints"]);
    }
    if (models["diffusion_models"].isArray()) {
        parsed.hasDiffusionModels = true;
        parsed.diffusionModels = stringList(models["diffusion_models"]);
    }
    if (models["loras"].isArray()) {
        parsed.hasLoras = true;
        parsed.loras = stringList(models["loras"]);
    }
    parsed.raw = status;
    return parsed;
}

ComfyPreset ComfyPreset::fromJson(const QJsonObject &preset) { // json-boundary: worker.comfyPresets tRPC wire decode
    ComfyPreset parsed;
    parsed.id = preset["id"].toString();
    parsed.label = preset["label"].toString();
    parsed.profileName = preset["profileName"].toString();
    const auto hourly = preset["hourlyUsd"].toObject();
    parsed.minHourlyUsd = hourly["min"].toDouble();
    parsed.maxHourlyUsd = hourly["max"].toDouble();
    parsed.maxLifetimeMinutes = preset["maxLifetimeMinutes"].toInt();
    parsed.gpus = stringList(preset["gpus"]);
    return parsed;
}

ComfyWorkerInstance ComfyWorkerInstance::fromJson(const QJsonObject &worker) { // json-boundary: worker.instances.list tRPC wire decode
    ComfyWorkerInstance parsed;
    parsed.id = worker["id"].toString();
    parsed.profileName = worker["profile_name"].toString();
    parsed.status = worker["status"].toString();
    parsed.wsUrl = worker["ws_url"].toString();
    parsed.token = worker["token"].toString();
    const auto cost = worker["estimated_cost_usd"];
    if (cost.isDouble()) { parsed.estimatedCostUsd = cost.toDouble(); }
    return parsed;
}

QJsonObject ComfySavedTarget::toSettingsJson() const { // json-boundary: settings.update tRPC wire encode
    QJsonObject settings{{QStringLiteral("COMFY_TARGET"), target}}; // json-boundary: settings.update tRPC wire encode
    if (!serverUrl.isEmpty()) { settings.insert(QStringLiteral("COMFY_SERVER_URL"), serverUrl); }
    return settings;
}

QString comfyEndpointFromWsUrl(const QString &wsUrl) {
    static const QRegularExpression scheme(QStringLiteral("^ws(s?):"));
    auto endpoint = wsUrl;
    return endpoint.replace(scheme, QStringLiteral("http\\1:"));
}

QString comfyPresetPriceTyped(const ComfyPreset &preset) {
    if (preset.maxHourlyUsd <= 0) { return {}; }
    return (qFuzzyCompare(preset.minHourlyUsd, preset.maxHourlyUsd) || preset.minHourlyUsd <= 0
                ? dollars(preset.maxHourlyUsd)
                : dollars(preset.minHourlyUsd) + QStringLiteral("–") + dollars(preset.maxHourlyUsd)) +
           QStringLiteral("/hr");
}

QString comfyPresetPrice(const QJsonObject &preset) { // json-boundary: legacy JSON overload
    return comfyPresetPriceTyped(ComfyPreset::fromJson(preset));
}

QString comfyRentConfirmTextTyped(const ComfyPreset &preset) {
    QStringList gpus;
    for (const auto &gpu : preset.gpus) { gpus.append(gpuName(gpu)); }
    QString text = QObject::tr("Rent a ComfyUI worker with %1 on RunPod?").arg(preset.label);
    if (!gpus.isEmpty()) { text += QStringLiteral("\n\n") + QObject::tr("GPU: %1").arg(gpus.join(QObject::tr(" or "))); }
    const auto price = comfyPresetPriceTyped(preset);
    if (!price.isEmpty()) {
        text += QStringLiteral("\n") + QObject::tr("Price: %1, billed to your RunPod account from now until you release the worker.").arg(price);
    }
    if (preset.maxLifetimeMinutes > 0) {
        const auto lifetime = preset.maxLifetimeMinutes;
        const auto span = lifetime % 60 != 0 ? QObject::tr("%1 minutes").arg(lifetime)
                          : lifetime == 60   ? QObject::tr("1 hour")
                                             : QObject::tr("%1 hours").arg(lifetime / 60);
        text += QStringLiteral("\n") + QObject::tr("It shuts down by itself after %1.").arg(span);
    }
    text += QStringLiteral("\n\n") + QObject::tr("Starting takes a few minutes. The Comfy target switches to the worker when ComfyUI is ready.");
    return text;
}

QString comfyRentConfirmText(const QJsonObject &preset) { // json-boundary: legacy JSON overload
    return comfyRentConfirmTextTyped(ComfyPreset::fromJson(preset));
}

QString comfyRentLabel(const QString &presetLabel, qint64 elapsedMs) {
    const auto minutes = elapsedMs / 60000;
    const auto base = QObject::tr("Starting %1 worker…").arg(presetLabel);
    return minutes < 1 ? base : base + QStringLiteral(" ") + QObject::tr("%1 min").arg(minutes);
}

QString comfyTargetKind(const QString &target, const QString &serverUrl) {
    if (!target.isEmpty()) { return target; }
    return serverUrl.isEmpty() ? QStringLiteral("cloud") : QStringLiteral("server");
}

QString comfyTargetLabel(const QString &target, const QString &serverUrl, const QString &workerUrl) {
    const auto kind = comfyTargetKind(target, serverUrl);
    if (kind == QLatin1String("server")) {
        return serverUrl.isEmpty() ? QStringLiteral("Server: not set") : QStringLiteral("Server: ") + hostOf(serverUrl);
    }
    if (kind == QLatin1String("worker")) {
        return workerUrl.isEmpty() ? QStringLiteral("Worker: not set") : QStringLiteral("Worker: ") + hostOf(workerUrl);
    }
    return QStringLiteral("Comfy Cloud");
}

QString describeComfyServerTyped(const ComfyServerStatus &status) {
    const auto name = status.version.isEmpty() ? QStringLiteral("ComfyUI") : QStringLiteral("ComfyUI ") + status.version;
    auto device = status.device;
    if (device.isEmpty()) { return name; }
    // "cuda:0 NVIDIA GeForce RTX 4070 : cudaMallocAsync" reads as the GPU name.
    static const QRegularExpression prefix(QStringLiteral("^[a-z]+:\\d+\\s+"), QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression suffix(QStringLiteral("\\s*:\\s*\\w+$"));
    device.remove(prefix);
    device.remove(suffix);
    return name + QStringLiteral(" on ") + device.trimmed();
}

QString describeComfyServer(const QJsonObject &status) { // json-boundary: legacy JSON overload
    return describeComfyServerTyped(ComfyServerStatus::fromJson(status));
}

QString describeComfyModelsTyped(const ComfyServerStatus &status) {
    QStringList parts;
    if (status.hasCheckpoints) { parts.append(plural(status.checkpoints.size(), QStringLiteral("checkpoint"), QStringLiteral("checkpoints"))); }
    if (status.hasDiffusionModels) { parts.append(plural(status.diffusionModels.size(), QStringLiteral("diffusion model"), QStringLiteral("diffusion models"))); }
    if (status.hasLoras) { parts.append(plural(status.loras.size(), QStringLiteral("LoRA"), QStringLiteral("LoRAs"))); }
    return parts.join(QStringLiteral(", "));
}

QString describeComfyModels(const QJsonObject &status) { // json-boundary: legacy JSON overload
    return describeComfyModelsTyped(ComfyServerStatus::fromJson(status));
}

QString pickStarterCheckpoint(const QStringList &checkpoints) {
    static const QRegularExpression xl(QStringLiteral("xl"), QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression refiner(QStringLiteral("refiner"), QRegularExpression::CaseInsensitiveOption);
    for (const auto &name : checkpoints) {
        if (name.contains(xl) && !name.contains(refiner)) { return name; }
    }
    for (const auto &name : checkpoints) {
        if (!name.contains(refiner)) { return name; }
    }
    return checkpoints.value(0);
}

QJsonObject comfyStarterPrompt(const QString &checkpoint, int seed) { // json-boundary: external ComfyUI API prompt payload
    const auto link = [](const char *node, int output) { return QJsonArray{QString::fromLatin1(node), output}; }; // json-boundary: ComfyUI link tuple
    int steps = 4;
    double cfg = 1;
    QString scheduler = QStringLiteral("simple");
    if (!checkpoint.isEmpty()) {
        // Steps and CFG for the checkpoint's family, judged from its file name.
        if (checkpoint.contains(QStringLiteral("schnell"), Qt::CaseInsensitive)) {
            steps = 4;
        } else if (checkpoint.contains(QStringLiteral("flux"), Qt::CaseInsensitive)) {
            steps = 20;
        } else {
            steps = 25;
            cfg = 7;
            scheduler = QStringLiteral("normal");
        }
    }
    return {
        {"4", QJsonObject{{"class_type", "CheckpointLoaderSimple"}, // json-boundary: external ComfyUI API prompt payload
                          {"inputs", QJsonObject{{"ckpt_name", checkpoint.isEmpty() ? QStringLiteral("flux1-schnell-fp8.safetensors") : checkpoint}}}}}, // json-boundary: external ComfyUI API prompt payload
        {"6", QJsonObject{{"class_type", "CLIPTextEncode"}, // json-boundary: external ComfyUI API prompt payload
                          {"inputs", QJsonObject{{"text", "A cinematic still of a lighthouse on a cliff at dusk, volumetric fog, 35mm film"}, {"clip", link("4", 1)}}}, // json-boundary: external ComfyUI API prompt payload
                          {"_meta", QJsonObject{{"title", "Prompt"}}}}}, // json-boundary: external ComfyUI API prompt payload
        {"7", QJsonObject{{"class_type", "CLIPTextEncode"}, // json-boundary: external ComfyUI API prompt payload
                          {"inputs", QJsonObject{{"text", ""}, {"clip", link("4", 1)}}}, // json-boundary: external ComfyUI API prompt payload
                          {"_meta", QJsonObject{{"title", "Negative prompt"}}}}}, // json-boundary: external ComfyUI API prompt payload
        {"5", QJsonObject{{"class_type", "EmptyLatentImage"}, // json-boundary: external ComfyUI API prompt payload
                          {"inputs", QJsonObject{{"width", 1024}, {"height", 576}, {"batch_size", 1}}}}}, // json-boundary: external ComfyUI API prompt payload
        {"3", QJsonObject{{"class_type", "KSampler"}, // json-boundary: external ComfyUI API prompt payload
                          {"inputs", QJsonObject{{"seed", seed}, {"steps", steps}, {"cfg", cfg}, {"sampler_name", "euler"}, // json-boundary: external ComfyUI API prompt payload
                                                 {"scheduler", scheduler}, {"denoise", 1}, {"model", link("4", 0)},
                                                 {"positive", link("6", 0)}, {"negative", link("7", 0)}, {"latent_image", link("5", 0)}}}}},
        {"8", QJsonObject{{"class_type", "VAEDecode"}, {"inputs", QJsonObject{{"samples", link("3", 0)}, {"vae", link("4", 2)}}}}}, // json-boundary: external ComfyUI API prompt payload
        {"9", QJsonObject{{"class_type", "SaveImage"}, {"inputs", QJsonObject{{"filename_prefix", "nodetool"}, {"images", link("8", 0)}}}}}}; // json-boundary: external ComfyUI API prompt payload
}

QVector<schema::NodeMetadata> nextComfyRecordsTyped(const QVector<schema::NodeMetadata> &previous,
                                                    const QVector<schema::NodeMetadata> &incoming) {
    QSet<QString> types;
    for (const auto &entry : incoming) { types.insert(entry.node_type); }
    auto next = incoming;
    for (auto record : previous) {
        if (types.contains(record.node_type)) { continue; }
        record.hidden = true;
        next.append(std::move(record));
    }
    return next;
}

QJsonArray nextComfyRecords(const QJsonArray &previous, const QJsonArray &incoming) { // json-boundary: legacy JSON overload
    QVector<schema::NodeMetadata> prevTyped, nextTyped;
    prevTyped.reserve(previous.size());
    nextTyped.reserve(incoming.size());
    for (const auto &value : previous) { prevTyped.append(schema::NodeMetadata::fromJson(value.toObject())); }
    for (const auto &value : incoming) { nextTyped.append(schema::NodeMetadata::fromJson(value.toObject())); }
    QJsonArray out; // json-boundary: legacy JSON overload
    for (const auto &entry : nextComfyRecordsTyped(prevTyped, nextTyped)) { out.append(entry.toJson()); }
    return out;
}

QVector<schema::NodeMetadata> mergeComfyCatalogTyped(const QVector<schema::NodeMetadata> &base,
                                                     const QVector<schema::NodeMetadata> &records) {
    if (records.isEmpty()) { return base; }
    QSet<QString> types;
    for (const auto &entry : records) { types.insert(entry.node_type); }
    QVector<schema::NodeMetadata> merged;
    merged.reserve(base.size() + records.size());
    for (const auto &entry : base) {
        if (!types.contains(entry.node_type)) { merged.append(entry); }
    }
    for (const auto &entry : records) { merged.append(entry); }
    return merged;
}

QJsonArray mergeComfyCatalog(const QJsonArray &base, const QJsonArray &records) { // json-boundary: legacy JSON overload
    if (records.isEmpty()) { return base; }
    QVector<schema::NodeMetadata> baseTyped, recTyped;
    baseTyped.reserve(base.size());
    recTyped.reserve(records.size());
    for (const auto &value : base) { baseTyped.append(schema::NodeMetadata::fromJson(value.toObject())); }
    for (const auto &value : records) { recTyped.append(schema::NodeMetadata::fromJson(value.toObject())); }
    QJsonArray merged; // json-boundary: legacy JSON overload
    for (const auto &entry : mergeComfyCatalogTyped(baseTyped, recTyped)) { merged.append(entry.toJson()); }
    return merged;
}

QVector<schema::NodeMetadata> comfyMenuMetadataTyped(const QVector<schema::NodeMetadata> &metadata, bool comfy) {
    bool anyChanged = false;
    for (const auto &entry : metadata) {
        const auto type = !entry.node_type.isEmpty() ? entry.node_type : entry.extras.value(QStringLiteral("type")).toString();
        if (type.startsWith(comfyPrefix) != comfy && !entry.hiddenOr(false)) {
            anyChanged = true;
            break;
        }
    }
    if (!anyChanged) { return metadata; }
    QVector<schema::NodeMetadata> result;
    result.reserve(metadata.size());
    for (auto entry : metadata) {
        const auto type = !entry.node_type.isEmpty() ? entry.node_type : entry.extras.value(QStringLiteral("type")).toString();
        if (type.startsWith(comfyPrefix) != comfy) { entry.hidden = true; }
        result.append(std::move(entry));
    }
    return result;
}

QJsonArray comfyMenuMetadata(const QJsonArray &metadata, bool comfy) { // json-boundary: legacy JSON overload
    QVector<schema::NodeMetadata> typed;
    typed.reserve(metadata.size());
    for (const auto &value : metadata) { typed.append(schema::NodeMetadata::fromJson(value.toObject())); }
    QJsonArray result; // json-boundary: legacy JSON overload
    for (const auto &entry : comfyMenuMetadataTyped(typed, comfy)) { result.append(entry.toJson()); }
    return result;
}

bool comfyWorkflowTyped(const schema::WorkflowResponse &workflow) {
    return workflow.run_modeOr() == QLatin1String("comfy");
}

bool comfyWorkflow(const QJsonObject &workflow) { // json-boundary: legacy JSON overload
    return workflow["run_mode"].toString() == QLatin1String("comfy");
}

ComfyBackend::ComfyBackend(QObject *parent) : QObject(parent) {
    rentTimer_.setInterval(4000);
    connect(&rentTimer_, &QTimer::timeout, this, &ComfyBackend::pollRent);
}

ComfyBackend::~ComfyBackend() = default;

QString comfyOutputHandle(const QString &classType, int outputIndex) {
    static const QHash<QString, QStringList> kKnownOutputs{
        {QStringLiteral("CheckpointLoaderSimple"), {QStringLiteral("MODEL"), QStringLiteral("CLIP"), QStringLiteral("VAE")}},
        {QStringLiteral("CLIPTextEncode"), {QStringLiteral("CONDITIONING")}},
        {QStringLiteral("EmptyLatentImage"), {QStringLiteral("LATENT")}},
        {QStringLiteral("KSampler"), {QStringLiteral("LATENT")}},
        {QStringLiteral("VAEDecode"), {QStringLiteral("IMAGE")}},
        {QStringLiteral("VAEEncode"), {QStringLiteral("LATENT")}},
        {QStringLiteral("LoadImage"), {QStringLiteral("IMAGE"), QStringLiteral("MASK")}},
    };
    const auto list = kKnownOutputs.value(classType);
    if (outputIndex >= 0 && outputIndex < list.size()) { return list.at(outputIndex); }
    return QStringLiteral("output_%1").arg(outputIndex);
}

// Converts a ComfyUI API prompt object into a NodeTool {nodes, edges} graph locally
// when running on the daemon without a Node HTTP server.
QJsonObject importComfyPromptLocal(const QJsonObject &prompt) { // json-boundary: ComfyUI prompt to graph
    QHash<QString, QString> classById;
    QHash<QString, QStringList> deps;
    QStringList ids = prompt.keys();
    std::sort(ids.begin(), ids.end());
    for (const auto &id : ids) {
        const auto spec = prompt.value(id).toObject();
        classById.insert(id, spec.value(QLatin1String("class_type")).toString());
        const auto inputs = spec.value(QLatin1String("inputs")).toObject();
        for (auto it = inputs.begin(); it != inputs.end(); ++it) {
            if (it.value().isArray()) {
                const auto link = it.value().toArray();
                if (link.size() >= 2 && link.at(0).isString()) {
                    deps[id].append(link.at(0).toString());
                }
            }
        }
    }
    QHash<QString, int> layer;
    std::function<int(const QString &, QSet<QString> &)> depthOf = [&](const QString &id, QSet<QString> &visiting) -> int {
        if (layer.contains(id)) { return layer.value(id); }
        if (visiting.contains(id)) { return 0; }
        visiting.insert(id);
        int d = 0;
        for (const auto &dep : deps.value(id)) {
            if (classById.contains(dep)) { d = std::max(d, depthOf(dep, visiting) + 1); }
        }
        visiting.remove(id);
        layer.insert(id, d);
        return d;
    };
    QHash<int, int> rowCount;
    QJsonArray nodes;
    QJsonArray edges;
    for (const auto &id : ids) {
        QSet<QString> visiting;
        const int col = depthOf(id, visiting);
        const int row = rowCount[col]++;
        const auto spec = prompt.value(id).toObject();
        const auto classType = classById.value(id);
        const auto inputs = spec.value(QLatin1String("inputs")).toObject();
        QJsonObject data;
        for (auto it = inputs.begin(); it != inputs.end(); ++it) {
            if (it.value().isArray()) {
                const auto link = it.value().toArray();
                if (link.size() >= 2 && link.at(0).isString()) {
                    const QString srcId = link.at(0).toString();
                    const int outIdx = link.at(1).toInt();
                    edges.append(QJsonObject{
                        {"id", QStringLiteral("%1-%2-%3-%4").arg(srcId).arg(outIdx).arg(id, it.key())},
                        {"source", srcId},
                        {"sourceHandle", comfyOutputHandle(classById.value(srcId), outIdx)},
                        {"target", id},
                        {"targetHandle", it.key()},
                        {"ui_properties", QJsonValue::Null},
                    });
                    continue;
                }
            }
            data.insert(it.key(), it.value());
        }
        QJsonObject uiProps{
            {"position", QJsonObject{{"x", col * 340}, {"y", row * 330}}},
            {"width", 280},
        };
        const QString title = spec.value(QLatin1String("_meta")).toObject().value(QLatin1String("title")).toString();
        if (!title.isEmpty()) { uiProps.insert(QStringLiteral("title"), title); }
        nodes.append(QJsonObject{
            {"id", id},
            {"type", comfyPrefix + classType},
            {"data", data},
            {"dynamic_outputs", QJsonObject{}},
            {"dynamic_properties", QJsonObject{}},
            {"ui_properties", uiProps},
        });
    }
    return QJsonObject{{"nodes", nodes}, {"edges", edges}};
}

nodetool::Op<QByteArray> sidecarBytesCall(const std::shared_ptr<EditorHost> &live, std::string procedure,
                                          std::string inputJson, bool mutation) {
    const auto services = live->app().services();
    const auto providers = services ? services->providers() : nullptr;
    if (!providers || !providers->supports(procedure)) {
        return rowjson::failedOp<QByteArray>(
            nodetool::Error{nodetool::Errc::Unsupported, "The provider sidecar is unavailable.", std::move(procedure)});
    }
    nodetool::Completion<QByteArray> out;
    auto result = out.operation();
    (void)providers->call(std::move(procedure), std::move(inputJson), mutation)
        .forward([out](nodetool::Result<std::string> reply) mutable {
            if (!reply) {
                out.complete(reply.error());
                return;
            }
            const auto &text = reply.value();
            out.complete(QByteArray(text.data(), static_cast<qsizetype>(text.size())));
        });
    return result;
}

RestCall comfyRestCall(const std::shared_ptr<EditorHost> &host) {
    if (!host) { return {}; }
    if (!host->isLocal()) { return restCall(host); }
    if (!hasDaemon(host)) { return {}; }
    std::weak_ptr<EditorHost> weak = host;
    return [weak](const QByteArray &method, const QString &path, const QByteArray &body) -> nodetool::Op<QByteArray> {
        auto live = weak.lock();
        if (!live) {
            return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
        }
        if (method == "GET" && path == QLatin1String("/api/comfy/nodes")) {
            return sidecarBytesCall(live, "comfy.nodes", "{}", false);
        }
        if (method == "GET" && path == QLatin1String("/api/comfy/server-status")) {
            return sidecarBytesCall(live, "comfy.serverStatus", "{}", false);
        }
        if (method == "POST" && path == QLatin1String("/api/comfy/import-graph")) {
            const auto services = live->app().services();
            const auto providers = services ? services->providers() : nullptr;
            if (providers && providers->supports("comfy.importGraph") && providers->ready()) {
                nodetool::Completion<QByteArray> out;
                auto result = out.operation();
                (void)providers->call("comfy.importGraph", body.toStdString(), true)
                    .forward([out, body](nodetool::Result<std::string> reply) mutable {
                        if (reply) {
                            const auto &text = reply.value();
                            out.complete(QByteArray(text.data(), static_cast<qsizetype>(text.size())));
                            return;
                        }
                        const auto payload = QJsonDocument::fromJson(body).object(); // json-boundary: REST import-graph payload
                        const auto graph = importComfyPromptLocal(payload.value(QLatin1String("workflow")).toObject());
                        out.complete(QJsonDocument(graph).toJson(QJsonDocument::Compact)); // json-boundary: graph JSON encode
                    });
                return result;
            }
            const auto payload = QJsonDocument::fromJson(body).object(); // json-boundary: REST import-graph payload
            const auto graph = importComfyPromptLocal(payload.value(QLatin1String("workflow")).toObject());
            nodetool::Completion<QByteArray> done;
            done.complete(QJsonDocument(graph).toJson(QJsonDocument::Compact)); // json-boundary: graph JSON encode
            return done.operation();
        }
        if (method == "POST" && path == QLatin1String("/api/workflows")) {
            return daemonCallBytes(live, QStringLiteral("workflows.create"), {}, body);
        }
        return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Unsupported, "not available without a ComfyUI server", {}});
    };
}

void ComfyBackend::setHost(const std::shared_ptr<EditorHost> &host) {
    const auto current = host_.lock();
    if (host ? host == current : (!trpc_ && !rest_)) { return; }
    host_ = host;
    if (!host) { setServices(nullptr, nullptr, {}, {}); return; }
    auto trpc = host->isLocal() ? TrpcCall{} : trpcCall(host);
    auto rest = comfyRestCall(host);
    // Tabs on the same server and account each own a host. A switch between
    // them keeps the target and a rent in progress.
    if (current && (trpc_ || rest_) && current->matches(host->baseUrl(), host->token(), host->userId())) {
        settings_ = host->settings();
        secrets_ = host->secrets();
        trpc_ = std::move(trpc);
        rest_ = std::move(rest);
        return;
    }
    setServices(host->settings(), host->secrets(), std::move(trpc), std::move(rest));
}

void ComfyBackend::setServices(std::shared_ptr<nodetool::Settings> settings, std::shared_ptr<nodetool::Secrets> secrets,
                               TrpcCall trpc, RestCall rest) {
    ++epoch_;
    tasks_.clear();
    settings_ = std::move(settings);
    secrets_ = std::move(secrets);
    trpc_ = std::move(trpc);
    rest_ = std::move(rest);
    target_.clear();
    serverUrl_.clear();
    workerUrl_.clear();
    workers_.clear();
    status_ = {};
    statusUrl_.clear();
    statusState_ = QStringLiteral("idle");
    statusText_.clear();
    modelsText_.clear();
    creating_ = false;
    settingsRead_ = false;
    presets_.clear();
    runpodKey_ = keyStatusRead_ = false;
    endRent();
    targetBeforeRent_ = {};
    emit changed();
    if (trpc_ || rest_) { refresh(); }
}

QVariantList ComfyBackend::workers() const {
    QVariantList rows;
    for (const auto &worker : workers_) {
        if (worker.status != QLatin1String("running") && worker.status != QLatin1String("attached")) { continue; }
        rows.append(QVariantMap{{"id", worker.id}, {"name", worker.profileName},
                                {"host", hostOf(worker.wsUrl)}, {"wsUrl", worker.wsUrl}, {"token", worker.token}});
    }
    return rows;
}

template<class T> void ComfyBackend::deliver(nodetool::Op<T> op, std::function<void(nodetool::Result<T>)> done) {
    const auto epoch = epoch_;
    tasks_.add(std::move(op).then(receiver_, [self = QPointer(this), epoch, done = std::move(done)](nodetool::Result<T> result) {
        if (!self || epoch != self->epoch_) { return; }
        done(std::move(result));
    }));
}

void ComfyBackend::rest(const QByteArray &method, const QString &path, const QJsonObject &body, Done done) { // json-boundary: REST wire boundary
    if (!rest_) {
        done({}, tr("Connect to a server first."));
        return;
    }
    const auto payload = method == "GET" ? QByteArray{} : QJsonDocument(body).toJson(QJsonDocument::Compact); // json-boundary: REST wire codec
    deliver<QByteArray>(rest_(method, path, payload), [done = std::move(done)](nodetool::Result<QByteArray> reply) {
        if (!reply) {
            // EditorRpc carries the reply body as the message.
            const auto message = QString::fromStdString(reply.error().message);
            const auto object = QJsonDocument::fromJson(message.toUtf8()).object(); // json-boundary: REST error body
            done({}, errorMessage(object, message.isEmpty() ? tr("The server did not answer") : message));
            return;
        }
        const auto json = QJsonDocument::fromJson(reply.value()); // json-boundary: REST wire codec
        const auto object = json.object();
        if (object.contains("error") || object.contains("detail")) {
            done({}, errorMessage(object, tr("The server refused the request")));
            return;
        }
        done(json.isArray() ? QJsonValue(json.array()) : QJsonValue(object), {}); // json-boundary: REST wire decode
    });
}

void ComfyBackend::trpc(const QString &route, const QJsonObject &body, bool mutation, Done done) { // json-boundary: tRPC wire boundary
    if (!trpc_) {
        done({}, tr("Connect to a server first."));
        return;
    }
    deliver<QJsonValue>(trpc_(route, body, mutation), [done = std::move(done)](nodetool::Result<QJsonValue> reply) { // json-boundary: tRPC wire value
        if (!reply) {
            done({}, QString::fromStdString(reply.error().message));
            return;
        }
        QJsonValue data = reply.value(); // json-boundary: tRPC wire value
        if (data.isObject() && data.toObject().contains("json")) { data = data.toObject()["json"]; }
        done(data, {});
    });
}

void ComfyBackend::readSettings(std::function<void()> then) {
    if (!settings_) {
        emit errorOccurred(tr("Comfy settings could not load: %1").arg(tr("Connect to a server first.")));
        return;
    }
    deliver<nodetool::Bytes>(settings_->list(), [this, then = std::move(then)](nodetool::Result<nodetool::Bytes> listed) {
        if (!listed) {
            emit errorOccurred(tr("Comfy settings could not load: %1").arg(QString::fromStdString(listed.error().message)));
            return;
        }
        const auto &bytes = listed.value();
        const auto data = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(bytes.view().data()), static_cast<qsizetype>(bytes.size()))).object(); // json-boundary: settings.list rows
        QString target, server, worker;
        for (const auto &value : data["settings"].toArray()) {
            const auto setting = value.toObject();
            const auto key = setting["env_var"].toString();
            const auto text = setting["value"].isNull() ? QString{} : setting["value"].toVariant().toString().trimmed();
            if (key == QLatin1String("COMFY_TARGET")) { target = text; }
            if (key == QLatin1String("COMFY_SERVER_URL")) { server = text; }
            if (key == QLatin1String("COMFY_WORKER_URL")) { worker = text; }
        }
        // The first read for an account counts as a move, so a Comfy tab loads its catalog.
        const bool targetMoved = !settingsRead_ || comfyTargetKind(target, server) != kind() || server != serverUrl_ || worker != workerUrl_;
        target_ = target;
        serverUrl_ = server;
        workerUrl_ = worker;
        settingsRead_ = true;
        emit changed();
        if (targetMoved) { emit targetChanged(); }
        // useComfyServerStatus checks again whenever the saved address changes.
        if (serverUrl_ != statusUrl_) { checkStatus(); }
        if (then) { then(); }
    });
}

void ComfyBackend::refresh() {
    readSettings();
    if (!trpc_) { return; }
    loadWorkers();
    // A server without a worker manager offers no presets.
    trpc(QStringLiteral("worker.comfyPresets"), {}, false, [this](const QJsonValue &data, const QString &error) { // json-boundary: tRPC wire decode
        presets_.clear();
        if (error.isEmpty()) {
            for (const auto &entry : data.toArray()) { presets_.append(ComfyPreset::fromJson(entry.toObject())); }
        }
        emit changed();
    });
    trpc(QStringLiteral("worker.apiKeyStatus"), {}, false, [this](const QJsonValue &data, const QString &error) { // json-boundary: tRPC wire decode
        keyStatusRead_ = error.isEmpty();
        runpodKey_ = data.toObject()["runpod"].toBool();
        emit changed();
    });
}

void ComfyBackend::loadWorkers() {
    trpc(QStringLiteral("worker.instances.list"), {}, false, [this](const QJsonValue &data, const QString &error) { // json-boundary: tRPC wire decode
        // A server without a worker manager lists none.
        workers_.clear();
        if (error.isEmpty()) {
            for (const auto &entry : data.toArray()) { workers_.append(ComfyWorkerInstance::fromJson(entry.toObject())); }
        }
        emit changed();
    });
}

std::optional<ComfyPreset> ComfyBackend::preset(const QString &id) const {
    for (const auto &entry : presets_) {
        if (entry.id == id) { return entry; }
    }
    return std::nullopt;
}

QVariantList ComfyBackend::rentPresets() const {
    QVariantList rows;
    for (const auto &entry : presets_) {
        rows.append(QVariantMap{{"id", entry.id}, {"label", entry.label},
                                {"price", comfyPresetPriceTyped(entry)}, {"confirm", comfyRentConfirmTextTyped(entry)}});
    }
    return rows;
}

QString ComfyBackend::rentLabel() const {
    if (!renting()) { return {}; }
    const auto found = preset(rentPreset_);
    const auto label = found && !found->label.isEmpty() ? found->label : rentPreset_;
    return comfyRentLabel(label, QDateTime::currentMSecsSinceEpoch() - rentStarted_);
}

QVariantList ComfyBackend::rentedWorkers() const {
    QSet<QString> profiles;
    for (const auto &entry : presets_) { profiles.insert(entry.profileName); }
    QVariantList rows;
    for (auto i = workers_.size() - 1; i >= 0; --i) {
        const auto &worker = workers_[i];
        // The rent in progress has its own Cancel row.
        if (!profiles.contains(worker.profileName) || !billing(worker.status) || worker.id == rentInstance_) { continue; }
        const auto endpoint = comfyEndpointFromWsUrl(worker.wsUrl);
        rows.append(QVariantMap{{"id", worker.id}, {"name", worker.profileName}, {"status", worker.status},
                                {"cost", worker.estimatedCostUsd ? dollars(*worker.estimatedCostUsd) : QString{}},
                                {"current", QVariant(kind() == QLatin1String("server") && !endpoint.isEmpty() && serverUrl_ == endpoint)}});
    }
    return rows;
}

void ComfyBackend::setRentTiming(int pollMs, qint64 timeoutMs) {
    rentTimer_.setInterval(pollMs);
    rentTimeoutMs_ = timeoutMs;
}

void ComfyBackend::rentWorker(const QString &presetId) {
    const auto found = preset(presetId);
    if (renting() || !found) { return; }
    rentPreset_ = presetId;
    rentInstance_.clear();
    rentCancelled_ = false;
    rentStarted_ = QDateTime::currentMSecsSinceEpoch();
    // The target to return to when this worker is released. A rent that
    // follows another rented worker keeps the first one's.
    if (rentedWorkers().isEmpty() || targetBeforeRent_.isEmpty()) {
        targetBeforeRent_ = {kind(), serverUrl_};
    }
    emit changed();
    const auto label = found->label;
    trpc(QStringLiteral("worker.startComfyPreset"), {{"presetId", presetId}}, true, [this, label](const QJsonValue &data, const QString &error) { // json-boundary: tRPC wire decode
        if (!error.isEmpty()) {
            endRent();
            emit errorOccurred(tr("The %1 worker could not start: %2").arg(label, error));
            return;
        }
        const auto id = data.toObject()["id"].toString();
        if (rentCancelled_) {
            endRent();
            releaseWorker(id);
            return;
        }
        rentInstance_ = id;
        loadWorkers();
        rentTimer_.start();
    });
}

void ComfyBackend::pollRent() {
    if (!renting() || rentInstance_.isEmpty()) { return; }
    const auto found = preset(rentPreset_);
    const auto label = found && !found->label.isEmpty() ? found->label : rentPreset_;
    if (QDateTime::currentMSecsSinceEpoch() - rentStarted_ > rentTimeoutMs_) {
        endRent();
        emit errorOccurred(tr("The %1 worker did not start ComfyUI in time. It still bills until you release it from the Comfy target menu.").arg(label));
        return;
    }
    // The label counts the minutes, and the instance list shows a failed boot.
    emit changed();
    loadWorkers();
    for (const auto &worker : workers_) {
        if (worker.id == rentInstance_ && !billing(worker.status)) {
            endRent();
            emit errorOccurred(tr("The %1 worker stopped while it was starting (%2).").arg(label, worker.status));
            return;
        }
    }
    if (rentProbing_) { return; }
    rentProbing_ = true;
    const auto id = rentInstance_;
    trpc(QStringLiteral("worker.health"), {{"id", id}}, false, [this, id, label](const QJsonValue &data, const QString &) { // json-boundary: tRPC wire decode
        rentProbing_ = false;
        if (!renting() || rentInstance_ != id) { return; }
        const auto health = data.toObject();
        const auto endpoint = health["comfyEndpoint"].toString();
        if (!health["healthy"].toBool() || endpoint.isEmpty()) { return; }
        endRent();
        apply({{"COMFY_TARGET", "server"}, {"COMFY_SERVER_URL", endpoint}});
        emit noticeOccurred(tr("The %1 worker is ready. Comfy workflows now run on it.").arg(label));
    });
}

void ComfyBackend::endRent() {
    rentTimer_.stop();
    rentPreset_.clear();
    rentInstance_.clear();
    rentProbing_ = false;
    emit changed();
}

void ComfyBackend::cancelRent() {
    if (!renting()) { return; }
    if (rentInstance_.isEmpty()) {
        // startComfyPreset has not answered yet: release the worker when it does.
        rentCancelled_ = true;
        return;
    }
    const auto id = rentInstance_;
    endRent();
    releaseWorker(id);
}

void ComfyBackend::releaseWorker(const QString &id) {
    QString name, endpoint;
    for (const auto &worker : workers_) {
        if (worker.id == id) {
            name = worker.profileName;
            endpoint = comfyEndpointFromWsUrl(worker.wsUrl);
        }
    }
    if (rentInstance_ == id) { endRent(); }
    trpc(QStringLiteral("worker.terminate"), {{"id", id}}, true, [this, name, endpoint](const QJsonValue &, const QString &error) { // json-boundary: tRPC wire decode
        loadWorkers();
        const auto shown = name.isEmpty() ? tr("ComfyUI") : name;
        if (!error.isEmpty()) {
            emit errorOccurred(tr("%1 could not be released, so it may still bill: %2").arg(shown, error));
            return;
        }
        // A target on the released worker would fail every run, so it goes back.
        if (!endpoint.isEmpty() && kind() == QLatin1String("server") && serverUrl_ == endpoint) {
            const auto previous = targetBeforeRent_;
            const bool backToSame = previous.serverUrl == endpoint;
            apply(previous.isEmpty() || backToSame ? QJsonObject{{"COMFY_TARGET", "cloud"}} : previous.toSettingsJson()); // json-boundary: settings.update tRPC wire encode
        }
        targetBeforeRent_ = {};
        emit noticeOccurred(tr("%1 was released. Its billing has ended.").arg(shown));
    });
}

void ComfyBackend::checkStatus() {
    statusUrl_ = serverUrl_;
    const auto epoch = ++statusEpoch_;
    status_ = {};
    modelsText_.clear();
    if (serverUrl_.isEmpty()) {
        statusState_ = QStringLiteral("idle");
        statusText_.clear();
        emit changed();
        return;
    }
    statusState_ = QStringLiteral("checking");
    statusText_ = tr("Checking ComfyUI at %1…").arg(serverUrl_);
    emit changed();
    rest("GET", QStringLiteral("/api/comfy/server-status"), {}, [this, epoch](const QJsonValue &data, const QString &error) { // json-boundary: REST wire decode
        if (epoch != statusEpoch_) { return; }
        if (!error.isEmpty()) {
            statusState_ = QStringLiteral("error");
            statusText_ = error;
        } else {
            status_ = ComfyServerStatus::fromJson(data.toObject());
            statusState_ = QStringLiteral("connected");
            statusText_ = tr("Connected to %1").arg(describeComfyServerTyped(status_));
            modelsText_ = describeComfyModelsTyped(status_);
        }
        emit changed();
    });
}

void ComfyBackend::apply(const QJsonObject &settings, const QJsonObject &secrets) { // json-boundary: COMFY_* setting values
    if (!settings_ || !secrets_) {
        emit errorOccurred(tr("The Comfy target could not change: %1").arg(tr("Connect to a server first.")));
        return;
    }
    std::map<std::string, std::string> values;
    for (auto it = settings.constBegin(); it != settings.constEnd(); ++it) {
        values.emplace(it.key().toStdString(), it.value().toString().toStdString());
    }
    const auto failed = [this](const nodetool::Error &error) {
        emit errorOccurred(tr("The Comfy target could not change: %1").arg(QString::fromStdString(error.message)));
    };
    const auto update = [this, values = std::move(values), failed] {
        deliver<void>(settings_->update(values), [this, failed](nodetool::Result<void> done) {
            if (!done) { failed(done.error()); return; }
            readSettings();
        });
    };
    // A worker token is a secret: it is stored before the target points at the worker.
    const auto token = secrets.value(QStringLiteral("COMFY_WORKER_TOKEN"));
    if (token.isUndefined()) { update(); return; }
    deliver<void>(secrets_->set("COMFY_WORKER_TOKEN", token.toString().toStdString()), [update, failed](nodetool::Result<void> stored) {
        if (!stored) { failed(stored.error()); return; }
        update();
    });
}

void ComfyBackend::selectCloud() { apply({{"COMFY_TARGET", "cloud"}}); }

void ComfyBackend::selectServer(const QString &url) {
    const auto trimmed = url.trimmed();
    if (trimmed.isEmpty()) { return; }
    apply({{"COMFY_TARGET", "server"}, {"COMFY_SERVER_URL", trimmed}});
}

void ComfyBackend::selectWorker(const QString &id) {
    QVariantMap worker;
    for (const auto &row : workers()) {
        if (row.toMap()["id"].toString() == id) { worker = row.toMap(); }
    }
    if (worker.isEmpty()) { return; }
    trpc(QStringLiteral("worker.health"), {{"id", id}}, false, [this, worker](const QJsonValue &data, const QString &) { // json-boundary: tRPC wire decode
        const auto health = data.toObject();
        const auto endpoint = health["comfyEndpoint"].toString();
        if (!endpoint.isEmpty()) {
            if (!health["healthy"].toBool()) {
                emit errorOccurred(tr("%1 is running, but ComfyUI is not ready yet. The target did not change. Try again when ComfyUI has started.")
                                       .arg(worker["name"].toString()));
                return;
            }
            apply({{"COMFY_TARGET", "server"}, {"COMFY_SERVER_URL", endpoint}});
            return;
        }
        apply({{"COMFY_TARGET", "worker"}, {"COMFY_WORKER_URL", worker["wsUrl"].toString()}},
              {{"COMFY_WORKER_TOKEN", worker["token"].toString()}});
    });
}

void ComfyBackend::loadCatalogTyped(std::function<void(QVector<schema::NodeMetadata>, QString)> done) {
    rest("GET", QStringLiteral("/api/comfy/nodes"), {}, [done = std::move(done)](const QJsonValue &data, const QString &error) { // json-boundary: REST wire decode
        if (error.isEmpty() && !data.isArray()) {
            done({}, QStringLiteral("Invalid Comfy node catalog"));
            return;
        }
        QVector<schema::NodeMetadata> records;
        if (error.isEmpty()) {
            const auto arr = data.toArray();
            records.reserve(arr.size());
            for (const auto &value : arr) { records.append(schema::NodeMetadata::fromJson(value.toObject())); }
        }
        done(std::move(records), error);
    });
}

void ComfyBackend::loadCatalog(std::function<void(QJsonArray, QString)> done) { // json-boundary: legacy JSON callback
    rest("GET", QStringLiteral("/api/comfy/nodes"), {}, [done = std::move(done)](const QJsonValue &data, const QString &error) { // json-boundary: REST wire decode
        if (error.isEmpty() && !data.isArray()) {
            done({}, QStringLiteral("Invalid Comfy node catalog"));
            return;
        }
        done(data.toArray(), error);
    });
}

void ComfyBackend::starterGraph(std::function<void(QJsonObject, QString)> done) { // json-boundary: REST import-graph wire payload
    // starterCheckpointForTarget: only the user's own server has a checkpoint list.
    const auto checkpoint = kind() == QLatin1String("server") && statusState_ == QLatin1String("connected")
                                ? pickStarterCheckpoint(status_.checkpoints)
                                : QString{};
    // A fresh seed per graph, so a first run is never a cached result.
    const auto prompt = comfyStarterPrompt(checkpoint, static_cast<int>(QRandomGenerator::global()->bounded(1u << 31)));
    rest("POST", QStringLiteral("/api/comfy/import-graph"), {{"workflow", prompt}}, [done = std::move(done)](const QJsonValue &graph, const QString &error) { // json-boundary: REST wire decode
        if (!error.isEmpty() || !graph.toObject()["nodes"].isArray()) {
            done({}, error.isEmpty() ? QStringLiteral("Invalid graph") : error);
            return;
        }
        done(graph.toObject(), {});
    });
}

void ComfyBackend::createWorkflow(const QString &projectId) {
    if (creating_) { return; }
    creating_ = true;
    const auto fail = [this](const QString &error) {
        creating_ = false;
        emit errorOccurred(tr("Could not create Comfy workflow: %1").arg(error));
    };
    starterGraph([this, projectId, fail](const QJsonObject &graph, const QString &error) { // json-boundary: REST workflow creation payload
        if (!error.isEmpty()) {
            fail(error);
            return;
        }
        QJsonObject body{{"name", "New Comfy Workflow"}, {"access", "private"}, {"run_mode", "comfy"}, {"graph", graph}}; // json-boundary: REST workflow creation payload
        if (!projectId.isEmpty()) { body.insert("project_id", projectId); }
        rest("POST", QStringLiteral("/api/workflows"), body, [this, fail](const QJsonValue &workflow, const QString &error) { // json-boundary: REST wire decode
            const auto id = workflow.toObject()["id"].toString();
            if (!error.isEmpty() || id.isEmpty()) {
                fail(error.isEmpty() ? QStringLiteral("Server returned an invalid workflow") : error);
                return;
            }
            creating_ = false;
            emit workflowCreated(id);
        });
    });
}
}  // namespace nodetool::node_editor
