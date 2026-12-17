#pragma once

#include <nodetool/datastore/datastore.h>
#include <nodetool/documents/documents.h>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nodetool::documents::local {

// Whether the database has the table and required columns local writes need
// (document_mutations including left_file_json).
bool hasLocalWriteSchema(const std::filesystem::path& database);

// Immutable after open. Standalone convenience options for opening LocalDocuments
// with its own internally-owned Datastore.
struct LocalOptions {
    std::filesystem::path database;           // the NodeTool SQLite database of the data folder
    std::vector<std::uint8_t> writeBytecode;  // the write instance of documents. Empty: local writes are off.
    std::string writeManifest;
    std::size_t writeHeapBytes = std::size_t(512) << 20U;
    // The project folders the write instance may write.
    std::vector<std::filesystem::path> projectFolders;
    // Optional 32-hex instance identifier. Auto-generated when empty.
    std::string instanceId;
    // Application name written to `<dbDir>/writer.lock` for lock contention diagnostics.
    std::string appName = "nodetool";
    // Optional external work lane for codec jobs. When null, LocalDocuments creates its own.
    std::shared_ptr<Lane> work;
};

// Immutable after open. Options for composing LocalDocuments onto a shared app-level Datastore.
struct LocalDocumentsOptions {
    DocumentGrants grants;
    // Optional external work lane for codec jobs. When null, LocalDocuments creates its own.
    std::shared_ptr<Lane> work;
};

// Immutable filter for in-process LocalDocuments::watch() subscriptions.
struct WatchFilter {
    std::optional<DocumentKind> kind;
    std::string projectId;
    std::string documentId;
};

using WatchCallback = std::function<void(const DocumentEvent&)>;
using WriteStats = nodetool::datastore::LaneStats;

// A first start in local mode: creates the database at options.database when
// it is missing and applies every pending migration, through the migrate
// procedure of the write module. Answers the number of migrations applied.
// Needs writeBytecode. Blocks until the migrations end. Worker threads only.
Result<std::size_t> migrateDatabase(const LocalOptions& options);

// Documents on the local Datastore WriteLane: load and save through the write
// instance of the documents module, publishing and subscribing to in-process
// change notifications through Datastore::changes().
// A save forwards its mutationId, so a replay of a committed save answers with
// the stored result (replayed).
// Thread-safe: m_shared->mutex guards mutable grants and shutdown flag; Datastore
// is independently thread-safe.
class LocalDocuments final : public Documents {
public:
    // Borrows a shared app-level Datastore. Shutting down or destroying this
    // LocalDocuments does not shut down `store`.
    // Invalid when `store` is null or `options.grants.ownerId` is empty.
    static Result<std::unique_ptr<LocalDocuments>> open(std::shared_ptr<datastore::Datastore> store,
                                                        LocalDocumentsOptions options);
    static Result<std::unique_ptr<LocalDocuments>> open(std::shared_ptr<datastore::Datastore> store,
                                                        DocumentGrants grants, std::shared_ptr<Lane> work = nullptr);

    // Standalone convenience overload: opens an internally-owned Datastore.
    // Invalid without grants.ownerId. NotFound when the database is missing.
    // Busy ("writer_locked") when another app or process holds `<dbDir>/writer.lock`.
    static Result<std::unique_ptr<LocalDocuments>> open(LocalOptions options, DocumentGrants grants);

    struct Shared;
    explicit LocalDocuments(std::shared_ptr<Shared> shared, std::shared_ptr<Lane> work = nullptr);
    ~LocalDocuments() override;
    LocalDocuments(const LocalDocuments&) = delete;
    LocalDocuments& operator=(const LocalDocuments&) = delete;

    // Calls a procedure of the write instance (such as settings.*). The returned
    // callable holds internal shared state, never this facade. When local writes
    // are off, it fails with their refusal.
    std::function<Op<Bytes>(std::string procedure, std::string input, Priority priority)> writeCaller() const;

    const std::shared_ptr<datastore::Datastore>& datastore() const noexcept;

    Op<DocumentEnvelope> load(DocumentKind kind, std::string id, Priority p = Priority::Interactive) override;
    Op<DocumentEnvelope> create(DocumentKind kind, Bytes input) override;
    Op<SaveResult> save(SaveRequest request) override;
    Op<void> remove(DocumentKind kind, std::string id) override;
    // Runs the module's versions.<call> procedure. Unsupported when the bundle lacks it.
    Op<Bytes> workflowVersions(VersionCall call, Bytes input) override;

    // Subscribes to in-process changes on Datastore::changes(), filtering by
    // WatchFilter and DocumentGrants, delivering DocumentEvents via Receiver.
    Subscription watch(WatchFilter filter, std::shared_ptr<Receiver> on, WatchCallback fn);
    Subscription watch(DocumentKind kind, std::string id, std::shared_ptr<Receiver> on,
                       std::function<void(const DocumentEvent&)> fn) override;

    std::string_view backend() const noexcept override;
    bool holdsWriterLock() const;
    std::string_view instanceId() const noexcept override;
    DocumentGrants grants() const override;
    void setProject(std::string projectId) override;
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override;

protected:
    std::shared_ptr<Lane> codecLane() const override { return m_work; }
    std::function<Op<SaveResult>(SaveRequest)> saver() const override;

private:
    // Shared with saver(), writeCaller(), and in-flight op guards; watch() callbacks hold only weak_ptr<Shared>.
    std::shared_ptr<Shared> m_shared;
    // Shared with codec jobs, which can outlive this facade.
    std::shared_ptr<Lane> m_work;
    bool m_ownsWork = true;
};

// Free-function open overloads matching local::open(...) usage.
inline Result<std::unique_ptr<LocalDocuments>> open(std::shared_ptr<datastore::Datastore> store,
                                                    LocalDocumentsOptions options) {
    return LocalDocuments::open(std::move(store), std::move(options));
}

inline Result<std::unique_ptr<LocalDocuments>> open(LocalOptions options, DocumentGrants grants) {
    return LocalDocuments::open(std::move(options), std::move(grants));
}

} // namespace nodetool::documents::local
