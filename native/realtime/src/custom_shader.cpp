#include "nodetool/realtime/custom_shader.h"

#include <algorithm>
#include <cctype>
#include <charconv>
#include <limits>
#include <unordered_set>

namespace nt::realtime {
namespace {

bool isAsciiDigit(char ch) noexcept {
    return ch >= '0' && ch <= '9';
}

bool isWgslIdentifier(std::string_view name) noexcept {
    if (name.empty()) { return false; }
    const unsigned char first = static_cast<unsigned char>(name[0]);
    if (!((first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z') || first == '_')) {
        return false;
    }
    for (std::size_t i = 1; i < name.size(); ++i) {
        const unsigned char c = static_cast<unsigned char>(name[i]);
        const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
        if (!ok) { return false; }
    }
    return true;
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

} // namespace

std::uint32_t countWgslLines(std::string_view text) noexcept {
    if (text.empty()) { return 0; }
    std::uint32_t lines = 1;
    for (const char ch : text) {
        if (ch == '\n') { ++lines; }
    }
    return lines;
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
    if (!plan.contains("render") || !plan["render"].is_object() || !plan["render"].contains("customShaders")) {
        return std::nullopt;
    }
    const auto& list = plan["render"]["customShaders"];
    if (!list.is_array()) {
        return Diagnostic{"$render", "structure", "render.customShaders must be an array"};
    }

    for (const auto& entry : list) {
        const auto node = entry["node"].get<std::string>();
        const auto module = entry["module"].get<std::string>();
        if (!module.starts_with(CUSTOM_SHADER_MODULE_PREFIX) || module.size() <= CUSTOM_SHADER_MODULE_PREFIX.size()) {
            return Diagnostic{node, "custom_shader", "Custom shader module must start with 'custom:'"};
        }
        if (builtinRegistry.modules.contains(module) || customModules.contains(module)) {
            return Diagnostic{node, "duplicate_module", "Duplicate or colliding custom shader module: " + module};
        }

        const auto source = entry["source"].get<std::string>();
        const auto wgsl = entry["wgsl"].get<std::string>();
        const auto vertexEntry = entry["vertexEntryPoint"].get<std::string>();
        const auto entryPoint = entry["entryPoint"].get<std::string>();
        const auto offset = entry["sourceLineOffset"].get<std::uint32_t>();
        const auto lineCount = entry["sourceLineCount"].get<std::uint32_t>();

        const auto actualSourceLines = countWgslLines(source);
        if (actualSourceLines == 0 || actualSourceLines != lineCount) {
            return Diagnostic{node, "custom_shader", "Custom shader sourceLineCount does not match source line count"};
        }
        const auto wrappedLines = countWgslLines(wgsl);
        if (static_cast<std::uint64_t>(offset) + static_cast<std::uint64_t>(lineCount) > wrappedLines) {
            return Diagnostic{node, "custom_shader", "Custom shader sourceLineOffset/sourceLineCount exceed wrapped WGSL lines"};
        }

        const unsigned uniformSize = entry["uniformSize"].get<unsigned>();
        if (uniformSize % 4 != 0) {
            return Diagnostic{node, "custom_shader", "Custom shader uniformSize must be a multiple of 4 bytes"};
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
        def.uniformSize = uniformSize;

        std::unordered_set<std::string> inputNames;
        for (const auto& input : entry["inputs"]) {
            const auto name = input["name"].get<std::string>();
            if (!isWgslIdentifier(name) || !inputNames.insert(name).second) {
                return Diagnostic{node, "custom_shader", "Invalid or duplicate custom shader texture input: " + name};
            }
            const auto colorSpace = input["colorSpace"].get<std::string>();
            const auto alpha = input["alpha"].get<std::string>();
            const bool optional = input.value("optional", false);
            modDef.inputs.emplace(name, TextureInput{colorSpace, alpha, std::nullopt, optional});
            def.inputs.push_back({name, colorSpace, alpha, optional});
        }

        std::unordered_set<std::string> uniformNames;
        std::vector<bool> occupied(uniformSize / 4, false);
        for (const auto& field : entry["uniforms"]) {
            const auto name = field["name"].get<std::string>();
            const auto type = field["type"].get<std::string>();
            const unsigned fieldOffset = field["offset"].get<unsigned>();
            unsigned width = 0;
            unsigned align = 0;
            bool integer = false;
            if (!isWgslIdentifier(name) || !uniformNames.insert(name).second) {
                return Diagnostic{node, "custom_shader", "Invalid or duplicate custom shader uniform: " + name};
            }
            if (!uniformFieldLayout(type, width, align, integer)) {
                return Diagnostic{node, "custom_shader", "Unsupported custom shader uniform type: " + type};
            }
            if (fieldOffset % align != 0 || fieldOffset > uniformSize || width * 4 > uniformSize - fieldOffset) {
                return Diagnostic{node, "custom_shader", "Custom shader uniform exceeds or misaligns uniform block: " + name};
            }
            for (unsigned lane = 0; lane < width; ++lane) {
                if (occupied[fieldOffset / 4 + lane]) {
                    return Diagnostic{node, "custom_shader", "Overlapping custom shader uniform field: " + name};
                }
                occupied[fieldOffset / 4 + lane] = true;
            }
            def.uniforms.push_back({name, type, fieldOffset, width, integer});
        }
        if (def.uniforms.empty() && uniformSize != 0) {
            return Diagnostic{node, "custom_shader", "Custom shader with zero uniforms must have uniformSize 0"};
        }
        if (!def.uniforms.empty() && uniformSize == 0) {
            return Diagnostic{node, "custom_shader", "Custom shader with uniforms requires non-zero uniformSize"};
        }
        modDef.uniforms = def.uniforms.size();

        customModules.emplace(module, std::move(modDef));
        if (definitions) {
            definitions->emplace(module, std::move(def));
        }
    }

    return std::nullopt;
}

} // namespace nt::realtime
