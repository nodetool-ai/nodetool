#include "pipe_transport.h"

#include <algorithm>
#include <chrono>
#include <stop_token>

namespace nodetool::account_helper {

// Per-request wait state.
//
// Thread affinity: thread-safe. `mutex` guards `response`, `cancelled`, and
// `closed`, and is never nested with `PipeTransport::mutex_`.
struct PipeTransport::PendingRequest {
  std::mutex mutex;
  std::condition_variable cv;
  std::optional<account::HttpResponse> response;
  bool cancelled = false;
  bool closed = false;
};

account::HttpResponse PipeTransport::send(const account::HttpRequest& request) { return send(request, {}, nullptr); }

account::HttpResponse PipeTransport::send(const account::HttpRequest& request, const nlohmann::json& fields,
                                          std::shared_ptr<const account::RequestCancel> alsoCancel) {
  const auto stopped = [&] {
    return (request.cancel && request.cancel->cancelled()) || (alsoCancel && alsoCancel->cancelled());
  };
  if (stopped()) {
    return {};
  }
  // Shared between PipeTransport::waiting_, this send() stack frame, and any
  // scoped stop_callback on this frame so deliver()/close()/cancel can wake
  // the request without holding PipeTransport::mutex_.
  auto pending = std::make_shared<PendingRequest>();
  uint64_t id = 0;
  {
    const std::lock_guard lock(mutex_);
    if (closed_) {
      return {};
    }
    id = nextId_++;
    waiting_.emplace(id, pending);
  }

  const auto onCancel = [pending] {
    {
      const std::lock_guard lock(pending->mutex);
      pending->cancelled = true;
    }
    pending->cv.notify_one();
  };
  std::optional<std::stop_callback<decltype(onCancel)>> stopRequest;
  if (request.cancel) {
    stopRequest.emplace(request.cancel->stopToken(), onCancel);
  }
  std::optional<std::stop_callback<decltype(onCancel)>> stopAlso;
  if (alsoCancel) {
    stopAlso.emplace(alsoCancel->stopToken(), onCancel);
  }

  bool abortBeforeSend = false;
  {
    const std::lock_guard pendingLock(pending->mutex);
    abortBeforeSend = pending->cancelled || pending->closed;
  }
  if (abortBeforeSend) {
    const std::lock_guard lock(mutex_);
    waiting_.erase(id);
    return {};
  }

  nlohmann::json headers = nlohmann::json::array();
  for (const auto& [name, value] : request.headers) {
    headers.push_back({name, value});
  }
  nlohmann::json message = {{"type", "http"},
                            {"id", id},
                            {"method", request.method},
                            {"url", request.url},
                            {"headers", headers},
                            {"body", request.body},
                            {"timeoutMs", request.timeout.count()},
                            {"requiredOrigin", request.requiredOrigin}};
  if (fields.is_object()) {
    for (const auto& [key, value] : fields.items()) {
      if (!message.contains(key)) {
        message[key] = value;
      }
    }
  }
  if (!emit_(message)) {
    const std::lock_guard lock(mutex_);
    waiting_.erase(id);
    return {};
  }

  const auto clampedTimeout = std::max(request.timeout, std::chrono::milliseconds{0});
  const auto deadline = std::chrono::steady_clock::now() + clampedTimeout;
  std::unique_lock pendingLock(pending->mutex);
  pending->cv.wait_until(pendingLock, deadline, [&] {
    return pending->response.has_value() || pending->cancelled || pending->closed;
  });
  if (pending->response.has_value()) {
    account::HttpResponse response = std::move(*pending->response);
    pendingLock.unlock();
    {
      const std::lock_guard lock(mutex_);
      waiting_.erase(id);
    }
    return response;
  }
  const bool wasClosed = pending->closed;
  pendingLock.unlock();
  bool tellMain = false;
  {
    const std::lock_guard lock(mutex_);
    waiting_.erase(id);
    tellMain = !closed_ && !wasClosed;
  }
  if (tellMain) {
    (void)emit_({{"type", "httpCancel"}, {"id", id}});
  }
  return {};
}

void PipeTransport::deliver(uint64_t id, account::HttpResponse response) {
  std::shared_ptr<PendingRequest> pending;
  {
    const std::lock_guard lock(mutex_);
    auto it = waiting_.find(id);
    if (it == waiting_.end()) {
      return;
    }
    pending = std::move(it->second);
    waiting_.erase(it);
  }
  {
    const std::lock_guard lock(pending->mutex);
    pending->response = std::move(response);
  }
  pending->cv.notify_one();
}

void PipeTransport::close() {
  std::map<uint64_t, std::shared_ptr<PendingRequest>> pending;
  {
    const std::lock_guard lock(mutex_);
    closed_ = true;
    pending.swap(waiting_);
  }
  for (auto& [id, entry] : pending) {
    {
      const std::lock_guard lock(entry->mutex);
      entry->closed = true;
    }
    entry->cv.notify_one();
  }
}

} // namespace nodetool::account_helper
