// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (jsscript)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#pragma once

#include <nodetool/protocol/generated/jsscript_types.h>
#include <nlohmann/json.hpp>

namespace nodetool::protocol::jsscript {

OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val);
nlohmann::json toJson(const OpaqueJson& val);

JsScriptPort fromJson_JsScriptPort(const nlohmann::json& obj);
nlohmann::json toJson(const JsScriptPort& value);
nlohmann::json toJson_JsScriptPort(const JsScriptPort& value);
JsScriptTestCaseExpectedStreamedItem fromJson_JsScriptTestCaseExpectedStreamedItem(const nlohmann::json& obj);
nlohmann::json toJson(const JsScriptTestCaseExpectedStreamedItem& value);
nlohmann::json toJson_JsScriptTestCaseExpectedStreamedItem(const JsScriptTestCaseExpectedStreamedItem& value);
JsScriptTestCase fromJson_JsScriptTestCase(const nlohmann::json& obj);
nlohmann::json toJson(const JsScriptTestCase& value);
nlohmann::json toJson_JsScriptTestCase(const JsScriptTestCase& value);
JsScriptPalette fromJson_JsScriptPalette(const nlohmann::json& obj);
nlohmann::json toJson(const JsScriptPalette& value);
nlohmann::json toJson_JsScriptPalette(const JsScriptPalette& value);
JsScriptDocument fromJson_JsScriptDocument(const nlohmann::json& obj);
nlohmann::json toJson(const JsScriptDocument& value);
nlohmann::json toJson_JsScriptDocument(const JsScriptDocument& value);
JsScriptResponse fromJson_JsScriptResponse(const nlohmann::json& obj);
nlohmann::json toJson(const JsScriptResponse& value);
nlohmann::json toJson_JsScriptResponse(const JsScriptResponse& value);
JsScriptListItem fromJson_JsScriptListItem(const nlohmann::json& obj);
nlohmann::json toJson(const JsScriptListItem& value);
nlohmann::json toJson_JsScriptListItem(const JsScriptListItem& value);
PatchJsScriptInputDocumentInputsItem fromJson_PatchJsScriptInputDocumentInputsItem(const nlohmann::json& obj);
nlohmann::json toJson(const PatchJsScriptInputDocumentInputsItem& value);
nlohmann::json toJson_PatchJsScriptInputDocumentInputsItem(const PatchJsScriptInputDocumentInputsItem& value);
PatchJsScriptInputDocumentTestsItemExpectedStreamedItem fromJson_PatchJsScriptInputDocumentTestsItemExpectedStreamedItem(const nlohmann::json& obj);
nlohmann::json toJson(const PatchJsScriptInputDocumentTestsItemExpectedStreamedItem& value);
nlohmann::json toJson_PatchJsScriptInputDocumentTestsItemExpectedStreamedItem(const PatchJsScriptInputDocumentTestsItemExpectedStreamedItem& value);
PatchJsScriptInputDocumentTestsItem fromJson_PatchJsScriptInputDocumentTestsItem(const nlohmann::json& obj);
nlohmann::json toJson(const PatchJsScriptInputDocumentTestsItem& value);
nlohmann::json toJson_PatchJsScriptInputDocumentTestsItem(const PatchJsScriptInputDocumentTestsItem& value);
PatchJsScriptInputDocumentPalette fromJson_PatchJsScriptInputDocumentPalette(const nlohmann::json& obj);
nlohmann::json toJson(const PatchJsScriptInputDocumentPalette& value);
nlohmann::json toJson_PatchJsScriptInputDocumentPalette(const PatchJsScriptInputDocumentPalette& value);
PatchJsScriptInputDocument fromJson_PatchJsScriptInputDocument(const nlohmann::json& obj);
nlohmann::json toJson(const PatchJsScriptInputDocument& value);
nlohmann::json toJson_PatchJsScriptInputDocument(const PatchJsScriptInputDocument& value);
PatchJsScriptInput fromJson_PatchJsScriptInput(const nlohmann::json& obj);
nlohmann::json toJson(const PatchJsScriptInput& value);
nlohmann::json toJson_PatchJsScriptInput(const PatchJsScriptInput& value);
JsScriptUpdateInput fromJson_JsScriptUpdateInput(const nlohmann::json& obj);
nlohmann::json toJson(const JsScriptUpdateInput& value);
nlohmann::json toJson_JsScriptUpdateInput(const JsScriptUpdateInput& value);
JsScriptUpdateOutput fromJson_JsScriptUpdateOutput(const nlohmann::json& obj);
nlohmann::json toJson(const JsScriptUpdateOutput& value);
nlohmann::json toJson_JsScriptUpdateOutput(const JsScriptUpdateOutput& value);

}  // namespace nodetool::protocol::jsscript
