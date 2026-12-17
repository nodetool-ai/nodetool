#include "network/WebSocketTransport.h"
#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <cstring>
#include <utility>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <unistd.h>
#endif

namespace nodetool::game::net {
namespace {

constexpr std::size_t kMaxHandshakeHeaderBytes = 8192;
constexpr std::size_t kReadChunkBytes = 16384;
constexpr std::uint8_t kWsOpcodeContinuation = 0x00u;
constexpr std::uint8_t kWsOpcodeBinary = 0x02u;
constexpr std::uint8_t kWsOpcodeClose = 0x08u;
constexpr std::uint8_t kWsOpcodePing = 0x09u;
constexpr std::uint8_t kWsOpcodePong = 0x0Au;
constexpr std::string_view kWsGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

std::uint32_t rotl32(std::uint32_t v, unsigned bits) noexcept {
  return (v << bits) | (v >> (32u - bits));
}

// Self-contained RFC 3174 SHA-1 used exclusively for RFC 6455 Sec-WebSocket-Accept.
std::array<std::uint8_t, 20> sha1(std::string_view input) {
  std::uint32_t h0 = 0x67452301u;
  std::uint32_t h1 = 0xEFCDAB89u;
  std::uint32_t h2 = 0x98BADCFEu;
  std::uint32_t h3 = 0x10325476u;
  std::uint32_t h4 = 0xC3D2E1F0u;

  std::vector<std::uint8_t> msg(input.begin(), input.end());
  const std::uint64_t bitLen = static_cast<std::uint64_t>(msg.size()) * 8ULL;
  msg.push_back(0x80u);
  while ((msg.size() % 64u) != 56u) {
    msg.push_back(0x00u);
  }
  for (int i = 7; i >= 0; --i) {
    msg.push_back(static_cast<std::uint8_t>((bitLen >> (static_cast<unsigned>(i) * 8u)) & 0xFFu));
  }

  std::array<std::uint32_t, 80> w{};
  for (std::size_t chunk = 0; chunk < msg.size(); chunk += 64u) {
    for (std::size_t i = 0; i < 16u; ++i) {
      w[i] = (static_cast<std::uint32_t>(msg[chunk + i * 4u]) << 24u) |
             (static_cast<std::uint32_t>(msg[chunk + i * 4u + 1u]) << 16u) |
             (static_cast<std::uint32_t>(msg[chunk + i * 4u + 2u]) << 8u) |
             static_cast<std::uint32_t>(msg[chunk + i * 4u + 3u]);
    }
    for (std::size_t i = 16u; i < 80u; ++i) {
      w[i] = rotl32(w[i - 3u] ^ w[i - 8u] ^ w[i - 14u] ^ w[i - 16u], 1u);
    }

    std::uint32_t a = h0;
    std::uint32_t b = h1;
    std::uint32_t c = h2;
    std::uint32_t d = h3;
    std::uint32_t e = h4;

    for (std::size_t i = 0; i < 80u; ++i) {
      std::uint32_t f = 0;
      std::uint32_t k = 0;
      if (i < 20u) {
        f = (b & c) | ((~b) & d);
        k = 0x5A827999u;
      } else if (i < 40u) {
        f = b ^ c ^ d;
        k = 0x6ED9EBA1u;
      } else if (i < 60u) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8F1BBCDCu;
      } else {
        f = b ^ c ^ d;
        k = 0xCA62C1D6u;
      }
      const std::uint32_t temp = rotl32(a, 5u) + f + e + k + w[i];
      e = d;
      d = c;
      c = rotl32(b, 30u);
      b = a;
      a = temp;
    }

    h0 += a;
    h1 += b;
    h2 += c;
    h3 += d;
    h4 += e;
  }

  std::array<std::uint8_t, 20> out{};
  const std::array<std::uint32_t, 5> state = {h0, h1, h2, h3, h4};
  for (std::size_t i = 0; i < 5u; ++i) {
    out[i * 4u + 0u] = static_cast<std::uint8_t>((state[i] >> 24u) & 0xFFu);
    out[i * 4u + 1u] = static_cast<std::uint8_t>((state[i] >> 16u) & 0xFFu);
    out[i * 4u + 2u] = static_cast<std::uint8_t>((state[i] >> 8u) & 0xFFu);
    out[i * 4u + 3u] = static_cast<std::uint8_t>(state[i] & 0xFFu);
  }
  return out;
}

std::string base64Encode(std::span<const std::uint8_t> data) {
  static constexpr char kAlphabet[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((data.size() + 2u) / 3u) * 4u);
  for (std::size_t i = 0; i < data.size(); i += 3u) {
    const std::uint32_t b0 = data[i];
    const std::uint32_t b1 = (i + 1u < data.size()) ? data[i + 1u] : 0u;
    const std::uint32_t b2 = (i + 2u < data.size()) ? data[i + 2u] : 0u;
    const std::uint32_t triple = (b0 << 16u) | (b1 << 8u) | b2;
    out.push_back(kAlphabet[(triple >> 18u) & 0x3Fu]);
    out.push_back(kAlphabet[(triple >> 12u) & 0x3Fu]);
    out.push_back((i + 1u < data.size()) ? kAlphabet[(triple >> 6u) & 0x3Fu] : '=');
    out.push_back((i + 2u < data.size()) ? kAlphabet[triple & 0x3Fu] : '=');
  }
  return out;
}

std::string computeWebSocketAccept(std::string_view key) {
  std::string combined;
  combined.reserve(key.size() + kWsGuid.size());
  combined.append(key);
  combined.append(kWsGuid);
  const auto digest = sha1(combined);
  return base64Encode(digest);
}

std::string toLowerAscii(std::string_view input) {
  std::string out;
  out.reserve(input.size());
  for (char ch : input) {
    out.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(ch))));
  }
  return out;
}

std::string_view trimAscii(std::string_view s) {
  while (!s.empty() && (s.front() == ' ' || s.front() == '\t' || s.front() == '\r' ||
                        s.front() == '\n')) {
    s.remove_prefix(1);
  }
  while (!s.empty() && (s.back() == ' ' || s.back() == '\t' || s.back() == '\r' ||
                        s.back() == '\n')) {
    s.remove_suffix(1);
  }
  return s;
}

std::vector<std::uint8_t> encodeWsFrame(std::uint8_t opcode,
                                        std::span<const std::uint8_t> payload, bool mask,
                                        std::uint32_t maskKey) {
  std::vector<std::uint8_t> frame;
  frame.reserve(payload.size() + 14u);
  frame.push_back(static_cast<std::uint8_t>(0x80u | (opcode & 0x0Fu)));

  const std::uint8_t maskBit = mask ? 0x80u : 0x00u;
  if (payload.size() < 126u) {
    frame.push_back(static_cast<std::uint8_t>(maskBit | payload.size()));
  } else if (payload.size() <= 0xFFFFu) {
    frame.push_back(static_cast<std::uint8_t>(maskBit | 126u));
    frame.push_back(static_cast<std::uint8_t>((payload.size() >> 8u) & 0xFFu));
    frame.push_back(static_cast<std::uint8_t>(payload.size() & 0xFFu));
  } else {
    frame.push_back(static_cast<std::uint8_t>(maskBit | 127u));
    const std::uint64_t len64 = payload.size();
    for (int shift = 56; shift >= 0; shift -= 8) {
      frame.push_back(static_cast<std::uint8_t>((len64 >> static_cast<unsigned>(shift)) & 0xFFu));
    }
  }

  if (mask) {
    const std::array<std::uint8_t, 4> keyBytes = {
        static_cast<std::uint8_t>(maskKey & 0xFFu),
        static_cast<std::uint8_t>((maskKey >> 8u) & 0xFFu),
        static_cast<std::uint8_t>((maskKey >> 16u) & 0xFFu),
        static_cast<std::uint8_t>((maskKey >> 24u) & 0xFFu),
    };
    frame.insert(frame.end(), keyBytes.begin(), keyBytes.end());
    for (std::size_t i = 0; i < payload.size(); ++i) {
      frame.push_back(static_cast<std::uint8_t>(payload[i] ^ keyBytes[i & 3u]));
    }
  } else {
    frame.insert(frame.end(), payload.begin(), payload.end());
  }
  return frame;
}

