#pragma once
// The editor's asynchronous helper for server calls that have no domain
// interface yet (D7 of docs/plans/native-apps/node-editor-migration.md). Each
// procedure that goes through it is one still to move to a library.

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/session/session.h>

#include <QByteArray>
#include <QJsonObject> // json-boundary: tRPC and REST wire values
#include <QJsonValue>  // json-boundary: tRPC and REST wire values
#include <QString>
#include <QUrl>

#include <chrono>
#include <cstddef>
#include <memory>

namespace nodetool::net {
class EgressPolicy;
}
class EditorRpcTest;

namespace nodetool::node_editor {

// Thread-safe: every call may come from any thread; the session and the lane
// synchronize internally, and EditorRpc keeps no other mutable state.
//
// Ownership: EditorHost owns it. It shares the ServerSession with the host's
// other services and owns one Lane that reads upload files. Completions run
// on session threads, so callers deliver them with
// Op::then(receiver, ...). shutdown() joins the lane; the destructor calls it.
class EditorRpc final {
public:
    // The editor's client header on REST and upload calls. tRPC calls go
    // through ServerSession::callTrpc, which sends the session's header.
    static constexpr const char *kClientHeader = "nodetool-node-editor/1";
    // Largest buffered REST reply, as the Qt client capped it.
    static constexpr std::size_t kMaxResponseBytes = std::size_t{32} << 20U;

    // A null session is local mode: every call fails with Errc::Unsupported.
    explicit EditorRpc(std::shared_ptr<nodetool::session::ServerSession> session);
    ~EditorRpc();
    EditorRpc(const EditorRpc &) = delete;
    EditorRpc &operator=(const EditorRpc &) = delete;

    // tRPC query and mutation. `input` is an object or null (sent as {}).
    // Completes with `result.data`; a tRPC error maps to nodetool::Error.
    nodetool::Op<QJsonValue> query(const QString &procedure, const QJsonValue &input = {});
    nodetool::Op<QJsonValue> mutate(const QString &procedure, const QJsonValue &input = {});

    // A REST call to `path` (starting with "/") on the session's server.
    // `method` is GET or POST. Completes with the body of a 2xx reply.
    nodetool::Op<QByteArray> rest(const QByteArray &method, const QString &path, const QByteArray &body = {});

    // A GET of an absolute https:// URL off the session's server, such as a
    // signed storage URL, without credentials: no session header, no extra
    // header and no token. It uses its own public-https egress policy, never
    // the session's, so it refuses loopback, private and link-local hosts and
    // resolved peers. It follows no redirect and fails when the body exceeds
    // `maxBytes`.
    nodetool::Op<QByteArray> fetchExternal(const QString &url, qsizetype maxBytes);

    // A multipart POST to `path` with the file at `filePath` as part "file"
    // and `json` as part "json". Completes with the body of a 2xx reply.
    nodetool::Op<QByteArray> upload(const QString &path, const QString &filePath, const QJsonObject &json);

    nodetool::ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline =
                                          std::chrono::steady_clock::now() + std::chrono::seconds(2));

    // Maps an HTTP status of a REST reply to an error. Public for tests.
    static nodetool::Error httpError(int status, const QByteArray &body);

private:
    // The test serves on loopback over http.
    friend class ::EditorRpcTest;
    // fetchExternal after the URL check, with `egress` in place of the public
    // policy. Refuses a null policy.
    nodetool::Op<QByteArray> fetchExternalWith(const QUrl &url, qsizetype maxBytes,
                                               std::shared_ptr<const nodetool::net::EgressPolicy> egress);
    nodetool::Op<QJsonValue> trpc(const QString &procedure, const QJsonValue &input, bool mutation);
    nodetool::Op<QByteArray> send(QByteArray method, QString path, QByteArray body, QByteArray contentType,
                                  QString filePath, QJsonObject json);

    // Shared with the host's other services.
    const std::shared_ptr<nodetool::session::ServerSession> m_session;
    // Owned. Shared with queued jobs, which hold it only while they run.
    const std::shared_ptr<nodetool::Lane> m_lane;
};

// The file name for a multipart Content-Disposition header, without CR, LF, quotes or backslashes.
QByteArray multipartFilename(const QString& fileName);

} // namespace nodetool::node_editor
