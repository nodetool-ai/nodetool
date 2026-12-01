#pragma once

// The JSON form of a typed assistant edit, for the callers that hold a
// document as JSON: the command line (AssistCli), the web conformance oracles
// and their JSON entry points (AssistDocument.h, TranscriptBeats.h, ShotPlan.h,
// LinkedWorkflow.h, TranscriptRequest.h, AgentBridge assistantEdit). The edit
// itself reads and writes the typed document (StoryEdits.h). UI code calls the
// typed edit on the live root.
//
// Thread affinity: a free function on values. Any thread can run it.

#include "model/DocumentEdit.h"
#include "model/generated/TimelineSchema.h"

#include <QJsonObject>

#include <memory>

namespace nt::aiassist::typed {

// Runs `edit` on `raw`. A no-op returns `raw` unchanged. A refusal throws, as the edit throws.
inline QJsonObject viaTyped(const QJsonObject& raw, app::EditResult (*edit)(const schema::Root&, const QJsonObject&),
                            const QJsonObject& payload) {
    // The document is read as it stands, with no load-time defaults, so an untouched part keeps its JSON form.
    const auto root = std::make_shared<const schema::Document>(schema::Document::fromJson(raw));  // json-boundary: a JSON caller
    const auto result = edit(root, payload);
    return result.root ? result.root->toJson() : raw;  // json-boundary: back to the JSON caller
}

}  // namespace nt::aiassist::typed
