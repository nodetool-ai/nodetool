#pragma once

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/messages.h"

#include <nodetool/documents/documents.h>
#include <nodetool/rows/rows.h>
#include <nodetool/secrets/secrets.h>
#include <nodetool/settings/settings.h>

#include <nlohmann/json.hpp>

#include <chrono>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// The client side of the NodeTool daemon (docs/plans/native-apps/daemon.md,
// sections 3, 4.10, 6.2 and 11.2). An app composes these in place of the
// in-process Datastore and its local backends. Qt-free.
namespace nodetool::daemon {

// Immutable after connect.
struct ConnectOptions {
    // The SQLite database. Its folder is the data folder the daemon owns.
    std::filesystem::path database;
    std::string userId = "1";
    // hello.client.name and hello.app.name. Every S1 client is trusted.
    std::string appName = "nodetool";
    // A mini app (5.3): its manifest.json and its id. Empty: a trusted
    // session. The hello carries the path and the SHA-256 of the file as
    // connect reads it, and the daemon takes the grants from the file. After a
    // manifest reload the host calls `session.updateManifest {manifestHash}`.
    // A reconnect repeats the hash of connect, so the host connects again
    // after a reload that follows a lost connection.
    std::filesystem::path appManifest;
    std::string appId;
    std::string appVersion;
    // Version of the shipped nodetool-daemon binary (semver, e.g. "0.2.2").
    // Used for section 6.5 upgrade handoff (`retire`). Empty defaults to "0.2.2".
    std::string daemonVersion;
    // The connection's editing instance, 32 lowercase hex. Generated when empty.
    std::string instanceId;
    std::string projectId;
    // Capabilities the app needs. A missing one fails connect with Unsupported.
    std::vector<std::string> want;
    // false: connect only to a daemon that already runs.
    bool startOnDemand = true;
    // Empty: NODETOOL_DAEMON_PATH, then `nodetool-daemon` beside this
    // executable, then ../Helpers/nodetool-daemon of a macOS bundle.
    std::filesystem::path daemonPath;
    // Arguments after `serve --database <path> --status <fd>`, for tests.
    std::vector<std::string> daemonArgs;
    std::chrono::milliseconds startTimeout{10000};
    int maxLaunches = 5;
    // Client-side deadlines (4.7).
    std::chrono::milliseconds requestTimeout{30000};
    std::chrono::milliseconds saveTimeout{60000};
};

// One response: the header's `result` and the payload bytes.
struct Reply {
    nlohmann::json result;
    Bytes payload;
};

struct CallOptions {
    Priority priority = Priority::Default;
    // 0: the default deadline of the method.
    std::chrono::milliseconds timeout{0};
    // Capabilities the active daemon connection must advertise right before
    // sending (initial send and every reconnect retry). Missing capability on
    // an unsent call fails with Unsupported (subject = capability); missing
    // capability when retrying a previously transmitted write fails with
    // Offline ("outcome_unknown").
    std::vector<std::string> requireCapabilities = {};
    // The generation from this Client. Fail if disconnected or replaced, and
    // never replay after a disconnect. An unsent call reports "connection_changed".
    std::optional<std::uint64_t> connectionGeneration = std::nullopt;
};

// Guarded read-only SQL query request over `sql.query` (sql.v1).
struct SqlQueryRequest {
    std::string sql = {};
    // Positional bind parameters (JSON array). Values may be null, boolean,
    // integer, real, string, or `{"$blob": "<base64>"}`.
    nlohmann::json params = nlohmann::json::array();
    // Optional active transaction id from `sql.tx.begin`. Empty runs on the read lane.
    std::string txId = {};
    // Optional database selector ("main" or "vectors"). Empty defaults to "main".
    std::string database = {};
};

// Decoded `sql.query` result: column metadata and row arrays.
struct SqlQueryResult {
    std::vector<std::string> columns;
    std::vector<std::vector<nlohmann::json>> rows;
};

// Counters for tests and diagnostics. A snapshot.
struct ClientStats {
    std::uint64_t connects = 0;        // successful handshakes
    std::uint64_t launches = 0;        // daemon processes this client started
    std::uint64_t resubscribes = 0;    // subscriptions replaced after a `prev` mismatch
    std::uint64_t openIds = 0;         // request ids that hold credit now, timed-out ones included
    std::uint64_t waiting = 0;         // requests held back by the credits
    std::uint64_t subscriptions = 0;   // daemon subscriptions this client holds
};

// One connection to the daemon of one database, shared by the service
// backends and the graph runner.
//
// Thread-safe: one mutex in State guards the pending map, the outbound queue,
// the credit counters, the subscription table and the remembered cursors. The
// IO thread, owned by State, reads frames and completes operations. No
// completion and no watcher callback runs under the mutex. Held by shared_ptr
// because the backends share one connection (11.2).
class Client {
public:
    // Discovery and on-demand start (6.2). Blocks for up to startTimeout, so
    // call it on a worker thread. Errors follow D2: Busy with the other
    // database as subject, ServerOwnsFolder with the base URL as subject,
    // SchemaMismatch, Unsupported, Offline when no daemon starts.
    static Result<std::shared_ptr<Client>> connect(ConnectOptions options);

    ~Client();
    Client(const Client&) = delete;
    Client& operator=(const Client&) = delete;

