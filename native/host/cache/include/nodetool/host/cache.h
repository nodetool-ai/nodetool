#pragma once
#include <nodetool/host/media.h>
#include <functional>

namespace nodetool::host::cache {
// Immutable after handoff. Revision must describe the representation, never its signed URL.
struct Key {
    std::string asset;
    MediaVariant variant = MediaVariant::Original;
    std::string revision;
    std::string contentType;
    std::optional<std::uint64_t> size;
};
// Immutable configuration. Roots belong to the application, not the server data folder.
struct Options {
    std::filesystem::path root;
    std::string serverKey;
    std::string userKey;
    std::uint64_t budget = 20ULL * 1024 * 1024 * 1024;
    // Test hook. Runs on the publishing thread after the part file sync and before the rename.
    std::function<void()> afterSync;
};
std::string digest(std::string_view value);
std::string variantName(MediaVariant variant);

// Thread-safe. Entry mutex serializes writes, publication and terminal errors.
class Writer {
public:
    virtual ~Writer() = default;
    virtual Result<void> append(std::span<const std::byte> bytes) = 0;
    virtual Result<void> publish() = 0;
    virtual void fail(Error error) = 0;
};
// One owning thread until handoff. Only a new miss has a writer.
struct Admission {
    MediaLease lease;
    // Transfer callbacks retain the writer independently until completion.
    std::shared_ptr<Writer> writer;
};
// Thread-safe. State mutex guards admission, eviction and sign-out. No Qt dependency.
class Cache {
public:
    explicit Cache(Options options);
    ~Cache();
    Cache(const Cache&) = delete;
    Cache& operator=(const Cache&) = delete;
    Result<Admission> acquire(Key key);
    Result<MediaLease> inPlace(Key key, detail::OpenedFile opened);
    void evict();
    void signOut();
    void stop();
    std::uint64_t bytes() const;
    std::filesystem::path folder() const;
    std::filesystem::path pathFor(const Key& key) const;
private:
    struct State;
    // Leases, writers and cache facade have independent lifetimes.
    std::shared_ptr<State> m_state;
};
} // namespace nodetool::host::cache
