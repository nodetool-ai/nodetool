#pragma once

#include "nodetool/daemon/wire/expected.h"

#include <nlohmann/json.hpp>

#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

// Frame layout of daemon.md 4.2 (D3):
//   u32 LE frameLen | u8 type | u8 flags | u16 reserved | u32 LE headerLen | header JSON | payload
// frameLen counts the bytes after itself.
namespace nodetool::daemon::wire {

enum class FrameType : std::uint8_t {
    Hello = 1, Welcome = 2, Request = 3, Response = 4, Event = 5, Cancel = 6, Goodbye = 7, Retire = 8
};
std::string_view toString(FrameType type) noexcept;

inline constexpr std::size_t kLengthPrefixBytes = 4;
// Bytes after frameLen that every frame carries: type, flags, reserved, headerLen.
inline constexpr std::uint32_t kFrameFixedBytes = 8;
inline constexpr std::uint32_t kMaxFrameLenBeforeWelcome = 64U * 1024U;
inline constexpr std::uint32_t kMaxHeaderBytes = 1024U * 1024U;
inline constexpr std::uint64_t kDefaultMaxPayloadBytes = 64ULL * 1024U * 1024U;
// The largest maxPayloadBytes whose frame bound still fits a u32 frameLen.
inline constexpr std::uint64_t kMaxPayloadBytesLimit = 0xFFFFFFFFULL - kFrameFixedBytes - kMaxHeaderBytes;

// Immutable. The hard frameLen bound of one connection direction.
struct FrameBounds {
    std::uint32_t maxFrameLen = kMaxFrameLenBeforeWelcome;

    static constexpr FrameBounds beforeWelcome() noexcept { return {kMaxFrameLenBeforeWelcome}; }
    // 8 + 1 MiB + maxPayloadBytes. A value above kMaxPayloadBytesLimit clamps to the u32 range.
    static constexpr FrameBounds afterWelcome(std::uint64_t maxPayloadBytes = kDefaultMaxPayloadBytes) noexcept {
        const std::uint64_t payload = maxPayloadBytes < kMaxPayloadBytesLimit ? maxPayloadBytes : kMaxPayloadBytesLimit;
        return {static_cast<std::uint32_t>(kFrameFixedBytes + kMaxHeaderBytes + payload)};
    }
};

// Immutable value, safe to hand to another thread.
struct Frame {
    FrameType type = FrameType::Request;
    nlohmann::json header = nlohmann::json::object();
    std::vector<std::byte> payload;
};

// Every failure is a transport violation (4.2): goodbye {code: "protocol"} and close.
enum class FrameErrc : std::uint8_t {
    FrameTooShort,   // frameLen below 8
    FrameTooLong,    // frameLen above the bound
    HeaderTooLong,   // headerLen above frameLen - 8 or above 1 MiB
    UnknownType,
    BadFlags,
    BadReserved,
    HeaderNotJson,   // not UTF-8 JSON, or not exactly one JSON value
    HeaderNotObject,
    Truncated,       // EOF inside a frame
};
std::string_view toString(FrameErrc code) noexcept;

// Immutable value.
struct FrameError {
    FrameErrc code = FrameErrc::Truncated;
    std::string message;
};

// Serializes one frame. Refuses a header that is not an object, a header above
// 1 MiB, and a frame above bounds.maxFrameLen, with the codes the decoder uses.
Expected<std::vector<std::byte>, FrameError> encodeFrame(const Frame& frame, FrameBounds bounds);
// Serializes one frame from a non-owning payload span without copying the payload first.
Expected<std::vector<std::byte>, FrameError> encodeFrame(FrameType type, const nlohmann::json& header,
                                                         std::span<const std::byte> payload, FrameBounds bounds);

// Incremental decoder of one byte stream. Not thread-safe: one owning thread,
// normally the connection's IO thread.
//
// feed() takes any number of bytes and returns every frame they complete.
// It checks a frame in the order of 4.2 and buffers no frame body before
// steps 1 and 2 pass. The first error is final: later calls return it again.
class FrameDecoder {
public:
    explicit FrameDecoder(FrameBounds bounds = FrameBounds::beforeWelcome()) noexcept : m_bounds(bounds) {}

    // Applies to the frame whose length prefix is not complete yet and to later frames.
    void setBounds(FrameBounds bounds) noexcept { m_bounds = bounds; }
    FrameBounds bounds() const noexcept { return m_bounds; }

    Expected<std::vector<Frame>, FrameError> feed(std::span<const std::byte> bytes);
    // The peer closed the stream. Fails with Truncated when a partial frame is buffered.
    Expected<void, FrameError> finish();

    // Bytes of the incomplete frame held now.
    std::size_t buffered() const noexcept { return m_buffer.size() - m_offset; }
    // Payload bytes of the incomplete frame held now (excluding prefix and header).
    std::size_t bufferedPayloadBytes() const noexcept;
    // Current backing allocation capacity of the incomplete frame buffer.
    std::size_t bufferCapacity() const noexcept { return m_buffer.capacity(); }
    bool failed() const noexcept { return m_error.has_value(); }

private:
    std::optional<FrameError> checkPrefix() const;
    FrameBounds m_bounds;
    std::vector<std::byte> m_buffer;
    std::size_t m_offset = 0;
    std::optional<FrameError> m_error;
};

} // namespace nodetool::daemon::wire