void pushBoundedEvent(std::vector<NetworkEvent> &events, NetworkEvent ev,
                      std::size_t maxEvents) {
  if (events.size() < maxEvents || ev.kind == NetworkEventKind::Disconnected) {
    events.push_back(std::move(ev));
  }
}

#ifndef _WIN32
short orPollEvents(short a, short b) noexcept {
  return static_cast<short>(static_cast<unsigned short>(a) | static_cast<unsigned short>(b));
}

bool hasAnyPollEvent(short revents, short mask) noexcept {
  return (static_cast<unsigned short>(revents) & static_cast<unsigned short>(mask)) != 0u;
}

bool configureSocket(int fd) noexcept {
  const int flags = ::fcntl(fd, F_GETFL, 0);
  if (flags < 0) {
    return false;
  }
  const int nonBlocking =
      static_cast<int>(static_cast<unsigned>(flags) | static_cast<unsigned>(O_NONBLOCK));
  if (::fcntl(fd, F_SETFL, nonBlocking) < 0) {
    return false;
  }
  const int one = 1;
  (void)::setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
#ifdef SO_NOSIGPIPE
  (void)::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
  return true;
}

ssize_t sendNonBlocking(int fd, const std::uint8_t *data, std::size_t len) noexcept {
#ifdef MSG_NOSIGNAL
  return ::send(fd, data, len, MSG_NOSIGNAL);
#else
  return ::send(fd, data, len, 0);
#endif
}

bool parseIpv4Address(std::string_view host, in_addr &out) {
  if (host.empty() || host == "0.0.0.0") {
    out.s_addr = htonl(INADDR_ANY);
    return true;
  }
  if (host == "localhost") {
    out.s_addr = htonl(INADDR_LOOPBACK);
    return true;
  }
  std::string copy(host);
  return ::inet_pton(AF_INET, copy.c_str(), &out) == 1;
}
#endif

std::size_t findHeaderEnd(const std::vector<std::uint8_t> &buf) noexcept {
  if (buf.size() < 4u) {
    return std::string::npos;
  }
  for (std::size_t i = 0; i + 3u < buf.size(); ++i) {
    if (buf[i] == '\r' && buf[i + 1u] == '\n' && buf[i + 2u] == '\r' && buf[i + 3u] == '\n') {
      return i + 4u;
    }
  }
  return std::string::npos;
}

struct ParsedWsFrame {
  bool fin = false;
  std::uint8_t opcode = 0;
  std::vector<std::uint8_t> payload;
  std::size_t consumedBytes = 0;
};

enum class FrameParseStatus : std::uint8_t { NeedMoreData, Ok, ProtocolError };

FrameParseStatus tryParseWsFrame(const std::vector<std::uint8_t> &buf, bool expectMasked,
                                 std::size_t maxPayloadBytes, ParsedWsFrame &out,
                                 std::string &errorDetail) {
  if (buf.size() < 2u) {
    return FrameParseStatus::NeedMoreData;
  }
  const std::uint8_t b0 = buf[0];
  const std::uint8_t b1 = buf[1];
  if ((b0 & 0x70u) != 0) {
    errorDetail = "WebSocket RSV bits must be 0";
    return FrameParseStatus::ProtocolError;
  }
  const bool fin = (b0 & 0x80u) != 0;
  const std::uint8_t opcode = static_cast<std::uint8_t>(b0 & 0x0Fu);
  const bool masked = (b1 & 0x80u) != 0;
  if (masked != expectMasked) {
    errorDetail = expectMasked ? "Client WebSocket frame must be masked"
                               : "Server WebSocket frame must not be masked";
    return FrameParseStatus::ProtocolError;
  }

  std::size_t offset = 2u;
  std::uint64_t payloadLen = static_cast<std::uint64_t>(b1 & 0x7Fu);
  if (payloadLen == 126u) {
    if (buf.size() < offset + 2u) {
      return FrameParseStatus::NeedMoreData;
    }
    payloadLen = (static_cast<std::uint64_t>(buf[offset]) << 8u) |
                 static_cast<std::uint64_t>(buf[offset + 1u]);
    offset += 2u;
  } else if (payloadLen == 127u) {
    if (buf.size() < offset + 8u) {
      return FrameParseStatus::NeedMoreData;
    }
    payloadLen = 0;
    for (int i = 0; i < 8; ++i) {
      payloadLen = (payloadLen << 8u) | static_cast<std::uint64_t>(buf[offset + i]);
    }
    offset += 8u;
  }

  const bool isControl = (opcode & 0x08u) != 0;
  if (isControl && (!fin || payloadLen > 125u)) {
    errorDetail = "Invalid WebSocket control frame";
    return FrameParseStatus::ProtocolError;
  }
  if (payloadLen > maxPayloadBytes) {
    errorDetail = "WebSocket frame exceeds maxPacketBytes";
    return FrameParseStatus::ProtocolError;
  }

  const std::size_t maskBytes = masked ? 4u : 0u;
  const std::size_t totalBytes = offset + maskBytes + static_cast<std::size_t>(payloadLen);
  if (buf.size() < totalBytes) {
    return FrameParseStatus::NeedMoreData;
  }

  out.fin = fin;
  out.opcode = opcode;
  out.payload.resize(static_cast<std::size_t>(payloadLen));
  if (masked) {
    const std::uint8_t *maskKey = buf.data() + offset;
    const std::uint8_t *src = buf.data() + offset + 4u;
    for (std::size_t i = 0; i < payloadLen; ++i) {
      out.payload[i] = static_cast<std::uint8_t>(src[i] ^ maskKey[i & 3u]);
    }
  } else if (payloadLen > 0) {
    std::memcpy(out.payload.data(), buf.data() + offset, static_cast<std::size_t>(payloadLen));
  }
  out.consumedBytes = totalBytes;
  return FrameParseStatus::Ok;
}

} // namespace

// --- SocketFd ---

SocketFd::~SocketFd() { reset(-1); }

SocketFd::SocketFd(SocketFd &&other) noexcept : fd_(std::exchange(other.fd_, -1)) {}

SocketFd &SocketFd::operator=(SocketFd &&other) noexcept {
  if (this != &other) {
    reset(std::exchange(other.fd_, -1));
  }
  return *this;
}

void SocketFd::reset(int newFd) noexcept {
  if (fd_ >= 0) {
#ifdef _WIN32
    ::closesocket(static_cast<SOCKET>(fd_));
#else
    ::close(fd_);
#endif
  }
  fd_ = newFd;
}

// --- WebSocketServerTransport ---

