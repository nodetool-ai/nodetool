// The value formats of the `nodetool_secrets` table, as packages/security-core
// writes and reads them (daemon.md D9). Free functions, thread-safe: none
// keeps state.
#pragma once

#include <array>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

namespace nodetool::secrets {

// PBKDF2-SHA256 over the UTF-8 bytes of the master key string, salt `userId`,
// 100000 iterations, 32 bytes. Fernet signs with the first 16 bytes and
// encrypts with the last 16. AES-256-GCM uses all 32.
using DerivedKey = std::array<std::uint8_t, 32>;
// Nullopt when the platform library fails.
std::optional<DerivedKey> deriveKey(std::string_view masterKey, std::string_view userId);

// The write format: a Fernet token as URL-safe base64 with padding. Version
// 0x80, 8-byte big-endian Unix time, 16-byte IV, AES-128-CBC with PKCS7,
// HMAC-SHA256. Nullopt when the platform library fails.
std::optional<std::string> encryptFernet(const DerivedKey& key, std::string_view plaintext);
// Nullopt: not a token of this key. The time is not checked, as in Node.
std::optional<std::string> decryptFernet(const DerivedKey& key, std::string_view token);
// base64 of IV (12 bytes), ciphertext, tag (16 bytes). Nullopt: not a value of this key.
std::optional<std::string> decryptAesGcm(const DerivedKey& key, std::string_view stored);
// The read order of Secret.getDecryptedValue: AES-256-GCM first, then Fernet.
std::optional<std::string> decryptStored(const DerivedKey& key, std::string_view stored);

// 32 random bytes as base64, the form of generateMasterKey. Nullopt when the
// system has no random source.
std::optional<std::string> generateMasterKey();

} // namespace nodetool::secrets
