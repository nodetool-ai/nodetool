#include "SetupController.h"
#include "host/EditorHost.h"
#include "host/RowJson.h"
#include <QJsonDocument> // json-boundary: CLI --json codec
#include <QStandardPaths>
#include <QRegularExpression>
#include <QTimer>
#include <nodetool/net/egress.h>
#include <QGuiApplication>
#include <QClipboard>
#include <QSet>
#ifdef Q_OS_UNIX
#include <csignal>
#include <unistd.h>
#endif
namespace nodetool::node_editor {
namespace {
QVector<SetupPackEntry> decodeSetupPacks(const QJsonArray &array) { // json-boundary: tRPC packs reply decode
    QVector<SetupPackEntry> result;
    result.reserve(array.size());
    for (const auto &value : array) {
        const auto obj = value.toObject();
        result.append({obj["id"].toString(), obj["enabled"].toBool(), obj.toVariantMap()});
    }
    return result;
}
QVector<SetupTemplateEntry> decodeTemplates(const QJsonArray &array) { // json-boundary: tRPC workflows.examples reply decode
    QVector<SetupTemplateEntry> result;
    result.reserve(array.size());
    for (const auto &value : array) {
        const auto obj = value.toObject();
        result.append({obj["id"].toString(), obj["name"].toString(), obj["package_name"].toString(),
                       obj["package_name"].isString(), obj.toVariantMap()});
    }
    return result;
}
QVector<SetupRuntimeEntry> decodeRuntimeStatuses(const QJsonArray &array) { // json-boundary: tRPC runtimeStatuses reply decode
    QVector<SetupRuntimeEntry> result;
    result.reserve(array.size());
    for (const auto &value : array) {
        const auto obj = value.toObject();
        result.append({obj["id"].toString(), obj["status"].toString(), obj["installed"].toBool(), obj.toVariantMap()});
    }
    return result;
}
}
QVariantList SetupController::templates() const {
    QVariantList result;
    result.reserve(templates_.size());
    for (const auto &entry : templates_) { result.append(entry.fields); }
    return result;
}
QVariantList SetupController::packs() const {
    QVariantList result;
    result.reserve(packs_.size());
    for (const auto &entry : packs_) { result.append(entry.fields); }
    return result;
}
QJsonObject SetupController::statuses() const { // json-boundary: legacy JSON facade
    QJsonObject result; // json-boundary: legacy JSON facade
    for (auto it = statuses_.cbegin(); it != statuses_.cend(); ++it) { result.insert(it.key(), it.value()); }
    return result;
}
void SetupController::setHost(const std::shared_ptr<EditorHost> &host) {
    if (!host) {
        localMode_ = false;
        setServices({}, nullptr, {}, false);
        return;
    }
    localMode_ = host->isLocal();
    const bool sidecarRuntimes = host->isLocal() && hasSidecarProcedure(host, QStringLiteral("runtimes.list"));
    if (host->isLocal()) {
        std::weak_ptr<EditorHost> weak = host;
        TrpcCall localCall = [weak](const QString &procedure, const QJsonValue &input, bool mutation) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
            auto live = weak.lock();
            if (!live) {
                return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}});
            }
            if (hasSidecarProcedure(live, procedure)) {
                return sidecarCallJson(live, procedure, input, mutation);
            }
            if (procedure == QLatin1String("packs.listBuiltins")) {
                nodetool::Completion<QJsonValue> done;
                auto op = done.operation();
                done.complete(QJsonValue(QJsonObject{{"packs", QJsonArray{}}})); // json-boundary: tRPC wire values
                return op;
            }
            if (hasDaemon(live) && procedure == QLatin1String("workflows.examples")) {
                // Daemon v2 does not serve remote example templates; return an empty list locally.
                nodetool::Completion<QJsonValue> done;
                auto op = done.operation();
                done.complete(QJsonValue(QJsonObject{{"workflows", QJsonArray{}}})); // json-boundary: tRPC wire values
                return op;
            }
            if (hasDaemon(live) && procedure == QLatin1String("workflows.create")) {
                return daemonCallJson(live, QStringLiteral("workflows.create"), {},
                                      QJsonDocument(input.toObject()).toJson(QJsonDocument::Compact)); // json-boundary: daemon RPC payload
            }
            return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Unsupported, "not available in local mode", {}});
        };
        setServices(host->baseUrl(), host->rows(), std::move(localCall), sidecarRuntimes);
        return;
    }
    setServices(host->baseUrl(), host->rows(), trpcCall(host), false);
}
void SetupController::setServices(QUrl origin, std::shared_ptr<nodetool::rows::Rows> rows, TrpcCall call, bool sidecarRuntimes) {
    stopProcess();
    stopSidecarJob();
    sidecarRuntimes_ = sidecarRuntimes;
    listProcess_.disconnect(this);
    listProcess_.kill();
    listProcess_.waitForFinished(1000);
    tasks_.clear();
    runtimes_.clear();
    checkedWorkflow_.clear();
    offered_.clear();
    lastRuntimes_.clear();
    progress_.clear();
    guidance_.clear();
    guidanceIds_.clear();
    cli_ = qEnvironmentVariable("NODETOOL_CLI");
    if (cli_.isEmpty()) {
        cli_ = QStandardPaths::findExecutable("nodetool");
    }
    ++identityEpoch_;
    firstWorkflowEligible_ = false;
    ++epoch_;
    origin_ = std::move(origin);
    rows_ = std::move(rows);
    call_ = std::move(call);
    packs_.clear();
    templates_.clear();
    statuses_.clear();
    last_.clear();
    state_.clear();
    error_.clear();
    emit changed();
    if (!call_) {
        return;
    }
    refresh();
    if (rows_) {
        nodetool::rows::ListOptions options;
        options.limit = 1;
        const auto epoch = identityEpoch_;
        tasks_.add(rows_->listPage(nodetool::rows::Kind::Workflow, std::move(options))
                       .then(receiver_, [self = QPointer(this), epoch](nodetool::Result<nodetool::rows::RowPage> page) {
                           if (!self || epoch != self->identityEpoch_ || !page) {
                               return;
                           }
                           const auto workflows = rowjson::workflows(page.value());
                           if (!workflows) {
                               return;
                           }
                           self->firstWorkflowEligible_ = workflows.value().isEmpty();
                           emit self->changed();
                       }));
    }
}
void SetupController::request(const QString &route, const QJsonObject &body, // json-boundary: tRPC wire values
                              bool mutation,
                              std::function<void(QJsonObject)> done) { // json-boundary: tRPC wire values
    if (!call_) {
        state_ = "failed";
        error_ = tr("Connect to a server to check dependencies.");
        emit changed();
        return;
    }
    const auto epoch = epoch_;
    tasks_.add(call_(route.contains('.') ? route : "packs." + route, body, mutation)
                   .then(receiver_, [self = QPointer(this), epoch, done = std::move(done)](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire value
                       if (!self || epoch != self->epoch_) {
                           return;
                       }
                       if (!data) {
                           self->state_ = "failed";
                           self->error_ = tr("Could not update dependencies. Check the "
                                             "server connection and retry.");
                           emit self->changed();
                           return;
                       }
                       done(data.value().toObject());
                       emit self->changed();
                   }));
}
void SetupController::refresh() {
    if (installProcess_.state() != QProcess::NotRunning || !sidecarJobId_.isEmpty()) {
        return;
    }
    ++epoch_;
    last_.clear();
    state_ = "loading";
    error_.clear();
    emit changed();
    loadRuntimes();
    request("listBuiltins", {}, false, [this](const QJsonObject &data) { // json-boundary: tRPC wire value
        packs_ = decodeSetupPacks(data["packs"].toArray());
        if (state_ == "loading") {
            state_ = "ready";
        }
    });
}
void SetupController::enable(const QString &id) {
    if (state_ == "installing") {
        return;
    }
    bool allowed = false;
    for (const auto &pack : packs_) {
        if (pack.id == id && !pack.enabled) {
            allowed = true;
        }
    }
    if (!allowed) {
        return;
    }
    ++epoch_;
    last_ = id;
    lastRuntimes_.clear();
    state_ = "installing";
    error_.clear();
    emit changed();
    request("setBuiltinEnabled", {{"id", id}, {"enabled", true}}, true,
            [this](const QJsonObject &data) { // json-boundary: tRPC wire value
                packs_ = decodeSetupPacks(data["packs"].toArray());
                state_ = "installed";
                emit registryRefreshRequested();
            });
}
void SetupController::cancel() {
    if (sidecarRuntimes_ && (!sidecarJobId_.isEmpty() || state_ == "installing")) {
        const auto jobId = sidecarJobId_;
        ++epoch_;
        stopSidecarJob();
        if (call_) {
            const QJsonObject body = jobId.isEmpty() ? QJsonObject{} : QJsonObject{{QStringLiteral("jobId"), jobId}}; // json-boundary: sidecar runtimes.cancel payload
            tasks_.add(call_(QStringLiteral("runtimes.cancel"), body, true)
                           .then(receiver_, [](nodetool::Result<QJsonValue>) {}));
        }
        state_ = "cancelled";
        error_ = tr("Installation cancelled. The package may be partially installed. Refresh its status before retrying.");
        emit changed();
        return;
    }
    if (installProcess_.state() != QProcess::NotRunning) {
        cancelled_ = true;
        queue_.clear();
        signalInstall(false);
        QTimer::singleShot(1000, &installProcess_, [this] {
            if (cancelled_ && installProcess_.state() != QProcess::NotRunning) {
                signalInstall(true);
            }
        });
        state_ = "cancelled";
        error_ = tr("Installation cancelled. The package may be partially installed. Refresh its status before retrying.");
        emit changed();
        return;
    }
    ++epoch_;
    state_ = "cancelled";
    error_ = tr("Stopped waiting. A pack operation already accepted by the "
                "server may still finish. Refresh to check its status.");
    emit changed();
}
} // namespace nodetool::node_editor

