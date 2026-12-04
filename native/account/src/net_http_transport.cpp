#include "nodetool/account/net_http_transport.h"

#include "nodetool/account/origin.h"

#include <nodetool/net/client.h>

#include <algorithm>
#include <chrono>
#include <cstddef>
#include <cstring>
#include <mutex>
#include <optional>
#include <stop_token>
#include <string>
#include <utility>
#include <vector>

namespace nodetool::account {
namespace {

constexpr std::chrono::milliseconds kMaxConnectTimeout{15000};

} // namespace

// Thread affinity: thread-safe. `initOnce` guards one-time lazy creation of
// `client`; `nodetool::net::Client::send()` is thread-safe. Destroyed with
// `NetHttpTransport`, joining the client's worker thread.
struct NetHttpTransport::Impl {
  std::once_flag initOnce;
  std::unique_ptr<nodetool::net::Client> client;

  nodetool::net::Client& ensureClient() {
    std::call_once(initOnce, [this] {
      nodetool::net::ClientOptions options;
      options.useSystemProxy = true;
      client = std::make_unique<nodetool::net::Client>(std::move(options));
    });
    return *client;
  }
};

NetHttpTransport::NetHttpTransport() : impl_(std::make_unique<Impl>()) {}

NetHttpTransport::~NetHttpTransport() = default;

HttpResponse NetHttpTransport::send(const HttpRequest& request) {
  HttpResponse response;
  if (request.cancel && request.cancel->cancelled()) {
    return response;
  }
  if (request.timeout.count() <= 0) {
    return response;
  }
  if (!request.requiredOrigin.empty()) {
    // A request that carries a credential goes only to its own origin.
    const std::optional<std::string> origin = httpsOriginOfUrl(request.url);
    if (!origin || *origin != request.requiredOrigin) {
      return response;
    }
  }

  nodetool::net::Request netRequest;
  netRequest.method = request.method.empty() ? std::string("GET") : request.method;
  netRequest.url = request.url;
  netRequest.headers.reserve(request.headers.size());
  for (const auto& [name, value] : request.headers) {
    netRequest.headers.push_back({name, value});
  }
  if (!request.body.empty()) {
    std::vector<std::byte> bytes(request.body.size());
    std::memcpy(bytes.data(), request.body.data(), request.body.size());
    netRequest.body = nodetool::Bytes(std::move(bytes));
  }
  // Never follow redirects so credentials cannot reach another origin.
  netRequest.maxRedirects = 0;
  netRequest.timeout = request.timeout;
  netRequest.connectTimeout = std::min(request.timeout, kMaxConnectTimeout);

  const std::stop_token stop = request.cancel ? request.cancel->stopToken() : std::stop_token{};
  nodetool::Result<nodetool::net::Response> result =
      impl_->ensureClient().send(std::move(netRequest), stop).wait(stop);
  if (request.cancel && request.cancel->cancelled()) {
    return response;
  }
  if (!result) {
    return response;
  }

  const nodetool::net::Response& netResponse = result.value();
  if (netResponse.head.status <= 0) {
    return response;
  }
  response.status = netResponse.head.status;
  const auto bodySpan = netResponse.body.view();
  if (!bodySpan.empty()) {
    response.body.assign(reinterpret_cast<const char*>(bodySpan.data()), bodySpan.size());
  }
  return response;
}

} // namespace nodetool::account
