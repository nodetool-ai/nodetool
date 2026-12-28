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

// Returns the valid RFC 3629 UTF-8 sequence length starting at `pos`, or 0 if invalid.
std::size_t utf8SeqLength(std::string_view s, std::size_t pos) noexcept {
    if (pos >= s.size()) {
        return 0U;
    }
    const auto b0 = static_cast<unsigned char>(s[pos]);
    const std::size_t rem = s.size() - pos;
    if (b0 < 0x80U) {
        return 1U;
    }
    if (b0 >= 0xC2U && b0 <= 0xDFU) {
        if (rem >= 2U) {
            const auto b1 = static_cast<unsigned char>(s[pos + 1U]);
            if (b1 >= 0x80U && b1 <= 0xBFU) {
                return 2U;
            }
        }
        return 0U;
    }
    if (b0 >= 0xE0U && b0 <= 0xEFU) {
        if (rem >= 3U) {
            const auto b1 = static_cast<unsigned char>(s[pos + 1U]);
            const auto b2 = static_cast<unsigned char>(s[pos + 2U]);
            const bool b1Ok = (b0 == 0xE0U) ? (b1 >= 0xA0U && b1 <= 0xBFU)
                            : (b0 == 0xEDU) ? (b1 >= 0x80U && b1 <= 0x9FU)
                                            : (b1 >= 0x80U && b1 <= 0xBFU);
            if (b1Ok && b2 >= 0x80U && b2 <= 0xBFU) {
                return 3U;
            }
        }
        return 0U;
    }
    if (b0 >= 0xF0U && b0 <= 0xF4U) {
        if (rem >= 4U) {
            const auto b1 = static_cast<unsigned char>(s[pos + 1U]);
            const auto b2 = static_cast<unsigned char>(s[pos + 2U]);
            const auto b3 = static_cast<unsigned char>(s[pos + 3U]);
            const bool b1Ok = (b0 == 0xF0U) ? (b1 >= 0x90U && b1 <= 0xBFU)
                            : (b0 == 0xF4U) ? (b1 >= 0x80U && b1 <= 0x8FU)
                                            : (b1 >= 0x80U && b1 <= 0xBFU);
            if (b1Ok && b2 >= 0x80U && b2 <= 0xBFU && b3 >= 0x80U && b3 <= 0xBFU) {
                return 4U;
            }
        }
        return 0U;
    }
    return 0U;
}

void appendEscaped(std::string& out, std::string_view text) {
    static constexpr std::string_view kHex = "0123456789abcdef";
    static constexpr std::string_view kReplacementChar = "\xEF\xBF\xBD";
    out.push_back('"');
    std::size_t pos = 0;
    while (pos < text.size()) {
        const char c = text[pos];
        const auto byte = static_cast<unsigned char>(c);
        if (byte < 0x80U) {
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
                break;
            }
            ++pos;
            continue;
        }
        const std::size_t seqLen = utf8SeqLength(text, pos);
        if (seqLen > 0U) {
            out.append(text.data() + pos, seqLen);
            pos += seqLen;
        } else {
            out.append(kReplacementChar);
            ++pos;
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

enum class IntegerFormat {
    Exact,
    JsCompat,
};

void writeScalar(std::string& out, const Ordered& value, IntegerFormat intFormat) {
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
        if (intFormat == IntegerFormat::JsCompat &&
            std::abs(static_cast<double>(number)) > kMaxSafeInteger) {
            out += jsNumber(static_cast<double>(number));
        } else {
            appendInt64(out, number);
        }
        return;
    }
    case Ordered::value_t::number_unsigned: {
        const auto number = value.get<std::uint64_t>();
        if (intFormat == IntegerFormat::JsCompat &&
            static_cast<double>(number) > kMaxSafeInteger) {
            out += jsNumber(static_cast<double>(number));
        } else {
            appendUint64(out, number);
        }
        return;
    }
    case Ordered::value_t::number_float: {
        const double number = value.get<double>();
        std::string formatted = jsNumber(number);
        if (intFormat == IntegerFormat::Exact &&
            std::isfinite(number) &&
            std::abs(number) > kMaxSafeInteger &&
            formatted.find_first_of(".eE") == std::string::npos) {
            formatted += ".0";
        }
        out += formatted;
        return;
    }
    case Ordered::value_t::array:
    case Ordered::value_t::object:
        return;
    }
}

