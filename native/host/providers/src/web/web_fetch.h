#pragma once

#include "../provider_net.h"

#include <quickjs.h>
#include <memory>

namespace nodetool::host::web {

// Bridges C++ fetch() calls in QuickJS directly to ProviderNet.
// Thread affinity: QuickJS main thread only.
class FetchBridge {
public:
  explicit FetchBridge(ProviderNet& client);
  ~FetchBridge();

  FetchBridge(const FetchBridge&) = delete;
  FetchBridge& operator=(const FetchBridge&) = delete;

  void install(JSContext* ctx);
  void handleFetchEvent(JSContext* ctx, FetchEvent ev);
  bool hasActiveTransfers() const;
  void clearAll(JSRuntime* rt);

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

// Installs native C++ FormData and console globals on `ctx`.
void installFormDataAndConsole(JSContext* ctx);

}  // namespace nodetool::host::web
