#pragma once

#include <nodetool/documents/documents.h>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace nodetool::documents::local {

// Active single-writer ownership mode of LocalDocuments.
enum class BackendMode : std::uint8_t {
    Local,    // Offline: owns `<dataDir>/writer.lock` and local SQLite WriteLane.
    Server,   // Online: routes to verified local server over loopback; SQLite untouched.
    Refused,  // Local writes disabled or refused (schema mismatch, older server, no bytecode).
};

// What the older-server probe found.
enum class ServerProbe : std::uint8_t {
    NoServer,         // nothing answered on the port
    ChangeLogServer,  // a server that reads change_log answered
    OlderServer,      // a server without change_log answered: local writes stay off
};

// GET /ready on 127.0.0.1:`port`, with `timeout` for the connect and the
// reply. A reply without `x-nodetool-change-log: 1` is an older server.
ServerProbe probeLocalServer(std::uint16_t port, std::chrono::milliseconds timeout);

// Whether the database has the tables local writes need: document_mutations
// and change_log, with the change_log trigger of each kind table.
// It counts the triggers and does not compare their text.
bool hasLocalWriteSchema(const std::filesystem::path& database);

// Immutable after open.
struct LocalOptions {
    std::filesystem::path database;           // the NodeTool SQLite database of the data folder
    std::vector<std::uint8_t> writeBytecode;  // the write instance of documents. Empty: local writes are off.
    std::string writeManifest;
    std::size_t writeHeapBytes = std::size_t(512) << 20U;
    // The project folders the write instance may write.
    std::vector<std::filesystem::path> projectFolders;
    // The configured local server. Nonzero: probed at open. When it matches
    // `<dataDir>/server.instance.json`, writes route over loopback to the server.
    // An older server without change_log keeps local writes off (ServerOwnsFolder).
    std::uint16_t localServerPort = 0;
    // Optional loopback base URL of the local server (e.g. "http://127.0.0.1:7777").
    // Overrides localServerPort when non-empty. Non-loopback URLs are refused.
    std::string localServerBaseUrl;
    // Optional bearer token used when routing requests to the local server.
    std::string serverToken;
    // Timeout for the loopback /ready probe during open() and live transitions.
    std::chrono::milliseconds probeTimeout{500};
    // Enforce single-writer ownership via `<dataDir>/writer.lock` and loopback server routing.
    bool requireSingleWriter = true;
    // Automatic background probe interval for live Local <-> Server ownership transitions.
    // Set to 0ms to disable background polling (reprobe() and reactive server-loss failover still run).
    std::chrono::milliseconds pollInterval{1000};
    // Default deadline budget for draining pending writes and settling a live ownership transition.
    std::chrono::milliseconds transitionTimeout{5000};
    // Bounded retry window when acquiring writer.lock during a Server -> Local transition.
    std::chrono::milliseconds lockRetryTimeout{1000};
    // Optional notification invoked outside internal locks whenever BackendMode changes.
    // Must not call shutdown() or reprobe() synchronously on the same LocalDocuments instance.
    std::function<void(BackendMode)> onModeChanged;
};

// Immutable snapshot from write guest startup.
struct WriteStats {
    double startMs = 0;
    std::size_t heapBytes = 0;
};

// A first start in local mode: creates the database at options.database when
// it is missing and applies every pending migration, through the migrate
// procedure of the write module. Answers the number of migrations applied.
// Needs writeBytecode. Blocks until the migrations end. Worker threads only.
Result<std::size_t> migrateDatabase(const LocalOptions& options);

class WriteLane;

// Documents on the local Write lane: load and save through the write instance
// of the documents module. A save forwards its mutationId, so a replay of a
// committed save answers with the stored result (replayed).
// create and remove are not in this version.
// Thread-safe: grants mutex guards mutable projectId, and lanes are thread-safe.
class LocalDocuments final : public Documents {
public:
    // Invalid without grants.ownerId. NotFound when the database is missing.
    static Result<std::unique_ptr<LocalDocuments>> open(LocalOptions options, DocumentGrants grants);

    struct Shared;
    explicit LocalDocuments(std::shared_ptr<Shared> shared);
    LocalDocuments(std::shared_ptr<WriteLane> writes, Error refusal, DocumentGrants grants, std::string instanceId);
    ~LocalDocuments() override;
    LocalDocuments(const LocalDocuments&) = delete;
    LocalDocuments& operator=(const LocalDocuments&) = delete;

    // Calls a procedure of the write instance (such as settings.*). The returned
    // callable holds the Write lane, never this facade. When local writes are off,
    // it fails with their refusal.
    std::function<Op<Bytes>(std::string procedure, std::string input, Priority priority)> writeCaller() const;

    Op<DocumentEnvelope> load(DocumentKind kind, std::string id, Priority p = Priority::Interactive) override;
    Op<DocumentEnvelope> create(DocumentKind kind, Bytes input) override;
    Op<SaveResult> save(SaveRequest request) override;
    Op<void> remove(DocumentKind kind, std::string id) override;
    Subscription watch(DocumentKind, std::string, std::shared_ptr<Receiver>,
                       std::function<void(const DocumentEvent&)>) override {
        return {};
    }

    std::string_view backend() const noexcept override;
    BackendMode mode() const noexcept;
    bool holdsWriterLock() const;
    // Monotonic generation incremented on every live backend ownership transition.
    std::uint64_t transitionEpoch() const noexcept;
    // Probes `<dataDir>/server.instance.json` and loopback `/ready`, executing a serialized
    // live Local <-> Server transition if folder ownership changed. Flushes and settles
    // in-flight local autosaves before releasing writer.lock (Local -> Server), or settles
    // and replays ambiguous server requests onto local SQLite (Server -> Local).
    Result<BackendMode> reprobe(std::chrono::steady_clock::time_point deadline);
    Result<BackendMode> reprobe();
    std::string_view instanceId() const noexcept override;
    DocumentGrants grants() const override;
    void setProject(std::string projectId) override;
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override;

protected:
    std::shared_ptr<Lane> codecLane() const override { return m_work; }
    std::function<Op<SaveResult>(SaveRequest)> saver() const override;

private:
    // Shared with saver() and writeCaller(), whose operations can outlive this facade.
    std::shared_ptr<Shared> m_shared;
    // Shared with codec jobs, which can outlive this facade.
    std::shared_ptr<Lane> m_work = std::make_shared<Lane>(1);
};

} // namespace nodetool::documents::local