struct WriteFrame {
    const Ordered* value = nullptr;
    int depth = 0;
    bool isObject = false;
    std::size_t nextIndex = 0;
    std::vector<const Ordered::object_t::value_type*> sortedEntries;
};

WriteFrame makeObjectFrame(const Ordered& value, int depth) {
    // Index keys first in numeric order, then the rest as stored.
    std::vector<std::pair<std::uint64_t, const Ordered::object_t::value_type*>> indexed;
    std::vector<const Ordered::object_t::value_type*> named;
    const auto& obj = value.get_ref<const Ordered::object_t&>();
    indexed.reserve(obj.size());
    named.reserve(obj.size());
    for (const auto& entry : obj) {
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
    WriteFrame frame;
    frame.value = &value;
    frame.depth = depth;
    frame.isObject = true;
    frame.sortedEntries.reserve(indexed.size() + named.size());
    for (const auto& [index, entry] : indexed) {
        (void)index;
        frame.sortedEntries.push_back(entry);
    }
    for (const auto* entry : named) {
        frame.sortedEntries.push_back(entry);
    }
    return frame;
}

void write(std::string& out, const Ordered& root, int indent, IntegerFormat intFormat) {
    std::vector<WriteFrame> stack;

    const auto emitValue = [&](const Ordered& value, int depth) {
        if (value.is_array()) {
            if (value.empty()) {
                out += "[]";
                return;
            }
            out.push_back('[');
            stack.push_back(WriteFrame{&value, depth, false, 0U, {}});
            return;
        }
        if (value.is_object()) {
            if (value.empty()) {
                out += "{}";
                return;
            }
            out.push_back('{');
            stack.push_back(makeObjectFrame(value, depth));
            return;
        }
        writeScalar(out, value, intFormat);
    };

    emitValue(root, 0);
    while (!stack.empty()) {
        WriteFrame& top = stack.back();
        if (!top.isObject) {
            if (top.nextIndex < top.value->size()) {
                const std::size_t idx = top.nextIndex++;
                const int childDepth = top.depth + 1;
                const Ordered& child = (*top.value)[idx];
                if (idx > 0U) {
                    out.push_back(',');
                }
                newline(out, indent, childDepth);
                // Safe to push onto `stack` because `top` is not referenced again.
                emitValue(child, childDepth);
            } else {
                const int closeDepth = top.depth;
                newline(out, indent, closeDepth);
                out.push_back(']');
                stack.pop_back();
            }
        } else {
            if (top.nextIndex < top.sortedEntries.size()) {
                const std::size_t idx = top.nextIndex++;
                const int childDepth = top.depth + 1;
                const Ordered::object_t::value_type* entry = top.sortedEntries[idx];
                if (idx > 0U) {
                    out.push_back(',');
                }
                newline(out, indent, childDepth);
                appendEscaped(out, entry->first);
                out += indent > 0 ? ": " : ":";
                // Safe to push onto `stack` because `top` is not referenced again.
                emitValue(entry->second, childDepth);
            } else {
                const int closeDepth = top.depth;
                newline(out, indent, closeDepth);
                out.push_back('}');
                stack.pop_back();
            }
        }
    }
}

} // namespace

bool isValidUtf8(std::string_view s) noexcept {
    std::size_t pos = 0;
    while (pos < s.size()) {
        const std::size_t len = utf8SeqLength(s, pos);
        if (len == 0U) {
            return false;
        }
        pos += len;
    }
    return true;
}

std::string sanitizeUtf8(std::string_view s) {
    if (isValidUtf8(s)) {
        return std::string(s);
    }
    static constexpr std::string_view kReplacementChar = "\xEF\xBF\xBD";
    std::string out;
    out.reserve(s.size());
    std::size_t pos = 0;
    while (pos < s.size()) {
        const std::size_t len = utf8SeqLength(s, pos);
        if (len > 0U) {
            out.append(s.data() + pos, len);
            pos += len;
        } else {
            out.append(kReplacementChar);
            ++pos;
        }
    }
    return out;
}

