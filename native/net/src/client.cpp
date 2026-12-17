#include "nodetool/net/client.h"
#include "nodetool/net/websocket.h"

#include "nodetool/core/deadline_mutex.h"
#include "nodetool/core/detail/thread_role.h"

#include <curl/curl.h>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <array>
#include <atomic>
#include <cassert>
#include <charconv>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <deque>
#include <limits>
#include <mutex>
#include <new>
#include <optional>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <utility>
#include <variant>
#include <vector>

namespace nodetool::net {
namespace detail {
std::vector<Header> buildCredentialFreeProbeHeaders(
    const EgressPolicy* policy,
    const EgressRoute& route,
    const std::vector<Header>& requestHeaders);
void stripCrossOriginCredentialHeaders(
    const EgressPolicy* policy,
    const std::optional<std::size_t>& initialRuleIndex,
    std::vector<Header>& headers);
}  // namespace detail
namespace {

// Worker-thread only; single-owner RAII guard for a newly created curl_socket_t.
class ScopedCurlSocket {
public:
    explicit ScopedCurlSocket(curl_socket_t fd = CURL_SOCKET_BAD) noexcept : m_fd(fd) {}
    ~ScopedCurlSocket() { reset(); }
    ScopedCurlSocket(const ScopedCurlSocket&) = delete;
    ScopedCurlSocket& operator=(const ScopedCurlSocket&) = delete;

    curl_socket_t get() const noexcept { return m_fd; }
    curl_socket_t release() noexcept { return std::exchange(m_fd, CURL_SOCKET_BAD); }
    void reset() noexcept {
        if (m_fd != CURL_SOCKET_BAD) {
#ifdef _WIN32
            (void)::closesocket(m_fd);
#else
            (void)::close(m_fd);
#endif
            m_fd = CURL_SOCKET_BAD;
        }
    }

private:
    curl_socket_t m_fd = CURL_SOCKET_BAD;
};

// Stateless deleters; thread-safe.
struct CurlMultiDeleter {
    void operator()(CURLM* m) const noexcept {
        if (m != nullptr) {
            curl_multi_cleanup(m);
        }
    }
};
struct CurlEasyDeleter {
    void operator()(CURL* e) const noexcept {
        if (e != nullptr) {
            curl_easy_cleanup(e);
        }
    }
};
struct CurlSlistDeleter {
    void operator()(curl_slist* l) const noexcept {
        if (l != nullptr) {
            curl_slist_free_all(l);
        }
    }
};
using CurlMultiPtr = std::unique_ptr<CURLM, CurlMultiDeleter>;
using CurlEasyPtr = std::unique_ptr<CURL, CurlEasyDeleter>;
using CurlSlistPtr = std::unique_ptr<curl_slist, CurlSlistDeleter>;

// Process-wide libcurl one-time initialization. Throwing on failure leaves
// `initFlag` unset per std::call_once semantics so later Client constructions
// can retry cleanly; libcurl global state is intentionally retained for process
// lifetime because curl_global_cleanup() is unsafe while Clients may still exist.
void ensureCurlGlobalInit() {
    static std::once_flag initFlag;
    std::call_once(initFlag, [] {
        if (curl_global_init(CURL_GLOBAL_DEFAULT) != CURLE_OK) {
            throw std::runtime_error("curl_global_init failed");
        }
    });
}

using MsRep = std::chrono::milliseconds::rep;
using detail::toLowerAscii;

#ifdef CURL_WRITEFUNC_ERROR
constexpr std::size_t kCurlWriteAbort = CURL_WRITEFUNC_ERROR;
#else
constexpr std::size_t kCurlWriteAbort = 0U;
#endif

int clampPollTimeoutMs(MsRep remainingMs, int maxTimeoutMs) noexcept {
    const MsRep hi = static_cast<MsRep>(std::max(0, maxTimeoutMs));
    return static_cast<int>(std::clamp<MsRep>(remainingMs, MsRep{0}, hi));
}

detail::MultiPollStatus classifyCurlMultiPoll(CURLMcode rc) noexcept {
    if (rc == CURLM_OK) {
        return detail::MultiPollStatus::Ok;
    }
    switch (rc) {
    case CURLM_BAD_HANDLE:
    case CURLM_OUT_OF_MEMORY:
    case CURLM_INTERNAL_ERROR:
#if LIBCURL_VERSION_NUM >= 0x075400
    case CURLM_UNRECOVERABLE_POLL:
#endif
        return detail::MultiPollStatus::TerminalError;
    default:
        return detail::MultiPollStatus::RecoverableError;
    }
}

std::string trimAscii(std::string_view s) {
    const auto first = s.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos) {
        return {};
    }
    const auto last = s.find_last_not_of(" \t\r\n");
    return std::string(s.substr(first, last - first + 1));
}

bool containsHeaderLineBreak(std::string_view s) noexcept {
    for (unsigned char c : s) {
        if (c == '\r' || c == '\n' || c == '\0') {
            return true;
        }
    }
    return false;
}

bool isRedirectStatus(int status) noexcept {
    return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
}

bool isHttpOrHttpsUrl(std::string_view url) {
    const auto pos = url.find("://");
    if (pos == std::string_view::npos) {
        return false;
    }
    const std::string scheme = toLowerAscii(url.substr(0, pos));
    return scheme == "http" || scheme == "https";
}

bool isLoopbackUrl(std::string_view url) {
    const auto schemeEnd = url.find("://");
    if (schemeEnd == std::string_view::npos) {
        return false;
    }
    const auto hostStart = schemeEnd + 3;
    const auto authEnd = url.find_first_of("/?#", hostStart);
    std::string_view authority = url.substr(hostStart, authEnd == std::string_view::npos ? std::string_view::npos : authEnd - hostStart);
    std::string_view host = authority;
    if (!authority.empty() && authority.front() == '[') {
        const auto close = authority.find(']');
        if (close != std::string_view::npos) {
            host = authority.substr(1, close - 1);
        }
    } else if (const auto colon = authority.rfind(':'); colon != std::string_view::npos) {
        host = authority.substr(0, colon);
    }
    return isLoopbackIpLiteral(host);
}

bool routeRestrictsDestinationIp(const EgressPolicy* egress, const EgressRoute& route) noexcept {
    if (egress == nullptr) {
        return false;
    }
    if (route.kind == EgressRoute::Kind::Public && static_cast<bool>(egress->config().addressAllowed)) {
        return true;
    }
    return !route.allowLoopback || !route.allowPrivateIp;
}

Error mapCurlError(CURLcode code, std::string_view detailMessage) {
    std::string message = detailMessage.empty() ? std::string(curl_easy_strerror(code)) : std::string(detailMessage);
    if (code == CURLE_OPERATION_TIMEDOUT) {
        return Error{Errc::Timeout, std::move(message), {}, true};
    }
    if (code == CURLE_COULDNT_CONNECT || code == CURLE_COULDNT_RESOLVE_HOST ||
        code == CURLE_COULDNT_RESOLVE_PROXY || code == CURLE_RECV_ERROR ||
        code == CURLE_SEND_ERROR || code == CURLE_GOT_NOTHING || code == CURLE_PARTIAL_FILE) {
        return Error{Errc::Offline, std::move(message), {}, true};
    }
    return Error{Errc::Internal, std::move(message), {}, false};
}

// Constructs an Error without letting a secondary std::bad_alloc escape recovery paths.
Error makeSafeError(Errc code, std::string_view message, std::string&& subject, bool retryable) noexcept {
    Error err;
    err.code = code;
    err.retryable = retryable;
    err.subject = std::move(subject);
    try {
        err.message.assign(message.data(), message.size());
    } catch (...) {
        err.message.clear();
    }
    return err;
}

// Thread-safe atomic counters shared within Client state.
struct NetCounters {
    std::atomic<std::uint64_t> requests{0};
    std::atomic<std::uint64_t> refused{0};
    std::atomic<std::uint64_t> cancelled{0};
    std::atomic<std::uint64_t> pausedCount{0};
    std::atomic<std::uint64_t> socketsClosed{0};

    NetStats snapshot() const noexcept {
        return {
            .requests = requests.load(std::memory_order_relaxed),
            .refused = refused.load(std::memory_order_relaxed),
            .cancelled = cancelled.load(std::memory_order_relaxed),
            .pausedCount = pausedCount.load(std::memory_order_relaxed),
            .socketsClosed = socketsClosed.load(std::memory_order_relaxed),
        };
    }
};

struct Transfer;

// Stop-callback functor pushing cancellation into Client state and waking curl_multi.
struct CancelNotifier {
    std::weak_ptr<detail::ClientState> state;
    std::uint64_t id = 0;
    void operator()() const noexcept;
};

}  // namespace

namespace detail {

// Thread-safe shared state of Client.
// - mutex guards pending queues, cancels, resumeRecv, resumeSend, aborts, stopping, exited,
//   workerId, externalShutdownActive, and serializes curl_multi_wakeup calls.
// - shutdownMutex serializes external shutdown() calls.
// - counters is declared before multi so even fallback ~ClientState destruction closes
//   pooled sockets while counters is still alive; normal shutdown also resets multi on
//   the worker thread before setting exited.
struct ClientState {
    ClientOptions options;
    ClientTestHooks testHooks;
    std::atomic<std::uint64_t> nextId{1};
    NetCounters counters;
    CurlMultiPtr multi;

    std::mutex mutex;
    std::condition_variable queueCv;
    std::condition_variable ended;
    DeadlineMutex shutdownMutex;
    std::array<std::deque<std::unique_ptr<Transfer>>, 3> pending;  // guarded by mutex
    std::size_t pendingCount = 0;                                  // guarded by mutex
    std::deque<std::uint64_t> cancels;                             // guarded by mutex
    std::deque<std::uint64_t> resumeRecv;                          // guarded by mutex
    std::deque<std::uint64_t> resumeSend;                          // guarded by mutex
    std::deque<std::pair<std::uint64_t, Error>> aborts;            // guarded by mutex
    bool stopping = false;                                         // guarded by mutex
    bool exited = false;                                           // guarded by mutex
    bool externalShutdownActive = false;                           // guarded by mutex
    std::thread::id workerId;                                      // guarded by mutex

    // Declared last among worker-referenced resources; joined in shutdown() / ~Client(),
    // or detached if the last Client handle is dropped from the worker thread itself.
    std::jthread worker;

    explicit ClientState(ClientOptions opts, ClientTestHooks hooks = {})
        : options(std::move(opts)), testHooks(std::move(hooks)) {
        ensureCurlGlobalInit();
        options.maxConcurrent = std::max(1U, options.maxConcurrent);
        multi.reset(curl_multi_init());
        if (!multi) {
            throw std::runtime_error("curl_multi_init failed");
        }
    }

    ~ClientState() {
        if (worker.joinable() && worker.get_id() == std::this_thread::get_id()) {
            worker.detach();
        }
    }
    ClientState(const ClientState&) = delete;
    ClientState& operator=(const ClientState&) = delete;

    static StreamControl makeControl(std::weak_ptr<ClientState> state, std::uint64_t id) noexcept {
        return StreamControl(std::move(state), id);
    }

    // Caller must hold `mutex`.
    void wakeupLocked() noexcept {
        queueCv.notify_all();
        if (multi) {
            (void)curl_multi_wakeup(multi.get());
        }
    }

    void requestCancel(std::uint64_t id) noexcept {
        try {
            std::lock_guard lock(mutex);
            if (stopping) {
                return;
            }
            cancels.push_back(id);
            wakeupLocked();
        } catch (...) {
            std::fputs("nodetool_net: requestCancel failed\n", stderr);
        }
    }

    void requestResumeRecv(std::uint64_t id) noexcept {
        try {
            std::lock_guard lock(mutex);
            if (stopping) {
                return;
            }
            resumeRecv.push_back(id);
            wakeupLocked();
        } catch (...) {
            std::fputs("nodetool_net: requestResumeRecv failed\n", stderr);
        }
    }

    void requestResumeSend(std::uint64_t id) noexcept {
        try {
            std::lock_guard lock(mutex);
            if (stopping) {
                return;
            }
            resumeSend.push_back(id);
            wakeupLocked();
        } catch (...) {
            std::fputs("nodetool_net: requestResumeSend failed\n", stderr);
        }
    }

    void requestAbort(std::uint64_t id, Error error) noexcept {
        try {
            std::lock_guard lock(mutex);
            if (stopping) {
                return;
            }
            aborts.emplace_back(id, std::move(error));
            wakeupLocked();
        } catch (...) {
            std::fputs("nodetool_net: requestAbort failed\n", stderr);
        }
    }
};

}  // namespace detail

