#pragma once

// EXT_meshopt_compression decoder (pure C++20, stateless, thread-safe).
// Ported from meshoptimizer's MIT-licensed reference specification with strict bounds validation.

#include <cstddef>
#include <cstdint>
#include <span>
#include <string>

namespace nt::render3d::meshopt {

// Decode a meshopt-compressed vertex attribute buffer (mode "ATTRIBUTES").
// Requires size in [4, 256], multiple of 4, and dst.size() >= count * size.
bool decodeVertexBuffer(std::span<std::uint8_t> dst,
                        std::size_t count,
                        std::size_t size,
                        std::span<const std::uint8_t> src,
                        std::string* error = nullptr);

// Decode a meshopt-compressed triangle index buffer (mode "TRIANGLES").
// Requires count % 3 == 0, size == 2 or 4, and dst.size() >= count * size.
bool decodeIndexBuffer(std::span<std::uint8_t> dst,
                       std::size_t count,
                       std::size_t size,
                       std::span<const std::uint8_t> src,
                       std::string* error = nullptr);

// Decode a meshopt-compressed generic index sequence (mode "INDICES").
// Requires size == 2 or 4, and dst.size() >= count * size.
bool decodeIndexSequence(std::span<std::uint8_t> dst,
                         std::size_t count,
                         std::size_t size,
                         std::span<const std::uint8_t> src,
                         std::string* error = nullptr);

// In-place post-decode filter "OCTAHEDRAL" (stride 4 or 8 bytes).
bool applyFilterOct(std::span<std::uint8_t> data,
                    std::size_t count,
                    std::size_t stride,
                    std::string* error = nullptr);

// In-place post-decode filter "QUATERNION" (stride 8 bytes).
bool applyFilterQuat(std::span<std::uint8_t> data,
                     std::size_t count,
                     std::size_t stride,
                     std::string* error = nullptr);

// In-place post-decode filter "EXPONENTIAL" (stride positive multiple of 4 bytes).
bool applyFilterExp(std::span<std::uint8_t> data,
                    std::size_t count,
                    std::size_t stride,
                    std::string* error = nullptr);

// In-place post-decode filter "COLOR" (stride 4 or 8 bytes).
bool applyFilterColor(std::span<std::uint8_t> data,
                      std::size_t count,
                      std::size_t stride,
                      std::string* error = nullptr);

}  // namespace nt::render3d::meshopt
