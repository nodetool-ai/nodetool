#pragma once

#include "nodetool/core/result.h"

#include <nlohmann/json.hpp>

#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

// Strict JSON field readers for the wire parsers. Pure functions, thread-safe.
namespace nodetool::daemon::wire::detail {

using nlohmann::json;

// Thrown by the readers and caught by guarded(), so a bad header never escapes as an exception.
struct ShapeError : std::runtime_error {
    using std::runtime_error::runtime_error;
};

[[noreturn]] inline void fail(std::string_view name, std::string_view what) {
    throw ShapeError(std::string(name) + ": " + std::string(what));
}

inline const json& object(const json& j, std::string_view name) {
    if (!j.is_object()) fail(name, "expected an object");
    return j;
}

inline const json* find(const json& j, std::string_view name) {
    const auto it = j.find(name);
    return it == j.end() ? nullptr : &*it;
}

inline const json& require(const json& j, std::string_view name) {
    const json* v = find(j, name);
    if (!v) fail(name, "missing");
    return *v;
}

inline std::string str(const json& v, std::string_view name) {
    if (!v.is_string()) fail(name, "expected a string");
    return v.get<std::string>();
}

inline std::uint64_t u64(const json& v, std::string_view name) {
    if (v.is_number_unsigned()) return v.get<std::uint64_t>();
    if (v.is_number_integer() && v.get<std::int64_t>() >= 0) return static_cast<std::uint64_t>(v.get<std::int64_t>());
    fail(name, "expected a non-negative integer");
}

inline std::int64_t i64(const json& v, std::string_view name) {
    if (v.is_number_integer() && !v.is_number_unsigned()) return v.get<std::int64_t>();
    if (v.is_number_unsigned() && v.get<std::uint64_t>() <= static_cast<std::uint64_t>(INT64_MAX)) {
        return static_cast<std::int64_t>(v.get<std::uint64_t>());
    }
    fail(name, "expected an integer");
}

inline std::uint32_t u32(const json& v, std::string_view name) {
    const auto n = u64(v, name);
    if (n > 0xFFFFFFFFULL) fail(name, "out of range");
    return static_cast<std::uint32_t>(n);
}

inline bool boolean(const json& v, std::string_view name) {
    if (!v.is_boolean()) fail(name, "expected a boolean");
    return v.get<bool>();
}

inline std::vector<std::string> strings(const json& v, std::string_view name) {
    if (!v.is_array()) fail(name, "expected an array of strings");
    std::vector<std::string> out;
    out.reserve(v.size());
    for (const auto& item : v) out.push_back(str(item, name));
    return out;
}

inline std::optional<std::string> optStr(const json& j, std::string_view name) {
    const json* v = find(j, name);
    if (!v || v->is_null()) return std::nullopt;
    return str(*v, name);
}

template<class F> auto guarded(F&& parse) -> Result<decltype(parse())> {
    try {
        return parse();
    } catch (const ShapeError& e) {
        return Error{Errc::Invalid, e.what(), {}};
    } catch (const json::exception& e) {
        return Error{Errc::Invalid, e.what(), {}};
    }
}

} // namespace nodetool::daemon::wire::detail