bool checkDepth(const Ordered& value, std::size_t maxDepth) noexcept {
    try {
        if (!value.is_array() && !value.is_object()) {
            return true;
        }
        if (maxDepth == 0U) {
            return false;
        }
        std::vector<std::pair<const Ordered*, std::size_t>> stack;
        stack.emplace_back(&value, 1U);
        while (!stack.empty()) {
            const auto [cur, depth] = stack.back();
            stack.pop_back();
            if (cur->is_array()) {
                for (const auto& child : *cur) {
                    if (child.is_array() || child.is_object()) {
                        if (depth >= maxDepth) {
                            return false;
                        }
                        stack.emplace_back(&child, depth + 1U);
                    }
                }
            } else if (cur->is_object()) {
                for (const auto& [key, child] : cur->items()) {
                    (void)key;
                    if (child.is_array() || child.is_object()) {
                        if (depth >= maxDepth) {
                            return false;
                        }
                        stack.emplace_back(&child, depth + 1U);
                    }
                }
            }
        }
        return true;
    } catch (...) {
        return false;
    }
}

bool isAsciiDigit(char c) noexcept {
    return c >= '0' && c <= '9';
}

bool floatEqualsInt64(double d, std::int64_t i) noexcept {
    if (!std::isfinite(d) || std::trunc(d) != d) {
        return false;
    }
    // Every integral IEEE-754 double in [-2^63, 2^63) is an exact int64_t.
    if (d < -0x1p63 || d >= 0x1p63) {
        return false;
    }
    return static_cast<std::int64_t>(d) == i;
}

bool floatEqualsUint64(double d, std::uint64_t u) noexcept {
    if (!std::isfinite(d) || std::trunc(d) != d) {
        return false;
    }
    // Every integral IEEE-754 double in [0, 2^64) is an exact uint64_t.
    if (d < 0.0 || d >= 0x1p64) {
        return false;
    }
    return static_cast<std::uint64_t>(d) == u;
}

bool jsonNumbersEqual(const Ordered& lhs, const Ordered& rhs) noexcept {
    using vt = Ordered::value_t;
    const vt lt = lhs.type();
    const vt rt = rhs.type();
    if (lt == vt::number_integer) {
        const auto li = lhs.get<std::int64_t>();
        if (rt == vt::number_integer) {
            return li == rhs.get<std::int64_t>();
        }
        if (rt == vt::number_unsigned) {
            return li >= 0 && static_cast<std::uint64_t>(li) == rhs.get<std::uint64_t>();
        }
        return floatEqualsInt64(rhs.get<double>(), li);
    }
    if (lt == vt::number_unsigned) {
        const auto lu = lhs.get<std::uint64_t>();
        if (rt == vt::number_unsigned) {
            return lu == rhs.get<std::uint64_t>();
        }
        if (rt == vt::number_integer) {
            const auto ri = rhs.get<std::int64_t>();
            return ri >= 0 && lu == static_cast<std::uint64_t>(ri);
        }
        return floatEqualsUint64(rhs.get<double>(), lu);
    }
    const double ld = lhs.get<double>();
    if (rt == vt::number_integer) {
        return floatEqualsInt64(ld, rhs.get<std::int64_t>());
    }
    if (rt == vt::number_unsigned) {
        return floatEqualsUint64(ld, rhs.get<std::uint64_t>());
    }
    const double rd = rhs.get<double>();
    return std::isfinite(ld) && std::isfinite(rd) && ld == rd;
}

