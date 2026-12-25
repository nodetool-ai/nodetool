#pragma once

// `timeline-ops`: edit operation CLI for the conformance script and tooling.
// Reads `{"fn": name, "args": [...]}` or `{"calls": [...]}` on stdin (or
// newline-delimited JSON requests with `--jsonl`) and prints `{"result": ...}`
// or `{"error": message}`. The arguments match the TypeScript functions, with
// sets represented as arrays.

namespace nt::edit {

int runOpCli(int argc, char** argv);

}  // namespace nt::edit