namespace {

void CancelNotifier::operator()() const noexcept {
    if (auto locked = state.lock()) {
        locked->requestCancel(id);
    }
}

enum class PinnedPhase : std::uint8_t {
    None,
    Probe,
    FollowUp,
};

// Worker-thread-only socket observer for an isolated pinnedExchange CURLM.
// Declared before Transfer::pinnedMulti so curl_multi_cleanup close callbacks
// always observe a live PinnedSocketState.
struct PinnedSocketState {
    NetCounters* counters = nullptr;
    // Candidate sockets opened during Step 1 mapped to their target peer address.
    std::unordered_map<curl_socket_t, sockaddr_storage> candidatePeers;
    curl_socket_t activeSocket = CURL_SOCKET_BAD;
    bool hasConnectedPeer = false;
    sockaddr_storage connectedPeer{};
    bool activeSocketClosed = false;
    bool newSocketRejected = false;
};

// Worker-thread-owned transfer state after dequeue. Constructed on the submitting
// thread (attaching stop callbacks), handed off through pending queue to the worker
// thread, and destroyed on the worker thread outside Impl::mutex.
struct Transfer {
    std::uint64_t id = 0;
    Request request;
    StreamHandlers handlers;
    bool streaming = false;
    PinnedPhase pinnedPhase = PinnedPhase::None;
    PinnedStepBuilder pinnedNextBuilder;
    std::string pinnedProbeOrigin;
    std::variant<Completion<Response>, Completion<ResponseHead>> completion;
    std::stop_token opStop;
    std::stop_token extStop;
    std::optional<std::stop_callback<CancelNotifier>> opStopCb;
    std::optional<std::stop_callback<CancelNotifier>> extStopCb;

    // Effective policy (per-request override or client default; may be null).
    std::shared_ptr<const EgressPolicy> egress;
    std::weak_ptr<detail::ClientState> clientWeak;
    NetCounters* counters = nullptr;

    // Mutable hop state — worker thread only.
    std::string currentMethod;
    std::string currentUrl;
    std::vector<Header> currentHeaders;
    Bytes currentBody;
    bool hasBodyReader = false;
    int hops = 0;
    std::string initialOrigin;
    std::optional<std::size_t> initialRuleIndex;
    EgressRoute currentRoute;

    // Pinned-exchange isolated multi state (worker thread only).
    // pinnedSocketState MUST outlive pinnedMulti; easy MUST be removed and destroyed
    // before pinnedMulti.
    PinnedSocketState pinnedSocketState;
    std::unordered_map<curl_socket_t, short> pinnedSockets;
    std::optional<std::chrono::steady_clock::time_point> pinnedTimerDeadline;
    CurlMultiPtr pinnedMulti;

    CurlEasyPtr easy;
    CurlSlistPtr wireHeaders;
    CurlSlistPtr resolveList;
    bool failNextPinnedCandidateConnect = false;
    int failPinnedSocketInsertOnCall = 0;
    int pinnedSocketInsertCalls = 0;
    char errorBuf[CURL_ERROR_SIZE] = {};
    int status = 0;
    std::string statusText;
    std::vector<Header> respHeaders;
    std::string location;
    bool redirecting = false;
    bool headersEmitted = false;
    bool writePaused = false;
    bool readPaused = false;
    bool abortedByHeaders = false;
    bool abortedBySink = false;
    bool abortedByBodyReader = false;
    bool addressRefused = false;
    bool tooLarge = false;
    std::optional<Error> callbackError;
    std::optional<Error> explicitAbortError;
    std::uint64_t receivedBytes = 0;
    std::vector<std::byte> bufferedBody;
    ResponseHead finalHead;

    void recordCallbackError(Errc code, const char* fallbackMsg, const std::exception* ex = nullptr) noexcept {
        try {
            std::string msg = fallbackMsg;
            if (ex != nullptr && ex->what() != nullptr && ex->what()[0] != '\0') {
                msg += ": ";
                msg += ex->what();
            }
            callbackError = Error{code, std::move(msg), currentUrl, false};
        } catch (...) {
            callbackError.emplace();
            callbackError->code = code;
            callbackError->retryable = false;
        }
    }

    bool isStopRequested() const noexcept {
        return opStop.stop_requested() || extStop.stop_requested();
    }

    void completeError(Error err) noexcept {
        try {
            std::visit([&](auto& c) { c.complete(std::move(err)); }, completion);
        } catch (...) {
            std::fputs("nodetool_net: completeError failed\n", stderr);
        }
    }

    void completeSuccess() {
        if (auto* buffered = std::get_if<Completion<Response>>(&completion)) {
            Response resp;
            resp.head = std::move(finalHead);
            resp.body = Bytes(std::move(bufferedBody));
            buffered->complete(std::move(resp));
        } else if (auto* streamed = std::get_if<Completion<ResponseHead>>(&completion)) {
            streamed->complete(std::move(finalHead));
        }
    }

    bool computeFramed() const {
        if (easy) {
            long httpVersion = 0;
            if (curl_easy_getinfo(easy.get(), CURLINFO_HTTP_VERSION, &httpVersion) == CURLE_OK &&
                httpVersion >= CURL_HTTP_VERSION_2_0) {
                return true;
            }
        }
        if (currentMethod == "HEAD" || status == 204 || status == 304 || (status >= 100 && status < 200)) {
            return true;
        }
        for (const auto& h : respHeaders) {
            const std::string lower = toLowerAscii(h.name);
            if (lower == "content-length") {
                return true;
            }
            if (lower == "transfer-encoding" && toLowerAscii(h.value).find("chunked") != std::string::npos) {
                return true;
            }
        }
        return false;
    }

    bool emitHeaders() {
        if (headersEmitted) {
            return !abortedByHeaders;
        }
        headersEmitted = true;
        if (status == 0 && easy) {
            long code = 0;
            if (curl_easy_getinfo(easy.get(), CURLINFO_RESPONSE_CODE, &code) == CURLE_OK) {
                status = static_cast<int>(code);
            }
        }
        finalHead.status = status;
        finalHead.statusText = statusText;
        finalHead.finalUrl = currentUrl;
        finalHead.headers = respHeaders;
        finalHead.framed = computeFramed();
        if (streaming && handlers.onHeaders) {
            if (!handlers.onHeaders(finalHead)) {
                abortedByHeaders = true;
                return false;
            }
        }
        return true;
    }
};

std::vector<Header> buildDefaultHopHeaders(const std::vector<Header>& requestHeaders,
                                           bool isRedirectHop,
                                           bool sameOrigin) {
    std::vector<Header> out;
    out.reserve(requestHeaders.size());
    for (const auto& h : requestHeaders) {
        if (h.name.empty() || containsHeaderLineBreak(h.name) || containsHeaderLineBreak(h.value)) {
            continue;
        }
        if (isRedirectHop && !sameOrigin && isAuthHeaderName(h.name)) {
            continue;
        }
        out.push_back(h);
    }
    return out;
}

size_t onHeader(char* ptr, size_t size, size_t nmemb, void* user) noexcept {
    const size_t total = size * nmemb;
    auto* t = static_cast<Transfer*>(user);
    if (t == nullptr) {
        return kCurlWriteAbort;
    }
    try {
        const std::string_view line(ptr, total);
        if (line.starts_with("HTTP/")) {
            t->respHeaders.clear();
            t->location.clear();
            t->statusText.clear();
            t->status = 0;
            t->redirecting = false;
            t->receivedBytes = 0;
            const std::string trimmed = trimAscii(line);
            const auto sp1 = trimmed.find(' ');
            if (sp1 != std::string::npos) {
                const auto sp2 = trimmed.find(' ', sp1 + 1);
                const std::string codeStr =
                    trimmed.substr(sp1 + 1, sp2 == std::string::npos ? std::string::npos : sp2 - sp1 - 1);
                int parsedStatus = 0;
                const auto res = std::from_chars(codeStr.data(), codeStr.data() + codeStr.size(), parsedStatus);
                if (res.ec == std::errc{}) {
                    t->status = parsedStatus;
                }
                if (sp2 != std::string::npos) {
                    t->statusText = trimAscii(trimmed.substr(sp2 + 1));
                }
            }
            return total;
        }
        if (line == "\r\n" || line == "\n") {
            if (t->status >= 200) {
                t->redirecting = isRedirectStatus(t->status) && !t->location.empty() && t->request.maxRedirects > 0;
                if (!t->redirecting && !t->emitHeaders()) {
                    return kCurlWriteAbort;  // Abort before body bytes reach sink.
                }
            }
            return total;
        }
        if (const auto colon = line.find(':'); colon != std::string_view::npos) {
            std::string name = trimAscii(line.substr(0, colon));
            std::string value = trimAscii(line.substr(colon + 1));
            if (toLowerAscii(name) == "location") {
                t->location = value;
            }
            if (!name.empty()) {
                t->respHeaders.push_back({std::move(name), std::move(value)});
            }
        }
        return total;
    } catch (const std::bad_alloc& ex) {
        t->recordCallbackError(Errc::Internal, "response header allocation failed", &ex);
        return kCurlWriteAbort;
    } catch (const std::exception& ex) {
        t->recordCallbackError(Errc::Internal, "response header callback threw", &ex);
        return kCurlWriteAbort;
    } catch (...) {
        t->recordCallbackError(Errc::Internal, "response header callback threw unknown exception");
        return kCurlWriteAbort;
    }
}

size_t onWrite(char* ptr, size_t size, size_t nmemb, void* user) noexcept {
    const size_t total = size * nmemb;
    auto* t = static_cast<Transfer*>(user);
    if (t == nullptr) {
        return kCurlWriteAbort;
    }
    try {
        // Enforce maxResponseBytes on every hop, including discarded 3xx redirect bodies.
        if (total > 0) {
            if (total > t->request.maxResponseBytes ||
                t->receivedBytes > t->request.maxResponseBytes - total) {
                t->tooLarge = true;
                return kCurlWriteAbort;
            }
        }
        if (t->redirecting) {
            t->receivedBytes += total;
            return total;
        }
        if (!t->emitHeaders()) {
            return kCurlWriteAbort;
        }
        if (total == 0) {
            return 0;
        }
        if (t->streaming) {
            if (t->handlers.onData) {
                const auto span = std::span<const std::byte>(reinterpret_cast<const std::byte*>(ptr), total);
                const StreamControl control = detail::ClientState::makeControl(t->clientWeak, t->id);
                const SinkAction action = t->handlers.onData(span, control);
                if (action == SinkAction::Pause) {
                    t->writePaused = true;
                    t->counters->pausedCount.fetch_add(1, std::memory_order_relaxed);
                    return CURL_WRITEFUNC_PAUSE;
                }
                if (action == SinkAction::Abort) {
                    t->abortedBySink = true;
                    return kCurlWriteAbort;
                }
            }
            t->receivedBytes += total;
            return total;
        }
        const auto oldSize = t->bufferedBody.size();
        t->bufferedBody.resize(oldSize + total);
        std::memcpy(t->bufferedBody.data() + oldSize, ptr, total);
        t->receivedBytes += total;
        return total;
    } catch (const std::bad_alloc& ex) {
        t->recordCallbackError(Errc::Internal, "response sink allocation failed", &ex);
        return kCurlWriteAbort;
    } catch (const std::exception& ex) {
        t->recordCallbackError(Errc::Internal, "response sink threw", &ex);
        return kCurlWriteAbort;
    } catch (...) {
        t->recordCallbackError(Errc::Internal, "response sink threw unknown exception");
        return kCurlWriteAbort;
    }
}

size_t onRead(char* ptr, size_t size, size_t nmemb, void* user) noexcept {
    const size_t capacity = size * nmemb;
    auto* t = static_cast<Transfer*>(user);
    if (t == nullptr || !t->hasBodyReader || !t->request.bodyReader) {
        return 0;
    }
    try {
        const StreamControl control = detail::ClientState::makeControl(t->clientWeak, t->id);
        const auto span = std::span<std::byte>(reinterpret_cast<std::byte*>(ptr), capacity);
        const BodyReadResult res = t->request.bodyReader(span, control);
        if (res.abort) {
            t->abortedByBodyReader = true;
            return CURL_READFUNC_ABORT;
        }
        if (res.pause) {
            t->readPaused = true;
            return CURL_READFUNC_PAUSE;
        }
        if (res.eof && res.bytes == 0) {
            return 0;
        }
        return std::min(res.bytes, capacity);
    } catch (const std::bad_alloc& ex) {
        t->recordCallbackError(Errc::Internal, "request body reader allocation failed", &ex);
        return CURL_READFUNC_ABORT;
    } catch (const std::exception& ex) {
        t->recordCallbackError(Errc::Internal, "request body reader threw", &ex);
        return CURL_READFUNC_ABORT;
    } catch (...) {
        t->recordCallbackError(Errc::Internal, "request body reader threw unknown exception");
        return CURL_READFUNC_ABORT;
    }
}

curl_socket_t onOpenSocket(void* user, curlsocktype, curl_sockaddr* address) noexcept {
    auto* t = static_cast<Transfer*>(user);
    if (t == nullptr || address == nullptr) {
        return CURL_SOCKET_BAD;
    }
    if (t->egress) {
        bool allowed = false;
        try {
            allowed = t->egress->isAddressAllowed(t->currentRoute, &address->addr);
        } catch (...) {
            t->addressRefused = true;
            return CURL_SOCKET_BAD;
        }
        if (!allowed) {
            t->addressRefused = true;
            return CURL_SOCKET_BAD;
        }
    }
    ScopedCurlSocket sock(::socket(address->family, address->socktype, address->protocol));
    if (sock.get() == CURL_SOCKET_BAD) {
        return CURL_SOCKET_BAD;
    }
    if (t->pinnedPhase == PinnedPhase::Probe) {
        sockaddr_storage peer{};
        const std::size_t copyLen = std::min<std::size_t>(address->addrlen, sizeof(sockaddr_storage));
        std::memcpy(&peer, &address->addr, copyLen);
        try {
            t->pinnedSocketState.candidatePeers[sock.get()] = peer;
        } catch (...) {
            return CURL_SOCKET_BAD;
        }
        if (t->failNextPinnedCandidateConnect && address->family == AF_INET) {
            t->failNextPinnedCandidateConnect = false;
            // Place the first candidate socket in listening state so libcurl's connect()
            // fails immediately on every OS and closes it via onPinnedCloseSocket before
            // advancing to the second candidate.
            sockaddr_in bindAddr{};
            bindAddr.sin_family = AF_INET;
            bindAddr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            bindAddr.sin_port = 0;
            if (::bind(sock.get(), reinterpret_cast<const sockaddr*>(&bindAddr), sizeof(bindAddr)) == 0) {
                (void)::listen(sock.get(), 1);
            }
        }
    }
    return sock.release();
}

int onCloseSocket(void* user, curl_socket_t fd) noexcept {
    static_cast<NetCounters*>(user)->socketsClosed.fetch_add(1, std::memory_order_relaxed);
#ifdef _WIN32
    return ::closesocket(fd);
#else
    return ::close(fd);
#endif
}

curl_socket_t onPinnedRejectNewSocket(void* user, curlsocktype, curl_sockaddr*) noexcept {
    if (auto* sockState = static_cast<PinnedSocketState*>(user); sockState != nullptr) {
        sockState->newSocketRejected = true;
    }
    return CURL_SOCKET_BAD;
}

int onPinnedCloseSocket(void* user, curl_socket_t fd) noexcept {
    if (auto* sockState = static_cast<PinnedSocketState*>(user); sockState != nullptr) {
        sockState->candidatePeers.erase(fd);
        if (sockState->activeSocket != CURL_SOCKET_BAD && fd == sockState->activeSocket) {
            sockState->activeSocketClosed = true;
        }
        if (sockState->counters != nullptr) {
            sockState->counters->socketsClosed.fetch_add(1, std::memory_order_relaxed);
        }
    }
#ifdef _WIN32
    return ::closesocket(fd);
#else
    return ::close(fd);
#endif
}

int onPinnedSocket(CURL*, curl_socket_t s, int what, void* userp, void*) noexcept {
    auto* t = static_cast<Transfer*>(userp);
    if (t == nullptr) {
        return -1;
    }
    try {
        if (what == CURL_POLL_REMOVE || what == CURL_POLL_NONE) {
            t->pinnedSockets.erase(s);
        } else {
            unsigned int events = 0;
            if (what == CURL_POLL_IN || what == CURL_POLL_INOUT) {
                events |= static_cast<unsigned int>(CURL_WAIT_POLLIN);
            }
            if (what == CURL_POLL_OUT || what == CURL_POLL_INOUT) {
                events |= static_cast<unsigned int>(CURL_WAIT_POLLOUT);
            }
            if (t->failPinnedSocketInsertOnCall > 0) {
                ++t->pinnedSocketInsertCalls;
                if (t->pinnedSocketInsertCalls == t->failPinnedSocketInsertOnCall) {
                    throw std::bad_alloc();
                }
            }
            t->pinnedSockets[s] = static_cast<short>(events);
        }
        return 0;
    } catch (const std::exception& ex) {
        t->recordCallbackError(Errc::Internal, "pinned socket map update failed", &ex);
        return -1;
    } catch (...) {
        t->recordCallbackError(Errc::Internal, "pinned socket map update failed");
        return -1;
    }
}

int onPinnedTimer(CURLM*, long timeoutMs, void* userp) noexcept {
    auto* t = static_cast<Transfer*>(userp);
    if (t == nullptr) {
        return -1;
    }
    if (timeoutMs < 0) {
        t->pinnedTimerDeadline.reset();
    } else if (timeoutMs == 0) {
        t->pinnedTimerDeadline = std::chrono::steady_clock::now();
    } else {
        t->pinnedTimerDeadline = detail::saturatingDeadline(
            std::chrono::steady_clock::now(), std::chrono::milliseconds(timeoutMs));
    }
    return 0;
}

void cleanupPinnedMulti(Transfer& t) noexcept {
    if (t.easy && t.pinnedMulti) {
        (void)curl_multi_remove_handle(t.pinnedMulti.get(), t.easy.get());
    }
    t.easy.reset();
    t.wireHeaders.reset();
    t.resolveList.reset();
    t.pinnedSockets.clear();
    t.pinnedTimerDeadline.reset();
    t.pinnedMulti.reset();
}

void stripEntityHeaders(std::vector<Header>& headers) {
    std::erase_if(headers, [](const Header& h) {
        const std::string n = toLowerAscii(h.name);
        return n == "content-encoding" || n == "content-language" || n == "content-location" ||
               n == "content-type" || n == "content-length" || n == "transfer-encoding";
    });
}

// Worker-thread-exclusive record of the address policy under which pooled
// sockets for a given origin were admitted into curl_multi.
struct PoolOriginPolicy {
    const EgressPolicy* policy = nullptr;
    bool allowLoopback = true;
    bool allowPrivateIp = true;

