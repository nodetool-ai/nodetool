#include "nodetool/daemon/wire/frame.h"

namespace nodetool::daemon::wire {
namespace {

std::uint32_t readU32(const std::byte* p) noexcept {
    return static_cast<std::uint32_t>(p[0]) | (static_cast<std::uint32_t>(p[1]) << 8U)
        | (static_cast<std::uint32_t>(p[2]) << 16U) | (static_cast<std::uint32_t>(p[3]) << 24U);
}

void writeU32(std::vector<std::byte>& out, std::uint32_t value) {
    for (unsigned shift = 0; shift < 32; shift += 8) out.push_back(static_cast<std::byte>((value >> shift) & 0xFFU));
}

bool knownType(std::uint8_t type) noexcept { return type >= 1 && type <= 8; }

FrameError error(FrameErrc code, std::string message) { return {code, std::move(message)}; }

} // namespace

std::string_view toString(FrameType type) noexcept {
    switch (type) {
    case FrameType::Hello: return "hello";
    case FrameType::Welcome: return "welcome";
    case FrameType::Request: return "request";
    case FrameType::Response: return "response";
    case FrameType::Event: return "event";
    case FrameType::Cancel: return "cancel";
    case FrameType::Goodbye: return "goodbye";
    case FrameType::Retire: return "retire";
    }
    return "unknown";
}

std::string_view toString(FrameErrc code) noexcept {
    switch (code) {
    case FrameErrc::FrameTooShort: return "frame_too_short";
    case FrameErrc::FrameTooLong: return "frame_too_long";
    case FrameErrc::HeaderTooLong: return "header_too_long";
    case FrameErrc::UnknownType: return "unknown_type";
    case FrameErrc::BadFlags: return "bad_flags";
    case FrameErrc::BadReserved: return "bad_reserved";
    case FrameErrc::HeaderNotJson: return "header_not_json";
    case FrameErrc::HeaderNotObject: return "header_not_object";
    case FrameErrc::Truncated: return "truncated";
    }
    return "unknown";
}

Expected<std::vector<std::byte>, FrameError> encodeFrame(const Frame& frame, FrameBounds bounds) {
    if (!knownType(static_cast<std::uint8_t>(frame.type))) return error(FrameErrc::UnknownType, "unknown frame type");
    if (!frame.header.is_object()) return error(FrameErrc::HeaderNotObject, "frame header is not a JSON object");
    std::string header;
    try {
        header = frame.header.dump(-1, ' ', false, nlohmann::json::error_handler_t::strict);
    } catch (const nlohmann::json::exception& e) {
        return error(FrameErrc::HeaderNotJson, e.what());
    }
    if (header.size() > kMaxHeaderBytes) return error(FrameErrc::HeaderTooLong, "frame header is above 1 MiB");
    const std::uint64_t frameLen = std::uint64_t{kFrameFixedBytes} + header.size() + frame.payload.size();
    if (frameLen > bounds.maxFrameLen) return error(FrameErrc::FrameTooLong, "frame is above the frame bound");

    std::vector<std::byte> out;
    out.reserve(kLengthPrefixBytes + static_cast<std::size_t>(frameLen));
    writeU32(out, static_cast<std::uint32_t>(frameLen));
    out.push_back(static_cast<std::byte>(frame.type));
    out.push_back(std::byte{0});
    out.push_back(std::byte{0});
    out.push_back(std::byte{0});
    writeU32(out, static_cast<std::uint32_t>(header.size()));
    const auto* headerBytes = reinterpret_cast<const std::byte*>(header.data());
    out.insert(out.end(), headerBytes, headerBytes + header.size());
    out.insert(out.end(), frame.payload.begin(), frame.payload.end());
    return out;
}

// Steps 1 to 3 of 4.2 that the fixed fields decide. Needs at least 4 buffered bytes.
std::optional<FrameError> FrameDecoder::checkPrefix() const {
    const std::byte* p = m_buffer.data() + m_offset;
    const std::size_t available = m_buffer.size() - m_offset;
    const std::uint32_t frameLen = readU32(p);
    if (frameLen < kFrameFixedBytes) return error(FrameErrc::FrameTooShort, "frameLen is below 8");
    if (frameLen > m_bounds.maxFrameLen) return error(FrameErrc::FrameTooLong, "frameLen is above the frame bound");
    if (available < kLengthPrefixBytes + kFrameFixedBytes) return std::nullopt;
    const std::uint32_t headerLen = readU32(p + 8);
    // Compare in 64 bits, before any subtraction.
    if (std::uint64_t{headerLen} + kFrameFixedBytes > frameLen) {
        return error(FrameErrc::HeaderTooLong, "headerLen is above frameLen - 8");
    }
    if (headerLen > kMaxHeaderBytes) return error(FrameErrc::HeaderTooLong, "headerLen is above 1 MiB");
    if (!knownType(static_cast<std::uint8_t>(p[4]))) return error(FrameErrc::UnknownType, "unknown frame type");
    if (p[5] != std::byte{0}) return error(FrameErrc::BadFlags, "flags are not 0");
    if (p[6] != std::byte{0} || p[7] != std::byte{0}) return error(FrameErrc::BadReserved, "reserved bytes are not 0");
    return std::nullopt;
}

Expected<std::vector<Frame>, FrameError> FrameDecoder::feed(std::span<const std::byte> bytes) {
    if (m_error) return *m_error;
    m_buffer.insert(m_buffer.end(), bytes.begin(), bytes.end());

    std::vector<Frame> frames;
    std::size_t incompleteTotal = 0;
    while (m_buffer.size() - m_offset >= kLengthPrefixBytes) {
        if (auto failure = checkPrefix()) {
            m_error = std::move(failure);
            m_buffer = {};
            m_offset = 0;
            return *m_error;
        }
        const std::size_t available = m_buffer.size() - m_offset;
        if (available < kLengthPrefixBytes + kFrameFixedBytes) break;
        const std::byte* p = m_buffer.data() + m_offset;
        const std::size_t total = kLengthPrefixBytes + readU32(p);
        if (available < total) {
            incompleteTotal = total;
            break;
        }
        const std::uint32_t headerLen = readU32(p + 8);
        const auto* headerBegin = reinterpret_cast<const char*>(p + kLengthPrefixBytes + kFrameFixedBytes);
        auto header = nlohmann::json::parse(headerBegin, headerBegin + headerLen, nullptr, false);
        std::optional<FrameError> failure;
        if (header.is_discarded()) failure = error(FrameErrc::HeaderNotJson, "frame header is not one JSON value");
        else if (!header.is_object()) failure = error(FrameErrc::HeaderNotObject, "frame header is not a JSON object");
        if (failure) {
            m_error = std::move(failure);
            m_buffer = {};
            m_offset = 0;
            return *m_error;
        }
        const std::byte* payloadBegin = p + kLengthPrefixBytes + kFrameFixedBytes + headerLen;
        frames.push_back(Frame{static_cast<FrameType>(p[4]), std::move(header),
                               std::vector<std::byte>(payloadBegin, p + total)});
        m_offset += total;
    }

    if (m_offset == m_buffer.size()) {
        m_buffer.clear();
        m_offset = 0;
    } else if (m_offset > 0) {
        m_buffer.erase(m_buffer.begin(), m_buffer.begin() + static_cast<std::ptrdiff_t>(m_offset));
        m_offset = 0;
    }
    // Steps 1 to 3 passed for the incomplete frame, so its size is bounded. Reserve it once.
    if (incompleteTotal != 0) m_buffer.reserve(incompleteTotal);
    return frames;
}

Expected<void, FrameError> FrameDecoder::finish() {
    if (m_error) return *m_error;
    if (buffered() != 0) {
        m_error = error(FrameErrc::Truncated, "EOF inside a frame");
        m_buffer = {};
        m_offset = 0;
        return *m_error;
    }
    return {};
}

} // namespace nodetool::daemon::wire