WebSocketServerTransport::WebSocketServerTransport(TransportLimits limits) : limits_(limits) {}

WebSocketServerTransport::~WebSocketServerTransport() {
  peers_.clear();
  listenFd_.reset(-1);
  boundPort_ = 0;
}

bool WebSocketServerTransport::listen(std::string_view host, std::uint16_t port) {
#ifdef _WIN32
  (void)host;
  (void)port;
  lastError_ = "WebSocketServerTransport is supported on POSIX hosts (macOS/Linux)";
  return false;
#else
  close();
  in_addr addr{};
  if (!parseIpv4Address(host, addr)) {
    lastError_ = "Invalid IPv4 bind host";
    return false;
  }

  SocketFd sock(::socket(AF_INET, SOCK_STREAM, 0));
  if (!sock.valid()) {
    lastError_ = std::string("socket() failed: ") + std::strerror(errno);
    return false;
  }

  const int one = 1;
  (void)::setsockopt(sock.get(), SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
  if (!configureSocket(sock.get())) {
    lastError_ = std::string("fcntl() failed: ") + std::strerror(errno);
    return false;
  }

  sockaddr_in sin{};
  sin.sin_family = AF_INET;
  sin.sin_addr = addr;
  sin.sin_port = htons(port);

  if (::bind(sock.get(), reinterpret_cast<const sockaddr *>(&sin), sizeof(sin)) < 0) {
    lastError_ = std::string("bind() failed: ") + std::strerror(errno);
    return false;
  }
  if (::listen(sock.get(), 64) < 0) {
    lastError_ = std::string("listen() failed: ") + std::strerror(errno);
    return false;
  }

  sockaddr_in bound{};
  socklen_t boundLen = sizeof(bound);
  if (::getsockname(sock.get(), reinterpret_cast<sockaddr *>(&bound), &boundLen) < 0) {
    lastError_ = std::string("getsockname() failed: ") + std::strerror(errno);
    return false;
  }

  listenFd_ = std::move(sock);
  boundPort_ = ntohs(bound.sin_port);
  lastError_.clear();
  return true;
#endif
}

void WebSocketServerTransport::close() {
  std::vector<ConnectionId> ids;
  ids.reserve(peers_.size());
  for (const auto &[id, peer] : peers_) {
    ids.push_back(id);
  }
  for (ConnectionId id : ids) {
    closePeerInternal(id, DisconnectReason::ServerShutdown, "Server socket closed", false);
  }
  listenFd_.reset(-1);
  boundPort_ = 0;
}

bool WebSocketServerTransport::waitForActivity(int timeoutMs) {
#ifdef _WIN32
  (void)timeoutMs;
  return false;
#else
  std::vector<pollfd> fds;
  fds.reserve(1u + peers_.size());
  if (listenFd_.valid()) {
    fds.push_back(pollfd{listenFd_.get(), POLLIN, 0});
  }
  for (const auto &[id, peer] : peers_) {
    short events = POLLIN;
    if (!peer.outbound.empty()) {
      events = orPollEvents(events, POLLOUT);
    }
    fds.push_back(pollfd{peer.fd.get(), events, 0});
  }
  if (fds.empty()) {
    return false;
  }
  const int rc = ::poll(fds.data(), static_cast<nfds_t>(fds.size()), timeoutMs);
  return rc > 0;
#endif
}

void WebSocketServerTransport::acceptPending(std::uint64_t nowMs) {
#ifndef _WIN32
  if (!listenFd_.valid()) {
    return;
  }
  for (;;) {
    sockaddr_in clientAddr{};
    socklen_t clientLen = sizeof(clientAddr);
    const int clientRaw =
        ::accept(listenFd_.get(), reinterpret_cast<sockaddr *>(&clientAddr), &clientLen);
    if (clientRaw < 0) {
      if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) {
        break;
      }
      break;
    }
    SocketFd clientFd(clientRaw);
    if (!configureSocket(clientFd.get())) {
      continue;
    }

    Peer peer;
    peer.id = nextConnectionId_++;
    peer.fd = std::move(clientFd);
    peer.state = PeerState::Handshake;
    peer.connectedAtMs = nowMs;
    peer.lastRecvMs = nowMs;
    peer.lastPingSentMs = nowMs;
    peers_.emplace(peer.id, std::move(peer));
  }
#else
  (void)nowMs;
#endif
}

bool WebSocketServerTransport::enqueueWireFrame(Peer &peer, PacketChannel channel,
                                                std::vector<std::uint8_t> wireBytes) {
  std::size_t reclaimedBytes = 0;
  std::size_t supersededCount = 0;
  const std::size_t startIdx =
      (!peer.outbound.empty() && peer.outbound.front().writeOffset > 0) ? 1u : 0u;
  if (channel == PacketChannel::ReplaceableState) {
    for (std::size_t i = startIdx; i < peer.outbound.size(); ++i) {
      if (peer.outbound[i].channel == PacketChannel::ReplaceableState) {
        reclaimedBytes += peer.outbound[i].wireBytes.size();
        supersededCount += 1;
      }
    }
  }

  if (peer.outboundBytes - reclaimedBytes + wireBytes.size() > limits_.maxPeerSendQueueBytes) {
    return false;
  }

  if (supersededCount > 0) {
    // Drop superseded unsent snapshots and append the replacement at the tail so
    // partially-written head frames and intervening ReliableOrdered messages keep exact order.
    for (std::size_t i = peer.outbound.size(); i > startIdx; --i) {
      const std::size_t idx = i - 1u;
      if (peer.outbound[idx].channel == PacketChannel::ReplaceableState) {
        peer.outboundBytes -= peer.outbound[idx].wireBytes.size();
        peer.outbound.erase(peer.outbound.begin() + static_cast<std::ptrdiff_t>(idx));
        stats_.coalescedSnapshots += 1;
      }
    }
  }

  peer.outboundBytes += wireBytes.size();
  OutboundFrame frame;
  frame.channel = channel;
  frame.wireBytes = std::move(wireBytes);
  peer.outbound.push_back(std::move(frame));
  stats_.maxPeerQueueBytes = std::max(stats_.maxPeerQueueBytes, peer.outboundBytes);
  return true;
}

