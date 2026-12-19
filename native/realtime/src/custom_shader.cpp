#include "nodetool/realtime/custom_shader.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <limits>
#include <unordered_set>

namespace nt::realtime {
namespace {

constexpr std::size_t kMaxCustomShaders = 1024;
constexpr std::size_t kMaxSourceBytes = 262144;
constexpr std::size_t kMaxWrappedBytes = 524288;
constexpr std::uint32_t kMaxLines = 100000;
constexpr std::size_t kMaxInputs = 16;
constexpr std::size_t kMaxUniforms = 64;
constexpr unsigned kMaxUniformSize = 65536;

bool isAsciiDigit(char ch) noexcept {
    return ch >= '0' && ch <= '9';
}

bool isIdentChar(char ch) noexcept {
    const unsigned char c = static_cast<unsigned char>(ch);
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
}

bool isWgslIdentifier(std::string_view name) noexcept {
    if (name.empty()) { return false; }
    const unsigned char first = static_cast<unsigned char>(name[0]);
    if (!((first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z') || first == '_')) {
        return false;
    }
    for (std::size_t i = 1; i < name.size(); ++i) {
        if (!isIdentChar(name[i])) { return false; }
    }
    return true;
}

bool isReservedWrapperIdentifier(std::string_view name) noexcept {
    return name == "CustomVertexOutput" || name == "CustomUniforms" || name == "uniforms" ||
           name == "linearSampler" || name == CUSTOM_SHADER_VERTEX_ENTRY ||
           name == CUSTOM_SHADER_FRAGMENT_ENTRY || name == "fragment";
}

bool isValidColorSpace(std::string_view cs) noexcept {
    return cs == "linear" || cs == "srgb" || cs == "encoded-sdr" || cs == "data";
}

bool isValidAlpha(std::string_view alpha) noexcept {
    return alpha == "premultiplied" || alpha == "straight";
}

// Match JavaScript `encodeURIComponent` byte-for-byte on UTF-8 input.
std::string percentEncodeComponent(std::string_view text) {
    static constexpr char kHex[] = "0123456789ABCDEF";
    std::string out;
    out.reserve(text.size());
    for (const unsigned char b : text) {
        const bool unescaped =
            (b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9') ||
            b == '-' || b == '_' || b == '.' || b == '!' || b == '~' || b == '*' ||
            b == '\'' || b == '(' || b == ')';
        if (unescaped) {
            out.push_back(static_cast<char>(b));
        } else {
            const unsigned byte = b;
            out.push_back('%');
            out.push_back(kHex[(byte >> 4u) & 0x0Fu]);
            out.push_back(kHex[byte & 0x0Fu]);
        }
    }
    return out;
}

// Pure C++20 SHA-256 (FIPS 180-4) with zero external dependencies.
std::string sha256Hex(std::string_view data) {
    static constexpr std::array<std::uint32_t, 64> kRound = {
        0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
        0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
        0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
        0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
        0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
        0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
        0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
        0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
    };
    std::array<std::uint32_t, 8> h = {
        0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
        0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u
    };
    const auto rotr = [](std::uint32_t x, unsigned n) noexcept -> std::uint32_t {
        return (x >> n) | (x << (32u - n));
    };

    const std::uint64_t bitLen = static_cast<std::uint64_t>(data.size()) * 8ull;
    const std::size_t rem = (data.size() + 1u + 8u) % 64u;
    const std::size_t paddedLen = data.size() + 1u + 8u + (rem == 0u ? 0u : 64u - rem);
    std::vector<std::uint8_t> buf(paddedLen, 0u);
    for (std::size_t i = 0; i < data.size(); ++i) { buf[i] = static_cast<std::uint8_t>(data[i]); }
    buf[data.size()] = 0x80u;
    for (unsigned i = 0; i < 8u; ++i) {
        buf[paddedLen - 1u - i] = static_cast<std::uint8_t>((bitLen >> (8u * i)) & 0xFFu);
    }

    std::array<std::uint32_t, 64> w{};
    for (std::size_t chunk = 0; chunk < paddedLen; chunk += 64u) {
        for (std::size_t i = 0; i < 16u; ++i) {
            const std::size_t base = chunk + i * 4u;
            w[i] = (static_cast<std::uint32_t>(buf[base]) << 24u) |
                   (static_cast<std::uint32_t>(buf[base + 1u]) << 16u) |
                   (static_cast<std::uint32_t>(buf[base + 2u]) << 8u) |
                   static_cast<std::uint32_t>(buf[base + 3u]);
        }
        for (std::size_t i = 16u; i < 64u; ++i) {
            const std::uint32_t s0 = rotr(w[i - 15u], 7u) ^ rotr(w[i - 15u], 18u) ^ (w[i - 15u] >> 3u);
            const std::uint32_t s1 = rotr(w[i - 2u], 17u) ^ rotr(w[i - 2u], 19u) ^ (w[i - 2u] >> 10u);
            w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
        }
        std::uint32_t a = h[0], b = h[1], c = h[2], d = h[3];
        std::uint32_t e = h[4], f = h[5], g = h[6], hh = h[7];
        for (std::size_t i = 0; i < 64u; ++i) {
            const std::uint32_t S1 = rotr(e, 6u) ^ rotr(e, 11u) ^ rotr(e, 25u);
            const std::uint32_t ch = (e & f) ^ ((~e) & g);
            const std::uint32_t t1 = hh + S1 + ch + kRound[i] + w[i];
            const std::uint32_t S0 = rotr(a, 2u) ^ rotr(a, 13u) ^ rotr(a, 22u);
            const std::uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
            const std::uint32_t t2 = S0 + maj;
            hh = g; g = f; f = e; e = d + t1;
            d = c; c = b; b = a; a = t1 + t2;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d;
        h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    }

    static constexpr char kHex[] = "0123456789abcdef";
    std::string hex;
    hex.reserve(64);
    for (const std::uint32_t word : h) {
        for (int shift = 28; shift >= 0; shift -= 4) {
            hex.push_back(kHex[(word >> static_cast<unsigned>(shift)) & 0x0Fu]);
        }
    }
    return hex;
}

// Strip `//` line comments and nested WGSL `/* ... */` block comments while
// replacing each comment with whitespace so adjacent tokens cannot concatenate.
std::string stripWgslComments(std::string_view source) {
    std::string out;
    out.reserve(source.size());
    std::size_t i = 0;
    unsigned blockDepth = 0;
    while (i < source.size()) {
        const char ch = source[i];
        const char next = (i + 1 < source.size()) ? source[i + 1] : '\0';
        if (blockDepth > 0) {
            if (ch == '/' && next == '*') {
                ++blockDepth;
                i += 2;
            } else if (ch == '*' && next == '/') {
                --blockDepth;
                if (blockDepth == 0) { out.push_back(' '); }
                i += 2;
            } else {
                if (ch == '\n') { out.push_back('\n'); }
                ++i;
            }
            continue;
        }
        if (ch == '/' && next == '/') {
            out.push_back(' ');
            i += 2;
            while (i < source.size() && source[i] != '\n') { ++i; }
            continue;
        }
        if (ch == '/' && next == '*') {
            blockDepth = 1;
            i += 2;
            continue;
        }
        out.push_back(ch);
        ++i;
    }
    return out;
}

bool hasStageAttribute(std::string_view stripped, std::string_view keyword) {
    for (std::size_t i = 0; i < stripped.size(); ++i) {
        if (stripped[i] != '@') { continue; }
        std::size_t cursor = i + 1;
        while (cursor < stripped.size() && std::isspace(static_cast<unsigned char>(stripped[cursor]))) {
            ++cursor;
        }
        if (cursor + keyword.size() > stripped.size()) { continue; }
        if (stripped.substr(cursor, keyword.size()) != keyword) { continue; }
        const std::size_t end = cursor + keyword.size();
        if (end < stripped.size() && isIdentChar(stripped[end])) { continue; }
        return true;
    }
    return false;
}

bool parseUnsigned(std::string_view text, std::size_t& pos, std::uint32_t& out) noexcept {
    if (pos >= text.size() || !isAsciiDigit(text[pos])) { return false; }
    const std::size_t start = pos;
    while (pos < text.size() && isAsciiDigit(text[pos])) { ++pos; }
    std::uint32_t value = 0;
    const auto [ptr, ec] = std::from_chars(text.data() + start, text.data() + pos, value);
    if (ec != std::errc{} || ptr != text.data() + pos) { return false; }
    out = value;
    return true;
}

bool equalsIgnoreCase(std::string_view a, std::string_view b) noexcept {
    if (a.size() != b.size()) { return false; }
    for (std::size_t i = 0; i < a.size(); ++i) {
        if (std::tolower(static_cast<unsigned char>(a[i])) != std::tolower(static_cast<unsigned char>(b[i]))) {
            return false;
        }
    }
    return true;
}

struct ParsedLocation {
    std::uint32_t line = 0;
    std::uint32_t column = 0;
    bool found = false;
};

ParsedLocation findWgslColonLocation(std::string_view text) {
    // Match `wgsl:<line>:<col>` or `wgsl:<line>` (case-insensitive).
    for (std::size_t i = 0; i + 5 < text.size(); ++i) {
        if (!equalsIgnoreCase(text.substr(i, 4), "wgsl") || text[i + 4] != ':') { continue; }
        std::size_t cursor = i + 5;
        std::uint32_t line = 0;
        if (!parseUnsigned(text, cursor, line) || line == 0) { continue; }
        std::uint32_t col = 0;
        if (cursor < text.size() && text[cursor] == ':') {
            std::size_t colCursor = cursor + 1;
            parseUnsigned(text, colCursor, col);
        }
        return {line, col, true};
    }
    return {};
}

ParsedLocation findLineKeywordLocation(std::string_view text) {
    // Match `line <line>` optionally followed by `:<col>` or `, col(umn)? <col>`.
    for (std::size_t i = 0; i + 5 < text.size(); ++i) {
        if (!equalsIgnoreCase(text.substr(i, 4), "line")) { continue; }
        if (i > 0 && std::isalnum(static_cast<unsigned char>(text[i - 1]))) { continue; }
        std::size_t cursor = i + 4;
        if (cursor >= text.size() || !std::isspace(static_cast<unsigned char>(text[cursor]))) { continue; }
        while (cursor < text.size() && std::isspace(static_cast<unsigned char>(text[cursor]))) { ++cursor; }
        std::uint32_t line = 0;
        if (!parseUnsigned(text, cursor, line) || line == 0) { continue; }
        std::uint32_t col = 0;
        if (cursor < text.size() && text[cursor] == ':') {
            std::size_t colCursor = cursor + 1;
            parseUnsigned(text, colCursor, col);
        } else {
            std::size_t colCursor = cursor;
            while (colCursor < text.size() && (text[colCursor] == ',' || std::isspace(static_cast<unsigned char>(text[colCursor])))) {
                ++colCursor;
            }
            if (colCursor + 6 < text.size() && equalsIgnoreCase(text.substr(colCursor, 6), "column")) {
                colCursor += 6;
            } else if (colCursor + 3 < text.size() && equalsIgnoreCase(text.substr(colCursor, 3), "col")) {
                colCursor += 3;
            } else {
                colCursor = text.size();
            }
            while (colCursor < text.size() && (text[colCursor] == ':' || std::isspace(static_cast<unsigned char>(text[colCursor])))) {
                ++colCursor;
            }
            if (colCursor < text.size()) { parseUnsigned(text, colCursor, col); }
        }
        return {line, col, true};
    }
    return {};
}

ParsedLocation findGenericColonLocation(std::string_view text) noexcept {
    // Match `:<line>:<col>` (e.g. `shader:42:5` or `:42:5`).
    for (std::size_t i = 0; i + 3 < text.size(); ++i) {
        if (text[i] != ':') { continue; }
        std::size_t cursor = i + 1;
        std::uint32_t line = 0;
        if (!parseUnsigned(text, cursor, line) || line == 0) { continue; }
        if (cursor >= text.size() || text[cursor] != ':') { continue; }
        ++cursor;
        std::uint32_t col = 0;
        if (!parseUnsigned(text, cursor, col) || col == 0) { continue; }
        return {line, col, true};
    }
    return {};
}

ParsedLocation findGutterLocation(std::string_view text) noexcept {
    // Match Naga diagnostic gutter `  42 │` or `  42 |`.
    std::size_t pos = 0;
    while (pos < text.size()) {
        std::size_t lineStart = pos;
        std::size_t lineEnd = text.find('\n', pos);
        if (lineEnd == std::string_view::npos) { lineEnd = text.size(); }
        std::size_t cursor = lineStart;
        while (cursor < lineEnd && (text[cursor] == ' ' || text[cursor] == '\t')) { ++cursor; }
        std::uint32_t line = 0;
        if (parseUnsigned(text, cursor, line) && line > 0) {
            while (cursor < lineEnd && (text[cursor] == ' ' || text[cursor] == '\t')) { ++cursor; }
            const bool asciiPipe = cursor < lineEnd && text[cursor] == '|';
            const bool utf8Box = cursor + 2 < lineEnd &&
                static_cast<unsigned char>(text[cursor]) == 0xE2 &&
                static_cast<unsigned char>(text[cursor + 1]) == 0x94 &&
                static_cast<unsigned char>(text[cursor + 2]) == 0x82;
            if (asciiPipe || utf8Box) {
                return {line, 0, true};
            }
        }
        pos = lineEnd < text.size() ? lineEnd + 1 : text.size();
    }
    return {};
}

std::string rewriteWgslReferences(std::string_view raw,
                                  std::uint32_t sourceLineOffset,
                                  std::uint32_t sourceLineCount) {
    std::string out;
    out.reserve(raw.size() + 32);
    std::size_t i = 0;
    while (i < raw.size()) {
        if (i + 5 < raw.size() && equalsIgnoreCase(raw.substr(i, 4), "wgsl") && raw[i + 4] == ':') {
            std::size_t cursor = i + 5;
            std::uint32_t line = 0;
            if (parseUnsigned(raw, cursor, line) && line > 0) {
                std::uint32_t col = 0;
                bool hasCol = false;
                if (cursor < raw.size() && raw[cursor] == ':') {
                    std::size_t colCursor = cursor + 1;
                    if (parseUnsigned(raw, colCursor, col)) {
                        hasCol = true;
                        cursor = colCursor;
                    }
                }
                const auto mapped = mapCustomShaderLocation(line, col, sourceLineOffset, sourceLineCount);
                out += "source:";
                out += std::to_string(mapped.line);
                if (hasCol) {
                    out += ':';
                    out += std::to_string(mapped.column);
                }
                i = cursor;
                continue;
            }
        }
        out.push_back(raw[i]);
        ++i;
    }
    return out;
}

bool uniformFieldLayout(std::string_view type, unsigned& width, unsigned& align, bool& integer) noexcept {
    if (type == "f32") { width = 1; align = 4; integer = false; return true; }
    if (type == "i32" || type == "u32") { width = 1; align = 4; integer = true; return true; }
    if (type == "vec2f") { width = 2; align = 8; integer = false; return true; }
    if (type == "vec3f") { width = 3; align = 16; integer = false; return true; }
    if (type == "vec4f") { width = 4; align = 16; integer = false; return true; }
    return false;
}

bool readStringField(const Plan& obj, const char* key, std::string& out) {
    if (!obj.is_object() || !obj.contains(key) || !obj[key].is_string()) { return false; }
    out = obj[key].get<std::string>();
    return !out.empty();
}

bool readUintField(const Plan& obj, const char* key, std::uint32_t& out) {
    if (!obj.is_object() || !obj.contains(key)) { return false; }
    const auto& field = obj[key];
    if (field.is_number_unsigned()) {
        const auto v = field.get<std::uint64_t>();
        if (v > static_cast<std::uint64_t>(std::numeric_limits<std::uint32_t>::max())) { return false; }
        out = static_cast<std::uint32_t>(v);
        return true;
    }
    if (field.is_number_integer()) {
        const auto v = field.get<std::int64_t>();
        if (v < 0 || v > static_cast<std::int64_t>(std::numeric_limits<std::uint32_t>::max())) { return false; }
        out = static_cast<std::uint32_t>(v);
        return true;
    }
    if (field.is_number_float()) {
        const double v = field.get<double>();
        if (!std::isfinite(v) || v < 0.0 ||
            v > static_cast<double>(std::numeric_limits<std::uint32_t>::max()) ||
            std::floor(v) != v) {
            return false;
        }
        out = static_cast<std::uint32_t>(v);
        return true;
    }
    return false;
}

} // namespace

std::uint32_t countWgslLines(std::string_view text) noexcept {
    if (text.empty()) { return 0; }
    std::uint32_t lines = 1;
    for (const char ch : text) {
        if (ch == '\n') { ++lines; }
    }
    return lines;
}

CanonicalCustomShader buildCanonicalCustomShader(
    std::string_view node,
    std::string_view normalizedSource,
    const std::vector<CustomShaderInputBinding>& inputs,
    const std::vector<CustomShaderUniformSpec>& uniforms,
    unsigned uniformSize) {
    std::vector<std::string> preambleLines = {
        "struct CustomVertexOutput {",
        "  @builtin(position) position: vec4f,",
        "  @location(0) uv: vec2f,",
        "};",
        "",
        "@vertex",
        std::string("fn ") + std::string(CUSTOM_SHADER_VERTEX_ENTRY) + "(@builtin(vertex_index) vertexIndex: u32) -> CustomVertexOutput {",
        "  var positions = array<vec2f, 3>(",
        "    vec2f(-1.0, -1.0),",
        "    vec2f( 3.0, -1.0),",
        "    vec2f(-1.0,  3.0),",
        "  );",
        "  let pos = positions[vertexIndex];",
        "  var out: CustomVertexOutput;",
        "  out.position = vec4f(pos, 0.0, 1.0);",
        "  out.uv = vec2f((pos.x + 1.0) * 0.5, (1.0 - pos.y) * 0.5);",
        "  return out;",
        "}",
        "",
        "struct CustomUniforms {"
    };
    for (const auto& field : uniforms) {
        preambleLines.push_back("  " + field.name + ": " + field.type + ",");
    }
    preambleLines.emplace_back("};");
    preambleLines.emplace_back("");
    preambleLines.emplace_back("@group(0) @binding(0) var<uniform> uniforms: CustomUniforms;");
    preambleLines.emplace_back("@group(0) @binding(1) var linearSampler: sampler;");
    for (std::size_t i = 0; i < inputs.size(); ++i) {
        preambleLines.push_back("@group(0) @binding(" + std::to_string(i + 2) + ") var " + inputs[i].name + ": texture_2d<f32>;");
    }
    preambleLines.emplace_back("");

    const auto sourceLineOffset = static_cast<std::uint32_t>(preambleLines.size());
    const auto sourceLineCount = countWgslLines(normalizedSource);

    std::string wgsl;
    for (const auto& line : preambleLines) {
        wgsl += line;
        wgsl.push_back('\n');
    }
    wgsl.append(normalizedSource.data(), normalizedSource.size());
    wgsl += "\n\n@fragment\nfn ";
    wgsl += CUSTOM_SHADER_FRAGMENT_ENTRY;
    wgsl += "(in: CustomVertexOutput) -> @location(0) vec4f {\n  return fragment(in.uv);\n}";

    Plan inputsJson = Plan::array();
    for (const auto& inp : inputs) {
        inputsJson.push_back(Plan::array({inp.name, inp.colorSpace, inp.alpha, inp.optional}));
    }
    Plan uniformsJson = Plan::array();
    for (const auto& u : uniforms) {
        uniformsJson.push_back(Plan::array({u.name, u.type, u.offset}));
    }
    const Plan payload = Plan::array({
        "custom-shader-v1",
        wgsl,
        sourceLineOffset,
        sourceLineCount,
        std::move(inputsJson),
        std::move(uniformsJson),
        uniformSize
    });
    const std::string digest = sha256Hex(payload.dump()).substr(0, 16);
    const std::string module = std::string(CUSTOM_SHADER_MODULE_PREFIX) + percentEncodeComponent(node) + "@" + digest;

    return {
        module,
        std::move(wgsl),
        std::string(CUSTOM_SHADER_VERTEX_ENTRY),
        std::string(CUSTOM_SHADER_FRAGMENT_ENTRY),
        sourceLineOffset,
        sourceLineCount
    };
}

CustomShaderLocation mapCustomShaderLocation(std::uint32_t wrappedLine,
                                             std::uint32_t wrappedColumn,
                                             std::uint32_t sourceLineOffset,
                                             std::uint32_t sourceLineCount) noexcept {
    if (wrappedLine == 0) {
        return {0, wrappedColumn, false, false, false};
    }
    if (wrappedLine <= sourceLineOffset) {
        return {1, wrappedColumn, false, true, false};
    }
    const std::uint32_t userLine = wrappedLine - sourceLineOffset;
    if (sourceLineCount > 0 && userLine > sourceLineCount) {
        return {sourceLineCount, wrappedColumn, false, false, true};
    }
    return {userLine, wrappedColumn, true, false, false};
}

CustomShaderDiagnostic mapCustomShaderError(std::string_view node,
                                            std::string_view rawError,
                                            std::uint32_t sourceLineOffset,
                                            std::uint32_t sourceLineCount) {
    CustomShaderDiagnostic result;
    result.node = std::string(node);

    ParsedLocation loc = findWgslColonLocation(rawError);
    if (!loc.found) { loc = findLineKeywordLocation(rawError); }
    if (!loc.found) { loc = findGenericColonLocation(rawError); }
    if (!loc.found) { loc = findGutterLocation(rawError); }

    const std::string rewritten = rewriteWgslReferences(rawError, sourceLineOffset, sourceLineCount);

    if (!loc.found) {
        result.message = rewritten.empty() ? "Custom shader compilation failed" : rewritten;
        return result;
    }

    const auto mapped = mapCustomShaderLocation(loc.line, loc.column, sourceLineOffset, sourceLineCount);
    result.wrappedLine = loc.line;
    result.wrappedColumn = loc.column;
    result.sourceLine = mapped.line;
    result.sourceColumn = mapped.column;
    result.mapped = true;
    result.inUserSource = mapped.inUserSource;

    std::string prefix = "line " + std::to_string(mapped.line);
    if (mapped.column > 0) {
        prefix += ", col " + std::to_string(mapped.column);
    }
    if (mapped.inEpilogue) {
        prefix += " (wrapper epilogue; ensure fn fragment(uv: vec2f) -> vec4f is defined)";
    } else if (mapped.inPreamble) {
        prefix += " (wrapper preamble)";
    }
    result.message = rewritten.empty() ? prefix : prefix + ": " + rewritten;
    return result;
}

std::optional<Diagnostic> extractCustomShaders(
    const Plan& plan,
    const Registry& builtinRegistry,
    std::unordered_map<std::string, ModuleDefinition>& customModules,
    std::unordered_map<std::string, CustomShaderDefinition>* definitions) {
    if (!plan.is_object()) {
        return Diagnostic{"$plan", "structure", "Plan must be a JSON object"};
    }
    if (!plan.contains("render") || !plan["render"].is_object() || !plan["render"].contains("customShaders")) {
        return std::nullopt;
    }
    const auto& list = plan["render"]["customShaders"];
    if (!list.is_array()) {
        return Diagnostic{"$render", "structure", "render.customShaders must be an array"};
    }
    if (list.size() > kMaxCustomShaders) {
        return Diagnostic{"$render", "limit", "render.customShaders exceeds schema limit"};
    }

    for (const auto& entry : list) {
        if (!entry.is_object()) {
            return Diagnostic{"$render", "structure", "Custom shader entry must be an object"};
        }
        std::string node;
        if (!readStringField(entry, "node", node)) {
            return Diagnostic{"$render", "structure", "Custom shader entry requires non-empty string 'node'"};
        }
        std::string module;
        std::string source;
        std::string wgsl;
        std::string vertexEntry;
        std::string entryPoint;
        std::uint32_t offset = 0;
        std::uint32_t lineCount = 0;
        std::uint32_t uniformSize32 = 0;
        if (!readStringField(entry, "module", module) ||
            !readStringField(entry, "source", source) ||
            !readStringField(entry, "wgsl", wgsl) ||
            !readStringField(entry, "vertexEntryPoint", vertexEntry) ||
            !readStringField(entry, "entryPoint", entryPoint) ||
            !readUintField(entry, "sourceLineOffset", offset) ||
            !readUintField(entry, "sourceLineCount", lineCount) ||
            !readUintField(entry, "uniformSize", uniformSize32) ||
            !entry.contains("inputs") || !entry["inputs"].is_array() ||
            !entry.contains("uniforms") || !entry["uniforms"].is_array()) {
            return Diagnostic{node, "structure", "Malformed custom shader entry"};
        }

        if (!module.starts_with(CUSTOM_SHADER_MODULE_PREFIX) || module.size() <= CUSTOM_SHADER_MODULE_PREFIX.size()) {
            return Diagnostic{node, "custom_shader", "Custom shader module must start with 'custom:'"};
        }
        if (builtinRegistry.modules.contains(module) || customModules.contains(module)) {
            return Diagnostic{node, "duplicate_module", "Duplicate or colliding custom shader module: " + module};
        }
        if (source.size() > kMaxSourceBytes || wgsl.size() > kMaxWrappedBytes ||
            offset > kMaxLines || lineCount == 0 || lineCount > kMaxLines ||
            uniformSize32 > kMaxUniformSize || (uniformSize32 % 4u) != 0u) {
            return Diagnostic{node, "custom_shader", "Custom shader exceeds size, line, or alignment limits"};
        }
        if (source.find('\r') != std::string::npos) {
            return Diagnostic{node, "custom_shader", "Custom shader source must use normalized LF newlines"};
        }
        if (entry["inputs"].size() > kMaxInputs || entry["uniforms"].size() > kMaxUniforms) {
            return Diagnostic{node, "custom_shader", "Custom shader inputs or uniforms exceed schema limits"};
        }

        const std::string stripped = stripWgslComments(source);
        if (hasStageAttribute(stripped, "compute")) {
            return Diagnostic{node, "unsupported", "Compute shaders are out of scope for custom shader nodes"};
        }
        if (hasStageAttribute(stripped, "vertex") || hasStageAttribute(stripped, "fragment")) {
            return Diagnostic{node, "custom_shader", "Custom shader source must define fn fragment(uv: vec2f) -> vec4f without stage attributes"};
        }

        const auto actualSourceLines = countWgslLines(source);
        if (actualSourceLines == 0 || actualSourceLines != lineCount) {
            return Diagnostic{node, "custom_shader", "Custom shader sourceLineCount does not match source line count"};
        }

        ModuleDefinition modDef;
        modDef.outputAlpha = "premultiplied";
        modDef.floatOutput = true;

        CustomShaderDefinition def;
        def.module = module;
        def.node = node;
        def.source = source;
        def.wgsl = wgsl;
        def.vertexEntryPoint = vertexEntry;
        def.entryPoint = entryPoint;
        def.sourceLineOffset = offset;
        def.sourceLineCount = lineCount;
        def.uniformSize = uniformSize32;

        std::unordered_set<std::string> inputNames;
        std::string prevInputName;
        for (const auto& input : entry["inputs"]) {
            if (!input.is_object()) { return Diagnostic{node, "structure", "Custom shader input must be an object"}; }
            std::string name;
            std::string colorSpace;
            std::string alpha;
            if (!readStringField(input, "name", name) ||
                !readStringField(input, "colorSpace", colorSpace) ||
                !readStringField(input, "alpha", alpha) ||
                !isValidColorSpace(colorSpace) || !isValidAlpha(alpha)) {
                return Diagnostic{node, "structure", "Malformed custom shader texture input"};
            }
            if (input.contains("optional") && !input["optional"].is_boolean()) {
                return Diagnostic{node, "structure", "Custom shader input 'optional' must be boolean"};
            }
            if (!isWgslIdentifier(name) || isReservedWrapperIdentifier(name) || !inputNames.insert(name).second) {
                return Diagnostic{node, "custom_shader", "Invalid, reserved, or duplicate custom shader texture input: " + name};
            }
            if (!prevInputName.empty() && name < prevInputName) {
                return Diagnostic{node, "custom_shader", "Custom shader inputs must be sorted by name"};
            }
            prevInputName = name;
            const bool optional = input.value("optional", false);
            modDef.inputs.emplace(name, TextureInput{colorSpace, alpha, std::nullopt, optional});
            def.inputs.push_back({name, colorSpace, alpha, optional});
        }

        std::unordered_set<std::string> uniformNames;
        std::vector<bool> occupied(uniformSize32 / 4u, false);
        unsigned expectedOffset = 0;
        unsigned maxAlign = 4;
        for (const auto& field : entry["uniforms"]) {
            if (!field.is_object()) { return Diagnostic{node, "structure", "Custom shader uniform must be an object"}; }
            std::string name;
            std::string type;
            std::uint32_t fieldOffset = 0;
            if (!readStringField(field, "name", name) ||
                !readStringField(field, "type", type) ||
                !readUintField(field, "offset", fieldOffset)) {
                return Diagnostic{node, "structure", "Malformed custom shader uniform field"};
            }
            unsigned width = 0;
            unsigned align = 0;
            bool integer = false;
            if (!isWgslIdentifier(name) || isReservedWrapperIdentifier(name) || !uniformNames.insert(name).second) {
                return Diagnostic{node, "custom_shader", "Invalid, reserved, or duplicate custom shader uniform: " + name};
            }
            if (!uniformFieldLayout(type, width, align, integer)) {
                return Diagnostic{node, "custom_shader", "Unsupported custom shader uniform type: " + type};
            }
            expectedOffset = ((expectedOffset + align - 1u) / align) * align;
            if (fieldOffset != expectedOffset || fieldOffset > uniformSize32 || width * 4u > uniformSize32 - fieldOffset) {
                return Diagnostic{node, "custom_shader", "Custom shader uniform exceeds or misaligns uniform block: " + name};
            }
            for (unsigned lane = 0; lane < width; ++lane) {
                if (occupied[fieldOffset / 4u + lane]) {
                    return Diagnostic{node, "custom_shader", "Overlapping custom shader uniform field: " + name};
                }
                occupied[fieldOffset / 4u + lane] = true;
            }
            expectedOffset = fieldOffset + width * 4u;
            maxAlign = std::max(maxAlign, align);
            def.uniforms.push_back({name, type, fieldOffset, width, integer});
        }
        const unsigned expectedUniformSize = def.uniforms.empty() ? 0u : ((expectedOffset + maxAlign - 1u) / maxAlign) * maxAlign;
        if (uniformSize32 != expectedUniformSize) {
            return Diagnostic{node, "custom_shader", "Custom shader uniformSize does not match WGSL struct layout"};
        }
        static constexpr std::array<std::pair<std::string_view, std::string_view>, 5> kStandardUniformPrefix = {{
            {"time", "f32"},
            {"dt", "f32"},
            {"resolution", "vec2f"},
            {"beats", "f32"},
            {"frame", "f32"}
        }};
        if (def.uniforms.size() < kStandardUniformPrefix.size()) {
            return Diagnostic{node, "custom_shader",
                              "Custom shader uniforms must start with standard prefix (time, dt, resolution, beats, frame)"};
        }
        for (std::size_t i = 0; i < kStandardUniformPrefix.size(); ++i) {
            if (def.uniforms[i].name != kStandardUniformPrefix[i].first ||
                def.uniforms[i].type != kStandardUniformPrefix[i].second) {
                return Diagnostic{node, "custom_shader",
                                  "Custom shader standard uniform prefix mismatch at index " + std::to_string(i) +
                                      ": expected " + std::string(kStandardUniformPrefix[i].first) + ":" +
                                      std::string(kStandardUniformPrefix[i].second)};
            }
        }

        // RT-F44 / A5 / S2 / A12: verify wrapped WGSL, entry points, line map,
        // and content-addressed module ID against canonical generation so stale
        // or tampered payloads cannot execute or alias retained state.
        const auto canonical = buildCanonicalCustomShader(node, source, def.inputs, def.uniforms, uniformSize32);
        if (vertexEntry != canonical.vertexEntryPoint || entryPoint != canonical.entryPoint) {
            return Diagnostic{node, "custom_shader", "Custom shader entry points must match canonical vs_main/fs_main"};
        }
        if (offset != canonical.sourceLineOffset || lineCount != canonical.sourceLineCount) {
            return Diagnostic{node, "custom_shader", "Custom shader line map does not match canonical wrapper"};
        }
        if (wgsl != canonical.wgsl) {
            return Diagnostic{node, "custom_shader", "Custom shader WGSL does not match canonical wrapper for source"};
        }
        if (module != canonical.module) {
            return Diagnostic{node, "custom_shader", "Custom shader module digest does not match canonical shader content"};
        }

        modDef.uniforms = def.uniforms.size();
        customModules.emplace(module, std::move(modDef));
        if (definitions) {
            definitions->emplace(module, std::move(def));
        }
    }

    return std::nullopt;
}

bool registerShaderCatalogJson(std::string_view catalogJson, Registry& registry) noexcept {
    try {
        const auto catalog = Plan::parse(catalogJson, nullptr, false);
        if (catalog.is_discarded() || !catalog.is_object() ||
            !catalog.contains("format") || !catalog["format"].is_number() || catalog["format"] != 1 ||
            !catalog.contains("modules") || !catalog["modules"].is_object()) {
            return false;
        }
        std::unordered_map<std::string, ModuleDefinition> parsed;
        for (const auto& [name, module] : catalog["modules"].items()) {
            if (!module.is_object() || !module.contains("kind") || !module["kind"].is_string()) {
                return false;
            }
            const auto kind = module["kind"].get<std::string>();
            if (kind != "fragment" && kind != "compute") {
                continue;
            }
            ModuleDefinition definition;
            if (module.contains("io")) {
                if (!module["io"].is_object()) { return false; }
                const auto& io = module["io"];
                if (io.contains("inputs")) {
                    if (!io["inputs"].is_object()) { return false; }
                    for (const auto& [input, contract] : io["inputs"].items()) {
                        if (!contract.is_object()) { return false; }
                        std::string alpha = "premultiplied";
                        if (contract.contains("alpha")) {
                            if (!contract["alpha"].is_string()) { return false; }
                            alpha = contract["alpha"].get<std::string>();
                            if (!isValidAlpha(alpha)) { return false; }
                        }
                        bool optional = false;
                        if (contract.contains("optional")) {
                            if (!contract["optional"].is_boolean()) { return false; }
                            optional = contract["optional"].get<bool>();
                        }
                        definition.inputs.emplace(
                            input, TextureInput{"linear", std::move(alpha), std::nullopt, optional});
                    }
                }
                if (io.contains("output")) {
                    if (!io["output"].is_object()) { return false; }
                    const auto& output = io["output"];
                    if (output.contains("alpha")) {
                        if (!output["alpha"].is_string()) { return false; }
                        const auto outAlpha = output["alpha"].get<std::string>();
                        if (!isValidAlpha(outAlpha)) { return false; }
                        definition.outputAlpha = outAlpha;
                    }
                }
            }
            if (module.contains("uniform") && !module["uniform"].is_null()) {
                if (!module["uniform"].is_object()) { return false; }
                const auto& uniform = module["uniform"];
                if (uniform.contains("fields")) {
                    if (!uniform["fields"].is_array()) { return false; }
                    for (const auto& field : uniform["fields"]) {
                        if (!field.is_object()) { return false; }
                    }
                    definition.uniforms = uniform["fields"].size();
                }
            }
            definition.floatOutput =
                kind == "fragment" || (module.contains("working") && module["working"].is_object());
            parsed.emplace(name, std::move(definition));
        }
        for (auto& [name, definition] : parsed) {
            registry.modules.emplace(name, std::move(definition));
        }
        return true;
    } catch (...) {
        return false;
    }
}

} // namespace nt::realtime
