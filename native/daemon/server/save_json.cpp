#include "save_json.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::daemon::server::savejson {
namespace {

using Json = nlohmann::json;

constexpr double kMaxSafeInteger = 9007199254740991.0;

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
            if (byte < 0x20) {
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
    if (key.empty() || key.size() > 10 || (key.size() > 1 && key.front() == '0')) return false;
    std::uint64_t value = 0;
    for (const char c : key) {
        if (c < '0' || c > '9') return false;
        value = value * 10 + static_cast<std::uint64_t>(c - '0');
    }
    if (value >= 4294967295ULL) return false;
    index = value;
    return true;
}

void newline(std::string& out, int indent, int depth) {
    if (indent <= 0) return;
    out.push_back('\n');
    out.append(static_cast<std::size_t>(indent) * static_cast<std::size_t>(depth), ' ');
}

// NOLINTNEXTLINE(misc-no-recursion): the depth is the depth of the document, which the parser bounds
void write(std::string& out, const Ordered& value, int indent, int depth) {
    switch (value.type()) {
    case Ordered::value_t::null:
    case Ordered::value_t::discarded:
    case Ordered::value_t::binary: out += "null"; return;
    case Ordered::value_t::boolean: out += value.get<bool>() ? "true" : "false"; return;
    case Ordered::value_t::string: appendEscaped(out, value.get_ref<const std::string&>()); return;
    case Ordered::value_t::number_integer: {
        const auto number = value.get<std::int64_t>();
        // Beyond 2^53 JavaScript holds the nearest double.
        if (std::abs(static_cast<double>(number)) > kMaxSafeInteger) out += jsNumber(static_cast<double>(number));
        else out += std::to_string(number);
        return;
    }
    case Ordered::value_t::number_unsigned: {
        const auto number = value.get<std::uint64_t>();
        if (static_cast<double>(number) > kMaxSafeInteger) out += jsNumber(static_cast<double>(number));
        else out += std::to_string(number);
        return;
    }
    case Ordered::value_t::number_float: out += jsNumber(value.get<double>()); return;
    case Ordered::value_t::array: {
        if (value.empty()) {
            out += "[]";
            return;
        }
        out.push_back('[');
        bool first = true;
        for (const auto& item : value) {
            if (!first) out.push_back(',');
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
            if (arrayIndex(entry.first, index)) indexed.emplace_back(index, &entry);
            else named.push_back(&entry);
        }
        std::stable_sort(indexed.begin(), indexed.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
        out.push_back('{');
        bool first = true;
        const auto member = [&](const Ordered::object_t::value_type& entry) {
            if (!first) out.push_back(',');
            first = false;
            newline(out, indent, depth + 1);
            appendEscaped(out, entry.first);
            out += indent > 0 ? ": " : ":";
            write(out, entry.second, indent, depth + 1);
        };
        for (const auto& [index, entry] : indexed) member(*entry);
        for (const auto* entry : named) member(*entry);
        newline(out, indent, depth);
        out.push_back('}');
        return;
    }
    }
}

} // namespace

std::string jsNumber(double value) {
    if (!std::isfinite(value)) return "null";
    if (value == 0) return "0";
    // The shortest digits that read back as `value`, as ECMA-262 asks.
    std::array<char, 40> text{};
    int precision = 0;
    for (; precision < 17; ++precision) {
        (void)std::snprintf(text.data(), text.size(), "%.*e", precision, value);
        if (std::strtod(text.data(), nullptr) == value) break;
    }
    const std::string_view written(text.data());
    const std::size_t e = written.find('e');
    const bool negative = written.front() == '-';
    std::string digits;
    for (const char c : written.substr(0, e)) {
        if (c >= '0' && c <= '9') digits.push_back(c);
    }
    while (digits.size() > 1 && digits.back() == '0') digits.pop_back();
    // The decimal point follows digit n. The text is the exponent that snprintf wrote.
    const int n = static_cast<int>(std::strtol(text.data() + e + 1, nullptr, 10)) + 1;
    const int k = static_cast<int>(digits.size());
    std::string out = negative ? "-" : "";
    if (k <= n && n <= 21) {
        out += digits;
        out.append(static_cast<std::size_t>(n - k), '0');
    } else if (0 < n && n <= 21) {
        out += digits.substr(0, static_cast<std::size_t>(n)) + "." + digits.substr(static_cast<std::size_t>(n));
    } else if (-6 < n && n <= 0) {
        out += "0.";
        out.append(static_cast<std::size_t>(-n), '0');
        out += digits;
    } else {
        out += digits.substr(0, 1);
        if (k > 1) out += "." + digits.substr(1);
        out += n - 1 < 0 ? "e-" : "e+";
        out += std::to_string(std::abs(n - 1));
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
            if (it != value.end()) out[key] = inOrderOf(*it, wanted);
        }
        for (const auto& [key, member] : value.items()) {
            if (!out.contains(key)) out[key] = Ordered(member);
        }
        return out;
    }
    if (value.is_array() && preferred.is_array() && value.size() == preferred.size()) {
        Ordered out = Ordered::array();
        for (std::size_t i = 0; i < value.size(); ++i) out.push_back(inOrderOf(value.at(i), preferred.at(i)));
        return out;
    }
    return Ordered(value);
}

} // namespace nodetool::daemon::server::savejson
