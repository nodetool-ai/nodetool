#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <span>
#include <stdexcept>
#include <vector>

namespace gr::python {

// Default frame-size ceiling, mirrored by NODETOOL_BRIDGE_MAX_FRAME_SIZE (256 MiB).
inline constexpr std::size_t kDefaultMaxBridgeFrameSize = std::size_t{256} << 20U;

// Thrown when an incoming or outgoing frame declares a length larger than the
// configured ceiling (typically a protocol desync caused by stray stdout writes).
class FrameSizeError final : public std::runtime_error {
public:
  FrameSizeError(std::uint64_t declaredLength, std::size_t maxFrameSize);

  std::uint64_t length() const noexcept { return length_; }
  std::size_t maxFrameSize() const noexcept { return maxFrameSize_; }

private:
  std::uint64_t length_;
  std::size_t maxFrameSize_;
};

// Encodes one MsgPack payload into `[4-byte big-endian length][payload]`.
// Throws FrameSizeError if `payload.size()` exceeds `maxFrameSize` or UINT32_MAX.
[[nodiscard]] std::vector<std::uint8_t> encodeBridgeFrame(
    std::span<const std::uint8_t> payload,
    std::size_t maxFrameSize = kDefaultMaxBridgeFrameSize);

// Incremental decoder for the stdio transport's length-prefixed frame stream.
//
// Thread affinity: single-threaded (owned by the transport's stdout reader
// thread). Call reset() whenever the underlying stream is replaced.
class FrameDecoder {
public:
  explicit FrameDecoder(std::size_t maxFrameSize = kDefaultMaxBridgeFrameSize) noexcept;

  // Appends `chunk` and delivers every complete payload to `onFrame` in arrival
  // order. If a later frame in the same chunk declares an oversize length, all
  // preceding complete frames have already been delivered to `onFrame` before
  // FrameSizeError is thrown.
  void push(std::span<const std::uint8_t> chunk,
            const std::function<void(std::span<const std::uint8_t>)>& onFrame);

  // Drops all buffered bytes.
  void reset() noexcept;

  std::size_t bufferedBytes() const noexcept { return buffer_.size() - head_; }
  std::size_t maxFrameSize() const noexcept { return maxFrameSize_; }

private:
  void maybeCompact();

  std::vector<std::uint8_t> buffer_;
  std::size_t head_ = 0;
  std::size_t maxFrameSize_;
};

}  // namespace gr::python
