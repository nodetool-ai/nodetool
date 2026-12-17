#pragma once
// Thread affinity: single owning loop thread (simulation thread for server,
// network/client loop thread for client). Not thread-safe across threads.
// Strictly portable: zero Qt, zero GPU, zero JSON, zero game_core dependencies.

#include "network/Transport.h"
#include <cstdint>
#include <deque>
#include <map>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::game::net {

// RAII owner for a POSIX socket descriptor (non-copyable, movable).
class SocketFd {
public:
  SocketFd() noexcept = default;
  explicit SocketFd(int fd) noexcept : fd_(fd) {}
  ~SocketFd();

  SocketFd(const SocketFd &) = delete;
  SocketFd &operator=(const SocketFd &) = delete;
  SocketFd(SocketFd &&other) noexcept;
  SocketFd &operator=(SocketFd &&other) noexcept;

  int get() const noexcept { return fd_; }
  bool valid() const noexcept { return fd_ >= 0; }
  void reset(int newFd = -1) noexcept;

private:
  int fd_ = -1;
};

// Qt-free POSIX/BSD RFC 6455 WebSocket server transport.
// Thread affinity: single simulation/network loop thread only.
class WebSocketServerTransport final : public INetworkTransport {
public:
  explicit WebSocketServerTransport(TransportLimits limits = {});
  ~WebSocketServerTransport() override;

  WebSocketServerTransport(const WebSocketServerTransport &) = delete;
  WebSocketServerTransport &operator=(const WebSocketServerTransport &) = delete;

  // Binds and listens on IPv4 host (e.g. "127.0.0.1" or "0.0.0.0") and port (0 = ephemeral).
  bool listen(std::string_view host, std::uint16_t port);
  void close();

  bool isListening() const noexcept { return listenFd_.valid(); }
  std::uint16_t boundPort() const noexcept { return boundPort_; }
  const std::string &lastError() const noexcept { return lastError_; }

  // Waits up to timeoutMs for socket readability/writability via ::poll() without busy-waiting.
  // Returns true if any monitored socket reported readiness.
  bool waitForActivity(int timeoutMs);

  void poll(std::uint64_t nowMs) override;
  std::vector<NetworkEvent> drainEvents() override;
  bool send(ConnectionId connectionId, PacketChannel channel,
            std::span<const std::uint8_t> bytes) override;
  void disconnect(ConnectionId connectionId, DisconnectReason reason,
                  std::string_view detail = {}) override;
  bool isConnected(ConnectionId connectionId) const override;
  TransportStats stats() const override;

private:
  enum class PeerState : std::uint8_t { Handshake, Open };

  struct OutboundFrame {
    PacketChannel channel = PacketChannel::ReliableOrdered;
    std::vector<std::uint8_t> wireBytes;
    std::size_t writeOffset = 0;
  };

  struct Peer {
    ConnectionId id = kInvalidConnectionId;
    SocketFd fd;
    PeerState state = PeerState::Handshake;
    std::vector<std::uint8_t> recvBuffer;
    std::vector<std::uint8_t> fragmentBuffer;
    bool expectingContinuation = false;
    std::deque<OutboundFrame> outbound;
    std::size_t outboundBytes = 0;
    std::uint64_t connectedAtMs = 0;
    std::uint64_t lastRecvMs = 0;
    std::uint64_t lastPingSentMs = 0;
    bool awaitingPong = false;
    std::uint64_t stalledSinceMs = 0;
  };

  void acceptPending(std::uint64_t nowMs);
  bool handlePeerReadable(Peer &peer, std::uint64_t nowMs, DisconnectReason &closeReason,
                          std::string &closeDetail);
  bool handleHandshake(Peer &peer, std::uint64_t nowMs, DisconnectReason &closeReason,
                       std::string &closeDetail);
  bool parseIncomingFrames(Peer &peer, std::uint64_t nowMs, DisconnectReason &closeReason,
                           std::string &closeDetail);
  bool flushPeerOutbound(Peer &peer, std::uint64_t nowMs, DisconnectReason &closeReason,
                         std::string &closeDetail);
  bool enqueueWireFrame(Peer &peer, PacketChannel channel, std::vector<std::uint8_t> wireBytes);
  void closePeerInternal(ConnectionId connectionId, DisconnectReason reason,
                         std::string_view detail, bool flushBeforeClose);

