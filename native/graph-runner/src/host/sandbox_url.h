// Native C++ WHATWG URL and URLSearchParams bindings for QuickJS contexts.
// Uses ICU UTS #46 (libicuuc, already linked into gr_kernel) for IDNA domain
// encoding, eliminating the 393 KB pure-JS whatwg-url + tr46 bundle.
#pragma once

#include "host/sandbox_text_encoding.h"
#include <quickjs.h>
#include <unicode/uidna.h>
#include <algorithm>
#include <array>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace gr::host::url_native {

struct UrlRecord {
  std::string scheme;
  std::string username;
  std::string password;
  std::optional<std::string> host;
  std::optional<uint16_t> port;
  bool opaquePath = false;
  std::string path;  // When !opaquePath, starts with '/' (or "" for non-special empty path).
  std::optional<std::string> query;     // Without leading '?'.
  std::optional<std::string> fragment;  // Without leading '#'.
};

struct SearchParamsData {
  std::vector<std::pair<std::string, std::string>> list;
  std::weak_ptr<UrlRecord> owner;
};

struct UrlWrapper {
  std::shared_ptr<UrlRecord> record;
  std::shared_ptr<SearchParamsData> params;
  JSValue searchParamsObj = JS_UNDEFINED;
  JSRuntime* runtime = nullptr;
};

struct ParamsWrapper {
  std::shared_ptr<SearchParamsData> data;
};

inline bool isAsciiAlpha(unsigned char c) {
  return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
}
inline bool isAsciiDigit(unsigned char c) {
  return c >= '0' && c <= '9';
}
inline bool isAsciiAlnum(unsigned char c) {
  return isAsciiAlpha(c) || isAsciiDigit(c);
}
inline bool isHexDigit(unsigned char c) {
  return isAsciiDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}
inline int hexVal(unsigned char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return c - 'A' + 10;
}

inline std::optional<uint16_t> defaultPortFor(std::string_view scheme) {
  if (scheme == "http" || scheme == "ws") return 80;
  if (scheme == "https" || scheme == "wss") return 443;
  if (scheme == "ftp") return 21;
  return std::nullopt;
}

inline bool isSpecialScheme(std::string_view scheme) {
  return scheme == "ftp" || scheme == "file" || scheme == "http" ||
         scheme == "https" || scheme == "ws" || scheme == "wss";
}

inline void appendPercentEncoded(std::string& out, uint8_t b) {
  static constexpr char kHex[] = "0123456789ABCDEF";
  out.push_back('%');
  out.push_back(kHex[(static_cast<unsigned>(b) >> 4u) & 0x0Fu]);
  out.push_back(kHex[b & 0x0Fu]);
}

// Percent-encoding predicates per WHATWG URL Standard §1.3.
inline bool inC0Set(uint8_t b) { return b <= 0x1F || b > 0x7E; }
inline bool inFragmentSet(uint8_t b) {
  return inC0Set(b) || b == ' ' || b == '"' || b == '<' || b == '>' || b == '`';
}
inline bool inQuerySet(uint8_t b, bool special) {
  if (inC0Set(b) || b == ' ' || b == '"' || b == '#' || b == '<' || b == '>') return true;
  return special && b == '\'';
}
inline bool inPathSet(uint8_t b) {
  return inFragmentSet(b) || b == '#' || b == '?' || b == '{' || b == '}';
}
inline bool inUserinfoSet(uint8_t b) {
  return inPathSet(b) || b == '/' || b == ':' || b == ';' || b == '=' || b == '@' ||
         (b >= '[' && b <= '^') || b == '|';
}
inline bool inFormUrlencodedSafe(uint8_t b) {
  return isAsciiAlnum(b) || b == '*' || b == '-' || b == '.' || b == '_';
}

inline std::string encodeFormComponent(std::string_view s) {
  std::string out;
  out.reserve(s.size());
  for (unsigned char c : s) {
    if (c == ' ') {
      out.push_back('+');
    } else if (inFormUrlencodedSafe(c)) {
      out.push_back(static_cast<char>(c));
    } else {
      appendPercentEncoded(out, c);
    }
  }
  return out;
}

inline std::string decodeFormComponent(std::string_view s) {
  std::vector<uint8_t> raw;
  raw.reserve(s.size());
  for (size_t i = 0; i < s.size(); ++i) {
    if (s[i] == '+') {
      raw.push_back(' ');
    } else if (s[i] == '%' && i + 2 < s.size() &&
               isHexDigit(static_cast<unsigned char>(s[i + 1])) &&
               isHexDigit(static_cast<unsigned char>(s[i + 2]))) {
      const uint8_t b = static_cast<uint8_t>(
          hexVal(static_cast<unsigned char>(s[i + 1])) * 16 +
          hexVal(static_cast<unsigned char>(s[i + 2])));
      raw.push_back(b);
      i += 2;
    } else {
      raw.push_back(static_cast<uint8_t>(s[i]));
    }
  }
  text_encoding::DecoderState dec;
  dec.kind = text_encoding::EncodingKind::Utf8;
  dec.ignoreBom = true;
  std::string out;
  text_encoding::decodeUtf8(dec, raw.data(), raw.size(), false, out);
  return out;
}

inline std::string percentDecodeRaw(std::string_view s) {
  std::string out;
  out.reserve(s.size());
  for (size_t i = 0; i < s.size(); ++i) {
    if (s[i] == '%' && i + 2 < s.size() &&
        isHexDigit(static_cast<unsigned char>(s[i + 1])) &&
        isHexDigit(static_cast<unsigned char>(s[i + 2]))) {
      out.push_back(
          static_cast<char>(hexVal(static_cast<unsigned char>(s[i + 1])) * 16 +
                            hexVal(static_cast<unsigned char>(s[i + 2]))));
      i += 2;
    } else {
      out.push_back(s[i]);
    }
  }
  return out;
}

template <typename Pred>
inline std::string percentEncodeUtf8(std::string_view s, Pred&& needsEncode) {
  std::string out;
  out.reserve(s.size());
  for (unsigned char c : s) {
    if (needsEncode(c)) {
      appendPercentEncoded(out, c);
    } else {
      out.push_back(static_cast<char>(c));
    }
  }
  return out;
}

inline std::string serializeParams(const std::vector<std::pair<std::string, std::string>>& list) {
  std::string out;
  for (size_t i = 0; i < list.size(); ++i) {
    if (i > 0) out.push_back('&');
    out += encodeFormComponent(list[i].first);
    out.push_back('=');
    out += encodeFormComponent(list[i].second);
  }
  return out;
}

inline void parseParamsString(std::string_view input,
                              std::vector<std::pair<std::string, std::string>>& out) {
  out.clear();
  if (!input.empty() && input.front() == '?') input.remove_prefix(1);
  size_t pos = 0;
  while (pos <= input.size()) {
    size_t amp = input.find('&', pos);
    if (amp == std::string_view::npos) amp = input.size();
    std::string_view piece = input.substr(pos, amp - pos);
    if (!piece.empty()) {
      size_t eq = piece.find('=');
      if (eq == std::string_view::npos) {
        out.emplace_back(decodeFormComponent(piece), std::string{});
      } else {
        out.emplace_back(decodeFormComponent(piece.substr(0, eq)),
                         decodeFormComponent(piece.substr(eq + 1)));
      }
    }
    if (amp == input.size()) break;
    pos = amp + 1;
  }
}

inline void syncParamsToOwner(SearchParamsData& data) {
  if (auto rec = data.owner.lock()) {
    if (data.list.empty()) {
      rec->query = std::nullopt;
    } else {
      rec->query = serializeParams(data.list);
    }
  }
}

// IPv6 parser & RFC 5952 compressor per WHATWG URL Standard §3.5.
inline std::optional<std::string> parseIpv6(std::string_view input) {
  std::array<uint16_t, 8> address{};
  int pieceIndex = 0;
  std::optional<int> compress;
  size_t i = 0;

  if (i < input.size() && input[i] == ':') {
    if (i + 1 >= input.size() || input[i + 1] != ':') return std::nullopt;
    i += 2;
    pieceIndex = 1;
    compress = 1;
  }

  while (i < input.size()) {
    if (pieceIndex == 8) return std::nullopt;
    if (input[i] == ':') {
      if (compress.has_value()) return std::nullopt;
      ++i;
      ++pieceIndex;
      compress = pieceIndex;
      continue;
    }
    uint32_t value = 0;
    int length = 0;
    size_t start = i;
    while (length < 4 && i < input.size() && isHexDigit(static_cast<unsigned char>(input[i]))) {
      value = (value << 4u) | static_cast<uint32_t>(
                                  hexVal(static_cast<unsigned char>(input[i])));
      ++i;
      ++length;
    }
    if (i < input.size() && input[i] == '.') {
      if (length == 0) return std::nullopt;
      i = start;
      if (pieceIndex > 6) return std::nullopt;
      int numbersSeen = 0;
      while (i < input.size()) {
        std::optional<uint32_t> ipv4Piece;
        if (numbersSeen > 0) {
          if (input[i] == '.' && numbersSeen < 4) {
            ++i;
          } else {
            return std::nullopt;
          }
        }
        if (i >= input.size() || !isAsciiDigit(static_cast<unsigned char>(input[i]))) {
          return std::nullopt;
        }
        while (i < input.size() && isAsciiDigit(static_cast<unsigned char>(input[i]))) {
          uint32_t digit = static_cast<uint32_t>(input[i] - '0');
          if (!ipv4Piece.has_value()) {
            ipv4Piece = digit;
          } else if (*ipv4Piece == 0) {
            return std::nullopt;
          } else {
            *ipv4Piece = *ipv4Piece * 10 + digit;
          }
          if (*ipv4Piece > 255) return std::nullopt;
          ++i;
        }
        address[pieceIndex] = static_cast<uint16_t>(
            (static_cast<uint32_t>(address[pieceIndex]) << 8u) | *ipv4Piece);
        ++numbersSeen;
        if (numbersSeen == 2 || numbersSeen == 4) ++pieceIndex;
      }
      if (numbersSeen != 4) return std::nullopt;
      break;
    } else if (i < input.size() && input[i] == ':') {
      ++i;
      if (i >= input.size()) return std::nullopt;
    } else if (i < input.size()) {
      return std::nullopt;
    }
    address[pieceIndex++] = static_cast<uint16_t>(value);
  }

  if (compress.has_value()) {
    int swaps = pieceIndex - *compress;
    pieceIndex = 7;
    while (pieceIndex != 0 && swaps > 0) {
      std::swap(address[pieceIndex], address[*compress + swaps - 1]);
      --pieceIndex;
      --swaps;
    }
  } else if (pieceIndex != 8) {
    return std::nullopt;
  }

  // Find longest run of >1 zeros for :: compression.
  int bestStart = -1;
  int bestLen = 1;
  for (int idx = 0; idx < 8;) {
    if (address[idx] != 0) {
      ++idx;
      continue;
    }
    int end = idx;
    while (end < 8 && address[end] == 0) ++end;
    if (end - idx > bestLen) {
      bestLen = end - idx;
      bestStart = idx;
    }
    idx = end;
  }

  std::string out = "[";
  bool ignore0 = false;
  char buf[8];
  for (int idx = 0; idx < 8; ++idx) {
    if (ignore0 && address[idx] == 0) continue;
    ignore0 = false;
    if (idx == bestStart) {
      out += (idx == 0 ? "::" : ":");
      ignore0 = true;
      continue;
    }
    std::snprintf(buf, sizeof(buf), "%x", address[idx]);
    out += buf;
    if (idx != 7) out.push_back(':');
  }
  out.push_back(']');
  return out;
}