bool WebSocketServerTransport::handleHandshake(Peer &peer, std::uint64_t nowMs,
                                               DisconnectReason &closeReason,
                                               std::string &closeDetail) {
  const std::size_t headerEnd = findHeaderEnd(peer.recvBuffer);
  if (headerEnd == std::string::npos) {
    if (peer.recvBuffer.size() > kMaxHandshakeHeaderBytes) {
      closeReason = DisconnectReason::ProtocolViolation;
      closeDetail = "WebSocket handshake header exceeds 8 KiB";
      return false;
    }
    return true;
  }

  const std::string_view request(reinterpret_cast<const char *>(peer.recvBuffer.data()),
                                 headerEnd);
  std::size_t lineStart = 0;
  std::size_t lineEnd = request.find("\r\n");
  if (lineEnd == std::string_view::npos) {
    closeReason = DisconnectReason::ProtocolViolation;
    closeDetail = "Malformed WebSocket HTTP request line";
    return false;
  }
  const std::string_view requestLine = request.substr(lineStart, lineEnd - lineStart);
  if (!requestLine.starts_with("GET ")) {
    closeReason = DisconnectReason::ProtocolViolation;
    closeDetail = "WebSocket handshake requires GET";
    return false;
  }

  std::string wsKey;
  bool hasUpgrade = false;
  bool hasVersion13 = false;

  lineStart = lineEnd + 2u;
  while (lineStart < headerEnd) {
    lineEnd = request.find("\r\n", lineStart);
    if (lineEnd == std::string_view::npos || lineEnd == lineStart) {
      break;
    }
    const std::string_view line = request.substr(lineStart, lineEnd - lineStart);
    const std::size_t colon = line.find(':');
    if (colon != std::string_view::npos) {
      const std::string key = toLowerAscii(trimAscii(line.substr(0, colon)));
      const std::string_view value = trimAscii(line.substr(colon + 1u));
      if (key == "sec-websocket-key") {
        wsKey = std::string(value);
      } else if (key == "upgrade" && toLowerAscii(value) == "websocket") {
        hasUpgrade = true;
      } else if (key == "sec-websocket-version" && value == "13") {
        hasVersion13 = true;
      }
    }
    lineStart = lineEnd + 2u;
  }

  peer.recvBuffer.erase(peer.recvBuffer.begin(),
                        peer.recvBuffer.begin() + static_cast<std::ptrdiff_t>(headerEnd));

  if (!hasUpgrade || !hasVersion13 || wsKey.empty()) {
    closeReason = DisconnectReason::ProtocolViolation;
    closeDetail = "Missing required RFC 6455 upgrade headers";
    return false;
  }

  const std::string accept = computeWebSocketAccept(wsKey);
  const std::string response = "HTTP/1.1 101 Switching Protocols\r\n"
                               "Upgrade: websocket\r\n"
                               "Connection: Upgrade\r\n"
                               "Sec-WebSocket-Accept: " +
                               accept + "\r\n\r\n";

  std::vector<std::uint8_t> responseBytes(response.begin(), response.end());
  if (!enqueueWireFrame(peer, PacketChannel::ReliableOrdered, std::move(responseBytes))) {
    closeReason = DisconnectReason::StalledPeer;
    closeDetail = "Outbound buffer full during handshake";
    return false;
  }

  peer.state = PeerState::Open;
  peer.lastRecvMs = nowMs;
  peer.lastPingSentMs = nowMs;
  stats_.activeConnections += 1;

  NetworkEvent ev;
  ev.kind = NetworkEventKind::Connected;
  ev.connectionId = peer.id;
  pushBoundedEvent(events_, std::move(ev), limits_.maxPendingEvents);

  if (!peer.recvBuffer.empty()) {
    return parseIncomingFrames(peer, nowMs, closeReason, closeDetail);
  }
  return true;
}

bool WebSocketServerTransport::parseIncomingFrames(Peer &peer, std::uint64_t nowMs,
                                                   DisconnectReason &closeReason,
                                                   std::string &closeDetail) {
  for (;;) {
    ParsedWsFrame frame;
    std::string parseError;
    const FrameParseStatus status =
        tryParseWsFrame(peer.recvBuffer, true, limits_.maxPacketBytes, frame, parseError);
    if (status == FrameParseStatus::NeedMoreData) {
      return true;
    }
    if (status == FrameParseStatus::ProtocolError) {
      closeReason = DisconnectReason::ProtocolViolation;
      closeDetail = std::move(parseError);
      return false;
    }

    peer.recvBuffer.erase(peer.recvBuffer.begin(),
                          peer.recvBuffer.begin() +
                              static_cast<std::ptrdiff_t>(frame.consumedBytes));
    peer.lastRecvMs = nowMs;

    if (frame.opcode == kWsOpcodePing) {
      auto pong = encodeWsFrame(kWsOpcodePong, frame.payload, false, 0);
      if (!enqueueWireFrame(peer, PacketChannel::ReliableOrdered, std::move(pong))) {
        closeReason = DisconnectReason::StalledPeer;
        closeDetail = "Send queue full replying to ping";
        return false;
      }
      continue;
    }
    if (frame.opcode == kWsOpcodePong) {
      peer.awaitingPong = false;
      continue;
    }
    if (frame.opcode == kWsOpcodeClose) {
      closeReason = DisconnectReason::ClientRequested;
      closeDetail = "Peer closed WebSocket connection";
      return false;
    }
    if (frame.opcode == kWsOpcodeBinary) {
      if (peer.expectingContinuation) {
        closeReason = DisconnectReason::ProtocolViolation;
        closeDetail = "Unexpected binary frame while fragmented message open";
        return false;
      }
      if (frame.fin) {
        stats_.bytesReceived += frame.payload.size();
        stats_.packetsReceived += 1;
        NetworkEvent ev;
        ev.kind = NetworkEventKind::PacketReceived;
        ev.connectionId = peer.id;
        ev.channel = PacketChannel::ReliableOrdered;
        ev.payload = std::move(frame.payload);
        pushBoundedEvent(events_, std::move(ev), limits_.maxPendingEvents);
      } else {
        peer.fragmentBuffer = std::move(frame.payload);
        peer.expectingContinuation = true;
      }
      continue;
    }
    if (frame.opcode == kWsOpcodeContinuation) {
      if (!peer.expectingContinuation) {
        closeReason = DisconnectReason::ProtocolViolation;
        closeDetail = "Unexpected continuation frame";
        return false;
      }
      if (peer.fragmentBuffer.size() + frame.payload.size() > limits_.maxPacketBytes) {
        closeReason = DisconnectReason::ProtocolViolation;
        closeDetail = "Fragmented WebSocket message exceeds maxPacketBytes";
        return false;
      }
      peer.fragmentBuffer.insert(peer.fragmentBuffer.end(), frame.payload.begin(),
                                 frame.payload.end());
      if (frame.fin) {
        peer.expectingContinuation = false;
        stats_.bytesReceived += peer.fragmentBuffer.size();
        stats_.packetsReceived += 1;
        NetworkEvent ev;
        ev.kind = NetworkEventKind::PacketReceived;
        ev.connectionId = peer.id;
        ev.channel = PacketChannel::ReliableOrdered;
        ev.payload = std::move(peer.fragmentBuffer);
        peer.fragmentBuffer.clear();
        pushBoundedEvent(events_, std::move(ev), limits_.maxPendingEvents);
      }
      continue;
    }

    closeReason = DisconnectReason::ProtocolViolation;
    closeDetail = "Unsupported WebSocket opcode (binary required)";
    return false;
  }
}

bool WebSocketServerTransport::handlePeerReadable(Peer &peer, std::uint64_t nowMs,
                                                  DisconnectReason &closeReason,
                                                  std::string &closeDetail) {
#ifdef _WIN32
  (void)peer;
  (void)nowMs;
  (void)closeReason;
  (void)closeDetail;
  return false;
#else
  std::array<std::uint8_t, kReadChunkBytes> tmp{};
  bool peerEof = false;
  for (;;) {
    const ssize_t n = ::recv(peer.fd.get(), tmp.data(), tmp.size(), 0);
    if (n > 0) {
      if (peer.recvBuffer.size() + static_cast<std::size_t>(n) > limits_.maxPeerRecvQueueBytes) {
        closeReason = DisconnectReason::ProtocolViolation;
        closeDetail = "Peer receive buffer exceeded budget";
        return false;
      }
      peer.recvBuffer.insert(peer.recvBuffer.end(), tmp.begin(), tmp.begin() + n);
      peer.lastRecvMs = nowMs;
      continue;
    }
    if (n == 0) {
      peerEof = true;
      break;
    }
    if (errno == EAGAIN || errno == EWOULDBLOCK) {
      break;
    }
    if (errno == EINTR) {
      continue;
    }
    closeReason = DisconnectReason::TransportError;
    closeDetail = std::string("recv() error: ") + std::strerror(errno);
    return false;
  }

  if (!peer.recvBuffer.empty()) {
    const bool ok = (peer.state == PeerState::Handshake)
                        ? handleHandshake(peer, nowMs, closeReason, closeDetail)
                        : parseIncomingFrames(peer, nowMs, closeReason, closeDetail);
    if (!ok) {
      return false;
    }
  }
  if (peerEof) {
    closeReason = DisconnectReason::TransportError;
    closeDetail = "Peer closed TCP connection without WebSocket close frame";
    return false;
  }
  return true;
#endif
}