bool scanStrictLexicalLimits(
    std::string_view input,
    std::size_t maxDepth,
    std::string& errorMessage) {
    static constexpr std::string_view kMaxInt64NegMag = "9223372036854775808";
    static constexpr std::string_view kMaxUint64 = "18446744073709551615";

    bool inString = false;
    bool escaped = false;
    std::size_t depth = 0;
    for (std::size_t i = 0; i < input.size(); ++i) {
        const char c = input[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (c == '\\') {
                escaped = true;
            } else if (c == '"') {
                inString = false;
            }
            continue;
        }
        if (c == '"') {
            inString = true;
        } else if (c == '{' || c == '[') {
            if (depth >= maxDepth) {
                errorMessage = "JSON nesting depth exceeds maximum";
                return false;
            }
            ++depth;
        } else if (c == '}' || c == ']') {
            if (depth > 0U) {
                --depth;
            }
        } else if (c == '-' || isAsciiDigit(c)) {
            const bool negative = (c == '-');
            std::size_t pos = negative ? (i + 1U) : i;
            const std::size_t digitsStart = pos;
            while (pos < input.size() && isAsciiDigit(input[pos])) {
                ++pos;
            }
            const std::size_t digitsEnd = pos;
            const bool hasFracOrExp =
                pos < input.size() &&
                (input[pos] == '.' || input[pos] == 'e' || input[pos] == 'E');
            if (hasFracOrExp) {
                while (pos < input.size()) {
                    const char nc = input[pos];
                    if (isAsciiDigit(nc) || nc == '.' || nc == 'e' || nc == 'E' ||
                        nc == '+' || nc == '-') {
                        ++pos;
                    } else {
                        break;
                    }
                }
            } else if (digitsEnd > digitsStart) {
                const std::string_view digits = input.substr(digitsStart, digitsEnd - digitsStart);
                // Only range-check syntactically valid non-leading-zero integers;
                // leading-zero tokens are rejected as syntax errors by Ordered::parse.
                if (digits.size() == 1U || digits.front() != '0') {
                    const std::string_view limit = negative ? kMaxInt64NegMag : kMaxUint64;
                    if (digits.size() > limit.size() ||
                        (digits.size() == limit.size() && digits > limit)) {
                        errorMessage = "JSON integer out of 64-bit range";
                        return false;
                    }
                }
            }
            if (pos > i) {
                i = pos - 1U;
            }
        }
    }
    return true;
}

bool parseStrict(
    std::string_view input,
    Ordered& out,
    std::string& errorMessage,
    std::size_t maxDepth) noexcept {
    try {
        errorMessage.clear();
        if (input.find('\0') != std::string_view::npos) {
            errorMessage = "JSON input contains embedded NUL byte";
            return false;
        }
        if (!isValidUtf8(input)) {
            errorMessage = "JSON input contains invalid UTF-8";
            return false;
        }
        // Single-pass lexical pre-scan rejects excessive nesting depth in O(1)
        // stack and overflowing 64-bit integer tokens before DOM conversion.
        if (!scanStrictLexicalLimits(input, maxDepth, errorMessage)) {
            return false;
        }
        Ordered parsed = Ordered::parse(input.begin(), input.end());
        if (parsed.is_discarded()) {
            errorMessage = "Invalid JSON";
            return false;
        }
        if (!checkDepth(parsed, maxDepth)) {
            errorMessage = "JSON nesting depth exceeds maximum";
            return false;
        }
        out = std::move(parsed);
        return true;
    } catch (const std::exception& ex) {
        try {
            errorMessage = sanitizeUtf8(ex.what());
        } catch (...) {
            errorMessage.clear();
        }
        return false;
    } catch (...) {
        try {
            errorMessage = "Unknown JSON parse error";
        } catch (...) {
            errorMessage.clear();
        }
        return false;
    }
}

bool jsonSemanticEqual(const Ordered& a, const Ordered& b) noexcept {
    try {
        std::vector<std::pair<const Ordered*, const Ordered*>> stack;
        stack.emplace_back(&a, &b);
        while (!stack.empty()) {
            const auto [lhs, rhs] = stack.back();
            stack.pop_back();
            if (lhs->is_number() && rhs->is_number()) {
                if (!jsonNumbersEqual(*lhs, *rhs)) {
                    return false;
                }
                continue;
            }
            if (lhs->type() != rhs->type()) {
                return false;
            }
            if (lhs->is_object()) {
                if (lhs->size() != rhs->size()) {
                    return false;
                }
                for (const auto& [key, lval] : lhs->items()) {
                    const auto it = rhs->find(key);
                    if (it == rhs->end()) {
                        return false;
                    }
                    stack.emplace_back(&lval, &(*it));
                }
            } else if (lhs->is_array()) {
                if (lhs->size() != rhs->size()) {
                    return false;
                }
                for (std::size_t i = 0; i < lhs->size(); ++i) {
                    stack.emplace_back(&(*lhs)[i], &(*rhs)[i]);
                }
            } else if (*lhs != *rhs) {
                return false;
            }
        }
        return true;
    } catch (...) {
        return false;
    }
}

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

