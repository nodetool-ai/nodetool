#include <nodetool/media/partial.h>
#include <nodetool/core/detail/thread_role.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <exception>
#include <fstream>
#include <limits>
#include <mutex>
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <winioctl.h>
#else
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace nodetool::media::cache {
namespace fs = std::filesystem;

// Thread-safe. mutex guards the queue, the active count and the stop flag.
// Tasks run on the dispatch thread, never on the submitting thread, so callers may hold their own locks.
struct RangeScheduler::State {
    explicit State(unsigned value) : slots(std::max(1U, value)) {}
    struct Task { Priority priority; std::uint64_t order; std::function<void(std::function<void()>)> run; std::function<void()> preempt; };
    const unsigned slots;
    mutable std::mutex mutex;
    std::condition_variable_any changed;
    std::deque<Task> queue;
    unsigned active = 0, peak = 0;
    // Running tasks by priority. Default keeps 2 slots free for Interactive, Background uses at most 2.
    std::array<unsigned, 3> running{};
    // Stop functions of running Background tasks by order.
    std::map<std::uint64_t, std::function<void()>> preemptable;
    unsigned cap(Priority priority) const {
        switch (priority) {
        case Priority::Interactive: return slots;
        case Priority::Default: return slots > 2 ? slots - 2 : 1;
        case Priority::Background: return std::min(2U, slots);
        }
        return slots;
    }
    // Background starts only while no other task waits, so fill never takes bandwidth from a reader.
    bool startable(const Task& task) const {
        if (running[static_cast<std::size_t>(task.priority)] >= cap(task.priority)) return false;
        return task.priority != Priority::Background ||
            std::ranges::none_of(queue, [](const Task& other) { return other.priority != Priority::Background; });
    }
    std::uint64_t order = 0;
};

RangeScheduler::RangeScheduler(unsigned slots) : m_state(std::make_shared<State>(slots)) {
    m_thread = std::jthread([state = m_state](std::stop_token stop) {
        for (;;) {
            std::function<void(std::function<void()>)> run;
            Priority priority = Priority::Default;
            std::uint64_t order = 0;
            {
                std::unique_lock lock(state->mutex);
                auto best = state->queue.end();
                if (!state->changed.wait(lock, stop, [&] {
                        if (state->active >= state->slots) return false;
                        best = state->queue.end();
                        for (auto it = state->queue.begin(); it != state->queue.end(); ++it)
                            if (state->startable(*it) && (best == state->queue.end() || it->priority < best->priority ||
                                                          (it->priority == best->priority && it->order < best->order))) best = it;
                        return best != state->queue.end();
                    })) return;
                priority = best->priority;
                order = best->order;
                if (priority == Priority::Background && best->preempt) state->preemptable.emplace(order, std::move(best->preempt));
                run = std::move(best->run);
                state->queue.erase(best);
                ++state->running[static_cast<std::size_t>(priority)];
                state->peak = std::max(state->peak, ++state->active);
            }
            auto released = std::make_shared<std::once_flag>();
            run([state, released, priority, order] {
                std::call_once(*released, [&] {
                    {
                        std::lock_guard lock(state->mutex);
                        --state->active;
                        --state->running[static_cast<std::size_t>(priority)];
                        state->preemptable.erase(order);
                    }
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

void RangeScheduler::submit(Priority priority, std::function<void(std::function<void()>)> run, std::function<void()> preempt) {
    std::map<std::uint64_t, std::function<void()>> stopping;
    {
        std::lock_guard lock(m_state->mutex);
        m_state->queue.push_back({priority, m_state->order++, std::move(run), std::move(preempt)});
        if (priority != Priority::Background) stopping.swap(m_state->preemptable);
    }
    m_state->changed.notify_all();
    for (auto& [order, stop] : stopping) stop();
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

// Owned file handle/descriptor. One owner, closed by the destructor.
// Thread-safe for positioned reads/writes: POSIX uses pread/pwrite; Windows serializes
// OVERLAPPED positioned I/O and truncation on the handle under m_ioMutex.
class Descriptor {
public:
    Descriptor() = default;
#ifdef _WIN32
    explicit Descriptor(HANDLE handle) : m_handle(handle), m_ioMutex(std::make_unique<std::mutex>()) {}
    Descriptor(Descriptor&& other) noexcept
        : m_handle(std::exchange(other.m_handle, INVALID_HANDLE_VALUE)),
          m_ioMutex(std::move(other.m_ioMutex)) {}
    Descriptor& operator=(Descriptor&& other) noexcept {
        if (this != &other) {
            reset();
            m_handle = std::exchange(other.m_handle, INVALID_HANDLE_VALUE);
            m_ioMutex = std::move(other.m_ioMutex);
        }
        return *this;
    }
    Descriptor(const Descriptor&) = delete;
    Descriptor& operator=(const Descriptor&) = delete;
    ~Descriptor() { reset(); }
    explicit operator bool() const noexcept { return m_handle != INVALID_HANDLE_VALUE; }

    static Descriptor openReadWrite(const fs::path& path) {
        HANDLE handle = ::CreateFileW(
            path.c_str(),
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            nullptr,
            OPEN_ALWAYS,
            FILE_ATTRIBUTE_NORMAL,
            nullptr);
        if (handle != INVALID_HANDLE_VALUE) {
            DWORD returned = 0;
            (void)::DeviceIoControl(handle, FSCTL_SET_SPARSE, nullptr, 0, nullptr, 0, &returned, nullptr);
        }
        return Descriptor(handle);
    }

    static Descriptor openWriteTruncate(const fs::path& path) {
        HANDLE handle = ::CreateFileW(
            path.c_str(),
            GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_DELETE,
            nullptr,
            CREATE_ALWAYS,
            FILE_ATTRIBUTE_NORMAL,
            nullptr);
        return Descriptor(handle);
    }

    bool pread(void* buffer, std::size_t length, std::uint64_t offset, std::size_t& got) const {
        got = 0;
        if (m_handle == INVALID_HANDLE_VALUE || !m_ioMutex) return false;
        std::lock_guard lock(*m_ioMutex);
        auto* out = static_cast<std::byte*>(buffer);
        while (got < length) {
            const auto remaining = length - got;
            const auto chunk = static_cast<DWORD>(std::min<std::size_t>(remaining, std::numeric_limits<DWORD>::max()));
            OVERLAPPED ov{};
            const std::uint64_t pos = offset + got;
            ov.Offset = static_cast<DWORD>(pos & 0xffffffffULL);
            ov.OffsetHigh = static_cast<DWORD>(pos >> 32U);
            DWORD bytesRead = 0;
            if (!::ReadFile(m_handle, out + got, chunk, &bytesRead, &ov)) {
                if (::GetLastError() == ERROR_HANDLE_EOF) break;
                return false;
            }
            if (bytesRead == 0) break;
            got += bytesRead;
        }
        return true;
    }

    bool pwrite(const void* buffer, std::size_t length, std::uint64_t offset) const {
        if (m_handle == INVALID_HANDLE_VALUE || !m_ioMutex) return false;
        std::lock_guard lock(*m_ioMutex);
        const auto* in = static_cast<const std::byte*>(buffer);
        std::size_t writtenTotal = 0;
        while (writtenTotal < length) {
            const auto remaining = length - writtenTotal;
            const auto chunk = static_cast<DWORD>(std::min<std::size_t>(remaining, std::numeric_limits<DWORD>::max()));
            OVERLAPPED ov{};
            const std::uint64_t pos = offset + writtenTotal;
            ov.Offset = static_cast<DWORD>(pos & 0xffffffffULL);
            ov.OffsetHigh = static_cast<DWORD>(pos >> 32U);
            DWORD bytesWritten = 0;
            if (!::WriteFile(m_handle, in + writtenTotal, chunk, &bytesWritten, &ov) || bytesWritten == 0) {
                return false;
            }
            writtenTotal += bytesWritten;
        }
        return true;
    }

    bool writeAll(const void* buffer, std::size_t length) const {
        if (m_handle == INVALID_HANDLE_VALUE || !m_ioMutex) return false;
        std::lock_guard lock(*m_ioMutex);
        const auto* in = static_cast<const std::byte*>(buffer);
        std::size_t writtenTotal = 0;
        while (writtenTotal < length) {
            const auto remaining = length - writtenTotal;
            const auto chunk = static_cast<DWORD>(std::min<std::size_t>(remaining, std::numeric_limits<DWORD>::max()));
            DWORD bytesWritten = 0;
            if (!::WriteFile(m_handle, in + writtenTotal, chunk, &bytesWritten, nullptr) || bytesWritten == 0) {
                return false;
            }
            writtenTotal += bytesWritten;
        }
        return true;
    }

    bool truncate(std::uint64_t size) const {
        if (m_handle == INVALID_HANDLE_VALUE || !m_ioMutex) return false;
        std::lock_guard lock(*m_ioMutex);
        LARGE_INTEGER li{};
        li.QuadPart = static_cast<LONGLONG>(size);
        return ::SetFilePointerEx(m_handle, li, nullptr, FILE_BEGIN) != 0 && ::SetEndOfFile(m_handle) != 0;
    }

    bool fileSize(std::uint64_t& size) const {
        if (m_handle == INVALID_HANDLE_VALUE) return false;
        LARGE_INTEGER li{};
        if (!::GetFileSizeEx(m_handle, &li) || li.QuadPart < 0) return false;
        size = static_cast<std::uint64_t>(li.QuadPart);
        return true;
    }

    bool sync() const {
        if (m_handle == INVALID_HANDLE_VALUE) return false;
        return ::FlushFileBuffers(m_handle) != 0;
    }

private:
    void reset() noexcept {
        if (m_handle != INVALID_HANDLE_VALUE) ::CloseHandle(m_handle);
        m_handle = INVALID_HANDLE_VALUE;
    }
    HANDLE m_handle = INVALID_HANDLE_VALUE;
    mutable std::unique_ptr<std::mutex> m_ioMutex;
#else
    explicit Descriptor(int fd) : m_fd(fd) {}
    Descriptor(Descriptor&& other) noexcept : m_fd(std::exchange(other.m_fd, -1)) {}
    Descriptor& operator=(Descriptor&& other) noexcept { if (this != &other) { reset(); m_fd = std::exchange(other.m_fd, -1); } return *this; }
    Descriptor(const Descriptor&) = delete;
    Descriptor& operator=(const Descriptor&) = delete;
    ~Descriptor() { reset(); }
    explicit operator bool() const noexcept { return m_fd >= 0; }

    static Descriptor openReadWrite(const fs::path& path) {
        return Descriptor(::open(path.c_str(), O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600));
    }

    static Descriptor openWriteTruncate(const fs::path& path) {
        return Descriptor(::open(path.c_str(), O_CREAT | O_TRUNC | O_WRONLY | O_CLOEXEC | O_NOFOLLOW, 0600));
    }

    bool pread(void* buffer, std::size_t length, std::uint64_t offset, std::size_t& got) const {
        got = 0;
        if (m_fd < 0) return false;
        const auto n = ::pread(m_fd, buffer, length, static_cast<off_t>(offset));
        if (n < 0) return false;
        got = static_cast<std::size_t>(n);
        return true;
    }

    bool pwrite(const void* buffer, std::size_t length, std::uint64_t offset) const {
        if (m_fd < 0) return false;
        const auto* in = static_cast<const std::byte*>(buffer);
        std::size_t writtenTotal = 0;
        while (writtenTotal < length) {
            const auto n = ::pwrite(m_fd, in + writtenTotal, length - writtenTotal, static_cast<off_t>(offset + writtenTotal));
            if (n < 0) {
                if (errno == EINTR) continue;
                return false;
            }
            if (n == 0) return false;
            writtenTotal += static_cast<std::size_t>(n);
        }
        return true;
    }

    bool writeAll(const void* buffer, std::size_t length) const {
        if (m_fd < 0) return false;
        const auto* in = static_cast<const std::byte*>(buffer);
        std::size_t writtenTotal = 0;
        while (writtenTotal < length) {
            const auto n = ::write(m_fd, in + writtenTotal, length - writtenTotal);
            if (n < 0) {
                if (errno == EINTR) continue;
                return false;
            }
            if (n == 0) return false;
            writtenTotal += static_cast<std::size_t>(n);
        }
        return true;
    }

    bool truncate(std::uint64_t size) const {
        return m_fd >= 0 && ::ftruncate(m_fd, static_cast<off_t>(size)) == 0;
    }

    bool fileSize(std::uint64_t& size) const {
        if (m_fd < 0) return false;
        struct stat info{};
        if (::fstat(m_fd, &info) != 0 || info.st_size < 0) return false;
        size = static_cast<std::uint64_t>(info.st_size);
        return true;
    }

    bool sync() const {
        if (m_fd < 0) return false;
#ifdef __APPLE__
        return ::fcntl(m_fd, F_FULLFSYNC) == 0 || ::fsync(m_fd) == 0;
#else
        return ::fsync(m_fd) == 0;
#endif
    }

private:
    void reset() noexcept { if (m_fd >= 0) ::close(m_fd); m_fd = -1; }
    int m_fd = -1;
#endif
};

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
    bool validated = false, sequential = false, superseded = false, promoted = false, promoting = false, streaming = false, refreshing = false;
    std::optional<Error> error;
    // A size that the next file job gives the part file.
    std::optional<std::uint64_t> resize;
    Intervals present;
    // Durable blocks as the bitmap on disk records them.
    std::vector<bool> durable;
    struct Call {
        std::uint64_t start, end;
        Priority priority;
        int reader;
        std::stop_source stop;
        unsigned shortRetries = 0;
        bool refreshed = false;
        // The scheduler gave the call a slot.
        bool started = false;
    };
    std::map<std::uint64_t, Call> calls;
    std::uint64_t nextCall = 0;
    struct ReaderState {
        std::uint64_t lastEnd = UINT64_MAX;
        unsigned sequentialReads = 0;
        std::uint64_t position = 0;
        Priority priority = Priority::Interactive;
    };
    std::map<int, ReaderState> readers;
    int nextReader = 0;
    std::uint64_t lastRead = 0;
    std::chrono::steady_clock::time_point persisted{};
    std::vector<Completion<void>> waiters;
    // Opaque RAII pin handle returned by options.publish, retained for the Partial's lifetime.
    // Shared ownership is not shared externally; shared_ptr<const void> carries the type-erased deleter.
    std::shared_ptr<const void> publishedPin;
    PartialStats stats;
    // Hints that prefetch() and setPriority() could not apply. Atomic, because
    // the failure can come from the mutex itself.
    std::atomic<unsigned> droppedHints{0};
    // File jobs run one at a time in order. jobMutex guards the queue and draining.
    std::mutex jobMutex;
    std::deque<std::function<void()>> jobs;
    bool draining = false;
    // Held while a file job runs, so abort can wait for it.
    std::mutex io;

    fs::path bitmapPath() const { return options.part.string() + ".bitmap"; }
    std::uint64_t blocks() const { return total ? (*total + kBlockSize - 1) / kBlockSize : 0; }
    bool covered(std::uint64_t start, std::uint64_t end) const { return contiguous(present, start) >= end - start; }
    bool complete() const { return total && (*total == 0 || covered(0, *total)); }
    // A stopped call leaves the table later. Its bytes are no longer coming.
    Call* covering(std::uint64_t offset) {
        for (auto& [id, call] : calls)
            if (call.start <= offset && offset < call.end && !call.stop.stop_requested()) return &call;
        return nullptr;
    }
    bool inFlight(std::uint64_t offset) const { return const_cast<State*>(this)->covering(offset) != nullptr; }
    unsigned readerCalls(int reader) const {
        return static_cast<unsigned>(std::ranges::count_if(calls, [&](const auto& item) { return item.second.reader == reader && !item.second.stop.stop_requested(); }));
    }
    void fail(Error failure) {
        if (error) return;
        error = std::move(failure);
        stats.failed = true;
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
    value.assign(reinterpret_cast<const char*>(in.data()), size); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): serialized UTF-8 text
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
    std::uint64_t diskSize = 0;
    if (!state.fd.fileSize(diskSize) || diskSize != total) return false;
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

// Runs on a file-job thread, outside the entry mutex. Syncs data before it records blocks.
Result<void> persist(Partial::State& state, bool force) {
    std::vector<std::byte> out;
    {
        std::lock_guard lock(state.mutex);
        if (!state.validated || state.sequential || !state.total || state.superseded || state.error) return {};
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
    if (!state.fd.sync()) return disk("cannot sync part file");
    const fs::path temporary = state.bitmapPath().string() + ".tmp";
    {
        Descriptor tmp = Descriptor::openWriteTruncate(temporary);
        if (!tmp) return disk("cannot write bitmap");
        if (!tmp.writeAll(out.data(), out.size()) || !tmp.sync())
            return disk("cannot write bitmap");
    }
    std::error_code error;
    fs::rename(temporary, state.bitmapPath(), error);
    if (error) return disk("cannot replace bitmap: " + error.message());
    return {};
}
} // namespace

Partial::Partial(std::unique_ptr<State> state) : m_state(std::move(state)) {}
Partial::~Partial() {
    try { stop(); }
    catch (...) { std::terminate(); }
}

Result<std::shared_ptr<Partial>> Partial::open(PartialOptions options) {
    if (!options.fetcher || !options.scheduler || options.part.empty() || options.final.empty())
        return Error{Errc::Invalid, "partial entry needs a fetcher, a scheduler and paths", options.key};
    auto state = std::make_unique<State>(std::move(options));
    std::error_code created;
    fs::create_directories(state->options.part.parent_path(), created);
    state->fd = Descriptor::openReadWrite(state->options.part);
    if (!state->fd) return disk("cannot open part file");
    state->sequential = state->options.sequentialOrigin;
    if (state->sequential || !recover(*state)) {
        std::error_code removed;
        fs::remove(state->bitmapPath(), removed);
        if (!state->fd.truncate(0)) return disk("cannot reset part file");
    }
    if (const auto size = state->options.size; size && !state->total) {
        state->total = size;
        if (!state->fd.truncate(*size)) return disk("cannot size part file");
    }
    return std::make_shared<Partial>(std::move(state));
}

namespace {
// Queues a file job of the entry. Never called under the entry mutex.
void enqueue(const std::shared_ptr<Partial>& self, Partial::State& state, Priority priority, std::function<void()> job) {
    {
        std::lock_guard lock(state.jobMutex);
        state.jobs.push_back(std::move(job));
        if (state.draining) return;
        state.draining = true;
    }
    // A lane that stops destroys a queued drain without running it. The queued
    // jobs hold the entry, so the last copy of a drain that never started
    // drops them, or the entry and its jobs keep each other alive.
    struct DropUnstarted {
        std::weak_ptr<Partial> entry;
        std::atomic<bool> started = false;
        DropUnstarted(const DropUnstarted&) = delete;
        DropUnstarted& operator=(const DropUnstarted&) = delete;
        DropUnstarted(DropUnstarted&&) = delete;
        DropUnstarted& operator=(DropUnstarted&&) = delete;
        explicit DropUnstarted(std::weak_ptr<Partial> value) : entry(std::move(value)) {}
        ~DropUnstarted() {
            if (started.load()) return;
            auto self = entry.lock();
            if (!self) return;
            auto& state = self->stateForFetch();
            std::deque<std::function<void()>> dropped;
            {
                std::lock_guard lock(state.jobMutex);
                dropped.swap(state.jobs);
                state.draining = false;
            }
        }
    };
    auto unstarted = std::make_shared<DropUnstarted>(self);
    auto drain = [self, unstarted] {
        unstarted->started = true;
        auto& state = self->stateForFetch();
        for (;;) {
            std::function<void()> next;
            {
                std::lock_guard lock(state.jobMutex);
                if (state.jobs.empty()) { state.draining = false; return; }
                next = std::move(state.jobs.front());
                state.jobs.pop_front();
            }
            std::lock_guard io(state.io);
            next();
        }
    };
    if (state.options.post) state.options.post(priority, std::move(drain));
    else drain();
}

void issue(const std::shared_ptr<Partial>& self, Partial::State& state, std::uint64_t start, std::uint64_t end,
           Priority priority, int reader, bool refreshed = false);

// Requests the missing bytes of [start, end) in ranges of at most 2 MiB, up to the reader's range limit.
// Caller holds the entry mutex. Without a known total it asks for one range from start.
void want(const std::shared_ptr<Partial>& self, Partial::State& state, std::uint64_t start, std::uint64_t end, Priority priority, int id) {
    start = start / kBlockSize * kBlockSize;
    if (!state.total) {
        if (!state.inFlight(start) && state.readerCalls(id) < kReaderRanges) issue(self, state, start, start + std::min(end - start, kReadAheadRange), priority, id);
        return;
    }
    end = std::min(end, *state.total);
    while (start < end && state.readerCalls(id) < kReaderRanges) {
        const auto stop = std::min(end, start + kReadAheadRange);
        auto missing = start;
        while (missing < stop && (state.covered(missing, std::min(stop, missing + kBlockSize)) || state.inFlight(missing))) missing += kBlockSize;
        if (missing >= stop) { start = stop; continue; }
        auto last = missing;
        while (last < stop && !state.covered(last, std::min(stop, last + kBlockSize)) && !state.inFlight(last)) last += kBlockSize;
        issue(self, state, missing, std::min(*state.total, last), priority, id);
        start = last;
    }
}

Priority aheadPriority(Priority reader) { return reader == Priority::Background ? Priority::Background : Priority::Default; }

// Chooses the next requests. Caller holds the entry mutex.
void plan(const std::shared_ptr<Partial>& self, Partial::State& state) {
    if (state.error || state.promoted || state.refreshing || state.stop.stop_requested()) return;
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
        // Read-ahead in 2 MiB ranges up to 8 MiB ahead of the read position. Only the first range is urgent:
        // the rest waits for an idle link, so one reader's deep read-ahead never delays another reader's next bytes.
        // Not `near`: windef.h defines near and far as macros.
        const auto urgentEnd = std::min(total, reader.position + kReadAheadRange);
        want(self, state, reader.position, urgentEnd, aheadPriority(reader.priority), id);
        want(self, state, urgentEnd, std::min(total, reader.position + kReadAheadWindow), Priority::Background, id);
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

void drainWaiters(Partial::State& state) {
    std::vector<Completion<void>> pending;
    std::optional<Error> error;
    {
        std::lock_guard lock(state.mutex);
        if (!state.error || state.waiters.empty()) return;
        error = *state.error;
        pending.swap(state.waiters);
    }
    for (auto& waiter : pending) waiter.complete(*error);
}

void promote(const std::shared_ptr<Partial>& self, Partial::State& state) {
    (void)self;
    const auto failPromote = [&](Error failure) {
        std::vector<Completion<void>> pending;
        Error settled = failure;
        {
            std::lock_guard lock(state.mutex);
            state.promoting = false;
            state.fail(std::move(failure));
            settled = *state.error;
            pending.swap(state.waiters);
        }
        state.changed.notify_all();
        for (auto& waiter : pending) waiter.complete(settled);
    };
    if (auto saved = persist(state, true); !saved) { failPromote(saved.error()); return; }
    std::uint64_t expectedSize = 0;
    std::optional<Error> preFailure;
    {
        std::lock_guard lock(state.mutex);
        if (state.error) preFailure = *state.error;
        else if (state.stop.stop_requested()) preFailure = detail::cancelled();
        else if (!state.total) preFailure = disk("cannot promote partial entry without total size");
        else expectedSize = *state.total;
    }
    if (preFailure) { failPromote(std::move(*preFailure)); return; }
    std::uint64_t diskSize = 0;
    if (!state.fd.fileSize(diskSize) || (diskSize != expectedSize && !state.fd.truncate(expectedSize))) {
        failPromote(disk("cannot size part file for promotion"));
        return;
    }
    if (!state.fd.sync()) { failPromote(disk("cannot sync part file")); return; }

    std::shared_ptr<const void> publishedPin;
    if (state.options.publish) {
        auto published = state.options.publish(state.options.part, state.options.final, expectedSize);
        if (!published) { failPromote(published.error()); return; }
        publishedPin = std::move(published).value();
    } else {
        std::error_code error;
        // The version is in the final name, so an existing final file holds the same bytes.
        const bool exists = fs::is_regular_file(state.options.final, error);
        if (!error && exists) {
            std::error_code removed;
            fs::remove(state.options.part, removed);
        } else {
            error.clear();
            fs::create_directories(state.options.final.parent_path(), error);
            if (!error) fs::rename(state.options.part, state.options.final, error);
        }
        if (error) { failPromote(disk("cannot promote part file: " + error.message())); return; }
    }
    std::error_code removed;
    fs::remove(state.bitmapPath(), removed);
    std::vector<Completion<void>> pending;
    std::optional<Error> settledError;
    {
        std::lock_guard lock(state.mutex);
        state.promoting = false;
        if (state.error) {
            settledError = *state.error;
        } else {
            state.publishedPin = std::move(publishedPin);
            state.promoted = true;
            state.stats.promoted = true;
        }
        pending.swap(state.waiters);
    }
    state.changed.notify_all();
    for (auto& waiter : pending) waiter.complete(settledError ? Result<void>(*settledError) : Result<void>{});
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
    if (!header(head, "content-encoding").empty() && header(head, "content-encoding") != "identity") {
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
            state.resize = length;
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
            state.resize = range->total;
        }
        state.durable.assign(state.blocks(), false);
    }
    call.end = range->last + 1;
    return true;
}

// Outcome of one call, on the file-job thread after its writes.
void finish(const std::shared_ptr<Partial>& entry, std::uint64_t id, std::uint64_t written, const Result<void>& result) {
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
                } else if (state.sequential && call.reader < 0 && !state.total && call.end == UINT64_MAX) {
                    if (!result) {
                        if (written == 0 && result.error().retryable && call.shortRetries < 3) {
                            retry = call;
                            retry->start = 0;
                            ++retry->shortRetries;
                        } else {
                            state.fail(result.error());
                        }
                    } else {
                        state.total = written;
                        state.changed.notify_all();
                    }
                } else if (call.start + written < call.end && (state.total || call.end != UINT64_MAX)) {
                    // A short body keeps its received bytes. The rest is requested again.
                    if (call.shortRetries >= 3) state.fail(result ? Error{Errc::Offline, "media body ended early", state.options.key, true} : result.error());
                    else if (!state.sequential || call.reader < 0) {
                        retry = call;
                        retry->start = state.sequential ? 0 : call.start + written;
                        ++retry->shortRetries;
                    }
                } else if (!result && (!state.sequential || call.reader < 0)) state.fail(result.error());
            }
        }
        complete = !state.error && state.complete() && !state.promoted && !state.promoting && state.calls.empty();
        if (complete) state.promoting = true;
    }
    if (refresh) {
        {
            std::lock_guard lock(state.mutex);
            state.refreshing = true;
        }
        const auto retryPriority = retry ? retry->priority : Priority::Interactive;
        state.options.fetcher->refreshAsync(state.stop.get_token(), [entry, retry, retryPriority](Result<void> refreshed) mutable {
            enqueue(entry, entry->stateForFetch(), retryPriority, [entry, retry, refreshed = std::move(refreshed)] {
                auto& state = entry->stateForFetch();
                {
                    std::lock_guard lock(state.mutex);
                    state.refreshing = false;
                    ++state.stats.refreshed;
                    if (!refreshed) {
                        if (refreshed.error().code == Errc::Conflict) state.superseded = state.stats.superseded = true;
                        state.fail(refreshed.error());
                    }
                    else if (retry && !state.error) issue(entry, state, retry->start, retry->end, retry->priority, retry->reader, true);
                }
                state.changed.notify_all();
                drainWaiters(state);
            });
        });
        return;
    }
    if (complete) { promote(entry, state); return; }
    {
        std::lock_guard lock(state.mutex);
        if (retry && !state.error) {
            issue(entry, state, retry->start, retry->end, retry->priority, retry->reader, retry->refreshed);
            auto& again = std::prev(state.calls.end())->second;
            again.shortRetries = retry->shortRetries;
        }
        plan(entry, state);
        state.changed.notify_all();
    }
    drainWaiters(state);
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
    auto preempt = [stop = call.stop]() mutable { stop.request_stop(); };
    state.options.scheduler->submit(priority, [weak, id, request, token](std::function<void()> release) {
        auto entry = weak.lock();
        if (!entry || token.stop_requested()) {
            release();
            if (entry) {
                // A cancelled call leaves the table so its bytes can be planned again.
                auto& state = entry->stateForFetch();
                bool shouldPromote = false;
                {
                    std::lock_guard lock(state.mutex);
                    state.calls.erase(id);
                    if (!state.error && !state.stop.stop_requested() && state.complete() && !state.promoted && !state.promoting && state.calls.empty()) {
                        state.promoting = true;
                        shouldPromote = true;
                    }
                }
                if (shouldPromote) enqueue(entry, state, Priority::Default, [entry] { promote(entry, entry->stateForFetch()); });
            }
            return;
        }
        auto& state = entry->stateForFetch();
        {
            std::lock_guard lock(state.mutex);
            if (auto found = state.calls.find(id); found != state.calls.end()) found->second.started = true;
        }
        // Net only: bytes handed to file jobs. File jobs only: bytes written.
        auto queued = std::make_shared<std::uint64_t>(0);
        auto written = std::make_shared<std::uint64_t>(0);
        const auto priority = request.priority;
        RangeHandlers handlers;
        handlers.head = [weak, id, priority](const RangeHead& head) {
            auto entry = weak.lock();
            if (!entry) return false;
            auto& state = entry->stateForFetch();
            bool ok = false;
            std::optional<std::uint64_t> resize;
            {
                std::lock_guard lock(state.mutex);
                ok = accept(state, id, head);
                if (head.status == 401 || head.status == 403) {
                    if (auto found = state.calls.find(id); found != state.calls.end()) found->second.shortRetries = UINT32_MAX;
                }
                resize = std::exchange(state.resize, std::nullopt);
            }
            if (resize) enqueue(entry, state, priority, [entry, size = *resize] {
                auto& state = entry->stateForFetch();
                if (!state.fd.truncate(size)) {
                    { std::lock_guard lock(state.mutex); state.fail(disk("cannot size part file")); }
                    state.changed.notify_all();
                    drainWaiters(state);
                }
            });
            drainWaiters(state);
            return ok;
        };
        auto enqueueChunk = [weak, id, queued, written, priority](Bytes chunk, std::function<void(Result<void>)> ack) -> bool {
            auto entry = weak.lock();
            if (!entry) {
                if (ack) ack(detail::cancelled());
                return false;
            }
            auto& state = entry->stateForFetch();
            std::uint64_t offset = 0;
            bool cancelled = false;
            bool oversized = false;
            {
                std::lock_guard lock(state.mutex);
                auto found = state.calls.find(id);
                if (found == state.calls.end() || state.error || found->second.stop.stop_requested()) {
                    cancelled = true;
                } else {
                    offset = found->second.start + *queued;
                    if (chunk.size() > (found->second.end > offset ? found->second.end - offset : 0)) {
                        // Bytes after the range end: the entry is superseded.
                        state.superseded = state.stats.superseded = true;
                        state.fail(conflict("body longer than its range", state.options.key));
                        oversized = true;
                    } else {
                        *queued += chunk.size();
                    }
                }
            }
            if (cancelled) {
                if (ack) ack(detail::cancelled());
                return false;
            }
            if (oversized) {
                drainWaiters(state);
                if (ack) ack(detail::cancelled());
                return false;
            }
            enqueue(entry, state, priority, [entry, offset, chunk = std::move(chunk), written, ack = std::move(ack)]() mutable {
                auto& state = entry->stateForFetch();
                std::optional<Error> priorError;
                {
                    std::lock_guard lock(state.mutex);
                    priorError = state.error;
                }
                if (priorError) {
                    if (ack) ack(std::move(*priorError));
                    return;
                }
                const auto view = chunk.view();
                if (!state.fd.pwrite(view.data(), view.size(), offset)) {
                    auto err = disk("cannot write part file");
                    { std::lock_guard lock(state.mutex); state.fail(err); }
                    state.changed.notify_all();
                    drainWaiters(state);
                    if (ack) ack(std::move(err));
                    return;
                }
                *written += view.size();
                {
                    std::lock_guard lock(state.mutex);
                    add(state.present, offset, offset + view.size());
                    state.stats.received += view.size();
                }
                state.changed.notify_all();
                if (auto saved = persist(state, false); !saved) {
                    auto err = saved.error();
                    { std::lock_guard lock(state.mutex); state.fail(err); }
                    state.changed.notify_all();
                    drainWaiters(state);
                    if (ack) ack(std::move(err));
                    return;
                }
                if (ack) ack({});
            });
            return true;
        };
        handlers.data = [enqueueChunk](std::span<const std::byte> bytes) {
            return enqueueChunk(Bytes(std::vector<std::byte>(bytes.begin(), bytes.end())), {});
        };
        handlers.dataAsync = [enqueueChunk](Bytes chunk, std::function<void(Result<void>)> ack) {
            (void)enqueueChunk(std::move(chunk), std::move(ack));
        };
        // The slot frees at once. The outcome runs after this call's file jobs.
        handlers.done = [weak, id, written, release, priority](Result<void> result) {
            release();
            auto entry = weak.lock();
            if (!entry) return;
            enqueue(entry, entry->stateForFetch(), priority, [entry, id, written, result = std::move(result)] { finish(entry, id, *written, result); });
        };
        state.options.fetcher->fetch(request, std::move(handlers), token);
    }, std::move(preempt));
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
                    if (call.reader == m_id && call.priority != Priority::Interactive && (call.end <= offset || call.start >= offset + kReadAheadWindow))
                        call.stop.request_stop();
            }
            for (;;) {
                if (state.error) return *state.error;
                if (combined.stop_requested()) return detail::cancelled();
                if (state.total && offset >= *state.total) return std::size_t{0};
                count = contiguous(state.present, offset);
                if (count) break;
                // A blocked reader does not wait behind a queued range of lower priority. It asks for the block itself.
                if (auto* queued = state.covering(offset); queued && !queued->started && queued->priority > reader.priority && !state.sequential)
                    queued->stop.request_stop();
                if (!state.inFlight(offset) && !state.sequential && !state.refreshing) {
                    // Cold start and uncached seek: one 256 KiB range at the reader's priority, Interactive by default.
                    const auto start = offset / kBlockSize * kBlockSize;
                    for (auto& [id, call] : state.calls)
                        if (call.reader == m_id && call.priority != Priority::Interactive && state.readerCalls(m_id) >= kReaderRanges) call.stop.request_stop();
                    // The range starts at the read offset, so the waiting bytes come first. It ends on a block
                    // boundary, and a read that crosses the block end takes the next blocks too, which saves a round trip.
                    const auto wanted = (offset + into.size() + kBlockSize - 1) / kBlockSize * kBlockSize;
                    issue(m_entry, state, offset, std::clamp(wanted, start + kBlockSize, start + kReadAheadRange), reader.priority, m_id);
                } else if (state.sequential) plan(m_entry, state);
                (void)state.changed.wait(lock, combined.get_token(), [&] {
                    return state.error || contiguous(state.present, offset) || (!state.inFlight(offset) && !state.sequential && !state.refreshing) ||
                        (state.total && offset >= *state.total);
                });
            }
        }
        const auto length = static_cast<std::size_t>(std::min<std::uint64_t>(count, into.size()));
        std::size_t got = 0;
        if (!state.fd.pread(into.data(), length, offset, got)) return disk("cannot read part file");
        std::lock_guard lock(state.mutex);
        if (state.error) return *state.error;
        auto& reader = state.readers[m_id];
        if (offset == reader.lastEnd) ++reader.sequentialReads;
        else reader.sequentialReads = 1;
        reader.lastEnd = offset + static_cast<std::uint64_t>(got);
        reader.position = reader.lastEnd;
        state.lastRead = reader.lastEnd;
        plan(m_entry, state);
        return got;
    }
    void prefetch(std::uint64_t offset, std::uint64_t length) noexcept override {
        auto& state = m_entry->stateForFetch();
        try {
            std::lock_guard lock(state.mutex);
            if (state.error || state.promoted || state.sequential || state.stop.stop_requested() || !length) return;
            want(m_entry, state, offset, offset + length, aheadPriority(state.readers[m_id].priority), m_id);
        } catch (...) {
            // A hint that cannot be queued changes no read. The count shows the loss.
            state.droppedHints.fetch_add(1, std::memory_order_relaxed);
        }
    }
    void setPriority(Priority priority) noexcept override {
        auto& state = m_entry->stateForFetch();
        try {
            std::lock_guard lock(state.mutex);
            state.readers[m_id].priority = priority;
        } catch (...) {
            // The reader keeps its priority. The count shows the loss.
            state.droppedHints.fetch_add(1, std::memory_order_relaxed);
        }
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
        bool shouldPromote = false;
        {
            std::lock_guard lock(state.mutex);
            if (state.error) completion.complete(*state.error);
            else if (state.promoted) completion.complete({});
            else {
                state.waiters.push_back(completion);
                if (state.complete() && !state.promoting && state.calls.empty() && !state.stop.stop_requested()) {
                    state.promoting = true;
                    shouldPromote = true;
                } else {
                    plan(m_entry, state);
                }
            }
        }
        if (shouldPromote) {
            auto entry = m_entry;
            enqueue(entry, state, Priority::Default, [entry] { promote(entry, entry->stateForFetch()); });
        }
        return op;
    }
private:
    // Leases, readers and fetch handlers end in any order.
    std::shared_ptr<Partial> m_entry;
};

void end(Partial::State& state, Error reason) {
    std::vector<Completion<void>> pending;
    {
        std::lock_guard lock(state.mutex);
        state.fail(std::move(reason));
        pending.swap(state.waiters);
    }
    // The reason is recorded first. The stop wakes a blocked reader, and a reader that
    // woke before the reason was set returned Cancelled in place of the abort reason.
    state.stop.request_stop();
    state.changed.notify_all();
    Error error = detail::cancelled();
    { std::lock_guard lock(state.mutex); if (state.error) error = *state.error; }
    // Completes with the error, as the whole-file entry does. cancel() would also stop the
    // waiter's operation, whose stop handlers can block when the last lease ends here.
    for (auto& waiter : pending) waiter.complete(error);
}
} // namespace

Partial::State& Partial::stateForFetch() const { return *m_state; }
MediaLease Partial::lease() { return MediaLease(std::make_shared<Source>(shared_from_this())); }
void Partial::stop() { end(*m_state, detail::cancelled()); }
void Partial::abort(Error reason) {
    end(*m_state, std::move(reason));
    std::lock_guard io(m_state->io);
}
PartialStats Partial::stats() const {
    std::lock_guard lock(m_state->mutex);
    PartialStats stats = m_state->stats;
    stats.droppedHints = m_state->droppedHints.load(std::memory_order_relaxed);
    return stats;
}
std::uint64_t Partial::present() const {
    std::lock_guard lock(m_state->mutex);
    std::uint64_t sum = 0;
    for (const auto& [start, end] : m_state->present) sum += end - start;
    return sum;
}

} // namespace nodetool::media::cache
