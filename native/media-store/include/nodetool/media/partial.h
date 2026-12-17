#pragma once

#include <nodetool/media/media.h>

#include <filesystem>
#include <functional>
#include <map>
#include <optional>
#include <thread>

namespace nodetool::media::cache {

inline constexpr std::uint64_t kBlockSize = 256ULL * 1024;
inline constexpr std::uint64_t kReadAheadRange = 2ULL * 1024 * 1024;
inline constexpr std::uint64_t kReadAheadWindow = 8ULL * 1024 * 1024;
inline constexpr unsigned kReaderRanges = 2;

// Immutable request for one HTTP GET. No `last` sends no Range header.
struct RangeCall {
    std::uint64_t start = 0;
    std::optional<std::uint64_t> last;
    std::string ifMatch;
    Priority priority = Priority::Default;
};

// Immutable response head. Header names are lower case.
struct RangeHead {
    int status = 0;
    std::map<std::string, std::string> headers;
};

// Handlers of one call run in order, one at a time, never under a fetcher lock.
// head runs once before any data. A false return from head or data ends the call.
// done runs exactly once, also after a false return.
struct RangeHandlers {
    std::function<bool(const RangeHead&)> head;
    std::function<bool(std::span<const std::byte>)> data;
    // Optional back-pressure-aware chunk handler. When set, RangeFetcher invokes it
    // with chunk bytes and an ack callback that runs only once disk writes complete.
    std::function<void(Bytes, std::function<void(Result<void>)>)> dataAsync;
    std::function<void(Result<void>)> done;
};

// Thread-safe. fetch never blocks the caller.
class RangeFetcher {
public:
    RangeFetcher() = default;
    RangeFetcher(const RangeFetcher&) = delete;
    RangeFetcher& operator=(const RangeFetcher&) = delete;
    virtual ~RangeFetcher() = default;
    virtual void fetch(RangeCall call, RangeHandlers handlers, std::stop_token stop) = 0;
    // Resolves a fresh signed URL after a 401 or 403. Blocks the calling worker.
    virtual Result<void> refresh(std::stop_token) { return Error{Errc::Unauthorized, "URL cannot be refreshed", {}}; }
    // Resolves a fresh signed URL asynchronously without blocking the caller's lane thread.
    virtual void refreshAsync(std::stop_token stop, std::function<void(Result<void>)> done) {
        done(refresh(std::move(stop)));
    }
};

// Thread-safe. Starts at most `slots` tasks at once, highest priority first, FIFO within one priority.
// Default tasks leave 2 slots to Interactive ones. Background tasks use at most 2 and start only
// while no other task waits.
class RangeScheduler {
public:
    explicit RangeScheduler(unsigned slots = 6);
    ~RangeScheduler();
    RangeScheduler(const RangeScheduler&) = delete;
    RangeScheduler& operator=(const RangeScheduler&) = delete;
    // run receives a release function and calls it exactly once, from any thread.
    // preempt stops a running Background task when other work is submitted. It must not block.
    void submit(Priority priority, std::function<void(std::function<void()> release)> run, std::function<void()> preempt = {});
    unsigned peak() const;
private:
    struct State;
    // Release functions outlive the scheduler facade.
    std::shared_ptr<State> m_state;
    // Declared last: it stops and joins before the state it captures goes.
    std::jthread m_thread;
};

// Immutable options of one partial entry.
struct PartialOptions {
    // Sparse part file. Its bitmap is `<part>.bitmap`.
    std::filesystem::path part;
    std::filesystem::path final;
    std::optional<std::uint64_t> size;
    std::string key;
    MediaVariant variant = MediaVariant::Original;
    std::string contentType;
    // The URL names one immutable version, so Last-Modified with the total is a validator.
    bool immutableUrl = false;
    // The origin ignores Range: start with one stream.
    bool sequentialOrigin = false;
    // Fetch missing blocks at Background priority when no reader waits.
    bool fill = true;
    // Both are shared with other entries of one store.
    std::shared_ptr<RangeFetcher> fetcher;
    std::shared_ptr<RangeScheduler> scheduler;
    // Runs when the origin answers a Range with 200.
    std::function<void()> onSequentialOrigin;
    // Runs part-file writes, bitmap sync and promotion off the fetch thread (the Work lane).
    // Jobs of one entry run one at a time and in order. Empty runs them on the calling thread.
    std::function<void(Priority, std::function<void()>)> post;
    // Test hook on the file-work thread. False skips bitmap persistence, as a crash would.
    std::function<bool()> beforePersist;
    // Released with the entry, such as the lock that keeps other processes off the part file.
    std::shared_ptr<const void> hold;
    // Optional publication hook run on the file-work thread after part sync to publish `part`
    // to `final` under cache locks, clean old revisions, evict to budget, and return a pin
    // handle retained by the Partial until destruction. Empty renames `part` to `final` directly.
    std::function<Result<std::shared_ptr<const void>>(const std::filesystem::path& part, const std::filesystem::path& finalPath, std::uint64_t size)> publish;
};

// Immutable counters snapshot.
struct PartialStats {
    unsigned requests = 0;
    unsigned refreshed = 0;
    std::uint64_t received = 0;
    bool sequential = false;
    bool superseded = false;
    bool promoted = false;
    bool failed = false;
    // Prefetch and priority hints that could not be applied.
    unsigned droppedHints = 0;
};

// Thread-safe. One mutex guards blocks, calls, readers and the terminal state.
// Readers, leases and fetch handlers retain the entry, so it is shared.
class Partial : public std::enable_shared_from_this<Partial> {
public:
    static Result<std::shared_ptr<Partial>> open(PartialOptions options);
    ~Partial();
    Partial(const Partial&) = delete;
    Partial& operator=(const Partial&) = delete;
    MediaLease lease();
    // Wakes every reader with Cancelled and stops every call.
    void stop();
    // Wakes every reader with `reason` and stops every call. Returns after the running
    // file job of this entry ends, so no later write recreates a removed file.
    void abort(Error reason);
    PartialStats stats() const;
    std::uint64_t present() const;
    struct State;
    explicit Partial(std::unique_ptr<State> state);
    // Fetch handlers, readers and lease sources of this entry only.
    State& stateForFetch() const;
private:
    std::unique_ptr<State> m_state;
};

} // namespace nodetool::media::cache
