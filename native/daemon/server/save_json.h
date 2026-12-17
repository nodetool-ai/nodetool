#pragma once

#include <nlohmann/json.hpp>

#include <string>

// JSON text as JavaScript writes it, for the native save path. The stored
// document columns and the project files are read by the Node server, which
// compares a project file with `JSON.stringify(value, null, 2)` of the row.
// Free functions with no state: each is safe on any thread.
namespace nodetool::daemon::server::savejson {

// Keeps the key order of the text it was parsed from.
using Ordered = nlohmann::ordered_json;

// Number.prototype.toString of a finite double. "null" for NaN and infinity.
std::string jsNumber(double value);

// JSON.stringify(value, null, indent). `indent` 0 gives the compact form.
// Object keys follow the JavaScript property order: array index keys first,
// in numeric order, then the other keys in their stored order.
std::string stringify(const Ordered& value, int indent = 0);

// `value` with the key order of `preferred` wherever both hold equal JSON.
// The validators return sorted keys. A document keeps the order its writer sent.
Ordered inOrderOf(const nlohmann::json& value, const Ordered& preferred);

} // namespace nodetool::daemon::server::savejson
