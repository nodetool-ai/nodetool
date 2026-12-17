#pragma once
#include "core/RuntimeTypes.h"
#include "document/Document.h"
#include <memory>
#include <string>
namespace nodetool::game {
inline constexpr std::uint32_t MaxRequestBytes = 16 * 1024 * 1024;
Json failure(const std::string &requestId, const std::string &code,
             const std::string &message, const std::string &path = "");
// Thread affinity: single service/worker thread only (not thread-safe).
class Dispatcher {
public:
  Dispatcher();
  ~Dispatcher();
  Json dispatch(const Json &request);
  bool isSession2D(const std::string &sessionId) const;
  schema::NativeFrame stepSessionTyped(const std::string &sessionId,
                                       const TickInput &input);
  schema::NativeFrame frameSessionTyped(const std::string &sessionId) const;
private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};
}
