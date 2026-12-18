#pragma once
// Custom WGSL fragment shader validation and error line-mapping (realtime
// design section 9.6, RT-F44, RT-R7). Core header: no WebGPU dependency.
#include "plan.h"

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace nt::realtime {

inline constexpr std::string_view CUSTOM_SHADER_MODULE_PREFIX = "custom:";

// Prepare-thread value: validated metadata for one custom WGSL fragment shader
// entry from `plan["render"]["customShaders"]`.
struct CustomShaderUniformSpec {
    std::string name;
    std::string type; // f32, i32, u32, vec2f, vec3f, vec4f
    unsigned offset = 0;
    unsigned width = 1;
    bool integer = false;
};

struct CustomShaderInputBinding {
    std::string name;
    std::string colorSpace;
    std::string alpha;
    bool optional = false;
};

struct CustomShaderDefinition {
    std::string module;
    std::string node;
    std::string source;
    std::string wgsl;
    std::string vertexEntryPoint;
    std::string entryPoint;
    std::uint32_t sourceLineOffset = 0;
    std::uint32_t sourceLineCount = 0;
    std::vector<CustomShaderInputBinding> inputs;
    std::vector<CustomShaderUniformSpec> uniforms;
    unsigned uniformSize = 0;
};

// Pure value: mapped 1-based user-source location derived from wrapped WGSL.
struct CustomShaderLocation {
    std::uint32_t line = 0;
    std::uint32_t column = 0;
    bool inUserSource = false;
    bool inPreamble = false;
    bool inEpilogue = false;
};

// Pure value: diagnostic produced when compiling a custom WGSL shader fails.
struct CustomShaderDiagnostic {
    std::string node;
    std::uint32_t wrappedLine = 0;
    std::uint32_t wrappedColumn = 0;
    std::uint32_t sourceLine = 0;
    std::uint32_t sourceColumn = 0;
    bool mapped = false;
    bool inUserSource = false;
    std::string message;
};

// Count lines in a normalized WGSL text buffer (0 for empty, otherwise
// 1 + number of '\n' characters).
std::uint32_t countWgslLines(std::string_view text) noexcept;

// Map a 1-based line (and optional 1-based column) in wrapped WGSL back to the
// user's fragment snippet using the compiler-recorded `sourceLineOffset` and
// `sourceLineCount`.
CustomShaderLocation mapCustomShaderLocation(std::uint32_t wrappedLine,
                                             std::uint32_t wrappedColumn,
                                             std::uint32_t sourceLineOffset,
                                             std::uint32_t sourceLineCount) noexcept;

// Parse wrapped WGSL compiler output (Naga / WebGPU / Tint validation messages)
// and map reported line/column numbers back to the user's source snippet.
CustomShaderDiagnostic mapCustomShaderError(std::string_view node,
                                            std::string_view rawError,
                                            std::uint32_t sourceLineOffset,
                                            std::uint32_t sourceLineCount);

// Prepare-thread only: validate every entry of `plan["render"]["customShaders"]`
// against structural, alignment, and line-map invariants, populating
// `customModules` (for `loadPlan` semantic checking) and optionally `definitions`
// (for GPU preparation). Returns nullopt on success, or the failing node's
// Diagnostic on rejection.
std::optional<Diagnostic> extractCustomShaders(
    const Plan& plan,
    const Registry& builtinRegistry,
    std::unordered_map<std::string, ModuleDefinition>& customModules,
    std::unordered_map<std::string, CustomShaderDefinition>* definitions = nullptr);

} // namespace nt::realtime
