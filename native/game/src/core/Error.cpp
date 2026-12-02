#include "core/Error.h"

#include <utility>

namespace nodetool::game {
namespace {
std::function<void()> &cancellationCheckSlot() {
  static thread_local std::function<void()> slot;
  return slot;
}
unsigned &recoveryDepthSlot() noexcept {
  static thread_local unsigned depth = 0;
  return depth;
}
} // namespace

void setCancellationCheck(std::function<void()> check) {
  cancellationCheckSlot() = std::move(check);
}

void checkCancellation() {
  auto &check = cancellationCheckSlot();
  if (recoveryDepthSlot() == 0 && check) {
    check();
  }
}

CancellationRecoveryScope::CancellationRecoveryScope() noexcept {
  ++recoveryDepthSlot();
}

CancellationRecoveryScope::~CancellationRecoveryScope() {
  --recoveryDepthSlot();
}
} // namespace nodetool::game