bool WebSocketServerTransport::flushPeerOutbound(Peer &peer, std::uint64_t nowMs,
                                                 DisconnectReason &closeReason,
                                                 std::string &closeDetail) {
#ifdef _WIN32
  (void)peer;
  (void)nowMs;
  (void)closeReason;
  (void)closeDetail;
  return false;
#else
  bool wroteAny = false;
  while (!peer.outbound.empty()) {
    OutboundFrame &front = peer.outbound.front();
    const std::size_t remaining = front.wireBytes.size() - front.writeOffset;
    const ssize_t n =
        sendNonBlocking(peer.fd.get(), front.wireBytes.data() + front.writeOffset, remaining);
    if (n > 0) {
      wroteAny = true;
      front.writeOffset += static_cast<std::size_t>(n);
      if (front.writeOffset >= front.wireBytes.size()) {
        peer.outboundBytes -= front.wireBytes.size();
        peer.outbound.pop_front();
      }
      continue;
    }
    if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
      break;
    }
    if (n < 0 && errno == EINTR) {
      continue;
    }
    closeReason = DisconnectReason::TransportError;
    closeDetail = std::string("send() error: ") + std::strerror(errno);
    return false;
  }

  if (wroteAny || peer.outbound.empty()) {
    peer.stalledSinceMs = 0;
  } else {
    if (peer.stalledSinceMs == 0) {
      peer.stalledSinceMs = nowMs;
    } else if (nowMs >= peer.stalledSinceMs &&
               (nowMs - peer.stalledSinceMs) >= limits_.stallDisconnectThresholdMs) {
      closeReason = DisconnectReason::StalledPeer;
      closeDetail = "Peer stalled on outbound write";
      return false;
    }
  }
  return true;
#endif
}

void WebSocketServerTransport::closePeerInternal(ConnectionId connectionId, DisconnectReason reason,
                                                 std::string_view detail, bool flushBeforeClose) {
  auto it = peers_.find(connectionId);
  if (it == peers_.end()) {
    return;
  }
  Peer &peer = it->second;
  const bool wasOpen = (peer.state == PeerState::Open);

  if (flushBeforeClose && wasOpen && reason != DisconnectReason::StalledPeer &&
      reason != DisconnectReason::TransportError) {
    auto closeFrame = encodeWsFrame(kWsOpcodeClose, {}, false, 0);
    (void)enqueueWireFrame(peer, PacketChannel::ReliableOrdered, std::move(closeFrame));
    DisconnectReason ignoredReason = reason;
    std::string ignoredDetail;
    (void)flushPeerOutbound(peer, 0, ignoredReason, ignoredDetail);
  }

  peers_.erase(it);

  if (wasOpen) {
    if (stats_.activeConnections > 0) {
      stats_.activeConnections -= 1;
    }
    NetworkEvent ev;
    ev.kind = NetworkEventKind::Disconnected;
    ev.connectionId = connectionId;
    ev.disconnectReason = reason;
    ev.detail = std::string(detail);
    pushBoundedEvent(events_, std::move(ev), limits_.maxPendingEvents);
  }
}

void WebSocketServerTransport::poll(std::uint64_t nowMs) {
  lastPollMs_ = std::max(lastPollMs_, nowMs);
#ifdef _WIN32
  (void)nowMs;
#else
  acceptPending(nowMs);
  if (peers_.empty()) {
    return;
  }

  std::vector<ConnectionId> peerIds;
  std::vector<pollfd> fds;
  peerIds.reserve(peers_.size());
  fds.reserve(peers_.size());

  for (const auto &[id, peer] : peers_) {
    peerIds.push_back(id);
    short events = POLLIN;
    if (!peer.outbound.empty()) {
      events = orPollEvents(events, POLLOUT);
    }
    fds.push_back(pollfd{peer.fd.get(), events, 0});
  }

  const int rc = ::poll(fds.data(), static_cast<nfds_t>(fds.size()), 0);

  struct ClosingPeer {
    ConnectionId id;
    DisconnectReason reason;
    std::string detail;
  };
  std::vector<ClosingPeer> toClose;

  for (std::size_t i = 0; i < peerIds.size(); ++i) {
    auto it = peers_.find(peerIds[i]);
    if (it == peers_.end()) {
      continue;
    }
    Peer &peer = it->second;
    const short revents = (rc > 0) ? fds[i].revents : 0;

    DisconnectReason closeReason = DisconnectReason::TransportError;
    std::string closeDetail;

    if (hasAnyPollEvent(revents, orPollEvents(POLLERR, POLLNVAL))) {
      toClose.push_back(
          {peer.id, DisconnectReason::TransportError, "Socket error reported by poll()"});
      continue;
    }
    if (hasAnyPollEvent(revents, orPollEvents(POLLIN, POLLHUP))) {
      if (!handlePeerReadable(peer, nowMs, closeReason, closeDetail)) {
        toClose.push_back({peer.id, closeReason, std::move(closeDetail)});
        continue;
      }
    }

    // Periodic ping keepalive and timeout detection on open peers.
    if (peer.state == PeerState::Open && limits_.keepalivePingIntervalMs > 0) {
      if (peer.awaitingPong && nowMs >= peer.lastPingSentMs &&
          (nowMs - peer.lastPingSentMs) >= limits_.keepaliveTimeoutMs) {
        toClose.push_back({peer.id, DisconnectReason::Timeout, "Keepalive pong timeout"});
        continue;
      }
      if (!peer.awaitingPong && nowMs >= peer.lastRecvMs &&
          (nowMs - peer.lastRecvMs) >= limits_.keepalivePingIntervalMs) {
        auto ping = encodeWsFrame(kWsOpcodePing, {}, false, 0);
        if (!enqueueWireFrame(peer, PacketChannel::ReliableOrdered, std::move(ping))) {
          toClose.push_back(
              {peer.id, DisconnectReason::StalledPeer, "Send queue full queueing keepalive ping"});
          continue;
        }
        peer.awaitingPong = true;
        peer.lastPingSentMs = nowMs;
      }
    } else if (peer.state == PeerState::Handshake && nowMs >= peer.connectedAtMs &&
               (nowMs - peer.connectedAtMs) >= limits_.stallDisconnectThresholdMs) {
      toClose.push_back({peer.id, DisconnectReason::Timeout, "Handshake timeout"});
      continue;
    }

    if (!peer.outbound.empty()) {
      if (!flushPeerOutbound(peer, nowMs, closeReason, closeDetail)) {
        toClose.push_back({peer.id, closeReason, std::move(closeDetail)});
        continue;
      }
    }
  }

  for (const auto &entry : toClose) {
    closePeerInternal(entry.id, entry.reason, entry.detail, false);
  }
#endif
}

