#include "python_framing.h"

#include <algorithm>
#include <cstring>
#include <limits>
#include <string>

namespace gr::python {

namespace {

constexpr std::size_t kHeaderBytes = 4;
constexpr std::size_t kCompactThreshold = 65536;

std::uint32_t readU32BE(const std::uint8_t* p) noexcept {
  return (static_cast<std::uint32_t>(p[0]) << 24U) |
         (static_cast<std::uint32_t>(p[1]) << 16U) |
         (static_cast<std::uint32_t>(p[2]) << 8U) |
         static_cast<std::uint32_t>(p[3]);
}

void writeU32BE(std::uint8_t* p, std::uint32_t value) noexcept {
  p[0] = static_cast<std::uint8_t>((value >> 24U) & 0xFFU);
  p[1] = static_cast<std::uint8_t>((value >> 16U) & 0xFFU);
  p[2] = static_cast<std::uint8_t>((value >> 8U) & 0xFFU);
  p[3] = static_cast<std::uint8_t>(value & 0xFFU);
}

}  // namespace

FrameSizeError::FrameSizeError(std::uint64_t declaredLength, std::size_t maxFrameSize)
    : std::runtime_error("Incoming Python bridge frame exceeds max size (" +
                         std::to_string(declaredLength) + " > " +
                         std::to_string(maxFrameSize) + ")"),
      length_(declaredLength),
      maxFrameSize_(maxFrameSize) {}

std::vector<std::uint8_t> encodeBridgeFrame(std::span<const std::uint8_t> payload,
                                            std::size_t maxFrameSize) {
  const std::size_t effectiveMax =
      std::min<std::size_t>(maxFrameSize, std::numeric_limits<std::uint32_t>::max());
  if (payload.size() > effectiveMax) {
    throw FrameSizeError(static_cast<std::uint64_t>(payload.size()), maxFrameSize);
  }
  std::vector<std::uint8_t> frame(kHeaderBytes + payload.size());
  writeU32BE(frame.data(), static_cast<std::uint32_t>(payload.size()));
  if (!payload.empty()) {
    std::memcpy(frame.data() + kHeaderBytes, payload.data(), payload.size());
  }
  return frame;
}

FrameDecoder::FrameDecoder(std::size_t maxFrameSize) noexcept : maxFrameSize_(maxFrameSize) {}

void FrameDecoder::push(std::span<const std::uint8_t> chunk,
                        const std::function<void(std::span<const std::uint8_t>)>& onFrame) {
  if (!chunk.empty()) {
    if (head_ == buffer_.size()) {
      buffer_.clear();
      head_ = 0;
    }
    buffer_.insert(buffer_.end(), chunk.begin(), chunk.end());
  }

  while (buffer_.size() - head_ >= kHeaderBytes) {
    const std::uint32_t length = readU32BE(buffer_.data() + head_);
    if (static_cast<std::size_t>(length) > maxFrameSize_) {
      throw FrameSizeError(static_cast<std::uint64_t>(length), maxFrameSize_);
    }
    const std::size_t totalFrameBytes = kHeaderBytes + static_cast<std::size_t>(length);
    if (buffer_.size() - head_ < totalFrameBytes) {
      break;
    }
    const std::size_t payloadOffset = head_ + kHeaderBytes;
    head_ += totalFrameBytes;
    const std::span<const std::uint8_t> payload(buffer_.data() + payloadOffset,
                                                static_cast<std::size_t>(length));
    if (onFrame) {
      onFrame(payload);
    }
  }

  maybeCompact();
}

void FrameDecoder::reset() noexcept {
  buffer_.clear();
  head_ = 0;
}

void FrameDecoder::maybeCompact() {
  if (head_ == 0) return;
  if (head_ >= buffer_.size()) {
    buffer_.clear();
    head_ = 0;
    return;
  }
  if (head_ >= kCompactThreshold && head_ * 2 >= buffer_.size()) {
    const std::size_t remaining = buffer_.size() - head_;
    std::memmove(buffer_.data(), buffer_.data() + head_, remaining);
    buffer_.resize(remaining);
    head_ = 0;
  }
}

}  // namespace gr::python
