#include "nodetool/secrets/crypto.h"

#include "crypto_primitives.h"

#include <algorithm>
#include <chrono>
#include <span>
#include <vector>

namespace nodetool::secrets {
namespace {

using Bytes = std::vector<std::uint8_t>;

constexpr std::uint32_t kIterations = 100000;
constexpr std::uint8_t kFernetVersion = 0x80;
constexpr std::size_t kGcmIv = 12;
constexpr std::size_t kTag = 16;
constexpr std::size_t kBlock = 16;

std::span<const std::uint8_t> bytesOf(std::string_view text) noexcept {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 text as bytes
    return {reinterpret_cast<const std::uint8_t*>(text.data()), text.size()};
}

std::string textOf(std::span<const std::uint8_t> bytes) {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): bytes as UTF-8 text
    return {reinterpret_cast<const char*>(bytes.data()), bytes.size()};
}

std::string base64(std::span<const std::uint8_t> data, bool urlSafe) {
    const std::string_view alphabet = urlSafe ? "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
                                              : "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve((data.size() + 2) / 3 * 4);
    for (std::size_t i = 0; i < data.size(); i += 3) {
        const std::size_t left = data.size() - i;
        const std::uint32_t n = (std::uint32_t{data[i]} << 16U) | (left > 1 ? std::uint32_t{data[i + 1]} << 8U : 0U) |
                                (left > 2 ? std::uint32_t{data[i + 2]} : 0U);
        out.push_back(alphabet[(n >> 18U) & 63U]);
        out.push_back(alphabet[(n >> 12U) & 63U]);
        out.push_back(left > 1 ? alphabet[(n >> 6U) & 63U] : '=');
        out.push_back(left > 2 ? alphabet[n & 63U] : '=');
    }
    return out;
}

// Both alphabets, with or without padding, as Node's Buffer.from(text, "base64")
// reads them. Other characters are skipped.
Bytes fromBase64(std::string_view text) {
    Bytes out;
    out.reserve(text.size() / 4 * 3);
    std::uint32_t buffer = 0;
    unsigned bits = 0;
    for (const char c : text) {
        std::uint32_t value = 0;
        if (c >= 'A' && c <= 'Z') value = static_cast<std::uint32_t>(c - 'A');
        else if (c >= 'a' && c <= 'z') value = static_cast<std::uint32_t>(c - 'a') + 26U;
        else if (c >= '0' && c <= '9') value = static_cast<std::uint32_t>(c - '0') + 52U;
        else if (c == '+' || c == '-') value = 62U;
        else if (c == '/' || c == '_') value = 63U;
        else if (c == '=') break;
        else continue;
        buffer = (buffer << 6U) | value;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push_back(static_cast<std::uint8_t>((buffer >> bits) & 0xFFU));
        }
    }
    return out;
}

// No early exit, so the time does not show where two tags differ.
bool sameBytes(std::span<const std::uint8_t> a, std::span<const std::uint8_t> b) noexcept {
    if (a.size() != b.size()) return false;
    unsigned diff = 0;
    for (std::size_t i = 0; i < a.size(); ++i) diff |= unsigned{a[i]} ^ unsigned{b[i]};
    return diff == 0;
}

// One element of GF(2^128) in the bit order of GCM (NIST SP 800-38D, 6.3).
struct Block128 {
    std::uint64_t hi = 0;
    std::uint64_t lo = 0;
};

Block128 load(std::span<const std::uint8_t> bytes) noexcept {
    Block128 out;
    for (std::size_t i = 0; i < 8 && i < bytes.size(); ++i) out.hi |= std::uint64_t{bytes[i]} << (56U - 8U * i);
    for (std::size_t i = 8; i < kBlock && i < bytes.size(); ++i) out.lo |= std::uint64_t{bytes[i]} << (56U - 8U * (i - 8));
    return out;
}

// X times H, with masks in place of branches on key-dependent bits.
Block128 multiply(Block128 x, Block128 h) noexcept {
    Block128 z;
    Block128 v = h;
    for (unsigned i = 0; i < 128; ++i) {
        const std::uint64_t bit = i < 64 ? (x.hi >> (63U - i)) & 1U : (x.lo >> (127U - i)) & 1U;
        const std::uint64_t take = 0U - bit;
        z.hi ^= v.hi & take;
        z.lo ^= v.lo & take;
        const std::uint64_t reduce = 0U - (v.lo & 1U);
        v.lo = (v.lo >> 1U) | (v.hi << 63U);
        v.hi = (v.hi >> 1U) ^ (reduce & 0xE100000000000000ULL);
    }
    return z;
}

// GHASH over a ciphertext with no additional data.
std::array<std::uint8_t, kBlock> ghash(Block128 h, std::span<const std::uint8_t> ciphertext) noexcept {
    Block128 y;
    for (std::size_t offset = 0; offset < ciphertext.size(); offset += kBlock) {
        const Block128 block = load(ciphertext.subspan(offset, std::min(kBlock, ciphertext.size() - offset)));
        y.hi ^= block.hi;
        y.lo ^= block.lo;
        y = multiply(y, h);
    }
    // The length block: 64 bits for the additional data, 64 bits for the ciphertext.
    y.lo ^= static_cast<std::uint64_t>(ciphertext.size()) * 8U;
    y = multiply(y, h);
    std::array<std::uint8_t, kBlock> out{};
    for (std::size_t i = 0; i < 8; ++i) {
        out[i] = static_cast<std::uint8_t>(y.hi >> (56U - 8U * i));
        out[i + 8] = static_cast<std::uint8_t>(y.lo >> (56U - 8U * i));
    }
    return out;
}

} // namespace

