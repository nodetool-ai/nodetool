#include "fetch_client.h"

#include <curl/curl.h>

#include <algorithm>
#include <cctype>
#include <cstring>
#include <deque>
#include <stdexcept>
#include <unordered_set>

namespace exp_qjs {
namespace {

struct CurlMultiDeleter {
  void operator()(CURLM* m) const noexcept {
    if (m) curl_multi_cleanup(m);
  }
};
using CurlMultiPtr = std::unique_ptr<CURLM, CurlMultiDeleter>;

struct CurlEasyDeleter {
  void operator()(CURL* e) const noexcept {
    if (e) curl_easy_cleanup(e);
  }
};
using CurlEasyPtr = std::unique_ptr<CURL, CurlEasyDeleter>;

struct CurlSlistDeleter {
  void operator()(curl_slist* list) const noexcept {
    if (list) curl_slist_free_all(list);
  }
};
using CurlSlistPtr = std::unique_ptr<curl_slist, CurlSlistDeleter>;

bool ensureCurlGlobalInit() {
  static const bool ok = (curl_global_init(CURL_GLOBAL_DEFAULT) == CURLE_OK);
  return ok;
}

std::string toLowerAscii(std::string_view sv) {
  std::string out(sv.size(), '\0');
  for (size_t i = 0; i < sv.size(); ++i) {
    out[i] = static_cast<char>(std::tolower(static_cast<unsigned char>(sv[i])));
  }
  return out;
}

std::string trimAscii(std::string_view sv) {
  size_t start = 0;
  while (start < sv.size() && (sv[start] == ' ' || sv[start] == '\t' || sv[start] == '\r' || sv[start] == '\n')) {
    ++start;
  }
  size_t end = sv.size();
  while (end > start && (sv[end - 1] == ' ' || sv[end - 1] == '\t' || sv[end - 1] == '\r' || sv[end - 1] == '\n')) {
    --end;
  }
  return std::string(sv.substr(start, end - start));
}

// Extracts scheme://authority (lowercased) from a URL, or "" if malformed.
std::string extractOrigin(std::string_view url) {
  const auto schemeEnd = url.find("://");
  if (schemeEnd == std::string_view::npos) return {};
  const auto authStart = schemeEnd + 3;
  auto authEnd = url.find_first_of("/?#", authStart);
  if (authEnd == std::string_view::npos) authEnd = url.size();
  return toLowerAscii(url.substr(0, authEnd));
}

bool isRedirectStatus(int status) {
  return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
}

struct ActiveStream {
  uint64_t id = 0;
  CurlEasyPtr easy;
  CurlSlistPtr reqHeaders;
  std::string method;
  std::string url;
  std::vector<uint8_t> body;
  char errorBuf[CURL_ERROR_SIZE] = {0};

  int status = 0;
  std::string statusText;
  std::vector<HeaderPair> respHeaders;
  bool headersEmitted = false;
  bool endEmitted = false;
  bool cancelled = false;

  FetchClient::EventCallback* onEvent = nullptr;