std::string stringifyExact(const Ordered& value, int indent) {
    const int clampedIndent = std::clamp(indent, 0, 10);
    std::string out;
    write(out, value, clampedIndent, IntegerFormat::Exact);
    return out;
}

std::string stringifyJsCompat(const Ordered& value, int indent) {
    const int clampedIndent = std::clamp(indent, 0, 10);
    std::string out;
    write(out, value, clampedIndent, IntegerFormat::JsCompat);
    return out;
}

std::string stringify(const Ordered& value, int indent) {
    return stringifyJsCompat(value, indent);
}

Ordered inOrderOf(const Json& value, const Ordered& preferred) {
    struct Frame {
        const Json* value = nullptr;
        const Ordered* preferred = nullptr;
        bool exit = false;
        bool isObject = false;
        std::vector<std::string> keys;
        std::size_t childCount = 0;
    };

    std::vector<Frame> stack;
    std::vector<Ordered> results;
    stack.push_back(Frame{&value, &preferred, false, false, {}, 0U});

    while (!stack.empty()) {
        Frame frame = std::move(stack.back());
        stack.pop_back();

        if (!frame.exit) {
            if (frame.preferred == nullptr) {
                results.push_back(Ordered(*frame.value));
                continue;
            }
            if (frame.value->is_object() && frame.preferred->is_object()) {
                std::vector<std::string> keys;
                std::vector<std::pair<const Json*, const Ordered*>> children;
                keys.reserve(frame.value->size());
                children.reserve(frame.value->size());
                for (const auto& [key, wanted] : frame.preferred->items()) {
                    const auto it = frame.value->find(key);
                    if (it != frame.value->end()) {
                        keys.push_back(key);
                        children.emplace_back(&(*it), &wanted);
                    }
                }
                for (const auto& [key, member] : frame.value->items()) {
                    if (!frame.preferred->contains(key)) {
                        keys.push_back(key);
                        children.emplace_back(&member, nullptr);
                    }
                }
                const std::size_t count = children.size();
                stack.push_back(Frame{frame.value, frame.preferred, true, true, std::move(keys), count});
                for (std::size_t i = count; i > 0U; --i) {
                    const auto [childVal, childPref] = children[i - 1U];
                    stack.push_back(Frame{childVal, childPref, false, false, {}, 0U});
                }
            } else if (frame.value->is_array() && frame.preferred->is_array() &&
                       frame.value->size() == frame.preferred->size()) {
                const std::size_t count = frame.value->size();
                stack.push_back(Frame{frame.value, frame.preferred, true, false, {}, count});
                for (std::size_t i = count; i > 0U; --i) {
                    stack.push_back(Frame{&frame.value->at(i - 1U), &frame.preferred->at(i - 1U), false, false, {}, 0U});
                }
            } else {
                results.push_back(Ordered(*frame.value));
            }
        } else {
            const std::size_t base = results.size() - frame.childCount;
            if (frame.isObject) {
                Ordered obj = Ordered::object();
                for (std::size_t i = 0; i < frame.childCount; ++i) {
                    obj[frame.keys[i]] = std::move(results[base + i]);
                }
                results.erase(results.begin() + static_cast<std::ptrdiff_t>(base), results.end());
                results.push_back(std::move(obj));
            } else {
                Ordered arr = Ordered::array();
                for (std::size_t i = 0; i < frame.childCount; ++i) {
                    arr.push_back(std::move(results[base + i]));
                }
                results.erase(results.begin() + static_cast<std::ptrdiff_t>(base), results.end());
                results.push_back(std::move(arr));
            }
        }
    }

    return results.empty() ? Ordered(nullptr) : std::move(results.back());
}

} // namespace nodetool::document_cores::savejson
