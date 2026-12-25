// Strict RFC 8259 JSON fast-path scanner and NDJSON framing helpers shared by
// ModuleRuntime and the `module-serve` CLI loop.
//
// Preserves GR-PERF-3 zero-DOM-roundtrip throughput for large JSON payloads
// while enforcing exact RFC 8259 JSON grammar (UTF-8, escapes, surrogate pairs,
// numbers, literals, containers, trailing garbage) and single-line NDJSON
// framing without raw CR/LF bytes.
#pragma once

#include "nodetool/module_runtime.h"

#include <nlohmann/json.hpp>

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace gr::json_fast {

namespace detail {

inline bool isJsonWs(char c) noexcept {
  return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

inline void skipJsonWs(std::string_view s, size_t& pos) noexcept {
  while (pos < s.size() && isJsonWs(s[pos])) {
    ++pos;
  }
}

inline int hexDigit(char c) noexcept {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
  if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
  return -1;
}

inline bool parseHex4(std::string_view s, size_t pos, uint16_t& out) noexcept {
  if (pos + 4 > s.size()) return false;
  uint16_t val = 0;
  for (size_t i = 0; i < 4; ++i) {
    const int d = hexDigit(s[pos + i]);
    if (d < 0) return false;
    val = static_cast<uint16_t>((static_cast<unsigned>(val) << 4U) | static_cast<unsigned>(d));
  }
  out = val;
  return true;
}

// Validates a strict RFC 8259 JSON string literal starting at `s[pos] == '"'`,
// advancing `pos` past the closing '"'. Rejects unescaped control characters
// (< 0x20), invalid escapes, unpaired UTF-16 surrogates, and invalid UTF-8.
inline bool scanJsonString(std::string_view s, size_t& pos) noexcept {
  if (pos >= s.size() || s[pos] != '"') return false;
  ++pos;
  while (pos < s.size()) {
    const auto b = static_cast<unsigned char>(s[pos]);
    if (b == '"') {
      ++pos;
      return true;
    }
    if (b < 0x20u) {
      return false;
    }
    if (b == '\\') {
      ++pos;
      if (pos >= s.size()) return false;
      const char esc = s[pos++];
      switch (esc) {
        case '"':
        case '\\':
        case '/':
        case 'b':
        case 'f':
        case 'n':
        case 'r':
        case 't':
          break;
        case 'u': {
          uint16_t cu1 = 0;
          if (!parseHex4(s, pos, cu1)) return false;
          pos += 4;
          if (cu1 >= 0xD800u && cu1 <= 0xDBFFu) {
            if (pos + 6 > s.size() || s[pos] != '\\' || s[pos + 1] != 'u') return false;
            uint16_t cu2 = 0;
            if (!parseHex4(s, pos + 2, cu2)) return false;
            if (cu2 < 0xDC00u || cu2 > 0xDFFFu) return false;
            pos += 6;
          } else if (cu1 >= 0xDC00u && cu1 <= 0xDFFFu) {
            return false;
          }
          break;
        }
        default:
          return false;
      }
      continue;
    }
    if (b < 0x80u) {
      ++pos;
      continue;
    }
    // Strict RFC 3629 UTF-8 validation (no overlongs, surrogates, or > U+10FFFF).
    if (b >= 0xC2u && b <= 0xDFu) {
      if (pos + 1 >= s.size()) return false;
      const auto b1 = static_cast<unsigned char>(s[pos + 1]);
      if ((b1 & 0xC0u) != 0x80u) return false;
      pos += 2;
    } else if (b == 0xE0u) {
      if (pos + 2 >= s.size()) return false;
      const auto b1 = static_cast<unsigned char>(s[pos + 1]);
      const auto b2 = static_cast<unsigned char>(s[pos + 2]);
      if (b1 < 0xA0u || b1 > 0xBFu || (b2 & 0xC0u) != 0x80u) return false;
      pos += 3;
    } else if ((b >= 0xE1u && b <= 0xECu) || (b >= 0xEEu && b <= 0xEFu)) {
      if (pos + 2 >= s.size()) return false;
      const auto b1 = static_cast<unsigned char>(s[pos + 1]);
      const auto b2 = static_cast<unsigned char>(s[pos + 2]);
      if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) return false;
      pos += 3;
    } else if (b == 0xEDu) {
      if (pos + 2 >= s.size()) return false;
      const auto b1 = static_cast<unsigned char>(s[pos + 1]);
      const auto b2 = static_cast<unsigned char>(s[pos + 2]);
      if (b1 < 0x80u || b1 > 0x9Fu || (b2 & 0xC0u) != 0x80u) return false;
      pos += 3;
    } else if (b == 0xF0u) {
      if (pos + 3 >= s.size()) return false;
      const auto b1 = static_cast<unsigned char>(s[pos + 1]);
      const auto b2 = static_cast<unsigned char>(s[pos + 2]);
      const auto b3 = static_cast<unsigned char>(s[pos + 3]);
      if (b1 < 0x90u || b1 > 0xBFu || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) return false;
      pos += 4;
    } else if (b >= 0xF1u && b <= 0xF3u) {
      if (pos + 3 >= s.size()) return false;
      const auto b1 = static_cast<unsigned char>(s[pos + 1]);
      const auto b2 = static_cast<unsigned char>(s[pos + 2]);
      const auto b3 = static_cast<unsigned char>(s[pos + 3]);
      if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) return false;
      pos += 4;
    } else if (b == 0xF4u) {
      if (pos + 3 >= s.size()) return false;
      const auto b1 = static_cast<unsigned char>(s[pos + 1]);
      const auto b2 = static_cast<unsigned char>(s[pos + 2]);
      const auto b3 = static_cast<unsigned char>(s[pos + 3]);
      if (b1 < 0x80u || b1 > 0x8Fu || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) return false;
      pos += 4;
    } else {
      return false;
    }
  }
  return false;
}

inline bool hasRawNul(std::string_view s) noexcept {
  return s.find('\0') != std::string_view::npos;
}

inline std::string dumpSafeString(std::string_view text) {
  return nlohmann::json(std::string(text))
      .dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
}

inline bool scanJsonNumber(std::string_view s, size_t& pos) {
  if (pos >= s.size()) return false;
  const size_t start = pos;
  if (s[pos] == '-') {
    ++pos;
    if (pos >= s.size()) return false;
  }
  size_t intDigits = 0;
  if (s[pos] == '0') {
    ++pos;
    intDigits = 1;
  } else if (s[pos] >= '1' && s[pos] <= '9') {
    ++pos;
    intDigits = 1;
    while (pos < s.size() && s[pos] >= '0' && s[pos] <= '9') {
      ++pos;
      ++intDigits;
    }
  } else {
    return false;
  }
  bool hasFrac = false;
  if (pos < s.size() && s[pos] == '.') {
    hasFrac = true;
    ++pos;
    if (pos >= s.size() || s[pos] < '0' || s[pos] > '9') return false;
    while (pos < s.size() && s[pos] >= '0' && s[pos] <= '9') ++pos;
  }
  bool hasExp = false;
  if (pos < s.size() && (s[pos] == 'e' || s[pos] == 'E')) {
    hasExp = true;
    ++pos;
    if (pos < s.size() && (s[pos] == '+' || s[pos] == '-')) ++pos;
    if (pos >= s.size() || s[pos] < '0' || s[pos] > '9') return false;
    while (pos < s.size() && s[pos] >= '0' && s[pos] <= '9') ++pos;
  }
  // Match bundled nlohmann::json numeric range semantics (e.g., reject 1e999
  // non-finite overflow) without overhead on ordinary integers and decimals.
  if (hasExp || intDigits > (hasFrac ? size_t{300} : size_t{18})) {
    const auto parsed = nlohmann::json::parse(s.substr(start, pos - start), nullptr, /*allow_exceptions=*/false);
    if (parsed.is_discarded()) return false;
  }
  return true;
}

// Iterative strict RFC 8259 JSON value scanner. Advances `pos` past exactly one
// complete JSON value. Fails on malformed grammar, invalid escapes/UTF-8, or
// nesting deeper than kMaxDepth.
inline bool scanJsonValue(std::string_view s, size_t& pos) {
  constexpr size_t kMaxDepth = 512;
  enum class FrameKind : uint8_t { Object, Array };
  std::vector<FrameKind> stack;
  stack.reserve(16);

  for (;;) {
    skipJsonWs(s, pos);
    if (pos >= s.size()) return false;
    const char c = s[pos];
    if (c == '{') {
      ++pos;
      skipJsonWs(s, pos);
      if (pos >= s.size()) return false;
      if (s[pos] == '}') {
        ++pos;
      } else {
        if (stack.size() >= kMaxDepth) return false;
        stack.push_back(FrameKind::Object);
        if (!scanJsonString(s, pos)) return false;
        skipJsonWs(s, pos);
        if (pos >= s.size() || s[pos] != ':') return false;
        ++pos;
        continue;
      }
    } else if (c == '[') {
      ++pos;
      skipJsonWs(s, pos);
      if (pos >= s.size()) return false;
      if (s[pos] == ']') {
        ++pos;
      } else {
        if (stack.size() >= kMaxDepth) return false;
        stack.push_back(FrameKind::Array);
        continue;
      }
    } else if (c == '"') {
      if (!scanJsonString(s, pos)) return false;
    } else if (c == 't') {
      if (pos + 4 > s.size() || s.substr(pos, 4) != "true") return false;
      pos += 4;
    } else if (c == 'f') {
      if (pos + 5 > s.size() || s.substr(pos, 5) != "false") return false;
      pos += 5;
    } else if (c == 'n') {
      if (pos + 4 > s.size() || s.substr(pos, 4) != "null") return false;
      pos += 4;
    } else if (c == '-' || (c >= '0' && c <= '9')) {
      if (!scanJsonNumber(s, pos)) return false;
    } else {
      return false;
    }

    // Completed one value; unwind containers until the next expected value or exit.
    for (;;) {
      if (stack.empty()) return true;
      skipJsonWs(s, pos);
      if (pos >= s.size()) return false;
      const char next = s[pos];
      if (stack.back() == FrameKind::Object) {
        if (next == '}') {
          ++pos;
          stack.pop_back();
          continue;
        }
        if (next != ',') return false;
        ++pos;
        skipJsonWs(s, pos);
        if (!scanJsonString(s, pos)) return false;
        skipJsonWs(s, pos);
        if (pos >= s.size() || s[pos] != ':') return false;
        ++pos;
        break;
      } else {
        if (next == ']') {
          ++pos;
          stack.pop_back();
          continue;
        }
        if (next != ',') return false;
        ++pos;
        break;
      }
    }
  }
}

}  // namespace detail