void nodetool::node_editor::SetupController::browseTemplates() {
    ++epoch_;
    last_.clear();
    state_ = "loading";
    error_.clear();
    emit changed();
    request("workflows.examples", {}, false, [this](const QJsonObject &data) { // json-boundary: tRPC wire value
        templates_ = decodeTemplates(data["workflows"].toArray());
        state_ = "templates";
    });
}
void nodetool::node_editor::SetupController::chooseTemplate(int index) {
    if (index < 0 || index >= templates_.size()) {
        return;
    }
    const auto &item = templates_[index];
    ++epoch_;
    state_ = "loading";
    emit changed();
    const auto seed = item.id.endsWith(".json", Qt::CaseInsensitive)
                          ? item.id.left(item.id.size() - 5)
                          : item.name;
    QJsonObject body{{"name", item.name}, // json-boundary: tRPC workflows.create wire payload
                     {"access", "private"},
                     {"graph", QJsonObject{{"nodes", QJsonArray{}}, // json-boundary: tRPC workflows.create wire payload
                                           {"edges", QJsonArray{}}}}, // json-boundary: tRPC workflows.create wire payload
                     {"from_example_name", seed}};
    body["from_example_package"] = item.hasPackageName ? item.packageName : QStringLiteral("nodetool-base");
    request(
        "workflows.create", body, true,
        [this](const QJsonObject &workflow) { emit templateChosen(workflow); }); // json-boundary: tRPC wire value
}

