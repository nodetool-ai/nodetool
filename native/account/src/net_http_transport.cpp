#include "nodetool/account/net_http_transport.h"

#include "nodetool/account/origin.h"

#include <nodetool/net/client.h>

#include <algorithm>
#include <chrono>
#include <cstddef>
#include <cstring>
#include <exception>
#include <mutex>
#include <optional>
#include <stop_token>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::account {
namespace {

constexpr std::chrono::milliseconds kMaxConnectTimeout{15000};

constexpr char toLowerAsciiChar(char c) noexcept {
  return (c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : c;
}

bool equalsIgnoreCaseAscii(std::string_view a, std::string_view b) noexcept {
  if (a.size() != b.size()) {
    return false;
  }
  for (std::size_t i = 0; i < a.size(); ++i) {
    if (toLowerAsciiChar(a[i]) != toLowerAsciiChar(b[i])) {
      return false;
    }
  }
  return true;
}

} // namespace

// Thread affinity: thread-safe. `mutex` guards lazy creation of `client`; once
// created, `client` lives until `~Impl()` and `nodetool::net::Client::send()`
// is thread-safe. Startup exceptions are caught and leave `client` null so a
// later `send()` can retry cleanly.
struct NetHttpTransport::Impl {
  // Calling-thread return value from ensureClient().
  struct ClientInitResult {
    nodetool::net::Client* client = nullptr;
    std::string error;
  };

  std::mutex mutex;
  std::unique_ptr<nodetool::net::Client> client;  // guarded by mutex during lazy initialization

  ClientInitResult ensureClient() {
    std::lock_guard lock(mutex);
    if (client) {
      return {client.get(), {}};
    }
    try {
      nodetool::net::ClientOptions options;
      options.useSystemProxy = true;
      client = std::make_unique<nodetool::net::Client>(std::move(options));
      return {client.get(), {}};
    } catch (const std::exception& ex) {
      client.reset();
      return {nullptr, ex.what()};
    } catch (...) {
      client.reset();
      return {nullptr, "failed to initialize HTTP client"};
    }
  }
};

NetHttpTransport::NetHttpTransport() : impl_(std::make_unique<Impl>()) {}

NetHttpTransport::~NetHttpTransport() = default;
NetHttpTransport::NetHttpTransport(NetHttpTransport&&) noexcept = default;
NetHttpTransport& NetHttpTransport::operator=(NetHttpTransport&&) noexcept = default;

HttpResponse NetHttpTransport::send(const HttpRequest& request) {
  HttpResponse response;
  if (!impl_) {
    return response;
  }
  if (request.cancel && request.cancel->cancelled()) {
    return response;
  }
  if (request.timeout.count() <= 0) {
    return response;
  }
  const auto deadline = nodetool::net::detail::saturatingDeadline(std::chrono::steady_clock::now(), request.timeout);
  if (!request.requiredOrigin.empty()) {
    // A request that carries a credential goes only to its own origin.
    const std::optional<std::string> origin = httpsOriginOfUrl(request.url);
    if (!origin || *origin != request.requiredOrigin) {
      return response;
    }
  }

  const auto init = impl_->ensureClient();
  if (init.client == nullptr) {
    return response;
  }
  if (std::chrono::steady_clock::now() >= deadline) {
    return response;
  }

  nodetool::net::Request netRequest;
  netRequest.method = request.method.empty() ? std::string("GET") : request.method;
  netRequest.url = request.url;
  // Case-insensitive, last-value-wins header replacement (including Authorization / Content-Type).
  netRequest.headers.reserve(request.headers.size());
  for (const auto& [name, value] : request.headers) {
    auto it = std::find_if(netRequest.headers.begin(), netRequest.headers.end(),
                           [&](const nodetool::net::Header& existing) {
                             return equalsIgnoreCaseAscii(existing.name, name);
                           });
    if (it != netRequest.headers.end()) {
      it->name = name;
      it->value = value;
    } else {
      netRequest.headers.push_back({name, value});
    }
  }
  if (!request.body.empty()) {
    std::vector<std::byte> bytes(request.body.size());
    std::memcpy(bytes.data(), request.body.data(), request.body.size());
    netRequest.body = nodetool::Bytes(std::move(bytes));
  }
  // Never follow redirects so credentials cannot reach another origin.
  netRequest.maxRedirects = 0;
  netRequest.timeout = request.timeout;
  netRequest.deadline = deadline;
  netRequest.connectTimeout = std::min(request.timeout, kMaxConnectTimeout);

  const std::stop_token stop = request.cancel ? request.cancel->stopToken() : std::stop_token{};
  nodetool::Result<nodetool::net::Response> result =
      init.client->send(std::move(netRequest), stop).wait(stop);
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
