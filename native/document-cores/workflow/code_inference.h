#pragma once

#include <string>
#include <string_view>
#include <vector>

// Zero-dependency Qt-free/QuickJS-free C++20 ECMAScript lexer and
// lexical-scope/return analyzer for `nodetool.code.Code` bodies.
// Matches `packages/node-sdk/src/code-analysis.ts`.
// Free functions with no mutable static state: safe on any thread.
namespace nodetool::document_cores::workflow {

struct ReturnShape {
    // Object literal keys in source order (deduplicated).
    std::vector<std::string> keys;
    // True when a spread, computed non-string key, or non-literal expression hides keys.
    bool opaque = false;
    // True when the returned expression cannot be an object with named keys.
    bool notAnObject = false;
};

struct CodeAnalysisResult {
    bool parseOk = true;
    std::vector<std::string> inputsRead;
    bool inputsOpaque = false;
    std::vector<std::string> streamNames;
    bool streamNonLiteral = false;
    bool streamUsesAny = false;
    std::vector<std::string> outputCallNames;
    bool outputCallNonLiteral = false;
    std::vector<std::vector<ReturnShape>> topLevelReturnShapes;
    std::vector<std::string> inferredInputs;
    std::vector<std::string> inferredOutputs;
};

// Full analysis matching `packages/node-sdk/src/code-analysis.ts`.
CodeAnalysisResult analyzeCodeBody(std::string_view code);

// Matches `inferredCodeInputNames` in `packages/node-sdk/src/code-analysis.ts`.
std::vector<std::string> inferredCodeInputNames(std::string_view code);

// Matches `inferredCodeOutputNames` in `packages/node-sdk/src/code-analysis.ts`.
std::vector<std::string> inferredCodeOutputNames(std::string_view code);

// True if `name` is non-empty and not in CODE_NODE_OWN_PROPERTIES.
bool isUserCodeHandleName(std::string_view name) noexcept;

} // namespace nodetool::document_cores::workflow