// True iff `text` contains no raw NUL bytes. Valid escaped `\u0000` strings
// contain no raw NUL bytes and pass.
inline bool hasRawNul(std::string_view text) noexcept {
  return detail::hasRawNul(text);
}

// True iff `text` contains no raw NUL, CR, or LF bytes and is exactly one valid
// RFC 8259 JSON value (with optional spaces/tabs around it) accepted by the
// bundled DOM parser.
inline bool isSingleLineJsonValue(std::string_view text) {
  if (text.empty()) return false;
  if (detail::hasRawNul(text)) return false;
  if (text.find_first_of("\r\n") != std::string_view::npos) return false;
  size_t pos = 0;
  if (!detail::scanJsonValue(text, pos)) return false;
  detail::skipJsonWs(text, pos);
  return pos == text.size();
}

// Fast-path extractor for `serveModule` ok envelopes of the exact form
// `{"ok":true,"value":<single-line-valid-json-value>}`. Returns the enclosed
// value slice when the full envelope has no extra members, valid single-value
// JSON, and no raw NUL/CR/LF bytes; returns std::nullopt so callers fall back
// to strict envelope parsing otherwise.
inline std::optional<std::string_view> extractFastModuleOkValue(std::string_view text) {
  static constexpr std::string_view kOk = R"({"ok":true,"value":)";
  if (text.size() <= kOk.size() + 1 || !text.starts_with(kOk) || text.back() != '}') {
    return std::nullopt;
  }
  const std::string_view value = text.substr(kOk.size(), text.size() - kOk.size() - 1);
  if (!isSingleLineJsonValue(value)) return std::nullopt;
  return value;
}

