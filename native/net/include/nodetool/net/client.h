#pragma once

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/net/egress.h>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <limits>
#include <map>
#include <memory>
#include <optional>
#include <ratio>
#include <span>
#include <stop_token>
#include <string>
#include <string_view>
#include <type_traits>
#include <vector>

namespace nodetool::net {

// Default maximum buffered response body size (512 MiB).
inline constexpr std::uint64_t kDefaultMaxResponseBytes = std::uint64_t{512} << 20U;

// Decision returned by StreamHandlers::onData.
enum class SinkAction : std::uint8_t {
    Continue,  // Chunk accepted; keep receiving.
    Pause,     // Sink full; pause curl via CURL_WRITEFUNC_PAUSE until StreamControl::resume().
    Abort,     // Abort transfer cleanly.
};

class Client;
struct ClientOptions;

namespace detail {
struct ClientState;

// Adds `delta` to `now` on steady_clock without signed duration overflow or
// premature sub-millisecond saturation, saturating at `steady_clock::time_point::max()`.
constexpr std::chrono::steady_clock::time_point saturatingDeadline(
    std::chrono::steady_clock::time_point now,
    std::chrono::milliseconds delta) noexcept {
    using Clock = std::chrono::steady_clock;
    using Dur = Clock::duration;
    using Rep = Dur::rep;
    using URep = std::make_unsigned_t<Rep>;
    using Ratio = std::ratio_divide<std::chrono::milliseconds::period, Dur::period>;
    static_assert(std::is_signed_v<Rep>, "steady_clock::rep must be signed");
    static_assert(Ratio::num > 0 && Ratio::den > 0, "clock ratio must be positive");

    if (delta.count() <= 0) {
        return now;
    }

    constexpr Rep kMaxTick = Clock::time_point::max().time_since_epoch().count();
    const Rep nowTick = now.time_since_epoch().count();
    if (nowTick >= kMaxTick) {
        return Clock::time_point::max();
    }

    // Exact unsigned distance from nowTick to kMaxTick (safe for negative nowTick including min()).
    URep remainingTicks = 0;
    if (nowTick >= 0) {
        remainingTicks = static_cast<URep>(kMaxTick - nowTick);
    } else {
        const URep distToZero = static_cast<URep>(-(nowTick + Rep{1})) + URep{1};
        remainingTicks = static_cast<URep>(kMaxTick) + distToZero;
    }

    const auto deltaMsU = static_cast<std::uintmax_t>(delta.count());
    const auto remainingU = static_cast<std::uintmax_t>(remainingTicks);
    constexpr auto kNum = static_cast<std::uintmax_t>(Ratio::num);
    constexpr auto kDen = static_cast<std::uintmax_t>(Ratio::den);

    std::uintmax_t deltaTicksU = 0;
    if constexpr (kDen == 1U) {
        if (deltaMsU > remainingU / kNum) {
            return Clock::time_point::max();
        }
        deltaTicksU = deltaMsU * kNum;
    } else {
        const std::uintmax_t whole = deltaMsU / kDen;
        const std::uintmax_t rem = deltaMsU % kDen;
        if (whole > remainingU / kNum) {
            return Clock::time_point::max();
        }
        const std::uintmax_t base = whole * kNum;
        const std::uintmax_t extra = (rem * kNum) / kDen;
        if (extra > remainingU - base) {
            return Clock::time_point::max();
        }
        deltaTicksU = base + extra;
    }

    const URep remainingAfter = remainingTicks - static_cast<URep>(deltaTicksU);
    if (remainingAfter <= static_cast<URep>(kMaxTick)) {
        const Rep targetTick = kMaxTick - static_cast<Rep>(remainingAfter);
        return Clock::time_point{Dur{targetTick}};
    }
    const URep negMagMinus1 = remainingAfter - static_cast<URep>(kMaxTick) - URep{1};
    const Rep targetTick = -static_cast<Rep>(negMagMinus1) - Rep{1};
    return Clock::time_point{Dur{targetTick}};
}

// Tightens an optional monotonic deadline with `saturatingDeadline(now, effectiveTimeout)`
// whenever CURLOPT_TIMEOUT_MS overflows libcurl's `long` range and is disabled (0L).
constexpr std::chrono::steady_clock::time_point mergeOverflowTimeoutDeadline(
    std::optional<std::chrono::steady_clock::time_point> existingDeadline,
    std::chrono::steady_clock::time_point now,
    std::chrono::milliseconds effectiveTimeout) noexcept {
    const auto timeoutDeadline = saturatingDeadline(now, effectiveTimeout);
    if (existingDeadline.has_value() && *existingDeadline < timeoutDeadline) {
        return *existingDeadline;
    }
    return timeoutDeadline;
}

// Converts a millisecond duration to a libcurl `long` timeout option value.
// Returns 0 (disabled in libcurl) when `duration <= 0` or when `duration`
// exceeds the representable range of `LongT` or `steady_clock::duration`,
// letting the worker's 64-bit monotonic deadline enforce cancellation instead
// of truncating long waits on 32-bit `long` platforms (e.g. Windows).
template <typename LongT = long>
constexpr LongT curlTimeoutOptionMs(std::chrono::milliseconds duration) noexcept {
    using MsRep = std::chrono::milliseconds::rep;
    if (duration.count() <= 0) {
        return LongT{0};
    }
    constexpr MsRep kMaxLong = static_cast<MsRep>(std::numeric_limits<LongT>::max());
    constexpr MsRep kMaxClockMs =
        std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::duration::max()).count();
    constexpr MsRep kMaxSafe = (kMaxLong < kMaxClockMs) ? kMaxLong : kMaxClockMs;
    if (duration.count() > kMaxSafe) {
        return LongT{0};
    }
    return static_cast<LongT>(duration.count());
}

// Converts a positive millisecond connect timeout to a libcurl `long` value for
// CURLOPT_CONNECTTIMEOUT_MS. Unlike CURLOPT_TIMEOUT_MS (where 0 disables),
// libcurl treats CURLOPT_CONNECTTIMEOUT_MS=0 as its 300-second default, so
// positive durations are clamped to [1, std::numeric_limits<LongT>::max()] ms.
template <typename LongT = long>
constexpr LongT clampConnectTimeoutOptionMs(std::chrono::milliseconds duration) noexcept {
    using MsRep = std::chrono::milliseconds::rep;
    if (duration.count() <= 0) {
        return LongT{0};
    }
    constexpr MsRep kMaxLong = static_cast<MsRep>(std::numeric_limits<LongT>::max());
    if (duration.count() >= kMaxLong) {
        return std::numeric_limits<LongT>::max();
    }
    return static_cast<LongT>(duration.count());
}

enum class MultiPollStatus : std::uint8_t {
    Ok,
    RecoverableError,
    TerminalError,
};

enum class MultiPollAction : std::uint8_t {
    Continue,
    RetryAfterBackoff,
    FailAndRecover,
};

// Worker-thread-only bounded consecutive error tracker for curl_multi_poll.
class MultiPollFailureTracker {
public:
    explicit constexpr MultiPollFailureTracker(unsigned maxConsecutive = 8U) noexcept
        : m_maxConsecutive(maxConsecutive == 0U ? 1U : maxConsecutive) {}

