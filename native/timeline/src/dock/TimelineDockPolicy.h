#pragma once

#include "DockLayoutModel.h"

#include <QStringList>

// The timeline editor's dock policy for NodeTool.Dock. Thread-safe: pure
// functions that return values.
//
// The web workspaces port TimelineDockLayout.ts field for field, and
// src/dock/dock-conformance.mjs checks them against it. The native workspaces,
// panel neighbours and the panels each workspace hides exist only here.
namespace nt::dock {

// Editing, Script, Assistant and Review: the web TIMELINE_WORKSPACES, in menu order.
const QStringList& webWorkspaceNames();
// The web workspaces followed by Color, Audio and Music.
const QStringList& workspaceNames();
// The policy without persistence. TimelineDockStore adds the preferences backend.
DockHostPolicy makeTimelineDockPolicy();

} // namespace nt::dock
