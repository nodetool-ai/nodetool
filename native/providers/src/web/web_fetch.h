#pragma once

#include <nodetool/net/client.h>

#include <quickjs.h>

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace nodetool::web {

enum class FetchEventKind : std::uint8_t { Headers, Chunk, End };

struct FetchEvent {
  std::uint64_t streamId = 0;
  FetchEventKind kind = FetchEventKind::End;
  int status = 0;
  std::string statusText;
  std::vector<net::Header> headers;
  std::vector<uint8_t> chunk;
  bool ok = true;
  bool aborted = false;
  std::string errorMessage;
};

// Bridges C++ fetch() calls in QuickJS directly to nodetool::net::Client.
// Thread affinity: QuickJS main thread only.
class FetchBridge {
public:
  using EventCallback = std::function<void(FetchEvent)>;
  FetchBridge(net::Client& client, EventCallback onEvent);
  ~FetchBridge();

  FetchBridge(const FetchBridge&) = delete;
  FetchBridge& operator=(const FetchBridge&) = delete;

  void install(JSContext* ctx);
  void handleFetchEvent(JSContext* ctx, FetchEvent ev);
  bool hasActiveTransfers() const;
  void clearAll(JSRuntime* rt);

private:
  struct Impl;
  // Shared weakly with JS fetch closures and AbortSignal/ReadableStream callbacks
  // so no callback holds a raw Impl* (native-rules #1, #12).
  std::shared_ptr<Impl> impl_;
};

// Installs native C++ FormData and console globals on `ctx`.
void installFormDataAndConsole(JSContext* ctx);

}  // namespace nodetool::web
