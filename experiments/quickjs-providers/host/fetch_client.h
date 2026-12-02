#pragma once

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>

namespace exp_qjs {

using HeaderPair = std::pair<std::string, std::string>;

struct HostFetchConfig {
  // Maps an origin prefix (e.g. "https://api.openai.com") to a replacement
  // prefix (e.g. "http://127.0.0.1:43210/openai").
  std::unordered_map<std::string, std::string> originMap;
  // Maps an original request origin (e.g. "https://api.openai.com") to headers
  // the host injects, replacing any guest header of the same name.
  std::unordered_map<std::string, std::vector<HeaderPair>> originHeaders;
};

struct FetchRequest {
  std::string method = "GET";
  std::string url;
  std::vector<HeaderPair> headers;
  std::vector<uint8_t> body;
};

enum class FetchEventKind {
  Headers,
  Chunk,
  End,
};

struct FetchEvent {
  uint64_t streamId = 0;
  FetchEventKind kind = FetchEventKind::End;
  int status = 0;
  std::string statusText;
  std::vector<HeaderPair> headers;
  std::vector<uint8_t> chunk;
  bool ok = true;
  bool aborted = false;
  std::string errorMessage;
};

// Streaming HTTP client backed by a single curl_multi network thread.
//
// Thread affinity:
// - Public methods (open, cancel, shutdown) are thread-safe (synchronized by
//   mutex_).
// - All libcurl handle manipulation runs exclusively on netThread_.
// - EventCallback is invoked on netThread_; callers must hand events off to
//   their own thread via a synchronized queue.
class FetchClient {
public:
  using EventCallback = std::function<void(FetchEvent)>;

  FetchClient(HostFetchConfig config, EventCallback onEvent);
  ~FetchClient();

  FetchClient(const FetchClient&) = delete;
  FetchClient& operator=(const FetchClient&) = delete;

  uint64_t open(FetchRequest request);
  void cancel(uint64_t streamId);
  void shutdown();

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace exp_qjs