inline bool isForbiddenDomainByte(unsigned char c) {
  return c <= 0x20 || c == '#' || c == '/' || c == ':' || c == '<' || c == '>' ||
         c == '?' || c == '@' || c == '[' || c == '\\' || c == ']' || c == '^' ||
         c == '|' || c == '%' || c == 0x7F;
}

inline std::optional<uint32_t> parseIpv4Number(std::string_view part) {
  if (part.empty()) return std::nullopt;
  int base = 10;
  if (part.size() >= 2 && part[0] == '0' && (part[1] == 'x' || part[1] == 'X')) {
    base = 16;
    part.remove_prefix(2);
  } else if (part.size() >= 2 && part[0] == '0') {
    base = 8;
    part.remove_prefix(1);
  }
  if (part.empty()) return 0u;
  uint64_t val = 0;
  for (unsigned char c : part) {
    int d = -1;
    if ((base == 8 && c >= '0' && c <= '7') || (base == 10 && isAsciiDigit(c)))
      d = c - '0';
    else if (base == 16 && isHexDigit(c)) d = hexVal(c);
    else return std::nullopt;
    val = val * static_cast<uint64_t>(base) + static_cast<uint64_t>(d);
    if (val > 0xFFFFFFFFULL) return std::nullopt;
  }
  return static_cast<uint32_t>(val);
}

inline std::optional<std::string> tryParseIpv4(std::string_view asciiDomain) {
  std::vector<std::string_view> parts;
  size_t pos = 0;
  while (pos <= asciiDomain.size()) {
    size_t dot = asciiDomain.find('.', pos);
    if (dot == std::string_view::npos) dot = asciiDomain.size();
    parts.push_back(asciiDomain.substr(pos, dot - pos));
    if (dot == asciiDomain.size()) break;
    pos = dot + 1;
  }
  if (!parts.empty() && parts.back().empty()) {
    if (parts.size() > 1) parts.pop_back();
    else return std::nullopt;
  }
  if (parts.empty()) {
    return std::nullopt;
  }
  // Determine numeric intent before parsing into a bounded integer. Overflow
  // and invalid octal digits still require an IPv4 error, not a domain fallback.
  const auto last = parts.back();
  const bool decimal = !last.empty() && std::all_of(last.begin(), last.end(), isAsciiDigit);
  const bool hex = last.size() >= 2 && last[0] == '0' && (last[1] == 'x' || last[1] == 'X') &&
                   std::all_of(last.begin() + 2, last.end(), isHexDigit);
  if (!decimal && !hex) {
    return std::nullopt;
  }
  if (parts.size() > 4) {
    return std::string{};
  }

  std::vector<uint32_t> nums;
  nums.reserve(parts.size());
  for (auto p : parts) {
    auto n = parseIpv4Number(p);
    if (!n.has_value()) return std::string{};  // Signal invalid IPv4 error.
    nums.push_back(*n);
  }
  for (size_t i = 0; i + 1 < nums.size(); ++i) {
    if (nums[i] > 255) return std::string{};
  }
  uint64_t maxLast = 1ULL << (8 * (5 - nums.size()));
  if (nums.back() >= maxLast) return std::string{};
  uint32_t ipv4 = nums.back();
  nums.pop_back();
  for (size_t i = 0; i < nums.size(); ++i) {
    ipv4 += nums[i] << (8 * (3 - i));
  }
  char buf[32];
  std::snprintf(buf, sizeof(buf), "%u.%u.%u.%u", (ipv4 >> 24u) & 255u,
                (ipv4 >> 16u) & 255u, (ipv4 >> 8u) & 255u, ipv4 & 255u);
  return std::string(buf);
}

inline std::optional<std::string> parseHost(std::string_view input, bool isOpaque) {
  if (!input.empty() && input.front() == '[') {
    if (input.back() != ']') return std::nullopt;
    return parseIpv6(input.substr(1, input.size() - 2));
  }
  if (isOpaque) {
    for (unsigned char c : input) {
      if (c <= 0x20 || c == '#' || c == '/' || c == ':' || c == '<' || c == '>' ||
          c == '?' || c == '@' || c == '[' || c == '\\' || c == ']' || c == '^' ||
          c == '|' || c == 0x7F) {
        return std::nullopt;
      }
    }
    return percentEncodeUtf8(input, inC0Set);
  }
  if (input.empty()) return std::string{};
  std::string decoded = percentDecodeRaw(input);

  // Fast ASCII path when no non-ASCII bytes and no xn-- prefix.
  bool allAscii = true;
  for (unsigned char c : decoded) {
    if (c >= 0x80) {
      allAscii = false;
      break;
    }
  }

  bool hasAceLabel = false;
  for (size_t i = 0; i + 4 <= decoded.size(); ++i) {
    if ((i == 0 || decoded[i - 1] == '.') && (decoded[i] == 'x' || decoded[i] == 'X') &&
        (decoded[i + 1] == 'n' || decoded[i + 1] == 'N') && decoded[i + 2] == '-' && decoded[i + 3] == '-') {
      hasAceLabel = true;
      break;
    }
  }
  std::string asciiDomain;
  if (allAscii && !hasAceLabel) {
    asciiDomain.reserve(decoded.size());
    for (unsigned char c : decoded) {
      asciiDomain.push_back(static_cast<char>(std::tolower(c)));
    }
  } else {
    UErrorCode err = U_ZERO_ERROR;
    std::unique_ptr<UIDNA, decltype(&uidna_close)> idna(
        uidna_openUTS46(static_cast<uint32_t>(UIDNA_NONTRANSITIONAL_TO_ASCII) |
                           static_cast<uint32_t>(UIDNA_CHECK_BIDI) | static_cast<uint32_t>(UIDNA_CHECK_CONTEXTJ), &err),
        uidna_close);
    if (U_FAILURE(err) || !idna) return std::nullopt;
    UIDNAInfo info = UIDNA_INFO_INITIALIZER;
    char outBuf[1024];
    int32_t outLen = uidna_nameToASCII_UTF8(idna.get(), decoded.data(), static_cast<int32_t>(decoded.size()),
                                            outBuf, sizeof(outBuf), &info, &err);
    if (err == U_BUFFER_OVERFLOW_ERROR && outLen > 0) {
      asciiDomain.resize(static_cast<size_t>(outLen));
      err = U_ZERO_ERROR;
      info = UIDNA_INFO_INITIALIZER;
      outLen = uidna_nameToASCII_UTF8(idna.get(), decoded.data(), static_cast<int32_t>(decoded.size()),
                                      asciiDomain.data(), outLen, &info, &err);
    } else if (outLen > 0 && outLen <= static_cast<int32_t>(sizeof(outBuf))) {
      asciiDomain.assign(outBuf, static_cast<size_t>(outLen));
    }
    constexpr uint32_t ignoredErrors = static_cast<uint32_t>(UIDNA_ERROR_EMPTY_LABEL) | static_cast<uint32_t>(UIDNA_ERROR_LEADING_HYPHEN) |
                                       static_cast<uint32_t>(UIDNA_ERROR_TRAILING_HYPHEN) | static_cast<uint32_t>(UIDNA_ERROR_HYPHEN_3_4) |
                                       static_cast<uint32_t>(UIDNA_ERROR_LABEL_TOO_LONG) | static_cast<uint32_t>(UIDNA_ERROR_DOMAIN_NAME_TOO_LONG);
    if (U_FAILURE(err) || (info.errors & ~ignoredErrors) != 0 || outLen <= 0) {
      return std::nullopt;
    }
  }

  for (unsigned char c : asciiDomain) {
    if (isForbiddenDomainByte(c)) return std::nullopt;
  }

  if (auto ip = tryParseIpv4(asciiDomain)) {
    if (ip->empty()) return std::nullopt;  // Invalid IPv4.
    return ip;
  }
  return asciiDomain;
}