// Strictly validates a `serveModule` end envelope (`{"ok":true,"value":...}`
// or `{"ok":false,"error":{...}}`). Rejects raw NUL bytes, duplicate top-level
// keys, unexpected top-level keys, missing required fields, non-boolean `ok`,
// non-object `error`, and invalid/non-finite JSON values on BOTH fast and
// fallback paths, compacting multiline valid values into single-line JSON.
inline gr::ModuleEnd parseModuleEndEnvelope(std::string_view text) {
  if (detail::hasRawNul(text)) {
    return {false, {}, "Internal", "the guest ended the call with bad JSON: unexpected NUL byte"};
  }
  if (const auto fastValue = extractFastModuleOkValue(text)) {
    return {true, std::string(*fastValue), {}, {}};
  }
  size_t pos = 0;
  detail::skipJsonWs(text, pos);
  if (pos >= text.size() || text[pos] != '{') {
    return {false, {}, "Internal", "the guest ended the call with bad JSON: expected an object"};
  }
  ++pos;
  detail::skipJsonWs(text, pos);
  if (pos >= text.size() || text[pos] == '}') {
    return {false, {}, "Internal", "the guest ended the call with malformed envelope: missing ok"};
  }

  int okCount = 0;
  int valueCount = 0;
  int errorCount = 0;
  bool okValue = false;
  std::string_view valueSlice;
  std::string_view errorSlice;

  bool closed = false;
  while (pos < text.size()) {
    detail::skipJsonWs(text, pos);
    const size_t keyStart = pos;
    if (!detail::scanJsonString(text, pos)) {
      return {false, {}, "Internal", "the guest ended the call with bad JSON: invalid key"};
    }
    const std::string_view rawKey = text.substr(keyStart, pos - keyStart);
    std::string key;
    if (rawKey.find('\\') == std::string_view::npos) {
      key.assign(rawKey.substr(1, rawKey.size() - 2));
    } else {
      const auto parsedKey = nlohmann::json::parse(rawKey, nullptr, /*allow_exceptions=*/false);
      if (!parsedKey.is_string()) {
        return {false, {}, "Internal", "the guest ended the call with bad JSON: invalid key escape"};
      }
      key = parsedKey.get<std::string>();
    }
    detail::skipJsonWs(text, pos);
    if (pos >= text.size() || text[pos] != ':') {
      return {false, {}, "Internal", "the guest ended the call with bad JSON: expected ':'"};
    }
    ++pos;
    detail::skipJsonWs(text, pos);
    const size_t valStart = pos;
    if (!detail::scanJsonValue(text, pos)) {
      return {false, {}, "Internal", "the guest ended the call with bad JSON: invalid value"};
    }
    const std::string_view valSlice = text.substr(valStart, pos - valStart);

    if (key == "ok") {
      if (++okCount > 1) {
        return {false, {}, "Internal", "the guest ended the call with malformed envelope: duplicate ok"};
      }
      if (valSlice == "true") {
        okValue = true;
      } else if (valSlice == "false") {
        okValue = false;
      } else {
        return {false, {}, "Internal", "the guest ended the call with malformed envelope: ok must be boolean"};
      }
    } else if (key == "value") {
      if (++valueCount > 1) {
        return {false, {}, "Internal", "the guest ended the call with malformed envelope: duplicate value"};
      }
      valueSlice = valSlice;
    } else if (key == "error") {
      if (++errorCount > 1) {
        return {false, {}, "Internal", "the guest ended the call with malformed envelope: duplicate error"};
      }
      errorSlice = valSlice;
    } else {
      return {false, {}, "Internal", "the guest ended the call with malformed envelope: unexpected field"};
    }

    detail::skipJsonWs(text, pos);
    if (pos >= text.size()) {
      return {false, {}, "Internal", "the guest ended the call with bad JSON: unterminated object"};
    }
    if (text[pos] == ',') {
      ++pos;
      continue;
    }
    if (text[pos] == '}') {
      ++pos;
      detail::skipJsonWs(text, pos);
      if (pos != text.size()) {
        return {false, {}, "Internal", "the guest ended the call with bad JSON: trailing data"};
      }
      closed = true;
      break;
    }
    return {false, {}, "Internal", "the guest ended the call with bad JSON: expected ',' or '}'"};
  }
  if (!closed) {
    return {false, {}, "Internal", "the guest ended the call with bad JSON: unterminated object"};
  }

  if (okCount != 1) {
    return {false, {}, "Internal", "the guest ended the call with malformed envelope: missing ok"};
  }
  if (okValue) {
    if (valueCount != 1 || errorCount != 0) {
      return {false, {}, "Internal", "the guest ended the call with malformed ok envelope"};
    }
    if (isSingleLineJsonValue(valueSlice)) {
      return {true, std::string(valueSlice), {}, {}};
    }
    const auto parsed = nlohmann::json::parse(valueSlice, nullptr, /*allow_exceptions=*/false);
    if (parsed.is_discarded()) {
      return {false, {}, "Internal", "the guest ended the call with bad JSON value"};
    }
    return {true, parsed.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace), {}, {}};
  }

  if (valueCount != 0 || errorCount != 1) {
    return {false, {}, "Internal", "the guest ended the call with malformed error envelope"};
  }
  const auto errorObj = nlohmann::json::parse(errorSlice, nullptr, /*allow_exceptions=*/false);
  if (!errorObj.is_object()) {
    return {false, {}, "Internal", "the guest ended the call with malformed error envelope: error must be an object"};
  }
  gr::ModuleEnd end;
  end.ok = false;
  const auto codeIt = errorObj.find("code");
  const auto msgIt = errorObj.find("message");
  end.code = (codeIt != errorObj.end() && codeIt->is_string()) ? codeIt->get<std::string>() : std::string("Internal");
  end.message = (msgIt != errorObj.end() && msgIt->is_string()) ? msgIt->get<std::string>() : std::string();
  end.json = errorObj.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
  return end;
}