std::optional<DerivedKey> deriveKey(std::string_view masterKey, std::string_view userId) {
    DerivedKey key{};
    if (!detail::pbkdf2Sha256(bytesOf(masterKey), bytesOf(userId), kIterations, key)) return std::nullopt;
    return key;
}

std::optional<std::string> encryptFernet(const DerivedKey& key, std::string_view plaintext) {
    const std::span<const std::uint8_t, 32> whole(key);
    std::array<std::uint8_t, kBlock> iv{};
    if (!detail::randomBytes(iv)) return std::nullopt;
    const auto ciphertext = detail::aes128Cbc(true, whole.subspan<16, 16>(), iv, bytesOf(plaintext));
    if (!ciphertext) return std::nullopt;
    const auto seconds = static_cast<std::uint64_t>(
        std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count());
    Bytes token;
    token.reserve(1 + 8 + kBlock + ciphertext->size() + 32);
    token.push_back(kFernetVersion);
    for (unsigned i = 0; i < 8; ++i) token.push_back(static_cast<std::uint8_t>(seconds >> (56U - 8U * i)));
    token.insert(token.end(), iv.begin(), iv.end());
    token.insert(token.end(), ciphertext->begin(), ciphertext->end());
    const auto mac = detail::hmacSha256(whole.subspan<0, 16>(), token);
    if (!mac) return std::nullopt;
    token.insert(token.end(), mac->begin(), mac->end());
    return base64(token, true);
}

std::optional<std::string> decryptFernet(const DerivedKey& key, std::string_view token) {
    const std::span<const std::uint8_t, 32> whole(key);
    const Bytes raw = fromBase64(token);
    if (raw.size() < 1 + 8 + kBlock + 32 || raw[0] != kFernetVersion) return std::nullopt;
    const std::span<const std::uint8_t> all(raw);
    const auto body = all.first(raw.size() - 32);
    const auto mac = detail::hmacSha256(whole.subspan<0, 16>(), body);
    if (!mac || !sameBytes(*mac, all.last(32))) return std::nullopt;
    const auto ciphertext = body.subspan(1 + 8 + kBlock);
    if (ciphertext.empty() || ciphertext.size() % kBlock != 0) return std::nullopt;
    const auto plaintext = detail::aes128Cbc(false, whole.subspan<16, 16>(), body.subspan(9).first<kBlock>(), ciphertext);
    if (!plaintext) return std::nullopt;
    return textOf(*plaintext);
}

std::optional<std::string> decryptAesGcm(const DerivedKey& key, std::string_view stored) {
    const Bytes raw = fromBase64(stored);
    if (raw.size() < kGcmIv + kTag) return std::nullopt;
    const std::span<const std::uint8_t> all(raw);
    const auto iv = all.first(kGcmIv);
    const auto ciphertext = all.subspan(kGcmIv, raw.size() - kGcmIv - kTag);
    const auto tag = all.last(kTag);

    // The counter blocks: zero for H, J0 for the tag, then one for each block of text.
    const std::size_t textBlocks = (ciphertext.size() + kBlock - 1) / kBlock;
    Bytes counters((2 + textBlocks) * kBlock, 0);
    for (std::size_t i = 0; i <= textBlocks; ++i) {
        const auto block = std::span(counters).subspan((i + 1) * kBlock, kBlock);
        std::copy(iv.begin(), iv.end(), block.begin());
        const auto count = static_cast<std::uint32_t>(i + 1);
        for (unsigned b = 0; b < 4; ++b) block[kGcmIv + b] = static_cast<std::uint8_t>(count >> (24U - 8U * b));
    }
    Bytes stream(counters.size());
    if (!detail::aes256EncryptBlocks(key, counters, stream)) return std::nullopt;
    const std::span<const std::uint8_t> keyStream(stream);

    auto expected = ghash(load(keyStream.first(kBlock)), ciphertext);
    for (std::size_t i = 0; i < kBlock; ++i) expected[i] = static_cast<std::uint8_t>(expected[i] ^ keyStream[kBlock + i]);
    if (!sameBytes(expected, tag)) return std::nullopt;

    std::string plaintext(ciphertext.size(), '\0');
    for (std::size_t i = 0; i < ciphertext.size(); ++i) {
        plaintext[i] = static_cast<char>(ciphertext[i] ^ keyStream[2 * kBlock + i]);
    }
    return plaintext;
}

std::optional<std::string> decryptStored(const DerivedKey& key, std::string_view stored) {
    if (auto value = decryptAesGcm(key, stored)) return value;
    return decryptFernet(key, stored);
}

std::optional<std::string> generateMasterKey() {
    std::array<std::uint8_t, 32> raw{};
    if (!detail::randomBytes(raw)) return std::nullopt;
    return base64(raw, false);
}

} // namespace nodetool::secrets
