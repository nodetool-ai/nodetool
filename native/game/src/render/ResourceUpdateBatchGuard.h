#pragma once
#include "core/Error.h"
#include <rhi/qrhi.h>
#include <type_traits>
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

  // Checked acquisition from QRhi's reusable batch pool. Throws Error("render", ...)
  // when rhi is null or the pool is exhausted.
  [[nodiscard]] static ResourceUpdateBatchGuard
  acquire(QRhi *rhi, const char *exhaustedMessage = "GPU resource update batch pool exhausted") {
    QRhiResourceUpdateBatch *raw = rhi != nullptr ? rhi->nextResourceUpdateBatch() : nullptr;
    if (raw == nullptr) {
      throw Error("render", exhaustedMessage);
    }
    return ResourceUpdateBatchGuard(raw);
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

// Thread affinity: Qt RHI render thread only.
// Standardizes transactional GPU upload publication: acquires a checked
// QRhiResourceUpdateBatch and guarantees that on any exception or early return
// before takeBatch(), the unsubmitted batch is released back to QRhi BEFORE
// rollbackFn() destroys or reverts staged textures, buffers, or cache markers.
template <typename RollbackFn> class ResourceUpdateTransaction {
public:
  ResourceUpdateTransaction(QRhi *rhi, RollbackFn rollbackFn,
                            const char *exhaustedMessage = "GPU resource update batch pool exhausted")
      : guard_(ResourceUpdateBatchGuard::acquire(rhi, exhaustedMessage)),
        rollbackFn_(std::move(rollbackFn)) {}

  ~ResourceUpdateTransaction() noexcept {
    if (!committed_ && guard_) {
      // Release unsubmitted batch BEFORE rolling back any resources it references.
      guard_.reset();
      rollbackFn_();
    }
  }

  ResourceUpdateTransaction(const ResourceUpdateTransaction &) = delete;
  ResourceUpdateTransaction &operator=(const ResourceUpdateTransaction &) = delete;
  ResourceUpdateTransaction(ResourceUpdateTransaction &&) = delete;
  ResourceUpdateTransaction &operator=(ResourceUpdateTransaction &&) = delete;

  [[nodiscard]] QRhiResourceUpdateBatch *batch() const noexcept { return guard_.get(); }
  QRhiResourceUpdateBatch *operator->() const noexcept { return guard_.get(); }

  // Commits ownership transfer of the batch to cb->beginPass() or cb->resourceUpdate().
  [[nodiscard]] QRhiResourceUpdateBatch *takeBatch() noexcept {
    committed_ = true;
    return guard_.take();
  }

  // Marks the transaction as committed without submitting a batch (releases the unused batch).
  void commitEmpty() noexcept {
    committed_ = true;
    guard_.reset();
  }

private:
  ResourceUpdateBatchGuard guard_;
  RollbackFn rollbackFn_;
  bool committed_ = false;
};

template <typename RollbackFn>
[[nodiscard]] auto makeResourceUpdateTransaction(
    QRhi *rhi, RollbackFn &&rollbackFn,
    const char *exhaustedMessage = "GPU resource update batch pool exhausted") {
  return ResourceUpdateTransaction<std::decay_t<RollbackFn>>(
      rhi, std::forward<RollbackFn>(rollbackFn), exhaustedMessage);
}

} // namespace nodetool::game
