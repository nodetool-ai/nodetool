#include "save_json.h"
#include "ryu_d2s_tables.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstdint>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::document_cores::savejson {
namespace {

using Json = nlohmann::json;

constexpr double kMaxSafeInteger = 9007199254740991.0;

struct Uint128 {
    std::uint64_t lo = 0;
    std::uint64_t hi = 0;
};

// Portable 64x64 -> 128-bit unsigned multiplication (no compiler extensions required).
constexpr Uint128 umul128(std::uint64_t a, std::uint64_t b) noexcept {
    const std::uint64_t aLo = a & 0xFFFFFFFFULL;
    const std::uint64_t aHi = a >> 32U;
    const std::uint64_t bLo = b & 0xFFFFFFFFULL;
    const std::uint64_t bHi = b >> 32U;

    const std::uint64_t p00 = aLo * bLo;
    const std::uint64_t p01 = aLo * bHi;
    const std::uint64_t p10 = aHi * bLo;
    const std::uint64_t p11 = aHi * bHi;

    const std::uint64_t mid1 = (p00 >> 32U) + (p01 & 0xFFFFFFFFULL) + (p10 & 0xFFFFFFFFULL);
    const std::uint64_t lo = (p00 & 0xFFFFFFFFULL) | (mid1 << 32U);
    const std::uint64_t hi = p11 + (p01 >> 32U) + (p10 >> 32U) + (mid1 >> 32U);
    return {lo, hi};
}

constexpr std::uint64_t shiftRight128(std::uint64_t lo, std::uint64_t hi, std::uint32_t dist) noexcept {
    // Caller guarantees 0 < dist < 64.
    return (hi << (64U - dist)) | (lo >> dist);
}

// Computes floor((m * mul) / 2^j) where mul is a 128-bit integer and j > 64.
constexpr std::uint64_t mulShift64(std::uint64_t m, const std::array<std::uint64_t, 2>& mul, std::int32_t j) noexcept {
    const Uint128 b0 = umul128(m, mul[0]);
    const Uint128 b2 = umul128(m, mul[1]);

    const std::uint64_t sumLo = b0.hi + b2.lo;
    const std::uint64_t carry = sumLo < b0.hi ? 1ULL : 0ULL;
    const std::uint64_t sumHi = b2.hi + carry;

    const auto shift = static_cast<std::uint32_t>(j - 64);
    if (shift == 0U) {
        return sumLo;
    }
    if (shift >= 64U) {
        return sumHi >> (shift - 64U);
    }
    return shiftRight128(sumLo, sumHi, shift);
}

constexpr std::uint32_t pow5Factor(std::uint64_t value) noexcept {
    std::uint32_t count = 0;
    while (value != 0ULL && (value % 5ULL) == 0ULL) {
        value /= 5ULL;
        ++count;
    }
    return count;
}

constexpr bool multipleOfPowerOf5(std::uint64_t value, std::uint32_t p) noexcept {
    return pow5Factor(value) >= p;
}

constexpr bool multipleOfPowerOf2(std::uint64_t value, std::uint32_t p) noexcept {
    return (value & ((1ULL << p) - 1ULL)) == 0ULL;
}

constexpr std::int32_t pow5bits(std::int32_t e) noexcept {
    return e <= 0 ? 1 : static_cast<std::int32_t>(((static_cast<std::uint32_t>(e) * 1217359U) >> 19U) + 1U);
}

constexpr std::uint32_t log10Pow2(std::int32_t e) noexcept {
    return (static_cast<std::uint32_t>(e) * 78913U) >> 18U;
}

constexpr std::uint32_t log10Pow5(std::int32_t e) noexcept {
    return (static_cast<std::uint32_t>(e) * 732923U) >> 20U;
}

struct DecimalDouble {
    std::uint64_t mantissa = 0;
    std::int32_t exponent = 0;
};

// Ryu d2d: converts a positive finite IEEE-754 double to its shortest, closest,
// round-to-even decimal representation (mantissa * 10^exponent).
DecimalDouble ryuDoubleToDecimal(std::uint64_t ieeeMantissa, std::uint32_t ieeeExponent) noexcept {
    std::int32_t e2 = 0;
    std::uint64_t m2 = 0;
    if (ieeeExponent == 0U) {
        e2 = 1 - 1023 - 52 - 2;
        m2 = ieeeMantissa;
    } else {
        e2 = static_cast<std::int32_t>(ieeeExponent) - 1023 - 52 - 2;
        m2 = (1ULL << 52U) | ieeeMantissa;
    }

    const bool even = (m2 & 1ULL) == 0ULL;
    const bool acceptBounds = even;

    const std::uint64_t mv = 4ULL * m2;
    const std::uint32_t mmShift = (ieeeMantissa != 0ULL || ieeeExponent <= 1U) ? 1U : 0U;
    const std::uint64_t mp = 4ULL * m2 + 2ULL;
    const std::uint64_t mm = 4ULL * m2 - 1ULL - static_cast<std::uint64_t>(mmShift);

    std::uint64_t vr = 0;
    std::uint64_t vp = 0;
    std::uint64_t vm = 0;
    std::int32_t e10 = 0;
    bool vmIsTrailingZeros = false;
    bool vrIsTrailingZeros = false;

    if (e2 >= 0) {
        const std::uint32_t q = log10Pow2(e2) - (e2 > 3 ? 1U : 0U);
        e10 = static_cast<std::int32_t>(q);
        const std::int32_t k = detail::kDoublePow5InvBitCount + pow5bits(static_cast<std::int32_t>(q)) - 1;
        const std::int32_t i = -e2 + static_cast<std::int32_t>(q) + k;
        const auto& mul = detail::kDoublePow5InvSplit.at(q);
        vr = mulShift64(mv, mul, i);
        vp = mulShift64(mp, mul, i);
        vm = mulShift64(mm, mul, i);
        if (q <= 21U) {
            if ((mv % 5ULL) == 0ULL) {
                vrIsTrailingZeros = multipleOfPowerOf5(mv, q);
            } else if (acceptBounds) {
                vmIsTrailingZeros = multipleOfPowerOf5(mm, q);
            } else {
                vp -= multipleOfPowerOf5(mp, q) ? 1ULL : 0ULL;
            }
        }
    } else {
        const std::uint32_t q = log10Pow5(-e2) - (-e2 > 1 ? 1U : 0U);
        e10 = static_cast<std::int32_t>(q) + e2;
        const std::int32_t i = -e2 - static_cast<std::int32_t>(q);
        const std::int32_t k = pow5bits(i) - detail::kDoublePow5BitCount;
        const std::int32_t j = static_cast<std::int32_t>(q) - k;
        const auto& mul = detail::kDoublePow5Split.at(static_cast<std::size_t>(i));
        vr = mulShift64(mv, mul, j);
        vp = mulShift64(mp, mul, j);
        vm = mulShift64(mm, mul, j);
        if (q <= 1U) {
            vrIsTrailingZeros = true;
            if (acceptBounds) {
                vmIsTrailingZeros = (mmShift == 1U);
            } else {
                --vp;
            }
        } else if (q < 63U) {
            vrIsTrailingZeros = multipleOfPowerOf2(mv, q);
        }
    }

    std::int32_t removed = 0;
    std::uint8_t lastRemovedDigit = 0;
    if (vmIsTrailingZeros || vrIsTrailingZeros) {
        while (vp / 10ULL > vm / 10ULL) {
            vmIsTrailingZeros &= (vm % 10ULL == 0ULL);
            vrIsTrailingZeros &= (lastRemovedDigit == 0U);
            lastRemovedDigit = static_cast<std::uint8_t>(vr % 10ULL);
            vr /= 10ULL;
            vp /= 10ULL;
            vm /= 10ULL;
            ++removed;
        }
        if (vmIsTrailingZeros) {
            while (vm % 10ULL == 0ULL) {
                vrIsTrailingZeros &= (lastRemovedDigit == 0U);
                lastRemovedDigit = static_cast<std::uint8_t>(vr % 10ULL);
                vr /= 10ULL;
                vp /= 10ULL;
                vm /= 10ULL;
                ++removed;
            }
        }
        if (vrIsTrailingZeros && lastRemovedDigit == 5U && (vr % 2ULL) == 0ULL) {
            // Exact midpoint tie: round to even.
            lastRemovedDigit = 4U;
        }
    } else {
        while (vp / 10ULL > vm / 10ULL) {
            lastRemovedDigit = static_cast<std::uint8_t>(vr % 10ULL);
            vr /= 10ULL;
            vp /= 10ULL;
            vm /= 10ULL;
            ++removed;
        }
    }

    const bool roundUp = (vr == vm && (!acceptBounds || !vmIsTrailingZeros)) || lastRemovedDigit >= 5U;
    std::uint64_t output = vr + (roundUp ? 1ULL : 0ULL);
    std::int32_t exp = e10 + removed;
    while (output >= 10ULL && (output % 10ULL) == 0ULL) {
        output /= 10ULL;
        ++exp;
    }
    return {output, exp};
}

void appendUint64(std::string& out, std::uint64_t value) {
    std::array<char, 24> buf{};
    std::size_t pos = buf.size();
    do {
        --pos;
        buf.at(pos) = static_cast<char>('0' + (value % 10ULL));
        value /= 10ULL;
    } while (value != 0ULL);
    out.append(buf.data() + pos, buf.size() - pos);
}

void appendInt64(std::string& out, std::int64_t value) {
    if (value < 0) {
        out.push_back('-');
        const auto absVal = static_cast<std::uint64_t>(-(value + 1)) + 1ULL;
        appendUint64(out, absVal);
    } else {
        appendUint64(out, static_cast<std::uint64_t>(value));
    }
}

void appendEscaped(std::string& out, std::string_view text) {
    static constexpr std::string_view kHex = "0123456789abcdef";
    out.push_back('"');
    for (const char c : text) {
        const auto byte = static_cast<unsigned char>(c);
        switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\b': out += "\\b"; break;
        case '\f': out += "\\f"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (byte < 0x20U) {
                out += "\\u00";
                out.push_back(kHex.at(byte >> 4U));
                out.push_back(kHex.at(byte & 0xFU));
            } else {
                out.push_back(c);
            }
        }
    }
    out.push_back('"');
}

