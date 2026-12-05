#pragma once

#include <nodetool/core/result.h>

#include <span>
#include <string>
#include <string_view>

namespace nodetool::runs {

// The run socket's MsgPack codec, a Qt-free copy of node-editor's MsgPack.cpp
// with the same limits: depth 64, UTF-8 strings, string map keys, finite floats,
// no bin or ext types. Numbers decode as doubles, as QJsonValue holds them.
// Stateless and thread-safe.

// Invalid when `json` does not parse.
Result<Bytes> encodeMsgPack(std::string_view json);
// Corrupt when `bytes` is not one complete value within the limits.
Result<std::string> decodeMsgPack(std::span<const std::byte> bytes);

} // namespace nodetool::runs