inline std::vector<std::string> normalizePathSegments(const std::vector<std::string>& raw,
                                                      bool isFile) {
  std::vector<std::string> out;
  for (const auto& seg : raw) {
    std::string lower;
    lower.reserve(seg.size());
    for (unsigned char c : seg) lower.push_back(static_cast<char>(std::tolower(c)));
    if (lower == "." || lower == "%2e") {
      continue;
    }
    if (lower == ".." || lower == ".%2e" || lower == "%2e." || lower == "%2e%2e") {
      if (!out.empty()) {
        // Preserve Windows drive letter in file: URLs.
        if (!(isFile && out.size() == 1 && out[0].size() == 2 &&
              isAsciiAlpha(static_cast<unsigned char>(out[0][0])) && out[0][1] == ':')) {
          out.pop_back();
        }
      }
      continue;
    }
    out.push_back(seg);
  }
  return out;
}

inline std::string buildEncodedPath(std::string_view rawPath, bool isFile, bool trailingSlashHint,
                                    const std::string* basePath) {
  std::vector<std::string> segments;
  if (basePath != nullptr) {
    // Split basePath into segments and drop its last segment (filename).
    size_t pos = (!basePath->empty() && (*basePath)[0] == '/') ? 1 : 0;
    while (pos <= basePath->size()) {
      size_t sl = basePath->find('/', pos);
      if (sl == std::string::npos) sl = basePath->size();
      segments.push_back(basePath->substr(pos, sl - pos));
      if (sl == basePath->size()) break;
      pos = sl + 1;
    }
    if (!segments.empty()) segments.pop_back();
  }

  bool endsWithDot = false;
  if (!rawPath.empty()) {
    size_t pos = 0;
    while (pos <= rawPath.size()) {
      size_t sl = rawPath.find('/', pos);
      if (sl == std::string_view::npos) sl = rawPath.size();
      std::string seg = percentEncodeUtf8(rawPath.substr(pos, sl - pos), inPathSet);
      std::string lower;
      for (unsigned char c : seg) lower.push_back(static_cast<char>(std::tolower(c)));
      const bool isDot = (lower == "." || lower == "%2e");
      const bool isDotDot =
          (lower == ".." || lower == ".%2e" || lower == "%2e." || lower == "%2e%2e");
      if (sl == rawPath.size()) endsWithDot = isDot || isDotDot;
      segments.push_back(std::move(seg));
      if (sl == rawPath.size()) break;
      pos = sl + 1;
    }
  }

  auto normalized = normalizePathSegments(segments, isFile);
  if (isFile && !normalized.empty() && normalized[0].size() == 2 &&
      isAsciiAlpha(static_cast<unsigned char>(normalized[0][0])) &&
      normalized[0][1] == '|') {
    normalized[0][1] = ':';
  }
  std::string out;
  for (const auto& s : normalized) {
    out.push_back('/');
    out += s;
  }
  if (out.empty()) {
    out = "/";
  } else if ((trailingSlashHint || endsWithDot) && out.back() != '/') {
    out.push_back('/');
  }
  return out;
}

inline std::string stripTabsNewlinesAndTrim(std::string_view raw) {
  size_t start = 0;
  size_t end = raw.size();
  while (start < end && static_cast<unsigned char>(raw[start]) <= 0x20) ++start;
  while (end > start && static_cast<unsigned char>(raw[end - 1]) <= 0x20) --end;
  std::string out;
  out.reserve(end - start);
  for (size_t i = start; i < end; ++i) {
    char c = raw[i];
    if (c == '\t' || c == '\n' || c == '\r') continue;
    out.push_back(c);
  }
  return out;
}

inline bool parseAuthority(std::string_view auth, bool special, UrlRecord& rec) {
  // Split userinfo@hostport using the LAST '@'.
  size_t at = auth.rfind('@');
  std::string_view hostport = auth;
  if (at != std::string_view::npos) {
    std::string_view userinfo = auth.substr(0, at);
    hostport = auth.substr(at + 1);
    size_t colon = userinfo.find(':');
    if (colon == std::string_view::npos) {
      rec.username = percentEncodeUtf8(userinfo, inUserinfoSet);
    } else {
      rec.username = percentEncodeUtf8(userinfo.substr(0, colon), inUserinfoSet);
      rec.password = percentEncodeUtf8(userinfo.substr(colon + 1), inUserinfoSet);
    }
  }

  std::string_view hostView = hostport;
  std::string_view portView;
  bool hasPort = false;
  if (!hostport.empty() && hostport.front() == '[') {
    size_t close = hostport.find(']');
    if (close == std::string_view::npos) return false;
    hostView = hostport.substr(0, close + 1);
    if (close + 1 < hostport.size()) {
      if (hostport[close + 1] != ':') return false;
      portView = hostport.substr(close + 2);
      hasPort = true;
    }
  } else {
    size_t colon = hostport.rfind(':');
    if (colon != std::string_view::npos) {
      hostView = hostport.substr(0, colon);
      portView = hostport.substr(colon + 1);
      hasPort = true;
    }
  }

  if (special && rec.scheme != "file" && hostView.empty()) return false;
  auto parsedHost = parseHost(hostView, !special);
  if (!parsedHost.has_value()) return false;
  rec.host = std::move(*parsedHost);

  if (hasPort && !portView.empty()) {
    uint32_t portNum = 0;
    for (unsigned char c : portView) {
      if (!isAsciiDigit(c)) return false;
      portNum = portNum * 10 + static_cast<uint32_t>(c - '0');
      if (portNum > 65535) return false;
    }
    auto defPort = defaultPortFor(rec.scheme);
    if (defPort.has_value() && *defPort == static_cast<uint16_t>(portNum)) {
      rec.port = std::nullopt;
    } else {
      rec.port = static_cast<uint16_t>(portNum);
    }
  }
  return true;
}

