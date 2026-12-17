#include "WorkerFleetBinding.h"

#include <nodetool/qt/receiver.h>
#include <nodetool/secrets/secrets.h>

#include <QJsonObject> // json-boundary: tRPC wire values

#include <utility>
#include <vector>

namespace nodetool::node_editor {
namespace {

// The receiver and the pending tasks of one binding. Owned by the fleet's
// injected functions and destroyed with them, on the fleet's thread.
struct FleetCalls {
    std::shared_ptr<nodetool::qt::Receiver> receiver;
    std::vector<nodetool::Task> tasks;

    void add(nodetool::Task task) {
        std::erase_if(tasks, [](const nodetool::Task &t) { return !t.pending(); });
        tasks.push_back(std::move(task));
    }
};

QString message(const nodetool::Error &error) { return QString::fromStdString(error.message); }

} // namespace

void bindWorkerFleet(workers::WorkerFleet &fleet, const std::shared_ptr<EditorHost> &host) {
    if (!host) {
        fleet.setApiKeyStore({});
        fleet.setTransport({});
        return;
    }
    auto calls = std::make_shared<FleetCalls>();
    calls->receiver = nodetool::qt::Receiver::create(&fleet);
    const std::weak_ptr<EditorHost> weak = host;
    workers::WorkerFleet::Transport transport =
        [calls, weak](const QString &procedure, const QJsonObject &input, bool mutation, workers::WorkerFleet::Reply reply) { // json-boundary: tRPC wire values
            auto live = weak.lock();
            if (!live) {
                reply({}, QStringLiteral("The server connection closed."));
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
    // Secrets::check reads only a stored key, so the candidate key is checked
    // over tRPC first and an older valid key stays until the new one passes.
    auto store = [calls, weak](const QString &name, const QString &value, workers::WorkerFleet::ApiKeyReply reply) {
        auto live = weak.lock();
        auto secrets = live ? live->secrets() : nullptr;
        if (!secrets) {
            reply(QStringLiteral("failed"));
            return;
        }
        calls->add(secrets->set(name.toStdString(), value.toStdString()).then(calls->receiver, [reply](nodetool::Result<void> done) {
            reply(done ? QStringLiteral("saved") : QStringLiteral("failed"));
        }));
    };
    fleet.setApiKeyStore([store, transport](const QString &name, const QString &value, bool verify, workers::WorkerFleet::ApiKeyReply reply) {
        if (!verify) {
            store(name, value, std::move(reply));
            return;
        }
        transport(QStringLiteral("settings.secrets.validate"), {{"key", name}, {"value", value}}, true, // json-boundary: tRPC wire values
                  [store, name, value, reply](const QJsonValue &data, const QString &error) { // json-boundary: tRPC reply decode
                      if (!error.isEmpty()) {
                          reply(QStringLiteral("failed"));
                      } else if (data.toObject()["status"] == "invalid") {
                          reply(QStringLiteral("rejected"));
                      } else {
                          store(name, value, reply);
                      }
                  });
    });
    fleet.setTransport(std::move(transport));
}

} // namespace nodetool::node_editor
