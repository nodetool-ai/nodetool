#include <nodetool/media/cache.h>
#include <nodetool/core/detail/thread_role.h>

#include <algorithm>
#include <array>
#include <bit>
#include <fstream>
#include <map>
#include <random>
#include <stdexcept>
#include <system_error>
#include <utility>
#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace nodetool::media::cache {
namespace fs = std::filesystem;
namespace {

// One owning thread until moved. The OS releases locks after a crash.
class FileLock {
public:
    FileLock(const fs::path& path, bool exclusive) {
#ifdef _WIN32
        m_fd = CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                           nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (m_fd != INVALID_HANDLE_VALUE) {
            OVERLAPPED offset{};
            m_locked = LockFileEx(m_fd, LOCKFILE_FAIL_IMMEDIATELY | (exclusive ? LOCKFILE_EXCLUSIVE_LOCK : 0),
                                  0, 1, 0, &offset);
        }
#else
        m_fd = ::open(path.c_str(), O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
        m_locked = m_fd >= 0 && ::flock(m_fd, exclusive ? (LOCK_EX | LOCK_NB) : (LOCK_SH | LOCK_NB)) == 0;
#endif
    }
    ~FileLock() {
#ifdef _WIN32
        if (m_fd != INVALID_HANDLE_VALUE) CloseHandle(m_fd);
#else
        if (m_fd >= 0) ::close(m_fd);
#endif
    }
    FileLock(const FileLock&) = delete;
    FileLock& operator=(const FileLock&) = delete;
    explicit operator bool() const noexcept { return m_locked; }
private:
#ifdef _WIN32
    HANDLE m_fd = INVALID_HANDLE_VALUE;
#else
    int m_fd = -1;
#endif
    bool m_locked = false;
};

Error diskError(std::string message) { return {Errc::Internal, std::move(message), {}}; }

std::string randomName() {
    std::random_device random;
    std::string value;
    for (unsigned i = 0; i != 4; ++i) value += std::to_string(random());
    return value;
}

std::string part(std::string_view value) {
    if (!value.empty() && value.size() <= 80 && value != "." && value != ".." &&
        value.front() != '~' && std::ranges::all_of(value, [](unsigned char ch) {
            return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
                   (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' || ch == '.';
        })) return std::string(value);
    return "~" + digest(value);
}

bool payload(const fs::directory_entry& entry) {
    std::error_code error;
    if (entry.is_symlink(error) || error) return false;
    return entry.is_regular_file(error) && !error && entry.path().extension() == ".media";
}

// Another process can remove any file or folder during a walk. A failed step ends
// the walk or skips that file, never the caller's operation.
template<class Visit> void walk(const fs::path& root, Visit visit) {
    std::error_code error;
    for (fs::recursive_directory_iterator it(root, fs::directory_options::skip_permission_denied, error), end;
         !error && it != end; it.increment(error)) visit(*it);
}

void touch(const fs::path& path) {
#ifndef _WIN32
    const std::array<timespec, 2> times{{{0, UTIME_NOW}, {0, UTIME_OMIT}}};
    (void)::utimensat(AT_FDCWD, path.c_str(), times.data(), AT_SYMLINK_NOFOLLOW);
#else
    // Last access is independent of the media modification time.
    auto handle = CreateFileW(path.c_str(), FILE_WRITE_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                              nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (handle != INVALID_HANDLE_VALUE) {
        FILETIME now;
        GetSystemTimeAsFileTime(&now);
        SetFileTime(handle, nullptr, &now, nullptr);
        CloseHandle(handle);
    }
#endif
}

std::int64_t accessed(const fs::path& path) {
#ifndef _WIN32
    struct stat value{};
    if (::stat(path.c_str(), &value) == 0) {
#ifdef __APPLE__
        return value.st_atimespec.tv_sec * 1000000000LL + value.st_atimespec.tv_nsec;
#else
        return value.st_atim.tv_sec * 1000000000LL + value.st_atim.tv_nsec;
#endif
    }
#endif
    std::error_code error;
    const auto time = fs::last_write_time(path, error);
    return error ? 0 : time.time_since_epoch().count();
}

Result<void> syncFile(const fs::path& path) {
#ifdef _WIN32
    auto handle = CreateFileW(path.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                              nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (handle == INVALID_HANDLE_VALUE) return diskError("cannot open cache file for sync");
    const bool ok = FlushFileBuffers(handle);
    CloseHandle(handle);
#else
    const int fd = ::open(path.c_str(), O_RDWR | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return diskError("cannot open cache file for sync");
#ifdef __APPLE__
    const bool ok = ::fcntl(fd, F_FULLFSYNC) == 0;
#else
    const bool ok = ::fsync(fd) == 0;
#endif
    ::close(fd);
#endif
    if (!ok) return diskError("cannot sync cache file");
    return {};
}

// Thread-safe. mutex guards the terminal result, descriptor, byte count and waiters.
struct Entry {
    explicit Entry(Key value, std::string identity, std::stop_token token, fs::path path = {})
        : metadata(std::move(value)), key(std::move(identity)), stop(std::move(token)), finalPath(std::move(path)) {}
    Entry(const Entry&) = delete;
    Entry& operator=(const Entry&) = delete;
    ~Entry() = default;
    const Key metadata;
    const std::string key;
    const std::stop_token stop;
    const fs::path finalPath;
    mutable std::mutex mutex;
    std::condition_variable_any changed;
    std::shared_ptr<const detail::LeaseSource> file;
    std::unique_ptr<FileLock> pin;
    fs::path temporary;
    std::ofstream output;
    std::optional<Error> error;
    std::uint64_t present = 0;
    std::vector<Completion<void>> waiters;
    void finish(std::optional<Error> failure) {
        std::vector<Completion<void>> pending;
        {
            std::lock_guard lock(mutex);
            if (error || (file && !failure)) return;
            error = std::move(failure);
            output.close();
            pending.swap(waiters);
        }
        changed.notify_all();
        for (auto& waiter : pending) waiter.complete(error ? Result<void>(*error) : Result<void>{});
    }
};

// One reading thread. Entry pins the descriptor even after the lease is destroyed.
class Reader final : public ByteReader {
public:
    explicit Reader(std::shared_ptr<Entry> entry) : m_entry(std::move(entry)) {}
    std::uint64_t size() const noexcept override {
        std::lock_guard lock(m_entry->mutex);
        return m_entry->file ? m_entry->file->size() : m_entry->metadata.size.value_or(0);
    }
    std::uint64_t available(std::uint64_t offset) const noexcept override {
        std::lock_guard lock(m_entry->mutex);
        return m_entry->file && offset < m_entry->file->size() ? m_entry->file->size() - offset : 0;
    }
    Result<std::size_t> read(std::uint64_t offset, std::span<std::byte> into, std::stop_token stop) override {
        assert(detail::threadRole() == ThreadRole::Worker);
        if (detail::threadRole() != ThreadRole::Worker) return Error{Errc::WrongThread, "read requires a worker", {}};
        std::stop_source combined;
        std::stop_callback caller(stop, [combined]() mutable { combined.request_stop(); });
        std::stop_callback host(m_entry->stop, [combined]() mutable { combined.request_stop(); });
        std::unique_lock lock(m_entry->mutex);
        (void)m_entry->changed.wait(lock, combined.get_token(), [&] { return m_entry->file || m_entry->error; });
        if (const auto& error = m_entry->error) return *error;
        if (combined.stop_requested()) return detail::cancelled();
        if (!m_reader) m_reader = m_entry->file->openReader();
        lock.unlock();
        return m_reader->read(offset, into, combined.get_token());
    }
private:
    // Reader and lease release independently.
    std::shared_ptr<Entry> m_entry;
    std::unique_ptr<ByteReader> m_reader;
};

// Thread-safe. Immutable metadata, mutable completion belongs to Entry.
class Source final : public detail::LeaseSource {
public:
    explicit Source(std::shared_ptr<Entry> entry) : m_entry(std::move(entry)) {}
    std::uint64_t size() const noexcept override {
        std::lock_guard lock(m_entry->mutex);
        return m_entry->file ? m_entry->file->size() : m_entry->metadata.size.value_or(0);
    }
    std::string_view cacheKey() const noexcept override { return m_entry->key; }
    MediaVariant variant() const noexcept override { return m_entry->metadata.variant; }
    std::string_view contentType() const noexcept override { return m_entry->metadata.contentType; }
    bool complete() const noexcept override { std::lock_guard lock(m_entry->mutex); return bool(m_entry->file); }
    std::unique_ptr<ByteReader> openReader() const override { return std::make_unique<Reader>(m_entry); }
    Op<void> whenComplete() const override {
        Completion<void> completion;
        auto op = completion.operation();
        std::lock_guard lock(m_entry->mutex);
        if (const auto& error = m_entry->error) completion.complete(*error);
        else if (m_entry->stop.stop_requested()) completion.cancel();
        else if (m_entry->file) completion.complete({});
        else m_entry->waiters.push_back(completion);
        return op;
    }
private:
    // Readers, writers and cloned leases can end in any order.
    std::shared_ptr<Entry> m_entry;
};

} // namespace

namespace {
std::string toHex(std::span<const std::uint8_t> bytes) {
    constexpr std::string_view hex = "0123456789abcdef";
    std::string result;
    result.reserve(bytes.size() * 2);
    for (std::uint8_t b : bytes) {
        result += hex[(b >> 4U) & 0x0FU];
        result += hex[b & 0x0FU];
    }
    return result;
}
} // namespace

namespace {
constexpr std::array<std::uint32_t, 64> kSha256Constants{
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2};
} // namespace

Sha256::Sha256() : m_hash{0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19} {}

void Sha256::block(const std::uint8_t* data) {
    std::array<std::uint32_t, 64> w{};
    for (unsigned i = 0; i < 16; ++i) for (unsigned j = 0; j < 4; ++j) w[i] = (w[i] << 8U) | data[std::size_t{i} * 4 + j];
    for (unsigned i = 16; i < 64; ++i) {
        const auto a = w[i - 15], b = w[i - 2];
        w[i] = w[i - 16] + (std::rotr(a, 7) ^ std::rotr(a, 18) ^ (a >> 3U)) + w[i - 7] + (std::rotr(b, 17) ^ std::rotr(b, 19) ^ (b >> 10U));
    }
    auto [a, b, c, d, e, f, g, h] = m_hash;
    for (unsigned i = 0; i < 64; ++i) {
        const auto t = h + (std::rotr(e, 6) ^ std::rotr(e, 11) ^ std::rotr(e, 25)) + ((e & f) ^ (~e & g)) + kSha256Constants[i] + w[i];
        const auto u = (std::rotr(a, 2) ^ std::rotr(a, 13) ^ std::rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
        h = g; g = f; f = e; e = d + t; d = c; c = b; b = a; a = t + u;
    }
    const std::array values{a, b, c, d, e, f, g, h};
    for (unsigned i = 0; i < 8; ++i) m_hash[i] += values[i];
}

void Sha256::update(std::span<const std::byte> bytes) {
    m_length += bytes.size();
    for (const auto byte : bytes) {
        m_buffer[m_buffered++] = static_cast<std::uint8_t>(byte);
        if (m_buffered == m_buffer.size()) {
            block(m_buffer.data());
            m_buffered = 0;
        }
    }
}

std::array<std::uint8_t, 32> Sha256::finish() {
    const std::uint64_t bits = m_length * 8;
    const std::array<std::byte, 1> marker{std::byte{0x80}};
    update(marker);
    const std::array<std::byte, 1> zero{std::byte{0}};
    while (m_buffered != 56) update(zero);
    std::array<std::byte, 8> length{};
    for (unsigned i = 0; i < 8; ++i) length[i] = static_cast<std::byte>(bits >> ((7U - i) * 8U));
    update(length);
    std::array<std::uint8_t, 32> out{};
    for (std::size_t i = 0; i < 8; ++i) {
        out[i * 4 + 0] = static_cast<std::uint8_t>((m_hash[i] >> 24U) & 0xFFU);
        out[i * 4 + 1] = static_cast<std::uint8_t>((m_hash[i] >> 16U) & 0xFFU);
        out[i * 4 + 2] = static_cast<std::uint8_t>((m_hash[i] >> 8U) & 0xFFU);
        out[i * 4 + 3] = static_cast<std::uint8_t>(m_hash[i] & 0xFFU);
    }
    return out;
}

std::array<std::uint8_t, 32> sha256Raw(std::string_view value) {
    Sha256 hash;
    hash.update(std::as_bytes(std::span(value.data(), value.size())));
    return hash.finish();
}

std::string sha256Hex(std::string_view value) { return toHex(sha256Raw(value)); }

std::string digestHex(std::span<const std::uint8_t> digest) { return toHex(digest); }

std::array<std::uint8_t, 32> hmacSha256Raw(std::string_view key, std::string_view message) {
    constexpr std::size_t kBlockSize = 64;
    std::array<std::uint8_t, kBlockSize> blockKey{};
    if (key.size() > kBlockSize) {
        const auto hashed = sha256Raw(key);
        std::ranges::copy(hashed, blockKey.begin());
    } else {
        for (std::size_t i = 0; i < key.size(); ++i) blockKey[i] = static_cast<std::uint8_t>(key[i]);
    }
    std::string inner;
    inner.resize(kBlockSize + message.size());
    for (std::size_t i = 0; i < kBlockSize; ++i) inner[i] = static_cast<char>(blockKey[i] ^ 0x36U);
    if (!message.empty()) std::ranges::copy(message, inner.begin() + kBlockSize);
    const auto innerHash = sha256Raw(inner);

    std::string outer;
    outer.resize(kBlockSize + innerHash.size());
    for (std::size_t i = 0; i < kBlockSize; ++i) outer[i] = static_cast<char>(blockKey[i] ^ 0x5CU);
    for (std::size_t i = 0; i < innerHash.size(); ++i) outer[kBlockSize + i] = static_cast<char>(innerHash[i]);
    return sha256Raw(outer);
}

std::string hmacSha256Hex(std::string_view key, std::string_view message) {
    return toHex(hmacSha256Raw(key, message));
}

std::string digest(std::string_view value) {
    return toHex(sha256Raw(value));
}

std::string variantName(MediaVariant variant) {
    switch (variant) {
    case MediaVariant::Original: return "original";
    case MediaVariant::Proxy: return "proxy";
    case MediaVariant::Thumbnail: return "thumbnail";
    case MediaVariant::Package: return "package";
    }
    throw std::invalid_argument("invalid media variant");
}

// Thread-safe. mutex guards entries, admission and filesystem mutations.
struct Cache::State {
    explicit State(Options value) : options(std::move(value)) {
        fs::create_directories(options.root);
        fs::permissions(options.root, fs::perms::owner_all);
        options.root = fs::canonical(options.root);
        account = options.root / part(options.serverKey) / part(options.userKey);
        fs::create_directories(account / ".parts");
        for (const auto& entry : fs::directory_iterator(account / ".parts")) {
            if (!entry.is_directory() || entry.is_symlink()) continue;
            FileLock orphan(entry.path() / ".lock", true);
            if (orphan) fs::remove_all(entry.path());
        }
        staging = account / ".parts" / randomName();
        fs::create_directory(staging);
        process = std::make_unique<FileLock>(staging / ".lock", true);
        if (!*process) throw std::runtime_error("cannot lock cache staging folder");
    }
    State(const State&) = delete;
    State& operator=(const State&) = delete;
    ~State() { process.reset(); std::error_code error; fs::remove_all(staging, error); }
    Options options;
    fs::path account, staging;
    std::unique_ptr<FileLock> process;
    mutable std::mutex mutex;
    std::stop_source stop;
    std::map<std::string, std::weak_ptr<Entry>> entries;
    std::map<std::string, std::weak_ptr<Partial>> partials;
    // Shared across all ranged entries of this cache.
    const std::shared_ptr<RangeScheduler> scheduler = std::make_shared<RangeScheduler>(options.rangeSlots);
    bool signedOut = false;
    // The complete file of key, pinned, or nothing. Caller holds mutex.
    std::shared_ptr<Entry> complete(const Key& key, const fs::path& path, const std::string& identity);
    std::vector<std::shared_ptr<Partial>> livePartials() {
        std::vector<std::shared_ptr<Partial>> live;
        for (const auto& [key, weak] : partials) if (auto entry = weak.lock()) live.push_back(std::move(entry));
        return live;
    }
    void evict();
    fs::path path(const Key& key) const {
        return account / part(key.asset) / variantName(key.variant) / (part(key.revision) + ".media");
    }
};

namespace {
// Thread-safe. Cache mutex precedes Entry mutex. The writer never calls application code.
class Download final : public Writer {
public:
    Download(std::shared_ptr<Entry> entry, std::function<Result<void>()> publish)
        : m_entry(std::move(entry)), m_publish(std::move(publish)) {}
    Download(const Download&) = delete;
    Download& operator=(const Download&) = delete;
    ~Download() override {
        try { fail({Errc::Offline, "download ended before publication", {}}); }
        catch (...) { std::terminate(); }
    }
    Result<void> append(std::span<const std::byte> bytes) override {
        std::lock_guard lock(m_entry->mutex);
        if (const auto& error = m_entry->error) return *error;
        if (m_entry->stop.stop_requested()) return detail::cancelled();
        if (m_entry->file) return Error{Errc::Conflict, "entry already published", m_entry->key};
        if (const auto size = m_entry->metadata.size; size && bytes.size() > *size - m_entry->present) {
            return Error{Errc::Corrupt, "download exceeds resolved size", m_entry->key};
        }
        m_entry->output.write(reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size())); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): binary write of byte span
        if (!m_entry->output) return diskError("cannot write cache entry");
        m_entry->present += bytes.size();
        return {};
    }
    Result<void> publish() override { return m_publish(); }
    // Runs on the writer's thread, so a lease holder never removes the part file.
    void fail(Error error) override {
        { std::lock_guard lock(m_entry->mutex); if (m_entry->file) return; }
        m_entry->finish(std::move(error));
        fs::path partPath;
        {
            std::lock_guard lock(m_entry->mutex);
            if (m_entry->file) return;
            partPath = std::exchange(m_entry->temporary, {});
        }
        std::error_code removed;
        if (!partPath.empty()) fs::remove(partPath, removed);
    }
private:
    // Writer and pending readers share the same terminal state.
    std::shared_ptr<Entry> m_entry;
    std::function<Result<void>()> m_publish;
};
} // namespace

Cache::Cache(Options options) : m_state(std::make_shared<State>(std::move(options))) {}
Cache::~Cache() { try { stop(); } catch (...) { std::terminate(); } }
fs::path Cache::folder() const { return m_state->account; }
fs::path Cache::pathFor(const Key& key) const { return m_state->path(key); }

Result<Admission> Cache::acquire(Key key) {
    auto state = m_state;
    std::lock_guard lock(state->mutex);
    if (state->signedOut) return Error{Errc::SignedOut, "account signed out", {}};
    if (state->stop.stop_requested()) return detail::cancelled();
    if (key.revision.empty()) return Error{Errc::Invalid, "media revision is required", key.asset};
    const auto path = state->path(key);
    const auto identity = path.lexically_relative(state->options.root).generic_string();
    if (auto existing = state->entries[identity].lock()) {
        std::lock_guard entryLock(existing->mutex);
        if (!existing->error) {
            if (existing->file) touch(path);
            return Admission{MediaLease(std::make_shared<Source>(existing)), {}};
        }
    }
    auto entry = std::make_shared<Entry>(std::move(key), identity, state->stop.get_token(), path);
    std::error_code created;
    fs::create_directories(path.parent_path(), created);
    if (created) return diskError("cannot create cache folder: " + created.message());
    if (!FileLock(path.string() + ".pin", false)) return Error{Errc::Busy, "cache entry locked", identity, true};
    if (auto done = state->complete(entry->metadata, path, identity)) return Admission{MediaLease(std::make_shared<Source>(done)), {}};
    entry->temporary = state->staging / (randomName() + ".part");
    entry->output.open(entry->temporary, std::ios::binary | std::ios::trunc);
    if (!entry->output) return diskError("cannot create cache entry");
    state->entries[identity] = entry;
    auto publish = [state, entry]() -> Result<void> {
        const auto& finalPath = entry->finalPath;
        std::uint64_t present = 0;
        fs::path temporary;
        {
            std::lock_guard entryLock(entry->mutex);
            if (entry->error) return *entry->error;
            if (entry->stop.stop_requested()) return detail::cancelled();
            if (entry->file) return {};
            if (const auto size = entry->metadata.size; size && entry->present != *size) {
                return Error{Errc::Corrupt, "download size does not match resolution", entry->key};
            }
            entry->output.close();
            if (!entry->output) return diskError("cannot flush cache entry");
            present = entry->present;
            temporary = entry->temporary;
        }
        // Only this writer uses the part file. Its sync and rename hold no lock that a lease query takes.
        std::error_code error;
        const auto written = fs::file_size(temporary, error);
        if (error) return diskError("cannot measure cache entry: " + error.message());
        if (written != present) return Error{Errc::Corrupt, "cache write size mismatch", entry->key};
        if (auto synced = syncFile(temporary); !synced) return synced;
        if (state->options.afterSync) state->options.afterSync();
        std::shared_ptr<const detail::LeaseSource> file;
        std::unique_ptr<FileLock> pin;
        {
            // Serializes publication against eviction in this process. The folder lock does so across processes.
            std::lock_guard stateLock(state->mutex);
            if (state->stop.stop_requested()) return detail::cancelled();
            FileLock folder(finalPath.parent_path() / ".lock", true);
            if (!folder) return Error{Errc::Busy, "cache publication locked", entry->key, true};
            pin = std::make_unique<FileLock>(finalPath.string() + ".pin", false);
            if (!*pin) return Error{Errc::Busy, "cache entry being evicted", entry->key, true};
            auto existing = detail::openFile(finalPath);
            if (existing && existing.value().source->size() == present) {
                fs::remove(temporary, error);
                file = std::move(existing).value().source;
            } else {
                pin.reset();
                {
                    FileLock replacement(finalPath.string() + ".pin", true);
                    if (!replacement) return Error{Errc::Corrupt, "cannot replace a pinned invalid entry", entry->key};
                    fs::rename(temporary, finalPath, error);
                    if (error) return diskError(error.message());
                    auto opened = detail::openFile(finalPath);
                    if (!opened) return opened.error();
                    file = std::move(opened).value().source;
                }
                pin = std::make_unique<FileLock>(finalPath.string() + ".pin", false);
                if (!*pin) return Error{Errc::Internal, "cannot pin published file", entry->key};
            }
            touch(finalPath);
            for (fs::directory_iterator it(finalPath.parent_path(), error), end; !error && it != end; it.increment(error)) {
                if (!payload(*it) || it->path() == finalPath) continue;
                FileLock oldPin(it->path().string() + ".pin", true);
                std::error_code removed;
                if (oldPin) fs::remove(it->path(), removed);
            }
        }
        std::vector<Completion<void>> pending;
        {
            std::lock_guard entryLock(entry->mutex);
            // A stop during the sync keeps its error. The published file stays a valid cache entry.
            if (entry->error) return *entry->error;
            entry->file = std::move(file);
            entry->temporary.clear();
            entry->pin = std::move(pin);
            pending.swap(entry->waiters);
        }
        entry->changed.notify_all();
        for (auto& waiter : pending) waiter.complete({});
        state->evict();
        return {};
    };
    return Admission{MediaLease(std::make_shared<Source>(entry)), std::make_shared<Download>(entry, std::move(publish))};
}

std::shared_ptr<Entry> Cache::State::complete(const Key& key, const fs::path& path, const std::string& identity) {
    auto pin = std::make_unique<FileLock>(path.string() + ".pin", false);
    if (!*pin) return {};
    auto opened = detail::openFile(path);
    if (!opened || (key.size && opened.value().source->size() != *key.size)) return {};
    auto entry = std::make_shared<Entry>(key, identity, stop.get_token(), path);
    entry->file = std::move(opened).value().source;
    entry->pin = std::move(pin);
    touch(path);
    entries[identity] = entry;
    return entry;
}

Result<MediaLease> Cache::acquireRanged(Key key, RangeSource source) {
    auto state = m_state;
    std::lock_guard lock(state->mutex);
    if (state->signedOut) return Error{Errc::SignedOut, "account signed out", {}};
    if (state->stop.stop_requested()) return detail::cancelled();
    if (key.revision.empty()) return Error{Errc::Invalid, "media revision is required", key.asset};
    if (!source.fetcher) return Error{Errc::Invalid, "ranged entry needs a fetcher", key.asset};
    const auto path = state->path(key);
    const auto identity = path.lexically_relative(state->options.root).generic_string();
    bool superseded = false;
    if (auto existing = state->partials[identity].lock()) {
        const auto stats = existing->stats();
        if (!stats.failed) return existing->lease();
        superseded = stats.superseded;
    }
    if (auto existing = state->entries[identity].lock()) {
        std::lock_guard entryLock(existing->mutex);
        if (!existing->error) {
            if (existing->file) touch(path);
            return MediaLease(std::make_shared<Source>(existing));
        }
    }
    std::error_code created;
    fs::create_directories(path.parent_path(), created);
    if (created) return diskError("cannot create cache folder: " + created.message());
    if (auto done = state->complete(key, path, identity)) return MediaLease(std::make_shared<Source>(done));
    // Another process that holds the part file keeps it. This one streams into its own staging file.
    fs::path partPath = path.string() + ".part";
    auto owner = std::make_shared<FileLock>(path.string() + ".part.lock", true);
    if (!*owner) partPath = state->staging / (randomName() + ".part");
    std::error_code removed;
    // A superseded entry's blocks belong to an older revision of this name.
    if (superseded) { fs::remove(partPath, removed); fs::remove(partPath.string() + ".bitmap", removed); }
    PartialOptions options;
    options.part = partPath;
    options.final = path;
    options.size = key.size;
    options.key = identity;
    options.variant = key.variant;
    options.contentType = key.contentType;
    options.immutableUrl = source.immutableUrl;
    options.fetcher = std::move(source.fetcher);
    options.scheduler = state->scheduler;
    options.onSequentialOrigin = std::move(source.onSequentialOrigin);
    options.post = state->options.post;
    options.hold = std::move(owner);
    options.publish = [weakState = std::weak_ptr<State>(state), identity](
                          const fs::path& partFile, const fs::path& finalPath, std::uint64_t expectedSize) -> Result<std::shared_ptr<const void>> {
        auto cacheState = weakState.lock();
        if (!cacheState) return detail::cancelled();
        if (cacheState->options.afterSync) cacheState->options.afterSync();
        // Shared ownership is not shared externally; shared_ptr carries the type-erased FileLock deleter.
        std::shared_ptr<FileLock> pin;
        {
            std::lock_guard stateLock(cacheState->mutex);
            if (cacheState->signedOut) return Error{Errc::SignedOut, "account signed out", identity};
            if (cacheState->stop.stop_requested()) return detail::cancelled();
            std::error_code dirError;
            fs::create_directories(finalPath.parent_path(), dirError);
            if (dirError) return diskError("cannot create cache folder: " + dirError.message());
            FileLock folder(finalPath.parent_path() / ".lock", true);
            if (!folder) return Error{Errc::Busy, "cache publication locked", identity, true};
            pin = std::make_shared<FileLock>(finalPath.string() + ".pin", false);
            if (!*pin) return Error{Errc::Busy, "cache entry being evicted", identity, true};
            auto existing = detail::openFile(finalPath);
            if (existing && existing.value().source->size() == expectedSize) {
                std::error_code removed;
                fs::remove(partFile, removed);
            } else {
                pin.reset();
                {
                    FileLock replacement(finalPath.string() + ".pin", true);
                    if (!replacement) return Error{Errc::Corrupt, "cannot replace a pinned invalid entry", identity};
                    std::error_code renameError;
                    fs::rename(partFile, finalPath, renameError);
                    if (renameError) return diskError(renameError.message());
                }
                pin = std::make_shared<FileLock>(finalPath.string() + ".pin", false);
                if (!*pin) return Error{Errc::Internal, "cannot pin published file", identity};
            }
            touch(finalPath);
            std::error_code scanError;
            for (fs::directory_iterator it(finalPath.parent_path(), scanError), end; !scanError && it != end; it.increment(scanError)) {
                if (!payload(*it) || it->path() == finalPath) continue;
                FileLock oldPin(it->path().string() + ".pin", true);
                std::error_code removed;
                if (oldPin) fs::remove(it->path(), removed);
            }
        }
        cacheState->evict();
        return std::shared_ptr<const void>(std::move(pin));
    };
    auto opened = Partial::open(std::move(options));
    if (!opened) return opened.error();
    state->partials[identity] = opened.value();
    return opened.value()->lease();
}

Result<MediaLease> Cache::inPlace(Key key, detail::OpenedFile opened) {
    std::lock_guard lock(m_state->mutex);
    if (m_state->signedOut) return Error{Errc::SignedOut, "account signed out", {}};
    if (m_state->stop.stop_requested()) return detail::cancelled();
    const auto identity = m_state->options.serverKey + "/" + m_state->options.userKey + "/" + part(key.asset) + "/" +
        variantName(key.variant) + "/" + key.revision + "/" + std::string(opened.source->cacheKey());
    auto entry = std::make_shared<Entry>(std::move(key), identity, m_state->stop.get_token());
    entry->file = std::move(opened.source);
    m_state->entries[identity] = entry;
    return MediaLease(std::make_shared<Source>(std::move(entry)));
}

std::uint64_t Cache::bytes() const {
    std::lock_guard lock(m_state->mutex);
    std::uint64_t total = 0;
    walk(m_state->account, [&](const fs::directory_entry& entry) {
        std::error_code error;
        const auto size = payload(entry) ? entry.file_size(error) : 0;
        if (!error) total += size;
    });
    return total;
}

void Cache::evict() { m_state->evict(); }

void Cache::State::evict() {
    std::lock_guard lock(mutex);
    if (!options.budget) return;
    struct EvictionCandidate {
        fs::path path;
        std::uint64_t size = 0;
        std::int64_t accessedAt = 0;
    };
    std::vector<EvictionCandidate> files;
    std::uint64_t total = 0;
    walk(options.root, [&](const fs::directory_entry& entry) {
        std::error_code error;
        if (!payload(entry)) return;
        const auto size = entry.file_size(error);
        if (!error) { files.push_back({entry.path(), size, accessed(entry.path())}); total += size; }
    });
    std::ranges::sort(files, {}, &EvictionCandidate::accessedAt);
    for (const auto& file : files) {
        if (total <= options.budget) break;
        FileLock folder(file.path.parent_path() / ".lock", true);
        if (!folder) continue;
        FileLock pin(file.path.string() + ".pin", true);
        std::error_code error;
        if (pin && fs::remove(file.path, error)) total -= file.size;
    }
}

void Cache::stop() {
    m_state->stop.request_stop();
    std::vector<std::shared_ptr<Entry>> entries;
    std::vector<std::shared_ptr<Partial>> partials;
    {
        std::lock_guard lock(m_state->mutex);
        for (const auto& [key, weak] : m_state->entries) if (auto entry = weak.lock()) entries.push_back(std::move(entry));
        partials = m_state->livePartials();
    }
    for (auto& entry : entries) entry->finish(detail::cancelled());
    for (auto& partial : partials) partial->stop();
}

void Cache::signOut() {
    std::vector<std::shared_ptr<Entry>> entries;
    std::vector<std::shared_ptr<Partial>> partials;
    {
        std::lock_guard lock(m_state->mutex);
        m_state->signedOut = true;
        for (const auto& [key, weak] : m_state->entries) if (auto entry = weak.lock()) entries.push_back(std::move(entry));
        partials = m_state->livePartials();
    }
    for (auto& entry : entries) entry->finish(Error{Errc::SignedOut, "account signed out", entry->key});
    // abort returns after the running file job, so no bitmap appears after the walk below.
    for (auto& partial : partials) partial->abort(Error{Errc::SignedOut, "account signed out", {}});
    stop();
    std::lock_guard lock(m_state->mutex);
    // Open descriptors remain owned by existing readers. Admission is permanently closed.
    walk(m_state->account, [](const fs::directory_entry& entry) {
        if (payload(entry) || entry.path().extension() == ".part" || entry.path().filename().string().find(".media.part") != std::string::npos) {
            std::error_code error;
            fs::remove(entry.path(), error);
        }
    });
}

} // namespace nodetool::media::cache