inline std::optional<UrlRecord> parseUrl(std::string_view rawInput,
                                         const UrlRecord* base = nullptr) {
  std::string input = stripTabsNewlinesAndTrim(rawInput);

  // Detect leading scheme: ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ) ":"
  std::string scheme;
  size_t schemeEnd = std::string::npos;
  if (!input.empty() && isAsciiAlpha(static_cast<unsigned char>(input[0]))) {
    size_t i = 1;
    while (i < input.size()) {
      unsigned char c = static_cast<unsigned char>(input[i]);
      if (c == ':') {
        schemeEnd = i;
        break;
      }
      if (!isAsciiAlnum(c) && c != '+' && c != '-' && c != '.') break;
      ++i;
    }
    if (schemeEnd != std::string::npos) {
      scheme.reserve(schemeEnd);
      for (size_t k = 0; k < schemeEnd; ++k) {
        scheme.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(input[k]))));
      }
    }
  }

  if (schemeEnd != std::string::npos && base && scheme == base->scheme && isSpecialScheme(scheme)) {
    const auto rest = std::string_view(input).substr(schemeEnd + 1);
    const auto slash = [](char c) { return c == '/' || c == '\\'; };
    const bool fileDrive = scheme == "file" && rest.size() >= 2 &&
                           isAsciiAlpha(static_cast<unsigned char>(rest[0])) &&
                           (rest[1] == ':' || rest[1] == '|') &&
                           (rest.size() == 2 || slash(rest[2]) ||
                            rest[2] == '?' || rest[2] == '#');
    if (!fileDrive && (rest.size() < 2 || !slash(rest[0]) || !slash(rest[1]))) {
      input.erase(0, schemeEnd + 1);
      schemeEnd = std::string::npos;
    }
  }
  UrlRecord rec;
  if (schemeEnd == std::string::npos) {
    // Relative URL — requires base.
    if (!base) return std::nullopt;
    if (base->opaquePath && !input.empty() && input[0] != '#') return std::nullopt;

    rec = *base;
    rec.fragment = std::nullopt;

    std::string_view rest(input);
    // Split #fragment
    if (size_t hash = rest.find('#'); hash != std::string_view::npos) {
      rec.fragment = percentEncodeUtf8(rest.substr(hash + 1), inFragmentSet);
      rest = rest.substr(0, hash);
    }
    if (rest.empty()) return rec;

    const bool special = isSpecialScheme(rec.scheme);
    // Protocol-relative `//host/path`
    if (rest.size() >= 2 && (rest[0] == '/' || (special && rest[0] == '\\')) &&
        (rest[1] == '/' || (special && rest[1] == '\\'))) {
      rest.remove_prefix(2);
      rec.username.clear();
      rec.password.clear();
      rec.host = std::nullopt;
      rec.port = std::nullopt;
      rec.query = std::nullopt;
      if (size_t q = rest.find('?'); q != std::string_view::npos) {
        rec.query = percentEncodeUtf8(rest.substr(q + 1),
                                      [special](uint8_t b) { return inQuerySet(b, special); });
        rest = rest.substr(0, q);
      }
      size_t slash = special ? rest.find_first_of("/\\") : rest.find('/');
      std::string_view auth = slash == std::string_view::npos ? rest : rest.substr(0, slash);
      std::string_view pathPart =
          slash == std::string_view::npos ? std::string_view{} : rest.substr(slash + 1);
      if (!parseAuthority(auth, special, rec)) return std::nullopt;
      std::string normalizedSlashes(pathPart);
      if (special) std::replace(normalizedSlashes.begin(), normalizedSlashes.end(), '\\', '/');
      rec.path = buildEncodedPath(normalizedSlashes, rec.scheme == "file",
                                  !normalizedSlashes.empty() && normalizedSlashes.back() == '/',
                                  nullptr);
      return rec;
    }

    if (rest[0] == '?') {
      rec.query = percentEncodeUtf8(rest.substr(1),
                                    [special](uint8_t b) { return inQuerySet(b, special); });
      return rec;
    }

    rec.query = std::nullopt;
    if (size_t q = rest.find('?'); q != std::string_view::npos) {
      rec.query = percentEncodeUtf8(rest.substr(q + 1),
                                    [special](uint8_t b) { return inQuerySet(b, special); });
      rest = rest.substr(0, q);
    }

    std::string rel(rest);
    if (special) std::replace(rel.begin(), rel.end(), '\\', '/');
    const bool absolute = !rel.empty() && rel[0] == '/';
    std::string_view pathView = absolute ? std::string_view(rel).substr(1) : std::string_view(rel);
    const bool trailingSlash = !rel.empty() && rel.back() == '/';
    rec.path = buildEncodedPath(pathView, rec.scheme == "file", trailingSlash,
                                absolute ? nullptr : &base->path);
    return rec;
  }

  // Absolute URL with scheme.
  rec.scheme = scheme;
  const bool special = isSpecialScheme(scheme);
  std::string_view rest = std::string_view(input).substr(schemeEnd + 1);

  if (size_t hash = rest.find('#'); hash != std::string_view::npos) {
    rec.fragment = percentEncodeUtf8(rest.substr(hash + 1), inFragmentSet);
    rest = rest.substr(0, hash);
  }
  if (size_t q = rest.find('?'); q != std::string_view::npos) {
    rec.query = percentEncodeUtf8(rest.substr(q + 1),
                                  [special](uint8_t b) { return inQuerySet(b, special); });
    rest = rest.substr(0, q);
  }

  if (scheme == "file") {
    std::string s(rest);
    std::replace(s.begin(), s.end(), '\\', '/');
    std::string_view v(s);
    if (v.starts_with("//")) {
      v.remove_prefix(2);
      size_t slash = v.find('/');
      std::string_view hostPart = slash == std::string_view::npos ? v : v.substr(0, slash);
      std::string_view pathPart =
          slash == std::string_view::npos ? std::string_view{} : v.substr(slash + 1);
      if (hostPart.empty() || hostPart == "localhost") {
        rec.host = std::string{};
      } else {
        auto h = parseHost(hostPart, false);
        if (!h.has_value()) return std::nullopt;
        rec.host = std::move(*h);
      }
      rec.path = buildEncodedPath(pathPart, true, !pathPart.empty() && pathPart.back() == '/',
                                  nullptr);
    } else {
      rec.host = std::string{};
      // A file drive replaces the base path while retaining its host.
      if (base && base->scheme == "file") {
        rec.host = base->host;
      }
      if (v.starts_with("/")) v.remove_prefix(1);
      rec.path = buildEncodedPath(v, true, !v.empty() && v.back() == '/', nullptr);
    }
    return rec;
  }

  if (special) {
    // Strip leading '/' or '\' slashes (WHATWG special authority ignore slashes).
    while (!rest.empty() && (rest[0] == '/' || rest[0] == '\\')) rest.remove_prefix(1);
    size_t slash = rest.find_first_of("/\\");
    std::string_view auth = slash == std::string_view::npos ? rest : rest.substr(0, slash);
    std::string_view pathPart =
        slash == std::string_view::npos ? std::string_view{} : rest.substr(slash + 1);
    if (!parseAuthority(auth, true, rec)) return std::nullopt;
    std::string p(pathPart);
    std::replace(p.begin(), p.end(), '\\', '/');
    rec.path = buildEncodedPath(p, false, !p.empty() && p.back() == '/', nullptr);
    return rec;
  }

  // Non-special scheme.
  if (rest.starts_with("//")) {
    rest.remove_prefix(2);
    size_t slash = rest.find('/');
    std::string_view auth = slash == std::string_view::npos ? rest : rest.substr(0, slash);
    std::string_view pathPart =
        slash == std::string_view::npos ? std::string_view{} : rest.substr(slash + 1);
    if (!parseAuthority(auth, false, rec)) return std::nullopt;
    if (slash != std::string_view::npos) {
      rec.path = buildEncodedPath(pathPart, false, !pathPart.empty() && pathPart.back() == '/',
                                  nullptr);
    }
  } else {
    rec.opaquePath = true;
    rec.path = percentEncodeUtf8(rest, inC0Set);
  }
  return rec;
}

inline std::string serializeHostPort(const UrlRecord& rec) {
  if (!rec.host.has_value()) return {};
  std::string out = *rec.host;
  if (rec.port.has_value()) {
    out.push_back(':');
    out += std::to_string(*rec.port);
  }
  return out;
}

inline std::string serializeHref(const UrlRecord& rec) {
  std::string out = rec.scheme + ":";
  if (rec.host.has_value()) {
    out += "//";
    if (!rec.username.empty() || !rec.password.empty()) {
      out += rec.username;
      if (!rec.password.empty()) {
        out.push_back(':');
        out += rec.password;
      }
      out.push_back('@');
    }
    out += *rec.host;
    if (rec.port.has_value()) {
      out.push_back(':');
      out += std::to_string(*rec.port);
    }
  }
  out += rec.path;
  if (rec.query.has_value()) {
    out.push_back('?');
    out += *rec.query;
  }
  if (rec.fragment.has_value()) {
    out.push_back('#');
    out += *rec.fragment;
  }
  return out;
}

inline std::string serializeOrigin(const UrlRecord& rec) {
  if (rec.scheme == "http" || rec.scheme == "https" || rec.scheme == "ws" ||
      rec.scheme == "wss" || rec.scheme == "ftp") {
    return rec.scheme + "://" + serializeHostPort(rec);
  }
  return "null";
}

// ---------------------------------------------------------------------------
// QuickJS bindings
// ---------------------------------------------------------------------------

inline std::string jsToString(JSContext* ctx, JSValueConst val, bool& ok) {
  ok = false;
  if (JS_IsException(val)) {
    return {};
  }
  const auto freeString = [ctx](const char* text) { JS_FreeCString(ctx, text); };
  size_t len = 0;
  std::unique_ptr<const char, decltype(freeString)> text(JS_ToCStringLen(ctx, &len, val), freeString);
  if (!text) {
    return {};
  }
  std::string out(text.get(), len);
  ok = true;
  return out;
}

inline void paramsFinalizer(JSRuntime*, JSValue val) {
  std::unique_ptr<ParamsWrapper> owner(static_cast<ParamsWrapper*>(JS_GetOpaque(val, JS_GetClassID(val))));
}

inline void urlFinalizer(JSRuntime* rt, JSValue val) {
  std::unique_ptr<UrlWrapper> w(
      static_cast<UrlWrapper *>(JS_GetOpaque(val, JS_GetClassID(val))));
  if (w) {
    if (!JS_IsUndefined(w->searchParamsObj)) {
      JS_FreeValueRT(rt, w->searchParamsObj);
    }
  }
}

inline void urlGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  auto* w = static_cast<UrlWrapper*>(JS_GetOpaque(val, JS_GetClassID(val)));
  if (w && !JS_IsUndefined(w->searchParamsObj)) {
    JS_MarkValue(rt, w->searchParamsObj, markFunc);
  }
}

inline ParamsWrapper* requireParams(JSContext* ctx, JSValueConst thisVal, int magic) {
  return static_cast<ParamsWrapper*>(
      JS_GetOpaque2(ctx, thisVal, static_cast<JSClassID>(magic)));
}

inline UrlWrapper* requireUrl(JSContext* ctx, JSValueConst thisVal, int magic) {
  return static_cast<UrlWrapper*>(
      JS_GetOpaque2(ctx, thisVal, static_cast<JSClassID>(magic)));
}

