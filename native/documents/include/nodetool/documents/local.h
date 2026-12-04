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

// Whether the database has the table and required columns local writes need
// (document_mutations including left_file_json).
bool hasLocalWriteSchema(const std::filesystem::path& database);

// Immutable after open.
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
// of the documents module. Holds an exclusive advisory lock on `<dbDir>/writer.lock`
// for the lifetime of the WriteLane (released strictly after SQLite closes).
// A save forwards its mutationId, so a replay of a committed save answers with
// the stored result (replayed). create and remove are not in this version.
// Thread-safe: mutex guards mutable grants and shutdown flag; WriteLane is thread-safe.
class LocalDocuments final : public Documents {
public:
    // Invalid without grants.ownerId. NotFound when the database is missing.
    // Busy ("writer_locked") when another app or process holds `<dbDir>/writer.lock`.
    static Result<std::unique_ptr<LocalDocuments>> open(LocalOptions options, DocumentGrants grants);

    struct Shared;
    explicit LocalDocuments(std::shared_ptr<Shared> shared, std::shared_ptr<Lane> work = nullptr);
    LocalDocuments(std::shared_ptr<WriteLane> writes, Error refusal, DocumentGrants grants, std::string instanceId,
                   std::shared_ptr<Lane> work = nullptr);
    ~LocalDocuments() override;
    LocalDocuments(const LocalDocuments&) = delete;
    LocalDocuments& operator=(const LocalDocuments&) = delete;

    // Calls a procedure of the write instance (such as settings.*). The returned
    // callable holds internal shared state, never this facade. When local writes
    // are off, it fails with their refusal.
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
    bool holdsWriterLock() const;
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
    std::shared_ptr<Lane> m_work;
    bool m_ownsWork = true;
};

} // namespace nodetool::documents::local
