#pragma once

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/net/egress.h>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <span>
#include <stop_token>
#include <string>
#include <string_view>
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

namespace detail {
struct ClientState;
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
    // Shared weakly with StreamControl and stop callbacks so outliving handles expire cleanly.
    std::shared_ptr<detail::ClientState> m_state;
};

}  // namespace nodetool::net