inline JSValue paramsCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv,
                          int magic) {
  try {
    if (JS_IsUndefined(newTarget)) {
      return JS_ThrowTypeError(ctx, "URLSearchParams constructor requires 'new'");
    }
    const auto classId = static_cast<JSClassID>(magic);
    // URL and its URLSearchParams wrapper can independently retain these pairs.
    auto data = std::make_shared<SearchParamsData>();
    if (argc >= 1 && !JS_IsUndefined(argv[0])) {
      if (auto* other = static_cast<ParamsWrapper*>(JS_GetOpaque(argv[0], classId))) {
        data->list = other->data->list;
      } else if (JS_IsObject(argv[0])) {
        QuickJsValueOwner global(ctx, JS_GetGlobalObject(ctx));
        QuickJsValueOwner symbol(ctx, JS_GetPropertyStr(ctx, global.get(), "Symbol"));
        if (JS_IsException(symbol.get())) {
          return JS_EXCEPTION;
        }
        QuickJsValueOwner iteratorSymbol(ctx, JS_GetPropertyStr(ctx, symbol.get(), "iterator"));
        if (JS_IsException(iteratorSymbol.get())) {
          return JS_EXCEPTION;
        }
        // Thread affinity: owning context thread only.
        struct AtomOwner {
          AtomOwner(JSContext* context, JSAtom key) : ctx(context), atom(key) {}
          AtomOwner(const AtomOwner&) = delete;
          AtomOwner& operator=(const AtomOwner&) = delete;
          AtomOwner(AtomOwner&&) = delete;
          AtomOwner& operator=(AtomOwner&&) = delete;
          JSContext* ctx;
          JSAtom atom;
          ~AtomOwner() { JS_FreeAtom(ctx, atom); }
        } iteratorKey{ctx, JS_ValueToAtom(ctx, iteratorSymbol.get())};
        if (JS_HasException(ctx)) {
          return JS_EXCEPTION;
        }
        QuickJsValueOwner iteratorFn(ctx, JS_GetProperty(ctx, argv[0], iteratorKey.atom));
        if (JS_IsException(iteratorFn.get())) {
          return JS_EXCEPTION;
        }
        if (JS_IsFunction(ctx, iteratorFn.get())) {
          QuickJsValueOwner iterator(ctx, JS_Call(ctx, iteratorFn.get(), argv[0], 0, nullptr));
          if (JS_IsException(iterator.get())) {
            return JS_EXCEPTION;
          }
          QuickJsValueOwner next(ctx, JS_GetPropertyStr(ctx, iterator.get(), "next"));
          if (JS_IsException(next.get())) {
            return JS_EXCEPTION;
          }
          for (;;) {
            QuickJsValueOwner step(ctx, JS_Call(ctx, next.get(), iterator.get(), 0, nullptr));
            if (JS_IsException(step.get())) {
              return JS_EXCEPTION;
            }
            QuickJsValueOwner done(ctx, JS_GetPropertyStr(ctx, step.get(), "done"));
            if (JS_IsException(done.get())) {
              return JS_EXCEPTION;
            }
            if (JS_ToBool(ctx, done.get()) > 0) {
              break;
            }
            QuickJsValueOwner pair(ctx, JS_GetPropertyStr(ctx, step.get(), "value"));
            if (JS_IsException(pair.get())) {
              return JS_EXCEPTION;
            }
            QuickJsValueOwner key(ctx, JS_GetPropertyUint32(ctx, pair.get(), 0));
            if (JS_IsException(key.get())) {
              return JS_EXCEPTION;
            }
            QuickJsValueOwner value(ctx, JS_GetPropertyUint32(ctx, pair.get(), 1));
            if (JS_IsException(value.get())) {
              return JS_EXCEPTION;
            }
            int64_t length = 0;
            if (JS_GetLength(ctx, pair.get(), &length) < 0) {
              return JS_EXCEPTION;
            }
            if (length != 2) {
              return JS_ThrowTypeError(ctx, "URLSearchParams pair must have length 2");
            }
            bool ok = false;
            auto k = jsToString(ctx, key.get(), ok);
            if (!ok) {
              return JS_EXCEPTION;
            }
            auto v = jsToString(ctx, value.get(), ok);
            if (!ok) {
              return JS_EXCEPTION;
            }
            data->list.emplace_back(std::move(k), std::move(v));
          }
        } else {
          // Thread affinity: owning context thread only. Owns the enumeration.
          struct Properties {
            explicit Properties(JSContext* context) : ctx(context) {}
            Properties(const Properties&) = delete;
            Properties& operator=(const Properties&) = delete;
            Properties(Properties&&) = delete;
            Properties& operator=(Properties&&) = delete;
            JSContext* ctx;
            JSPropertyEnum* props = nullptr;
            uint32_t count = 0;
            ~Properties() { JS_FreePropertyEnum(ctx, props, count); }
          } properties{ctx};
          if (JS_GetOwnPropertyNames(ctx, &properties.props, &properties.count, argv[0],
                                     kQuickJsEnumerableStrings) < 0) {
            return JS_EXCEPTION;
          }
          for (uint32_t i = 0; i < properties.count; ++i) {
            QuickJsValueOwner key(ctx, JS_AtomToString(ctx, properties.props[i].atom));
            if (JS_IsException(key.get())) {
              return JS_EXCEPTION;
            }
            QuickJsValueOwner value(ctx, JS_GetProperty(ctx, argv[0], properties.props[i].atom));
            if (JS_IsException(value.get())) {
              return JS_EXCEPTION;
            }
            bool ok = false;
            auto k = jsToString(ctx, key.get(), ok);
            if (!ok) {
              return JS_EXCEPTION;
            }
            auto v = jsToString(ctx, value.get(), ok);
            if (!ok) {
              return JS_EXCEPTION;
            }
            data->list.emplace_back(std::move(k), std::move(v));
          }
        }
      } else {
        bool ok = false;
        auto text = jsToString(ctx, argv[0], ok);
        if (!ok) {
          return JS_EXCEPTION;
        }
        parseParamsString(text, data->list);
      }
    }
    QuickJsValueOwner proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
    if (JS_IsException(proto.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner object(ctx, JS_NewObjectProtoClass(ctx, proto.get(), classId));
    if (JS_IsException(object.get())) {
      return JS_EXCEPTION;
    }
    auto wrapper = std::make_unique<ParamsWrapper>();
    wrapper->data = std::move(data);
    JS_SetOpaque(object.get(), wrapper.release());
    return object.release();
  } catch (const std::bad_alloc&) {
    return JS_ThrowOutOfMemory(ctx);
  }
}

inline JSValue paramsGet(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                         int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  if (argc < 1) return JS_ThrowTypeError(ctx, "URLSearchParams.get requires 1 argument");
  bool ok = false;
  std::string name = jsToString(ctx, argv[0], ok);
  if (!ok) return JS_EXCEPTION;
  for (const auto& [k, v] : w->data->list) {
    if (k == name) return JS_NewStringLen(ctx, v.data(), v.size());
  }
  return JS_NULL;
}

inline JSValue paramsGetAll(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                            int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  if (argc < 1) return JS_ThrowTypeError(ctx, "URLSearchParams.getAll requires 1 argument");
  bool ok = false;
  std::string name = jsToString(ctx, argv[0], ok);
  if (!ok) return JS_EXCEPTION;
  JSValue arr = JS_NewArray(ctx);
  uint32_t idx = 0;
  for (const auto& [k, v] : w->data->list) {
    if (k == name) {
      JS_SetPropertyUint32(ctx, arr, idx++, JS_NewStringLen(ctx, v.data(), v.size()));
    }
  }
  return arr;
}

inline JSValue paramsHas(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                         int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  if (argc < 1) return JS_ThrowTypeError(ctx, "URLSearchParams.has requires 1 argument");
  bool ok = false;
  std::string name = jsToString(ctx, argv[0], ok);
  if (!ok) return JS_EXCEPTION;
  const bool checkValue = argc >= 2 && !JS_IsUndefined(argv[1]);
  std::string val;
  if (checkValue) {
    val = jsToString(ctx, argv[1], ok);
    if (!ok) return JS_EXCEPTION;
  }
  for (const auto& [k, v] : w->data->list) {
    if (k == name && (!checkValue || v == val)) return JS_TRUE;
  }
  return JS_FALSE;
}

inline JSValue paramsAppend(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                            int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  if (argc < 2) return JS_ThrowTypeError(ctx, "URLSearchParams.append requires 2 arguments");
  bool ok1 = false, ok2 = false;
  std::string name = jsToString(ctx, argv[0], ok1);
  std::string val = jsToString(ctx, argv[1], ok2);
  if (!ok1 || !ok2) return JS_EXCEPTION;
  w->data->list.emplace_back(std::move(name), std::move(val));
  syncParamsToOwner(*w->data);
  return JS_UNDEFINED;
}

inline JSValue paramsSet(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                         int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  if (argc < 2) return JS_ThrowTypeError(ctx, "URLSearchParams.set requires 2 arguments");
  bool ok1 = false, ok2 = false;
  std::string name = jsToString(ctx, argv[0], ok1);
  std::string val = jsToString(ctx, argv[1], ok2);
  if (!ok1 || !ok2) return JS_EXCEPTION;
  bool found = false;
  std::vector<std::pair<std::string, std::string>> next;
  next.reserve(w->data->list.size() + 1);
  for (auto& kv : w->data->list) {
    if (kv.first == name) {
      if (!found) {
        next.emplace_back(name, val);
        found = true;
      }
    } else {
      next.push_back(std::move(kv));
    }
  }
  if (!found) next.emplace_back(std::move(name), std::move(val));
  w->data->list = std::move(next);
  syncParamsToOwner(*w->data);
  return JS_UNDEFINED;
}

inline JSValue paramsDelete(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                            int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  if (argc < 1) return JS_ThrowTypeError(ctx, "URLSearchParams.delete requires 1 argument");
  bool ok = false;
  std::string name = jsToString(ctx, argv[0], ok);
  if (!ok) return JS_EXCEPTION;
  const bool checkValue = argc >= 2 && !JS_IsUndefined(argv[1]);
  std::string val;
  if (checkValue) {
    val = jsToString(ctx, argv[1], ok);
    if (!ok) return JS_EXCEPTION;
  }
  auto& list = w->data->list;
  list.erase(std::remove_if(list.begin(), list.end(),
                            [&](const auto& kv) {
                              return kv.first == name && (!checkValue || kv.second == val);
                            }),
             list.end());
  syncParamsToOwner(*w->data);
  return JS_UNDEFINED;
}

// Thread affinity: caller thread only. Borrows a key for one comparison.
struct Utf16KeyCursor {
  std::string_view bytes;
  uint16_t trailing = 0;
  bool empty() const { return bytes.empty() && trailing == 0; }
  uint16_t next() {
    if (trailing) {
      const auto unit = trailing;
      trailing = 0;
      return unit;
    }
    const auto lead = static_cast<uint8_t>(bytes.front());
    const size_t count = lead < 0x80 ? 1 : lead < 0xE0 ? 2 : lead < 0xF0 ? 3 : 4;
    uint32_t cp = static_cast<uint32_t>(lead) & (count == 1 ? 0x7Fu : count == 2 ? 0x1Fu : count == 3 ? 0x0Fu : 0x07u);
    for (size_t i = 1; i < count && i < bytes.size(); ++i) {
      cp = (cp << 6u) | (static_cast<uint32_t>(static_cast<uint8_t>(bytes[i])) & 0x3Fu);
    }
    bytes.remove_prefix(std::min(count, bytes.size()));
    if (cp < 0x10000u) {
      return static_cast<uint16_t>(cp);
    }
    cp -= 0x10000u;
    trailing = static_cast<uint16_t>(0xDC00u + (cp & 0x3FFu));
    return static_cast<uint16_t>(0xD800u + (cp >> 10u));
  }
};

inline bool utf16KeyLess(std::string_view a, std::string_view b) {
  Utf16KeyCursor left{a}, right{b};
  while (!left.empty() && !right.empty()) {
    const auto x = left.next(), y = right.next();
    if (x != y) {
      return x < y;
    }
  }
  return left.empty() && !right.empty();
}

inline JSValue paramsSort(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  std::stable_sort(w->data->list.begin(), w->data->list.end(),
                   [](const auto& a, const auto& b) { return utf16KeyLess(a.first, b.first); });
  syncParamsToOwner(*w->data);
  return JS_UNDEFINED;
}

inline JSValue paramsToString(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  std::string s = serializeParams(w->data->list);
  return JS_NewStringLen(ctx, s.data(), s.size());
}

inline JSValue paramsSize(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  return JS_NewInt64(ctx, static_cast<int64_t>(w->data->list.size()));
}

inline JSValue paramsForEach(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                             int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  if (argc < 1 || !JS_IsFunction(ctx, argv[0])) {
    return JS_ThrowTypeError(ctx, "URLSearchParams.forEach callback must be a function");
  }
  JSValueConst thisArg = argc >= 2 ? argv[1] : JS_UNDEFINED;
  auto snapshot = w->data->list;
  for (const auto& [k, v] : snapshot) {
    JSValue args[3] = {
        JS_NewStringLen(ctx, v.data(), v.size()),
        JS_NewStringLen(ctx, k.data(), k.size()),
        JS_DupValue(ctx, thisVal),
    };
    JSValue res = JS_Call(ctx, argv[0], thisArg, 3, args);
    for (auto& a : args) JS_FreeValue(ctx, a);
    if (JS_IsException(res)) return JS_EXCEPTION;
    JS_FreeValue(ctx, res);
  }
  return JS_UNDEFINED;
}

inline JSValue makeArrayIterator(JSContext* ctx, JSValue arr) {
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue sym = JS_GetPropertyStr(ctx, global, "Symbol");
  JSValue iterSym = JS_GetPropertyStr(ctx, sym, "iterator");
  JS_FreeValue(ctx, sym);
  JS_FreeValue(ctx, global);
  JSAtom iterAtom = JS_ValueToAtom(ctx, iterSym);
  JS_FreeValue(ctx, iterSym);
  JSValue iterFn = JS_GetProperty(ctx, arr, iterAtom);
  JS_FreeAtom(ctx, iterAtom);
  JSValue iter = JS_Call(ctx, iterFn, arr, 0, nullptr);
  JS_FreeValue(ctx, iterFn);
  JS_FreeValue(ctx, arr);
  return iter;
}

inline JSValue paramsEntries(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  JSValue arr = JS_NewArray(ctx);
  uint32_t idx = 0;
  for (const auto& [k, v] : w->data->list) {
    JSValue pair = JS_NewArray(ctx);
    JS_SetPropertyUint32(ctx, pair, 0, JS_NewStringLen(ctx, k.data(), k.size()));
    JS_SetPropertyUint32(ctx, pair, 1, JS_NewStringLen(ctx, v.data(), v.size()));
    JS_SetPropertyUint32(ctx, arr, idx++, pair);
  }
  return makeArrayIterator(ctx, arr);
}

inline JSValue paramsKeys(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  JSValue arr = JS_NewArray(ctx);
  uint32_t idx = 0;
  for (const auto& [k, _] : w->data->list) {
    JS_SetPropertyUint32(ctx, arr, idx++, JS_NewStringLen(ctx, k.data(), k.size()));
  }
  return makeArrayIterator(ctx, arr);
}

inline JSValue paramsValues(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireParams(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  JSValue arr = JS_NewArray(ctx);
  uint32_t idx = 0;
  for (const auto& [_, v] : w->data->list) {
    JS_SetPropertyUint32(ctx, arr, idx++, JS_NewStringLen(ctx, v.data(), v.size()));
  }
  return makeArrayIterator(ctx, arr);
}

inline JSValue createUrlObject(JSContext* ctx, JSValueConst proto, JSClassID urlClassId,
                               JSClassID paramsClassId, UrlRecord rec) {
  JSValue obj = JS_NewObjectProtoClass(ctx, proto, urlClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;

  auto sharedRec = std::make_shared<UrlRecord>(std::move(rec));
  auto sharedParams = std::make_shared<SearchParamsData>();
  sharedParams->owner = sharedRec;
  if (const auto& query = sharedRec->query; query.has_value()) {
    parseParamsString(*query, sharedParams->list);
  }

  JSValue paramsObj = JS_NewObjectClass(ctx, static_cast<int>(paramsClassId));
  if (JS_IsException(paramsObj)) {
    JS_FreeValue(ctx, obj);
    return JS_EXCEPTION;
  }
  auto paramsOwner =
      std::make_unique<ParamsWrapper>(ParamsWrapper{sharedParams});
  JS_SetOpaque(paramsObj, paramsOwner.release());

  auto wrapper = std::make_unique<UrlWrapper>(
      UrlWrapper{std::move(sharedRec), std::move(sharedParams), paramsObj,
                 JS_GetRuntime(ctx)});
  JS_SetOpaque(obj, wrapper.release());
  return obj;
}

inline bool parseUrlArgs(JSContext* ctx, int argc, JSValueConst* argv, UrlRecord& out,
                         std::string& errMsg) {
  if (argc < 1) {
    errMsg = "URL requires at least 1 argument";
    return false;
  }
  bool ok = false;
  std::string input = jsToString(ctx, argv[0], ok);
  if (!ok) return false;

  std::optional<UrlRecord> baseRec;
  if (argc >= 2 && !JS_IsUndefined(argv[1])) {
    std::string baseStr = jsToString(ctx, argv[1], ok);
    if (!ok) return false;
    baseRec = parseUrl(baseStr, nullptr);
    if (!baseRec.has_value()) {
      errMsg = "Invalid base URL: " + baseStr;
      return false;
    }
  }
  auto parsed = parseUrl(input, baseRec.has_value() ? &(*baseRec) : nullptr);
  if (!parsed.has_value()) {
    errMsg = "Invalid URL: " + input;
    return false;
  }
  out = std::move(*parsed);
  return true;
}

inline JSValue urlCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv,
                       int magic) {
  if (JS_IsUndefined(newTarget)) {
    return JS_ThrowTypeError(ctx, "URL constructor requires 'new'");
  }
  const auto urlClassId = static_cast<JSClassID>(magic);
  // install() reserves these adjacent class IDs before any guest callbacks.
  const auto paramsClassId = urlClassId - 1;

  UrlRecord rec;
  std::string errMsg;
  if (!parseUrlArgs(ctx, argc, argv, rec, errMsg)) {
    if (JS_HasException(ctx)) return JS_EXCEPTION;
    return JS_ThrowTypeError(ctx, "%s", errMsg.c_str());
  }
  JSValue proto = JS_GetPropertyStr(ctx, newTarget, "prototype");
  if (JS_IsException(proto)) return JS_EXCEPTION;
  JSValue obj = createUrlObject(ctx, proto, static_cast<JSClassID>(urlClassId),
                                static_cast<JSClassID>(paramsClassId), std::move(rec));
  JS_FreeValue(ctx, proto);
  return obj;
}

inline JSValue urlCanParse(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  UrlRecord rec;
  std::string errMsg;
  const bool ok = parseUrlArgs(ctx, argc, argv, rec, errMsg);
  if (JS_HasException(ctx)) return JS_EXCEPTION;
  return JS_NewBool(ctx, ok);
}

inline JSValue urlParseStatic(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                              int, JSValue* funcData) {
  uint32_t urlClassId = 0;
  uint32_t paramsClassId = 0;
  JS_ToUint32(ctx, &urlClassId, funcData[0]);
  JS_ToUint32(ctx, &paramsClassId, funcData[1]);

  UrlRecord rec;
  std::string errMsg;
  if (!parseUrlArgs(ctx, argc, argv, rec, errMsg)) {
    if (JS_HasException(ctx)) return JS_EXCEPTION;
    return JS_NULL;
  }
  JSValue proto = JS_GetClassProto(ctx, static_cast<JSClassID>(urlClassId));
  if (JS_IsException(proto)) {
    return JS_EXCEPTION;
  }
  JSValue obj = createUrlObject(ctx, proto, static_cast<JSClassID>(urlClassId),
                                static_cast<JSClassID>(paramsClassId), std::move(rec));
  JS_FreeValue(ctx, proto);
  return obj;
}

inline JSValue urlGetHref(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  std::string s = serializeHref(*w->record);
  return JS_NewStringLen(ctx, s.data(), s.size());
}

inline JSValue urlSetHref(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                          int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) {
    return JS_EXCEPTION;
  }
  UrlRecord& rec = *w->record;
  bool ok = false;
  std::string s = jsToString(ctx, argc ? argv[0] : JS_UNDEFINED, ok);
  if (!ok) return JS_EXCEPTION;
  auto parsed = parseUrl(s, nullptr);
  if (!parsed.has_value()) return JS_ThrowTypeError(ctx, "Invalid URL: %s", s.c_str());
  *w->record = std::move(*parsed);
  if (rec.query.has_value()) {
    parseParamsString(*rec.query, w->params->list);
  } else {
    w->params->list.clear();
  }
  return JS_UNDEFINED;
}

inline JSValue urlGetOrigin(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  std::string s = serializeOrigin(*w->record);
  return JS_NewStringLen(ctx, s.data(), s.size());
}

inline JSValue urlGetProtocol(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  std::string s = w->record->scheme + ":";
  return JS_NewStringLen(ctx, s.data(), s.size());
}

inline JSValue urlSetProtocol(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                              int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) {
    return JS_EXCEPTION;
  }
  UrlRecord& rec = *w->record;
  bool ok = false;
  std::string raw = jsToString(ctx, argc ? argv[0] : JS_UNDEFINED, ok);
  if (!ok) return JS_EXCEPTION;
  if (!raw.empty() && raw.back() == ':') raw.pop_back();
  if (raw.empty() || !isAsciiAlpha(static_cast<unsigned char>(raw[0]))) return JS_UNDEFINED;
  std::string lower;
  for (unsigned char c : raw) {
    if (!isAsciiAlnum(c) && c != '+' && c != '-' && c != '.') return JS_UNDEFINED;
    lower.push_back(static_cast<char>(std::tolower(c)));
  }
  if (isSpecialScheme(rec.scheme) != isSpecialScheme(lower)) return JS_UNDEFINED;
  if (lower == "file" && (!rec.username.empty() || !rec.password.empty() || rec.port)) {
    return JS_UNDEFINED;
  }
  if (rec.scheme == "file" && rec.host && rec.host->empty()) {
    return JS_UNDEFINED;
  }
  rec.scheme = lower;
  if (auto def = defaultPortFor(lower); def && rec.port == def) {
    rec.port = std::nullopt;
  }
  return JS_UNDEFINED;
}

inline JSValue urlGetUsername(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  return JS_NewStringLen(ctx, w->record->username.data(), w->record->username.size());
}

inline JSValue urlSetUsername(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                              int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) {
    return JS_EXCEPTION;
  }
  UrlRecord& rec = *w->record;
  bool ok = false;
  std::string s = jsToString(ctx, argc ? argv[0] : JS_UNDEFINED, ok);
  if (!ok) return JS_EXCEPTION;
  if (rec.host.has_value() && !rec.host->empty() && rec.scheme != "file") {
    rec.username = percentEncodeUtf8(s, inUserinfoSet);
  }
  return JS_UNDEFINED;
}

