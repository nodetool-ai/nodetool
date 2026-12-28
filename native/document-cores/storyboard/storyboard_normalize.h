#pragma once

// Canonical, Qt-free storyboard document ingestion normalization.
// Operates directly on savejson::Ordered to preserve key ordering and exact
// 64-bit integers without converting to unordered JSON.
//
// Thread affinity: pure functions with no mutable state; safe on any thread.

#include "common/save_json.h"

#include <string>
#include <string_view>
#include <vector>

namespace nodetool::document_cores::storyboard {

struct NormalizationDiagnostic {
    std::string path;
    std::string code;
    std::string message;
};

struct NormalizationResult {
    bool ok = true;
    bool migrated = false;
    savejson::Ordered document;
    std::vector<NormalizationDiagnostic> diagnostics;
    std::string errorMessage;
};

// Normalizes a single shot's `camera` field in place following the canonical
// `cameraFromSentence` rule:
//   - missing -> missing
//   - nonempty string -> {"movement": trimmed}
//   - whitespace-only string -> omitted
//   - object -> preserved (including unknown extensions)
//   - null -> preserved explicitly
//   - array / number / boolean -> fails with shot id and field path
bool normalizeShotCameraInPlace(
    savejson::Ordered& shot,
    std::string_view pathPrefix,
    bool& migrated,
    std::vector<NormalizationDiagnostic>& diagnostics,
    std::string& errorOut);

// Normalizes a storyboard inner document (the object containing `shots`) in place.
bool normalizeStoryboardInnerInPlace(
    savejson::Ordered& innerDoc,
    std::string_view pathPrefix,
    bool& migrated,
    std::vector<NormalizationDiagnostic>& diagnostics,
    std::string& errorOut);

// Normalizes a working copy of a bare or wrapped storyboard document.
// Idempotent: normalizing an already-normalized document returns migrated == false.
NormalizationResult normalizeStoryboardDocument(
    const savejson::Ordered& input,
    bool wrapped = false);

} // namespace nodetool::document_cores::storyboard