namespace nodetool::node_editor {
namespace {
QSet<QObject *> installingScopes;
bool safeRuntimeId(const QString &id) {
    static const QRegularExpression pattern("^[a-z][a-z0-9-]*$");
    return pattern.match(id).hasMatch();
}
}
SetupController::~SetupController() {
    stopProcess();
    stopSidecarJob();
    listProcess_.disconnect(this);
    listProcess_.kill();
    listProcess_.waitForFinished(1000);
}
void SetupController::signalInstall(bool force) {
#ifdef Q_OS_UNIX
    if (processGroup_ > 0) {
        ::kill(-processGroup_, force ? SIGKILL : SIGTERM);
    }
#endif
    if (force) {
        installProcess_.kill();
    } else {
        installProcess_.terminate();
    }
}
void SetupController::stopProcess() {
    installProcess_.disconnect(this);
    if (installProcess_.state() != QProcess::NotRunning) {
        signalInstall(false);
        if (!installProcess_.waitForFinished(1000)) {
            signalInstall(true);
            installProcess_.waitForFinished(1000);
        }
    }
    signalInstall(true);
    processGroup_ = 0;
    releaseInstallScope();
    queue_.clear();
}
void SetupController::releaseInstallScope() {
    if (ownsInstallScope_) {
        installingScopes.remove(installScope_ ? installScope_.data() : this);
        ownsInstallScope_ = false;
    }
}
bool SetupController::localServer() const {
    if (localMode_ || sidecarRuntimes_) { return true; }
    const auto host = origin_.host().toLower();
    return (origin_.scheme() == "http" || origin_.scheme() == "https")
        && (host == "localhost" || nodetool::net::isLoopbackIpLiteral(host.toStdString()));
}
bool SetupController::canInstall() const {
    return (localServer() && !cli_.isEmpty()) || sidecarRuntimes_;
}
void SetupController::applyRuntimeRows(const QJsonArray &packages) { // json-boundary: sidecar/CLI runtime rows decode
    runtimes_.clear();
    if (localServer()) {
        statuses_.clear();
    }
    for (const auto &value : packages) {
        const auto row = value.toObject();
        const auto id = row["id"].toString();
        if (!safeRuntimeId(id) || !row["installed"].isBool()) {
            continue;
        }
        const bool installed = row["installed"].toBool();
        const QString statusStr = installed ? QStringLiteral("installed") : QStringLiteral("missing");
        auto fields = row.toVariantMap();
        fields.insert(QStringLiteral("status"), statusStr);
        if (!fields.contains(QStringLiteral("installCommand")) || fields.value(QStringLiteral("installCommand")).toString().isEmpty()) {
            fields.insert(QStringLiteral("installCommand"), QStringLiteral("nodetool runtime add ") + id);
        }
        runtimes_.append({id, statusStr, installed, std::move(fields)});
        if (localServer()) {
            statuses_.insert(id, installed);
        }
    }
}
void SetupController::loadRuntimes(bool preserveState) {
    if (sidecarRuntimes_ && call_) {
        const auto epoch = epoch_;
        tasks_.add(call_(QStringLiteral("runtimes.list"), QJsonObject{}, false)
                       .then(receiver_, [self = QPointer(this), epoch, preserveState](nodetool::Result<QJsonValue> reply) { // json-boundary: sidecar runtimes.list wire value
                           if (!self || epoch != self->epoch_) {
                               return;
                           }
                           if (!reply || !reply.value().isObject() || !reply.value().toObject()["packages"].isArray()) {
                               const QString reason = reply
                                   ? QStringLiteral("invalid response")
                                   : QString::fromStdString(reply.error().message);
                               self->error_ = tr("Could not load local runtimes (%1).").arg(reason);
                               if (!preserveState) {
                                   self->state_ = "failed";
                               }
                               emit self->changed();
                               return;
                           }
                           self->applyRuntimeRows(reply.value().toObject()["packages"].toArray());
                           if (!preserveState && self->state_ == "loading") {
                               self->state_ = "ready";
                           }
                           emit self->changed();
                       }));
        return;
    }
    if (!cli_.isEmpty()) {
        if (listProcess_.state() != QProcess::NotRunning) {
            return;
        }
        listProcess_.disconnect(this);
        connect(&listProcess_, &QProcess::finished, this, [this, preserveState](int code, QProcess::ExitStatus status) {
            const auto data = QJsonDocument::fromJson(listProcess_.readAllStandardOutput()).object(); // json-boundary: CLI runtime list --json stdout codec
            if (code != 0 || status != QProcess::NormalExit || !data["packages"].isArray()) {
                error_ = tr("Could not read nodetool runtime list --json (exit %1). ").arg(code)
                    + QString::fromUtf8(listProcess_.readAllStandardError());
                if (!preserveState) {
                    state_ = "failed";
                }
                emit changed();
                return;
            }
            applyRuntimeRows(data["packages"].toArray());
            emit changed();
        });
        connect(&listProcess_, &QProcess::errorOccurred, this, [this](QProcess::ProcessError error) {
            if (error == QProcess::FailedToStart) {
                cli_.clear();
                loadRuntimes();
            }
        });
        listProcess_.start(cli_, {"runtime", "list", "--json"});
    }
    if (cli_.isEmpty() || !localServer()) {
        request("runtimeStatuses", {}, false, [this](const QJsonObject &data) { // json-boundary: tRPC wire value
            statuses_.clear();
            const auto rows = decodeRuntimeStatuses(data["statuses"].toArray());
            for (const auto &row : rows) {
                statuses_.insert(row.id, row.installed);
            }
            if (cli_.isEmpty()) {
                runtimes_ = rows;
            }
        });
    }
}
void SetupController::installRuntime(const QString &id) {
    startInstalls({id});
}
void SetupController::installAll() {
    QStringList ids = offered_;
    if (ids.isEmpty()) {
        for (const auto &row : runtimes_) {
            if (!row.installed) {
                ids.append(row.id);
            }
        }
    }
    startInstalls(ids);
}
void SetupController::startInstalls(const QStringList &ids) {
    if (installProcess_.state() != QProcess::NotRunning || !sidecarJobId_.isEmpty() || ids.isEmpty()) {
        return;
    }
    for (const auto &id : ids) {
        bool known = false;
        for (const auto &row : runtimes_) {
            known |= row.id == id;
        }
        if (!safeRuntimeId(id) || (canInstall() && !known)) {
            state_ = "failed";
            error_ = tr("Unknown or invalid runtime id: %1").arg(id);
            emit changed();
            return;
        }
    }
    if (!canInstall()) {
        if (guidanceIds_ != ids) {
            guidance_.clear();
        }
        guidanceIds_ = ids;
        if (guidance_.isEmpty()) {
            guidance_ = tr("Run on the machine running the NodeTool server:\n")
                + "nodetool runtime add " + ids.join(' ');
        }
        state_ = "remote";
        emit changed();
        return;
    }
    auto *scope = installScope_ ? installScope_.data() : this;
    if (installingScopes.contains(scope)) {
        error_ = tr("Another runtime installation is running in this window.");
        emit changed();
        return;
    }
    installingScopes.insert(scope);
    ownsInstallScope_ = true;
    ++epoch_;
    lastRuntimes_ = ids;
    queue_ = ids;
    cancelled_ = false;
    progress_.clear();
    error_.clear();
    if (sidecarRuntimes_ && call_) {
        startSidecarInstalls(ids);
        return;
    }
    nextInstall();
}
void SetupController::stopSidecarJob() {
    sidecarPollTimer_.stop();
    sidecarPollTimer_.disconnect(this);
    sidecarJobId_.clear();
    releaseInstallScope();
}
void SetupController::startSidecarInstalls(const QStringList &ids) {
    state_ = "installing";
    for (auto &row : runtimes_) {
        if (row.id == ids.first()) {
            row.status = QStringLiteral("installing");
            row.fields.insert(QStringLiteral("status"), row.status);
        }
    }
    emit changed();
    const auto epoch = epoch_;
    const QJsonObject payload{{QStringLiteral("ids"), QJsonArray::fromStringList(ids)}}; // json-boundary: sidecar runtimes.install payload
    tasks_.add(call_(QStringLiteral("runtimes.install"), payload, true)
                   .then(receiver_, [self = QPointer(this), epoch](nodetool::Result<QJsonValue> reply) { // json-boundary: sidecar runtimes.install reply
                       if (!self || epoch != self->epoch_) {
                           return;
                       }
                       if (!reply || !reply.value().isObject()) {
                           self->stopSidecarJob();
                           self->state_ = "failed";
                           self->error_ = tr("Could not start installation (%1).")
                                              .arg(reply ? QStringLiteral("invalid response")
                                                         : QString::fromStdString(reply.error().message));
                           emit self->changed();
                           return;
                       }
                       const auto job = reply.value().toObject();
                       self->sidecarJobId_ = job["jobId"].toString();
                       self->applySidecarJob(job);
                   }));
}
void SetupController::pollSidecarJob() {
    if (sidecarJobId_.isEmpty() || !call_) {
        return;
    }
    const auto epoch = epoch_;
    const auto jobId = sidecarJobId_;
    tasks_.add(call_(QStringLiteral("runtimes.job"), QJsonObject{{QStringLiteral("jobId"), jobId}}, false)
                   .then(receiver_, [self = QPointer(this), epoch, jobId](nodetool::Result<QJsonValue> reply) { // json-boundary: sidecar runtimes.job reply
                       if (!self || epoch != self->epoch_ || jobId != self->sidecarJobId_) {
                           return;
                       }
                       if (!reply || !reply.value().isObject()) {
                           self->stopSidecarJob();
                           self->state_ = "failed";
                           self->error_ = tr("Lost connection while checking installation progress.");
                           emit self->changed();
                           return;
                       }
                       self->applySidecarJob(reply.value().toObject());
                   }));
}
void SetupController::applySidecarJob(const QJsonObject &job) { // json-boundary: sidecar runtimes.job wire decode
    progress_ = job["progress"].toString();
    if (job["packages"].isArray()) {
        applyRuntimeRows(job["packages"].toArray());
    }
    const auto currentId = job["currentId"].toString();
    if (!currentId.isEmpty()) {
        for (auto &row : runtimes_) {
            if (row.id == currentId) {
                row.status = QStringLiteral("installing");
                row.fields.insert(QStringLiteral("status"), row.status);
            }
        }
    }
    const auto status = job["status"].toString();
    if (status == QLatin1String("running")) {
        state_ = "installing";
        sidecarPollTimer_.setSingleShot(true);
        sidecarPollTimer_.disconnect(this);
        connect(&sidecarPollTimer_, &QTimer::timeout, this, &SetupController::pollSidecarJob);
        sidecarPollTimer_.start(250);
        emit changed();
        return;
    }
    stopSidecarJob();
    if (status == QLatin1String("succeeded")) {
        state_ = "installed";
        error_.clear();
        emit registryRefreshRequested();
        emit changed();
        return;
    }
    if (status == QLatin1String("cancelled")) {
        state_ = "cancelled";
        error_ = job["error"].toString();
        if (error_.isEmpty()) {
            error_ = tr("Installation cancelled. The package may be partially installed. Refresh its status before retrying.");
        }
        emit changed();
        return;
    }
    state_ = "failed";
    error_ = job["error"].toString();
    if (error_.isEmpty()) {
        error_ = tr("Installation failed.");
    }
    emit changed();
}
void SetupController::readProgress() {
    progress_ += QString::fromUtf8(installProcess_.readAllStandardOutput());
    progress_ += QString::fromUtf8(installProcess_.readAllStandardError());
    if (progress_.size() > 65536) {
        progress_ = progress_.right(65536);
    }
    emit changed();
}
void SetupController::nextInstall() {
    if (queue_.isEmpty()) {
        releaseInstallScope();
        state_ = "installed";
        loadRuntimes(true);
        emit registryRefreshRequested();
        emit changed();
        return;
    }
#ifdef Q_OS_UNIX
    QProcess::UnixProcessParameters parameters;
    parameters.flags = QProcess::UnixProcessFlag::CreateNewSession;
    installProcess_.setUnixProcessParameters(parameters);
#endif
    const auto id = queue_.takeFirst();
    state_ = "installing";
    for (auto &row : runtimes_) {
        if (row.id == id) {
            row.status = QStringLiteral("installing");
            row.fields.insert(QStringLiteral("status"), row.status);
        }
    }
    installProcess_.disconnect(this);
    connect(&installProcess_, &QProcess::started, this, [this] {
        processGroup_ = installProcess_.processId();
    });
    connect(&installProcess_, &QProcess::readyReadStandardOutput, this, &SetupController::readProgress);
    connect(&installProcess_, &QProcess::readyReadStandardError, this, &SetupController::readProgress);
    connect(&installProcess_, &QProcess::errorOccurred, this, [this](QProcess::ProcessError error) {
        if (error == QProcess::FailedToStart) {
            state_ = "failed";
            error_ = installProcess_.errorString();
            releaseInstallScope();
            emit changed();
        }
    });
    connect(&installProcess_, &QProcess::finished, this, [this, id](int code, QProcess::ExitStatus status) {
        readProgress();
        signalInstall(true);
        processGroup_ = 0;
        for (auto &row : runtimes_) {
            if (row.id == id) {
                row.installed = !cancelled_ && code == 0 && status == QProcess::NormalExit;
                row.status = cancelled_ ? QStringLiteral("cancelled") : (row.installed ? QStringLiteral("installed") : QStringLiteral("failed"));
                row.fields.insert(QStringLiteral("status"), row.status);
                row.fields.insert(QStringLiteral("installed"), row.installed);
            }
        }
        if (cancelled_) {
            releaseInstallScope();
            return;
        }
        progress_ += tr("\n%1: CLI exit %2\n").arg(id).arg(code);
        if (code != 0 || status != QProcess::NormalExit) {
            state_ = "failed";
            error_ = tr("Installation failed (CLI exit %1).\n").arg(code)
                + progress_.split('\n').mid(qMax(0, progress_.split('\n').size() - 10)).join('\n');
            queue_.clear();
            releaseInstallScope();
            emit changed();
            return;
        }
        nextInstall();
    });
    installProcess_.start(cli_, {"runtime", "add", id});
    emit changed();
}
void SetupController::showAllRuntimes() {
    offered_.clear();
    emit changed();
}
QVariantList SetupController::runtimes() const {
    QVariantList rows;
    for (const auto &entry : runtimes_) {
        auto fields = entry.fields;
        if (!localServer()) {
            const bool installed = statuses_.value(entry.id, false);
            fields.insert(QStringLiteral("installed"), installed);
            fields.insert(QStringLiteral("status"), statuses_.contains(entry.id) ? (installed ? QStringLiteral("installed") : QStringLiteral("missing")) : QStringLiteral("unknown"));
            fields.insert(QStringLiteral("version"), QString{});
        }
        if (offered_.isEmpty() || offered_.contains(entry.id)) {
            rows.append(fields);
        }
    }
    return rows;
}
void SetupController::copyGuidance() {
    QGuiApplication::clipboard()->setText(guidance_);
}
void SetupController::missingRuntimeTyped(const schema::MissingRuntimeDetails &details) {
    guidance_.clear();
    for (const auto &line : {details.managedOr(), details.bringYourOwnOr(), details.restartOr()}) {
        if (!line.isEmpty()) {
            if (!guidance_.isEmpty()) { guidance_ += '\n'; }
            guidance_ += line;
        }
    }
    offered_ = {details.runtimePackageOr()};
    guidanceIds_ = offered_;
    state_ = "remote";
    error_.clear();
    emit changed();
    emit runtimeOfferRequested();
}
void SetupController::missingRuntime(const QJsonObject &details) { // json-boundary: legacy JSON overload
    missingRuntimeTyped(schema::MissingRuntimeDetails::fromJson(details));
}
void SetupController::offerWorkflowTyped(const QString &id, const schema::Rows<schema::GraphNode> &nodes,
                                         const QVector<schema::NodeMetadata> &metadata) {
    if (id.isEmpty() || id == checkedWorkflow_ || nodes.empty() || statuses_.isEmpty() || metadata.isEmpty()) {
        return;
    }
    checkedWorkflow_ = id;
    offered_.clear();
    for (const auto &nodeBox : nodes) {
        const auto &node = nodeBox.get();
        for (const auto &meta : metadata) {
            if (meta.node_type != node.type) {
                continue;
            }
            // json-boundary: required_runtimes is not yet a typed field on NodeMetadataSchema
            for (const auto &runtime : meta.extras.value(QStringLiteral("required_runtimes")).toArray()) {
                const auto runtimeId = runtime.toString();
                if (!statuses_.value(runtimeId, false) && !offered_.contains(runtimeId)) {
                    offered_.append(runtimeId);
                }
            }
        }
    }
    if (!offered_.isEmpty()) {
        emit runtimeOfferRequested();
    }
}
void SetupController::offerWorkflow(const QJsonObject &workflow, const QJsonArray &metadata) { // json-boundary: legacy JSON overload
    const auto id = workflow["id"].toString();
    schema::Rows<schema::GraphNode> nodes;
    for (const auto &value : workflow["nodes"].toArray()) {
        nodes = nodes.push_back(schema::Box<schema::GraphNode>{schema::GraphNode::fromJson(value.toObject())});
    }
    QVector<schema::NodeMetadata> parsedMeta;
    parsedMeta.reserve(metadata.size());
    for (const auto &value : metadata) { parsedMeta.append(schema::NodeMetadata::fromJson(value.toObject())); }
    offerWorkflowTyped(id, nodes, parsedMeta);
}
}