// The array index a property key is, as JavaScript orders keys: "0", or
// digits with no leading zero, below 2^32 - 1.
bool arrayIndex(std::string_view key, std::uint64_t& index) {
    if (key.empty() || key.size() > 10U || (key.size() > 1U && key.front() == '0')) {
        return false;
    }
    std::uint64_t value = 0;
    for (const char c : key) {
        if (c < '0' || c > '9') {
            return false;
        }
        value = value * 10ULL + static_cast<std::uint64_t>(c - '0');
    }
    if (value >= 4294967295ULL) {
        return false;
    }
    index = value;
    return true;
}

void newline(std::string& out, int indent, int depth) {
    if (indent <= 0) {
        return;
    }
    out.push_back('\n');
    out.append(static_cast<std::size_t>(indent) * static_cast<std::size_t>(depth), ' ');
}

// NOLINTNEXTLINE(misc-no-recursion): the depth is the depth of the document, which the parser bounds
void write(std::string& out, const Ordered& value, int indent, int depth) {
    switch (value.type()) {
    case Ordered::value_t::null:
    case Ordered::value_t::discarded:
    case Ordered::value_t::binary:
        out += "null";
        return;
    case Ordered::value_t::boolean:
        out += value.get<bool>() ? "true" : "false";
        return;
    case Ordered::value_t::string:
        appendEscaped(out, value.get_ref<const std::string&>());
        return;
    case Ordered::value_t::number_integer: {
        const auto number = value.get<std::int64_t>();
        // Beyond 2^53 JavaScript holds the nearest double.
        if (std::abs(static_cast<double>(number)) > kMaxSafeInteger) {
            out += jsNumber(static_cast<double>(number));
        } else {
            appendInt64(out, number);
        }
        return;
    }
    case Ordered::value_t::number_unsigned: {
        const auto number = value.get<std::uint64_t>();
        if (static_cast<double>(number) > kMaxSafeInteger) {
            out += jsNumber(static_cast<double>(number));
        } else {
            appendUint64(out, number);
        }
        return;
    }
    case Ordered::value_t::number_float:
        out += jsNumber(value.get<double>());
        return;
    case Ordered::value_t::array: {
        if (value.empty()) {
            out += "[]";
            return;
        }
        out.push_back('[');
        bool first = true;
        for (const auto& item : value) {
            if (!first) {
                out.push_back(',');
            }
            first = false;
            newline(out, indent, depth + 1);
            write(out, item, indent, depth + 1);
        }
        newline(out, indent, depth);
        out.push_back(']');
        return;
    }
    case Ordered::value_t::object: {
        if (value.empty()) {
            out += "{}";
            return;
        }
        // Index keys first in numeric order, then the rest as stored.
        std::vector<std::pair<std::uint64_t, const Ordered::object_t::value_type*>> indexed;
        std::vector<const Ordered::object_t::value_type*> named;
        for (const auto& entry : value.get_ref<const Ordered::object_t&>()) {
            std::uint64_t index = 0;
            if (arrayIndex(entry.first, index)) {
                indexed.emplace_back(index, &entry);
            } else {
                named.push_back(&entry);
            }
        }
        std::stable_sort(indexed.begin(), indexed.end(), [](const auto& a, const auto& b) {
            return a.first < b.first;
        });
        out.push_back('{');
        bool first = true;
        const auto member = [&](const Ordered::object_t::value_type& entry) {
            if (!first) {
                out.push_back(',');
            }
            first = false;
            newline(out, indent, depth + 1);
            appendEscaped(out, entry.first);
            out += indent > 0 ? ": " : ":";
            write(out, entry.second, indent, depth + 1);
        };
        for (const auto& [index, entry] : indexed) {
            member(*entry);
        }
        for (const auto* entry : named) {
            member(*entry);
        }
        newline(out, indent, depth);
        out.push_back('}');
        return;
    }
    }
}

} // namespace

