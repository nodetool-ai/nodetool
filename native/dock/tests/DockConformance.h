#pragma once

#include "DockLayoutModel.h"

#include <QJsonObject>

// Thread-safe: stateless functions over value types.
// Answers one oracle request ({method, args, identity}) of the dock-conformance
// scripts with {value} or {error}. Methods: createLayout, presets, hydrate,
// registerMissingPanels (optional preset name), transition, dockDropAction,
// dockMoveToRegion.
QJsonObject dockConformanceResponse(const QJsonObject &request, const DockHostPolicy &policy);

// Reads one request line from stdin and writes the response line to stdout.
int runDockConformanceCli(const DockHostPolicy &policy);
