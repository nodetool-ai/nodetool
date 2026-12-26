#include "id_seed.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cstdint>
#include <cstring>

namespace nodetool::document_cores {
namespace {

constexpr std::array<std::uint32_t, 64> kSha256K = {
    0x428a2f98U, 0x71374491U, 0xb5c0fbcfU, 0xe9b5dba5U, 0x3956c25bU, 0x59f111f1U, 0x923f82a4U, 0xab1c5ed5U,
    0xd807aa98U, 0x12835b01U, 0x243185beU, 0x550c7dc3U, 0x72be5d74U, 0x80deb1feU, 0x9bdc06a7U, 0xc19bf174U,
    0xe49b69c1U, 0xefbe4786U, 0x0fc19dc6U, 0x240ca1ccU, 0x2de92c6fU, 0x4a7484aaU, 0x5cb0a9dcU, 0x76f988daU,
    0x983e5152U, 0xa831c66dU, 0xb00327c8U, 0xbf597fc7U, 0xc6e00bf3U, 0xd5a79147U, 0x06ca6351U, 0x14292967U,
    0x27b70a85U, 0x2e1b2138U, 0x4d2c6dfcU, 0x53380d13U, 0x650a7354U, 0x766a0abbU, 0x81c2c92eU, 0x92722c85U,
    0xa2bfe8a1U, 0xa81a664bU, 0xc24b8b70U, 0xc76c51a3U, 0xd192e819U, 0xd6990624U, 0xf40e3585U, 0x106aa070U,
    0x19a4c116U, 0x1e376c08U, 0x2748774cU, 0x34b0bcb5U, 0x391c0cb3U, 0x4ed8aa4aU, 0x5b9cca4fU, 0x682e6ff3U,
    0x748f82eeU, 0x78a5636fU, 0x84c87814U, 0x8cc70208U, 0x90befffaU, 0xa4506cebU, 0xbef9a3f7U, 0xc67178f2U,
};

constexpr std::uint32_t loadBe32(const std::uint8_t* p) noexcept {
    return (static_cast<std::uint32_t>(p[0]) << 24U) |
           (static_cast<std::uint32_t>(p[1]) << 16U) |
           (static_cast<std::uint32_t>(p[2]) << 8U) |
           static_cast<std::uint32_t>(p[3]);
}

constexpr void storeBe32(std::uint8_t* p, std::uint32_t v) noexcept {
    p[0] = static_cast<std::uint8_t>((v >> 24U) & 0xFFU);
    p[1] = static_cast<std::uint8_t>((v >> 16U) & 0xFFU);
    p[2] = static_cast<std::uint8_t>((v >> 8U) & 0xFFU);
    p[3] = static_cast<std::uint8_t>(v & 0xFFU);
}

constexpr void storeBe64(std::uint8_t* p, std::uint64_t v) noexcept {
    for (int i = 7; i >= 0; --i) {
        p[i] = static_cast<std::uint8_t>(v & 0xFFULL);
        v >>= 8U;
    }
}

std::string encodeLowerHex(std::span<const std::uint8_t> bytes) {
    static constexpr std::string_view kHex = "0123456789abcdef";
    std::string out;
    out.reserve(bytes.size() * 2U);
    for (const std::uint8_t b : bytes) {
        out.push_back(kHex.at(b >> 4U));
        out.push_back(kHex.at(b & 0xFU));
    }
    return out;
}

std::string formatDecimalUint64(std::uint64_t value) {
    std::array<char, 24> buf{};
    std::size_t pos = buf.size();
    do {
        --pos;
        buf.at(pos) = static_cast<char>('0' + (value % 10ULL));
        value /= 10ULL;
    } while (value != 0ULL);
    return std::string(buf.data() + pos, buf.size() - pos);
}

} // namespace

Sha256::Sha256() noexcept
    : state_{
          0x6a09e667U, 0xbb67ae85U, 0x3c6ef372U, 0xa54ff53aU,
          0x510e527fU, 0x9b05688cU, 0x1f83d9abU, 0x5be0cd19U,
      } {}

void Sha256::compress(const std::uint8_t block[64]) noexcept {
    std::array<std::uint32_t, 64> w{};
    for (std::size_t i = 0; i < 16U; ++i) {
        w.at(i) = loadBe32(block + (i * 4U));
    }
    for (std::size_t i = 16U; i < 64U; ++i) {
        const std::uint32_t s0 = std::rotr(w.at(i - 15U), 7) ^ std::rotr(w.at(i - 15U), 18) ^ (w.at(i - 15U) >> 3U);
        const std::uint32_t s1 = std::rotr(w.at(i - 2U), 17) ^ std::rotr(w.at(i - 2U), 19) ^ (w.at(i - 2U) >> 10U);
        w.at(i) = w.at(i - 16U) + s0 + w.at(i - 7U) + s1;
    }

    std::uint32_t a = state_[0];
    std::uint32_t b = state_[1];
    std::uint32_t c = state_[2];
    std::uint32_t d = state_[3];
    std::uint32_t e = state_[4];
    std::uint32_t f = state_[5];
    std::uint32_t g = state_[6];
    std::uint32_t h = state_[7];

    for (std::size_t i = 0; i < 64U; ++i) {
        const std::uint32_t s1 = std::rotr(e, 6) ^ std::rotr(e, 11) ^ std::rotr(e, 25);
        const std::uint32_t ch = (e & f) ^ ((~e) & g);
        const std::uint32_t temp1 = h + s1 + ch + kSha256K.at(i) + w.at(i);
        const std::uint32_t s0 = std::rotr(a, 2) ^ std::rotr(a, 13) ^ std::rotr(a, 22);
        const std::uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        const std::uint32_t temp2 = s0 + maj;

        h = g;
        g = f;
        f = e;
        e = d + temp1;
        d = c;
        c = b;
        b = a;
        a = temp1 + temp2;
    }

    state_[0] += a;
    state_[1] += b;
    state_[2] += c;
    state_[3] += d;
    state_[4] += e;
    state_[5] += f;
    state_[6] += g;
    state_[7] += h;
}

void Sha256::update(std::span<const std::uint8_t> bytes) noexcept {
    if (finalized_ || bytes.empty()) {
        return;
    }
    const std::uint8_t* ptr = bytes.data();
    std::size_t remaining = bytes.size();
    totalBits_ += static_cast<std::uint64_t>(remaining) * 8ULL;

    if (bufferLen_ > 0U) {
        const std::size_t take = std::min(64U - bufferLen_, remaining);
        std::memcpy(buffer_.data() + bufferLen_, ptr, take);
        bufferLen_ += take;
        ptr += take;
        remaining -= take;
        if (bufferLen_ == 64U) {
            compress(buffer_.data());
            bufferLen_ = 0U;
        }
    }

    while (remaining >= 64U) {
        compress(ptr);
        ptr += 64U;
        remaining -= 64U;
    }

    if (remaining > 0U) {
        std::memcpy(buffer_.data(), ptr, remaining);
        bufferLen_ = remaining;
    }
}

void Sha256::update(std::string_view text) noexcept {
    if (text.empty()) {
        return;
    }
    update(std::span<const std::uint8_t>(
        reinterpret_cast<const std::uint8_t*>(text.data()),
        text.size()));
}

std::array<std::uint8_t, 32> Sha256::finalize() noexcept {
    if (!finalized_) {
        finalized_ = true;
        buffer_.at(bufferLen_) = 0x80U;
        ++bufferLen_;
        if (bufferLen_ > 56U) {
            std::memset(buffer_.data() + bufferLen_, 0, 64U - bufferLen_);
            compress(buffer_.data());
            bufferLen_ = 0U;
        }
        std::memset(buffer_.data() + bufferLen_, 0, 56U - bufferLen_);
        storeBe64(buffer_.data() + 56U, totalBits_);
        compress(buffer_.data());
    }

    std::array<std::uint8_t, 32> digest{};
    for (std::size_t i = 0; i < 8U; ++i) {
        storeBe32(digest.data() + (i * 4U), state_.at(i));
    }
    return digest;
}

std::array<std::uint8_t, 32> sha256Bytes(std::string_view input) noexcept {
    Sha256 hasher;
    hasher.update(input);
    return hasher.finalize();
}

std::string sha256Hex(std::string_view input) {
    const auto digest = sha256Bytes(input);
    return encodeLowerHex(digest);
}

std::string mintDeterministicId(
    std::string_view idSeed,
    std::uint64_t batchOpIndex,
    std::uint64_t mintOrdinal) {
    Sha256 hasher;
    hasher.update(idSeed);
    hasher.update(":");
    hasher.update(formatDecimalUint64(batchOpIndex));
    hasher.update(":");
    hasher.update(formatDecimalUint64(mintOrdinal));
    const auto digest = hasher.finalize();
    // First 16 digest bytes == first 32 lowercase hex characters.
    return encodeLowerHex(std::span<const std::uint8_t>(digest.data(), 16U));
}

} // namespace nodetool::document_cores