std::vector<NetworkEvent> WebSocketServerTransport::drainEvents() {
  std::vector<NetworkEvent> out;
  out.swap(events_);
  return out;
}

bool WebSocketServerTransport::send(ConnectionId connectionId, PacketChannel channel,
                                    std::span<const std::uint8_t> bytes) {
  auto it = peers_.find(connectionId);
  if (it == peers_.end() || it->second.state != PeerState::Open || bytes.empty() ||
      bytes.size() > limits_.maxPacketBytes) {
    return false;
  }
  Peer &peer = it->second;
  auto wireFrame = encodeWsFrame(kWsOpcodeBinary, bytes, false, 0);
  if (!enqueueWireFrame(peer, channel, std::move(wireFrame))) {
    closePeerInternal(connectionId, DisconnectReason::StalledPeer,
                      "Outbound send queue exceeded maxPeerSendQueueBytes", false);
    return false;
  }
  stats_.bytesSent += bytes.size();
  stats_.packetsSent += 1;

  // Attempt immediate non-blocking write to keep latency minimal.
  DisconnectReason closeReason = DisconnectReason::TransportError;
  std::string closeDetail;
  if (!flushPeerOutbound(peer, lastPollMs_, closeReason, closeDetail)) {
    closePeerInternal(connectionId, closeReason, closeDetail, false);
    return false;
  }
  return true;
}

void WebSocketServerTransport::disconnect(ConnectionId connectionId, DisconnectReason reason,
                                          std::string_view detail) {
  closePeerInternal(connectionId, reason, detail, true);
}

bool WebSocketServerTransport::isConnected(ConnectionId connectionId) const {
  auto it = peers_.find(connectionId);
  return it != peers_.end() && it->second.state == PeerState::Open;
}

TransportStats WebSocketServerTransport::stats() const { return stats_; }

// --- WebSocketClientTransport ---

WebSocketClientTransport::WebSocketClientTransport(TransportLimits limits) : limits_(limits) {}

WebSocketClientTransport::~WebSocketClientTransport() {
  fd_.reset(-1);
  state_ = ClientState::Disconnected;
}

std::uint32_t WebSocketClientTransport::nextMaskKey() noexcept {
  maskPrngState_ += 0x9E3779B97F4A7C15ULL;
  std::uint64_t z = maskPrngState_;
  z = (z ^ (z >> 30u)) * 0xBF58476D1CE4E5B9ULL;
  z = (z ^ (z >> 27u)) * 0x94D049BB133111EBULL;
  return static_cast<std::uint32_t>(z ^ (z >> 31u));
}

bool WebSocketClientTransport::connect(std::string_view host, std::uint16_t port,
                                       std::string_view path, std::uint64_t nowMs) {
#ifdef _WIN32
  (void)host;
  (void)port;
  (void)path;
  (void)nowMs;
  lastError_ = "WebSocketClientTransport is supported on POSIX hosts (macOS/Linux)";
  return false;
#else
  closeInternal(DisconnectReason::ClientRequested, "Reconnect", false);

  in_addr addr{};
  if (!parseIpv4Address(host, addr)) {
    lastError_ = "Invalid IPv4 target host";
    return false;
  }

  SocketFd sock(::socket(AF_INET, SOCK_STREAM, 0));
  if (!sock.valid()) {
    lastError_ = std::string("socket() failed: ") + std::strerror(errno);
    return false;
  }
  if (!configureSocket(sock.get())) {
    lastError_ = std::string("fcntl() failed: ") + std::strerror(errno);
    return false;
  }

  sockaddr_in sin{};
  sin.sin_family = AF_INET;
  sin.sin_addr = addr;
  sin.sin_port = htons(port);

  const int rc = ::connect(sock.get(), reinterpret_cast<const sockaddr *>(&sin), sizeof(sin));
  if (rc < 0 && errno != EINPROGRESS) {
    lastError_ = std::string("connect() failed: ") + std::strerror(errno);
    return false;
  }

  fd_ = std::move(sock);
  host_ = std::string(host) + ":" + std::to_string(port);
  path_ = path.empty() ? "/" : std::string(path);
  lastRecvMs_ = nowMs;
  stalledSinceMs_ = 0;
  lastError_.clear();

  if (rc == 0) {
    startHandshake(nowMs);
  } else {
    state_ = ClientState::Connecting;
  }
  return true;
#endif
}

void WebSocketClientTransport::startHandshake(std::uint64_t nowMs) {
  std::array<std::uint8_t, 16> nonce{};
  for (std::size_t i = 0; i < 4u; ++i) {
    const std::uint32_t v = nextMaskKey();
    nonce[i * 4u + 0u] = static_cast<std::uint8_t>(v & 0xFFu);
    nonce[i * 4u + 1u] = static_cast<std::uint8_t>((v >> 8u) & 0xFFu);
    nonce[i * 4u + 2u] = static_cast<std::uint8_t>((v >> 16u) & 0xFFu);
    nonce[i * 4u + 3u] = static_cast<std::uint8_t>((v >> 24u) & 0xFFu);
  }
  const std::string key = base64Encode(nonce);
  expectedAccept_ = computeWebSocketAccept(key);

  const std::string req = "GET " + path_ +
                          " HTTP/1.1\r\n"
                          "Host: " +
                          host_ +
                          "\r\n"
                          "Upgrade: websocket\r\n"
                          "Connection: Upgrade\r\n"
                          "Sec-WebSocket-Key: " +
                          key +
                          "\r\n"
                          "Sec-WebSocket-Version: 13\r\n\r\n";

  state_ = ClientState::Handshake;
  lastRecvMs_ = nowMs;
  std::vector<std::uint8_t> bytes(req.begin(), req.end());
  (void)enqueueWireFrame(PacketChannel::ReliableOrdered, std::move(bytes));
  DisconnectReason reason = DisconnectReason::TransportError;
  std::string detail;
  if (!flushOutbound(nowMs, reason, detail)) {
    closeInternal(reason, detail, true);
  }
}

bool WebSocketClientTransport::waitForActivity(int timeoutMs) {
#ifdef _WIN32
  (void)timeoutMs;
  return false;
#else
  if (!fd_.valid() || state_ == ClientState::Disconnected) {
    return false;
  }
  short events = POLLIN;
  if (state_ == ClientState::Connecting || !outbound_.empty()) {
    events = orPollEvents(events, POLLOUT);
  }
  pollfd pfd{fd_.get(), events, 0};
  const int rc = ::poll(&pfd, 1, timeoutMs);
  return rc > 0;
#endif
}

bool WebSocketClientTransport::enqueueWireFrame(PacketChannel channel,
                                                std::vector<std::uint8_t> wireBytes) {
  std::size_t reclaimedBytes = 0;
  std::size_t supersededCount = 0;
  const std::size_t startIdx =
      (!outbound_.empty() && outbound_.front().writeOffset > 0) ? 1u : 0u;
  if (channel == PacketChannel::ReplaceableState) {
    for (std::size_t i = startIdx; i < outbound_.size(); ++i) {
      if (outbound_[i].channel == PacketChannel::ReplaceableState) {
        reclaimedBytes += outbound_[i].wireBytes.size();
        supersededCount += 1;
      }
    }
  }
  if (outboundBytes_ - reclaimedBytes + wireBytes.size() > limits_.maxPeerSendQueueBytes) {
    return false;
  }
  if (supersededCount > 0) {
    for (std::size_t i = outbound_.size(); i > startIdx; --i) {
      const std::size_t idx = i - 1u;
      if (outbound_[idx].channel == PacketChannel::ReplaceableState) {
        outboundBytes_ -= outbound_[idx].wireBytes.size();
        outbound_.erase(outbound_.begin() + static_cast<std::ptrdiff_t>(idx));
        stats_.coalescedSnapshots += 1;
      }
    }
  }
  outboundBytes_ += wireBytes.size();
  OutboundFrame frame;
  frame.channel = channel;
  frame.wireBytes = std::move(wireBytes);
  outbound_.push_back(std::move(frame));
  stats_.maxPeerQueueBytes = std::max(stats_.maxPeerQueueBytes, outboundBytes_);
  return true;
}

