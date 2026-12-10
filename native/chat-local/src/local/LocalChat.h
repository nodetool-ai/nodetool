#pragma once

#include "backend/HostProviderChatBackend.h"

#include <nodetool/app_host/app_host.h>

#include <memory>

namespace nt::chat {

// The chat backend of local mode: agent turns run in the provider sidecar, a
// Node child process, with no server. The keys, the tool rules, the threads
// and the messages are those of `host`. `options` with no sidecar script takes
// NODETOOL_PROVIDER_SIDECAR from the environment, then provider-sidecar.mjs in
// the package's `modules` folder, then the script of the build. With no Node
// path it takes NODETOOL_NODE, then the package's backend/runtime/node, then
// "node" on PATH. The threads and the messages go to the owner of the database: the
// datastore of this process, or nodetool-daemon through rows.write.v1 when the
// daemon owns it. Returns null when `host` is remote, or when its daemon lacks
// rows.write.v1.
//
// GUI thread only: the backend is a QObject of the calling thread. The caller
// owns it and declares it before the ChatSession that uses it. The backend
// shares the row reads, the settings and the secrets of `host`, so it stays
// valid after `host` shuts down and answers each call with an error then.
std::unique_ptr<HostProviderChatBackend> openLocalChatBackend(const nodetool::app::AppHost& host,
                                                              nodetool::ProviderOptions options = {});

}  // namespace nt::chat
