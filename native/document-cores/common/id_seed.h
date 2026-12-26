#pragma once

#include <array>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>

// Zero-ambient-RNG deterministic SHA-256 ID minting shared across static C++20,
// N-API, and WASM document cores (zero OpenSSL or Qt dependencies).
// Free functions have no mutable state and are safe on any thread.
namespace nodetool::document_cores {

// Thread affinity: single-threaded value type with no shared mutable state.
class Sha256 {
public:
    Sha256() noexcept;

    void update(std::span<const std::uint8_t> bytes) noexcept;
    void update(std::string_view text) noexcept;
    std::array<std::uint8_t, 32> finalize() noexcept;

private:
    void compress(const std::uint8_t block[64]) noexcept;

    std::array<std::uint32_t, 8> state_{};
    std::array<std::uint8_t, 64> buffer_{};
    std::size_t bufferLen_ = 0;
    std::uint64_t totalBits_ = 0;
    bool finalized_ = false;
};

// Raw 32-byte FIPS 180-4 SHA-256 digest of `input`.
std::array<std::uint8_t, 32> sha256Bytes(std::string_view input) noexcept;

// Lowercase 64-character hex SHA-256 digest of `input`.
std::string sha256Hex(std::string_view input);

// Deterministic 32-character lowercase hex resource ID:
//   SHA-256(idSeed || ":" || batchOpIndex || ":" || mintOrdinal)[0..32)
// Matches Resource ID Principles and D2 §2 across static C++20, N-API, and WASM.
std::string mintDeterministicId(
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t mintOrdinal);

} // namespace nodetool::document_cores
