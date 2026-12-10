#pragma once
// Wires the NodeTool.Workers fleet to the editor's host (P1 of
// docs/plans/native-apps/node-editor-panel-packages.md).

#include "EditorHost.h"
#include "WorkerFleet.h"

#include <memory>

namespace nodetool::node_editor {

// Points `fleet` at `host`: worker.* calls go through EditorRpc, and API keys
// are checked with settings.secrets.validate and stored with Secrets::set.
// A null host clears both, and the panel shows its empty state.
//
// UI thread only. The functions hold the host weakly and deliver replies on
// the fleet's thread through a receiver of the fleet. The fleet owns them, so
// replacing them or destroying the fleet silences every pending reply.
void bindWorkerFleet(workers::WorkerFleet &fleet, const std::shared_ptr<EditorHost> &host);

} // namespace nodetool::node_editor
