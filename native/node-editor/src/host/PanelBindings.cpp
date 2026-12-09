#include "PanelBindings.h"
#include "HostCall.h"

#include <nodetool/qt/receiver.h>

#include <QJsonObject> // json-boundary: tRPC wire values

#include <utility>
#include <vector>

namespace nodetool::node_editor {
namespace {

// The receiver and the pending tasks of one binding. Owned by the tree's
// injected functions and destroyed with them, on the tree's thread.
struct PanelCalls {
    std::shared_ptr<nodetool::qt::Receiver> receiver;
    std::vector<nodetool::Task> tasks;

    void add(nodetool::Task task) {
        std::erase_if(tasks, [](const nodetool::Task &t) { return !t.pending(); });
        tasks.push_back(std::move(task));
    }
};

QString message(const nodetool::Error &error) { return QString::fromStdString(error.message); }

QString closedMessage() { return QStringLiteral("The server connection closed."); }

} // namespace

void bindProjectFiles(files::ProjectFiles &files, const std::shared_ptr<EditorHost> &host) {
    const auto origin = files.origin();
    if (!host || host->isLocal()) {
        files.setBackend(origin, {});
        return;
    }
    auto calls = std::make_shared<PanelCalls>();
    calls->receiver = nodetool::qt::Receiver::create(&files);
    const std::weak_ptr<EditorHost> weak = host;
    using Backend = files::ProjectFiles::Backend;
    Backend backend;
    backend.trpc = [calls, weak](const QString &procedure, const QJsonObject &input, bool mutation, Backend::JsonReply reply) { // json-boundary: tRPC wire values
        auto live = weak.lock();
        if (!live) {
            reply({}, closedMessage());
            return;
        }
        auto op = mutation ? live->rpc().mutate(procedure, input) : live->rpc().query(procedure, input);
        calls->add(std::move(op).then(calls->receiver, [reply = std::move(reply)](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire values
            if (!data) {
                reply({}, message(data.error()));
            } else {
                reply(data.value(), {});
            }
        }));
    };
    const auto bytes = [](Backend::BytesReply reply) {
        return [reply = std::move(reply)](nodetool::Result<QByteArray> body) {
            if (!body) {
                reply({}, message(body.error()));
            } else {
                reply(body.value(), {});
            }
        };
    };
    backend.download = [calls, weak, bytes](const QString &path, Backend::BytesReply reply) {
        auto live = weak.lock();
        if (!live) {
            reply({}, closedMessage());
            return;
        }
        calls->add(live->rpc().rest(QByteArrayLiteral("GET"), path).then(calls->receiver, bytes(std::move(reply))));
    };
    backend.upload = [calls, weak, bytes](const QString &localFile, const QJsonObject &json, Backend::BytesReply reply) { // json-boundary: asset upload metadata
        auto live = weak.lock();
        if (!live) {
            reply({}, closedMessage());
            return;
        }
        calls->add(live->rpc().upload(QStringLiteral("/api/assets"), localFile, json).then(calls->receiver, bytes(std::move(reply))));
    };
    // The host names the server; a local host keeps the folder's origin.
    files.setBackend(host->isLocal() ? origin : host->baseUrl(), std::move(backend));
}

void bindRunTrace(runtrace::RunTraceController &trace, const std::shared_ptr<EditorHost> &host) {
    if (!host) {
        trace.setQuery({});
        return;
    }
    auto calls = std::make_shared<PanelCalls>();
    calls->receiver = nodetool::qt::Receiver::create(&trace);
    const std::weak_ptr<EditorHost> weak = host;
    trace.setQuery([calls, weak](const QString &procedure, const QJsonObject &input, runtrace::RunTraceController::Reply reply) { // json-boundary: tRPC wire values
        auto live = weak.lock();
        if (!live) {
            reply({}, closedMessage());
            return;
        }
        auto op = (live->isLocal() && hasDaemon(live))
                      ? daemonCallJson(live, procedure, input)
                      : live->rpc().query(procedure, input);
        calls->add(std::move(op).then(calls->receiver, [reply = std::move(reply)](nodetool::Result<QJsonValue> data) { // json-boundary: tRPC wire values
            if (!data) {
                reply({}, message(data.error()));
            } else {
                reply(data.value(), {});
            }
        }));
    });
}

} // namespace nodetool::node_editor