inline JSValue urlGetPassword(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  return JS_NewStringLen(ctx, w->record->password.data(), w->record->password.size());
}

inline JSValue urlSetPassword(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                              int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) {
    return JS_EXCEPTION;
  }
  UrlRecord& rec = *w->record;
  bool ok = false;
  std::string s = jsToString(ctx, argc ? argv[0] : JS_UNDEFINED, ok);
  if (!ok) return JS_EXCEPTION;
  if (rec.host.has_value() && !rec.host->empty() && rec.scheme != "file") {
    rec.password = percentEncodeUtf8(s, inUserinfoSet);
  }
  return JS_UNDEFINED;
}

inline JSValue urlGetHost(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  std::string s = serializeHostPort(*w->record);
  return JS_NewStringLen(ctx, s.data(), s.size());
}

inline JSValue urlSetHost(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                          int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) {
    return JS_EXCEPTION;
  }
  bool ok = false;
  std::string s = jsToString(ctx, argc ? argv[0] : JS_UNDEFINED, ok);
  if (!ok) return JS_EXCEPTION;
  if (w->record->opaquePath) {
    return JS_UNDEFINED;
  }
  if (s.find('@') != std::string::npos) {
    return JS_UNDEFINED;
  }
  UrlRecord tmp = *w->record;
  if (parseAuthority(s, isSpecialScheme(tmp.scheme), tmp)) {
    w->record->host = tmp.host;
    w->record->port = tmp.port;
  }
  return JS_UNDEFINED;
}

