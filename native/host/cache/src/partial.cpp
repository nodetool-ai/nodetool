#include <nodetool/host/partial.h>
#include <nodetool/host/detail/thread_role.h>
#include <algorithm>
#include <array>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <fstream>
#include <mutex>
#ifndef _WIN32
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace nodetool::host::cache {
namespace fs = std::filesystem;

// Thread-safe. mutex guards the queue, the active count and the stop flag.
// Tasks run on the dispatch thread, never on the submitting thread, so callers may hold their own locks.
struct RangeScheduler::State {
    explicit State(unsigned value) : slots(std::max(1U, value)) {}
    struct Task { Priority priority; std::uint64_t order; std::function<void(std::function<void()>)> run; };
    const unsigned slots;
    mutable std::mutex mutex;
    std::condition_variable_any changed;
    std::deque<Task> queue;
    unsigned active = 0, peak = 0;
    std::uint64_t order = 0;
};
RangeScheduler::RangeScheduler(unsigned slots) : m_state(std::make_shared<State>(slots)) {
    m_thread = std::jthread([state = m_state](std::stop_token stop) {
        for (;;) {
            std::function<void(std::function<void()>)> run;
            {
                std::unique_lock lock(state->mutex);
                if (!state->changed.wait(lock, stop, [&] { return state->active < state->slots && !state->queue.empty(); })) return;
                auto best = std::min_element(state->queue.begin(), state->queue.end(), [](const State::Task& a, const State::Task& b) {
                    return a.priority != b.priority ? a.priority < b.priority : a.order < b.order;
                });
                run = std::move(best->run);
                state->queue.erase(best);
                state->peak = std::max(state->peak, ++state->active);
            }
            auto released = std::make_shared<std::once_flag>();
            run([state, released] {
                std::call_once(*released, [&] {
                    { std::lock_guard lock(state->mutex); --state->active; }
                    state->changed.notify_all();
                });
            });
        }
    });
}
RangeScheduler::~RangeScheduler() {
    // The last entry can release the scheduler from a task on the dispatch thread.
    // The thread owns its state, so it may finish on its own.
    if (m_thread.get_id() == std::this_thread::get_id()) { m_thread.request_stop(); m_thread.detach(); }
}
void RangeScheduler::submit(Priority priority, std::function<void(std::function<void()>)> run) {
    { std::lock_guard lock(m_state->mutex); m_state->queue.push_back({priority, m_state->order++, std::move(run)}); }
    m_state->changed.notify_all();
}
unsigned RangeScheduler::peak() const { std::lock_guard lock(m_state->mutex); return m_state->peak; }

namespace {
Error conflict(std::string_view why, const std::string& key) { return {Errc::Conflict, "media revision changed: " + std::string(why), key}; }
Error disk(std::string message) { return {Errc::Internal, std::move(message), {}}; }
std::uint32_t crc32(std::span<const std::byte> data) {
    std::uint32_t crc = 0xffffffffU;
    for (auto byte : data) {
        crc ^= static_cast<std::uint8_t>(byte);
        for (int i = 0; i < 8; ++i) crc = (crc >> 1U) ^ (0xedb88320U & (0U - (crc & 1U)));
    }
    return ~crc;
}
std::string header(const RangeHead& head, const std::string& name) {
    const auto found = head.headers.find(name);
    return found == head.headers.end() ? std::string{} : found->second;
}
std::optional<std::uint64_t> number(std::string_view text) {
    if (text.empty() || text.size() > 19 || !std::ranges::all_of(text, [](char c) { return c >= '0' && c <= '9'; })) return std::nullopt;
    std::uint64_t value = 0;
    for (char c : text) value = value * 10 + static_cast<std::uint64_t>(c - '0');
    return value;
}
// A strong tag is quoted and has no W/ prefix.
std::string strongTag(const RangeHead& head) {
    auto tag = header(head, "etag");
    return tag.size() >= 2 && tag.front() == '"' && tag.back() == '"' ? tag : std::string{};
}
struct ContentRange { std::uint64_t first, last, total; };
std::optional<ContentRange> contentRange(const RangeHead& head) {
    const auto text = header(head, "content-range");
    if (!text.starts_with("bytes ")) return std::nullopt;
    const auto dash = text.find('-', 6), slash = text.find('/', 6);
    if (dash == std::string::npos || slash == std::string::npos || dash > slash) return std::nullopt;
    auto first = number(std::string_view(text).substr(6, dash - 6));
    auto last = number(std::string_view(text).substr(dash + 1, slash - dash - 1));
    auto total = number(std::string_view(text).substr(slash + 1));
    if (!first || !last || !total || *first > *last || *last >= *total) return std::nullopt;
    return ContentRange{*first, *last, *total};
}
// Owned file descriptor. One owner, closed by the destructor.
class Descriptor {
public:
    Descriptor() = default;
    explicit Descriptor(int fd) : m_fd(fd) {}
    Descriptor(Descriptor&& other) noexcept : m_fd(std::exchange(other.m_fd, -1)) {}
    Descriptor& operator=(Descriptor&& other) noexcept { if (this != &other) { reset(); m_fd = std::exchange(other.m_fd, -1); } return *this; }
    Descriptor(const Descriptor&) = delete;
    Descriptor& operator=(const Descriptor&) = delete;
    ~Descriptor() { reset(); }
    int get() const noexcept { return m_fd; }
    explicit operator bool() const noexcept { return m_fd >= 0; }
private:
    void reset() noexcept { if (m_fd >= 0) ::close(m_fd); m_fd = -1; }
    int m_fd = -1;
};
bool syncDescriptor(int fd) {
#ifdef __APPLE__
    return ::fcntl(fd, F_FULLFSYNC) == 0 || ::fsync(fd) == 0;
#else
    return ::fsync(fd) == 0;
#endif
}
// Byte ranges present in the part file in this process, merged.
using Intervals = std::map<std::uint64_t, std::uint64_t>;
void add(Intervals& set, std::uint64_t start, std::uint64_t end) {
    if (start >= end) return;
    auto it = set.upper_bound(start);
    if (it != set.begin() && std::prev(it)->second >= start) { --it; start = it->first; end = std::max(end, it->second); it = set.erase(it); }
    while (it != set.end() && it->first <= end) { end = std::max(end, it->second); it = set.erase(it); }
    set.emplace(start, end);
}
std::uint64_t contiguous(const Intervals& set, std::uint64_t offset) {
    auto it = set.upper_bound(offset);
    if (it == set.begin()) return 0;
    --it;
    return it->second > offset ? it->second - offset : 0;
}
} // namespace

// Guarded by mutex unless marked const.
struct Partial::State {
    explicit State(PartialOptions value) : options(std::move(value)) {}
    const PartialOptions options;
    Descriptor fd;
    mutable std::mutex mutex;
    std::condition_variable_any changed;
    std::stop_source stop;
    std::optional<std::uint64_t> total;
    // Strong validator: a strong ETag, or Last-Modified for an immutable URL. Both pair with total.
    std::string etag, lastModified;
    bool validated = false, sequential = false, superseded = false, promoted = false, promoting = false, streaming = false;
    std::optional<Error> error;
    Intervals present;
    // Durable blocks as the bitmap on disk records them.
    std::vector<bool> durable;
    struct Call { std::uint64_t start, end; Priority priority; int reader; std::stop_source stop; unsigned shortRetries = 0; bool refreshed = false; };
    std::map<std::uint64_t, Call> calls;
    std::uint64_t nextCall = 0;
    struct ReaderState { std::uint64_t lastEnd = UINT64_MAX; unsigned sequentialReads = 0; std::uint64_t position = 0; };
    std::map<int, ReaderState> readers;
    int nextReader = 0;
    std::uint64_t lastRead = 0;
    std::chrono::steady_clock::time_point persisted{};
    std::vector<Completion<void>> waiters;
    PartialStats stats;

    fs::path bitmapPath() const { return options.part.string() + ".bitmap"; }
    std::uint64_t blocks() const { return total ? (*total + kBlockSize - 1) / kBlockSize : 0; }
    bool covered(std::uint64_t start, std::uint64_t end) const { return contiguous(present, start) >= end - start; }
    bool complete() const { return total && (*total == 0 || covered(0, *total)); }
    bool inFlight(std::uint64_t offset) const {
        return std::ranges::any_of(calls, [&](const auto& item) { return item.second.start <= offset && offset < item.second.end; });
    }
    unsigned readerCalls(int reader) const {
        return static_cast<unsigned>(std::ranges::count_if(calls, [&](const auto& item) { return item.second.reader == reader; }));
    }
    void fail(Error failure) {
        if (error) return;
        error = std::move(failure);
        for (auto& [id, call] : calls) call.stop.request_stop();
        changed.notify_all();
    }
};

namespace {
// Bitmap layout: magic, block size, total, tag lengths and tags, block bits, CRC32 of all before it.
constexpr std::array<char, 8> kMagic{'N', 'T', 'P', 'B', 'M', 'P', '0', '1'};
template<class T> void put(std::vector<std::byte>& out, T value) {
    for (std::size_t i = 0; i < sizeof(T); ++i) out.push_back(static_cast<std::byte>((static_cast<std::uint64_t>(value) >> (8 * i)) & 0xffU));
}
template<class T> bool take(std::span<const std::byte>& in, T& value) {
    if (in.size() < sizeof(T)) return false;
    std::uint64_t result = 0;
    for (std::size_t i = 0; i < sizeof(T); ++i) result |= static_cast<std::uint64_t>(in[i]) << (8 * i);
    value = static_cast<T>(result);
    in = in.subspan(sizeof(T));
    return true;
}
bool takeText(std::span<const std::byte>& in, std::string& value) {
    std::uint32_t size = 0;
    if (!take(in, size) || in.size() < size) return false;
    value.assign(reinterpret_cast<const char*>(in.data()), size);
    in = in.subspan(size);
    return true;
}
void putText(std::vector<std::byte>& out, const std::string& value) {
    put<std::uint32_t>(out, static_cast<std::uint32_t>(value.size()));
    for (char c : value) out.push_back(static_cast<std::byte>(c));
}
// Restores durable blocks. Anything invalid discards every block.
bool recover(Partial::State& state) {
    std::ifstream file(state.bitmapPath(), std::ios::binary);
    if (!file) return false;
    std::vector<char> raw((std::istreambuf_iterator<char>(file)), {});
    auto all = std::as_bytes(std::span(raw));
    if (all.size() < kMagic.size() + 4 || std::memcmp(all.data(), kMagic.data(), kMagic.size()) != 0) return false;
    auto body = all.first(all.size() - 4);
    auto tail = all.last(4);
    std::uint32_t stored = 0;
    if (!take(tail, stored) || stored != crc32(body)) return false;
    auto in = body.subspan(kMagic.size());
    std::uint64_t block = 0, total = 0;
    std::string etag, modified;
    if (!take(in, block) || block != kBlockSize || !take(in, total) || !takeText(in, etag) || !takeText(in, modified)) return false;
    if (state.options.size && *state.options.size != total) return false;
    if (etag.empty() && (modified.empty() || !state.options.immutableUrl)) return false;
    const auto count = (total + kBlockSize - 1) / kBlockSize;
    if (in.size() != (count + 7) / 8) return false;
    struct stat info{};
    if (::fstat(state.fd.get(), &info) != 0 || static_cast<std::uint64_t>(info.st_size) != total) return false;
    state.total = total;
    state.etag = etag;
    state.lastModified = modified;
    state.validated = true;
    state.durable.assign(count, false);
    for (std::uint64_t i = 0; i < count; ++i) {
        if ((static_cast<unsigned>(in[i / 8]) >> (i % 8)) & 1U) {
            state.durable[i] = true;
            add(state.present, i * kBlockSize, std::min(total, (i + 1) * kBlockSize));
        }
    }
    return true;
}
} // namespace

namespace {
// Runs on a fetch thread, outside the entry mutex. Syncs data before it records blocks.
Result<void> persist(Partial::State& state, bool force) {
    std::vector<std::byte> out;
    {
        std::lock_guard lock(state.mutex);
        if (!state.validated || state.sequential || !state.total || state.superseded) return {};
        const auto now = std::chrono::steady_clock::now();
        if (!force && now - state.persisted < std::chrono::seconds(1)) return {};
        state.persisted = now;
        const auto count = state.blocks();
        std::vector<bool> blocks(count, false);
        for (std::uint64_t i = 0; i < count; ++i)
            blocks[i] = state.covered(i * kBlockSize, std::min(*state.total, (i + 1) * kBlockSize));
        if (blocks == state.durable) return {};
        for (char c : kMagic) out.push_back(static_cast<std::byte>(c));
        put(out, kBlockSize);
        put(out, *state.total);
        putText(out, state.etag);
        putText(out, state.lastModified);
        std::vector<std::byte> bits((count + 7) / 8);
        for (std::uint64_t i = 0; i < count; ++i) if (blocks[i]) bits[i / 8] |= static_cast<std::byte>(1U << (i % 8));
        out.insert(out.end(), bits.begin(), bits.end());
        put(out, crc32(out));
        state.durable = std::move(blocks);
    }
    if (state.options.beforePersist && !state.options.beforePersist()) return {};
    // Every recorded block was written before this sync.
    if (!syncDescriptor(state.fd.get())) return disk("cannot sync part file");
    const fs::path temporary = state.bitmapPath().string() + ".tmp";
    {
        Descriptor tmp(::open(temporary.c_str(), O_CREAT | O_TRUNC | O_WRONLY | O_CLOEXEC | O_NOFOLLOW, 0600));
        if (!tmp) return disk("cannot write bitmap");
        if (::write(tmp.get(), out.data(), out.size()) != static_cast<ssize_t>(out.size()) || !syncDescriptor(tmp.get()))
            return disk("cannot write bitmap");
    }
    std::error_code error;
    fs::rename(temporary, state.bitmapPath(), error);
    if (error) return disk("cannot replace bitmap: " + error.message());
    return {};
}
} // namespace

Partial::Partial(std::unique_ptr<State> state) : m_state(std::move(state)) {}
Partial::~Partial() { stop(); }

Result<std::shared_ptr<Partial>> Partial::open(PartialOptions options) {
    if (!options.fetcher || !options.scheduler || options.part.empty() || options.final.empty())
        return Error{Errc::Invalid, "partial entry needs a fetcher, a scheduler and paths", options.key};
    auto state = std::make_unique<State>(std::move(options));
    std::error_code created;
    fs::create_directories(state->options.part.parent_path(), created);
    state->fd = Descriptor(::open(state->options.part.c_str(), O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600));
    if (!state->fd) return disk("cannot open part file");
    state->sequential = state->options.sequentialOrigin;
    if (state->sequential || !recover(*state)) {
        std::error_code removed;
        fs::remove(state->bitmapPath(), removed);
        if (::ftruncate(state->fd.get(), 0) != 0) return disk("cannot reset part file");
    }
    if (state->options.size && !state->total) {
        state->total = state->options.size;
        if (::ftruncate(state->fd.get(), static_cast<off_t>(*state->total)) != 0) return disk("cannot size part file");
    }
    return std::make_shared<Partial>(std::move(state));
}

namespace {
void issue(const std::shared_ptr<Partial>& self, Partial::State& state, std::uint64_t start, std::uint64_t end,
           Priority priority, int reader, bool refreshed = false);
// Chooses the next requests. Caller holds the entry mutex.
void plan(const std::shared_ptr<Partial>& self, Partial::State& state) {
    if (state.error || state.promoted || state.stop.stop_requested()) return;
    if (state.sequential) {
        if (!state.streaming && !state.complete()) {
            state.streaming = true;
            issue(self, state, 0, state.total.value_or(UINT64_MAX), Priority::Interactive, -1);
        }
        return;
    }
    if (!state.total) {
        // The first response gives the total and the validator.
        if (state.options.fill && state.calls.empty()) issue(self, state, 0, kBlockSize, Priority::Background, -1);
        return;
    }
    const auto total = *state.total;
    for (auto& [id, reader] : state.readers) {
        if (reader.sequentialReads < 2) continue;
        // Read-ahead in 2 MiB ranges up to 8 MiB ahead of the read position.
        for (auto start = reader.position / kBlockSize * kBlockSize;
             start < std::min(total, reader.position + kReadAheadWindow) && state.readerCalls(id) < kReaderRanges;) {
            const auto end = std::min(total, start + kReadAheadRange);
            auto missing = start;
            while (missing < end && (state.covered(missing, std::min(end, missing + kBlockSize)) || state.inFlight(missing))) missing += kBlockSize;
            if (missing >= end) { start = end; continue; }
            auto stopAt = missing;
            while (stopAt < end && !state.covered(stopAt, std::min(end, stopAt + kBlockSize)) && !state.inFlight(stopAt)) stopAt += kBlockSize;
            issue(self, state, missing, std::min(total, stopAt), Priority::Default, id);
            start = stopAt;
        }
    }
    if (!state.options.fill || !state.calls.empty() || state.complete()) return;
    // Fill: the missing block nearest after the last read, else the first one.
    std::optional<std::uint64_t> found;
    for (std::uint64_t i = 0; i < state.blocks() && !found; ++i) {
        const auto block = ((state.lastRead / kBlockSize) + i) % state.blocks();
        if (!state.covered(block * kBlockSize, std::min(total, (block + 1) * kBlockSize))) found = block * kBlockSize;
    }
    if (!found) return;
    auto end = *found;
    while (end < std::min(total, *found + kReadAheadRange) && !state.covered(end, std::min(total, end + kBlockSize))) end += kBlockSize;
    issue(self, state, *found, std::min(total, end), Priority::Background, -1);
}
void promote(const std::shared_ptr<Partial>& self, Partial::State& state) {
    (void)self;
    if (auto saved = persist(state, true); !saved) { std::lock_guard lock(state.mutex); state.fail(saved.error()); return; }
    if (!syncDescriptor(state.fd.get())) { std::lock_guard lock(state.mutex); state.fail(disk("cannot sync part file")); return; }
    std::error_code error;
    // The version is in the final name, so an existing final file holds the same bytes.
    if (fs::exists(state.options.final, error)) fs::remove(state.options.part, error);
    else {
        fs::create_directories(state.options.final.parent_path(), error);
        fs::rename(state.options.part, state.options.final, error);
    }
    std::error_code removed;
    if (!error) fs::remove(state.bitmapPath(), removed);
    std::vector<Completion<void>> pending;
    {
        std::lock_guard lock(state.mutex);
        // A rename refused by another program keeps the part name readable. Open readers keep the descriptor.
        state.promoted = !error;
        state.stats.promoted = state.promoted;
        pending.swap(state.waiters);
    }
    state.changed.notify_all();
    for (auto& waiter : pending) waiter.complete({});
}
// Validates the head before any byte is exposed. Caller holds the entry mutex.
bool accept(Partial::State& state, std::uint64_t id, const RangeHead& head) {
    auto found = state.calls.find(id);
    if (found == state.calls.end() || state.error) return false;
    auto& call = found->second;
    const auto key = state.options.key;
    const auto tag = strongTag(head);
    if (head.status == 401 || head.status == 403) return false;
    if (head.status == 412 || head.status == 416) { state.superseded = state.stats.superseded = true; state.fail(conflict("precondition failed", key)); return false; }
    if (header(head, "content-encoding").size() && header(head, "content-encoding") != "identity") {
        state.fail(Error{Errc::Unsupported, "encoded media body", key});
        return false;
    }
    const bool sameValidator = state.validated &&
        (state.etag.empty() ? header(head, "last-modified") == state.lastModified : tag == state.etag);
    if (head.status == 200) {
        const auto length = number(header(head, "content-length"));
        const bool hasBytes = !state.present.empty();
        if (state.validated ? !(sameValidator && length && state.total && *length == *state.total)
                            : (hasBytes || (state.total && length && *length != *state.total))) {
            state.superseded = state.stats.superseded = true;
            state.fail(conflict("full response with another validator", key));
            return false;
        }
        // The origin ignores Range: one sequential stream from byte 0 serves the entry.
        const bool first = !state.sequential;
        state.sequential = state.stats.sequential = true;
        state.streaming = true;
        call.start = 0;
        call.reader = -1;
        call.end = length.value_or(state.total.value_or(UINT64_MAX));
        if (!state.total && length) {
            state.total = length;
            (void)::ftruncate(state.fd.get(), static_cast<off_t>(*length));
        }
        for (auto& [other, value] : state.calls) if (other != id) value.stop.request_stop();
        if (first && state.options.onSequentialOrigin) state.options.onSequentialOrigin();
        return true;
    }
    if (head.status != 206) { state.fail(Error{Errc::Offline, "unexpected media status " + std::to_string(head.status), key, true}); return false; }
    const auto range = contentRange(head);
    const auto length = number(header(head, "content-length"));
    const auto expectedLast = range ? std::min(call.end, range->total) - 1 : 0;
    if (!range || range->first != call.start || range->last != expectedLast || !length || *length != range->last - range->first + 1) {
        state.fail(Error{Errc::Corrupt, "range response does not match the request", key});
        return false;
    }
    if (state.validated) {
        if (!sameValidator || !state.total || range->total != *state.total) {
            state.superseded = state.stats.superseded = true;
            state.fail(conflict("validator or total changed", key));
            return false;
        }
    } else {
        if (state.total && range->total != *state.total) {
            state.superseded = state.stats.superseded = true;
            state.fail(conflict("total differs from resolution", key));
            return false;
        }
        const auto modified = header(head, "last-modified");
        if (tag.empty() && !(state.options.immutableUrl && !modified.empty())) {
            // No strong validator: ranges could splice revisions. One stream serves the entry.
            state.sequential = state.stats.sequential = true;
            return false;
        }
        state.etag = tag;
        state.lastModified = tag.empty() ? modified : std::string{};
        state.validated = true;
        if (!state.total) {
            state.total = range->total;
            if (::ftruncate(state.fd.get(), static_cast<off_t>(range->total)) != 0) { state.fail(disk("cannot size part file")); return false; }
        }
        state.durable.assign(state.blocks(), false);
    }
    call.end = range->last + 1;
    return true;
}
void issue(const std::shared_ptr<Partial>& self, Partial::State& state, std::uint64_t start, std::uint64_t end,
           Priority priority, int reader, bool refreshed) {
    const auto id = state.nextCall++;
    auto& call = state.calls.emplace(id, Partial::State::Call{start, end, priority, reader, {}}).first->second;
    call.refreshed = refreshed;
    ++state.stats.requests;
    RangeCall request{start, {}, {}, priority};
    if (!state.sequential) {
        request.last = (state.total ? std::min(end, *state.total) : end) - 1;
        if (!state.etag.empty()) request.ifMatch = state.etag;
    }
    const auto token = call.stop.get_token();
    const std::weak_ptr<Partial> weak = self;
    state.options.scheduler->submit(priority, [weak, id, request, token](std::function<void()> release) {
        auto entry = weak.lock();
        if (!entry || token.stop_requested()) {
            release();
            if (entry) {
                // A cancelled call leaves the table so its bytes can be planned again.
                auto& state = entry->stateForFetch();
                std::lock_guard lock(state.mutex);
                state.calls.erase(id);
            }
            return;
        }
        auto& state = entry->stateForFetch();
        auto written = std::make_shared<std::uint64_t>(0);
        RangeHandlers handlers;
        handlers.head = [weak, id](const RangeHead& head) {
            auto entry = weak.lock();
            if (!entry) return false;
            auto& state = entry->stateForFetch();
            std::lock_guard lock(state.mutex);
            const bool ok = accept(state, id, head);
            if (head.status == 401 || head.status == 403) {
                if (auto found = state.calls.find(id); found != state.calls.end()) found->second.shortRetries = UINT32_MAX;
            }
            return ok;
        };
        handlers.data = [weak, id, written](std::span<const std::byte> bytes) {
            auto entry = weak.lock();
            if (!entry) return false;
            auto& state = entry->stateForFetch();
            std::uint64_t offset = 0, keep = 0;
            {
                std::lock_guard lock(state.mutex);
                auto found = state.calls.find(id);
                if (found == state.calls.end() || state.error || found->second.stop.stop_requested()) return false;
                offset = found->second.start + *written;
                keep = std::min<std::uint64_t>(bytes.size(), found->second.end > offset ? found->second.end - offset : 0);
                if (keep < bytes.size()) {
                    // Bytes after the range end: the entry is superseded.
                    state.superseded = state.stats.superseded = true;
                    state.fail(conflict("body longer than its range", state.options.key));
                    return false;
                }
            }
            if (::pwrite(state.fd.get(), bytes.data(), keep, static_cast<off_t>(offset)) != static_cast<ssize_t>(keep)) {
                std::lock_guard lock(state.mutex);
                state.fail(disk("cannot write part file"));
                return false;
            }
            *written += keep;
            {
                std::lock_guard lock(state.mutex);
                add(state.present, offset, offset + keep);
                state.stats.received += keep;
            }
            state.changed.notify_all();
            (void)persist(state, false);
            return true;
        };
        handlers.done = [weak, id, written, release, request](Result<void> result) {
            auto entry = weak.lock();
            if (!entry) { release(); return; }
            auto& state = entry->stateForFetch();
            bool refresh = false, complete = false;
            std::optional<Partial::State::Call> retry;
            {
                std::unique_lock lock(state.mutex);
                auto found = state.calls.find(id);
                if (found != state.calls.end()) {
                    auto call = found->second;
                    state.calls.erase(found);
                    if (call.reader < 0 && state.sequential) state.streaming = false;
                    if (!state.error && !state.stop.stop_requested() && !call.stop.stop_requested()) {
                        if (call.shortRetries == UINT32_MAX) {
                            if (call.refreshed) state.fail(Error{Errc::Unauthorized, "fresh media URL refused", state.options.key});
                            else { refresh = true; retry = call; }
                        } else if (call.start + *written < call.end && (state.total || call.end != UINT64_MAX)) {
                            // A short body keeps its received bytes. The rest is requested again.
                            if (call.shortRetries >= 3) state.fail(result ? Error{Errc::Offline, "media body ended early", state.options.key, true} : result.error());
                            else if (!state.sequential || call.reader < 0) {
                                retry = call;
                                retry->start = state.sequential ? 0 : call.start + *written;
                                ++retry->shortRetries;
                            }
                        } else if (!result && !state.sequential) state.fail(result.error());
                    }
                }
                complete = !state.error && state.complete() && !state.promoted && !state.promoting && state.calls.empty();
                if (complete) state.promoting = true;
            }
            release();
            if (refresh) {
                auto refreshed = state.options.fetcher->refresh(state.stop.get_token());
                std::lock_guard lock(state.mutex);
                ++state.stats.refreshed;
                if (!refreshed) state.fail(refreshed.error());
                else if (retry) issue(entry, state, retry->start, retry->end, retry->priority, retry->reader, true);
                return;
            }
            if (complete) { promote(entry, state); return; }
            std::lock_guard lock(state.mutex);
            if (retry && !state.error) {
                issue(entry, state, retry->start, retry->end, retry->priority, retry->reader, retry->refreshed);
                auto& again = std::prev(state.calls.end())->second;
                again.shortRetries = retry->shortRetries;
            }
            plan(entry, state);
            state.changed.notify_all();
        };
        state.options.fetcher->fetch(request, std::move(handlers), token);
    });
}

// One reading thread. Retains the entry and its descriptor after the lease ends.
class Reader final : public ByteReader {
public:
    Reader(std::shared_ptr<Partial> entry, int id) : m_entry(std::move(entry)), m_id(id) {}
    ~Reader() override {
        auto& state = m_entry->stateForFetch();
        std::lock_guard lock(state.mutex);
        state.readers.erase(m_id);
        for (auto& [id, call] : state.calls) if (call.reader == m_id && call.priority != Priority::Interactive) call.stop.request_stop();
    }
    Reader(const Reader&) = delete;
    Reader& operator=(const Reader&) = delete;
    std::uint64_t size() const noexcept override {
        auto& state = m_entry->stateForFetch();
        std::lock_guard lock(state.mutex);
        return state.total.value_or(0);
    }
    std::uint64_t available(std::uint64_t offset) const noexcept override {
        auto& state = m_entry->stateForFetch();
        std::lock_guard lock(state.mutex);
        return state.error ? 0 : contiguous(state.present, offset);
    }
    Result<std::size_t> read(std::uint64_t offset, std::span<std::byte> into, std::stop_token stop) override {
        auto& state = m_entry->stateForFetch();
        std::stop_source combined;
        std::stop_callback caller(stop, [combined]() mutable { combined.request_stop(); });
        std::stop_callback host(state.stop.get_token(), [combined]() mutable { combined.request_stop(); });
        std::uint64_t count = 0;
        {
            std::unique_lock lock(state.mutex);
            auto& reader = state.readers[m_id];
            if (offset != reader.lastEnd) {
                // A seek cancels read-ahead that is no longer ahead. Completed blocks stay.
                reader.sequentialReads = 0;
                for (auto& [id, call] : state.calls)
                    if (call.reader == m_id && call.priority == Priority::Default && (call.end <= offset || call.start >= offset + kReadAheadWindow))
                        call.stop.request_stop();
            }
            for (;;) {
                if (state.error) return *state.error;
                if (combined.stop_requested()) return detail::cancelled();
                if (state.total && offset >= *state.total) return std::size_t{0};
                count = contiguous(state.present, offset);
                if (count) break;
                if (!state.inFlight(offset) && !state.sequential) {
                    // Cold start and uncached seek: one 256 KiB range at Interactive priority.
                    const auto start = offset / kBlockSize * kBlockSize;
                    for (auto& [id, call] : state.calls)
                        if (call.reader == m_id && call.priority != Priority::Interactive && state.readerCalls(m_id) >= kReaderRanges) call.stop.request_stop();
                    issue(m_entry, state, start, start + kBlockSize, Priority::Interactive, m_id);
                } else if (state.sequential) plan(m_entry, state);
                (void)state.changed.wait(lock, combined.get_token(), [&] {
                    return state.error || contiguous(state.present, offset) || (!state.inFlight(offset) && !state.sequential) ||
                        (state.total && offset >= *state.total);
                });
            }
        }
        const auto length = static_cast<std::size_t>(std::min<std::uint64_t>(count, into.size()));
        const auto got = ::pread(state.fd.get(), into.data(), length, static_cast<off_t>(offset));
        if (got < 0) return disk("cannot read part file");
        std::lock_guard lock(state.mutex);
        if (state.error) return *state.error;
        auto& reader = state.readers[m_id];
        if (offset == reader.lastEnd) ++reader.sequentialReads;
        else reader.sequentialReads = 1;
        reader.lastEnd = offset + static_cast<std::uint64_t>(got);
        reader.position = reader.lastEnd;
        state.lastRead = reader.lastEnd;
        plan(m_entry, state);
        return static_cast<std::size_t>(got);
    }
private:
    // The reader pins the entry, which owns the descriptor.
    std::shared_ptr<Partial> m_entry;
    const int m_id;
};
// Thread-safe lease source over the entry.
class Source final : public detail::LeaseSource {
public:
    explicit Source(std::shared_ptr<Partial> entry) : m_entry(std::move(entry)) {}
    std::uint64_t size() const noexcept override { auto& s = m_entry->stateForFetch(); std::lock_guard lock(s.mutex); return s.total.value_or(0); }
    std::string_view cacheKey() const noexcept override { return m_entry->stateForFetch().options.key; }
    MediaVariant variant() const noexcept override { return m_entry->stateForFetch().options.variant; }
    std::string_view contentType() const noexcept override { return m_entry->stateForFetch().options.contentType; }
    bool complete() const noexcept override { auto& s = m_entry->stateForFetch(); std::lock_guard lock(s.mutex); return !s.error && s.complete(); }
    std::unique_ptr<ByteReader> openReader() const override {
        auto& state = m_entry->stateForFetch();
        std::lock_guard lock(state.mutex);
        const int id = state.nextReader++;
        state.readers[id];
        return std::make_unique<Reader>(m_entry, id);
    }
    Op<void> whenComplete() const override {
        Completion<void> completion;
        auto op = completion.operation();
        auto& state = m_entry->stateForFetch();
        std::lock_guard lock(state.mutex);
        if (state.error) completion.complete(*state.error);
        else if (state.promoted) completion.complete({});
        else { state.waiters.push_back(completion); plan(m_entry, state); }
        return op;
    }
private:
    // Leases, readers and fetch handlers end in any order.
    std::shared_ptr<Partial> m_entry;
};
} // namespace

Partial::State& Partial::stateForFetch() const { return *m_state; }
MediaLease Partial::lease() { return MediaLease(std::make_shared<Source>(shared_from_this())); }
void Partial::stop() {
    m_state->stop.request_stop();
    std::vector<Completion<void>> pending;
    {
        std::lock_guard lock(m_state->mutex);
        m_state->fail(detail::cancelled());
        pending.swap(m_state->waiters);
    }
    for (auto& waiter : pending) waiter.cancel();
}
PartialStats Partial::stats() const { std::lock_guard lock(m_state->mutex); return m_state->stats; }
std::uint64_t Partial::present() const {
    std::lock_guard lock(m_state->mutex);
    std::uint64_t sum = 0;
    for (const auto& [start, end] : m_state->present) sum += end - start;
    return sum;
}
} // namespace nodetool::host::cache
