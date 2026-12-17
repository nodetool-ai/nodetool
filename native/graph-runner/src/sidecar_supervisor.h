#pragma once

#include "nodetool/provider_bridge.h"

#include <filesystem>
#include <memory>
#include <string>

namespace gr::cli {

struct SidecarSupervisorOptions {
  std::filesystem::path dataDir;
  std::filesystem::path sidecarScript;
  std::filesystem::path nodeBinary;
  std::filesystem::path daemonBinary;
  // Optional pre-running sidecar endpoint (skips child spawn).
  std::string endpointUrl;
  std::string token;
};

// Lazily starts and supervises a local `packages/sidecar/dist/sidecar.mjs`
// child process for `nodetool-graph-runner` in daemon mode.
//
// Thread-safe. `resolver()` returns a callback safe to invoke from host I/O
// lane threads; destroying the supervisor stops any spawned child process.
class SidecarSupervisor final {
public:
  explicit SidecarSupervisor(SidecarSupervisorOptions options);
  ~SidecarSupervisor();
  SidecarSupervisor(const SidecarSupervisor&) = delete;
  SidecarSupervisor& operator=(const SidecarSupervisor&) = delete;

  // Returns an endpoint resolver bound weakly to this supervisor.
  SidecarEndpointResolver resolver() const;
  // Stops any running child process. Idempotent.
  void shutdown();

private:
  struct State;
  // Shared with endpoint resolver callbacks (via weak_ptr) so a late callback
  // never dereferences a destroyed supervisor.
  std::shared_ptr<State> state_;
};

}  // namespace gr::cli
