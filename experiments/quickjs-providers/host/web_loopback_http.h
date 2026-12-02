#pragma once

#include <quickjs.h>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace exp_qjs {

struct LoopbackHttpReply;

struct LoopbackHttpRequest {
  uint64_t serverId = 0;
  std::string method;
  std::string url;
  std::vector<std::pair<std::string, std::string>> headers;
  std::string body;
  // Shared ownership justification (native-rules #1): the server thread waits
  // on this condition variable while the QuickJS main thread settles the async
  // handler promise and signals completion.
  std::shared_ptr<LoopbackHttpReply> reply;
};

// Loopback-only (127.0.0.1:0) HTTP/1.1 JSON server host for ACP tool bridges:
//   __hostHttp.serveLoopbackJson(handler) -> { port, close() }
//
// Thread affinity:
// - install/handleRequest/hasActiveServers/clearAll run on the QuickJS main
//   thread only.
// - Each active server runs one background accept/serve thread woken via a
//   self-pipe on close() or shutdown().
class LoopbackHttpHost {
public:
  using RequestCallback = std::function<void(LoopbackHttpRequest)>;

  explicit LoopbackHttpHost(RequestCallback onRequest);
  ~LoopbackHttpHost();

  LoopbackHttpHost(const LoopbackHttpHost&) = delete;
  LoopbackHttpHost& operator=(const LoopbackHttpHost&) = delete;

  void install(JSContext* ctx);
  void handleRequest(JSContext* ctx, LoopbackHttpRequest req);
  bool hasActiveServers() const;
  void shutdown();
  void clearAll(JSRuntime* rt);

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace exp_qjs
