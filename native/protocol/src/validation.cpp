#include <nodetool/protocol/validation.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <limits>
#include <map>
#include <regex>
#include <set>
#include <stdexcept>
#include <utility>

namespace nodetool::protocol {
namespace {

std::string formatJsNumber(double value) {
    if (std::isnan(value)) return "NaN";
    if (std::isinf(value)) return value > 0 ? "Infinity" : "-Infinity";
    if (value == 0.0) return "0";
    if (std::trunc(value) == value && std::abs(value) <= 9007199254740991.0) {
        return std::to_string(static_cast<std::int64_t>(value));
    }
    return nlohmann::json(value).dump();
}

nlohmann::json numberToJson(double value) {
    if (std::isfinite(value) && std::trunc(value) == value && std::abs(value) <= 9007199254740991.0) {
        return nlohmann::json(static_cast<std::int64_t>(value));
    }
    return nlohmann::json(value);
}

std::string stringifyPrimitive(const nlohmann::json& v) {
    if (v.is_string()) return "\"" + v.get_ref<const std::string&>() + "\"";
    if (v.is_boolean()) return v.get<bool>() ? "true" : "false";
    if (v.is_null()) return "null";
    if (v.is_number_integer()) return std::to_string(v.get<std::int64_t>());
    if (v.is_number_unsigned()) return std::to_string(v.get<std::uint64_t>());
    if (v.is_number_float()) return formatJsNumber(v.get<double>());
    return v.dump();
}

std::string joinJsonValues(const nlohmann::json& values, std::string_view separator) {
    if (!values.is_array()) return {};
    std::string out;
    for (std::size_t i = 0; i < values.size(); ++i) {
        if (i > 0) out += separator;
        out += stringifyPrimitive(values[i]);
    }
    return out;
}

std::string joinStringsQuoted(const std::vector<std::string>& values, std::string_view separator) {
    std::string out;
    for (std::size_t i = 0; i < values.size(); ++i) {
        if (i > 0) out += separator;
        out.push_back('"');
        out += values[i];
        out.push_back('"');
    }
    return out;
}

std::optional<std::string_view> sizableUnit(std::string_view origin) noexcept {
    if (origin == "string") return "characters";
    if (origin == "file") return "bytes";
    if (origin == "array" || origin == "set") return "items";
    if (origin == "map") return "entries";
    return std::nullopt;
}

std::string localeMessage(const RawIssue& issue) {
    if (issue.code == "invalid_type") {
        const std::string expected =
            issue.expected.has_value() ? (*issue.expected == "nan" ? "NaN" : *issue.expected) : "unknown";
        const std::string receivedType = detail::parsedType(issue.input);
        const std::string received = receivedType == "nan" ? "NaN" : receivedType;
        return "Invalid input: expected " + expected + ", received " + received;
    }
    if (issue.code == "invalid_value") {
        if (issue.values.has_value() && issue.values->is_array()) {
            if (issue.values->size() == 1) {
                return "Invalid input: expected " + stringifyPrimitive((*issue.values)[0]);
            }
            return "Invalid option: expected one of " + joinJsonValues(*issue.values, "|");
        }
        return "Invalid option: expected one of ";
    }
    if (issue.code == "too_big") {
        const std::string adj = issue.inclusive.value_or(false) ? "<=" : "<";
        const std::string origin = issue.origin.value_or("value");
        const std::string maximum = issue.maximum.has_value() ? formatJsNumber(*issue.maximum) : "undefined";
        if (issue.origin.has_value()) {
            if (const auto unit = sizableUnit(*issue.origin)) {
                return "Too big: expected " + origin + " to have " + adj + maximum + " " + std::string(*unit);
            }
        }
        return "Too big: expected " + origin + " to be " + adj + maximum;
    }
    if (issue.code == "too_small") {
        const std::string adj = issue.inclusive.value_or(false) ? ">=" : ">";
        const std::string origin = issue.origin.value_or("value");
        const std::string minimum = issue.minimum.has_value() ? formatJsNumber(*issue.minimum) : "undefined";
        if (issue.origin.has_value()) {
            if (const auto unit = sizableUnit(*issue.origin)) {
                return "Too small: expected " + origin + " to have " + adj + minimum + " " + std::string(*unit);
            }
        }
        return "Too small: expected " + origin + " to be " + adj + minimum;
    }
    if (issue.code == "invalid_format") {
        if (issue.format.has_value() && *issue.format == "regex") {
            return "Invalid string: must match pattern " + issue.pattern.value_or("");
        }
        return "Invalid " + issue.format.value_or("unknown");
    }
    if (issue.code == "unrecognized_keys") {
        const auto& keys = issue.keys.has_value() ? *issue.keys : std::vector<std::string>{};
        return std::string("Unrecognized key") + (keys.size() > 1 ? "s" : "") + ": " +
               joinStringsQuoted(keys, ", ");
    }
    if (issue.code == "invalid_key") {
        return "Invalid key in " + issue.origin.value_or("record");
    }
    if (issue.code == "invalid_union") {
        if (issue.options.has_value() && issue.options->is_array() && !issue.options->empty()) {
            std::string out = "Invalid discriminator value. Expected ";
            for (std::size_t i = 0; i < issue.options->size(); ++i) {
                if (i > 0) out += " | ";
                const auto& opt = (*issue.options)[i];
                out.push_back('\'');
                out += opt.is_string() ? opt.get_ref<const std::string&>() : stringifyPrimitive(opt);
                out.push_back('\'');
            }
            return out;
        }
        return "Invalid input";
    }
    if (issue.code == "invalid_element") {
        return "Invalid value in " + issue.origin.value_or("unknown");
    }
    return "Invalid input";
}

bool isLowerHex32(std::string_view s) noexcept {
    if (s.size() != 32) return false;
    for (const char c : s) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

bool isHexColor6(std::string_view s) noexcept {
    if (s.size() != 7 || s[0] != '#') return false;
    for (std::size_t i = 1; i < 7; ++i) {
        const char c = s[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) return false;
    }
    return true;
}

bool isBase64Char(char c) noexcept {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '+' || c == '/';
}

bool isStandardBase64(std::string_view s) noexcept {
    if (s.empty()) return true;
    if ((s.size() % 4U) != 0U) return false;
    const std::size_t n = s.size();
    const std::size_t fullEnd = n - 4U;
    for (std::size_t i = 0; i < fullEnd; ++i) {
        if (!isBase64Char(s[i])) return false;
    }
    if (!isBase64Char(s[fullEnd]) || !isBase64Char(s[fullEnd + 1U])) return false;
    if (s[fullEnd + 2U] == '=') {
        return s[fullEnd + 3U] == '=';
    }
    if (!isBase64Char(s[fullEnd + 2U])) return false;
    return s[fullEnd + 3U] == '=' || isBase64Char(s[fullEnd + 3U]);
}

bool isJsWhitespaceCodePoint(std::uint32_t cp) noexcept {
    // ECMA-262 WhiteSpace + LineTerminator
    if (cp <= 0x20U) {
        return cp == 0x09U || cp == 0x0AU || cp == 0x0BU || cp == 0x0CU || cp == 0x0DU || cp == 0x20U;
    }
    return cp == 0xA0U || cp == 0x1680U || (cp >= 0x2000U && cp <= 0x200AU) || cp == 0x2028U || cp == 0x2029U ||
           cp == 0x202FU || cp == 0x205FU || cp == 0x3000U || cp == 0xFEFFU;
}

bool decodeUtf8At(std::string_view s, std::size_t pos, std::uint32_t& cp, std::size_t& len) noexcept {
    const auto b0 = static_cast<unsigned char>(s[pos]);
    if (b0 < 0x80U) {
        cp = b0;
        len = 1;
        return true;
    }
    if ((b0 & 0xE0U) == 0xC0U && pos + 1 < s.size()) {
        cp = (static_cast<std::uint32_t>(b0 & 0x1FU) << 6U) |
             static_cast<std::uint32_t>(static_cast<unsigned char>(s[pos + 1]) & 0x3FU);
        len = 2;
        return true;
    }
    if ((b0 & 0xF0U) == 0xE0U && pos + 2 < s.size()) {
        cp = (static_cast<std::uint32_t>(b0 & 0x0FU) << 12U) |
             (static_cast<std::uint32_t>(static_cast<unsigned char>(s[pos + 1]) & 0x3FU) << 6U) |
             static_cast<std::uint32_t>(static_cast<unsigned char>(s[pos + 2]) & 0x3FU);
        len = 3;
        return true;
    }
    if ((b0 & 0xF8U) == 0xF0U && pos + 3 < s.size()) {
        cp = (static_cast<std::uint32_t>(b0 & 0x07U) << 18U) |
             (static_cast<std::uint32_t>(static_cast<unsigned char>(s[pos + 1]) & 0x3FU) << 12U) |
             (static_cast<std::uint32_t>(static_cast<unsigned char>(s[pos + 2]) & 0x3FU) << 6U) |
             static_cast<std::uint32_t>(static_cast<unsigned char>(s[pos + 3]) & 0x3FU);
        len = 4;
        return true;
    }
    cp = b0;
    len = 1;
    return false;
}

bool collectUnknownFields(const std::vector<ValidationIssue>& issues, const std::vector<PathSegment>& prefix,
                          std::vector<std::string>& found) {
    for (const auto& issue : issues) {
        std::vector<PathSegment> at = prefix;
        at.insert(at.end(), issue.path.begin(), issue.path.end());
        if (issue.code == "unrecognized_keys") {
            if (issue.keys.has_value()) {
                for (const auto& key : *issue.keys) {
                    auto full = at;
                    full.emplace_back(key);
                    found.push_back(formatIssuePath(full));
                }
            }
        } else if (issue.code == "invalid_union" && issue.unionErrors.has_value()) {
            const std::size_t before = found.size();
            bool matchedBranch = false;
            for (const auto& branch : *issue.unionErrors) {
                found.resize(before);
                if (!branch.empty() && collectUnknownFields(branch, at, found)) {
                    matchedBranch = true;
                    break;
                }
            }
            if (!matchedBranch) return false;
        } else {
            return false;
        }
    }
    return true;
}

struct MergeResult {
    bool valid = false;
    JsValue data;
    std::vector<PathSegment> errorPath;
};

MergeResult mergeValues(const JsValue& a, const JsValue& b) {
    if (!a.has_value() && !b.has_value()) return {true, std::nullopt, {}};
    if (a.has_value() && b.has_value() && *a == *b) return {true, a, {}};
    if (a.has_value() && b.has_value() && a->is_object() && b->is_object()) {
        nlohmann::json out = *a;
        for (const auto& [key, bVal] : b->items()) {
            const auto it = out.find(key);
            if (it == out.end()) {
                out[key] = bVal;
            } else {
                auto merged = mergeValues(JsValue(*it), JsValue(bVal));
                if (!merged.valid) {
                    std::vector<PathSegment> path;
                    path.emplace_back(key);
                    path.insert(path.end(), merged.errorPath.begin(), merged.errorPath.end());
                    return {false, std::nullopt, std::move(path)};
                }
                if (merged.data.has_value()) out[key] = std::move(*merged.data);
            }
        }
        return {true, JsValue(std::move(out)), {}};
    }
    if (a.has_value() && b.has_value() && a->is_array() && b->is_array()) {
        if (a->size() != b->size()) return {false, std::nullopt, {}};
        nlohmann::json out = nlohmann::json::array();
        for (std::size_t i = 0; i < a->size(); ++i) {
            auto merged = mergeValues(JsValue((*a)[i]), JsValue((*b)[i]));
            if (!merged.valid) {
                std::vector<PathSegment> path;
                path.emplace_back(static_cast<std::int64_t>(i));
                path.insert(path.end(), merged.errorPath.begin(), merged.errorPath.end());
                return {false, std::nullopt, std::move(path)};
            }
            out.push_back(merged.data.value_or(nlohmann::json(nullptr)));
        }
        return {true, JsValue(std::move(out)), {}};
    }
    return {false, std::nullopt, {}};
}

} // namespace

nlohmann::json ValidationIssue::toJson() const {
    nlohmann::json obj = nlohmann::json::object();
    obj["code"] = code;
    if (expected.has_value()) obj["expected"] = *expected;
    if (received.has_value()) obj["received"] = *received;
    if (origin.has_value()) obj["origin"] = *origin;
    if (format.has_value()) obj["format"] = *format;
    if (pattern.has_value()) obj["pattern"] = *pattern;
    if (note.has_value()) obj["note"] = *note;
    if (discriminator.has_value()) obj["discriminator"] = *discriminator;
    if (minimum.has_value()) obj["minimum"] = numberToJson(*minimum);
    if (maximum.has_value()) obj["maximum"] = numberToJson(*maximum);
    if (inclusive.has_value()) obj["inclusive"] = *inclusive;
    if (exact.has_value()) obj["exact"] = *exact;
    if (values.has_value()) obj["values"] = *values;
    if (options.has_value()) obj["options"] = *options;
    if (keys.has_value()) obj["keys"] = *keys;
    if (unionErrors.has_value()) {
        nlohmann::json errs = nlohmann::json::array();
        for (const auto& branch : *unionErrors) {
            nlohmann::json b = nlohmann::json::array();
            for (const auto& item : branch) b.push_back(item.toJson());
            errs.push_back(std::move(b));
        }
        obj["errors"] = std::move(errs);
    }
    if (keyIssues.has_value()) {
        nlohmann::json ki = nlohmann::json::array();
        for (const auto& item : *keyIssues) ki.push_back(item.toJson());
        obj["issues"] = std::move(ki);
    }
    nlohmann::json pathArr = nlohmann::json::array();
    for (const auto& seg : path) {
        if (std::holds_alternative<std::string>(seg)) {
            pathArr.push_back(std::get<std::string>(seg));
        } else {
            pathArr.push_back(std::get<std::int64_t>(seg));
        }
    }
    obj["path"] = std::move(pathArr);
    obj["message"] = message;
    return obj;
}

nlohmann::json ValidationResult::issuesJson() const {
    nlohmann::json arr = nlohmann::json::array();
    for (const auto& issue : issues) {
        arr.push_back(issue.toJson());
    }
    return arr;
}

void RefinementContext::addIssue(std::string message) const {
    RawIssue raw;
    raw.code = "custom";
    raw.message = std::move(message);
    raw.input = value;
    issues.push_back(std::move(raw));
}

void RefinementContext::addIssue(RawIssue issue) const {
    if (issue.code.empty()) issue.code = "custom";
    if (!issue.input.has_value() && value.has_value()) issue.input = value;
    if (!issue.continueFlag.has_value()) issue.continueFlag = true;
    issues.push_back(std::move(issue));
}

std::string formatIssuePath(const std::vector<PathSegment>& path) {
    std::string out;
    for (const auto& seg : path) {
        if (std::holds_alternative<std::int64_t>(seg)) {
            out.push_back('[');
            out += std::to_string(std::get<std::int64_t>(seg));
            out.push_back(']');
        } else {
            if (!out.empty()) out.push_back('.');
            out += std::get<std::string>(seg);
        }
    }
    return out;
}

std::optional<std::vector<std::string>> unknownFieldPaths(const std::vector<ValidationIssue>& issues) {
    std::vector<std::string> found;
    if (!collectUnknownFields(issues, {}, found) || found.empty()) {
        return std::nullopt;
    }
    std::sort(found.begin(), found.end());
    found.erase(std::unique(found.begin(), found.end()), found.end());
    return found;
}

namespace detail {

std::size_t utf16Length(std::string_view utf8) noexcept {
    std::size_t units = 0;
    std::size_t i = 0;
    while (i < utf8.size()) {
        const auto b = static_cast<unsigned char>(utf8[i]);
        if ((b & 0xF8U) == 0xF0U) {
            units += 2; // Non-BMP code point encodes as UTF-16 surrogate pair.
            i += 4;
            continue;
        }
        // An ASCII byte and a stray byte each take one unit and one byte.
        ++units;
        if ((b & 0xE0U) == 0xC0U) {
            i += 2;
        } else if ((b & 0xF0U) == 0xE0U) {
            i += 3;
        } else {
            ++i;
        }
    }
    return units;
}

std::optional<double> finiteNumber(const JsValue& v) noexcept {
    if (!v.has_value()) return std::nullopt;
    // get_ptr reports a wrong type as null and does not throw. The unsigned
    // check comes first, because the signed accessor also answers for an
    // unsigned value.
    double d = 0.0;
    if (const auto* u = v->get_ptr<const nlohmann::json::number_unsigned_t*>()) {
        d = static_cast<double>(*u);
    } else if (const auto* i = v->get_ptr<const nlohmann::json::number_integer_t*>()) {
        d = static_cast<double>(*i);
    } else if (const auto* f = v->get_ptr<const nlohmann::json::number_float_t*>()) {
        d = *f;
    } else {
        return std::nullopt;
    }
    if (!std::isfinite(d)) return std::nullopt;
    return d;
}

bool isJsInteger(const JsValue& v) noexcept {
    if (!v.has_value()) return false;
    if (v->is_number_integer() || v->is_number_unsigned()) return true;
    const auto* d = v->get_ptr<const nlohmann::json::number_float_t*>();
    return d != nullptr && std::isfinite(*d) && std::trunc(*d) == *d;
}

bool isJsSafeInteger(const JsValue& v) noexcept {
    if (!v.has_value()) return false;
    constexpr std::int64_t kMaxSafe = 9007199254740991LL;
    constexpr std::int64_t kMinSafe = -9007199254740991LL;
    if (const auto* u = v->get_ptr<const nlohmann::json::number_unsigned_t*>()) {
        return *u <= static_cast<std::uint64_t>(kMaxSafe);
    }
    if (const auto* i = v->get_ptr<const nlohmann::json::number_integer_t*>()) {
        return *i >= kMinSafe && *i <= kMaxSafe;
    }
    const auto* d = v->get_ptr<const nlohmann::json::number_float_t*>();
    return d != nullptr && std::isfinite(*d) && std::trunc(*d) == *d && *d >= static_cast<double>(kMinSafe) &&
           *d <= static_cast<double>(kMaxSafe);
}

bool isNumericRecordKey(std::string_view key) noexcept {
    if (key.empty()) return false;
    std::size_t i = 0;
    if (key[i] == '-') {
        ++i;
        if (i >= key.size()) return false;
    }
    const std::size_t digitsStart = i;
    while (i < key.size() && key[i] >= '0' && key[i] <= '9') ++i;
    if (i == digitsStart) return false;
    if (i == key.size()) return true;
    if (key[i] != '.') return false;
    ++i;
    const std::size_t fracStart = i;
    while (i < key.size() && key[i] >= '0' && key[i] <= '9') ++i;
    return i > fracStart && i == key.size();
}

bool matchRegex(std::string_view pattern, std::string_view input) {
    // Strip JS /pattern/flags literal wrapper when present.
    std::string_view body = pattern;
    bool caseInsensitive = false;
    if (body.size() >= 2 && body.front() == '/') {
        const std::size_t lastSlash = body.rfind('/');
        if (lastSlash != std::string_view::npos && lastSlash > 0) {
            const std::string_view flags = body.substr(lastSlash + 1);
            caseInsensitive = flags.find('i') != std::string_view::npos;
            body = body.substr(1, lastSlash - 1);
        }
    }

    // Fast-path all hot patterns in COMPILED_SCHEMAS (avoids std::regex overhead and stack overflow on large base64).
    if (!caseInsensitive) {
        if (body == "^[0-9a-f]{32}$" || body == "^[a-f0-9]{32}$") {
            return isLowerHex32(input);
        }
        if (body == "^$|^[a-f0-9]{32}$" || body == "^$|^[0-9a-f]{32}$") {
            return input.empty() || isLowerHex32(input);
        }
        if (body == "^#[0-9a-fA-F]{6}$") {
            return isHexColor6(input);
        }
        if (body == "^-?\\d+(?:\\.\\d+)?$") {
            return isNumericRecordKey(input);
        }
        if (body == "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$") {
            return isStandardBase64(input);
        }
    }

    auto flags = std::regex::ECMAScript;
    if (caseInsensitive) flags |= std::regex::icase;
    const std::regex re(body.data(), body.size(), flags);
    return std::regex_search(input.begin(), input.end(), re);
}

std::string trimJsString(std::string_view s) {
    std::size_t start = 0;
    while (start < s.size()) {
        std::uint32_t cp = 0;
        std::size_t len = 1;
        decodeUtf8At(s, start, cp, len);
        if (!isJsWhitespaceCodePoint(cp)) break;
        start += len;
    }
    std::size_t end = s.size();
    while (end > start) {
        std::size_t prev = end - 1;
        while (prev > start && (static_cast<unsigned char>(s[prev]) & 0xC0U) == 0x80U) {
            --prev;
        }
        std::uint32_t cp = 0;
        std::size_t len = 1;
        decodeUtf8At(s, prev, cp, len);
        if (!isJsWhitespaceCodePoint(cp)) break;
        end = prev;
    }
    return std::string(s.substr(start, end - start));
}

std::string toLowerAscii(std::string_view s) {
    std::string out(s);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return out;
}

std::string toUpperAscii(std::string_view s) {
    std::string out(s);
    for (char& c : out) {
        if (c >= 'a' && c <= 'z') c = static_cast<char>(c - 'a' + 'A');
    }
    return out;
}

std::string parsedType(const JsValue& data) {
    if (!data.has_value()) return "undefined";
    if (data->is_null()) return "null";
    if (data->is_boolean()) return "boolean";
    if (data->is_string()) return "string";
    if (data->is_array()) return "array";
    if (data->is_object()) return "object";
    if (data->is_number()) {
        if (data->is_number_float() && std::isnan(data->get<double>())) return "nan";
        return "number";
    }
    return "unknown";
}

std::string lengthOrigin(const JsValue& input) {
    if (!input.has_value()) return "unknown";
    if (input->is_array()) return "array";
    if (input->is_string()) return "string";
    return "unknown";
}

bool aborted(const std::vector<RawIssue>& issues, std::size_t from) noexcept {
    for (std::size_t i = from; i < issues.size(); ++i) {
        if (!issues[i].continueFlag.value_or(false)) return true;
    }
    return false;
}

bool explicitlyAborted(const std::vector<RawIssue>& issues, std::size_t from) noexcept {
    for (std::size_t i = from; i < issues.size(); ++i) {
        if (!issues[i].continueFlag.value_or(true)) return true;
    }
    return false;
}

void prefix(std::vector<RawIssue>& issues, std::size_t from, const PathSegment& key) {
    for (std::size_t i = from; i < issues.size(); ++i) {
        issues[i].path.insert(issues[i].path.begin(), key);
    }
}

ValidationIssue finalizeIssue(const RawIssue& issue) {
    ValidationIssue out;
    out.code = issue.code;
    out.path = issue.path;
    if (issue.message.has_value() && !issue.message->empty()) {
        out.message = *issue.message;
    } else if (issue.customMessage) {
        if (auto custom = issue.customMessage(issue); custom.has_value()) {
            out.message = std::move(*custom);
        } else {
            out.message = localeMessage(issue);
        }
    } else {
        out.message = localeMessage(issue);
    }
    out.expected = issue.expected;
    out.received = issue.received;
    out.origin = issue.origin;
    out.format = issue.format;
    out.pattern = issue.pattern;
    out.note = issue.note;
    out.discriminator = issue.discriminator;
    out.minimum = issue.minimum;
    out.maximum = issue.maximum;
    out.inclusive = issue.inclusive;
    out.exact = issue.exact;
    out.values = issue.values;
    out.options = issue.options;
    out.keys = issue.keys;
    out.unionErrors = issue.unionErrors;
    out.keyIssues = issue.keyIssues;
    return out;
}

JsValue intersect(std::vector<RawIssue>& issues, const JsValue& left, const std::vector<RawIssue>& leftIssues,
                  const JsValue& right, const std::vector<RawIssue>& rightIssues, const JsValue& input) {
    const std::size_t from = issues.size();
    struct Flags {
        bool left = false;
        bool right = false;
    };
    std::vector<std::string> keyOrder;
    std::map<std::string, Flags> unrecognized;
    std::optional<RawIssue> unrecognizedTemplate;

    for (const auto& issue : leftIssues) {
        if (issue.code == "unrecognized_keys" && issue.keys.has_value()) {
            if (!unrecognizedTemplate.has_value()) unrecognizedTemplate = issue;
            for (const auto& k : *issue.keys) {
                auto [it, inserted] = unrecognized.emplace(k, Flags{});
                if (inserted) keyOrder.push_back(k);
                it->second.left = true;
            }
        } else {
            issues.push_back(issue);
        }
    }
    for (const auto& issue : rightIssues) {
        if (issue.code == "unrecognized_keys" && issue.keys.has_value()) {
            for (const auto& k : *issue.keys) {
                auto [it, inserted] = unrecognized.emplace(k, Flags{});
                if (inserted) keyOrder.push_back(k);
                it->second.right = true;
            }
        } else {
            issues.push_back(issue);
        }
    }

    std::vector<std::string> bothKeys;
    for (const auto& k : keyOrder) {
        const auto& f = unrecognized[k];
        if (f.left && f.right) bothKeys.push_back(k);
    }
    if (!bothKeys.empty() && unrecognizedTemplate.has_value()) {
        RawIssue combined = *unrecognizedTemplate;
        combined.keys = std::move(bothKeys);
        issues.push_back(std::move(combined));
    }

    if (aborted(issues, from)) return input;
    auto merged = mergeValues(left, right);
    if (!merged.valid) {
        RawIssue err;
        err.code = "custom";
        err.path = std::move(merged.errorPath);
        err.message = "Unmergable intersection";
        err.input = input;
        issues.push_back(std::move(err));
        return input;
    }
    return std::move(merged.data);
}

ValidationResult runSchemaCheck(const JsValue& input,
                                const std::function<JsValue(JsValue, std::vector<RawIssue>&)>& fn) {
    std::vector<RawIssue> rawIssues;
    JsValue data = fn(input, rawIssues);
    ValidationResult res;
    if (rawIssues.empty()) {
        res.success = true;
        res.data = std::move(data);
        return res;
    }
    res.success = false;
    res.issues.reserve(rawIssues.size());
    for (const auto& raw : rawIssues) {
        res.issues.push_back(finalizeIssue(raw));
    }
    return res;
}

} // namespace detail
} // namespace nodetool::protocol
