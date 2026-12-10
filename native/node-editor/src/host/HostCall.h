#pragma once
// Injected server calls for controllers that moved to EditorRpc (A4 and A6 of
// docs/plans/native-apps/node-editor-migration.md), and the set of tasks that
// deliver their replies.

#include <nodetool/core/result.h>

#include <QByteArray>
#include <QJsonObject> // json-boundary: daemon RPC params
#include <QJsonValue>  // json-boundary: tRPC and REST wire values
#include <QString>

#include <functional>
#include <memory>
#include <utility>
#include <vector>

namespace nodetool::node_editor {

// A tRPC query (mutation false) or mutation. Completes on a session thread.
using TrpcCall = std::function<nodetool::Op<QJsonValue>(const QString &procedure, const QJsonValue &input, bool mutation)>; // json-boundary: tRPC wire values
// A REST call to a path on the session's server. Completes with the body.
using RestCall = std::function<nodetool::Op<QByteArray>(const QByteArray &method, const QString &path, const QByteArray &body)>;

class EditorHost;

// Calls that hold the host weakly. A closed host fails each call with
// Errc::Cancelled. A null host gives an empty function. Declared without
// EditorHost.h, so including this header pulls in no AppHost namespaces.
TrpcCall trpcCall(const std::shared_ptr<EditorHost> &host);
RestCall restCall(const std::shared_ptr<EditorHost> &host);
bool hasDaemon(const std::shared_ptr<EditorHost> &host);
bool hasSidecarProcedure(const std::shared_ptr<EditorHost> &host, const QString &procedure);
nodetool::Op<QJsonValue> sidecarCallJson(const std::shared_ptr<EditorHost> &host, const QString &procedure,
                                         const QJsonValue &input = {}, bool mutation = false); // json-boundary: sidecar tRPC wire values
nodetool::Op<QByteArray> daemonCallBytes(const std::shared_ptr<EditorHost> &host, const QString &method,
                                         const QJsonObject &params = {}, const QByteArray &payload = {}); // json-boundary: daemon RPC params
nodetool::Op<QJsonValue> daemonCallJson(const std::shared_ptr<EditorHost> &host, const QString &method,
                                        const QJsonObject &params = {}, const QByteArray &payload = {}); // json-boundary: daemon RPC wire values
nodetool::Op<QByteArray> uploadAsset(const std::shared_ptr<EditorHost> &host, const QString &path,
                                     const QString &filePath, const QJsonObject &fields); // json-boundary: asset upload metadata

// The tasks of one controller. Receiver thread only. Delivered tasks are
// dropped on the next add(), never inside their own callback. clear() and
// the destructor silence every pending delivery.
class HostTasks final {
public:
    void add(nodetool::Task task) {
        std::erase_if(m_tasks, [](const nodetool::Task &t) { return !t.pending(); });
        m_tasks.push_back(std::move(task));
    }
    void clear() { std::exchange(m_tasks, {}); }

private:
    std::vector<nodetool::Task> m_tasks;
};

} // namespace nodetool::node_editor
