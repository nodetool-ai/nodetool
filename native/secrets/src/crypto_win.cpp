#include "crypto_primitives.h"

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <bcrypt.h>

#include <algorithm>

namespace nodetool::secrets::detail {
namespace {

// Owns one BCrypt algorithm provider.
struct Algorithm {
    BCRYPT_ALG_HANDLE handle = nullptr;
    Algorithm(LPCWSTR id, ULONG flags) {
        if (!BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(&handle, id, nullptr, flags))) handle = nullptr;
    }
    ~Algorithm() {
        if (handle != nullptr) (void)BCryptCloseAlgorithmProvider(handle, 0);
    }
    Algorithm(const Algorithm&) = delete;
    Algorithm& operator=(const Algorithm&) = delete;
};

// Owns one BCrypt key.
struct Key {
    BCRYPT_KEY_HANDLE handle = nullptr;
    ~Key() {
        if (handle != nullptr) (void)BCryptDestroyKey(handle);
    }
    Key() = default;
    Key(const Key&) = delete;
    Key& operator=(const Key&) = delete;
};

PUCHAR mutableBytes(const std::uint8_t* data) {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-const-cast): BCrypt takes inputs as PUCHAR and does not write them
    return const_cast<PUCHAR>(data);
}

// One AES run with the chaining mode `mode`. `padding` is PKCS7.
std::optional<std::vector<std::uint8_t>> aes(LPCWSTR mode, bool encrypt, bool padding, std::span<const std::uint8_t> key,
                                             const std::uint8_t* iv, std::span<const std::uint8_t> data) {
    const Algorithm algorithm(BCRYPT_AES_ALGORITHM, 0);
    if (algorithm.handle == nullptr) return std::nullopt;
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the property value is a wide string
    if (!BCRYPT_SUCCESS(BCryptSetProperty(algorithm.handle, BCRYPT_CHAINING_MODE, reinterpret_cast<PUCHAR>(const_cast<LPWSTR>(mode)),
                                          static_cast<ULONG>((wcslen(mode) + 1) * sizeof(wchar_t)), 0))) {
        return std::nullopt;
    }
    Key handle;
    if (!BCRYPT_SUCCESS(BCryptGenerateSymmetricKey(algorithm.handle, &handle.handle, nullptr, 0, mutableBytes(key.data()),
                                                   static_cast<ULONG>(key.size()), 0))) {
        return std::nullopt;
    }
    // BCrypt writes the chaining state back to the IV buffer.
    std::array<std::uint8_t, 16> chain{};
    if (iv != nullptr) std::copy_n(iv, chain.size(), chain.begin());
    std::vector<std::uint8_t> out(data.size() + 16);
    ULONG moved = 0;
    const ULONG flags = padding ? BCRYPT_BLOCK_PADDING : 0;
    const NTSTATUS status =
        encrypt ? BCryptEncrypt(handle.handle, mutableBytes(data.data()), static_cast<ULONG>(data.size()), nullptr,
                                iv != nullptr ? chain.data() : nullptr, iv != nullptr ? static_cast<ULONG>(chain.size()) : 0,
                                out.data(), static_cast<ULONG>(out.size()), &moved, flags)
                : BCryptDecrypt(handle.handle, mutableBytes(data.data()), static_cast<ULONG>(data.size()), nullptr,
                                iv != nullptr ? chain.data() : nullptr, iv != nullptr ? static_cast<ULONG>(chain.size()) : 0,
                                out.data(), static_cast<ULONG>(out.size()), &moved, flags);
    if (!BCRYPT_SUCCESS(status)) return std::nullopt;
    out.resize(moved);
    return out;
}

} // namespace

bool pbkdf2Sha256(std::span<const std::uint8_t> password, std::span<const std::uint8_t> salt, std::uint32_t iterations,
                  std::span<std::uint8_t> out) {
    const Algorithm algorithm(BCRYPT_SHA256_ALGORITHM, BCRYPT_ALG_HANDLE_HMAC_FLAG);
    if (algorithm.handle == nullptr) return false;
    return BCRYPT_SUCCESS(BCryptDeriveKeyPBKDF2(algorithm.handle, mutableBytes(password.data()), static_cast<ULONG>(password.size()),
                                                mutableBytes(salt.data()), static_cast<ULONG>(salt.size()), iterations, out.data(),
                                                static_cast<ULONG>(out.size()), 0));
}

std::optional<std::array<std::uint8_t, 32>> hmacSha256(std::span<const std::uint8_t> key, std::span<const std::uint8_t> data) {
    const Algorithm algorithm(BCRYPT_SHA256_ALGORITHM, BCRYPT_ALG_HANDLE_HMAC_FLAG);
    if (algorithm.handle == nullptr) return std::nullopt;
    std::array<std::uint8_t, 32> out{};
    if (!BCRYPT_SUCCESS(BCryptHash(algorithm.handle, mutableBytes(key.data()), static_cast<ULONG>(key.size()),
                                   mutableBytes(data.data()), static_cast<ULONG>(data.size()), out.data(),
                                   static_cast<ULONG>(out.size())))) {
        return std::nullopt;
    }
    return out;
}

std::optional<std::vector<std::uint8_t>> aes128Cbc(bool encrypt, std::span<const std::uint8_t, 16> key,
                                                   std::span<const std::uint8_t, 16> iv, std::span<const std::uint8_t> data) {
    return aes(BCRYPT_CHAIN_MODE_CBC, encrypt, true, key, iv.data(), data);
}

bool aes256EncryptBlocks(std::span<const std::uint8_t, 32> key, std::span<const std::uint8_t> in, std::span<std::uint8_t> out) {
    if (in.size() != out.size() || in.size() % 16 != 0) return false;
    const auto blocks = aes(BCRYPT_CHAIN_MODE_ECB, true, false, key, nullptr, in);
    if (!blocks || blocks->size() != out.size()) return false;
    std::copy(blocks->begin(), blocks->end(), out.begin());
    return true;
}

bool randomBytes(std::span<std::uint8_t> out) {
    return BCRYPT_SUCCESS(BCryptGenRandom(nullptr, out.data(), static_cast<ULONG>(out.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG));
}

} // namespace nodetool::secrets::detail
