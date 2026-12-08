// The platform primitives under crypto.cpp: CommonCrypto on macOS, BCrypt on
// Windows, OpenSSL elsewhere (daemon.md D9). Free functions, thread-safe.
#pragma once

#include <array>
#include <cstdint>
#include <optional>
#include <span>
#include <vector>

namespace nodetool::secrets::detail {

bool pbkdf2Sha256(std::span<const std::uint8_t> password, std::span<const std::uint8_t> salt, std::uint32_t iterations,
                  std::span<std::uint8_t> out);
std::optional<std::array<std::uint8_t, 32>> hmacSha256(std::span<const std::uint8_t> key, std::span<const std::uint8_t> data);
// AES-128-CBC with PKCS7 padding. Nullopt: a platform failure, or bad padding on decrypt.
std::optional<std::vector<std::uint8_t>> aes128Cbc(bool encrypt, std::span<const std::uint8_t, 16> key,
                                                   std::span<const std::uint8_t, 16> iv, std::span<const std::uint8_t> data);
// AES-256 on whole blocks with no chaining and no padding: the block cipher under GCM.
// `in` and `out` have one size, a multiple of 16.
bool aes256EncryptBlocks(std::span<const std::uint8_t, 32> key, std::span<const std::uint8_t> in, std::span<std::uint8_t> out);
bool randomBytes(std::span<std::uint8_t> out);

} // namespace nodetool::secrets::detail
