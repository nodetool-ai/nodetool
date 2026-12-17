#include "ChildSourceLoader.h"

#include <QJsonDocument> // json-boundary: workflow document body
#include <QPointer>
#include <utility>

#include "../host/EditorHost.h"
#include "../host/HostCall.h"
#include "../host/RowJson.h"

namespace nodetool::node_editor {

ChildSourceLoader::ChildSourceLoader(QObject *parent) : QObject(parent) {}

void ChildSourceLoader::setHost(const std::shared_ptr<EditorHost> &host) {
    if (!host) { setServices(nullptr, {}); return; }
    std::weak_ptr<EditorHost> weak = host;
    setServices(host->documents(), [weak](const QString &procedure, const QJsonObject &input) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
        auto live = weak.lock();
        if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
        if (live->isLocal() && procedure == QLatin1String("applications.get") && hasDaemon(live)) {
            return daemonCallJson(live, QStringLiteral("rows.get"), QJsonObject{{"kind", "application"}, {"id", input.value("id")}}); // json-boundary: daemon RPC params
        }
        return live->rpc().query(procedure, input);
    });
}

void ChildSourceLoader::setServices(std::shared_ptr<nodetool::documents::Documents> documents, Query query) {
    ++m_epoch;
    m_tasks.clear();
    m_documents = std::move(documents);
    m_query = std::move(query);
    auto waiting = std::exchange(m_waiting, {});
    if (!m_documents) { return; }
    m_hostComing = false;
    for (const auto &entry : waiting) { entry.load(); }
}

void ChildSourceLoader::expectHost(bool coming) {
    m_hostComing = coming;
    if (!coming) { failWaiting(tr("Connect to a server")); }
}

void ChildSourceLoader::failWaiting(const QString &message) {
    m_hostComing = false;
    const auto waiting = std::exchange(m_waiting, {});
    for (const auto &entry : waiting) { entry.done(nodetool::Error{nodetool::Errc::Offline, message.toStdString(), {}}); }
}

template<class T> void ChildSourceLoader::run(nodetool::Op<T> op, std::function<void(nodetool::Result<T>)> done) {
    const auto serial = ++m_nextTask;
    const auto epoch = m_epoch;
    auto task = std::make_shared<nodetool::Task>();
    m_tasks.insert(serial, task);
    *task = std::move(op).then(m_receiver, [self = QPointer(this), serial, epoch, done = std::move(done)](nodetool::Result<T> result) {
        if (!self || self->m_epoch != epoch) { return; }
        // Dropping the task destroys this callback, so its captures move out first.
        const auto owner = self.data();
        const auto finish = done;
        const auto key = serial;
        owner->m_tasks.remove(key);
        finish(std::move(result));
    });
}

void ChildSourceLoader::workflow(const QString &id, Done done) {
    if (!m_documents) {
        if (!m_hostComing) { done(nodetool::Error{nodetool::Errc::Offline, tr("Connect to a server").toStdString(), id.toStdString()}); return; }
        m_waiting.push_back({[this, id, done] { workflow(id, done); }, done});
        return;
    }
    run<nodetool::documents::DocumentEnvelope>(m_documents->load(nodetool::documents::DocumentKind::Workflow, id.toStdString()),
        [id, done](nodetool::Result<nodetool::documents::DocumentEnvelope> loaded) {
            if (!loaded) { done(loaded.error()); return; }
            const auto view = loaded.value().body.view();
            auto workflow = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(view.data()), qsizetype(view.size()))).object(); // json-boundary: workflow document body
            // The local backend answers a workflow load as {role, workflow}.
            if (workflow["workflow"].isObject()) { workflow = workflow["workflow"].toObject(); }
            if (workflow["id"].toString() != id || !workflow["graph"].isObject()) {
                done(nodetool::Error{nodetool::Errc::Corrupt, "workflow reply has no graph", id.toStdString()});
                return;
            }
            done(workflow);
        });
}

void ChildSourceLoader::application(const QString &id, Done done) {
    if (!m_documents) {
        if (!m_hostComing) { done(nodetool::Error{nodetool::Errc::Offline, tr("Connect to a server").toStdString(), id.toStdString()}); return; }
        m_waiting.push_back({[this, id, done] { application(id, done); }, done});
        return;
    }
    if (!m_query) {
        done(nodetool::Error{nodetool::Errc::Unsupported, "no app query on this host", id.toStdString()});
        return;
    }
    run<QJsonValue>(m_query("applications.get", {{"id", id}}), [id, done](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire value
        if (!data) { done(data.error()); return; }
        const auto application = data.value().toObject();
        if (application.isEmpty()) {
            done(nodetool::Error{nodetool::Errc::NotFound, "app not found", id.toStdString()});
            return;
        }
        done(application);
    });
}

} // namespace nodetool::node_editor
