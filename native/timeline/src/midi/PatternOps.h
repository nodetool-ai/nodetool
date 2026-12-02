#pragma once

// Step Sequencer assistant operations (SQ49-SQ55) and factory pattern library (SQ44).
// Typed document transforms, so MusicAssistant and the step sequencer can
// validate before committing one undo step through TimelineModel::applyEdit.
//
// Thread affinity: application thread only. Library configuration belongs to the
// application object. Operations reject worker-thread calls before accessing it.

#include "model/generated/TimelineSchema.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QString>
#include <QVariantList>

#include <functional>

namespace nt::midi {

// The outcome of one op. `result` is the tool result for the agent or the UI.
struct StepPatternOpOutcome {
    bool ok = false;
    schema::Root root;  // the next document. Null: the op changed nothing.
    QJsonObject result;
    QString error;
};

// Makes the id of a new clip or track. Empty: a random UUID. Tests pass a counter.
using StepPatternIds = std::function<QString()>;

// The 32 step sequencer tool schemas (SQ49-SQ55), each with `timeline_id`
// required and no other property allowed (TS strictParams).
[[nodiscard]] QVariantList stepPatternAssistantTools();

// True when the op's contract has argument `key` (for example `clipId`).
[[nodiscard]] bool stepPatternOpTakes(const QString& op, const QString& key);

// True for any of the 32 tools, with or without the `ui_timeline_` prefix.
[[nodiscard]] bool isStepPatternTool(const QString& name);

// Canonical op name ("get_pattern", "set_steps", ...) or empty if unknown.
[[nodiscard]] QString canonicalStepPatternOp(const QString& name);

// All 32 factory step patterns (24) and templates (8) exported from TS.
[[nodiscard]] QJsonArray factoryStepPatternLibrary();

// The folder that holds the user step pattern library (SQ44): one JSON file per
// pattern under <root>/<Patterns|Templates>/<folder>/. Empty (the default) means
// no user library: saves return the pattern only and folder ops fail. The app
// sets it once at startup. Application thread only. Worker-thread setters are ignored.
[[nodiscard]] QString stepPatternLibraryRootForAppData(const QString& appData);
void setUserStepPatternLibraryRoot(const QString& root);
[[nodiscard]] QString userStepPatternLibraryRoot();

// Runs one op on the typed document (typed-document.md D9). A null `root`
// reads as an empty document. Library operations also persist files.
[[nodiscard]] StepPatternOpOutcome runStepPatternOp(const schema::Root& root, const QString& name, const QJsonObject& args,
                                                    const StepPatternIds& newId = {});

}  // namespace nt::midi