    // One request (4.4). The Op completes on the IO thread. A payload above
    // welcome.limits.maxPayloadBytes fails locally with Invalid ("too_large").
    // After a lost connection the client reconnects and repeats reads and
    // documents.save. It sends assets.import again once, with the same
    // handle: `not_found` on that repeat ends with Offline and the subject
    // "not_applied". Any other write ends with Offline and the subject
    // "outcome_unknown" (4.10). After a bad frame, a response header that
    // does not parse or EOF inside a frame, a sent request ends with Internal
    // and the subject "protocol" and is not sent again (4.2). Dropping the Op
    // sends `cancel`.
    Op<Reply> call(std::string method, nlohmann::json params = nlohmann::json::object(), Bytes payload = {},
                   CallOptions options = {});

    // Current physical connection generation, or 0 while disconnected.
    [[nodiscard]] std::uint64_t connectionGeneration() const;
    // The selected generation must also pin requests that persist the draft.
    // Success replaces the draft's references or releases them, respectively.
    Op<Reply> registerDraftAssets(std::uint64_t generation, std::string draftId, std::string kind, Bytes document);
    Op<Reply> releaseDraftAssets(std::uint64_t generation, std::string draftId);

    // Typed helper for `sql.query` (sql.v1), reusing `call()`. Queries without
    // `txId` are retried on reconnect; queries with `txId` fail with Offline
    // ("outcome_unknown") if the connection drops while in flight.
    Op<SqlQueryResult> sqlQuery(SqlQueryRequest request, CallOptions options = {});

    // The pass-through of 7.3 for settings::module: the procedure is the
    // method, the input the request payload, the reply the response payload.
    // Holds the shared state, never this object.
    ModuleCall moduleCall() const;

    // One watcher of the change feed. Watchers with one (kind, id) filter share
    // one daemon subscription, and the cursor rules of 4.6 close the gap
    // between a load and this call. `id` empty: every row of the kind. Events
    // reach `fn` only through `on`. A kind-wide resync has an empty id.
    Subscription watch(std::string kind, std::string id, std::shared_ptr<Receiver> on,
                       std::function<void(const wire::ChangeEvent&)> fn);

    // The welcome of the current connection.
    wire::Welcome welcome() const;
    bool supports(std::string_view capability) const;
    // hello.instance: the default writer of this client's writes.
    std::string_view instanceId() const noexcept;
    std::string_view userId() const noexcept;
    const std::filesystem::path& database() const noexcept;
    // True on the thread that completes operations. Op::wait there never returns.
    bool onIoThread() const noexcept;
    // Shared single-thread worker lane owned by this Client for off-IO-thread document
    // and file staging I/O (shut down cleanly in Client::shutdown()). Returns null after shutdown.
    std::shared_ptr<Lane> workLane() const;
    ClientStats stats() const;

    // Fails every pending Op with Cancelled, sends goodbye, closes the socket
    // and joins the IO thread before the deadline. On the IO thread it requests
    // the stop and returns without a join. Idempotent.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    struct State;
    explicit Client(std::shared_ptr<State> state);

private:
    friend struct RawClientAdapter makeRawAdapter(const Client& client);
    // Shared with the IO thread, moduleCall() closures and watcher lifetimes,
    // which can outlive this object.
    std::shared_ptr<State> m_state;
};

// Documents over the daemon. `work` runs the codecs of loadAs and saveAs.
// Null: the backend owns one worker.
std::shared_ptr<documents::Documents> openDocuments(std::shared_ptr<Client> client, documents::DocumentGrants grants,
                                                    std::shared_ptr<Lane> work = nullptr);
// The wire name of a row kind, as welcome.grants.rows names it (5.1).
std::string_view rowKindName(rows::Kind kind) noexcept;
// Rows over the daemon.
std::shared_ptr<rows::Rows> openRows(std::shared_ptr<Client> client, rows::RowGrants grants);
// Secrets over the daemon (7.4). list() merges the stored names with
// `knownSecretNames`. check() reads the value and runs `checker` in the app.
// The daemon serves secrets.v1 from S3: before that every call is Unsupported.
std::shared_ptr<Secrets> openSecrets(std::shared_ptr<Client> client, std::vector<std::string> knownSecretNames,
                                     SecretChecker checker = {});

// The document versions of 7.1 as the read module's JSON.
Op<Bytes> documentVersions(Client& client, documents::DocumentKind kind, std::string id);

// Generic atomic row + staged file write request over `rows.write` (store.generic.v1).
struct RowsWriteRequest {
    // Non-empty enables idempotent replay and safe reconnect retry.
    std::string mutationId;
    // Empty defaults to the session's hello.instance.
    std::string writerId;
    nlohmann::json ops = nlohmann::json::array();
    nlohmann::json files = nlohmann::json::array();
    nlohmann::json events = nlohmann::json::array();
};

struct RowsWriteReply {
    bool replayed = false;
    nlohmann::json results = nlohmann::json::array();
};

// Executes one atomic `rows.write` batch. Requests with a non-empty mutationId
// are retried on reconnect; requests without a mutationId fail with
// Offline ("outcome_unknown") if the connection drops while in flight.
Op<RowsWriteReply> rowsWrite(Client& client, RowsWriteRequest request, CallOptions options = {});

// Free-function wrapper for `Client::sqlQuery` (sql.v1).
Op<SqlQueryResult> sqlQuery(Client& client, SqlQueryRequest request, CallOptions options = {});

} // namespace nodetool::daemon
