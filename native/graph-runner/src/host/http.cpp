// `__host.http`: fetching media refs over https, off unless the embedder sets
// HostOptions::allowHttpFetch. The policy is in http.h, backed by nodetool_net
// (`nodetool::net::Client` and `nodetool::net::EgressPolicy`) when libcurl is
// available (`GR_HAVE_CURL`).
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
// transfer, streams chunks directly into HttpResponse::body via Client::stream()
// (avoiding a second body buffer copy), forwards the job's stop_token directly,
// and shuts down the client before returning.
#include "host/capabilities.h"
#include "host/http.h"
#include "kernel/job_inputs.h"

#include <nlohmann/json.hpp>

#ifdef GR_HAVE_CURL
#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>
#else
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#endif
#endif

#include <algorithm>
#include <chrono>
#include <climits>
#include <cmath>
#include <cstring>
#include <exception>
#include <functional>
#include <limits>
#include <map>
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

#ifdef GR_HAVE_CURL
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

constexpr char toLowerAsciiChar(char c) noexcept {
  return (c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : c;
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
      std::transform(scheme.begin(), scheme.end(), scheme.begin(), toLowerAsciiChar);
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

// Grows `body` up to `maxBytes` while keeping every intermediate capacity
// below `capLimit` at most `capLimit / 2`, so the temporary peak live
// allocation during reallocation (`oldCap + newCap`) never exceeds
// `maxBytes + maxBytes / 2` (matching HttpGetJob::cost()'s output + workspace).
void reserveBounded(std::vector<uint8_t>& body, std::size_t needed, uint64_t maxBytes) {
  if (needed <= body.capacity()) {
    return;
  }
  const std::size_t capLimit =
      static_cast<std::size_t>(std::min<uint64_t>(maxBytes, std::numeric_limits<std::size_t>::max()));
  const std::size_t halfLimit = capLimit / 2U;
  const std::size_t currentCap = body.capacity();
  constexpr std::size_t kInitialReserve = 4096U;
  std::size_t nextCap = 0;
  if (currentCap == 0) {
    nextCap = std::max(needed, kInitialReserve);
  } else if (currentCap > halfLimit / 2U) {
    nextCap = capLimit;
  } else {
    nextCap = std::max(needed, currentCap * 2U);
  }
  if (nextCap > halfLimit) {
    nextCap = capLimit;
  }
  body.reserve(nextCap);
}

using BodyReserver = void (*)(std::vector<uint8_t>&, std::size_t, uint64_t);

// Fetches `start` on the calling thread through a local nodetool::net::Client,
// streaming chunks directly into HttpResponse::body so peak memory stays within
// a single body buffer. Returns nullopt when `stop` was requested.
struct HttpGetOptions {
  std::vector<std::pair<std::string, std::string>> headers;
  std::string redirect = "follow";
  std::stop_token extraStop;
};

char lowerAsciiByte(unsigned char c) noexcept {
  return (c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : static_cast<char>(c);
}

std::optional<HttpResponse> fetchWithReserver(const std::string& start, const HttpFetchPolicy& policy,
                                              const std::stop_token& stop, BodyReserver reserver,
                                              const HttpGetOptions& getOpts = {}) {
  if (stop.stop_requested() || getOpts.extraStop.stop_requested()) {
    return std::nullopt;
  }
  if (policy.urlAllowed == nullptr || !policy.urlAllowed(start)) {
    refuse(start);
  }
  const auto egress = makeEgressPolicy(policy);
  if (egress->classify(start).kind == nodetool::net::EgressRoute::Kind::Refused) {
    refuse(start);
  }

  std::stop_source combinedSource;
  std::optional<std::stop_callback<std::function<void()>>> runStopLink;
  std::optional<std::stop_callback<std::function<void()>>> extraStopLink;
  std::stop_token effectiveStop = stop;
  if (getOpts.extraStop.stop_possible()) {
    runStopLink.emplace(stop, [&combinedSource] { combinedSource.request_stop(); });
    extraStopLink.emplace(getOpts.extraStop, [&combinedSource] { combinedSource.request_stop(); });
    effectiveStop = combinedSource.get_token();
  }

  const uint64_t maxBytes = policy.maxBodyBytes;
  const BodyReserver effectiveReserver = reserver != nullptr ? reserver : &reserveBounded;

  // Declared before `client` so `~Client()` always joins the net worker thread
  // before `response`, `bodyTooLarge`, or `sinkError` goes out of scope (even on exception).
  HttpResponse response;
  bool bodyTooLarge = false;
  std::exception_ptr sinkError;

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
  bool hasUserAgent = false;
  for (const auto& [name, value] : getOpts.headers) {
    std::string lower = name;
    std::transform(lower.begin(), lower.end(), lower.begin(), lowerAsciiByte);
    if (lower == "user-agent") hasUserAgent = true;
    request.headers.push_back({name, value});
  }
  if (!hasUserAgent) {
    request.headers.push_back({"User-Agent", "nodetool-graph-runner"});
  }
  request.maxRedirects = (getOpts.redirect == "follow") ? kMaxRedirects : 0;
  request.connectTimeout = kConnectTimeout;
  request.timeout = kRequestTimeout;
  request.maxResponseBytes = maxBytes;

  nodetool::net::StreamHandlers handlers;
  handlers.onHeaders = [&response](const nodetool::net::ResponseHead&) noexcept {
    response.body.clear();
    return true;
  };
  handlers.onData = [&response, &bodyTooLarge, &sinkError, maxBytes, effectiveStop, effectiveReserver](
                        std::span<const std::byte> chunk,
                        nodetool::net::StreamControl) noexcept -> nodetool::net::SinkAction {
    if (effectiveStop.stop_requested()) {
      return nodetool::net::SinkAction::Abort;
    }
    if (chunk.empty()) {
      return nodetool::net::SinkAction::Continue;
    }
    if (chunk.size() > maxBytes || response.body.size() > maxBytes - chunk.size()) {
      bodyTooLarge = true;
      return nodetool::net::SinkAction::Abort;
    }
    try {
      const std::size_t oldSize = response.body.size();
      const std::size_t newSize = oldSize + chunk.size();
      effectiveReserver(response.body, newSize, maxBytes);
      response.body.resize(newSize);
      std::memcpy(response.body.data() + oldSize, chunk.data(), chunk.size());
      return nodetool::net::SinkAction::Continue;
    } catch (...) {
      sinkError = std::current_exception();
      return nodetool::net::SinkAction::Abort;
    }
  };

  nodetool::Result<nodetool::net::ResponseHead> result =
      client.stream(std::move(request), std::move(handlers), effectiveStop).wait(effectiveStop);
  // Join the worker thread before reading `response`, `bodyTooLarge`, or `sinkError`
  // so early wakeups from `stop` cannot race with an in-flight stream callback.
  (void)client.shutdown();

  if (sinkError) {
    std::rethrow_exception(sinkError);
  }
  if (bodyTooLarge) {
    throw std::runtime_error("Response too large while fetching: " + start);
  }
  if (!result) {
    const nodetool::Error& err = result.error();
    if (effectiveStop.stop_requested() || err.code == nodetool::Errc::Cancelled) {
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

  const nodetool::net::ResponseHead& head = result.value();
  if (getOpts.redirect == "error" && head.status >= 300 && head.status < 400) {
    throw std::runtime_error("Redirect refused while fetching: " + start);
  }
  response.status = head.status;
  response.url = head.finalUrl.empty() ? start : head.finalUrl;
  if (const auto contentType = head.header("content-type"); contentType.has_value()) {
    response.contentType.assign(contentType->data(), contentType->size());
  }
  response.headerEntries.reserve(head.headers.size());
  for (const auto& header : head.headers) {
    std::string lower = header.name;
    std::transform(lower.begin(), lower.end(), lower.begin(), lowerAsciiByte);
    response.headerEntries.emplace_back(std::move(lower), header.value);
  }
  return response;
}

std::optional<HttpResponse> fetch(const std::string& start, const HttpFetchPolicy& policy,
                                  const std::stop_token& stop, const HttpGetOptions& getOpts = {}) {
  return fetchWithReserver(start, policy, stop, &reserveBounded, getOpts);
}

// Thread affinity: the network lane thread that runs it, or the worker in
// inline mode. Ownership: unique, through its SubmittedJob. Owns the URL;
// the transfer's client, response and stop live inside run().
class HttpGetJob final : public NativeJob {
public:
  HttpGetJob(std::string url, HttpFetchPolicy policy, HttpGetOptions getOpts = {})
      : url_(std::move(url)), policy_(policy), getOpts_(std::move(getOpts)) {}

  nodetool::jobs::JobCost cost() const override {
    const uint64_t outputBytes = nodetool::jobs::checkedAdd(policy_.maxBodyBytes, kResponseMetadataBytes);
    const uint64_t workspaceBytes = policy_.maxBodyBytes / 2U;
    const nodetool::jobs::JobCost jobCost{url_.size(), outputBytes, workspaceBytes};
    (void)jobCost.total();
    return jobCost;
  }

  JobOutcome run(std::stop_token stop) override {
    if (stop.stop_requested() || getOpts_.extraStop.stop_requested()) {
      return JobOutcome::stopped();
    }
    std::optional<HttpResponse> response = fetch(url_, policy_, stop, getOpts_);
    if (!response) {
      return JobOutcome{JobOutcome::Kind::Stopped, nullptr, "The fetch was cancelled"};
    }
    return JobOutcome::value(std::make_unique<HttpResponse>(std::move(*response)));
  }

private:
  std::string url_;
  HttpFetchPolicy policy_;
  HttpGetOptions getOpts_;
};

js::Value responseObject(js::Engine& en, const HttpResponse& r, js::Value body) {
  js::Value out = en.object();
  en.set(out, "status", en.number(double(r.status)));
  en.set(out, "url", en.string(r.url));
  en.set(out, "contentType", en.string(r.contentType));
  js::Value entries = en.array(r.headerEntries.size());
  for (size_t i = 0; i < r.headerEntries.size(); ++i) {
    js::Value pair = en.array(2);
    en.setIndex(pair, 0, en.string(r.headerEntries[i].first));
    en.setIndex(pair, 1, en.string(r.headerEntries[i].second));
    en.setIndex(entries, i, pair);
  }
  en.set(out, "headerEntries", entries);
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

namespace detail {

// Test-only entry point exercising the production fetch() streaming sink with
// an injected buffer reserver (e.g., to simulate std::bad_alloc inside onData).
std::optional<HttpResponse> fetchForTestWithReserver(const std::string& start, const HttpFetchPolicy& policy,
                                                     const std::stop_token& stop,
                                                     void (*reserver)(std::vector<uint8_t>&, std::size_t, uint64_t)) {
  return fetchWithReserver(start, policy, stop, reserver);
}

}  // namespace detail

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
  // Per-call cancellation tokens backing JS AbortSignal for getAsync (ASTRA-F-GUEST-13).
  // Thread affinity: engine worker thread only; jobs hold copyable stop_tokens.
  struct HttpCancels {
    int nextId = 0;
    std::map<int, std::stop_source> sources;
  };
  // Shared by cancelToken, cancel, getAsync, and run cleanup on the worker thread.
  auto cancels = std::make_shared<HttpCancels>();
  e.addRunCleanup([cancels] {
    for (auto& [id, src] : cancels->sources) {
      (void)id;
      src.request_stop();
    }
    cancels->sources.clear();
  });
  e.set(object, "cancelToken", e.function("cancelToken", 0, [cancels](js::Engine& en, const std::vector<js::Value>&) {
    if (cancels->sources.size() >= 4096) {
      throw std::runtime_error("HTTP cancel token quota exceeded");
    }
    const int id = ++cancels->nextId;
    cancels->sources.emplace(id, std::stop_source{});
    return en.number(id);
  }));
  e.set(object, "cancel", e.function("cancel", 1, [cancels](js::Engine& en, const std::vector<js::Value>& a) {
    if (a.empty() || !en.isNumber(a[0])) return en.undefined();
    const double raw = en.toNumber(a[0]);
    if (!std::isfinite(raw) || raw < 1.0 || raw > static_cast<double>(INT_MAX) || raw != std::floor(raw)) {
      return en.undefined();
    }
    const auto it = cancels->sources.find(static_cast<int>(raw));
    if (it != cancels->sources.end()) {
      it->second.request_stop();
    }
    return en.undefined();
  }));
  // Cancellable: the run's cancellation or per-call cancelToken rejects it with an
  // AbortError and stops the transfer.
  e.set(object, "getAsync", e.function("getAsync", 1, [refuseOff, binding, cancels](js::Engine& en, const std::vector<js::Value>& a) {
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
    HttpGetOptions getOpts;
    if (a.size() >= 2 && !en.isUndefined(a[1]) && !en.isNull(a[1])) {
      if (!en.isObject(a[1])) {
        throw std::invalid_argument("http.getAsync options must be an object");
      }
      const js::Value opts = a[1];
      const js::Value tokenVal = en.get(opts, "cancelToken");
      if (!en.isUndefined(tokenVal) && !en.isNull(tokenVal)) {
        if (!en.isNumber(tokenVal)) {
          throw std::invalid_argument("http.getAsync cancelToken must be an integer");
        }
        const double raw = en.toNumber(tokenVal);
        if (std::isfinite(raw) && raw >= 1.0 && raw <= static_cast<double>(INT_MAX) && raw == std::floor(raw)) {
          const auto it = cancels->sources.find(static_cast<int>(raw));
          if (it != cancels->sources.end()) {
            getOpts.extraStop = it->second.get_token();
          }
        }
      }
      const js::Value redirectVal = en.get(opts, "redirect");
      if (!en.isUndefined(redirectVal) && !en.isNull(redirectVal)) {
        const std::string mode = en.toString(redirectVal);
        if (mode != "follow" && mode != "manual" && mode != "error") {
          throw std::invalid_argument("Unsupported redirect mode: " + mode);
        }
        getOpts.redirect = mode;
      }
      const js::Value headersVal = en.get(opts, "headers");
      if (!en.isUndefined(headersVal) && !en.isNull(headersVal)) {
        auto addHeader = [&getOpts](const std::string& name, const std::string& value) {
          if (name.find('\r') != std::string::npos || name.find('\n') != std::string::npos ||
              value.find('\r') != std::string::npos || value.find('\n') != std::string::npos) {
            throw std::invalid_argument("Invalid HTTP header containing CR/LF");
          }
          getOpts.headers.emplace_back(name, value);
        };
        if (en.isArray(headersVal)) {
          const size_t n = en.arrayLength(headersVal);
          for (size_t i = 0; i < n; ++i) {
            const js::Value pair = en.getIndex(headersVal, i);
            if (en.isArray(pair) && en.arrayLength(pair) >= 2) {
              addHeader(en.toString(en.getIndex(pair, 0)), en.toString(en.getIndex(pair, 1)));
            }
          }
        } else if (en.isObject(headersVal)) {
          for (const auto& k : en.ownKeys(headersVal)) {
            addHeader(k, en.toString(en.get(headersVal, k)));
          }
        } else {
          throw std::invalid_argument("http.getAsync headers must be an object or array of pairs");
        }
      }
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
    return run->submit(*network, std::make_unique<HttpGetJob>(std::move(url), HttpFetchPolicy{}, std::move(getOpts)),
                       convert, true, std::move(reservation));
  }));
}

#else  // !GR_HAVE_CURL

namespace {

bool isPrivateIpv4(uint32_t addr) {  // host byte order
  const uint8_t a = static_cast<uint8_t>(addr >> 24U);
  const uint8_t b = static_cast<uint8_t>((addr >> 16U) & 0xffU);
  const uint8_t c = static_cast<uint8_t>((addr >> 8U) & 0xffU);
  if (a == 0 || a == 10 || a == 127) return true;
  if (a == 169 && b == 254) return true;
  if (a == 172 && b >= 16 && b <= 31) return true;
  if (a == 192 && b == 168) return true;
  if (a == 192 && b == 0 && (c == 0 || c == 2)) return true;
  if (a == 100 && b >= 64 && b <= 127) return true;
  if (a == 198 && (b == 18 || b == 19)) return true;
  if (a == 198 && b == 51 && c == 100) return true;
  if (a == 203 && b == 0 && c == 113) return true;
  if (a >= 224) return true;
  return false;
}

bool isBlockedIpv6(const uint8_t* b) {
  auto zero = [b](int from, int to) {
    for (int i = from; i < to; ++i) {
      if (b[i] != 0) return false;
    }
    return true;
  };
  auto v4At = [b](int i) {
    return (uint32_t{b[i]} << 24U) | (uint32_t{b[i + 1]} << 16U) | (uint32_t{b[i + 2]} << 8U) | b[i + 3];
  };
  if (zero(0, 15) && (b[15] == 0 || b[15] == 1)) return true;
  if (zero(0, 10) && b[10] == 0xff && b[11] == 0xff) return isPrivateIpv4(v4At(12));
  if (zero(0, 12)) return isPrivateIpv4(v4At(12));
  if (b[0] == 0x00 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b) {
    if (b[4] == 0x00 && b[5] == 0x01) return true;
    if (zero(4, 12)) return isPrivateIpv4(v4At(12));
    return false;
  }
  if (b[0] == 0x01 && b[1] == 0x00 && zero(2, 8)) return true;
  if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x00 && b[3] == 0x00) return true;
  if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x0d && b[3] == 0xb8) return true;
  if (b[0] == 0x20 && b[1] == 0x02) return isPrivateIpv4(v4At(2));
  if ((b[0] & 0xfe) == 0xfc) return true;
  if (b[0] == 0xfe && (b[1] & 0xc0) == 0x80) return true;
  if (b[0] == 0xfe && (b[1] & 0xc0) == 0xc0) return true;
  if (b[0] == 0xff) return true;
  return false;
}

std::string lowerAscii(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(),
                 [](char c) { return (c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : c; });
  return s;
}

}  // namespace

bool isBlockedIpLiteral(const std::string& host) {
  std::string h = lowerAscii(host);
  if (!h.empty() && h.front() == '[') h.erase(0, 1);
  if (!h.empty() && h.back() == ']') h.pop_back();
  const auto zone = h.find('%');
  if (zone != std::string::npos) h.erase(zone);
  in_addr v4{};
  if (inet_pton(AF_INET, h.c_str(), &v4) == 1) return isPrivateIpv4(ntohl(v4.s_addr));
  in6_addr v6{};
  if (inet_pton(AF_INET6, h.c_str(), &v6) == 1) return isBlockedIpv6(v6.s6_addr);
  return false;
}

bool isPublicSocketAddress(const sockaddr* address) {
  if (address == nullptr) return false;
  if (address->sa_family == AF_INET) {
    const auto* sin = reinterpret_cast<const sockaddr_in*>(address);
    return !isPrivateIpv4(ntohl(sin->sin_addr.s_addr));
  }
  if (address->sa_family == AF_INET6) {
    const auto* sin6 = reinterpret_cast<const sockaddr_in6*>(address);
    return !isBlockedIpv6(sin6->sin6_addr.s6_addr);
  }
  return false;
}

bool isSafePublicHttpsUrl(const std::string&) { return false; }

std::unique_ptr<NativeJob> makeHttpGetJob(std::string, HttpFetchPolicy) {
  return nodetool::jobs::makeJob([](std::stop_token) {
    return JobOutcome::failure("fetching URLs is unavailable: the native runner was built without libcurl");
  });
}

void installHttp(js::Engine& e, const js::Value& object, const HostOptions& options) {
  const bool allowed = options.allowHttpFetch;
  auto unavailable = [allowed](js::Engine&, const std::vector<js::Value>&) -> js::Value {
    if (!allowed) {
      throw std::runtime_error(
          "fetching http(s) URLs is turned off in the native runner (HostOptions::allowHttpFetch)");
    }
    throw std::runtime_error("fetching URLs is unavailable: the native runner was built without libcurl");
  };
  e.set(object, "get", e.function("get", 1, unavailable));
  e.set(object, "getAsync", e.function("getAsync", 1, unavailable));
  e.set(object, "bound", e.function("bound", 0, [](js::Engine& en, const std::vector<js::Value>&) {
    return en.boolean(false);
  }));
}

#endif  // GR_HAVE_CURL

bool installSafeHttpRequestImpl(HostOptions& options) {
#ifdef GR_HAVE_CURL
  constexpr const char* kOp = "http:request";
  if (options.context.operations.contains(kOp) || options.context.asyncOperations.contains(kOp) ||
      options.context.binaryAsyncOperations.contains(kOp)) {
    return false;
  }
  constexpr uint64_t kMaxRequestResponseBytes = uint64_t{64} * 1024U * 1024U;
  options.context.maxPayloadBytes =
      std::max<size_t>(options.context.maxPayloadBytes, static_cast<size_t>(kMaxRequestResponseBytes));
  const uint64_t maxBodyBytes = std::min<uint64_t>(kMaxHttpBodyBytes, options.context.maxPayloadBytes);

  options.context.binaryAsyncOperations[kOp] =
      [maxBodyBytes](ContextPayload reqPayload, std::stop_token stop, ContextCompletion done) {
        if (stop.stop_requested()) {
          done(ContextResult::error("The fetch was cancelled"));
          return;
        }
        const auto parsed = nlohmann::json::parse(reqPayload.text, nullptr, false);
        if (!parsed.is_object()) {
          done(ContextResult::error("http:request expects a JSON object"));
          return;
        }
        const auto urlIt = parsed.find("url");
        if (urlIt == parsed.end() || !urlIt->is_string() || urlIt->get_ref<const std::string&>().empty()) {
          done(ContextResult::error("http:request requires a non-empty url string"));
          return;
        }
        const std::string url = urlIt->get<std::string>();

        std::string method = "GET";
        if (const auto mIt = parsed.find("method"); mIt != parsed.end() && mIt->is_string()) {
          method = mIt->get<std::string>();
          std::transform(method.begin(), method.end(), method.begin(), [](unsigned char c) {
            return (c >= 'a' && c <= 'z') ? static_cast<char>(c - 'a' + 'A') : static_cast<char>(c);
          });
        }
        static const std::vector<std::string_view> kAllowedMethods = {
            "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"};
        if (std::find(kAllowedMethods.begin(), kAllowedMethods.end(), method) == kAllowedMethods.end()) {
          done(ContextResult::error("Unsupported HTTP method in native runner: " + method));
          return;
        }

        const auto egress = makeEgressPolicy(HttpFetchPolicy{});
        if (!isSafePublicHttpsUrl(url) ||
            egress->classify(url).kind == nodetool::net::EgressRoute::Kind::Refused) {
          done(ContextResult::error(
              "Refusing to fetch unsafe URL (must be https to a public host): " + url));
          return;
        }

        nodetool::net::Request request;
        request.method = method;
        request.url = url;
        request.publicOnly = true;
        request.connectTimeout = kConnectTimeout;
        request.timeout = kRequestTimeout;
        request.maxResponseBytes = maxBodyBytes;

        std::string redirectMode = "follow";
        if (const auto rIt = parsed.find("redirect"); rIt != parsed.end() && rIt->is_string()) {
          redirectMode = rIt->get<std::string>();
        }
        request.maxRedirects = (redirectMode == "follow") ? kMaxRedirects : 0;

        bool hasUserAgent = false;
        if (const auto hIt = parsed.find("headers"); hIt != parsed.end() && hIt->is_object()) {
          for (auto it = hIt->begin(); it != hIt->end(); ++it) {
            if (!it.value().is_string()) { continue; }
            const std::string& name = it.key();
            const std::string& value = it.value().get_ref<const std::string&>();
            auto hasCrLf = [](const std::string& s) {
              return s.find('\r') != std::string::npos || s.find('\n') != std::string::npos;
            };
            if (name.empty() || hasCrLf(name) || hasCrLf(value)) {
              done(ContextResult::error("Invalid HTTP header name or value"));
              return;
            }
            std::string lowerName = name;
            std::transform(lowerName.begin(), lowerName.end(), lowerName.begin(), toLowerAsciiChar);
            if (lowerName == "user-agent") { hasUserAgent = true; }
            request.headers.push_back({name, value});
          }
        }
        if (!hasUserAgent) {
          request.headers.push_back({"User-Agent", "nodetool-graph-runner"});
        }

        if (const auto bIt = parsed.find("body"); bIt != parsed.end() && !bIt->is_null()) {
          if (bIt->is_string()) {
            const std::string& textBody = bIt->get_ref<const std::string&>();
            std::vector<std::byte> owned(textBody.size());
            if (!textBody.empty()) { std::memcpy(owned.data(), textBody.data(), textBody.size()); }
            request.body = nodetool::Bytes(std::move(owned));
          } else if (bIt->is_object()) {
            const auto blobIt = bIt->find("__blob__");
            if (blobIt != bIt->end() && blobIt->is_number_unsigned()) {
              const size_t idx = blobIt->get<size_t>();
              if (idx >= reqPayload.blobs.size()) {
                done(ContextResult::error("http:request binary body blob index out of range"));
                return;
              }
              const auto& blob = reqPayload.blobs[idx];
              std::vector<std::byte> owned(blob.size());
              if (!blob.empty()) { std::memcpy(owned.data(), blob.data(), blob.size()); }
              request.body = nodetool::Bytes(std::move(owned));
            }
          }
        }

        // Declared before `client` so `~Client()` joins the worker thread before
        // `responseBody`, `bodyTooLarge`, or `sinkError` leaves scope.
        ContextBlob responseBody;
        bool bodyTooLarge = false;
        std::exception_ptr sinkError;

        nodetool::net::ClientOptions clientOptions;
        clientOptions.maxConcurrent = 1;
        clientOptions.defaultConnectTimeout = kConnectTimeout;
        clientOptions.defaultTimeout = kRequestTimeout;
        clientOptions.useSystemProxy = false;
        clientOptions.egress = egress;

        nodetool::net::Client client(std::move(clientOptions));
        nodetool::net::StreamHandlers handlers;
        handlers.onHeaders = [&responseBody](const nodetool::net::ResponseHead&) noexcept {
          responseBody.clear();
          return true;
        };
        handlers.onData = [&responseBody, &bodyTooLarge, &sinkError, maxBodyBytes, stop](
                              std::span<const std::byte> chunk,
                              nodetool::net::StreamControl) noexcept -> nodetool::net::SinkAction {
          if (stop.stop_requested()) { return nodetool::net::SinkAction::Abort; }
          if (chunk.empty()) { return nodetool::net::SinkAction::Continue; }
          if (chunk.size() > maxBodyBytes || responseBody.size() > maxBodyBytes - chunk.size()) {
            bodyTooLarge = true;
            return nodetool::net::SinkAction::Abort;
          }
          try {
            const size_t oldSize = responseBody.size();
            const size_t newSize = oldSize + chunk.size();
            reserveBounded(responseBody, newSize, maxBodyBytes);
            responseBody.resize(newSize);
            std::memcpy(responseBody.data() + oldSize, chunk.data(), chunk.size());
            return nodetool::net::SinkAction::Continue;
          } catch (...) {
            sinkError = std::current_exception();
            return nodetool::net::SinkAction::Abort;
          }
        };

        nodetool::Result<nodetool::net::ResponseHead> result =
            client.stream(std::move(request), std::move(handlers), stop).wait(stop);
        (void)client.shutdown();

        if (sinkError) {
          try {
            std::rethrow_exception(sinkError);
          } catch (const std::exception& ex) {
            done(ContextResult::error(std::string("fetch failed: ") + ex.what()));
          } catch (...) {
            done(ContextResult::error("fetch failed: response buffer allocation error"));
          }
          return;
        }
        if (bodyTooLarge) {
          done(ContextResult::error("Response too large while fetching: " + url));
          return;
        }
        if (!result) {
          const nodetool::Error& err = result.error();
          if (stop.stop_requested() || err.code == nodetool::Errc::Cancelled) {
            done(ContextResult::error("The fetch was cancelled"));
            return;
          }
          const std::string& subject = err.subject.empty() ? url : err.subject;
          if (err.code == nodetool::Errc::NotGranted) {
            done(ContextResult::error(
                "Refusing to fetch unsafe URL (must be https to a public host): " + subject));
            return;
          }
          if (err.code == nodetool::Errc::Corrupt) {
            done(ContextResult::error("Response too large while fetching: " + subject));
            return;
          }
          if (err.code == nodetool::Errc::Invalid && err.message == "too many redirects") {
            done(ContextResult::error("Too many redirects while fetching: " + url));
            return;
          }
          done(ContextResult::error("fetch failed: " + err.message));
          return;
        }

        const nodetool::net::ResponseHead& head = result.value();
        if (redirectMode == "error" && head.status >= 300 && head.status < 400) {
          done(ContextResult::error("Redirect refused while fetching: " + url));
          return;
        }

        nlohmann::json headersJson = nlohmann::json::object();
        nlohmann::json headerEntriesJson = nlohmann::json::array();
        for (const auto& header : head.headers) {
          std::string lower = header.name;
          std::transform(lower.begin(), lower.end(), lower.begin(), toLowerAsciiChar);
          headerEntriesJson.push_back(nlohmann::json::array({lower, header.value}));
          if (headersJson.contains(lower)) {
            headersJson[lower] = headersJson[lower].get<std::string>() + ", " + header.value;
          } else {
            headersJson[lower] = header.value;
          }
        }
        nlohmann::json reply{
            {"status", head.status},
            {"statusText", head.statusText},
            {"url", head.finalUrl.empty() ? url : head.finalUrl},
            {"headers", std::move(headersJson)},
            {"headerEntries", std::move(headerEntriesJson)},
            {"body", {{"__blob__", 0}}},
        };
        std::vector<ContextBlob> blobs;
        blobs.push_back(std::move(responseBody));
        done(ContextResult::value(reply.dump(), std::move(blobs)));
      };
  return true;
#else
  (void)options;
  return false;
#endif
}

}  // namespace gr::host

namespace gr {

bool installSafeHttpRequest(HostOptions& options) { return host::installSafeHttpRequestImpl(options); }

}  // namespace gr
