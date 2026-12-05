#pragma once
// Loads the source a Workflow or App node runs (A2 of
// docs/plans/native-apps/node-editor-migration.md): a workflow through
// Documents::load(Workflow), an app through EditorRpc's applications.get.
#include <QHash>
#include <QJsonObject> // json-boundary: workflow and application bodies
#include <QJsonValue>  // json-boundary: tRPC wire values
#include <QObject>
#include <QString>
#include <functional>
#include <memory>
#include <vector>
#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>
#include <nodetool/qt/receiver.h>

namespace nodetool::node_editor {
class EditorHost;

// UI thread only. Completions arrive on the UI thread through m_receiver.
// Owned by its EditorWindow. A load asked for before the host arrives runs
// when setHost delivers it; a null host drops the waiting loads, and every
// replacement drops the loads in flight without calling them back.
class ChildSourceLoader final : public QObject {
    Q_OBJECT
public:
    // A tRPC query on the host's server: procedure and input to `result.data`.
    using Query = std::function<nodetool::Op<QJsonValue>(const QString &procedure, const QJsonObject &input)>; // json-boundary: tRPC wire values
    using Done = std::function<void(nodetool::Result<QJsonObject>)>; // json-boundary: workflow and application bodies

    explicit ChildSourceLoader(QObject *parent = nullptr);
    void setHost(const std::shared_ptr<EditorHost> &host);
    // The seam setHost uses. Tests pass nodetool_documents_fake.
    void setServices(std::shared_ptr<nodetool::documents::Documents> documents, Query query);

    // The stored workflow `id`. It fails with Errc::Corrupt unless the body
    // names `id` and holds a graph.
    void workflow(const QString &id, Done done);
    // The app `id` as applications.get answers. An empty answer fails with Errc::NotFound.
    void application(const QString &id, Done done);
    // Fails every waiting load with Errc::Offline and `message`, as when the host does not open.
    void failWaiting(const QString &message);
    // A Connect with a server (`coming`) makes loads wait for its host. Without one, and
    // after a failed host, they fail at once with Errc::Offline until the next Connect.
    void expectHost(bool coming);

private:
    template<class T> void run(nodetool::Op<T> op, std::function<void(nodetool::Result<T>)> done);

    // Shared with the host. Null without one.
    std::shared_ptr<nodetool::documents::Documents> m_documents;
    Query m_query;
    struct Waiting {
        std::function<void()> load;
        Done done;
    };
    // Loads asked for without a host, in order.
    std::vector<Waiting> m_waiting;
    // True between a Connect with a server and the arrival or failure of its host.
    bool m_hostComing = false;
    quint64 m_epoch = 0;
    quint64 m_nextTask = 0;
    std::shared_ptr<nodetool::qt::Receiver> m_receiver = nodetool::qt::Receiver::create(this);
    // In-flight loads by serial. Declared after m_receiver, so destroyed first.
    QHash<quint64, std::shared_ptr<nodetool::Task>> m_tasks;
};

} // namespace nodetool::node_editor