    constexpr MultiPollAction observe(MultiPollStatus status) noexcept {
        if (status == MultiPollStatus::Ok) {
            m_consecutiveErrors = 0U;
            return MultiPollAction::Continue;
        }
        if (status == MultiPollStatus::TerminalError) {
            m_consecutiveErrors = 0U;
            return MultiPollAction::FailAndRecover;
        }
        ++m_consecutiveErrors;
        if (m_consecutiveErrors >= m_maxConsecutive) {
            m_consecutiveErrors = 0U;
            return MultiPollAction::FailAndRecover;
        }
        return MultiPollAction::RetryAfterBackoff;
    }

    constexpr unsigned consecutiveErrors() const noexcept { return m_consecutiveErrors; }
    constexpr void reset() noexcept { m_consecutiveErrors = 0U; }

private:
    unsigned m_maxConsecutive = 8U;
    unsigned m_consecutiveErrors = 0U;
};

// Per-instance test hooks (no global mutable state).
struct ClientTestHooks {
    // Optional override for curl_multi_poll status; nullopt delegates to libcurl.
    std::function<std::optional<MultiPollStatus>()> pollHook;
    // Optional hook invoked on the worker thread right before rebuilding curl_multi
    // after a terminal poll failure (used to test rebuild counts and shutdown races).
    std::function<void()> onBeforeMultiRebuild;
    // Optional CURLOPT_RESOLVE entries ("host:port:addr1,addr2") applied to easy handles.
    std::vector<std::string> resolveEntries;
    // When true, the first pinned-probe candidate socket opened by onOpenSocket is placed
    // in listening state so libcurl's connect() fails immediately and falls over to the
    // next candidate after closing the losing socket via onPinnedCloseSocket.
    bool failFirstPinnedCandidateConnect = false;
    // When > 0, simulates std::bad_alloc inside onPinnedSocket on the N-th (1-based)
    // non-removal socket registration so curl_multi_socket_action returns non-CURLM_OK.
    int failPinnedSocketInsertOnCall = 0;
    // When true, simulates curl_slist_append failure on the second CURLOPT_RESOLVE entry
    // (or first if only one entry exists) to verify leak-free error handling.
    bool failResolveAppend = false;
};

Client makeClientWithTestHooksForTest(ClientOptions options, ClientTestHooks hooks);

}  // namespace detail

