#pragma once
#include "NativeGameTypes.h"
#include <functional>
#include <stdexcept>
#include <string>

namespace nodetool::game {
struct Error : std::runtime_error {
  std::string code;
  std::string path;
  schema::OpaqueJson details{"{}"};
  Error(std::string code, std::string message, std::string path = "")
      : std::runtime_error(std::move(message)), code(std::move(code)),
        path(std::move(path)) {}
  bool hasDetails() const noexcept {
    return !details.isEmptyObject() && !details.isNull();
  }
};
void setCancellationCheck(std::function<void()> check);
void checkCancellation();
class CancellationRecoveryScope {
public:
  CancellationRecoveryScope() noexcept;
  ~CancellationRecoveryScope();
  CancellationRecoveryScope(const CancellationRecoveryScope &) = delete;
  CancellationRecoveryScope &
  operator=(const CancellationRecoveryScope &) = delete;
};
} // namespace nodetool::game
