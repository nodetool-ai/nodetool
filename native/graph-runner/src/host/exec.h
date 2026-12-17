// Allowlisted external subprocess capability (`__host.exec`).
//
// Only logical program ids mapped to verified absolute binary paths in
// HostOptions::execPrograms may run. Never executes arbitrary paths and never
// invokes a shell. Working directories are confined to the run's granted file
// roots and HostOptions::execScratchDir.
//
//   __host.exec.has(program)                  -> boolean
//   __host.exec.run(program, args?, options?) -> Promise<{exitCode, stdout, stderr}>
#pragma once

#include "host/capabilities.h"

namespace gr::host {

void installExec(js::Engine& engine, const js::Value& object, const HostOptions& options);

// Capability descriptor registered in capabilities.cpp.
Capability execCapability();

}  // namespace gr::host
