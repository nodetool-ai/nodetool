#pragma once
// Injected server calls for controllers that moved to EditorRpc (A4 and A6 of
// docs/plans/native-apps/node-editor-migration.md), and the set of tasks that
// deliver their replies.

#include "EditorHost.h"
#include "RowJson.h"

#include <nodetool/core/result.h>

#include <QJsonValue> // json-boundary: tRPC and REST wire values

#include <functional>
#include <memory>
#include <utility>
#include <vector>

namespace nodetool::node_editor {

// A tRPC query (mutation false) or mutation. Completes on a session thread.
using TrpcCall = std::function<nodetool::Op<QJsonValue>(const QString &procedure, const QJsonValue &input, bool mutation)>; // json-boundary: tRPC wire values
// A REST call to a path on the session's server. Completes with the body.
using RestCall = std::function<nodetool::Op<QByteArray>(const QByteArray &method, const QString &path, const QByteArray &body)>;

// Calls that hold the host weakly. A closed host fails each call with Errc::Cancelled.
inline TrpcCall trpcCall(const std::shared_ptr<EditorHost> &host) {
    if (!host) { return {}; }
    std::weak_ptr<EditorHost> weak = host;
    return [weak](const QString &procedure, const QJsonValue &input, bool mutation) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
        auto live = weak.lock();
        if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
        return mutation ? live->rpc().mutate(procedure, input) : live->rpc().query(procedure, input);
    };
}
inline RestCall restCall(const std::shared_ptr<EditorHost> &host) {
    if (!host) { return {}; }
    std::weak_ptr<EditorHost> weak = host;
    return [weak](const QByteArray &method, const QString &path, const QByteArray &body) -> nodetool::Op<QByteArray> {
        auto live = weak.lock();
        if (!live) { return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
        return live->rpc().rest(method, path, body);
    };
}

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
