#pragma once

#include <nodetool/protocol/validation.h>

#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::protocol::rules {

// C++20 mirrors of packages/protocol/src/schema-rules/{common,timeline,production,storyboards,js-scripts,applications}.ts.
// All functions are pure and thread-safe.

// --- common.ts ---
bool hasAnyField(const JsValue& value);
bool someFieldSet(const std::vector<std::string>& keys, const JsValue& value);

// --- timeline.ts ---
void expressionCurveRange(double min, double max, const JsValue& value, const RefinementContext& ctx);
void noteExpressionTicks(const JsValue& value, const RefinementContext& ctx);
void controllerLaneShape(const JsValue& value, const RefinementContext& ctx);
void uniqueControllerLanes(const JsValue& value, const RefinementContext& ctx);
bool zoneKeyOrder(const JsValue& value);
bool zoneVelocityOrder(const JsValue& value);
bool zoneLoopOrder(const JsValue& value);
bool zoneHasSource(const JsValue& value);
bool iterationWithinCycles(const JsValue& value);
void stepRowShape(const JsValue& value, const RefinementContext& ctx);
bool notOneOf(const std::vector<std::string>& values, const JsValue& value);
std::string declaredTypeMessage(std::string_view noun, const RawIssue& issue);
bool stabilizeSamples(const JsValue& value);
bool deflickerSamples(const JsValue& value);
void clipPatternOrNotes(const JsValue& value, const RefinementContext& ctx);

// --- production.ts ---
bool nonBlankValue(const JsValue& value);
void protectedInputSource(const JsValue& value, const RefinementContext& ctx);
void speechBindingSource(const JsValue& value, const RefinementContext& ctx);
void productionRequirementShape(const JsValue& value, const RefinementContext& ctx);
bool positiveWindow(const JsValue& value);
bool positiveSourceWindow(const JsValue& value);
void candidateResultFits(const JsValue& value, const RefinementContext& ctx);
void snapshotDurations(const JsValue& value, const RefinementContext& ctx);

// --- storyboards.ts ---
void shotGraphicsElements(const JsValue& value, const RefinementContext& ctx);
JsValue cameraFromSentence(const JsValue& value);
void screenplayReferences(const JsValue& value, const RefinementContext& ctx);

// --- js-scripts.ts ---
std::optional<std::string> unrecognizedTestFieldsMessage(const RawIssue& issue);

// --- applications.ts ---
void recipeManifestReferences(const JsValue& value, const RefinementContext& ctx);
void applicationRecipeReferences(const JsValue& value, const RefinementContext& ctx);

} // namespace nodetool::protocol::rules
