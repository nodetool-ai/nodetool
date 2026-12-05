// In-memory snapshot history for the standalone document editor preview.
// A history belongs to one document, so it resets when the session switches file.
// Thread affinity: UI thread only.
#pragma once

#include <QObject>

#include <vector>

#include "PreviewSession.h"
#include "model/DocumentController.h"

struct PreviewHistory {
    std::vector<nt::document_editor::DocumentSnapshotEntry> snapshots;
    int nextVersion = 1;
};

// Snapshots from the demo document or from file A must never be restorable into
// file B, so a file switch clears them and restarts versions at 1.
// `history` is borrowed and must outlive both objects.
inline void resetHistoryOnFileChange(
    PreviewSession &session, nt::document_editor::DocumentController &controller, PreviewHistory &history) {
    QObject::connect(&session, &PreviewSession::currentFileChanged, &controller, [&controller, &history]() {
        history.snapshots.clear();
        history.nextVersion = 1;
        controller.setSnapshotsList(history.snapshots);
    });
}