// Strictly validates a `module-serve` NDJSON request line and extracts
// `procedure`, optional `user` (default "u1"), and the raw JSON slice of
// `input` without building/dumping an nlohmann::json DOM for `input`.
inline bool parseModuleServeRequestFast(std::string_view line, std::string& procedure, std::string& user,
                                        std::string& inputJson) {
  if (detail::hasRawNul(line)) return false;
  size_t pos = 0;
  detail::skipJsonWs(line, pos);
  if (pos >= line.size() || line[pos] != '{') return false;
  ++pos;
  bool hasProcedure = false;
  bool hasInput = false;
  user = "u1";
  detail::skipJsonWs(line, pos);
  if (pos >= line.size() || line[pos] == '}') return false;
  while (pos < line.size()) {
    detail::skipJsonWs(line, pos);
    const size_t keyStart = pos;
    if (!detail::scanJsonString(line, pos)) return false;
    const std::string_view rawKey = line.substr(keyStart, pos - keyStart);
    std::string key;
    if (rawKey.find('\\') == std::string_view::npos) {
      key.assign(rawKey.substr(1, rawKey.size() - 2));
    } else {
      const auto parsedKey = nlohmann::json::parse(rawKey, nullptr, false);
      if (!parsedKey.is_string()) return false;
      key = parsedKey.get<std::string>();
    }
    detail::skipJsonWs(line, pos);
    if (pos >= line.size() || line[pos] != ':') return false;
    ++pos;
    detail::skipJsonWs(line, pos);
    const size_t valStart = pos;
    if (!detail::scanJsonValue(line, pos)) return false;
    const std::string_view valSlice = line.substr(valStart, pos - valStart);
    if (key == "procedure") {
      if (valSlice.empty() || valSlice.front() != '"') return false;
      const auto parsed = nlohmann::json::parse(valSlice, nullptr, false);
      if (!parsed.is_string()) return false;
      procedure = parsed.get<std::string>();
      hasProcedure = true;
    } else if (key == "user") {
      if (valSlice.empty() || valSlice.front() != '"') return false;
      const auto parsed = nlohmann::json::parse(valSlice, nullptr, false);
      if (!parsed.is_string()) return false;
      user = parsed.get<std::string>();
    } else if (key == "input") {
      inputJson.assign(valSlice.data(), valSlice.size());
      hasInput = true;
    }
    detail::skipJsonWs(line, pos);
    if (pos >= line.size()) return false;
    if (line[pos] == ',') {
      ++pos;
      continue;
    }
    if (line[pos] == '}') {
      ++pos;
      detail::skipJsonWs(line, pos);
      return pos == line.size() && hasProcedure && hasInput;
    }
    return false;
  }
  return false;
}