    bool operator==(const PoolOriginPolicy&) const = default;
};

bool startHop(detail::ClientState& state,
              Transfer& t,
              std::unordered_map<CURL*, std::uint64_t>& easyToId,
              std::unordered_map<std::string, PoolOriginPolicy>& pooledPolicies) {
    state.counters.requests.fetch_add(1, std::memory_order_relaxed);
    const bool isPinned = (t.pinnedPhase != PinnedPhase::None);
    if (isPinned) {
        t.request.maxRedirects = 0;
    }
    if (t.pinnedPhase == PinnedPhase::FollowUp && t.pinnedSocketState.activeSocketClosed) {
        t.completeError(
            Error{Errc::Offline, "pinned connection closed before follow-up request", t.currentUrl, true});
        return false;
    }

    const bool isRedirectHop = (t.hops > 0);
    std::vector<Header> outgoingHeaders;
    const char* protocols = "http,https";
    std::string hopOrigin;

    if (t.egress) {
        EgressRoute route;
        try {
            route = t.egress->classify(t.currentUrl, t.request.publicOnly);
        } catch (const std::exception& ex) {
            state.counters.refused.fetch_add(1, std::memory_order_relaxed);
            t.completeError(
                Error{Errc::NotGranted,
                      "Refusing to fetch URL: egress policy threw: " + std::string(ex.what()),
                      t.currentUrl,
                      false});
            return false;
        } catch (...) {
            state.counters.refused.fetch_add(1, std::memory_order_relaxed);
            t.completeError(
                Error{Errc::NotGranted,
                      "Refusing to fetch URL: egress policy threw unknown exception",
                      t.currentUrl,
                      false});
            return false;
        }
        if (route.kind == EgressRoute::Kind::Refused) {
            state.counters.refused.fetch_add(1, std::memory_order_relaxed);
            t.completeError(Error{Errc::NotGranted,
                                  route.refusalReason.empty() ? "Refusing to fetch unsafe URL: " + t.currentUrl
                                                              : route.refusalReason,
                                  t.currentUrl,
                                  false});
            return false;
        }
        if (!isHttpOrHttpsUrl(route.url)) {
            state.counters.refused.fetch_add(1, std::memory_order_relaxed);
            t.completeError(
                Error{Errc::NotGranted, "Refusing non-HTTP URL for HTTP transfer: " + route.url, route.url, false});
            return false;
        }
        if (!isRedirectHop) {
            t.initialOrigin = route.origin;
            t.initialRuleIndex = route.ruleIndex;
        }
        t.currentRoute = route;
        t.currentUrl = route.url;
        hopOrigin = route.origin;
        protocols = route.allowHttp ? "http,https" : "https";
        if (t.request.credentialFreeProbe) {
            outgoingHeaders = detail::buildCredentialFreeProbeHeaders(t.egress.get(), route, t.currentHeaders);
        } else {
            outgoingHeaders = t.egress->buildHopHeaders(route, t.currentHeaders, isRedirectHop,
                                                        t.initialRuleIndex, t.initialOrigin);
        }
    } else {
        const std::string origin = originOf(t.currentUrl);
        if (origin.empty() || !isHttpOrHttpsUrl(t.currentUrl)) {
            state.counters.refused.fetch_add(1, std::memory_order_relaxed);
            t.completeError(Error{Errc::Invalid, "invalid request URL: " + t.currentUrl, t.currentUrl, false});
            return false;
        }
        if (!isRedirectHop) {
            t.initialOrigin = origin;
        }
        hopOrigin = origin;
        const bool sameOrigin = !isRedirectHop || (!t.initialOrigin.empty() && origin == t.initialOrigin);
        if (t.request.credentialFreeProbe) {
            outgoingHeaders = detail::buildCredentialFreeProbeHeaders(nullptr, {}, t.currentHeaders);
        } else {
            outgoingHeaders = buildDefaultHopHeaders(t.currentHeaders, isRedirectHop, sameOrigin);
        }
    }

    if (t.pinnedPhase == PinnedPhase::Probe) {
        t.pinnedProbeOrigin = hopOrigin;
        t.pinnedSocketState = PinnedSocketState{.counters = &state.counters};
        t.pinnedMulti.reset(curl_multi_init());
        if (!t.pinnedMulti) {
            t.completeError(Error{Errc::Internal, "curl_multi_init failed", t.currentUrl, false});
            return false;
        }
        curl_multi_setopt(t.pinnedMulti.get(), CURLMOPT_SOCKETFUNCTION, onPinnedSocket);
        curl_multi_setopt(t.pinnedMulti.get(), CURLMOPT_SOCKETDATA, &t);
        curl_multi_setopt(t.pinnedMulti.get(), CURLMOPT_TIMERFUNCTION, onPinnedTimer);
        curl_multi_setopt(t.pinnedMulti.get(), CURLMOPT_TIMERDATA, &t);
        curl_multi_setopt(t.pinnedMulti.get(), CURLMOPT_MAXCONNECTS, 1L);
    } else if (t.pinnedPhase == PinnedPhase::FollowUp) {
        if (hopOrigin != t.pinnedProbeOrigin) {
            t.completeError(Error{
                Errc::Offline, "pinned follow-up origin does not match probe origin", t.currentUrl, false});
            return false;
        }
        if (t.egress) {
            bool peerAllowed = false;
            std::string policyError;
            if (t.pinnedSocketState.hasConnectedPeer) {
                try {
                    peerAllowed = t.egress->isAddressAllowed(
                        t.currentRoute, reinterpret_cast<const sockaddr*>(&t.pinnedSocketState.connectedPeer));
                } catch (const std::exception& ex) {
                    policyError = ex.what();
                    peerAllowed = false;
                } catch (...) {
                    policyError = "unknown exception";
                    peerAllowed = false;
                }
            }
            if (!peerAllowed) {
                state.counters.refused.fetch_add(1, std::memory_order_relaxed);
                const std::string msg =
                    policyError.empty()
                        ? "Refusing pinned follow-up to disallowed peer address for URL: " + t.currentUrl
                        : "Refusing pinned follow-up: address policy threw (" + policyError +
                              ") for URL: " + t.currentUrl;
                t.completeError(Error{Errc::NotGranted, msg, t.currentUrl, false});
                return false;
            }
        }
    }

    // Isolate sockets when using a per-request egress override, a custom
    // addressAllowed predicate, or different address permissions for this origin,
    // so pooled connections never bypass onOpenSocket validation.
    bool isolateConnection = false;
    if (!isPinned) {
        isolateConnection = (t.request.egress != nullptr && t.request.egress.get() != state.options.egress.get());
        if (!isolateConnection && t.egress != nullptr &&
            t.currentRoute.kind == EgressRoute::Kind::Public &&
            static_cast<bool>(t.egress->config().addressAllowed)) {
            isolateConnection = true;
        }
        if (!isolateConnection) {
            const PoolOriginPolicy hopPolicy{
                .policy = t.egress.get(),
                .allowLoopback = t.egress != nullptr ? t.currentRoute.allowLoopback : true,
                .allowPrivateIp = t.egress != nullptr ? t.currentRoute.allowPrivateIp : true,
            };
            if (const auto it = pooledPolicies.find(hopOrigin); it != pooledPolicies.end()) {
                if (it->second != hopPolicy) {
                    isolateConnection = true;
                }
            } else {
                pooledPolicies.emplace(hopOrigin, hopPolicy);
            }
        }
    }

    bool hasExpect = false;
    bool hasAcceptEncoding = false;
    bool hasTransferEncoding = false;
    bool hasContentType = false;
    for (const auto& h : outgoingHeaders) {
        const std::string lower = toLowerAscii(h.name);
        if (lower == "expect") hasExpect = true;
        if (lower == "accept-encoding") hasAcceptEncoding = true;
        if (lower == "transfer-encoding") hasTransferEncoding = true;
        if (lower == "content-type") hasContentType = true;
    }

    curl_slist* list = nullptr;
    if (!hasExpect) {
        list = curl_slist_append(list, "Expect:");
    }
    if (!hasContentType && t.currentMethod == "POST" && !t.hasBodyReader && t.currentBody.empty()) {
        list = curl_slist_append(list, "Content-Type:");
    }
    if (t.hasBodyReader && t.currentMethod == "POST" && !t.request.contentLength.has_value() && !hasTransferEncoding) {
        list = curl_slist_append(list, "Transfer-Encoding: chunked");
    }
    for (const auto& h : outgoingHeaders) {
        const std::string line = h.value.empty() ? h.name + ";" : h.name + ": " + h.value;
        list = curl_slist_append(list, line.c_str());
    }
    t.wireHeaders.reset(list);

    std::optional<std::chrono::milliseconds> effectiveTimeout;
    const auto configuredTimeout = t.request.timeout.value_or(state.options.defaultTimeout);
    if (configuredTimeout.count() > 0) {
        effectiveTimeout = configuredTimeout;
    }
    if (t.request.deadline.has_value() && *t.request.deadline != std::chrono::steady_clock::time_point::max()) {
        const auto now = std::chrono::steady_clock::now();
        if (now >= *t.request.deadline) {
            t.completeError(Error{Errc::Timeout, "request deadline expired", t.currentUrl, true});
            return false;
        }
        const auto remainingMs = std::chrono::duration_cast<std::chrono::milliseconds>(*t.request.deadline - now);
        const auto clampedRemaining =
            std::max<std::chrono::milliseconds>(std::chrono::milliseconds{1}, remainingMs);
        if (effectiveTimeout.has_value()) {
            effectiveTimeout = std::min(*effectiveTimeout, clampedRemaining);
        } else {
            effectiveTimeout = clampedRemaining;
        }
    }

    t.easy.reset(curl_easy_init());
    if (!t.easy) {
        t.completeError(Error{Errc::Internal, "curl_easy_init failed", t.currentUrl, false});
        return false;
    }

    t.status = 0;
    t.statusText.clear();
    t.respHeaders.clear();
    t.location.clear();
    t.redirecting = false;
    t.writePaused = false;
    t.readPaused = false;
    t.addressRefused = false;
    t.callbackError.reset();
    t.resolveList.reset();
    t.failNextPinnedCandidateConnect =
        (t.pinnedPhase == PinnedPhase::Probe && state.testHooks.failFirstPinnedCandidateConnect);
    t.failPinnedSocketInsertOnCall = isPinned ? state.testHooks.failPinnedSocketInsertOnCall : 0;
    t.pinnedSocketInsertCalls = 0;
    t.receivedBytes = 0;
    t.errorBuf[0] = '\0';
    if (isPinned) {
        t.headersEmitted = false;
        t.abortedByHeaders = false;
        t.abortedBySink = false;
        t.abortedByBodyReader = false;
        t.tooLarge = false;
        t.bufferedBody.clear();
        t.finalHead = {};
    }

    CURL* e = t.easy.get();
    curl_easy_setopt(e, CURLOPT_URL, t.currentUrl.c_str());
    curl_easy_setopt(e, CURLOPT_NOSIGNAL, 1L);
#if defined(CURLOPT_QUICK_EXIT) || (defined(LIBCURL_VERSION_NUM) && LIBCURL_VERSION_NUM >= 0x075700)
    curl_easy_setopt(e, CURLOPT_QUICK_EXIT, 1L);
#endif
    curl_easy_setopt(e, CURLOPT_ERRORBUFFER, t.errorBuf);
    curl_easy_setopt(e, CURLOPT_HTTPHEADER, t.wireHeaders.get());
    if (!state.testHooks.resolveEntries.empty()) {
        CurlSlistPtr rlist;
        const std::size_t failIndex = state.testHooks.resolveEntries.size() >= 2U ? 1U : 0U;
        for (std::size_t i = 0; i < state.testHooks.resolveEntries.size(); ++i) {
            const auto& entry = state.testHooks.resolveEntries[i];
            curl_slist* next = (state.testHooks.failResolveAppend && i == failIndex)
                                   ? nullptr
                                   : curl_slist_append(rlist.get(), entry.c_str());
            if (next == nullptr) {
                t.easy.reset();
                t.completeError(
                    makeSafeError(Errc::Internal, "curl_slist_append failed for CURLOPT_RESOLVE",
                                  std::move(t.currentUrl), false));
                return false;
            }
            if (!rlist) {
                rlist.reset(next);
            } else {
                assert(next == rlist.get());
            }
        }
        t.resolveList = std::move(rlist);
        if (t.resolveList) {
            const CURLcode optRc = curl_easy_setopt(e, CURLOPT_RESOLVE, t.resolveList.get());
            if (optRc != CURLE_OK) {
                t.easy.reset();
                t.resolveList.reset();
                t.completeError(mapCurlError(optRc, "failed to set CURLOPT_RESOLVE"));
                return false;
            }
        }
    }
    curl_easy_setopt(e, CURLOPT_HEADERFUNCTION, onHeader);
    curl_easy_setopt(e, CURLOPT_HEADERDATA, &t);
    curl_easy_setopt(e, CURLOPT_WRITEFUNCTION, onWrite);
    curl_easy_setopt(e, CURLOPT_WRITEDATA, &t);
    curl_easy_setopt(e, CURLOPT_FOLLOWLOCATION, 0L);
    curl_easy_setopt(e, CURLOPT_SUPPRESS_CONNECT_HEADERS, 1L);
    curl_easy_setopt(e, CURLOPT_PROTOCOLS_STR, protocols);

    if (t.pinnedPhase == PinnedPhase::Probe) {
        curl_easy_setopt(e, CURLOPT_OPENSOCKETFUNCTION, onOpenSocket);
        curl_easy_setopt(e, CURLOPT_OPENSOCKETDATA, &t);
        curl_easy_setopt(e, CURLOPT_CLOSESOCKETFUNCTION, onPinnedCloseSocket);
        curl_easy_setopt(e, CURLOPT_CLOSESOCKETDATA, &t.pinnedSocketState);
        curl_easy_setopt(e, CURLOPT_FRESH_CONNECT, 1L);
        curl_easy_setopt(e, CURLOPT_FORBID_REUSE, 0L);
        curl_easy_setopt(e, CURLOPT_HTTP_VERSION, static_cast<long>(CURL_HTTP_VERSION_1_1));
    } else if (t.pinnedPhase == PinnedPhase::FollowUp) {
        curl_easy_setopt(e, CURLOPT_OPENSOCKETFUNCTION, onPinnedRejectNewSocket);
        curl_easy_setopt(e, CURLOPT_OPENSOCKETDATA, &t.pinnedSocketState);
        curl_easy_setopt(e, CURLOPT_CLOSESOCKETFUNCTION, onPinnedCloseSocket);
        curl_easy_setopt(e, CURLOPT_CLOSESOCKETDATA, &t.pinnedSocketState);
        curl_easy_setopt(e, CURLOPT_FRESH_CONNECT, 0L);
        curl_easy_setopt(e, CURLOPT_FORBID_REUSE, 1L);
        curl_easy_setopt(e, CURLOPT_HTTP_VERSION, static_cast<long>(CURL_HTTP_VERSION_1_1));
    } else {
        curl_easy_setopt(e, CURLOPT_OPENSOCKETFUNCTION, onOpenSocket);
        curl_easy_setopt(e, CURLOPT_OPENSOCKETDATA, &t);
        curl_easy_setopt(e, CURLOPT_CLOSESOCKETFUNCTION, onCloseSocket);
        curl_easy_setopt(e, CURLOPT_CLOSESOCKETDATA, &state.counters);
        if (isolateConnection) {
            curl_easy_setopt(e, CURLOPT_FRESH_CONNECT, 1L);
            curl_easy_setopt(e, CURLOPT_FORBID_REUSE, 1L);
            curl_easy_setopt(e, CURLOPT_HTTP_VERSION, static_cast<long>(CURL_HTTP_VERSION_1_1));
        }
    }

    const bool allowProxy = !isPinned && state.options.useSystemProxy && !isLoopbackUrl(t.currentUrl) &&
                            !routeRestrictsDestinationIp(t.egress.get(), t.currentRoute);
    if (!allowProxy) {
        curl_easy_setopt(e, CURLOPT_PROXY, "");
    }
    if (!hasAcceptEncoding) {
        curl_easy_setopt(e, CURLOPT_ACCEPT_ENCODING, "");
    }

    auto connectTimeout = t.request.connectTimeout.value_or(state.options.defaultConnectTimeout);
    if (effectiveTimeout.has_value() && effectiveTimeout->count() > 0) {
        if (connectTimeout.count() > 0) {
            connectTimeout = std::min(connectTimeout, *effectiveTimeout);
        }
        const long curlTimeoutMs = detail::curlTimeoutOptionMs(*effectiveTimeout);
        const CURLcode timeoutRc = curl_easy_setopt(e, CURLOPT_TIMEOUT_MS, curlTimeoutMs);
        if (timeoutRc != CURLE_OK) {
            t.easy.reset();
            t.completeError(mapCurlError(timeoutRc, "failed to set CURLOPT_TIMEOUT_MS"));
            return false;
        }
        // When effectiveTimeout exceeds libcurl's `long` range (e.g. >24.86 days on 32-bit long
        // Windows), disable CURLOPT_TIMEOUT_MS (0L) and tighten the worker's 64-bit monotonic
        // deadline so even existing time_point::max() or longer deadlines honor effectiveTimeout.
        if (curlTimeoutMs == 0L) {
            t.request.deadline = detail::mergeOverflowTimeoutDeadline(
                t.request.deadline, std::chrono::steady_clock::now(), *effectiveTimeout);
        }
    }
    if (connectTimeout.count() > 0) {
        const long curlConnectTimeoutMs = detail::clampConnectTimeoutOptionMs(connectTimeout);
        CURLcode connectRc = curl_easy_setopt(e, CURLOPT_CONNECTTIMEOUT_MS, curlConnectTimeoutMs);
        if (connectRc == CURLE_BAD_FUNCTION_ARGUMENT &&
            curlConnectTimeoutMs > static_cast<long>(std::numeric_limits<int>::max())) {
            connectRc = curl_easy_setopt(e, CURLOPT_CONNECTTIMEOUT_MS,
                                         static_cast<long>(std::numeric_limits<int>::max()));
        }
        if (connectRc != CURLE_OK) {
            t.easy.reset();
            t.completeError(mapCurlError(connectRc, "failed to set CURLOPT_CONNECTTIMEOUT_MS"));
            return false;
        }
    }

    if (t.currentMethod == "HEAD") {
        curl_easy_setopt(e, CURLOPT_NOBODY, 1L);
    } else if (t.hasBodyReader) {
        curl_easy_setopt(e, CURLOPT_READFUNCTION, onRead);
        curl_easy_setopt(e, CURLOPT_READDATA, &t);
        if (t.currentMethod == "POST") {
            curl_easy_setopt(e, CURLOPT_POST, 1L);
            if (t.request.contentLength.has_value()) {
                curl_easy_setopt(e, CURLOPT_POSTFIELDSIZE_LARGE,
                                 static_cast<curl_off_t>(*t.request.contentLength));
            }
        } else {
            curl_easy_setopt(e, CURLOPT_UPLOAD, 1L);
            if (t.currentMethod != "PUT") {
                curl_easy_setopt(e, CURLOPT_CUSTOMREQUEST, t.currentMethod.c_str());
            }
            if (t.request.contentLength.has_value()) {
                curl_easy_setopt(e, CURLOPT_INFILESIZE_LARGE,
                                 static_cast<curl_off_t>(*t.request.contentLength));
            }
        }
    } else if (t.currentMethod == "POST") {
        curl_easy_setopt(e, CURLOPT_POST, 1L);
        const char* dataPtr = t.currentBody.empty()
                                  ? ""
                                  : reinterpret_cast<const char*>(t.currentBody.view().data());
        curl_easy_setopt(e, CURLOPT_POSTFIELDS, dataPtr);
        curl_easy_setopt(e, CURLOPT_POSTFIELDSIZE_LARGE, static_cast<curl_off_t>(t.currentBody.size()));
    } else if (t.currentMethod != "GET" || !t.currentBody.empty()) {
        curl_easy_setopt(e, CURLOPT_CUSTOMREQUEST, t.currentMethod.c_str());
        if (!t.currentBody.empty()) {
            const char* dataPtr = reinterpret_cast<const char*>(t.currentBody.view().data());
            curl_easy_setopt(e, CURLOPT_POSTFIELDS, dataPtr);
            curl_easy_setopt(e, CURLOPT_POSTFIELDSIZE_LARGE, static_cast<curl_off_t>(t.currentBody.size()));
        } else if (t.currentMethod == "PUT" || t.currentMethod == "PATCH") {
            curl_easy_setopt(e, CURLOPT_POSTFIELDS, "");
            curl_easy_setopt(e, CURLOPT_POSTFIELDSIZE_LARGE, static_cast<curl_off_t>(0));
        }
    }

    if (isPinned) {
        if (curl_multi_add_handle(t.pinnedMulti.get(), e) != CURLM_OK) {
            t.easy.reset();
            t.completeError(Error{Errc::Internal, "curl_multi_add_handle failed", t.currentUrl, false});
            return false;
        }
        t.pinnedTimerDeadline = std::chrono::steady_clock::now();
    } else {
        if (curl_multi_add_handle(state.multi.get(), e) != CURLM_OK) {
            t.easy.reset();
            t.completeError(Error{Errc::Internal, "curl_multi_add_handle failed", t.currentUrl, false});
            return false;
        }
        easyToId[e] = t.id;
    }
    if (t.handlers.onStart) {
        t.handlers.onStart();
    }
    return true;
}

void runWorkerLoop(std::shared_ptr<detail::ClientState> state) {
    setThreadRole(ThreadRole::HostLane);

    // Worker-thread-exclusive maps. Never touched while holding state->mutex.
    std::unordered_map<std::uint64_t, std::unique_ptr<Transfer>> active;
    std::unordered_map<CURL*, std::uint64_t> easyToId;
    std::unordered_map<std::string, PoolOriginPolicy> pooledPolicies;
    // Worker-thread only; pairs poll extra fds with their pinned transfer id.
    struct PollFdEntry {
        std::uint64_t transferId = 0;
        curl_socket_t fd = CURL_SOCKET_BAD;
    };
    std::vector<curl_waitfd> pollExtraFds;
    std::vector<PollFdEntry> pollExtraMeta;
    detail::MultiPollFailureTracker pollTracker;
    unsigned consecutivePollRebuilds = 0U;

    auto removeActive = [&](std::uint64_t id) -> std::unique_ptr<Transfer> {
        const auto it = active.find(id);
        if (it == active.end()) {
            return nullptr;
        }
        auto transfer = std::move(it->second);
        active.erase(it);
        if (transfer->pinnedMulti) {
            cleanupPinnedMulti(*transfer);
        } else if (transfer->easy) {
            easyToId.erase(transfer->easy.get());
            if (state->multi) {
                curl_multi_remove_handle(state->multi.get(), transfer->easy.get());
            }
            transfer->easy.reset();
        }
        return transfer;
    };

    auto handlePinnedDone = [&](std::uint64_t id, CURL* e, CURLcode res) {
        const auto actIt = active.find(id);
        if (actIt == active.end()) {
            return;
        }
        Transfer& t = *actIt->second;

        // Capture the surviving probe socket and its peer address BEFORE removing the easy
        // handle from pinnedMulti (after removal CURLINFO_ACTIVESOCKET cannot query the cache).
        if (t.pinnedPhase == PinnedPhase::Probe && res == CURLE_OK) {
            curl_socket_t activeSock = CURL_SOCKET_BAD;
            if (curl_easy_getinfo(e, CURLINFO_ACTIVESOCKET, &activeSock) == CURLE_OK &&
                activeSock != CURL_SOCKET_BAD) {
                t.pinnedSocketState.activeSocket = activeSock;
                if (const auto peerIt = t.pinnedSocketState.candidatePeers.find(activeSock);
                    peerIt != t.pinnedSocketState.candidatePeers.end()) {
                    t.pinnedSocketState.connectedPeer = peerIt->second;
                    t.pinnedSocketState.hasConnectedPeer = true;
                } else {
                    sockaddr_storage peer{};
                    socklen_t peerLen = sizeof(peer);
                    if (::getpeername(activeSock, reinterpret_cast<sockaddr*>(&peer), &peerLen) == 0) {
                        t.pinnedSocketState.connectedPeer = peer;
                        t.pinnedSocketState.hasConnectedPeer = true;
                    }
                }
            } else if (t.pinnedSocketState.candidatePeers.size() == 1U) {
                const auto& [fd, peer] = *t.pinnedSocketState.candidatePeers.begin();
                t.pinnedSocketState.activeSocket = fd;
                t.pinnedSocketState.connectedPeer = peer;
                t.pinnedSocketState.hasConnectedPeer = true;
            } else if (t.pinnedSocketState.candidatePeers.empty()) {
                t.pinnedSocketState.activeSocketClosed = true;
            }
        }

        if (t.pinnedMulti) {
            (void)curl_multi_remove_handle(t.pinnedMulti.get(), e);
        }

        if (t.isStopRequested()) {
            auto owned = std::move(actIt->second);
            active.erase(actIt);
            cleanupPinnedMulti(*owned);
            state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
            owned->completeError(nodetool::detail::cancelled());
            return;
        }

        if (t.pinnedPhase == PinnedPhase::Probe) {
            if (res != CURLE_OK) {
                auto owned = std::move(actIt->second);
                active.erase(actIt);
                if (owned->callbackError.has_value()) {
                    Error err = std::move(*owned->callbackError);
                    owned->callbackError.reset();
                    cleanupPinnedMulti(*owned);
                    owned->completeError(std::move(err));
                    return;
                }
                const bool abortedByBodyReader = owned->abortedByBodyReader;
                const bool tooLarge = owned->tooLarge;
                const bool addressRefused = owned->addressRefused;
                cleanupPinnedMulti(*owned);
                if (abortedByBodyReader) {
                    state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                    if (owned->explicitAbortError.has_value()) {
                        owned->completeError(std::move(*owned->explicitAbortError));
                    } else {
                        owned->completeError(nodetool::detail::cancelled());
                    }
                } else if (tooLarge) {
                    owned->completeError(
                        makeSafeError(Errc::Corrupt, "response body exceeds limit", std::move(owned->currentUrl),
                                      false));
                } else if (addressRefused) {
                    state->counters.refused.fetch_add(1, std::memory_order_relaxed);
                    owned->completeError(
                        Error{Errc::NotGranted, "Refusing to connect to disallowed address for URL: " + owned->currentUrl,
                              owned->currentUrl, false});
                } else {
                    owned->completeError(mapCurlError(res, owned->errorBuf));
                }
                return;
            }

            (void)t.emitHeaders();
            Response probeResp;
            probeResp.head = std::move(t.finalHead);
            probeResp.body = Bytes(std::move(t.bufferedBody));
            t.easy.reset();
            t.wireHeaders.reset();

            Result<Request> nextReqResult = Error{Errc::Internal, "pinnedExchange buildNext missing", {}, false};
            try {
                nextReqResult = t.pinnedNextBuilder(probeResp);
            } catch (const std::exception& ex) {
                nextReqResult = Error{Errc::Internal, ex.what(), t.currentUrl, false};
            } catch (...) {
                nextReqResult = Error{Errc::Internal, "pinnedExchange buildNext threw", t.currentUrl, false};
            }

            if (!nextReqResult) {
                auto owned = std::move(actIt->second);
                active.erase(actIt);
                cleanupPinnedMulti(*owned);
                owned->completeError(nextReqResult.error());
                return;
            }

            if (t.isStopRequested()) {
                auto owned = std::move(actIt->second);
                active.erase(actIt);
                cleanupPinnedMulti(*owned);
                state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                owned->completeError(nodetool::detail::cancelled());
                return;
            }

            Request nextReq = std::move(nextReqResult).value();
            t.pinnedPhase = PinnedPhase::FollowUp;
            t.currentMethod = nextReq.method.empty() ? std::string("GET") : nextReq.method;
            t.currentUrl = nextReq.url;
            t.currentHeaders = nextReq.headers;
            t.currentBody = nextReq.body;
            t.hasBodyReader = static_cast<bool>(nextReq.bodyReader);
            t.egress = nextReq.egress ? nextReq.egress : state->options.egress;
            t.request = std::move(nextReq);
            t.request.maxRedirects = 0;
            t.hops = 0;
            t.initialOrigin.clear();
            t.initialRuleIndex.reset();

            if (!startHop(*state, t, easyToId, pooledPolicies)) {
                auto owned = std::move(actIt->second);
                active.erase(actIt);
                cleanupPinnedMulti(*owned);
            }
            return;
        }

        // PinnedPhase::FollowUp terminal completion.
        auto owned = std::move(actIt->second);
        active.erase(actIt);
        if (res == CURLE_OK) {
            long numConnects = 0;
            if (owned->easy) {
                (void)curl_easy_getinfo(owned->easy.get(), CURLINFO_NUM_CONNECTS, &numConnects);
            }
            (void)owned->emitHeaders();
            const bool rejected = owned->pinnedSocketState.newSocketRejected;
            const std::string url = owned->currentUrl;
            cleanupPinnedMulti(*owned);
            if (numConnects != 0 || rejected) {
                owned->completeError(
                    Error{Errc::Offline, "refusing pinned follow-up over newly opened connection", url, true});
            } else {
                owned->completeSuccess();
            }
            return;
        }

        if (owned->callbackError.has_value()) {
            Error err = std::move(*owned->callbackError);
            owned->callbackError.reset();
            cleanupPinnedMulti(*owned);
            owned->completeError(std::move(err));
            return;
        }
        const bool abortedByBodyReader = owned->abortedByBodyReader;
        const bool rejected = owned->pinnedSocketState.newSocketRejected;
        const bool tooLarge = owned->tooLarge;
        cleanupPinnedMulti(*owned);
        if (abortedByBodyReader) {
            state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
            if (owned->explicitAbortError.has_value()) {
                owned->completeError(std::move(*owned->explicitAbortError));
            } else {
                owned->completeError(nodetool::detail::cancelled());
            }
        } else if (rejected) {
            owned->completeError(makeSafeError(Errc::Offline, "pinned connection closed before follow-up request",
                                               std::move(owned->currentUrl), true));
        } else if (tooLarge) {
            owned->completeError(
                makeSafeError(Errc::Corrupt, "response body exceeds limit", std::move(owned->currentUrl), false));
        } else {
            owned->completeError(mapCurlError(res, owned->errorBuf));
        }
    };

    for (;;) {
        std::deque<std::uint64_t> newCancels;
        std::deque<std::uint64_t> newResumeRecv;
        std::deque<std::uint64_t> newResumeSend;
        std::deque<std::pair<std::uint64_t, Error>> newAborts;
        std::array<std::deque<std::unique_ptr<Transfer>>, 3> cancelledPendingQueues;
        std::vector<std::unique_ptr<Transfer>> cancelledPending;
        std::vector<std::unique_ptr<Transfer>> timedOutPending;
        std::vector<std::unique_ptr<Transfer>> toStart;
        bool stopNow = false;

        {
            std::lock_guard lock(state->mutex);
            stopNow = state->stopping;
            newCancels.swap(state->cancels);
            newResumeRecv.swap(state->resumeRecv);
            newResumeSend.swap(state->resumeSend);
            newAborts.swap(state->aborts);

            if (stopNow) {
                for (std::size_t i = 0; i < state->pending.size(); ++i) {
                    cancelledPendingQueues[i].swap(state->pending[i]);
                }
                state->pendingCount = 0;
            } else {
                // Remove any pending transfers whose id is in newCancels.
                if (!newCancels.empty() && state->pendingCount > 0) {
                    for (auto& q : state->pending) {
                        for (auto it = q.begin(); it != q.end();) {
                            if (std::ranges::find(newCancels, (*it)->id) != newCancels.end()) {
                                cancelledPending.push_back(std::move(*it));
                                it = q.erase(it);
                                --state->pendingCount;
                            } else {
                                ++it;
                            }
                        }
                    }
                }
                // Expire any queued transfers whose monotonic deadline has elapsed before admission.
                if (state->pendingCount > 0) {
                    const auto queueNow = std::chrono::steady_clock::now();
                    for (auto& q : state->pending) {
                        for (auto it = q.begin(); it != q.end();) {
                            if ((*it)->isStopRequested()) {
                                cancelledPending.push_back(std::move(*it));
                                it = q.erase(it);
                                --state->pendingCount;
                            } else if ((*it)->request.deadline.has_value() && queueNow >= *(*it)->request.deadline) {
                                timedOutPending.push_back(std::move(*it));
                                it = q.erase(it);
                                --state->pendingCount;
                            } else {
                                ++it;
                            }
                        }
                    }
                }
                // Fill available concurrency slots strictly by Priority order.
                const std::size_t maxSlots = state->options.maxConcurrent;
                std::size_t projected = active.size();
                while (projected < maxSlots && state->pendingCount > 0) {
                    std::size_t prio = 0;
                    while (prio < state->pending.size() && state->pending[prio].empty()) {
                        ++prio;
                    }
                    if (prio >= state->pending.size()) {
                        break;
                    }
                    auto job = std::move(state->pending[prio].front());
                    state->pending[prio].pop_front();
                    --state->pendingCount;
                    if (job->isStopRequested()) {
                        cancelledPending.push_back(std::move(job));
                        continue;
                    }
                    toStart.push_back(std::move(job));
                    ++projected;
                }
            }
        }

        // Complete and destroy cancelled and expired pending transfers outside state->mutex.
        for (auto& q : cancelledPendingQueues) {
            while (!q.empty()) {
                auto t = std::move(q.front());
                q.pop_front();
                state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                t->completeError(nodetool::detail::cancelled());
            }
        }
        for (auto& t : cancelledPending) {
            state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
            t->completeError(nodetool::detail::cancelled());
        }
        cancelledPending.clear();
        for (auto& t : timedOutPending) {
            t->completeError(Error{Errc::Timeout, "request deadline expired while queued", t->currentUrl, true});
        }
        timedOutPending.clear();

        // Process cancels of active transfers (before starting new hops or polling).
        for (const auto id : newCancels) {
            if (auto t = removeActive(id)) {
                state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                t->completeError(nodetool::detail::cancelled());
            }
        }

        // Process explicit aborts from StreamControl::abort().
        for (auto& [id, err] : newAborts) {
            if (auto t = removeActive(id)) {
                if (err.code == Errc::Cancelled) {
                    state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                }
                t->completeError(std::move(err));
            }
        }

        if (stopNow) {
            break;
        }

        // Start newly dequeued transfers.
        for (auto& job : toStart) {
            if (job->isStopRequested()) {
                state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                job->completeError(nodetool::detail::cancelled());
                continue;
            }
            const auto id = job->id;
            auto* raw = job.get();
            active.emplace(id, std::move(job));
            if (!startHop(*state, *raw, easyToId, pooledPolicies)) {
                cleanupPinnedMulti(*raw);
                active.erase(id);
            }
        }
        toStart.clear();

        // Apply pending curl_easy_pause resumes on the worker thread.
        auto handlePauseError = [&](std::uint64_t id, CURLcode rc) {
            if (rc == CURLE_OK) {
                return;
            }
            if (auto owned = removeActive(id)) {
                if (owned->callbackError.has_value()) {
                    owned->completeError(std::move(*owned->callbackError));
                } else if (owned->abortedBySink || owned->abortedByHeaders || owned->abortedByBodyReader) {
                    state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                    owned->completeError(owned->explicitAbortError.value_or(nodetool::detail::cancelled()));
                } else if (owned->tooLarge) {
                    owned->completeError(Error{Errc::Corrupt, "response body exceeds limit", owned->currentUrl, false});
                } else {
                    owned->completeError(mapCurlError(rc, owned->errorBuf));
                }
            }
        };
        for (const auto id : newResumeRecv) {
            if (const auto it = active.find(id); it != active.end() && it->second->easy && it->second->writePaused) {
                Transfer& t = *it->second;
                t.writePaused = false;
                const int mask = t.readPaused ? CURLPAUSE_SEND : CURLPAUSE_CONT;
                handlePauseError(id, curl_easy_pause(t.easy.get(), mask));
            }
        }
        for (const auto id : newResumeSend) {
            if (const auto it = active.find(id); it != active.end() && it->second->easy && it->second->readPaused) {
                Transfer& t = *it->second;
                t.readPaused = false;
                const int mask = t.writePaused ? CURLPAUSE_RECV : CURLPAUSE_CONT;
                handlePauseError(id, curl_easy_pause(t.easy.get(), mask));
            }
        }

        // Also cancel any active transfer whose stop_token fired (belt-and-suspenders).
        std::vector<std::uint64_t> stoppedActive;
        for (const auto& [id, t] : active) {
            if (t->isStopRequested()) {
                stoppedActive.push_back(id);
            }
        }
        for (const auto id : stoppedActive) {
            if (auto t = removeActive(id)) {
                state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                t->completeError(nodetool::detail::cancelled());
            }
        }

        // Enforce exact monotonic wall-clock deadlines on active transfers as well
        // (covers waits exceeding 32-bit long CURLOPT_TIMEOUT_MS max on Windows).
        std::vector<std::uint64_t> timedOutActive;
        const auto activeNow = std::chrono::steady_clock::now();
        for (const auto& [id, t] : active) {
            if (t->request.deadline.has_value() && activeNow >= *t->request.deadline) {
                timedOutActive.push_back(id);
            }
        }
        for (const auto id : timedOutActive) {
            if (auto t = removeActive(id)) {
                t->completeError(Error{Errc::Timeout, "request deadline expired", t->currentUrl, true});
            }
        }

        int running = 0;
        (void)curl_multi_perform(state->multi.get(), &running);

        int msgsLeft = 0;
        while (CURLMsg* msg = curl_multi_info_read(state->multi.get(), &msgsLeft)) {
            if (msg->msg != CURLMSG_DONE) {
                continue;
            }
            CURL* e = msg->easy_handle;
            const CURLcode res = msg->data.result;
            const auto idIt = easyToId.find(e);
            if (idIt == easyToId.end()) {
                curl_multi_remove_handle(state->multi.get(), e);
                continue;
            }
            const auto id = idIt->second;
            easyToId.erase(idIt);
            curl_multi_remove_handle(state->multi.get(), e);

            const auto actIt = active.find(id);
            if (actIt == active.end()) {
                continue;
            }
            Transfer& t = *actIt->second;

            if (t.isStopRequested()) {
                auto owned = std::move(actIt->second);
                active.erase(actIt);
                owned->easy.reset();
                state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                owned->completeError(nodetool::detail::cancelled());
                continue;
            }

            if (res == CURLE_OK && t.redirecting) {
                if (t.hops >= t.request.maxRedirects) {
                    auto owned = std::move(actIt->second);
                    active.erase(actIt);
                    owned->easy.reset();
                    owned->completeError(Error{Errc::Invalid, "too many redirects", owned->currentUrl, false});
                    continue;
                }
                ++t.hops;
                const std::string nextUrl = resolveRedirectUrl(t.currentUrl, t.location);
                if (nextUrl.empty()) {
                    auto owned = std::move(actIt->second);
                    active.erase(actIt);
                    owned->easy.reset();
                    owned->completeError(Error{Errc::Invalid, "invalid redirect location", owned->currentUrl, false});
                    continue;
                }
                const std::string currentOrigin = originOf(t.currentUrl);
                const std::string nextOrigin = originOf(nextUrl);
                const bool crossOrigin = currentOrigin.empty() || nextOrigin.empty() || nextOrigin != currentOrigin;
                if (crossOrigin) {
                    // NET-1: Permanently revoke initial-origin credential/secret affinity on the first
                    // cross-origin hop so an A -> B -> A redirect bounce never re-attaches them.
                    detail::stripCrossOriginCredentialHeaders(t.egress.get(), t.initialRuleIndex, t.currentHeaders);
                    t.initialOrigin.clear();
                    t.initialRuleIndex.reset();
                }
                if ((t.status == 303 && t.currentMethod != "GET" && t.currentMethod != "HEAD") ||
                    ((t.status == 301 || t.status == 302) && t.currentMethod == "POST")) {
                    t.currentMethod = "GET";
                    t.currentBody = Bytes{};
                    t.hasBodyReader = false;
                    stripEntityHeaders(t.currentHeaders);
                } else if (crossOrigin) {
                    // Match packages/runtime-core/src/safe-url.ts: never forward request
                    // bodies or entity headers across origin boundaries on 307/308 redirects.
                    t.currentBody = Bytes{};
                    t.hasBodyReader = false;
                    stripEntityHeaders(t.currentHeaders);
                } else if (t.hasBodyReader) {
                    auto owned = std::move(actIt->second);
                    active.erase(actIt);
                    owned->easy.reset();
                    owned->completeError(
                        Error{Errc::Invalid, "cannot redirect streaming request body", nextUrl, false});
                    continue;
                }
                t.currentUrl = nextUrl;
                t.easy.reset();
                t.wireHeaders.reset();
                if (!startHop(*state, t, easyToId, pooledPolicies)) {
                    active.erase(actIt);
                }
                continue;
            }

            // Terminal completion for this transfer.
            auto owned = std::move(actIt->second);
            active.erase(actIt);

            if (res == CURLE_OK) {
                if (!owned->emitHeaders()) {
                    owned->easy.reset();
                    state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                    owned->completeError(nodetool::detail::cancelled());
                } else {
                    owned->easy.reset();
                    owned->completeSuccess();
                }
            } else {
                owned->easy.reset();
                if (owned->callbackError.has_value()) {
                    owned->completeError(std::move(*owned->callbackError));
                } else if (owned->abortedByHeaders || owned->abortedBySink || owned->abortedByBodyReader) {
                    state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                    owned->completeError(owned->explicitAbortError.value_or(nodetool::detail::cancelled()));
                } else if (owned->tooLarge) {
                    owned->completeError(Error{Errc::Corrupt, "response body exceeds limit", owned->currentUrl, false});
                } else if (owned->addressRefused) {
                    state->counters.refused.fetch_add(1, std::memory_order_relaxed);
                    owned->completeError(Error{Errc::NotGranted,
                                               "Refusing to connect to disallowed address for URL: " + owned->currentUrl,
                                               owned->currentUrl,
                                               false});
                } else {
                    owned->completeError(mapCurlError(res, owned->errorBuf));
                }
            }
        }

        // Drive isolated pinned-exchange CURLM instances from poll events and timers.
        auto failPinnedSocketAction = [&](std::uint64_t id, CURLMcode rc) noexcept {
            const auto it = active.find(id);
            if (it == active.end()) {
                return;
            }
            auto node = active.extract(it);
            auto& owned = node.mapped();
            Error err;
            if (owned->callbackError.has_value()) {
                err = std::move(*owned->callbackError);
                owned->callbackError.reset();
            } else {
                const char* msg = (rc == CURLM_OUT_OF_MEMORY)
                                      ? "pinned curl_multi_socket_action out of memory"
                                      : "pinned curl_multi_socket_action failed";
                err = makeSafeError(Errc::Internal, msg, std::move(owned->currentUrl), false);
            }
            cleanupPinnedMulti(*owned);
            owned->completeError(std::move(err));
        };

        for (std::size_t i = 0; i < pollExtraFds.size(); ++i) {
            const short revents = pollExtraFds[i].revents;
            if (revents == 0) {
                continue;
            }
            const auto& meta = pollExtraMeta[i];
            const auto actIt = active.find(meta.transferId);
            if (actIt == active.end() || !actIt->second->pinnedMulti ||
                !actIt->second->pinnedSockets.contains(meta.fd)) {
                continue;
            }
            const auto reventsUnsigned = static_cast<unsigned int>(static_cast<std::uint16_t>(revents));
            unsigned int evMask = 0;
            if ((reventsUnsigned & static_cast<unsigned int>(CURL_WAIT_POLLIN)) != 0U) {
                evMask |= static_cast<unsigned int>(CURL_CSELECT_IN);
            }
            if ((reventsUnsigned & static_cast<unsigned int>(CURL_WAIT_POLLOUT)) != 0U) {
                evMask |= static_cast<unsigned int>(CURL_CSELECT_OUT);
            }
            int pinnedRunning = 0;
            const CURLMcode sockRc = curl_multi_socket_action(
                actIt->second->pinnedMulti.get(), meta.fd, static_cast<int>(evMask), &pinnedRunning);
            if (sockRc != CURLM_OK) {
                failPinnedSocketAction(meta.transferId, sockRc);
            }
        }
        pollExtraFds.clear();
        pollExtraMeta.clear();

        std::vector<std::uint64_t> pinnedIds;
        for (const auto& [id, t] : active) {
            if (t->pinnedMulti) {
                pinnedIds.push_back(id);
            }
        }
        const auto now = std::chrono::steady_clock::now();
        for (const auto id : pinnedIds) {
            const auto actIt = active.find(id);
            if (actIt == active.end() || !actIt->second->pinnedMulti) {
                continue;
            }
            Transfer& t = *actIt->second;
            if (t.pinnedTimerDeadline.has_value() && now >= *t.pinnedTimerDeadline) {
                t.pinnedTimerDeadline.reset();
                int pinnedRunning = 0;
                const CURLMcode timerRc =
                    curl_multi_socket_action(t.pinnedMulti.get(), CURL_SOCKET_TIMEOUT, 0, &pinnedRunning);
                if (timerRc != CURLM_OK) {
                    failPinnedSocketAction(id, timerRc);
                }
            }
        }
        for (const auto id : pinnedIds) {
            const auto actIt = active.find(id);
            if (actIt == active.end() || !actIt->second->pinnedMulti) {
                continue;
            }
            CURLM* pm = actIt->second->pinnedMulti.get();
            int pinnedMsgsLeft = 0;
            if (CURLMsg* msg = curl_multi_info_read(pm, &pinnedMsgsLeft)) {
                if (msg->msg == CURLMSG_DONE) {
                    handlePinnedDone(id, msg->easy_handle, msg->data.result);
                }
            }
        }

        // If slots freed up and pending transfers exist, immediately loop without waiting.
        bool moreWorkReady = false;
        std::optional<std::chrono::steady_clock::time_point> earliestPendingDeadline;
        {
            std::lock_guard lock(state->mutex);
            moreWorkReady = state->stopping || !state->cancels.empty() || !state->aborts.empty() ||
                            !state->resumeRecv.empty() || !state->resumeSend.empty() ||
                            (state->pendingCount > 0 && active.size() < state->options.maxConcurrent);
            if (!moreWorkReady && state->pendingCount > 0) {
                for (const auto& q : state->pending) {
                    for (const auto& job : q) {
                        if (job->request.deadline.has_value()) {
                            if (!earliestPendingDeadline.has_value() ||
                                *job->request.deadline < *earliestPendingDeadline) {
                                earliestPendingDeadline = *job->request.deadline;
                            }
                        }
                    }
                }
            }
        }

        int pollTimeoutMs = 100;
        const auto pollNow = std::chrono::steady_clock::now();
        if (earliestPendingDeadline.has_value() &&
            *earliestPendingDeadline != std::chrono::steady_clock::time_point::max()) {
            if (*earliestPendingDeadline <= pollNow) {
                moreWorkReady = true;
            } else {
                const MsRep leftMs =
                    std::chrono::duration_cast<std::chrono::milliseconds>(*earliestPendingDeadline - pollNow).count();
                pollTimeoutMs = clampPollTimeoutMs(std::max<MsRep>(1, leftMs), pollTimeoutMs);
            }
        }
        for (const auto& [id, t] : active) {
            if (t->request.deadline.has_value() &&
                *t->request.deadline != std::chrono::steady_clock::time_point::max()) {
                if (*t->request.deadline <= pollNow) {
                    moreWorkReady = true;
                    break;
                }
                const MsRep leftMs =
                    std::chrono::duration_cast<std::chrono::milliseconds>(*t->request.deadline - pollNow).count();
                pollTimeoutMs = clampPollTimeoutMs(std::max<MsRep>(1, leftMs), pollTimeoutMs);
            }
            if (!t->pinnedMulti) {
                continue;
            }
            if (t->pinnedTimerDeadline.has_value() &&
                *t->pinnedTimerDeadline != std::chrono::steady_clock::time_point::max()) {
                if (*t->pinnedTimerDeadline <= pollNow) {
                    moreWorkReady = true;
                    break;
                }
                const MsRep leftMs =
                    std::chrono::duration_cast<std::chrono::milliseconds>(*t->pinnedTimerDeadline - pollNow).count();
                pollTimeoutMs = clampPollTimeoutMs(std::max<MsRep>(1, leftMs), pollTimeoutMs);
            }
            for (const auto& [fd, events] : t->pinnedSockets) {
                pollExtraFds.push_back(curl_waitfd{fd, events, 0});
                pollExtraMeta.push_back(PollFdEntry{.transferId = id, .fd = fd});
            }
        }

        if (moreWorkReady) {
            pollExtraFds.clear();
            pollExtraMeta.clear();
            continue;
        }

        std::optional<detail::MultiPollStatus> hookStatus;
        if (state->testHooks.pollHook) {
            hookStatus = state->testHooks.pollHook();
        }
        CURLMcode pollRc = CURLM_OK;
        detail::MultiPollStatus pollStatus = detail::MultiPollStatus::Ok;
        if (hookStatus.has_value()) {
            pollStatus = *hookStatus;
        } else {
            pollRc = curl_multi_poll(state->multi.get(),
                                     pollExtraFds.empty() ? nullptr : pollExtraFds.data(),
                                     static_cast<unsigned int>(pollExtraFds.size()),
                                     pollTimeoutMs,
                                     nullptr);
            pollStatus = classifyCurlMultiPoll(pollRc);
        }

        if (pollStatus == detail::MultiPollStatus::Ok) {
            consecutivePollRebuilds = 0U;
        }
        const detail::MultiPollAction pollAction = pollTracker.observe(pollStatus);
        if (pollAction == detail::MultiPollAction::RetryAfterBackoff) {
            pollExtraFds.clear();
            pollExtraMeta.clear();
            if (hookStatus.has_value() || pollRc != CURLM_CALL_MULTI_PERFORM) {
                std::this_thread::sleep_for(std::chrono::milliseconds{1});
            }
        } else if (pollAction == detail::MultiPollAction::FailAndRecover) {
            pollExtraFds.clear();
            pollExtraMeta.clear();
            char pollErrBuf[160] = {};
            std::string_view pollErrView = "curl_multi_poll failed";
            if (!hookStatus.has_value()) {
                const int written = std::snprintf(pollErrBuf, sizeof(pollErrBuf), "curl_multi_poll failed: %s",
                                                  curl_multi_strerror(pollRc));
                if (written > 0) {
                    pollErrView = std::string_view(
                        pollErrBuf, std::min<std::size_t>(static_cast<std::size_t>(written), sizeof(pollErrBuf) - 1U));
                }
            }
            // Fail active transfers without growing heap containers or throwing allocations (A5R3-5).
            while (!active.empty()) {
                auto node = active.extract(active.begin());
                auto& transfer = node.mapped();
                if (transfer->pinnedMulti) {
                    cleanupPinnedMulti(*transfer);
                } else if (transfer->easy) {
                    if (state->multi) {
                        curl_multi_remove_handle(state->multi.get(), transfer->easy.get());
                    }
                    transfer->easy.reset();
                }
                transfer->completeError(
                    makeSafeError(Errc::Offline, pollErrView, std::move(transfer->currentUrl), true));
            }
            easyToId.clear();
            pooledPolicies.clear();

            // Close the broken multi handle outside state->mutex.
            CurlMultiPtr oldMulti;
            {
                std::lock_guard lock(state->mutex);
                oldMulti = std::move(state->multi);
            }
            oldMulti.reset();

            // A5R3-8: Wait on queueCv when no active work remains before rebuilding CURLM,
            // so a broken poll environment never busy-spins while idle.
            bool stoppingBeforeRebuild = false;
            {
                std::unique_lock lock(state->mutex);
                state->queueCv.wait(lock, [&] { return state->stopping || state->pendingCount > 0; });
                stoppingBeforeRebuild = state->stopping;
            }
            if (stoppingBeforeRebuild) {
                // A5R3-2: Always continue to top of loop so queued pending transfers are cancelled.
                continue;
            }

            constexpr unsigned kMaxConsecutivePollRebuilds = 8U;
            ++consecutivePollRebuilds;
            if (state->testHooks.onBeforeMultiRebuild) {
                state->testHooks.onBeforeMultiRebuild();
            }

            CurlMultiPtr rebuilt;
            if (consecutivePollRebuilds <= kMaxConsecutivePollRebuilds) {
                rebuilt.reset(curl_multi_init());
            }
            if (!rebuilt) {
                const bool hitRebuildCap = consecutivePollRebuilds > kMaxConsecutivePollRebuilds;
                const std::string_view failMsg =
                    hitRebuildCap ? std::string_view("curl_multi_poll failed repeatedly across rebuilds")
                                  : std::string_view("failed to rebuild curl_multi after poll failure");
                const Errc failCode = hitRebuildCap ? Errc::Offline : Errc::Internal;
                std::array<std::deque<std::unique_ptr<Transfer>>, 3> failedPending;
                bool wasStopping = false;
                {
                    std::lock_guard lock(state->mutex);
                    wasStopping = state->stopping;
                    state->stopping = true;
                    for (std::size_t i = 0; i < state->pending.size(); ++i) {
                        failedPending[i].swap(state->pending[i]);
                    }
                    state->pendingCount = 0;
                    state->wakeupLocked();
                }
                for (auto& q : failedPending) {
                    while (!q.empty()) {
                        auto pendingTransfer = std::move(q.front());
                        q.pop_front();
                        if (wasStopping) {
                            state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
                            pendingTransfer->completeError(nodetool::detail::cancelled());
                        } else {
                            pendingTransfer->completeError(makeSafeError(
                                failCode, failMsg, std::move(pendingTransfer->currentUrl), hitRebuildCap));
                        }
                    }
                }
                break;
            }

            bool stoppingAfterRebuild = false;
            {
                std::lock_guard lock(state->mutex);
                stoppingAfterRebuild = state->stopping;
                if (!stoppingAfterRebuild) {
                    state->multi = std::move(rebuilt);
                }
            }
            if (stoppingAfterRebuild) {
                rebuilt.reset();
                // A5R3-2: Never break past the top-of-loop pending-queue cancellation drain.
                continue;
            }
        }
    }

    // Shutdown cleanup: remove all active handles on the worker thread and cancel them.
    for (auto& [id, transfer] : active) {
        if (transfer->pinnedMulti) {
            cleanupPinnedMulti(*transfer);
        } else if (transfer->easy) {
            if (state->multi) {
                curl_multi_remove_handle(state->multi.get(), transfer->easy.get());
            }
            transfer->easy.reset();
        }
        state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
        transfer->completeError(nodetool::detail::cancelled());
    }
    active.clear();
    easyToId.clear();
    pooledPolicies.clear();

    // Tear down curl_multi on the worker thread while state->counters is guaranteed alive,
    // so pooled keep-alive socket close callbacks run before shutdown() returns.
    CurlMultiPtr multiToClose;
    {
        std::lock_guard lock(state->mutex);
        multiToClose = std::move(state->multi);
    }
    multiToClose.reset();

    {
        std::lock_guard lock(state->mutex);
        state->exited = true;
    }
    state->ended.notify_all();
}

template <class T>
Op<T> enqueueTransfer(const std::shared_ptr<detail::ClientState>& state,
                      Request request,
                      bool streaming,
                      StreamHandlers handlers,
                      std::stop_token externalStop,
                      PinnedPhase pinnedPhase = PinnedPhase::None,
                      PinnedStepBuilder pinnedNextBuilder = {}) {
    Completion<T> completion;
    auto op = completion.operation();

    if (externalStop.stop_requested() || completion.stopToken().stop_requested()) {
        state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
        completion.complete(nodetool::detail::cancelled());
        return op;
    }
    if (request.deadline.has_value() && std::chrono::steady_clock::now() >= *request.deadline) {
        completion.complete(Error{Errc::Timeout, "request deadline expired", request.url, true});
        return op;
    }

    auto transfer = std::make_unique<Transfer>();
    transfer->id = state->nextId.fetch_add(1, std::memory_order_relaxed);
    transfer->currentMethod = request.method.empty() ? std::string("GET") : request.method;
    transfer->currentUrl = request.url;
    transfer->currentHeaders = request.headers;
    transfer->currentBody = request.body;
    transfer->hasBodyReader = static_cast<bool>(request.bodyReader);
    transfer->egress = request.egress ? request.egress : state->options.egress;
    transfer->request = std::move(request);
    transfer->handlers = std::move(handlers);
    transfer->streaming = streaming;
    transfer->pinnedPhase = pinnedPhase;
    transfer->pinnedNextBuilder = std::move(pinnedNextBuilder);
    transfer->opStop = completion.stopToken();
    transfer->extStop = externalStop;
    transfer->completion = completion;
    transfer->clientWeak = state;
    transfer->counters = &state->counters;

    const auto id = transfer->id;
    const auto prio = transfer->request.priority;
    transfer->opStopCb.emplace(transfer->opStop, CancelNotifier{state, id});
    if (transfer->extStop.stop_possible()) {
        transfer->extStopCb.emplace(transfer->extStop, CancelNotifier{state, id});
    }

    std::optional<Error> rejectError;
    {
        std::lock_guard lock(state->mutex);
        if (state->stopping || transfer->isStopRequested()) {
            rejectError = nodetool::detail::cancelled();
        } else if (state->pendingCount >= state->options.maxQueued ||
                   (prio == Priority::Background && state->pendingCount >= state->options.maxBackgroundQueued)) {
            rejectError = Error{Errc::Busy, "network queue full", {}, true};
        } else {
            const auto bucket = std::min<std::size_t>(static_cast<std::size_t>(prio), state->pending.size() - 1);
            state->pending[bucket].push_back(std::move(transfer));
            ++state->pendingCount;
            state->wakeupLocked();
        }
    }

    // Destroy rejected transfer (and its stop_callbacks) OUTSIDE state->mutex.
    if (rejectError) {
        if (rejectError->code == Errc::Cancelled) {
            state->counters.cancelled.fetch_add(1, std::memory_order_relaxed);
        }
        transfer.reset();
        completion.complete(std::move(*rejectError));
    }
    return op;
}

}  // namespace

