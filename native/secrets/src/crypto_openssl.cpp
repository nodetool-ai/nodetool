#include "crypto_primitives.h"

#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/rand.h>

#include <memory>

namespace nodetool::secrets::detail {
namespace {

struct CtxFree {
    void operator()(EVP_CIPHER_CTX* ctx) const noexcept { EVP_CIPHER_CTX_free(ctx); }
};

// One EVP cipher run. `padding` is PKCS7.
std::optional<std::vector<std::uint8_t>> run(const EVP_CIPHER* cipher, bool encrypt, bool padding, const std::uint8_t* key,
                                             const std::uint8_t* iv, std::span<const std::uint8_t> data) {
    const std::unique_ptr<EVP_CIPHER_CTX, CtxFree> ctx(EVP_CIPHER_CTX_new());
    if (!ctx || EVP_CipherInit_ex(ctx.get(), cipher, nullptr, key, iv, encrypt ? 1 : 0) != 1) return std::nullopt;
    (void)EVP_CIPHER_CTX_set_padding(ctx.get(), padding ? 1 : 0);
    std::vector<std::uint8_t> out(data.size() + 16);
    int first = 0;
    int last = 0;
    if (EVP_CipherUpdate(ctx.get(), out.data(), &first, data.data(), static_cast<int>(data.size())) != 1) return std::nullopt;
    if (EVP_CipherFinal_ex(ctx.get(), out.data() + first, &last) != 1) return std::nullopt;
    out.resize(static_cast<std::size_t>(first) + static_cast<std::size_t>(last));
    return out;
}

} // namespace

bool pbkdf2Sha256(std::span<const std::uint8_t> password, std::span<const std::uint8_t> salt, std::uint32_t iterations,
                  std::span<std::uint8_t> out) {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): OpenSSL takes the password as char
    return PKCS5_PBKDF2_HMAC(reinterpret_cast<const char*>(password.data()), static_cast<int>(password.size()), salt.data(),
                             static_cast<int>(salt.size()), static_cast<int>(iterations), EVP_sha256(),
                             static_cast<int>(out.size()), out.data()) == 1;
}

std::optional<std::array<std::uint8_t, 32>> hmacSha256(std::span<const std::uint8_t> key, std::span<const std::uint8_t> data) {
    std::array<std::uint8_t, 32> out{};
    unsigned int size = 0;
    if (HMAC(EVP_sha256(), key.data(), static_cast<int>(key.size()), data.data(), data.size(), out.data(), &size) == nullptr ||
        size != out.size()) {
        return std::nullopt;
    }
    return out;
}

std::optional<std::vector<std::uint8_t>> aes128Cbc(bool encrypt, std::span<const std::uint8_t, 16> key,
                                                   std::span<const std::uint8_t, 16> iv, std::span<const std::uint8_t> data) {
    return run(EVP_aes_128_cbc(), encrypt, true, key.data(), iv.data(), data);
}

bool aes256EncryptBlocks(std::span<const std::uint8_t, 32> key, std::span<const std::uint8_t> in, std::span<std::uint8_t> out) {
    if (in.size() != out.size() || in.size() % 16 != 0) return false;
    const auto blocks = run(EVP_aes_256_ecb(), true, false, key.data(), nullptr, in);
    if (!blocks || blocks->size() != out.size()) return false;
    std::copy(blocks->begin(), blocks->end(), out.begin());
    return true;
}

bool randomBytes(std::span<std::uint8_t> out) { return RAND_bytes(out.data(), static_cast<int>(out.size())) == 1; }

} // namespace nodetool::secrets::detail