inline JSValue urlGetHostname(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  UrlRecord& rec = *w->record;
  const std::string& h = rec.host.has_value() ? *rec.host : std::string{};
  return JS_NewStringLen(ctx, h.data(), h.size());
}

inline JSValue urlSetHostname(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                              int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) {
    return JS_EXCEPTION;
  }
  bool ok = false;
  std::string s = jsToString(ctx, argc ? argv[0] : JS_UNDEFINED, ok);
  if (!ok) return JS_EXCEPTION;
  if (w->record->opaquePath) {
    return JS_UNDEFINED;
  }
  if (auto h = parseHost(s, !isSpecialScheme(w->record->scheme))) {
    if (!h->empty() || w->record->scheme == "file") w->record->host = std::move(*h);
  }
  return JS_UNDEFINED;
}

inline JSValue urlGetPort(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  UrlRecord& rec = *w->record;
  if (!rec.port.has_value()) return JS_NewString(ctx, "");
  std::string s = std::to_string(*rec.port);
  return JS_NewStringLen(ctx, s.data(), s.size());
}

inline JSValue urlSetPort(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                          int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) {
    return JS_EXCEPTION;
  }
  UrlRecord& rec = *w->record;
  bool ok = false;
  std::string s = jsToString(ctx, argc ? argv[0] : JS_UNDEFINED, ok);
  if (!ok) return JS_EXCEPTION;
  if (!rec.host || rec.host->empty() || rec.scheme == "file" || rec.opaquePath) {
    return JS_UNDEFINED;
  }
  if (s.empty()) {
    rec.port = std::nullopt;
    return JS_UNDEFINED;
  }
  uint32_t port = 0;
  for (unsigned char c : s) {
    if (!isAsciiDigit(c)) return JS_UNDEFINED;
    port = port * 10 + static_cast<uint32_t>(c - '0');
    if (port > 65535) return JS_UNDEFINED;
  }
  auto def = defaultPortFor(rec.scheme);
  rec.port = (def && *def == static_cast<uint16_t>(port))
                        ? std::nullopt
                        : std::optional<uint16_t>(static_cast<uint16_t>(port));
  return JS_UNDEFINED;
}

inline JSValue urlGetPathname(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  return JS_NewStringLen(ctx, w->record->path.data(), w->record->path.size());
}

inline JSValue urlSetPathname(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                              int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) {
    return JS_EXCEPTION;
  }
  bool ok = false;
  std::string s = jsToString(ctx, argc ? argv[0] : JS_UNDEFINED, ok);
  if (!ok) return JS_EXCEPTION;
  if (w->record->opaquePath) {
    return JS_UNDEFINED;
  }
  std::string_view v(s);
  if (!v.empty() && v.front() == '/') v.remove_prefix(1);
  w->record->path =
      buildEncodedPath(v, w->record->scheme == "file", !s.empty() && s.back() == '/', nullptr);
  return JS_UNDEFINED;
}

inline JSValue urlGetSearch(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  UrlRecord& rec = *w->record;
  if (!rec.query.has_value() || rec.query->empty()) return JS_NewString(ctx, "");
  std::string s = "?" + *rec.query;
  return JS_NewStringLen(ctx, s.data(), s.size());
}

inline JSValue urlSetSearch(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                            int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) {
    return JS_EXCEPTION;
  }
  UrlRecord& rec = *w->record;
  bool ok = false;
  std::string s = jsToString(ctx, argc ? argv[0] : JS_UNDEFINED, ok);
  if (!ok) return JS_EXCEPTION;
  if (s.empty()) {
    rec.query = std::nullopt;
    w->params->list.clear();
    return JS_UNDEFINED;
  }
  std::string_view v(s);
  if (v.front() == '?') v.remove_prefix(1);
  const bool special = isSpecialScheme(rec.scheme);
  rec.query =
      percentEncodeUtf8(v, [special](uint8_t b) { return inQuerySet(b, special); });
  parseParamsString(*rec.query, w->params->list);
  return JS_UNDEFINED;
}

inline JSValue urlGetSearchParams(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*,
                                  int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  return JS_DupValue(ctx, w->searchParamsObj);
}

inline JSValue urlGetHash(JSContext* ctx, JSValueConst thisVal, int, JSValueConst*, int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) return JS_EXCEPTION;
  UrlRecord& rec = *w->record;
  if (!rec.fragment.has_value() || rec.fragment->empty()) {
    return JS_NewString(ctx, "");
  }
  std::string s = "#" + *rec.fragment;
  return JS_NewStringLen(ctx, s.data(), s.size());
}

inline JSValue urlSetHash(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                          int magic) {
  auto* w = requireUrl(ctx, thisVal, magic);
  if (!w) {
    return JS_EXCEPTION;
  }
  bool ok = false;
  std::string s = jsToString(ctx, argc ? argv[0] : JS_UNDEFINED, ok);
  if (!ok) return JS_EXCEPTION;
  if (s.empty()) {
    w->record->fragment = std::nullopt;
    return JS_UNDEFINED;
  }
  std::string_view v(s);
  if (v.front() == '#') v.remove_prefix(1);
  w->record->fragment = percentEncodeUtf8(v, inFragmentSet);
  return JS_UNDEFINED;
}

inline void defineProp(JSContext* ctx, JSValueConst proto, const char* name, JSValue getter,
                       JSValue setter = JS_UNDEFINED) {
  JSAtom atom = JS_NewAtom(ctx, name);
  JS_DefinePropertyGetSet(ctx, proto, atom, getter, setter,
                          kQuickJsConfigurable | kQuickJsEnumerable);
  JS_FreeAtom(ctx, atom);
}