struct WsRequest;
struct WsHandlers;
class WebSocket;

// Thread-safe handle allowing a streaming consumer or producer to resume a paused
// transfer or abort it from any thread. Holds a weak reference to Client state.
class StreamControl {
public:
    StreamControl() = default;
    void resume() const;
    void resumeSend() const;
    void abort(Error error = Error{Errc::Cancelled, "operation cancelled", {}}) const;
    explicit operator bool() const noexcept { return !m_state.expired(); }

private:
    friend class Client;
    friend struct detail::ClientState;
    StreamControl(std::weak_ptr<detail::ClientState> state, std::uint64_t id) noexcept
        : m_state(std::move(state)), m_id(id) {}
    std::weak_ptr<detail::ClientState> m_state;
    std::uint64_t m_id = 0;
};

// Result of one streaming request-body read callback.
struct BodyReadResult {
    std::size_t bytes = 0;  // Bytes written to output span.
    bool eof = false;       // True when all request body bytes have been produced.
    bool pause = false;     // True to pause upload via CURL_READFUNC_PAUSE until resumeSend().
    bool abort = false;     // True to abort transfer.
};

// Streaming request-body producer. Runs on the Client worker thread.
using BodyReader = std::function<BodyReadResult(std::span<std::byte> out, StreamControl control)>;

// Immutable HTTP request descriptor.
struct Request {
    std::string method = "GET";
    std::string url;
    std::vector<Header> headers;
    Bytes body;                                 // Buffered request body (ignored if bodyReader is set)
    BodyReader bodyReader;                      // Optional streaming request body producer
    std::optional<std::uint64_t> contentLength; // Optional length for bodyReader; omit for chunked
    Priority priority = Priority::Default;
    bool publicOnly = false;                    // Skip EgressPolicy OriginRules (never inject secrets)
    int maxRedirects = 5;                       // 0 disables redirect following and returns 3xx
    std::optional<std::chrono::milliseconds> connectTimeout;
    std::optional<std::chrono::milliseconds> timeout;
    std::uint64_t maxResponseBytes = kDefaultMaxResponseBytes;
    std::shared_ptr<const EgressPolicy> egress; // Optional per-request policy override
    // Optional monotonic wall-clock deadline enforced across both queueing and transfer.
    std::optional<std::chrono::steady_clock::time_point> deadline;
    // Keep EgressPolicy routing/allowlist/peer checks while suppressing all policy header/secret injection.
    bool credentialFreeProbe = false;
};

// Immutable HTTP response head.
struct ResponseHead {
    int status = 0;
    std::string statusText;
    std::string finalUrl;
    std::vector<Header> headers;
    // False for an HTTP/1.x response body delimited only by connection close.
    bool framed = true;

    std::optional<std::string_view> header(std::string_view name) const noexcept;
    std::map<std::string, std::string> lowerHeaders() const;
};

// Immutable buffered HTTP response.
struct Response {
    ResponseHead head;
    Bytes body;
};

// Callback invoked on the Client worker thread after the Step 1 probe response completes
// during Client::pinnedExchange. Return the Step 2 Request to execute on the exact same
// socket, or an Error to abort the exchange without sending Step 2.
using PinnedStepBuilder = std::function<Result<Request>(const Response&)>;

// Push-based streaming callbacks. Invoked on the Client worker thread without
// internal locks held; callbacks must not block.
struct StreamHandlers {
    // Called once on the Client worker thread when the transfer leaves the pending
    // queue and is admitted to libcurl.
    std::function<void()> onStart;

    // Called once when final (non-redirect) response headers arrive.
    // Return false to abort the transfer before any body bytes reach onData.
    std::function<bool(const ResponseHead&)> onHeaders;

    // Called for each response body chunk. Return SinkAction::Pause to apply back-pressure
    // via CURL_WRITEFUNC_PAUSE; libcurl re-delivers this chunk after StreamControl::resume().
    std::function<SinkAction(std::span<const std::byte>, StreamControl)> onData;
};

// Minimum pull-stream buffer cap (matches CURL_MAX_WRITE_SIZE = 16 KiB,
// the maximum chunk size libcurl can deliver to a write callback).
inline constexpr std::size_t kMinStreamBufferedBytes = 16384U;

// Buffer bounds for pull-based ResponseStream. Values below
// kMinStreamBufferedBytes are clamped to kMinStreamBufferedBytes.
struct StreamOptions {
    std::size_t maxBufferedBytes = std::size_t{64} * 1024U;
    std::size_t resumeThreshold = 0;  // 0 defaults to maxBufferedBytes / 2
};

