#include "WorkerFleet.h"

#include <QDateTime>
#include <QPointer>
#include <QJsonArray>    // json-boundary: tRPC transport decode
#include <QLocale>
#include <optional>
#include <utility>

namespace nodetool::workers {
namespace {

// Statuses the panel shows. `stopped` is a paused, resumable pod. `terminated` stays hidden.
const QSet<QString> &shownStatuses() {
    static const QSet<QString> statuses{"provisioning", "running", "attached", "stopping", "stopped"};
    return statuses;
}
// Statuses that bill for the GPU. A paused pod bills only a little storage.
const QSet<QString> &billingStatuses() {
    static const QSet<QString> statuses{"provisioning", "running", "attached", "stopping"};
    return statuses;
}

QString money(double value) {
    return QLocale(QLocale::English, QLocale::UnitedStates).toCurrencyString(value, QStringLiteral("$"), 2);
}

QString plural(qint64 value, const QString &unit) {
    return QStringLiteral("%1 %2%3").arg(value).arg(unit, value == 1 ? QString() : QStringLiteral("s"));
}

QString uptime(const QString &createdAt, qint64 now) {
    const auto started = QDateTime::fromString(createdAt, Qt::ISODateWithMs);
    if (!started.isValid()) { return QStringLiteral("—"); }
    const auto seconds = std::max<qint64>(0, (now - started.toMSecsSinceEpoch()) / 1000);
    if (seconds < 60) { return plural(seconds, QStringLiteral("second")); }
    if (seconds < 3600) { return plural(seconds / 60, QStringLiteral("minute")); }
    if (seconds < 86400) { return plural(seconds / 3600, QStringLiteral("hour")); }
    return plural(seconds / 86400, QStringLiteral("day"));
}

QVariantList toList(const QJsonValue &value) { // json-boundary: tRPC list reply decode
    return value.isArray() ? value.toArray().toVariantList() : QVariantList{};
}

std::optional<int> positive(const QVariant &value) {
    bool ok = false;
    const auto number = value.toString().trimmed().toDouble(&ok);
    if (!ok || number <= 0) { return std::nullopt; }
    return static_cast<int>(number);
}

}  // namespace

WorkerFleet::WorkerFleet(QObject *parent)
    : QObject(parent), clock_([] { return QDateTime::currentMSecsSinceEpoch(); }) {
    instancesTimer_.setInterval(10000);
    connect(&instancesTimer_, &QTimer::timeout, this, &WorkerFleet::loadInstances);
    healthTimer_.setInterval(4000);
    connect(&healthTimer_, &QTimer::timeout, this, &WorkerFleet::pollHealth);
}

WorkerFleet::~WorkerFleet() = default;

void WorkerFleet::setTransport(Transport transport) {
    transport_ = std::move(transport);
    ++epoch_;
    instancesSeq_ = 0;
    lastAppliedInstancesSeq_ = 0;
    attachConfirmMinSeq_ = 0;
    available_ = static_cast<bool>(transport_);
    profiles_.clear();
    instances_.clear();
    presets_.clear();
    apiKeyStatus_.clear();
    health_.clear();
    probing_.clear();
    autoAttach_.clear();
    loaded_ = false;
    loading_ = busy_ = provisioning_ = false;
    stoppingId_.clear();
    startingPresetId_.clear();
    error_.clear();
    orphanWarning_.clear();
    emit changed();
    if (active_ && available_) { refresh(); }
}

void WorkerFleet::setApiKeyStore(ApiKeyStore store) {
    apiKeys_ = std::move(store);
    ++apiKeyEpoch_;
}

WorkerFleet::ApiKeyStore WorkerFleet::trpcApiKeyStore(Transport transport) {
    // The store owns the token. Once the fleet replaces the store, a validated key is not written.
    auto alive = std::make_shared<int>(0);
    return [transport = std::move(transport), alive](const QString &name, const QString &value, bool verify, ApiKeyReply reply) {
        if (!transport) {
            reply(QStringLiteral("failed"));
            return;
        }
        auto store = [transport, name, value, reply, live = std::weak_ptr<int>(alive)] {
            if (live.expired()) { return; }
            transport("settings.secrets.upsert", {{"key", name}, {"value", value}}, true,
                      [reply](const QJsonValue &, const QString &error) { // json-boundary: tRPC reply
                          reply(error.isEmpty() ? QStringLiteral("saved") : QStringLiteral("failed"));
                      });
        };
        if (!verify) {
            store();
            return;
        }
        transport("settings.secrets.validate", {{"key", name}, {"value", value}}, true,
                  [reply, store](const QJsonValue &data, const QString &error) { // json-boundary: tRPC reply decode
                      if (!error.isEmpty()) {
                          reply(QStringLiteral("failed"));
                      } else if (data.toObject()["status"] == "invalid") {
                          reply(QStringLiteral("rejected"));
                      } else {
                          store();
                      }
                  });
    };
}

void WorkerFleet::setClock(std::function<qint64()> clock) { clock_ = std::move(clock); }

void WorkerFleet::request(const QString &procedure, const QJsonObject &input, bool mutation, Reply reply) { // json-boundary: tRPC transport
    if (!transport_) { return; }
    const auto epoch = epoch_;
    transport_(procedure, input, mutation, [self = QPointer(this), epoch, reply = std::move(reply)](const QJsonValue &data, const QString &error) { // json-boundary: tRPC transport reply
        if (self && epoch == self->epoch_) { reply(data, error); }
    });
}

void WorkerFleet::setActive(bool active) {
    if (active_ == active) { return; }
    active_ = active;
    if (active) {
        instancesTimer_.start();
        healthTimer_.start();
        refresh();
    } else {
        instancesTimer_.stop();
        healthTimer_.stop();
    }
}

void WorkerFleet::refresh() {
    if (!available_) { return; }
    loadInstances();
    loadProfiles();
    loadApiKeyStatus();
    if (presets_.isEmpty()) {
        request("worker.comfyPresets", {}, false, [this](const QJsonValue &data, const QString &error) { // json-boundary: tRPC reply decode
            if (!error.isEmpty()) { return; }
            presets_ = toList(data);
            emit changed();
        });
    }
}

void WorkerFleet::loadInstances() {
    if (!available_) { return; }
    if (!loaded_ && !loading_) {
        loading_ = true;
        emit changed();
    }
    const quint64 seq = ++instancesSeq_;
    request("worker.instances.list", {}, false, [this, seq](const QJsonValue &data, const QString &error) { // json-boundary: tRPC reply decode
        // Discard superseded out-of-order instance snapshots so stale lists cannot overwrite
        // newer state or prune newly provisioned auto-attach intent.
        if (seq <= lastAppliedInstancesSeq_) { return; }
        loading_ = false;
        if (error.isEmpty()) {
            lastAppliedInstancesSeq_ = seq;
            loaded_ = true;
            if (attachConfirmMinSeq_ > 0 && seq >= attachConfirmMinSeq_) {
                attachConfirmMinSeq_ = 0;
            }
            instances_ = toList(data);
            QSet<QString> running;
            QSet<QString> pendingAttachEligible;
            QSet<QString> knownIds;
            for (const auto &value : std::as_const(instances_)) {
                const auto instance = value.toMap();
                const auto status = instance["status"].toString();
                const auto id = instance["id"].toString();
                knownIds.insert(id);
                if (status == "running") {
                    running.insert(id);
                    pendingAttachEligible.insert(id);
                } else if (status == "provisioning") {
                    pendingAttachEligible.insert(id);
                }
            }
            // A worker that left `running` needs no probe and no health.
            for (auto it = health_.begin(); it != health_.end();) {
                it = running.contains(it.key()) ? std::next(it) : health_.erase(it);
            }
            // Drop auto-attach intent once a worker is explicitly in a non-eligible state, or
            // absent from a snapshot known to postdate its provisioning.
            for (auto it = autoAttach_.begin(); it != autoAttach_.end();) {
                const bool eligible = pendingAttachEligible.contains(it.key());
                const bool absentInPreProvisionSnapshot = !knownIds.contains(it.key()) && seq < it.value();
                it = (eligible || absentInPreProvisionSnapshot) ? std::next(it) : autoAttach_.erase(it);
            }
        }
        emit changed();
        pollHealth();
        maybeAutoAttach();
    });
}

void WorkerFleet::loadProfiles() {
    request("worker.profiles.list", {}, false, [this](const QJsonValue &data, const QString &error) { // json-boundary: tRPC reply decode
        if (!error.isEmpty()) { return; }
        profiles_ = toList(data);
        emit changed();
    });
}

void WorkerFleet::loadApiKeyStatus() {
    request("worker.apiKeyStatus", {}, false, [this](const QJsonValue &data, const QString &error) { // json-boundary: tRPC reply decode
        if (!error.isEmpty()) { return; }
        apiKeyStatus_ = data.toObject().toVariantMap();
        emit changed();
    });
}

void WorkerFleet::pollHealth() {
    // `running` means only that the pod's port is mapped. The probe says when the worker serves.
    for (const auto &value : std::as_const(instances_)) {
        const auto instance = value.toMap();
        if (instance["status"] == "running") { probe(instance["id"].toString()); }
    }
}

void WorkerFleet::probe(const QString &id) {
    // A ready worker needs no more probes, except to attach one started here.
    if (probing_.contains(id) || health_.value(id).healthy) { return; }
    probing_.insert(id);
    request("worker.health", {{"id", id}}, true, [this, id](const QJsonValue &data, const QString &error) { // json-boundary: tRPC reply decode
        probing_.remove(id);
        WorkerHealth health;
        if (error.isEmpty()) {
            const auto obj = data.toObject();
            health.healthy = obj["healthy"].toBool();
            health.comfyEndpoint = obj["comfyEndpoint"].toString();
        }
        health_.insert(id, health);
        emit changed();
        maybeAutoAttach();
    });
}

void WorkerFleet::maybeAutoAttach() {
    if (busy_ || autoAttach_.isEmpty() || hasAttached()) { return; }
    for (const auto &value : std::as_const(instances_)) {
        const auto instance = value.toMap();
        if (instance["status"] != "running") { continue; }
        const auto id = instance["id"].toString();
        if (!autoAttach_.contains(id)) { continue; }
        const auto health = health_.value(id);
        if (!health.healthy) { continue; }
        // A ComfyUI pod has nothing to attach.
        if (!health.comfyEndpoint.isEmpty()) {
            autoAttach_.remove(id);
            continue;
        }
        autoAttach_.remove(id);
        attach(id);
        return;
    }
}

void WorkerFleet::markInstanceAttachedLocally(const QString &id) {
    for (auto &value : instances_) {
        auto instance = value.toMap();
        const auto instanceId = instance["id"].toString();
        if (instanceId == id) {
            instance["status"] = QStringLiteral("attached");
            value = instance;
        } else if (instance["status"] == "attached") {
            instance["status"] = QStringLiteral("running");
            value = instance;
        }
    }
}

bool WorkerFleet::hasAttached() const {
    if (attachConfirmMinSeq_ > 0) { return true; }
    for (const auto &value : instances_) {
        if (value.toMap()["status"] == "attached") { return true; }
    }
    return false;
}

QVariantList WorkerFleet::instances() const {
    QVariantList shown;
    const auto now = clock_();
    for (const auto &value : instances_) {
        auto instance = value.toMap();
        const auto status = instance["status"].toString();
        if (!shownStatuses().contains(status)) { continue; }
        const auto id = instance["id"].toString();
        const auto health = health_.value(id);
        const bool running = status == "running";
        const bool healthy = health.healthy;
        const bool booting = running && !healthy;
        const auto comfy = health.comfyEndpoint;
        const bool autoAttach = autoAttach_.contains(id);
        QString displayStatus = running ? (healthy ? "ready" : "booting") : status;
        static const QHash<QString, QString> labels{
            {"provisioning", "Provisioning"}, {"running", "Running"}, {"attached", "Attached"}, {"stopping", "Stopping"},
            {"stopped", "Paused"}, {"error", "Error"}, {"ready", "Ready"}, {"booting", "Booting"}};
        // The tone of the web StatusIndicator: running (pulsing), success, error or default.
        QString tone = running ? (healthy ? "success" : "running")
                       : status == "provisioning" || status == "stopping" ? "running"
                       : status == "attached" ? "success"
                       : status == "error" ? "error"
                                           : "default";
        QString hint;
        if (status == "provisioning") {
            hint = "Renting the GPU. This can take a few minutes.";
        } else if (!comfy.isEmpty() && running) {
            hint = healthy ? "Copy the URL into Run ComfyUI Workflow. Anyone with this URL can use the pod."
                           : "ComfyUI is loading. The first start can take several minutes.";
        } else if (booting) {
            hint = autoAttach ? "GPU is up. The worker is loading and attaches when it is ready."
                              : "GPU is up — worker is still loading";
        } else if (running && healthy) {
            hint = autoAttach ? "Worker is ready. Attaching…" : "Worker is responding — safe to attach";
        }
        const auto cost = instance["estimated_cost_usd"];
        instance["displayStatus"] = displayStatus;
        instance["statusLabel"] = labels.value(displayStatus, displayStatus);
        instance["tone"] = tone;
        instance["pulse"] = status == "provisioning" || status == "stopping" || booting;
        instance["hint"] = hint;
        instance["healthy"] = healthy;
        instance["booting"] = booting;
        instance["comfyEndpoint"] = comfy;
        instance["uptime"] = uptime(instance["created_at"].toString(), now);
        instance["cost"] = cost.isNull() || !cost.isValid() ? QStringLiteral("—") : money(cost.toDouble());
        shown.append(instance);
    }
    return shown;
}

QString WorkerFleet::rateText() const {
    double total = 0;
    bool any = false;
    for (const auto &value : instances_) {
        const auto instance = value.toMap();
        const auto status = instance["status"].toString();
        if (!shownStatuses().contains(status)) { continue; }
        any = true;
        if (billingStatuses().contains(status)) { total += instance["estimated_cost_usd"].toDouble(); }
    }
    return any ? money(total) + "/hr" : QString();
}

void WorkerFleet::fail(const QString &error) {
    error_ = error;
    emit changed();
}

void WorkerFleet::clearError() {
    if (error_.isEmpty()) { return; }
    error_.clear();
    emit changed();
}

void WorkerFleet::dismissOrphanWarning() {
    orphanWarning_.clear();
    emit changed();
}

void WorkerFleet::lifecycle(const QString &procedure, const QJsonObject &input, std::function<void()> done) { // json-boundary: tRPC mutation
    request(procedure, input, true, [this, done = std::move(done)](const QJsonValue &, const QString &error) { // json-boundary: tRPC reply
        if (error.isEmpty()) {
            error_.clear();
        } else {
            error_ = "Worker action failed: " + error;
        }
        if (done) { done(); }
        emit changed();
        loadInstances();
    });
}

void WorkerFleet::startWorker(const QString &profileName, std::function<void(const QString &)> done) {
    request("worker.provision", {{"profileName", profileName}}, true,
            [this, done = std::move(done)](const QJsonValue &data, const QString &error) { // json-boundary: tRPC reply decode
                if (error.isEmpty()) {
                    const auto id = data.toObject()["id"].toString();
                    if (!id.isEmpty()) {
                        // Require a snapshot requested at or after this loadInstances() call
                        // before pruning `id` for absence.
                        autoAttach_.insert(id, instancesSeq_ + 1);
                    }
                    loadInstances();
                }
                done(error);
            });
}

void WorkerFleet::provision(const QString &profileName) {
    if (provisioning_ || profileName.isEmpty()) { return; }
    provisioning_ = true;
    emit changed();
    startWorker(profileName, [this](const QString &error) {
        provisioning_ = false;
        error_ = error.isEmpty() ? QString() : "Worker action failed: " + error;
        emit changed();
        emit provisionFinished(error.isEmpty());
    });
}

void WorkerFleet::startPreset(const QString &presetId) {
    if (!startingPresetId_.isEmpty()) { return; }
    startingPresetId_ = presetId;
    emit changed();
    lifecycle("worker.startComfyPreset", {{"presetId", presetId}}, [this] {
        startingPresetId_.clear();
        loadProfiles();
    });
}

void WorkerFleet::stop(const QString &id) {
    autoAttach_.remove(id);
    stoppingId_ = id;
    emit changed();
    lifecycle("worker.stop", {{"id", id}}, [this] { stoppingId_.clear(); });
}

void WorkerFleet::resume(const QString &id) {
    stoppingId_ = id;
    emit changed();
    lifecycle("worker.resume", {{"id", id}}, [this] { stoppingId_.clear(); });
}

void WorkerFleet::terminate(const QString &id) {
    autoAttach_.remove(id);
    stoppingId_ = id;
    emit changed();
    lifecycle("worker.terminate", {{"id", id}}, [this] { stoppingId_.clear(); });
}

void WorkerFleet::stopAll() {
    autoAttach_.clear();
    attachConfirmMinSeq_ = 0;
    lifecycle("worker.stopAll", {});
}

void WorkerFleet::attach(const QString &id) {
    autoAttach_.remove(id);
    busy_ = true;
    emit changed();
    request("worker.attach", {{"id", id}}, true, [this, id](const QJsonValue &, const QString &error) { // json-boundary: tRPC reply
        busy_ = false;
        if (error.isEmpty()) {
            error_.clear();
            // Update cached attachment state and hold off auto-attach until the post-attach
            // instance list confirms authoritative state.
            markInstanceAttachedLocally(id);
            attachConfirmMinSeq_ = instancesSeq_ + 1;
            emit changed();
            loadInstances();
            return;
        }
        error_ = "Worker action failed: " + error;
        emit changed();
        loadInstances();
    });
}

void WorkerFleet::detach() {
    attachConfirmMinSeq_ = 0;
    busy_ = true;
    emit changed();
    lifecycle("worker.detach", {}, [this] {
        busy_ = false;
    });
}

void WorkerFleet::reconcile() {
    busy_ = true;
    emit changed();
    request("worker.reconcile", {}, true, [this](const QJsonValue &data, const QString &error) { // json-boundary: tRPC reply decode
        busy_ = false;
        if (!error.isEmpty()) {
            error_ = "Could not reconcile workers: " + error;
        } else {
            error_.clear();
            const auto summary = data.toObject();
            const auto count = summary["orphans"].toArray().size();
            orphanWarning_.clear();
            if (count > 0) {
                orphanWarning_["title"] = count == 1
                    ? QStringLiteral("1 orphaned worker may still be billing — stop it in your provider console")
                    : QStringLiteral("%1 orphaned workers may still be billing — stop them in your provider console").arg(count);
                orphanWarning_["details"] = QStringLiteral("%1 live, ~%2/hr")
                                                .arg(summary["liveCount"].toInt())
                                                .arg(money(summary["estimatedCostUsd"].toDouble()));
            }
        }
        emit changed();
        maybeAutoAttach();
        loadInstances();
    });
}

void WorkerFleet::createProfile(const QVariantMap &form, bool start) {
    const auto target = form["target"].toString();
    QJsonObject input{{"name", form["name"].toString().trimmed()}, // json-boundary: tRPC mutation input
                      {"target", target},
                      {"image", form["image"].toString().trimmed()},
                      {"token_policy", form.value("token_policy", "generate").toString()}};
    QJsonObject spec; // json-boundary: tRPC mutation input
    const auto gpu = form["gpu"].toString().trimmed();
    if (!gpu.isEmpty()) { spec["gpu"] = gpu; }
    // A RunPod pod with no GPU id is a CPU pod and carries a vCPU count.
    if (target == "runpod" && gpu.isEmpty()) {
        if (const auto vcpu = positive(form["vcpu"])) { spec["vcpu"] = *vcpu; }
    }
    if (const auto disk = positive(form["disk"])) { spec["disk"] = *disk; }
    if (!spec.isEmpty()) { input["spec"] = spec; }
    if (const auto idle = positive(form["idle_timeout_minutes"])) { input["idle_timeout_minutes"] = *idle; }
    if (const auto lifetime = positive(form["max_lifetime_minutes"])) { input["max_lifetime_minutes"] = *lifetime; }
    const auto name = input["name"].toString();
    request("worker.profiles.create", input, true, [this, name, start](const QJsonValue &, const QString &error) { // json-boundary: tRPC reply
        if (!error.isEmpty()) {
            emit profileFinished("Could not create profile: " + error, false);
            return;
        }
        loadProfiles();
        if (!start) {
            emit profileFinished({}, false);
            return;
        }
        startWorker(name, [this](const QString &startError) {
            emit profileFinished(startError.isEmpty() ? QString() : "The profile was saved, but the worker did not start: " + startError,
                                 startError.isEmpty());
        });
    });
}

void WorkerFleet::deleteProfile(const QString &name) {
    request("worker.profiles.delete", {{"name", name}}, true, [this](const QJsonValue &, const QString &error) { // json-boundary: tRPC reply
        if (!error.isEmpty()) {
            emit profileFinished("Could not delete profile: " + error, false);
            return;
        }
        loadProfiles();
    });
}

void WorkerFleet::saveApiKey(const QString &target, const QString &key, bool force) {
    static const QHash<QString, QString> secretKeys{{"runpod", "RUNPOD_API_KEY"}, {"vast", "VAST_API_KEY"}};
    const auto secret = secretKeys.value(target);
    const auto value = key.trimmed();
    if (secret.isEmpty() || value.isEmpty()) { return; }
    if (!apiKeys_) {
        emit apiKeyFinished(target, "failed");
        return;
    }
    const auto epoch = epoch_;
    const auto keyEpoch = apiKeyEpoch_;
    apiKeys_(secret, value, !force, [self = QPointer(this), epoch, keyEpoch, target](const QString &result) {
        if (!self || epoch != self->epoch_ || keyEpoch != self->apiKeyEpoch_) { return; }
        emit self->apiKeyFinished(target, result);
        if (result == "saved") { self->loadApiKeyStatus(); }
    });
}

QString WorkerFleet::suggestProfileName(const QString &base) const {
    QSet<QString> taken;
    for (const auto &value : profiles_) { taken.insert(value.toMap()["name"].toString()); }
    if (!taken.contains(base)) { return base; }
    int suffix = 2;
    while (taken.contains(QStringLiteral("%1 %2").arg(base).arg(suffix))) { ++suffix; }
    return QStringLiteral("%1 %2").arg(base).arg(suffix);
}

QString WorkerFleet::providerLabel(const QString &target) const {
    if (target == "runpod") { return QStringLiteral("RunPod"); }
    if (target == "vast") { return QStringLiteral("Vast.ai"); }
    if (target == "verda") { return QStringLiteral("Verda"); }
    return target;
}

}  // namespace nodetool::workers