bool WebSocketClientTransport::flushOutbound(std::uint64_t nowMs, DisconnectReason &closeReason,
                                             std::string &closeDetail) {
#ifdef _WIN32
  (void)nowMs;
  (void)closeReason;
  (void)closeDetail;
  return false;
#else
  bool wroteAny = false;
  while (!outbound_.empty()) {
    OutboundFrame &front = outbound_.front();
    const std::size_t remaining = front.wireBytes.size() - front.writeOffset;
    const ssize_t n =
        sendNonBlocking(fd_.get(), front.wireBytes.data() + front.writeOffset, remaining);
    if (n > 0) {
      wroteAny = true;
      front.writeOffset += static_cast<std::size_t>(n);
      if (front.writeOffset >= front.wireBytes.size()) {
        outboundBytes_ -= front.wireBytes.size();
        outbound_.pop_front();
      }
      continue;
    }
    if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
      break;
    }
    if (n < 0 && errno == EINTR) {
      continue;
    }
    closeReason = DisconnectReason::TransportError;
    closeDetail = std::string("client send() error: ") + std::strerror(errno);
    return false;
  }

  if (wroteAny || outbound_.empty()) {
    stalledSinceMs_ = 0;
  } else {
    if (stalledSinceMs_ == 0) {
      stalledSinceMs_ = nowMs;
    } else if (nowMs >= stalledSinceMs_ &&
               (nowMs - stalledSinceMs_) >= limits_.stallDisconnectThresholdMs) {
      closeReason = DisconnectReason::StalledPeer;
      closeDetail = "Client outbound write stalled";
      return false;
    }
  }
  return true;
#endif
}

bool WebSocketClientTransport::handleHandshakeResponse(std::uint64_t nowMs,
                                                       DisconnectReason &closeReason,
                                                       std::string &closeDetail) {
  const std::size_t headerEnd = findHeaderEnd(recvBuffer_);
  if (headerEnd == std::string::npos) {
    if (recvBuffer_.size() > kMaxHandshakeHeaderBytes) {
      closeReason = DisconnectReason::ProtocolViolation;
      closeDetail = "WebSocket handshake response exceeds 8 KiB";
      return false;
    }
    return true;
  }

  const std::string_view resp(reinterpret_cast<const char *>(recvBuffer_.data()), headerEnd);
  const std::size_t firstEnd = resp.find("\r\n");
  if (firstEnd == std::string_view::npos ||
      resp.substr(0, firstEnd).find("101") == std::string_view::npos) {
    closeReason = DisconnectReason::ProtocolViolation;
    closeDetail = "WebSocket server rejected upgrade";
    return false;
  }

  std::string gotAccept;
  std::size_t pos = firstEnd + 2u;
  while (pos < headerEnd) {
    const std::size_t end = resp.find("\r\n", pos);
    if (end == std::string_view::npos || end == pos) {
      break;
    }
    const std::string_view line = resp.substr(pos, end - pos);
    const std::size_t colon = line.find(':');
    if (colon != std::string_view::npos) {
      if (toLowerAscii(trimAscii(line.substr(0, colon))) == "sec-websocket-accept") {
        gotAccept = std::string(trimAscii(line.substr(colon + 1u)));
      }
    }
    pos = end + 2u;
  }

  recvBuffer_.erase(recvBuffer_.begin(),
                    recvBuffer_.begin() + static_cast<std::ptrdiff_t>(headerEnd));

  if (gotAccept != expectedAccept_) {
    closeReason = DisconnectReason::ProtocolViolation;
    closeDetail = "Sec-WebSocket-Accept mismatch";
    return false;
  }

  state_ = ClientState::Open;
  lastRecvMs_ = nowMs;
  stats_.activeConnections = 1;

  NetworkEvent ev;
  ev.kind = NetworkEventKind::Connected;
  ev.connectionId = connectionId_;
  pushBoundedEvent(events_, std::move(ev), limits_.maxPendingEvents);

  if (!recvBuffer_.empty()) {
    return parseIncomingFrames(nowMs, closeReason, closeDetail);
  }
  return true;
}

bool WebSocketClientTransport::parseIncomingFrames(std::uint64_t nowMs,
                                                   DisconnectReason &closeReason,
                                                   std::string &closeDetail) {
  for (;;) {
    ParsedWsFrame frame;
    std::string parseError;
    const FrameParseStatus status =
        tryParseWsFrame(recvBuffer_, false, limits_.maxPacketBytes, frame, parseError);
    if (status == FrameParseStatus::NeedMoreData) {
      return true;
    }
    if (status == FrameParseStatus::ProtocolError) {
      closeReason = DisconnectReason::ProtocolViolation;
      closeDetail = std::move(parseError);
      return false;
    }

    recvBuffer_.erase(recvBuffer_.begin(),
                      recvBuffer_.begin() + static_cast<std::ptrdiff_t>(frame.consumedBytes));
    lastRecvMs_ = nowMs;

    if (frame.opcode == kWsOpcodePing) {
      auto pong = encodeWsFrame(kWsOpcodePong, frame.payload, true, nextMaskKey());
      if (!enqueueWireFrame(PacketChannel::ReliableOrdered, std::move(pong))) {
        closeReason = DisconnectReason::StalledPeer;
        closeDetail = "Client send queue full replying to ping";
        return false;
      }
      continue;
    }
    if (frame.opcode == kWsOpcodePong) {
      continue;
    }
    if (frame.opcode == kWsOpcodeClose) {
      closeReason = DisconnectReason::ServerShutdown;
      closeDetail = "Server closed WebSocket connection";
      return false;
    }
    if (frame.opcode == kWsOpcodeBinary) {
      if (expectingContinuation_) {
        closeReason = DisconnectReason::ProtocolViolation;
        closeDetail = "Unexpected binary frame during fragmentation";
        return false;
      }
      if (frame.fin) {
        stats_.bytesReceived += frame.payload.size();
        stats_.packetsReceived += 1;
        NetworkEvent ev;
        ev.kind = NetworkEventKind::PacketReceived;
        ev.connectionId = connectionId_;
        ev.channel = PacketChannel::ReliableOrdered;
        ev.payload = std::move(frame.payload);
        pushBoundedEvent(events_, std::move(ev), limits_.maxPendingEvents);
      } else {
        fragmentBuffer_ = std::move(frame.payload);
        expectingContinuation_ = true;
      }
      continue;
    }
    if (frame.opcode == kWsOpcodeContinuation) {
      if (!expectingContinuation_) {
        closeReason = DisconnectReason::ProtocolViolation;
        closeDetail = "Unexpected continuation frame";
        return false;
      }
      if (fragmentBuffer_.size() + frame.payload.size() > limits_.maxPacketBytes) {
        closeReason = DisconnectReason::ProtocolViolation;
        closeDetail = "Fragmented message exceeds maxPacketBytes";
        return false;
      }
      fragmentBuffer_.insert(fragmentBuffer_.end(), frame.payload.begin(), frame.payload.end());
      if (frame.fin) {
        expectingContinuation_ = false;
        stats_.bytesReceived += fragmentBuffer_.size();
        stats_.packetsReceived += 1;
        NetworkEvent ev;
        ev.kind = NetworkEventKind::PacketReceived;
        ev.connectionId = connectionId_;
        ev.channel = PacketChannel::ReliableOrdered;
        ev.payload = std::move(fragmentBuffer_);
        fragmentBuffer_.clear();
        pushBoundedEvent(events_, std::move(ev), limits_.maxPendingEvents);
      }
      continue;
    }

    closeReason = DisconnectReason::ProtocolViolation;
    closeDetail = "Unsupported server WebSocket opcode";
    return false;
  }
}