inline void install(JSContext* ctx, bool publishUrl = true, bool publishParams = true) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  JSValue global = JS_GetGlobalObject(ctx);

  // URLSearchParams class
  JSClassID paramsClassId = 0;
  JS_NewClassID(rt, &paramsClassId);
  JSClassID urlClassId = 0;
  JS_NewClassID(rt, &urlClassId);
  static const JSClassDef kParamsClassDef = {
      "URLSearchParams",
      paramsFinalizer,
      nullptr,
      nullptr,
      nullptr,
  };
  JS_NewClass(rt, paramsClassId, &kParamsClassDef);
  const int pMagic = static_cast<int>(paramsClassId);

  JSValue pProto = JS_NewObject(ctx);
  defineProp(ctx, pProto, "size",
             JS_NewCFunctionMagic(ctx, paramsSize, "get size", 0, JS_CFUNC_generic_magic, pMagic));
  JS_SetPropertyStr(ctx, pProto, "get",
                    JS_NewCFunctionMagic(ctx, paramsGet, "get", 1, JS_CFUNC_generic_magic, pMagic));
  JS_SetPropertyStr(
      ctx, pProto, "getAll",
      JS_NewCFunctionMagic(ctx, paramsGetAll, "getAll", 1, JS_CFUNC_generic_magic, pMagic));
  JS_SetPropertyStr(ctx, pProto, "has",
                    JS_NewCFunctionMagic(ctx, paramsHas, "has", 1, JS_CFUNC_generic_magic, pMagic));
  JS_SetPropertyStr(
      ctx, pProto, "append",
      JS_NewCFunctionMagic(ctx, paramsAppend, "append", 2, JS_CFUNC_generic_magic, pMagic));
  JS_SetPropertyStr(ctx, pProto, "set",
                    JS_NewCFunctionMagic(ctx, paramsSet, "set", 2, JS_CFUNC_generic_magic, pMagic));
  JS_SetPropertyStr(
      ctx, pProto, "delete",
      JS_NewCFunctionMagic(ctx, paramsDelete, "delete", 1, JS_CFUNC_generic_magic, pMagic));
  JS_SetPropertyStr(
      ctx, pProto, "sort",
      JS_NewCFunctionMagic(ctx, paramsSort, "sort", 0, JS_CFUNC_generic_magic, pMagic));
  JS_SetPropertyStr(
      ctx, pProto, "toString",
      JS_NewCFunctionMagic(ctx, paramsToString, "toString", 0, JS_CFUNC_generic_magic, pMagic));
  JS_SetPropertyStr(
      ctx, pProto, "forEach",
      JS_NewCFunctionMagic(ctx, paramsForEach, "forEach", 1, JS_CFUNC_generic_magic, pMagic));
  JSValue entriesFn =
      JS_NewCFunctionMagic(ctx, paramsEntries, "entries", 0, JS_CFUNC_generic_magic, pMagic);
  JS_SetPropertyStr(ctx, pProto, "entries", JS_DupValue(ctx, entriesFn));
  JS_SetPropertyStr(
      ctx, pProto, "keys",
      JS_NewCFunctionMagic(ctx, paramsKeys, "keys", 0, JS_CFUNC_generic_magic, pMagic));
  JS_SetPropertyStr(
      ctx, pProto, "values",
      JS_NewCFunctionMagic(ctx, paramsValues, "values", 0, JS_CFUNC_generic_magic, pMagic));
  {
    JSValue sym = JS_GetPropertyStr(ctx, global, "Symbol");
    JSValue iterSym = JS_GetPropertyStr(ctx, sym, "iterator");
    JSAtom iterAtom = JS_ValueToAtom(ctx, iterSym);
    JS_DefinePropertyValue(ctx, pProto, iterAtom, entriesFn,
                           kQuickJsWritableConfigurable);
    JS_FreeAtom(ctx, iterAtom);
    JS_FreeValue(ctx, iterSym);
    JS_FreeValue(ctx, sym);
  }
  JS_SetClassProto(ctx, paramsClassId, JS_DupValue(ctx, pProto));
  JSValue pCtor = JS_NewCFunctionMagic(ctx, paramsCtor, "URLSearchParams", 0,
                                       JS_CFUNC_constructor_magic, pMagic);
  JS_SetConstructor(ctx, pCtor, pProto);
  if (publishParams) {
    JS_DefinePropertyValueStr(ctx, global, "URLSearchParams", pCtor, kQuickJsWritableConfigurable);
  } else {
    JS_FreeValue(ctx, pCtor);
  }
  JS_FreeValue(ctx, pProto);

  // URL class
  static const JSClassDef kUrlClassDef = {
      "URL",
      urlFinalizer,
      urlGcMark,
      nullptr,
      nullptr,
  };
  JS_NewClass(rt, urlClassId, &kUrlClassDef);
  const int uMagic = static_cast<int>(urlClassId);

  JSValue uProto = JS_NewObject(ctx);
  defineProp(ctx, uProto, "href",
             JS_NewCFunctionMagic(ctx, urlGetHref, "get href", 0, JS_CFUNC_generic_magic, uMagic),
             JS_NewCFunctionMagic(ctx, urlSetHref, "set href", 1, JS_CFUNC_generic_magic, uMagic));
  defineProp(
      ctx, uProto, "origin",
      JS_NewCFunctionMagic(ctx, urlGetOrigin, "get origin", 0, JS_CFUNC_generic_magic, uMagic));
  defineProp(
      ctx, uProto, "protocol",
      JS_NewCFunctionMagic(ctx, urlGetProtocol, "get protocol", 0, JS_CFUNC_generic_magic, uMagic),
      JS_NewCFunctionMagic(ctx, urlSetProtocol, "set protocol", 1, JS_CFUNC_generic_magic, uMagic));
  defineProp(
      ctx, uProto, "username",
      JS_NewCFunctionMagic(ctx, urlGetUsername, "get username", 0, JS_CFUNC_generic_magic, uMagic),
      JS_NewCFunctionMagic(ctx, urlSetUsername, "set username", 1, JS_CFUNC_generic_magic, uMagic));
  defineProp(
      ctx, uProto, "password",
      JS_NewCFunctionMagic(ctx, urlGetPassword, "get password", 0, JS_CFUNC_generic_magic, uMagic),
      JS_NewCFunctionMagic(ctx, urlSetPassword, "set password", 1, JS_CFUNC_generic_magic, uMagic));
  defineProp(ctx, uProto, "host",
             JS_NewCFunctionMagic(ctx, urlGetHost, "get host", 0, JS_CFUNC_generic_magic, uMagic),
             JS_NewCFunctionMagic(ctx, urlSetHost, "set host", 1, JS_CFUNC_generic_magic, uMagic));
  defineProp(
      ctx, uProto, "hostname",
      JS_NewCFunctionMagic(ctx, urlGetHostname, "get hostname", 0, JS_CFUNC_generic_magic, uMagic),
      JS_NewCFunctionMagic(ctx, urlSetHostname, "set hostname", 1, JS_CFUNC_generic_magic, uMagic));
  defineProp(ctx, uProto, "port",
             JS_NewCFunctionMagic(ctx, urlGetPort, "get port", 0, JS_CFUNC_generic_magic, uMagic),
             JS_NewCFunctionMagic(ctx, urlSetPort, "set port", 1, JS_CFUNC_generic_magic, uMagic));
  defineProp(
      ctx, uProto, "pathname",
      JS_NewCFunctionMagic(ctx, urlGetPathname, "get pathname", 0, JS_CFUNC_generic_magic, uMagic),
      JS_NewCFunctionMagic(ctx, urlSetPathname, "set pathname", 1, JS_CFUNC_generic_magic, uMagic));
  defineProp(
      ctx, uProto, "search",
      JS_NewCFunctionMagic(ctx, urlGetSearch, "get search", 0, JS_CFUNC_generic_magic, uMagic),
      JS_NewCFunctionMagic(ctx, urlSetSearch, "set search", 1, JS_CFUNC_generic_magic, uMagic));
  defineProp(ctx, uProto, "searchParams",
             JS_NewCFunctionMagic(ctx, urlGetSearchParams, "get searchParams", 0,
                                  JS_CFUNC_generic_magic, uMagic));
  defineProp(ctx, uProto, "hash",
             JS_NewCFunctionMagic(ctx, urlGetHash, "get hash", 0, JS_CFUNC_generic_magic, uMagic),
             JS_NewCFunctionMagic(ctx, urlSetHash, "set hash", 1, JS_CFUNC_generic_magic, uMagic));
  JS_SetPropertyStr(
      ctx, uProto, "toString",
      JS_NewCFunctionMagic(ctx, urlGetHref, "toString", 0, JS_CFUNC_generic_magic, uMagic));
  JS_SetPropertyStr(
      ctx, uProto, "toJSON",
      JS_NewCFunctionMagic(ctx, urlGetHref, "toJSON", 0, JS_CFUNC_generic_magic, uMagic));
  JS_SetClassProto(ctx, urlClassId, JS_DupValue(ctx, uProto));

  JSValue classIds[2] = {JS_NewUint32(ctx, urlClassId), JS_NewUint32(ctx, paramsClassId)};
  JSValue uCtor = JS_NewCFunctionMagic(ctx, urlCtor, "URL", 1, JS_CFUNC_constructor_magic, uMagic);
  JS_SetPropertyStr(ctx, uCtor, "canParse", JS_NewCFunction(ctx, urlCanParse, "canParse", 1));
  JS_SetPropertyStr(ctx, uCtor, "parse",
                    JS_NewCFunctionData2(ctx, urlParseStatic, "parse", 1, 0, 2, classIds));
  JS_FreeValue(ctx, classIds[0]);
  JS_FreeValue(ctx, classIds[1]);
  JS_SetConstructor(ctx, uCtor, uProto);
  if (publishUrl) {
    JS_DefinePropertyValueStr(ctx, global, "URL", uCtor, kQuickJsWritableConfigurable);
  } else {
    JS_FreeValue(ctx, uCtor);
  }
  JS_FreeValue(ctx, uProto);

  JS_FreeValue(ctx, global);
}

}  // namespace gr::host::url_native
