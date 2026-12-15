#pragma once
#include <QObject>
#include <QHash>
#include <QJsonObject> // json-boundary: tRPC and REST wire values
#include <QJsonValue> // json-boundary: tRPC and REST wire values
#include <QVariantList>
#include <functional>
#include <memory>
#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>
namespace nodetool::node_editor {
class EditorHost;
// The resource pickers' server reads (A2 of
// docs/plans/native-apps/node-editor-migration.md). Workflows and assets come
// from Rows. Applications, collections, fonts, entity search and model
// constraints go to an injected call (EditorRpc), and a new folder to
// POST /api/assets. Without a host each request fails with "Connect to a
// server".
//
// UI thread only. Completions arrive on the UI thread through m_receiver.
class ResourcePickerController final : public QObject {
 Q_OBJECT
public:
 // "GET" a tRPC query, "POST" a mutation, "REST" a JSON POST to a path.
 using Call = std::function<nodetool::Op<QJsonValue>(const QByteArray& method, const QString& name, const QJsonObject& input)>; // json-boundary: tRPC and REST wire values
 explicit ResourcePickerController(QObject* parent = nullptr);
 // Cancels every request and emits cleared(). Null leaves no services.
 void setHost(const std::shared_ptr<EditorHost>& host);
 // The seam setHost uses. Tests pass nodetool_rows_fake and a scripted call.
 void setServices(std::shared_ptr<nodetool::rows::Rows> rows, Call call);
 // Bundled portable families followed by installed system families, matching
 // packages/timeline/src/fonts/list-node.ts for local mode `fonts.list`.
 static QJsonObject localFontsReply(); // json-boundary: tRPC fonts.list reply
 Q_INVOKABLE void workflows(const QString& key, const QString& cursor = {});
    Q_INVOKABLE void verifyAsset(const QString& key, const QString& id);
    Q_INVOKABLE void createFolder(const QString& key, const QString& parentId, const QString& name);
    Q_INVOKABLE void mediaConstraints(const QString& key, bool video, const QString& provider, const QString& id);
    Q_INVOKABLE void remaining(const QString& key, const QString& kind, const QString& projectId = "default");
 Q_INVOKABLE void collections(const QString& key);
 // The apps an App node can run, as AppLoader's applications.list. Emits listed() with no cursor.
 Q_INVOKABLE void applications(const QString& key);
 Q_INVOKABLE void verifyWorkflow(const QString& key, const QString& id);
 Q_INVOKABLE void cancel(const QString& key);
 // Fails every list or check that waits for a host, as when the host does not open.
 void failWaiting(const QString& message);
 // A Connect with a server (`coming`) makes lists and checks wait for its host. Without one,
 // and after a failed host, they fail at once until the next Connect.
 void expectHost(bool coming);
signals:
 void cleared();
 void listed(QString key, QVariantList resources, QString nextCursor);
    void folderCreated(QString key);
    void constraintsListed(QString key, QVariantMap constraints);
    void remainingListed(QString key, QVariantList rows);
 void collectionsListed(QString key, QVariantList collections);
 void verified(QString key, QString id, bool available);
 void failed(QString key, QString message);
private:
 struct RemainingPages;
 // Runs `op` for `key`, replacing its earlier request, and delivers it while it is current.
 template<class T> void run(const QString& key, nodetool::Op<T> op, std::function<void(nodetool::Result<T>)> done);
 void remainingFolderPage(std::shared_ptr<RemainingPages> state, const QString& cursor);
 void remainingEntityPage(std::shared_ptr<RemainingPages> state, const QString& cursor);
 // A tRPC query through the call. `done` gets the data (an array as {"models": [...]})
 // and 200, or {} and 404 for a missing or refused target.
 void query(const QString& key, const QString& procedure, const QJsonObject& input, std::function<void(QJsonObject, int)> done); // json-boundary: tRPC wire values
 bool ready(const QString& key, std::function<void()> retry = {});
 // Shared with the host. Null without one.
 std::shared_ptr<nodetool::rows::Rows> m_rows;
 Call m_call;
 QHash<QString, quint64> m_serials;
 quint64 m_next = 0;
 std::shared_ptr<nodetool::qt::Receiver> m_receiver = nodetool::qt::Receiver::create(this);
 // In-flight requests by key. Declared after m_receiver, so destroyed first.
 QHash<QString, std::shared_ptr<nodetool::Task>> m_tasks;
 // Lists and checks asked for before the host arrives, by key. setServices runs them.
 QHash<QString, std::function<void()>> m_pending;
 // True between a Connect with a server and the arrival or failure of its host.
 bool m_hostComing = false;
};
}
