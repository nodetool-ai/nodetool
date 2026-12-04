// `__host.http`: fetching media refs over https, off unless the embedder sets
// HostOptions::allowHttpFetch. The policy is in http.h, backed by nodetool_net
// (`nodetool::net::Client` and `nodetool::net::EgressPolicy`).
//
//   getAsync(url) -> promise of {status, url, contentType, body: Uint8Array}
//   get(url)      -> the same, synchronously, for calls outside a run
//   bound()       -> whether a run is bound, so getAsync can be used
//
// GET only, no cookies, no proxy, at most 5 redirects and kMaxHttpBodyBytes
// of body. A refused URL or address throws "Refusing to fetch unsafe URL
// ...". getAsync checks the grant and the first URL at the call, then runs
// the fetch on the run's network lane (docs/plans/graph-runner-async-host.md,
// sections 4.7 to 4.9): each fetch owns a local nodetool::net::Client for its
// transfer, forwards the job's stop_token directly to Client::send(), and
// shuts down the client before returning.
#include "host/capabilities.h"
#include "host/http.h"
#include "kernel/job_inputs.h"

#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstring>
#include <memory>
#include <optional>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

using nodetool::jobs::JobOutcome;
using nodetool::jobs::NativeJob;

namespace gr::host {
namespace {

constexpr int kMaxRedirects = 5;
constexpr std::chrono::seconds kConnectTimeout{15};
constexpr std::chrono::seconds kRequestTimeout{120};
// Room for the final URL and the content type, which the HTTP client bounds by
// its header size limit.
constexpr uint64_t kResponseMetadataBytes = uint64_t{256} * 1024U;

[[noreturn]] void refuse(const std::string& url) {
  throw std::runtime_error("Refusing to fetch unsafe URL (must be https to a public host): " + url);
}

std::vector<std::string> parseProtocols(const char* protocols) {
  std::vector<std::string> schemes;
  if (protocols == nullptr) {
    schemes.emplace_back("https");
    return schemes;
  }
  const std::string_view input(protocols);
  std::size_t pos = 0;
  while (pos <= input.size()) {
    const std::size_t comma = input.find(',', pos);
    const std::string_view raw =
        input.substr(pos, comma == std::string_view::npos ? std::string_view::npos : comma - pos);
    const std::size_t first = raw.find_first_not_of(" \t\r\n");
    if (first != std::string_view::npos) {
      const std::size_t last = raw.find_last_not_of(" \t\r\n");
      std::string scheme(raw.substr(first, last - first + 1));
      std::transform(scheme.begin(), scheme.end(), scheme.begin(),
                     [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
      if (!scheme.empty()) {
        schemes.push_back(std::move(scheme));
      }
    }
    if (comma == std::string_view::npos) {
      break;
    }
    pos = comma + 1;
  }
  return schemes;
}

std::shared_ptr<const nodetool::net::EgressPolicy> makeEgressPolicy(const HttpFetchPolicy& policy) {
  nodetool::net::EgressConfig config;
  config.allowedSchemes = parseProtocols(policy.protocols);
  if (config.allowedSchemes.empty()) {
    config.publicMode = nodetool::net::PublicEgressMode::Deny;
    return std::make_shared<nodetool::net::EgressPolicy>(std::move(config));
  }
  config.publicMode = nodetool::net::PublicEgressMode::AllowAll;
  config.urlAllowed = [allowed = policy.urlAllowed](std::string_view url) {
    return allowed != nullptr && allowed(std::string(url));
  };
  config.addressAllowed = [allowed = policy.addressAllowed](const sockaddr* address) {
    return allowed != nullptr && allowed(address);
  };
  return std::make_shared<nodetool::net::EgressPolicy>(std::move(config));
}

// Fetches `start` on the calling thread through a local nodetool::net::Client.
// Returns nullopt when `stop` was requested.
std::optional<HttpResponse> fetch(const std::string& start, const HttpFetchPolicy& policy,
                                  const std::stop_token& stop) {
  if (stop.stop_requested()) {
    return std::nullopt;
  }
  if (policy.urlAllowed == nullptr || !policy.urlAllowed(start)) {
    refuse(start);
  }
  const auto egress = makeEgressPolicy(policy);
  if (egress->classify(start).kind == nodetool::net::EgressRoute::Kind::Refused) {
    refuse(start);
  }

  nodetool::net::ClientOptions options;
  options.maxConcurrent = 1;
  options.defaultConnectTimeout = kConnectTimeout;
  options.defaultTimeout = kRequestTimeout;
  options.useSystemProxy = false;
  options.egress = egress;

  nodetool::net::Client client(std::move(options));

  nodetool::net::Request request;
  request.method = "GET";
  request.url = start;
  request.headers.push_back({"User-Agent", "nodetool-graph-runner"});
  request.maxRedirects = kMaxRedirects;
  request.connectTimeout = kConnectTimeout;
  request.timeout = kRequestTimeout;
  request.maxResponseBytes = kMaxHttpBodyBytes;

  nodetool::Result<nodetool::net::Response> result = client.send(std::move(request), stop).wait(stop);
  if (!result) {
    const nodetool::Error& err = result.error();
    if (stop.stop_requested() || err.code == nodetool::Errc::Cancelled) {
      return std::nullopt;
    }
    const std::string& subject = err.subject.empty() ? start : err.subject;
    if (err.code == nodetool::Errc::NotGranted) {
      refuse(subject);
    }
    if (err.code == nodetool::Errc::Corrupt) {
      throw std::runtime_error("Response too large while fetching: " + subject);
    }
    if (err.code == nodetool::Errc::Invalid && err.message == "too many redirects") {
      throw std::runtime_error("Too many redirects while fetching: " + start);
    }
    throw std::runtime_error("fetch failed: " + err.message);
  }

  const nodetool::net::Response& netResponse = result.value();
  HttpResponse response;
  response.status = netResponse.head.status;
  response.url = netResponse.head.finalUrl;
  if (const auto contentType = netResponse.head.header("content-type"); contentType.has_value()) {
    response.contentType.assign(contentType->data(), contentType->size());
  }
  const auto bytes = netResponse.body.view();
  response.body.resize(bytes.size());
  if (!bytes.empty()) {
    std::memcpy(response.body.data(), bytes.data(), bytes.size());
  }
  return response;
}

// Thread affinity: the network lane thread that runs it, or the worker in
// inline mode. Ownership: unique, through its SubmittedJob. Owns the URL;
// the transfer's client, response and stop live inside run().
class HttpGetJob final : public NativeJob {
public:
  HttpGetJob(std::string url, HttpFetchPolicy policy) : url_(std::move(url)), policy_(policy) {}

  nodetool::jobs::JobCost cost() const override { return {url_.size(), kMaxHttpBodyBytes + kResponseMetadataBytes, 0}; }

  JobOutcome run(std::stop_token stop) override {
    if (stop.stop_requested()) {
      return JobOutcome::stopped();
    }
    std::optional<HttpResponse> response = fetch(url_, policy_, stop);
    if (!response) {
      return JobOutcome{JobOutcome::Kind::Stopped, nullptr, "The fetch was cancelled"};
    }
    return JobOutcome::value(std::make_unique<HttpResponse>(std::move(*response)));
  }

private:
  std::string url_;
  HttpFetchPolicy policy_;
};

js::Value responseObject(js::Engine& en, const HttpResponse& r, js::Value body) {
  js::Value out = en.object();
  en.set(out, "status", en.number(double(r.status)));
  en.set(out, "url", en.string(r.url));
  en.set(out, "contentType", en.string(r.contentType));
  en.set(out, "body", std::move(body));
  return out;
}

}  // namespace

bool isBlockedIpLiteral(const std::string& host) { return nodetool::net::isBlockedIpLiteral(host); }

bool isPublicSocketAddress(const sockaddr* address) { return nodetool::net::isPublicSocketAddress(address); }

bool isSafePublicHttpsUrl(const std::string& url) { return nodetool::net::isSafePublicHttpsUrl(url); }

std::unique_ptr<NativeJob> makeHttpGetJob(std::string url, HttpFetchPolicy policy) {
  return std::make_unique<HttpGetJob>(std::move(url), policy);
}

void installHttp(js::Engine& e, const js::Value& object, const HostOptions& options) {
  const bool allowed = options.allowHttpFetch;
  // Shared with the engine's host state and every function that submits.
  const std::shared_ptr<RunBinding> binding = RunBinding::of(e);
  auto refuseOff = [allowed] {
    if (!allowed) {
      throw std::runtime_error(
          "fetching http(s) URLs is turned off in the native runner (HostOptions::allowHttpFetch)");
    }
  };
  e.set(object, "get", e.function("get", 1, [refuseOff](js::Engine& en, const std::vector<js::Value>& a) {
    refuseOff();
    std::stop_source never;
    std::optional<HttpResponse> r = fetch(a.empty() ? std::string() : en.toString(a[0]), {}, never.get_token());
    if (!r) {
      throw std::runtime_error("The fetch was cancelled");
    }
    return responseObject(en, *r, en.bytes(r->body.data(), r->body.size()));
  }));
  e.set(object, "bound", e.function("bound", 0, [binding](js::Engine& en, const std::vector<js::Value>&) {
    return en.boolean(binding->run() != nullptr);
  }));
  // Cancellable: the run's cancellation rejects it with an AbortError and
  // stops the transfer.
  e.set(object, "getAsync", e.function("getAsync", 1, [refuseOff, binding](js::Engine& en, const std::vector<js::Value>& a) {
    refuseOff();
    AsyncRun* run = binding->run();
    nodetool::jobs::JobExecutor* network = binding->network();
    if (!run) {
      throw std::runtime_error("asynchronous fetches need a running graph");
    }
    if (!network) {
      throw std::runtime_error("asynchronous fetches need a network lane, and the run bound none");
    }
    nodetool::jobs::Reservation reservation = run->reserve();
    if (a.empty() || !en.isString(a[0])) {
      throw std::invalid_argument("url must be a string");
    }
    std::string url = snapshotString(en, a[0], "url", reservation);
    if (!isSafePublicHttpsUrl(url)) {
      refuse(url);
    }
    auto convert = [](ResultConversion& conversion) -> js::Value {
      auto* r = dynamic_cast<HttpResponse*>(conversion.payload());
      if (!r) {
        throw std::logic_error("a fetch delivered an unexpected payload");
      }
      conversion.chargeCopy(r->url.size() + r->contentType.size());
      js::Value body = conversion.adoptBytes(std::move(r->body));
      return responseObject(conversion.engine(), *r, std::move(body));
    };
    return run->submit(*network, makeHttpGetJob(std::move(url)), convert, true, std::move(reservation));
  }));
}

}  // namespace gr::host