// ---------------------------------------------------------------- ResponseHead

std::optional<std::string_view> ResponseHead::header(std::string_view name) const noexcept {
    for (const auto& h : headers) {
        if (detail::equalsIgnoreCaseAscii(h.name, name)) {
            return h.value;
        }
    }
    return std::nullopt;
}

std::map<std::string, std::string> ResponseHead::lowerHeaders() const {
    std::map<std::string, std::string> out;
    for (const auto& h : headers) {
        out[toLowerAscii(h.name)] = h.value;
    }
    return out;
}

// ---------------------------------------------------------------- StreamControl

void StreamControl::resume() const {
    if (auto locked = m_state.lock()) {
        locked->requestResumeRecv(m_id);
    }
}

void StreamControl::resumeSend() const {
    if (auto locked = m_state.lock()) {
        locked->requestResumeSend(m_id);
    }
}

void StreamControl::abort(Error error) const {
    if (auto locked = m_state.lock()) {
        locked->requestAbort(m_id, std::move(error));
    }
}

// ---------------------------------------------------------------- ResponseStream

// Thread-safe bounded queue shared between consumer (ResponseStream) and
// Client worker callbacks. mutex guards all fields except stop (thread-safe).
struct ResponseStream::State {
    mutable std::mutex mutex;
    std::condition_variable_any changed;
    std::stop_source stop;
    std::size_t maxBufferedBytes = std::size_t{64} * 1024U;
    std::size_t resumeThreshold = std::size_t{32} * 1024U;

