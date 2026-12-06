#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <optional>
#include <utility>
#include <vector>

namespace nodetool::net::detail {

inline constexpr std::size_t kMaxWsControlPayload = 125U;

enum class OutboundKind : std::uint8_t {
    Text,
    Binary,
    Close,
    Ping,
    Pong,
};

// Value type handed off across threads via WsState::sendQueue (guarded by WsState::mutex),
// then owned exclusively by the WebSocket worker thread once dequeued.
struct OutboundFrame {
    OutboundKind kind = OutboundKind::Text;
    std::vector<std::byte> data;
    std::size_t offset = 0;
    std::size_t countedBytes = 0;
    bool countedFrame = false;
    bool isLocalClose = false;
    bool wireEncoded = false;   // True once RFC 6455 masked into `data`.
    bool sendStarted = false;   // True once curl_easy_send was attempted (TLS requires exact retry buffer).
};

struct DroppedQueueCounts {
    std::size_t bytes = 0;
    std::size_t frames = 0;
};

// Worker-thread only; manages outbound WebSocket frames with a single bounded
// in-flight Pong slot and a single replaceable coalescing pending Pong payload.
class WsOutboundQueue {
public:
    void pushBack(OutboundFrame frame) { m_frames.push_back(std::move(frame)); }

    bool empty() const noexcept { return m_frames.empty(); }
    std::size_t size() const noexcept { return m_frames.size(); }
    OutboundFrame& front() { return m_frames.front(); }
    const OutboundFrame& front() const { return m_frames.front(); }
    bool hasInFlightPong() const noexcept { return m_hasInFlightPong; }
    bool hasPendingPong() const noexcept { return m_pendingPongPayload.has_value(); }

    bool hasWork(bool closingAfterReply) const noexcept {
        return !m_frames.empty() || (!closingAfterReply && !m_hasInFlightPong && m_pendingPongPayload.has_value());
    }

    bool hasQueuedPing() const noexcept {
        return std::ranges::any_of(m_frames, [](const OutboundFrame& f) { return f.kind == OutboundKind::Ping; });
    }

    // Coalesce into the dedicated 1-slot pending Pong payload (RFC 6455 §5.5.3, <= 125 B),
    // completely outside maxSendQueueBytes / maxSendQueueFrames.
    bool enqueuePong(std::vector<std::byte> payload, bool closingAfterReply) {
        if (closingAfterReply) {
            return false;
        }
        if (payload.size() > kMaxWsControlPayload) {
            payload.resize(kMaxWsControlPayload);
        }
        m_pendingPongPayload = std::move(payload);
        return true;
    }

    // Promote a pending coalesced Pong ahead of unstarted frames, never
    // preempting a frame whose send has already started (even at offset == 0
    // after CURLE_AGAIN, because TLS requires retrying the exact same buffer)
    // and never promoting a second Pong while one is already in flight.
    void promotePendingPong(bool closingAfterReply) {
        if (closingAfterReply || m_hasInFlightPong || !m_pendingPongPayload.has_value()) {
            return;
        }
        if (!m_frames.empty() && m_frames.front().sendStarted) {
            return;
        }
        OutboundFrame pong{
            .kind = OutboundKind::Pong,
            .data = std::move(*m_pendingPongPayload),
            .offset = 0,
            .countedBytes = 0,
            .countedFrame = false,
        };
        m_pendingPongPayload.reset();
        m_frames.push_front(std::move(pong));
        m_hasInFlightPong = true;
    }

    void markFrontSendStarted() noexcept {
        if (!m_frames.empty()) {
            m_frames.front().sendStarted = true;
        }
    }

    OutboundFrame popFront() {
        OutboundFrame done = std::move(m_frames.front());
        m_frames.pop_front();
        if (done.kind == OutboundKind::Pong) {
            m_hasInFlightPong = false;
        }
        return done;
    }

    // Enqueues a Close frame behind any frame whose send has already started
    // (sendStarted == true), dropping all unstarted queued frames so we never
    // corrupt an in-progress frame or violate TLS retry buffer stability.
    DroppedQueueCounts beginCloseDrain(bool localCloseSent, std::optional<std::vector<std::byte>> closePayload) {
        m_pendingPongPayload.reset();
        const std::size_t keepCount = (!m_frames.empty() && m_frames.front().sendStarted) ? 1U : 0U;
        DroppedQueueCounts dropped;
        while (m_frames.size() > keepCount) {
            dropped.bytes += m_frames.back().countedBytes;
            if (m_frames.back().countedFrame) {
                ++dropped.frames;
            }
            if (m_frames.back().kind == OutboundKind::Pong) {
                m_hasInFlightPong = false;
            }
            m_frames.pop_back();
        }
        if (!localCloseSent && closePayload.has_value()) {
            const bool inFlightIsClose = (keepCount == 1U && m_frames.front().kind == OutboundKind::Close);
            if (!inFlightIsClose) {
                OutboundFrame closeFrame{
                    .kind = OutboundKind::Close,
                    .data = std::move(*closePayload),
                    .offset = 0,
                    .countedBytes = 0,
                    .countedFrame = false,
                    .isLocalClose = false,
                };
                m_frames.push_back(std::move(closeFrame));
            }
        }
        return dropped;
    }

private:
    std::deque<OutboundFrame> m_frames;
    std::optional<std::vector<std::byte>> m_pendingPongPayload;
    bool m_hasInFlightPong = false;
};

}  // namespace nodetool::net::detail