  void emitHeadersIfNeeded() {
    if (headersEmitted || cancelled) return;
    headersEmitted = true;
    FetchEvent ev;
    ev.streamId = id;
    ev.kind = FetchEventKind::Headers;
    ev.status = status;
    ev.statusText = statusText;
    ev.headers = respHeaders;
    (*onEvent)(std::move(ev));
  }
};

size_t onHeader(char* ptr, size_t size, size_t nmemb, void* userdata) {
  const size_t total = size * nmemb;
  auto* stream = static_cast<ActiveStream*>(userdata);
  if (stream->cancelled) return 0;

  std::string_view line(ptr, total);
  // Status line starts a new response header block (e.g. after 100 or 3xx).
  if (line.starts_with("HTTP/")) {
    stream->respHeaders.clear();
    stream->status = 0;
    stream->statusText.clear();
    auto trimmed = trimAscii(line);
    auto sp1 = trimmed.find(' ');
    if (sp1 != std::string::npos) {
      auto sp2 = trimmed.find(' ', sp1 + 1);
      auto codeStr = (sp2 == std::string::npos)
                         ? trimmed.substr(sp1 + 1)
                         : trimmed.substr(sp1 + 1, sp2 - sp1 - 1);
      try {
        stream->status = std::stoi(codeStr);
      } catch (...) {
        stream->status = 0;
      }
      if (sp2 != std::string::npos) {
        stream->statusText = trimAscii(trimmed.substr(sp2 + 1));
      }
    }
    return total;
  }

  // Blank line ends the current header block.
  if (line == "\r\n" || line == "\n") {
    if (stream->status >= 200 && !isRedirectStatus(stream->status)) {
      stream->emitHeadersIfNeeded();
    }
    return total;
  }

  const auto colon = line.find(':');
  if (colon != std::string_view::npos) {
    auto name = trimAscii(line.substr(0, colon));
    auto value = trimAscii(line.substr(colon + 1));
    if (!name.empty()) {
      stream->respHeaders.emplace_back(std::move(name), std::move(value));
    }
  }
  return total;
}

size_t onWrite(char* ptr, size_t size, size_t nmemb, void* userdata) {
  const size_t total = size * nmemb;
  auto* stream = static_cast<ActiveStream*>(userdata);
  if (stream->cancelled) return 0;

  stream->emitHeadersIfNeeded();
  if (total > 0) {
    FetchEvent ev;
    ev.streamId = stream->id;
    ev.kind = FetchEventKind::Chunk;
    ev.chunk.assign(reinterpret_cast<const uint8_t*>(ptr),
                    reinterpret_cast<const uint8_t*>(ptr) + total);
    (*stream->onEvent)(std::move(ev));
  }
  return total;
}

}  // namespace

struct FetchClient::Impl {
  HostFetchConfig config;
  EventCallback onEvent;
  CurlMultiPtr multi;

  std::mutex mutex;
  std::atomic<uint64_t> nextId{1};
  std::deque<std::pair<uint64_t, FetchRequest>> pendingOpens;
  std::deque<uint64_t> pendingCancels;
  bool stopping = false;

  std::thread netThread;

  Impl(HostFetchConfig cfg, EventCallback cb)
      : config(std::move(cfg)), onEvent(std::move(cb)) {
    if (!ensureCurlGlobalInit()) {
      throw std::runtime_error("curl_global_init failed");
    }
    multi.reset(curl_multi_init());
    if (!multi) {
      throw std::runtime_error("curl_multi_init failed");
    }
    netThread = std::thread([this] { runLoop(); });
  }

  ~Impl() { stopAndJoin(); }

  void stopAndJoin() {
    {
      std::lock_guard<std::mutex> lock(mutex);
      if (stopping && !netThread.joinable()) return;
      stopping = true;
    }
    if (multi) curl_multi_wakeup(multi.get());
    if (netThread.joinable()) netThread.join();
  }

