#pragma once

#include <nodetool/core/lane.h>
#include <nodetool/core/result.h>
#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <stop_token>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::net {

// Default maximum reassembled inbound WebSocket message size (16 MiB).
inline constexpr std::size_t kDefaultWsMaxMessageBytes = std::size_t{16} << 20U;

// Default maximum queued outbound WebSocket payload bytes before back-pressure (16 MiB).
inline constexpr std::size_t kDefaultWsMaxSendQueueBytes = std::size_t{16} << 20U;

// Default maximum queued outbound WebSocket frames before back-pressure.
inline constexpr std::size_t kDefaultWsMaxSendQueueFrames = 4096U;

// WebSocket data frame kind.
enum class WsFrameKind : std::uint8_t {
    Text,
    Binary,
};

// Immutable reassembled WebSocket message delivered to WsHandlers::onMessage.
struct WsMessage {
    WsFrameKind kind = WsFrameKind::Text;
    Bytes payload;
};

// Immutable WebSocket connection descriptor.
struct WsRequest {
    std::string url;  // Must use ws:// or wss://
    std::vector<Header> headers;
    std::vector<std::string> protocols;  // Optional Sec-WebSocket-Protocol subprotocols
    bool publicOnly = false;               // Skip EgressPolicy OriginRules (never inject secrets)
    std::optional<bool> useSystemProxy;    // nullopt inherits ClientOptions::useSystemProxy; loopback is always direct
    std::optional<std::chrono::milliseconds> connectTimeout;
    std::optional<std::chrono::milliseconds> pingInterval;
    // Maximum wait for a Pong (or any inbound frame) after sending a Ping; defaults to pingInterval when unset.
    std::optional<std::chrono::milliseconds> pongTimeout;
    std::size_t maxMessageBytes = kDefaultWsMaxMessageBytes;
    std::size_t maxSendQueueBytes = kDefaultWsMaxSendQueueBytes;
    std::size_t maxSendQueueFrames = kDefaultWsMaxSendQueueFrames;
    std::shared_ptr<const EgressPolicy> egress;  // Optional egress policy override
};

// Event callbacks invoked serially on the WebSocket worker thread without internal locks held.
// Handlers must not block; calling WebSocket::sendText/sendBinary/close/shutdown or dropping
// the owning WebSocket handle from inside any handler is safe and will not deadlock.
struct WsHandlers {
    std::function<void(const ResponseHead&)> onOpen;
    std::function<void(WsMessage)> onMessage;
    std::function<void(std::uint16_t code, std::string reason)> onClose;
    std::function<void(Error)> onError;
};

namespace detail {
struct WsState;

inline constexpr std::size_t kWsMaxHandshakeHeaderBytes = 65536U;

enum class WsUpgradeHeaderStep : std::uint8_t {
    NeedMore,
    Complete,
    TooLarge,
};

// Appends `chunk` into `rawRecvBuf` and checks for the HTTP upgrade header terminator
// (`\r\n\r\n`) within `maxHeaderBytes`. On Complete, sets `headerEnd` to the offset of
// `\r\n\r\n` while preserving all trailing coalesced WebSocket frame bytes in `rawRecvBuf`.
WsUpgradeHeaderStep appendWsUpgradeHeaderChunk(std::vector<std::byte>& rawRecvBuf,
                                               std::span<const std::byte> chunk,
                                               std::size_t& headerEnd,
                                               std::size_t maxHeaderBytes = kWsMaxHandshakeHeaderBytes);

// Test-only per-instance factory allowing curl_multi_poll failure injection (no global state).
WebSocket connectWebSocketWithPollHookForTest(WsRequest request,
                                              WsHandlers handlers,
                                              std::function<std::optional<MultiPollStatus>()> pollHook,
                                              std::stop_token stop = {});

}  // namespace detail

// Thread-safe WebSocket client backed by one libcurl WS worker thread (std::jthread).
// Every CURL handle and socket I/O operation runs exclusively on the worker thread.
// Outbound frames, close requests, cancellation, and shutdown cross threads through
// mutex-guarded queues and curl_multi_wakeup. Move-only; destructor shuts down.
class [[nodiscard]] WebSocket {
public:
    WebSocket() = default;
    WebSocket(WebSocket&& other) noexcept;
    WebSocket& operator=(WebSocket&& other) noexcept;
    ~WebSocket();
    WebSocket(const WebSocket&) = delete;
    WebSocket& operator=(const WebSocket&) = delete;

    // Establishes a WebSocket connection asynchronously on a dedicated worker thread.
    static WebSocket connect(WsRequest request, WsHandlers handlers, std::stop_token stop = {});

    // Thread-safe. Enqueues a UTF-8 text frame; returns Errc::Busy if maxSendQueueBytes
    // would be exceeded, or Errc::Cancelled / Errc::Offline once closed.
    Result<void> sendText(std::string_view text);

    // Thread-safe. Enqueues a binary frame (e.g. MsgPack).
    Result<void> sendBinary(std::span<const std::byte> data);
    Result<void> sendBinary(const Bytes& data);

    // Thread-safe. Initiates an RFC 6455 close handshake asynchronously.
    void close(std::uint16_t code = 1000, std::string_view reason = {});

    // Thread-safe. Cancels the connection and joins the worker thread (or detaches
    // without self-joining if invoked from inside a handler on the worker thread).
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline =
                                std::chrono::steady_clock::time_point::max());

    explicit operator bool() const noexcept { return static_cast<bool>(m_state); }

private:
    friend WebSocket detail::connectWebSocketWithPollHookForTest(
        WsRequest request,
        WsHandlers handlers,
        std::function<std::optional<detail::MultiPollStatus>()> pollHook,
        std::stop_token stop);
    explicit WebSocket(std::shared_ptr<detail::WsState> state) noexcept;
    // Shared between the WebSocket handle, the worker thread, and the stop callback
    // so self-drop from inside a handler callback unwinds without dangling.
    std::shared_ptr<detail::WsState> m_state;
};

}  // namespace nodetool::net
