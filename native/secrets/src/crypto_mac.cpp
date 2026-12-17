#include "crypto_primitives.h"

#include <CommonCrypto/CommonCryptor.h>
#include <CommonCrypto/CommonHMAC.h>
#include <CommonCrypto/CommonKeyDerivation.h>
#include <CommonCrypto/CommonRandom.h>

namespace nodetool::secrets::detail {

bool pbkdf2Sha256(std::span<const std::uint8_t> password, std::span<const std::uint8_t> salt, std::uint32_t iterations,
                  std::span<std::uint8_t> out) {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): CommonCrypto takes the password as char
    return CCKeyDerivationPBKDF(kCCPBKDF2, reinterpret_cast<const char*>(password.data()), password.size(), salt.data(),
                                salt.size(), kCCPRFHmacAlgSHA256, iterations, out.data(), out.size()) == kCCSuccess;
}

std::optional<std::array<std::uint8_t, 32>> hmacSha256(std::span<const std::uint8_t> key, std::span<const std::uint8_t> data) {
    std::array<std::uint8_t, 32> out{};
    CCHmac(kCCHmacAlgSHA256, key.data(), key.size(), data.data(), data.size(), out.data());
    return out;
}

std::optional<std::vector<std::uint8_t>> aes128Cbc(bool encrypt, std::span<const std::uint8_t, 16> key,
                                                   std::span<const std::uint8_t, 16> iv, std::span<const std::uint8_t> data) {
    std::vector<std::uint8_t> out(data.size() + kCCBlockSizeAES128);
    std::size_t moved = 0;
    const CCCryptorStatus status = CCCrypt(encrypt ? kCCEncrypt : kCCDecrypt, kCCAlgorithmAES, kCCOptionPKCS7Padding, key.data(),
                                           key.size(), iv.data(), data.data(), data.size(), out.data(), out.size(), &moved);
    if (status != kCCSuccess) return std::nullopt;
    out.resize(moved);
    return out;
}

bool aes256EncryptBlocks(std::span<const std::uint8_t, 32> key, std::span<const std::uint8_t> in, std::span<std::uint8_t> out) {
    if (in.size() != out.size() || in.size() % kCCBlockSizeAES128 != 0) return false;
    std::size_t moved = 0;
    return CCCrypt(kCCEncrypt, kCCAlgorithmAES, kCCOptionECBMode, key.data(), key.size(), nullptr, in.data(), in.size(),
                   out.data(), out.size(), &moved) == kCCSuccess && moved == in.size();
}

bool randomBytes(std::span<std::uint8_t> out) { return CCRandomGenerateBytes(out.data(), out.size()) == kCCSuccess; }

} // namespace nodetool::secrets::detail
