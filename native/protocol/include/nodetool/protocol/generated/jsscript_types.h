// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (jsscript)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use jsscript_validators.h for strict Zod-compatible validation before decoding.): 2
//   1. patchJsScriptInput (PatchJsScriptInput, def=object): refine#1
//   2. jsScriptUpdateInput (JsScriptUpdateInput, def=object): refine#1

#pragma once

#include <array>
#include <bitset>
#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <variant>
#include <vector>

namespace nodetool::protocol::jsscript {

// Opaque canonical JSON text for open guest payloads (props, save data, emit payloads).
// Keeps <nlohmann/json.hpp> out of internal headers; parsed only at boundary codecs and ScriptHost.
struct OpaqueJson {
    std::string raw = "null";
    bool operator==(const OpaqueJson&) const = default;
    bool isNull() const noexcept { return raw.empty() || raw == "null"; }
    bool isEmptyObject() const noexcept { return raw.empty() || raw == "{}"; }
};

// Distinguishes an omitted optional key from an explicit JSON null.
template <typename T>
struct Nullable {
    std::optional<T> value;
    bool operator==(const Nullable&) const = default;
};

struct JsScriptPort;
struct JsScriptTestCaseExpectedStreamedItem;
struct JsScriptTestCase;
struct JsScriptPalette;
struct JsScriptDocument;
struct JsScriptResponse;
struct JsScriptListItem;
struct PatchJsScriptInputDocumentInputsItem;
struct PatchJsScriptInputDocumentTestsItemExpectedStreamedItem;
struct PatchJsScriptInputDocumentTestsItem;
struct PatchJsScriptInputDocumentPalette;
struct PatchJsScriptInputDocument;
struct PatchJsScriptInput;
struct JsScriptUpdateInput;
struct JsScriptUpdateOutput;

struct JsScriptPort {
    std::string name{};
    std::string type{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_name = 0;
    static constexpr std::size_t kOmitted_type = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const JsScriptPort&) const = default;
};

struct JsScriptTestCaseExpectedStreamedItem {
    std::string name{};
    OpaqueJson value{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_name = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const JsScriptTestCaseExpectedStreamedItem&) const = default;
};

struct JsScriptTestCase {
    std::string name{};
    std::map<std::string, OpaqueJson> inputs = {};
    std::optional<std::map<std::string, std::vector<OpaqueJson>>> inputStreams{};
    std::optional<std::map<std::string, OpaqueJson>> expect{};
    std::optional<std::vector<JsScriptTestCaseExpectedStreamedItem>> expectedStreamed{};
    static constexpr std::size_t kOmitted_name = 0;
    static constexpr std::size_t kOmitted_inputs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const JsScriptTestCase&) const = default;
};

struct JsScriptPalette {
    std::string category{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_category = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const JsScriptPalette&) const = default;
};

struct JsScriptDocument {
    int64_t schemaVersion{};
    std::string description = std::string("");
    std::string code = std::string("");
    std::vector<JsScriptPort> inputs = {};
    std::vector<JsScriptPort> outputs = {};
    std::vector<std::string> secrets = {};
    double timeoutSeconds = 30.0;
    std::vector<JsScriptTestCase> tests = {};
    std::optional<JsScriptPalette> palette{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_description = 1;
    static constexpr std::size_t kOmitted_code = 2;
    static constexpr std::size_t kOmitted_inputs = 3;
    static constexpr std::size_t kOmitted_outputs = 4;
    static constexpr std::size_t kOmitted_secrets = 5;
    static constexpr std::size_t kOmitted_timeoutSeconds = 6;
    static constexpr std::size_t kOmitted_tests = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const JsScriptDocument&) const = default;
};

struct JsScriptResponse {
    std::string id{};
    std::string projectId{};
    std::string name{};
    JsScriptDocument document{};
    std::string createdAt{};
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_document = 3;
    static constexpr std::size_t kOmitted_createdAt = 4;
    static constexpr std::size_t kOmitted_updatedAt = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const JsScriptResponse&) const = default;
};

