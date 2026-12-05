#pragma once
// Wires package panels to the editor's host (A6 of
// docs/plans/native-apps/node-editor-migration.md).

#include "EditorHost.h"
#include "ProjectFiles.h"
#include "RunTraceController.h"

#include <memory>

namespace nodetool::node_editor {

// Points `files` at `host`: listings and moves go through EditorRpc tRPC,
// timeline reads through EditorRpc::rest, and copies through
// EditorRpc::upload. A null host clears the backend, and the tree lists
// nothing. Keeps the origin that `files` already has.
//
// UI thread only. The functions hold the host weakly and deliver replies on
// the tree's thread through a receiver of the tree. The tree owns them, so
// replacing them or destroying the tree silences every pending reply.
void bindProjectFiles(files::ProjectFiles &files, const std::shared_ptr<EditorHost> &host);

// Points `trace` at `host`: runs.* queries go through EditorRpc::query. A
// null host clears the query. Same thread and ownership rules as above.
void bindRunTrace(runtrace::RunTraceController &trace, const std::shared_ptr<EditorHost> &host);

} // namespace nodetool::node_editor