// Splices validated single-line `end->json` directly into the NDJSON reply line
// without re-parsing or re-dumping, falling back to compact `Json::dump()` if
// `end->json` contains raw newlines or converting malformed payloads into a
// structured Internal error line so NDJSON framing can never break.
inline std::string formatModuleReply(const std::optional<gr::ModuleEnd>& end, double ms,
                                     std::optional<double> settledMs, std::optional<size_t> heapBytes) {
  auto appendPrefix = [&](std::string& out) {
    out += "{\"ms\":";
    out += nlohmann::json(ms).dump();
    if (settledMs.has_value()) {
      out += ",\"settledMs\":";
      out += nlohmann::json(*settledMs).dump();
    }
    if (heapBytes.has_value()) {
      out += ",\"heapBytes\":";
      out += std::to_string(*heapBytes);
    }
  };

  auto normalizeSingleLinePayload = [](std::string_view raw, std::string& compacted) -> bool {
    if (raw.empty()) {
      compacted = "null";
      return true;
    }
    if (detail::hasRawNul(raw)) return false;
    if (isSingleLineJsonValue(raw)) return true;
    const auto parsed = nlohmann::json::parse(raw, nullptr, /*allow_exceptions=*/false);
    if (parsed.is_discarded()) return false;
    compacted = parsed.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
    return true;
  };

  std::string out;
  out.reserve(160 + (end ? end->json.size() + end->code.size() + end->message.size() : 0));
  appendPrefix(out);
  if (!end) {
    out += ",\"ok\":false,\"code\":\"Internal\",\"message\":\"no end\"}";
    return out;
  }
  if (end->ok) {
    std::string compacted;
    if (!normalizeSingleLinePayload(end->json, compacted)) {
      out += ",\"ok\":false,\"code\":\"Internal\",\"message\":\"the guest returned invalid JSON\",\"error\":null}";
      return out;
    }
    out += ",\"ok\":true,\"value\":";
    out += compacted.empty() ? std::string_view(end->json) : std::string_view(compacted);
    out += '}';
    return out;
  }
  std::string compactedError;
  if (!normalizeSingleLinePayload(end->json, compactedError)) {
    out += ",\"ok\":false,\"code\":\"Internal\",\"message\":\"the guest returned invalid error JSON\",\"error\":null}";
    return out;
  }
  out += ",\"ok\":false,\"code\":";
  out += detail::dumpSafeString(end->code);
  out += ",\"message\":";
  out += detail::dumpSafeString(end->message);
  out += ",\"error\":";
  out += compactedError.empty() ? std::string_view(end->json) : std::string_view(compactedError);
  out += '}';
  return out;
}

}  // namespace gr::json_fast