    std::optional<ResponseHead> head;      // guarded by mutex
    std::deque<Bytes> chunks;              // guarded by mutex
    std::size_t bufferedBytes = 0;         // guarded by mutex
    std::size_t peakBufferedBytes = 0;     // guarded by mutex
    bool paused = false;                   // guarded by mutex
    StreamControl control;                 // guarded by mutex
    bool ended = false;                    // guarded by mutex
    bool cancelled = false;                // guarded by mutex
    std::optional<Error> error;            // guarded by mutex

    // Attached to optional external stop_token; destroyed outside mutex.
    struct ForwardStop {
        std::weak_ptr<State> weak;
        void operator()() const noexcept {
            if (auto locked = weak.lock()) {
                locked->cancel();
            }
        }
    };
    std::optional<std::stop_callback<ForwardStop>> externalStopCb;

    void cancel() noexcept {
        try {
            {
                std::lock_guard lock(mutex);
                cancelled = true;
                if (!ended) {
                    ended = true;
                    if (!error) {
                        error = nodetool::detail::cancelled();
                    }
                }
                chunks.clear();
                bufferedBytes = 0;
                paused = false;
            }
            changed.notify_all();
            stop.request_stop();
        } catch (...) {
            std::fputs("nodetool_net: response stream cancel failed\n", stderr);
        }
    }
};