void WebSocketClientTransport::closeInternal(DisconnectReason reason, std::string_view detail,
                                             bool emitEvent) {
  const bool wasActive = (state_ != ClientState::Disconnected);
  if (wasActive && state_ == ClientState::Open && fd_.valid() &&
      reason == DisconnectReason::ClientRequested) {
    auto closeFrame = encodeWsFrame(kWsOpcodeClose, {}, true, nextMaskKey());
    (void)enqueueWireFrame(PacketChannel::ReliableOrdered, std::move(closeFrame));
    DisconnectReason ignoredReason = reason;
    std::string ignoredDetail;
    (void)flushOutbound(0, ignoredReason, ignoredDetail);
  }

  fd_.reset(-1);
  state_ = ClientState::Disconnected;
  recvBuffer_.clear();
  fragmentBuffer_.clear();
  expectingContinuation_ = false;
  outbound_.clear();
  outboundBytes_ = 0;
  stats_.activeConnections = 0;

  if (wasActive && emitEvent) {
    NetworkEvent ev;
    ev.kind = NetworkEventKind::Disconnected;
    ev.connectionId = connectionId_;
    ev.disconnectReason = reason;
    ev.detail = std::string(detail);
    pushBoundedEvent(events_, std::move(ev), limits_.maxPendingEvents);
  }
}

void WebSocketClientTransport::poll(std::uint64_t nowMs) {
  lastPollMs_ = std::max(lastPollMs_, nowMs);
#ifdef _WIN32
  (void)nowMs;
#else
  if (!fd_.valid() || state_ == ClientState::Disconnected) {
    return;
  }

  short events = POLLIN;
  if (state_ == ClientState::Connecting || !outbound_.empty()) {
    events = orPollEvents(events, POLLOUT);
  }
  pollfd pfd{fd_.get(), events, 0};
  const int rc = ::poll(&pfd, 1, 0);

  if (state_ == ClientState::Connecting) {
    if (rc > 0 && hasAnyPollEvent(pfd.revents, orPollEvents(POLLOUT, orPollEvents(POLLERR, POLLHUP)))) {
      int soErr = 0;
      socklen_t len = sizeof(soErr);
      if (::getsockopt(fd_.get(), SOL_SOCKET, SO_ERROR, &soErr, &len) < 0 || soErr != 0) {
        lastError_ = std::string("connect() failed: ") + std::strerror(soErr ? soErr : errno);
        closeInternal(DisconnectReason::TransportError, lastError_, true);
        return;
      }
      startHandshake(nowMs);
    }
    return;
  }

  DisconnectReason closeReason = DisconnectReason::TransportError;
  std::string closeDetail;

  if (rc > 0 && hasAnyPollEvent(pfd.revents, orPollEvents(POLLERR, POLLNVAL))) {
    closeInternal(DisconnectReason::TransportError, "Client socket error", true);
    return;
  }

  if (rc > 0 && hasAnyPollEvent(pfd.revents, orPollEvents(POLLIN, POLLHUP))) {
    std::array<std::uint8_t, kReadChunkBytes> tmp{};
    bool peerEof = false;
    for (;;) {
      const ssize_t n = ::recv(fd_.get(), tmp.data(), tmp.size(), 0);
      if (n > 0) {
        if (recvBuffer_.size() + static_cast<std::size_t>(n) > limits_.maxPeerRecvQueueBytes) {
          closeInternal(DisconnectReason::ProtocolViolation, "Client recv buffer exceeded", true);
          return;
        }
        recvBuffer_.insert(recvBuffer_.end(), tmp.begin(), tmp.begin() + n);
        lastRecvMs_ = nowMs;
        continue;
      }
      if (n == 0) {
        peerEof = true;
        break;
      }
      if (errno == EAGAIN || errno == EWOULDBLOCK) {
        break;
      }
      if (errno == EINTR) {
        continue;
      }
      closeInternal(DisconnectReason::TransportError,
                    std::string("client recv() error: ") + std::strerror(errno), true);
      return;
    }

    if (!recvBuffer_.empty()) {
      const bool ok = (state_ == ClientState::Handshake)
                          ? handleHandshakeResponse(nowMs, closeReason, closeDetail)
                          : parseIncomingFrames(nowMs, closeReason, closeDetail);
      if (!ok) {
        closeInternal(closeReason, closeDetail, true);
        return;
      }
    }
    if (peerEof) {
      closeInternal(DisconnectReason::TransportError,
                    "Server closed TCP connection without WebSocket close frame", true);
      return;
    }
  }

  if (!outbound_.empty()) {
    if (!flushOutbound(nowMs, closeReason, closeDetail)) {
      closeInternal(closeReason, closeDetail, true);
    }
  }
#endif
}

std::vector<NetworkEvent> WebSocketClientTransport::drainEvents() {
  std::vector<NetworkEvent> out;
  out.swap(events_);
  return out;
}

bool WebSocketClientTransport::send(ConnectionId connectionId, PacketChannel channel,
                                    std::span<const std::uint8_t> bytes) {
  if (connectionId != connectionId_) {
    return false;
  }
  return sendToServer(channel, bytes);
}

bool WebSocketClientTransport::sendToServer(PacketChannel channel,
                                            std::span<const std::uint8_t> bytes) {
  if (state_ != ClientState::Open || bytes.empty() || bytes.size() > limits_.maxPacketBytes) {
    return false;
  }
  auto frame = encodeWsFrame(kWsOpcodeBinary, bytes, true, nextMaskKey());
  if (!enqueueWireFrame(channel, std::move(frame))) {
    return false;
  }
  stats_.bytesSent += bytes.size();
  stats_.packetsSent += 1;

  DisconnectReason reason = DisconnectReason::TransportError;
  std::string detail;
  if (!flushOutbound(lastPollMs_, reason, detail)) {
    closeInternal(reason, detail, true);
    return false;
  }
  return true;
}

void WebSocketClientTransport::disconnect(ConnectionId connectionId, DisconnectReason reason,
                                          std::string_view detail) {
  if (connectionId == connectionId_) {
    closeInternal(reason, detail, true);
  }
}

bool WebSocketClientTransport::isConnected(ConnectionId connectionId) const {
  return connectionId == connectionId_ && state_ == ClientState::Open;
}

TransportStats WebSocketClientTransport::stats() const { return stats_; }

} // namespace nodetool::game::net
