#pragma once

#include "fetch_client.h"

#include <quickjs.h>
#include <memory>

namespace exp_qjs {

// Bridges C++ fetch() calls in QuickJS directly to FetchClient.
// Thread affinity: QuickJS main thread only.
class FetchBridge {
public:
  explicit FetchBridge(FetchClient& client);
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

// Installs native C++ Blob, File, FormData, and console globals on `ctx`.
void installFormDataAndConsole(JSContext* ctx);

}  // namespace exp_qjs