std::string jsNumber(double value) {
    if (!std::isfinite(value)) {
        return "null";
    }
    if (value == 0.0) {
        return "0";
    }

    const auto bits = std::bit_cast<std::uint64_t>(value);
    const bool negative = (bits >> 63U) != 0ULL;
    const auto ieeeExponent = static_cast<std::uint32_t>((bits >> 52U) & 0x7FFULL);
    const std::uint64_t ieeeMantissa = bits & ((1ULL << 52U) - 1ULL);

    const DecimalDouble dec = ryuDoubleToDecimal(ieeeMantissa, ieeeExponent);

    std::array<char, 24> digitBuf{};
    std::size_t digitPos = digitBuf.size();
    std::uint64_t m = dec.mantissa;
    do {
        --digitPos;
        digitBuf.at(digitPos) = static_cast<char>('0' + (m % 10ULL));
        m /= 10ULL;
    } while (m != 0ULL);

    const std::string_view digits(digitBuf.data() + digitPos, digitBuf.size() - digitPos);
    const auto k = static_cast<std::int32_t>(digits.size());
    // Decimal point follows digit `n` (ECMA-262 Number::toString).
    const std::int32_t n = dec.exponent + k;

    std::string out;
    out.reserve(32);
    if (negative) {
        out.push_back('-');
    }

    if (k <= n && n <= 21) {
        out.append(digits);
        out.append(static_cast<std::size_t>(n - k), '0');
    } else if (0 < n && n <= 21) {
        out.append(digits.substr(0, static_cast<std::size_t>(n)));
        out.push_back('.');
        out.append(digits.substr(static_cast<std::size_t>(n)));
    } else if (-6 < n && n <= 0) {
        out += "0.";
        out.append(static_cast<std::size_t>(-n), '0');
        out.append(digits);
    } else {
        out.push_back(digits.front());
        if (k > 1) {
            out.push_back('.');
            out.append(digits.substr(1));
        }
        const std::int32_t exp = n - 1;
        out += exp < 0 ? "e-" : "e+";
        const auto absExp = static_cast<std::uint64_t>(exp < 0 ? -exp : exp);
        appendUint64(out, absExp);
    }
    return out;
}

std::string stringify(const Ordered& value, int indent) {
    std::string out;
    write(out, value, indent, 0);
    return out;
}

// NOLINTNEXTLINE(misc-no-recursion): the depth is the depth of the document, which the parser bounds
Ordered inOrderOf(const Json& value, const Ordered& preferred) {
    if (value.is_object() && preferred.is_object()) {
        Ordered out = Ordered::object();
        for (const auto& [key, wanted] : preferred.items()) {
            const auto it = value.find(key);
            if (it != value.end()) {
                out[key] = inOrderOf(*it, wanted);
            }
        }
        for (const auto& [key, member] : value.items()) {
            if (!out.contains(key)) {
                out[key] = Ordered(member);
            }
        }
        return out;
    }
    if (value.is_array() && preferred.is_array() && value.size() == preferred.size()) {
        Ordered out = Ordered::array();
        for (std::size_t i = 0; i < value.size(); ++i) {
            out.push_back(inOrderOf(value.at(i), preferred.at(i)));
        }
        return out;
    }
    return Ordered(value);
}

} // namespace nodetool::document_cores::savejson