struct JsScriptListItem {
    std::string id{};
    std::string projectId{};
    std::string name{};
    std::string description{};
    std::vector<JsScriptPort> inputs{};
    std::vector<JsScriptPort> outputs{};
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_description = 3;
    static constexpr std::size_t kOmitted_inputs = 4;
    static constexpr std::size_t kOmitted_outputs = 5;
    static constexpr std::size_t kOmitted_updatedAt = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const JsScriptListItem&) const = default;
};

struct PatchJsScriptInputDocumentInputsItem {
    std::string name{};
    std::string type{};
    static constexpr std::size_t kOmitted_name = 0;
    static constexpr std::size_t kOmitted_type = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchJsScriptInputDocumentInputsItem&) const = default;
};

struct PatchJsScriptInputDocumentTestsItemExpectedStreamedItem {
    std::string name{};
    OpaqueJson value{};
    static constexpr std::size_t kOmitted_name = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchJsScriptInputDocumentTestsItemExpectedStreamedItem&) const = default;
};

struct PatchJsScriptInputDocumentTestsItem {
    std::string name{};
    std::map<std::string, OpaqueJson> inputs = {};
    std::optional<std::map<std::string, std::vector<OpaqueJson>>> inputStreams{};
    std::optional<std::map<std::string, OpaqueJson>> expect{};
    std::optional<std::vector<PatchJsScriptInputDocumentTestsItemExpectedStreamedItem>> expectedStreamed{};
    static constexpr std::size_t kOmitted_name = 0;
    static constexpr std::size_t kOmitted_inputs = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchJsScriptInputDocumentTestsItem&) const = default;
};

struct PatchJsScriptInputDocumentPalette {
    std::string category{};
    static constexpr std::size_t kOmitted_category = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchJsScriptInputDocumentPalette&) const = default;
};

struct PatchJsScriptInputDocument {
    int64_t schemaVersion{};
    std::string description = std::string("");
    std::string code = std::string("");
    std::vector<PatchJsScriptInputDocumentInputsItem> inputs = {};
    std::vector<PatchJsScriptInputDocumentInputsItem> outputs = {};
    std::vector<std::string> secrets = {};
    double timeoutSeconds = 30.0;
    std::vector<PatchJsScriptInputDocumentTestsItem> tests = {};
    std::optional<PatchJsScriptInputDocumentPalette> palette{};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_description = 1;
    static constexpr std::size_t kOmitted_code = 2;
    static constexpr std::size_t kOmitted_inputs = 3;
    static constexpr std::size_t kOmitted_outputs = 4;
    static constexpr std::size_t kOmitted_secrets = 5;
    static constexpr std::size_t kOmitted_timeoutSeconds = 6;
    static constexpr std::size_t kOmitted_tests = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const PatchJsScriptInputDocument&) const = default;
};

struct PatchJsScriptInput {
    std::optional<std::string> name{};
    std::optional<PatchJsScriptInputDocument> document{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchJsScriptInput&) const = default;
};

struct JsScriptUpdateInput {
    std::optional<std::string> name{};
    std::optional<PatchJsScriptInputDocument> document{};
    std::string id{};
    std::optional<std::string> baseUpdatedAt{};
    std::optional<std::string> editingInstance{};
    std::optional<std::string> mutationId{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const JsScriptUpdateInput&) const = default;
};

struct JsScriptUpdateOutput {
    std::string id{};
    std::string projectId{};
    std::string name{};
    JsScriptDocument document{};
    std::string createdAt{};
    std::string updatedAt{};
    std::optional<bool> replayed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_document = 3;
    static constexpr std::size_t kOmitted_createdAt = 4;
    static constexpr std::size_t kOmitted_updatedAt = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const JsScriptUpdateOutput&) const = default;
};

}  // namespace nodetool::protocol::jsscript