ResponseStream::ResponseStream(std::shared_ptr<State> state) noexcept : m_state(std::move(state)) {}
ResponseStream::ResponseStream(ResponseStream&&) noexcept = default;

ResponseStream& ResponseStream::operator=(ResponseStream&& other) noexcept {
    if (this != &other) {
        if (m_state) {
            m_state->cancel();
        }
        m_state = std::move(other.m_state);
    }
    return *this;
}

ResponseStream::~ResponseStream() {
    if (m_state) {
        m_state->cancel();
    }
}

Result<ResponseHead> ResponseStream::waitHeaders(std::stop_token stop) {
    assert(nodetool::detail::threadRole() == ThreadRole::Worker);
    if (nodetool::detail::threadRole() != ThreadRole::Worker) {
        return Error{Errc::WrongThread, "waitHeaders requires a worker thread", {}};
    }
    if (!m_state) {
        return Error{Errc::Invalid, "response stream is empty", {}};
    }
    std::unique_lock lock(m_state->mutex);
    (void)m_state->changed.wait(lock, stop, [&] {
        return m_state->head.has_value() || m_state->ended;
    });
    if (const auto& head = m_state->head) {
        return *head;
    }
    if (const auto& error = m_state->error) {
        return *error;
    }
    if (stop.stop_requested()) {
        lock.unlock();
        m_state->cancel();
        return nodetool::detail::cancelled();
    }
    return Error{Errc::Internal, "stream ended before headers arrived", {}};
}

