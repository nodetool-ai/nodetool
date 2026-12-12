#pragma once
#include <rhi/qrhi.h>
#include <utility>

namespace nodetool::game {

// Thread affinity: Qt RHI render thread only.
// Owns an unsubmitted QRhiResourceUpdateBatch* obtained from
// QRhi::nextResourceUpdateBatch() and returns it to QRhi's reusable pool via
// release() on scope exit unless ownership is transferred to a command buffer
// (beginPass() or resourceUpdate()) via take() or ref().
class ResourceUpdateBatchGuard {
public:
  explicit ResourceUpdateBatchGuard(QRhiResourceUpdateBatch *batch = nullptr) noexcept
      : batch_(batch) {}
  ~ResourceUpdateBatchGuard() {
    if (batch_ != nullptr) {
      batch_->release();
    }
  }
  ResourceUpdateBatchGuard(const ResourceUpdateBatchGuard &) = delete;
  ResourceUpdateBatchGuard &operator=(const ResourceUpdateBatchGuard &) = delete;
  ResourceUpdateBatchGuard(ResourceUpdateBatchGuard &&other) noexcept
      : batch_(std::exchange(other.batch_, nullptr)) {}
  ResourceUpdateBatchGuard &operator=(ResourceUpdateBatchGuard &&other) noexcept {
    if (this != &other) {
      reset(std::exchange(other.batch_, nullptr));
    }
    return *this;
  }

  void reset(QRhiResourceUpdateBatch *batch = nullptr) noexcept {
    if (batch_ != nullptr) {
      batch_->release();
    }
    batch_ = batch;
  }

  [[nodiscard]] explicit operator bool() const noexcept { return batch_ != nullptr; }
  [[nodiscard]] QRhiResourceUpdateBatch *get() const noexcept { return batch_; }
  [[nodiscard]] QRhiResourceUpdateBatch *&ref() noexcept { return batch_; }
  [[nodiscard]] QRhiResourceUpdateBatch *take() noexcept { return std::exchange(batch_, nullptr); }
  QRhiResourceUpdateBatch *operator->() const noexcept { return batch_; }

private:
  QRhiResourceUpdateBatch *batch_ = nullptr;
};

} // namespace nodetool::game
