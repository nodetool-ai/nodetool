#include "nodetool/host/local/host.h"

#include <random>

namespace nodetool::host::local {

namespace {

template<class T> Op<T> unsupported(std::string_view what) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(Error{Errc::Unsupported, std::string(what) + " is not in the local backend yet", {}});
    return op;
}

// Thread-safe: stateless.
class LocalMedia final : public MediaStore {
public:
    Op<void> resolve(std::span<const MediaRef>, Priority) override { return unsupported<void>("media"); }
    Op<MediaLease> acquire(MediaRef, MediaRequest) override { return unsupported<MediaLease>("media"); }
    void prefetch(MediaRef, MediaRequest) override {}
    Subscription watchProgress(std::shared_ptr<Receiver>, std::function<void(const MediaProgress&)>) override {
        return {};
    }
};

// Thread-safe: m_work is a thread-safe lane, immutable after construction.
class LocalDocuments final : public Documents {
public:
    Op<DocumentEnvelope> load(DocumentKind, std::string, Priority) override { return unsupported<DocumentEnvelope>("documents"); }
    Op<DocumentEnvelope> create(DocumentKind, Bytes) override { return unsupported<DocumentEnvelope>("documents"); }
    Op<SaveResult> save(SaveRequest) override { return unsupported<SaveResult>("documents"); }
    Op<void> remove(DocumentKind, std::string) override { return unsupported<void>("documents"); }
    Subscription watch(DocumentKind, std::string, std::shared_ptr<Receiver>, std::function<void(const Change&)>) override {
        return {};
    }

protected:
    std::shared_ptr<Lane> codecLane() const override { return m_work; }
    std::function<Op<SaveResult>(SaveRequest)> saver() const override {
        return [](SaveRequest) { return unsupported<SaveResult>("documents"); };
    }

private:
    // Shared with codec jobs, which can outlive this facade.
    std::shared_ptr<Lane> m_work = std::make_shared<Lane>(1);
};

std::string newInstanceId() {
    std::random_device random;
    static constexpr char hex[] = "0123456789abcdef";
    std::string id;
    for (int i = 0; i < 32; ++i) id.push_back(hex[random() & 0xf]);
    return id;
}

} // namespace

struct LocalHost::Parts {
    LocalMedia media;
    LocalDocuments documents;
};

Result<std::unique_ptr<LocalHost>> LocalHost::open(LocalOptions options, Grants grants) {
    if (grants.ownerId.empty()) return Error{Errc::Invalid, "a local Host needs Grants::ownerId", "ownerId"};
    std::error_code error;
    if (!std::filesystem::is_regular_file(options.database, error)) {
        return Error{Errc::NotFound, "no NodeTool database at " + options.database.string(), "database"};
    }
    auto reads = ReadLane::open({std::move(options.readBytecode), std::move(options.readManifest),
                                 std::move(options.database), grants.ownerId, options.readHeapBytes});
    return std::make_unique<LocalHost>(std::move(grants), std::move(reads), std::make_unique<Parts>());
}

LocalHost::LocalHost(Grants grants, std::unique_ptr<ReadLane> reads, std::unique_ptr<Parts> parts)
    : m_grants(std::move(grants)), m_instanceId(newInstanceId()), m_reads(std::move(reads)),
      m_rows(std::make_unique<Rows>(*m_reads, RowGrants{m_grants.readRows, m_grants.readDocuments})),
      m_parts(std::move(parts)) {}

LocalHost::~LocalHost() {
    m_rows.reset();
    (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
}

MediaStore& LocalHost::media() { return m_parts->media; }

Documents& LocalHost::documents() { return m_parts->documents; }

Grants LocalHost::grants() const {
    std::lock_guard lock(m_scopeMutex);
    return m_grants;
}

void LocalHost::setProject(std::string projectId) {
    std::lock_guard lock(m_scopeMutex);
    m_grants.projectId = std::move(projectId);
}

void LocalHost::grantMediaRoot(std::filesystem::path root) {
    std::lock_guard lock(m_scopeMutex);
    m_grants.mediaRoots.push_back(std::move(root));
}

ShutdownStatus LocalHost::shutdown(std::chrono::steady_clock::time_point deadline) {
    return m_reads->shutdown(deadline);
}

} // namespace nodetool::host::local