  void runLoop() {
    std::unordered_map<uint64_t, std::unique_ptr<ActiveStream>> streams;
    std::unordered_map<CURL*, uint64_t> easyToId;

    auto startRequest = [&](uint64_t id, FetchRequest req) {
      auto stream = std::make_unique<ActiveStream>();
      stream->id = id;
      stream->method = std::move(req.method);
      stream->body = std::move(req.body);
      stream->onEvent = &onEvent;

      const std::string origin = extractOrigin(req.url);
      std::string effectiveUrl = req.url;
      if (!origin.empty()) {
        if (auto it = config.originMap.find(origin); it != config.originMap.end()) {
          effectiveUrl = it->second + req.url.substr(origin.size());
        }
      }
      stream->url = std::move(effectiveUrl);

      // Apply host-side per-origin header overrides (C7).
      std::vector<HeaderPair> finalHeaders;
      std::unordered_set<std::string> overriddenNames;
      const std::vector<HeaderPair>* hostInjected = nullptr;
      if (!origin.empty()) {
        if (auto it = config.originHeaders.find(origin); it != config.originHeaders.end()) {
          hostInjected = &it->second;
          for (const auto& [k, _] : *hostInjected) {
            overriddenNames.insert(toLowerAscii(k));
          }
        }
      }
      for (const auto& [k, v] : req.headers) {
        if (overriddenNames.contains(toLowerAscii(k))) continue;
        finalHeaders.emplace_back(k, v);
      }
      if (hostInjected) {
        for (const auto& [k, v] : *hostInjected) {
          finalHeaders.emplace_back(k, v);
        }
      }

      stream->easy.reset(curl_easy_init());
      if (!stream->easy) {
        FetchEvent ev;
        ev.streamId = id;
        ev.kind = FetchEventKind::End;
        ev.ok = false;
        ev.errorMessage = "curl_easy_init failed";
        onEvent(std::move(ev));
        return;
      }

      curl_slist* rawList = nullptr;
      // Disable Expect: 100-continue so POSTs stream without an extra RTT.
      rawList = curl_slist_append(rawList, "Expect:");
      for (const auto& [k, v] : finalHeaders) {
        std::string line = v.empty() ? (k + ";") : (k + ": " + v);
        rawList = curl_slist_append(rawList, line.c_str());
      }
      stream->reqHeaders.reset(rawList);

      CURL* e = stream->easy.get();
      curl_easy_setopt(e, CURLOPT_URL, stream->url.c_str());
      curl_easy_setopt(e, CURLOPT_NOSIGNAL, 1L);
      curl_easy_setopt(e, CURLOPT_ERRORBUFFER, stream->errorBuf);
      curl_easy_setopt(e, CURLOPT_HTTPHEADER, stream->reqHeaders.get());
      curl_easy_setopt(e, CURLOPT_HEADERFUNCTION, onHeader);
      curl_easy_setopt(e, CURLOPT_HEADERDATA, stream.get());
      curl_easy_setopt(e, CURLOPT_WRITEFUNCTION, onWrite);
      curl_easy_setopt(e, CURLOPT_WRITEDATA, stream.get());
      curl_easy_setopt(e, CURLOPT_FOLLOWLOCATION, 1L);
      curl_easy_setopt(e, CURLOPT_MAXREDIRS, 5L);
      // Close TCP sockets promptly when a transfer ends or is cancelled so
      // servers observe cancellation immediately without keep-alive lag.
      curl_easy_setopt(e, CURLOPT_FORBID_REUSE, 1L);
      // Accept gzip/deflate/zstd transparently, matching Node's fetch.
      curl_easy_setopt(e, CURLOPT_ACCEPT_ENCODING, "");
      curl_easy_setopt(e, CURLOPT_CONNECTTIMEOUT_MS, 15000L);

      if (stream->method == "HEAD") {
        curl_easy_setopt(e, CURLOPT_NOBODY, 1L);
      } else if (stream->method != "GET" || !stream->body.empty()) {
        curl_easy_setopt(e, CURLOPT_CUSTOMREQUEST, stream->method.c_str());
        if (!stream->body.empty() || stream->method == "POST" ||
            stream->method == "PUT" || stream->method == "PATCH") {
          curl_easy_setopt(
              e, CURLOPT_POSTFIELDS,
              stream->body.empty() ? "" : reinterpret_cast<const char*>(stream->body.data()));
          curl_easy_setopt(e, CURLOPT_POSTFIELDSIZE_LARGE,
                           static_cast<curl_off_t>(stream->body.size()));
        }
      }

      CURLMcode mc = curl_multi_add_handle(multi.get(), e);
      if (mc != CURLM_OK) {
        FetchEvent ev;
        ev.streamId = id;
        ev.kind = FetchEventKind::End;
        ev.ok = false;
        ev.errorMessage = curl_multi_strerror(mc);
        onEvent(std::move(ev));
        return;
      }

      easyToId[e] = id;
      streams.emplace(id, std::move(stream));
    };

    auto cancelStream = [&](uint64_t id) {
      auto it = streams.find(id);
      if (it == streams.end()) return;
      auto& stream = it->second;
      stream->cancelled = true;
      CURL* e = stream->easy.get();
      easyToId.erase(e);
      curl_multi_remove_handle(multi.get(), e);
      if (!stream->endEmitted) {
        stream->endEmitted = true;
        FetchEvent ev;
        ev.streamId = id;
        ev.kind = FetchEventKind::End;
        ev.ok = false;
        ev.aborted = true;
        ev.errorMessage = "The operation was aborted.";
        onEvent(std::move(ev));
      }
      streams.erase(it);
    };

    for (;;) {
      std::deque<std::pair<uint64_t, FetchRequest>> opens;
      std::deque<uint64_t> cancels;
      bool stopNow = false;
      {
        std::lock_guard<std::mutex> lock(mutex);
        opens.swap(pendingOpens);
        cancels.swap(pendingCancels);
        stopNow = stopping;
      }

      for (uint64_t id : cancels) {
        cancelStream(id);
      }
      if (stopNow) break;

      for (auto& [id, req] : opens) {
        startRequest(id, std::move(req));
      }

      int stillRunning = 0;
      curl_multi_perform(multi.get(), &stillRunning);

      int msgsLeft = 0;
      while (CURLMsg* msg = curl_multi_info_read(multi.get(), &msgsLeft)) {
        if (msg->msg != CURLMSG_DONE) continue;
        CURL* e = msg->easy_handle;
        CURLcode res = msg->data.result;
        auto idIt = easyToId.find(e);
        if (idIt == easyToId.end()) {
          curl_multi_remove_handle(multi.get(), e);
          continue;
        }
        uint64_t id = idIt->second;
        easyToId.erase(idIt);
        auto sIt = streams.find(id);
        if (sIt == streams.end()) {
          curl_multi_remove_handle(multi.get(), e);
          continue;
        }
        auto& stream = sIt->second;
        curl_multi_remove_handle(multi.get(), e);

        if (!stream->cancelled && !stream->endEmitted) {
          if (res == CURLE_OK) {
            if (!stream->headersEmitted) {
              long code = 0;
              curl_easy_getinfo(e, CURLINFO_RESPONSE_CODE, &code);
              if (stream->status == 0) stream->status = static_cast<int>(code);
              stream->emitHeadersIfNeeded();
            }
            stream->endEmitted = true;
            FetchEvent ev;
            ev.streamId = id;
            ev.kind = FetchEventKind::End;
            ev.ok = true;
            onEvent(std::move(ev));
          } else {
            stream->endEmitted = true;
            FetchEvent ev;
            ev.streamId = id;
            ev.kind = FetchEventKind::End;
            ev.ok = false;
            ev.errorMessage = stream->errorBuf[0] != '\0'
                                  ? std::string(stream->errorBuf)
                                  : std::string(curl_easy_strerror(res));
            onEvent(std::move(ev));
          }
        }
        streams.erase(sIt);
      }

      // Wait up to 250ms or until curl_multi_wakeup() / socket activity.
      curl_multi_poll(multi.get(), nullptr, 0, 250, nullptr);
    }

    // Clean up any remaining transfers on shutdown.
    for (auto& [id, stream] : streams) {
      curl_multi_remove_handle(multi.get(), stream->easy.get());
    }
    streams.clear();
    easyToId.clear();
  }
};

FetchClient::FetchClient(HostFetchConfig config, EventCallback onEvent)
    : impl_(std::make_unique<Impl>(std::move(config), std::move(onEvent))) {}

FetchClient::~FetchClient() { shutdown(); }

uint64_t FetchClient::open(FetchRequest request) {
  const uint64_t id = impl_->nextId.fetch_add(1, std::memory_order_relaxed);
  {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    if (impl_->stopping) {
      throw std::runtime_error("FetchClient is shutting down");
    }
    impl_->pendingOpens.emplace_back(id, std::move(request));
  }
  curl_multi_wakeup(impl_->multi.get());
  return id;
}

void FetchClient::cancel(uint64_t streamId) {
  {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    impl_->pendingCancels.push_back(streamId);
  }
  curl_multi_wakeup(impl_->multi.get());
}

void FetchClient::shutdown() {
  if (impl_) impl_->stopAndJoin();
}

}  // namespace exp_qjs