// Thread-safe snapshot of client counters.
struct NetStats {
    std::uint64_t requests = 0;
    std::uint64_t refused = 0;
    std::uint64_t cancelled = 0;
    std::uint64_t pausedCount = 0;
    std::uint64_t socketsClosed = 0;
};

// Client configuration. Immutable value.
struct ClientOptions {
    unsigned maxConcurrent = 6;
    std::size_t maxQueued = 1024;
    std::size_t maxBackgroundQueued = 256;
    std::chrono::milliseconds defaultConnectTimeout{15000};
    std::chrono::milliseconds defaultTimeout{0};  // 0 = no overall transfer timeout
    bool useSystemProxy = false;                  // Loopback is always direct regardless
    std::shared_ptr<const EgressPolicy> egress;   // Optional default egress policy
};

// One owning thread for waitHeaders/read; cancel() and stats are thread-safe.
// Pull-based bounded-back-pressure HTTP response stream. Destructor cancels.
class [[nodiscard]] ResponseStream {
public:
    ResponseStream() = default;
    ResponseStream(ResponseStream&&) noexcept;
    ResponseStream& operator=(ResponseStream&&) noexcept;
    ~ResponseStream();
    ResponseStream(const ResponseStream&) = delete;
    ResponseStream& operator=(const ResponseStream&) = delete;

    // Worker thread only. Waits for final response headers (or error/cancel).
    Result<ResponseHead> waitHeaders(std::stop_token stop = {});

    // Worker thread only. Reads the next buffered chunk. Empty Bytes signals clean EOF.
    Result<Bytes> read(std::stop_token stop = {});

    // Thread-safe. Cancels the in-flight transfer immediately.
    void cancel();

    // Thread-safe buffer occupancy snapshots.
    std::size_t bufferedBytes() const noexcept;
    std::size_t peakBufferedBytes() const noexcept;

private:
    friend class Client;
    struct State;
    explicit ResponseStream(std::shared_ptr<State> state) noexcept;
    // Consumer and Client worker callbacks have independent lifetimes.
    std::shared_ptr<State> m_state;
};

// Thread-safe HTTP client backed by one libcurl curl_multi worker thread (std::jthread).
// Every CURL easy handle is created, driven, paused, resumed, and destroyed solely on
// the worker thread. Cross-thread requests, cancellations, resumes, and shutdown are
// handed off through a mutex-guarded queue and curl_multi_wakeup.
class Client {
public:
    explicit Client(ClientOptions options = {});
    ~Client();
    Client(const Client&) = delete;
    Client& operator=(const Client&) = delete;

    // Buffered request returning Status + Headers + Bytes body via nodetool::Op<T>.
    Op<Response> send(Request request, std::stop_token stop = {});

    // Push-based streaming request with bounded back-pressure via CURL_WRITEFUNC_PAUSE.
    // The returned Op completes with the final ResponseHead when the transfer finishes.
    Op<ResponseHead> stream(Request request, StreamHandlers handlers, std::stop_token stop = {});

    // Pull-based streaming request with a bounded internal queue and automatic curl pause/resume.
    ResponseStream openStream(Request request, StreamOptions options = {}, std::stop_token stop = {});

    // Two-step connection-pinned HTTP/1.1 exchange on a private isolated connection:
    // 1. Sends `probe` on a dedicated fresh HTTP/1.1 connection (never shared with the pool).
    // 2. Invokes `buildNext(probeResponse)` on the worker thread; returning an Error aborts
    //    without sending Step 2.
    // 3. Sends the Step 2 Request strictly over the exact TCP/TLS socket opened by `probe`
    //    (refusing any new socket open and verifying CURLINFO_NUM_CONNECTS == 0), then tears
    //    down the isolated connection on completion. Redirects are disabled on both steps.
    Op<Response> pinnedExchange(Request probe, PinnedStepBuilder buildNext, std::stop_token stop = {});

    // Opens a thread-safe WebSocket connection inheriting Client defaults (egress policy,
    // connect timeout, proxy mode) when not overridden on `request`. Include
    // <nodetool/net/websocket.h> for WsRequest, WsHandlers, and WebSocket definitions.
    WebSocket connectWebSocket(WsRequest request, WsHandlers handlers, std::stop_token stop = {});

    // Stops admission, cancels all queued and active transfers, and joins the worker thread.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline =
                                std::chrono::steady_clock::time_point::max());

    // Thread-safe counter snapshot.
    NetStats stats() const noexcept;

private:
    friend Client detail::makeClientWithTestHooksForTest(ClientOptions options, detail::ClientTestHooks hooks);
    explicit Client(std::shared_ptr<detail::ClientState> state) noexcept;
    // Shared weakly with StreamControl and stop callbacks so outliving handles expire cleanly.
    std::shared_ptr<detail::ClientState> m_state;
};

}  // namespace nodetool::net