Result<Bytes> ResponseStream::read(std::stop_token stop) {
    assert(nodetool::detail::threadRole() == ThreadRole::Worker);
    if (nodetool::detail::threadRole() != ThreadRole::Worker) {
        return Error{Errc::WrongThread, "read requires a worker thread", {}};
    }
    if (!m_state) {
        return Error{Errc::Invalid, "response stream is empty", {}};
    }
    StreamControl toResume;
    Bytes out;
    {
        std::unique_lock lock(m_state->mutex);
        (void)m_state->changed.wait(lock, stop, [&] {
            return !m_state->chunks.empty() || m_state->ended;
        });
        if (!m_state->chunks.empty()) {
            out = std::move(m_state->chunks.front());
            m_state->chunks.pop_front();
            m_state->bufferedBytes -= out.size();
            if (m_state->paused && m_state->bufferedBytes <= m_state->resumeThreshold) {
                m_state->paused = false;
                toResume = m_state->control;
            }
        } else if (stop.stop_requested() && !m_state->ended) {
            lock.unlock();
            m_state->cancel();
            return nodetool::detail::cancelled();
        } else if (const auto& error = m_state->error) {
            return *error;
        } else {
            return Bytes{};  // Clean EOF
        }
    }
    if (toResume) {
        toResume.resume();
    }
    return out;
}