  TransportLimits limits_;
  SocketFd listenFd_;
  std::uint16_t boundPort_ = 0;
  std::uint64_t lastPollMs_ = 0;
  std::string lastError_;
  ConnectionId nextConnectionId_ = 1;
  std::map<ConnectionId, Peer> peers_;
  std::vector<NetworkEvent> events_;
  TransportStats stats_;
};

// Qt-free POSIX/BSD RFC 6455 WebSocket client transport.
// Thread affinity: single client loop thread only.
class WebSocketClientTransport final : public INetworkTransport {
public:
  explicit WebSocketClientTransport(TransportLimits limits = {});
  ~WebSocketClientTransport() override;

  WebSocketClientTransport(const WebSocketClientTransport &) = delete;
  WebSocketClientTransport &operator=(const WebSocketClientTransport &) = delete;

  // Initiates a non-blocking TCP + WebSocket upgrade connection to host:port/path.
  bool connect(std::string_view host, std::uint16_t port, std::string_view path = "/",
               std::uint64_t nowMs = 0);

  ConnectionId serverConnectionId() const noexcept { return connectionId_; }
  const std::string &lastError() const noexcept { return lastError_; }

  // Waits up to timeoutMs for socket readiness via ::poll().
  bool waitForActivity(int timeoutMs);

  void poll(std::uint64_t nowMs) override;
  std::vector<NetworkEvent> drainEvents() override;
  bool send(ConnectionId connectionId, PacketChannel channel,
            std::span<const std::uint8_t> bytes) override;
  void disconnect(ConnectionId connectionId, DisconnectReason reason,
                  std::string_view detail = {}) override;
  bool isConnected(ConnectionId connectionId) const override;
  TransportStats stats() const override;

  // Convenience overload sending directly to the connected server.
  bool sendToServer(PacketChannel channel, std::span<const std::uint8_t> bytes);

private:
  enum class ClientState : std::uint8_t { Disconnected, Connecting, Handshake, Open };

  struct OutboundFrame {
    PacketChannel channel = PacketChannel::ReliableOrdered;
    std::vector<std::uint8_t> wireBytes;
    std::size_t writeOffset = 0;
  };

  void startHandshake(std::uint64_t nowMs);
  bool handleHandshakeResponse(std::uint64_t nowMs, DisconnectReason &closeReason,
                               std::string &closeDetail);
  bool parseIncomingFrames(std::uint64_t nowMs, DisconnectReason &closeReason,
                           std::string &closeDetail);
  bool flushOutbound(std::uint64_t nowMs, DisconnectReason &closeReason, std::string &closeDetail);
  bool enqueueWireFrame(PacketChannel channel, std::vector<std::uint8_t> wireBytes);
  std::uint32_t nextMaskKey() noexcept;
  void closeInternal(DisconnectReason reason, std::string_view detail, bool emitEvent);

  TransportLimits limits_;
  SocketFd fd_;
  ConnectionId connectionId_ = 1;
  ClientState state_ = ClientState::Disconnected;
  std::string host_;
  std::string path_;
  std::string expectedAccept_;
  std::string lastError_;
  std::vector<std::uint8_t> recvBuffer_;
  std::vector<std::uint8_t> fragmentBuffer_;
  bool expectingContinuation_ = false;
  std::deque<OutboundFrame> outbound_;
  std::size_t outboundBytes_ = 0;
  std::uint64_t lastRecvMs_ = 0;
  std::uint64_t lastPollMs_ = 0;
  std::uint64_t stalledSinceMs_ = 0;
  std::uint64_t maskPrngState_ = 0xA5A55A5A12345678ULL;
  std::vector<NetworkEvent> events_;
  TransportStats stats_;
};

} // namespace nodetool::game::net
