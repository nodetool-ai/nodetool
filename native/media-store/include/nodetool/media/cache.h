#pragma once

#include <nodetool/media/partial.h>

#include <array>
#include <cstdint>
#include <functional>

namespace nodetool::media::cache {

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
    // Runs part-file writes, bitmap sync and promotion of ranged entries (the Work lane).
    // Empty runs them on the fetch thread.
    std::function<void(Priority, std::function<void()>)> post;
    // Range transfers of all ranged entries of this cache at once.
    unsigned rangeSlots = 6;
};

// Immutable transfer source of one ranged entry.
struct RangeSource {
    std::shared_ptr<RangeFetcher> fetcher;
    // The URL names one immutable version, so Last-Modified with the total is a validator.
    bool immutableUrl = false;
    // Runs when the origin answers a Range with 200.
    std::function<void()> onSequentialOrigin;
};

std::array<std::uint8_t, 32> sha256Raw(std::string_view value);
std::array<std::uint8_t, 32> hmacSha256Raw(std::string_view key, std::string_view message);
std::string hmacSha256Hex(std::string_view key, std::string_view message);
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
    // A complete file, or a partial entry that serves each byte as it arrives.
    Result<MediaLease> acquireRanged(Key key, RangeSource source);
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

} // namespace nodetool::media::cache