void ResponseStream::cancel() {
    if (m_state) {
        m_state->cancel();
    }
}

std::size_t ResponseStream::bufferedBytes() const noexcept {
    if (!m_state) {
        return 0;
    }
    std::lock_guard lock(m_state->mutex);
    return m_state->bufferedBytes;
}

std::size_t ResponseStream::peakBufferedBytes() const noexcept {
    if (!m_state) {
        return 0;
    }
    std::lock_guard lock(m_state->mutex);
    return m_state->peakBufferedBytes;
}

// ---------------------------------------------------------------- Client

Client::Client(std::shared_ptr<detail::ClientState> state) noexcept : m_state(std::move(state)) {}

Client::Client(ClientOptions options)
    : m_state(std::make_shared<detail::ClientState>(std::move(options))) {
    std::lock_guard lock(m_state->mutex);
    m_state->worker = std::jthread([state = m_state](std::stop_token) {
        runWorkerLoop(state);
    });
    m_state->workerId = m_state->worker.get_id();
}

namespace detail {

Client makeClientWithTestHooksForTest(ClientOptions options, ClientTestHooks hooks) {
    auto state = std::make_shared<ClientState>(std::move(options), std::move(hooks));
    {
        std::lock_guard lock(state->mutex);
        state->worker = std::jthread([state](std::stop_token) {
            runWorkerLoop(state);
        });
        state->workerId = state->worker.get_id();
    }
    return Client(std::move(state));
}

}  // namespace detail

Client::~Client() {
    (void)shutdown(std::chrono::steady_clock::time_point::max());
}

Op<Response> Client::send(Request request, std::stop_token stop) {
    return enqueueTransfer<Response>(m_state, std::move(request), false, {}, std::move(stop));
}

Op<ResponseHead> Client::stream(Request request, StreamHandlers handlers, std::stop_token stop) {
    return enqueueTransfer<ResponseHead>(m_state, std::move(request), true, std::move(handlers), std::move(stop));
}

Op<Response> Client::pinnedExchange(Request probe, PinnedStepBuilder buildNext, std::stop_token stop) {
    if (!buildNext) {
        Completion<Response> completion;
        auto op = completion.operation();
        completion.complete(Error{Errc::Invalid, "pinnedExchange requires a buildNext callback", {}, false});
        return op;
    }
    probe.maxRedirects = 0;
    return enqueueTransfer<Response>(m_state, std::move(probe), false, {}, std::move(stop), PinnedPhase::Probe,
                                     std::move(buildNext));
}

WebSocket Client::connectWebSocket(WsRequest request, WsHandlers handlers, std::stop_token stop) {
    bool isStopping = false;
    {
        std::lock_guard lock(m_state->mutex);
        isStopping = m_state->stopping;
    }
    if (isStopping) {
        std::stop_source stopped;
        stopped.request_stop();
        return WebSocket::connect(std::move(request), std::move(handlers), stopped.get_token());
    }
    if (!request.egress) {
        request.egress = m_state->options.egress;
    }
    if (!request.connectTimeout.has_value()) {
        request.connectTimeout = m_state->options.defaultConnectTimeout;
    }
    if (!request.useSystemProxy.has_value()) {
        request.useSystemProxy = m_state->options.useSystemProxy;
    }
    return WebSocket::connect(std::move(request), std::move(handlers), std::move(stop));
}

ResponseStream Client::openStream(Request request, StreamOptions options, std::stop_token stop) {
    static_assert(kMinStreamBufferedBytes >= CURL_MAX_WRITE_SIZE,
                  "kMinStreamBufferedBytes must be at least CURL_MAX_WRITE_SIZE");
    auto streamState = std::make_shared<ResponseStream::State>();
    streamState->maxBufferedBytes = std::max<std::size_t>(kMinStreamBufferedBytes, options.maxBufferedBytes);
    streamState->resumeThreshold = options.resumeThreshold > 0
                                       ? std::min(options.resumeThreshold, streamState->maxBufferedBytes)
                                       : streamState->maxBufferedBytes / 2;

    if (stop.stop_possible()) {
        streamState->externalStopCb.emplace(stop, ResponseStream::State::ForwardStop{streamState});
        if (stop.stop_requested()) {
            streamState->cancel();
        }
    }

    StreamHandlers handlers;
    handlers.onHeaders = [streamState](const ResponseHead& head) {
        {
            std::lock_guard lock(streamState->mutex);
            if (streamState->cancelled) {
                return false;
            }
            streamState->head = head;
        }
        streamState->changed.notify_all();
        return true;
    };
    handlers.onData = [streamState](std::span<const std::byte> chunk, StreamControl control) -> SinkAction {
        if (chunk.empty()) {
            return SinkAction::Continue;
        }
        {
            std::lock_guard lock(streamState->mutex);
            if (streamState->cancelled) {
                return SinkAction::Abort;
            }
            if (streamState->bufferedBytes + chunk.size() > streamState->maxBufferedBytes) {
                streamState->paused = true;
                streamState->control = control;
                return SinkAction::Pause;
            }
            std::vector<std::byte> copy(chunk.size());
            std::memcpy(copy.data(), chunk.data(), chunk.size());
            streamState->chunks.emplace_back(std::move(copy));
            streamState->bufferedBytes += chunk.size();
            streamState->peakBufferedBytes = std::max(streamState->peakBufferedBytes, streamState->bufferedBytes);
        }
        streamState->changed.notify_all();
        return SinkAction::Continue;
    };

    auto op = enqueueTransfer<ResponseHead>(m_state, std::move(request), true, std::move(handlers),
                                            streamState->stop.get_token());
    (void)std::move(op).forward([streamState](Result<ResponseHead> result) {
        {
            std::lock_guard lock(streamState->mutex);
            if (!result) {
                if (!streamState->error) {
                    streamState->error = result.error();
                }
            } else if (!streamState->head.has_value()) {
                streamState->head = std::move(result).value();
            }
            streamState->ended = true;
            streamState->paused = false;
        }
        streamState->changed.notify_all();
    });

    return ResponseStream(std::move(streamState));
}

ShutdownStatus Client::shutdown(std::chrono::steady_clock::time_point deadline) {
    using Clock = std::chrono::steady_clock;

    // If shutdown() or ~Client() runs on the net worker thread (for example,
    // a stream callback dropped the last std::shared_ptr<Client>), mark stopping
    // and detach without self-joining; runWorkerLoop retains ClientState until exit.
    {
        std::lock_guard lock(m_state->mutex);
        if (std::this_thread::get_id() == m_state->workerId) {
            m_state->stopping = true;
            m_state->wakeupLocked();
            if (!m_state->externalShutdownActive && m_state->worker.joinable()) {
                m_state->worker.detach();
            }
            return ShutdownStatus::Complete;
        }
    }

    std::unique_lock shutdownLock(m_state->shutdownMutex, std::defer_lock);
    if (deadline == Clock::time_point::max()) {
        shutdownLock.lock();
    } else if (!shutdownLock.try_lock_until(deadline)) {
        return ShutdownStatus::TimedOut;
    }

    // Calling-thread only; clears externalShutdownActive under state.mutex on scope exit.
    struct ExternalShutdownGuard {
        detail::ClientState& state;
        explicit ExternalShutdownGuard(detail::ClientState& s) noexcept : state(s) {}
        ~ExternalShutdownGuard() {
            std::lock_guard lock(state.mutex);
            state.externalShutdownActive = false;
        }
        ExternalShutdownGuard(const ExternalShutdownGuard&) = delete;
        ExternalShutdownGuard& operator=(const ExternalShutdownGuard&) = delete;
    };

    {
        std::lock_guard lock(m_state->mutex);
        m_state->externalShutdownActive = true;
        m_state->stopping = true;
        m_state->wakeupLocked();
        if (m_state->worker.joinable()) {
            m_state->worker.request_stop();
        }
    }
    ExternalShutdownGuard guard{*m_state};

    std::unique_lock lock(m_state->mutex);
    if (deadline == Clock::time_point::max()) {
        m_state->ended.wait(lock, [&] { return m_state->exited; });
    } else if (!m_state->ended.wait_until(lock, deadline, [&] { return m_state->exited; })) {
        return ShutdownStatus::TimedOut;
    }
    std::jthread toJoin;
    if (m_state->worker.joinable()) {
        toJoin = std::move(m_state->worker);
    }
    lock.unlock();
    if (toJoin.joinable()) {
        toJoin.join();
    }
    return ShutdownStatus::Complete;
}

NetStats Client::stats() const noexcept {
    return m_state->counters.snapshot();
}

}  // namespace nodetool::net
