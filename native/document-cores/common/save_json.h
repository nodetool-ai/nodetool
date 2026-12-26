#pragma once

#include <nlohmann/json.hpp>

#include <string>

// JSON text as JavaScript writes it, shared by nodetool-daemon and every
// document core target (static C++20, N-API, WASM).
// Free functions with no mutable state: safe on any thread.
namespace nodetool::document_cores::savejson {

// Keeps the key order of the text it was parsed from.
using Ordered = nlohmann::ordered_json;

// Locale-independent ECMA-262 Number::toString of a finite IEEE-754 double.
// Returns "0" for +0.0 and -0.0, and "null" for NaN and +/-Infinity.
std::string jsNumber(double value);

// JSON.stringify(value, null, indent). `indent` 0 gives the compact form.
// Object keys follow the JavaScript property order: array index keys first,
// in numeric order, then the other keys in their stored order.
std::string stringify(const Ordered& value, int indent = 0);

// `value` with the key order of `preferred` wherever both hold equal JSON.
// Validators may return sorted keys; a document keeps the order its writer sent.
Ordered inOrderOf(const nlohmann::json& value, const Ordered& preferred);

} // namespace nodetool::document_cores::savejson
