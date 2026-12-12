#include "Bridge.h"
#include "BinaryFrame.h"
#include "Model.h"
#include "service/Dispatcher.h"
#include <cstddef>
#include <cstdint>
#include <deque>
#include <map>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>
#ifdef __EMSCRIPTEN__
#include <emscripten/heap.h>
#ifdef __EMSCRIPTEN_PTHREADS__
#error "The native game browser bridge requires a single-threaded build"
#endif
#endif

namespace {
using namespace nodetool::game;
using namespace nodetool::game::browser;

constexpr std::size_t MaxContexts = 8;
constexpr std::size_t MaxJsonNesting = 128;
constexpr std::size_t MaxRequestIdBytes = 128;
constexpr std::size_t MaxQueuedPackets = 64;
constexpr std::size_t MaxQueuedPacketBytes = std::size_t{256} * 1024;
constexpr std::string_view EmergencyResponse =
    R"({"protocolVersion":1,"requestId":"","status":"error","error":{"code":"resource_limit","message":"Interface memory budget exhausted","path":""}})";
constexpr std::string_view EmergencyBinaryError = "Interface memory budget exhausted";

// Thread affinity: single-threaded browser/WASM bridge thread only.
// Ownership: owned by `contexts` map (std::unique_ptr<Context>); destroyed in ng_destroy.
struct Context {
  Dispatcher dispatcher;
  std::string response;
  bool emergency = false;

  // Binary frame state (reused across ticks to keep allocations bounded).
  std::vector<std::uint8_t> binaryFrame;
  std::uint64_t binaryFrameSeq = 0;
  std::string binaryError;
  bool binaryEmergency = false;

  // Bounded multiplayer packet queues (A5/A9 transport hooks).
  std::deque<std::vector<std::uint8_t>> inboundPackets;
  std::size_t inboundPacketBytes = 0;
  std::deque<std::vector<std::uint8_t>> outboundPackets;
  std::size_t outboundPacketBytes = 0;
  std::vector<std::uint8_t> poppedPacket;

  Context() {
    response.reserve(4096);
    binaryFrame.reserve(4096);
  }
};

std::map<std::uint32_t, std::unique_ptr<Context>> contexts;
std::uint32_t nextHandle = 1;
bool dispatching = false;

// Thread affinity: stack-local RAII reentrancy guard on the single bridge thread.
struct DispatchGuard {
  DispatchGuard() noexcept { dispatching = true; }
  ~DispatchGuard() { dispatching = false; }
  DispatchGuard(const DispatchGuard &) = delete;
  DispatchGuard &operator=(const DispatchGuard &) = delete;
};

void validateBufferBounds(const void *buffer, std::uint32_t length, std::uint32_t maxBytes) {
  if (!buffer || length == 0 || length > maxBytes) {
    throw Error("resource_limit", "Request length exceeds interface limits");
  }
#ifdef __EMSCRIPTEN__
  const auto pointer = reinterpret_cast<std::uintptr_t>(buffer);
  const auto heapBytes = emscripten_get_heap_size();
  if (pointer > heapBytes || length > heapBytes - pointer) {
    throw Error("protocol_error", "Request points outside interface memory");
  }
#endif
}

void validateJsonNesting(std::string_view payload) {
  std::size_t depth = 0;
  bool quoted = false;
  bool escaped = false;
  for (const char value : payload) {
    if (quoted) {
      if (escaped) {
        escaped = false;
      } else if (value == '\\') {
        escaped = true;
      } else if (value == '"') {
        quoted = false;
      }
    } else if (value == '"') {
      quoted = true;
    } else if (value == '{' || value == '[') {
      if (++depth > MaxJsonNesting) {
        throw Error("resource_limit", "JSON nesting exceeds interface limits");
      }
    } else if ((value == '}' || value == ']') && depth > 0) {
      --depth;
    }
  }
}

Json decodeRequestEnvelope(std::string_view payload, std::string &requestId) {
  validateJsonNesting(payload);
  auto envelope = Json::parse(payload);
  if (!envelope.is_object()) {
    throw Error("protocol_error", "Request must be an object");
  }
  if (envelope.contains("requestId") && envelope["requestId"].is_string()) {
    requestId = envelope["requestId"].get<std::string>();
  }
  if (requestId.empty() || requestId.size() > MaxRequestIdBytes ||
      envelope.value("protocolVersion", 0) != 1) {
    throw Error("protocol_error",
                "Expected protocolVersion 1 and bounded requestId");
  }
  return envelope;
}

Json encodeOkResponse(const std::string &requestId, Json result) {
  return Json{{"protocolVersion", 1},
              {"requestId", requestId},
              {"status", "ok"},
              {"result", std::move(result)}};
}

Json encodeErrorResponse(const std::string &requestId, const Error &error) {
  auto response = failure(requestId, error.code, error.what(), error.path);
  if (error.hasDetails()) {
    response["error"]["details"] = Json::parse(error.details.raw);
  }
  return response;
}

void recordBinaryError(Context &context, std::string_view message) noexcept {
  context.binaryFrame.clear();
  try {
    context.binaryError.assign(message.data(), message.size());
    context.binaryEmergency = false;
  } catch (...) {
    context.binaryError.clear();
    context.binaryEmergency = true;
  }
}

} // namespace

extern "C" {
std::uint32_t ng_create() {
  if (dispatching) {
    return 0;
  }
  try {
    if (contexts.size() >= MaxContexts || nextHandle == 0) {
      return 0;
    }
    auto context = std::make_unique<Context>();
    const auto handle = nextHandle++;
    contexts.emplace(handle, std::move(context));
    return handle;
  } catch (...) {
    return 0;
  }
}

int ng_dispatch(std::uint32_t handle, const char *request,
                std::uint32_t length) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.emergency = false;
  std::string requestId;
  const auto reject = [&](const auto &makeResponse) noexcept {
    try {
      context.response = makeResponse().dump();
    } catch (...) {
      context.emergency = true;
    }
  };
  try {
    validateBufferBounds(request, length, MaxRequestBytes);
    const auto envelope =
        decodeRequestEnvelope(std::string_view(request, length), requestId);
    const auto operation = envelope.value("operation", std::string{});
    auto result =
        operation == "prepareModel"
            ? encodeOkResponse(requestId, prepareBrowserModel(envelope))
            : context.dispatcher.dispatch(envelope);
    const bool ok = result.at("status") == "ok";
    auto response = result.dump();
    if (response.size() > MaxRequestBytes) {
      throw Error("resource_limit", "Response exceeds interface limits");
    }
    context.response = std::move(response);
    return ok ? 0 : 1;
  } catch (const Error &error) {
    reject([&] { return encodeErrorResponse(requestId, error); });
  } catch (const Json::exception &) {
    reject([&] {
      return failure(requestId, "protocol_error",
                     "Malformed UTF-8 JSON request payload");
    });
  } catch (const std::bad_alloc &) {
    context.emergency = true;
  } catch (const std::exception &) {
    reject([&] {
      return failure(requestId, "worker_error",
                     "Native browser operation failed");
    });
  } catch (...) {
    reject([&] {
      return failure(requestId, "worker_error",
                     "Native browser operation failed");
    });
  }
  return 1;
}

const char *ng_response_pointer(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  return found == contexts.end()
             ? nullptr
             : (found->second->emergency ? EmergencyResponse.data()
                                         : found->second->response.data());
}

std::uint32_t ng_response_length(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  return found == contexts.end()
             ? 0
             : static_cast<std::uint32_t>(found->second->emergency
                                              ? EmergencyResponse.size()
                                              : found->second->response.size());
}

int ng_step_binary(std::uint32_t handle, const std::uint8_t *input,
                   std::uint32_t inputBytes) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    validateBufferBounds(input, inputBytes,
                         static_cast<std::uint32_t>(kBinaryMaxInputBytes));
    const auto decoded =
        decodeBinaryTickInput(std::span<const std::uint8_t>(input, inputBytes));
    const auto frame =
        context.dispatcher.stepSessionTyped(decoded.sessionId, decoded.input);
    const std::uint64_t nextSeq = context.binaryFrameSeq + 1u;
    encodeBinaryFrame(frame, nextSeq, context.binaryFrame);
    context.binaryFrameSeq = nextSeq;
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const std::bad_alloc &) {
    context.binaryFrame.clear();
    context.binaryError.clear();
    context.binaryEmergency = true;
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Native binary step failed");
  }
  return 1;
}

int ng_frame_binary(std::uint32_t handle, const char *sessionId,
                    std::uint32_t sessionIdBytes) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    validateBufferBounds(sessionId, sessionIdBytes, 128u);
    const std::string sid(sessionId, sessionIdBytes);
    const auto frame = context.dispatcher.frameSessionTyped(sid);
    const std::uint64_t nextSeq = context.binaryFrameSeq + 1u;
    encodeBinaryFrame(frame, nextSeq, context.binaryFrame);
    context.binaryFrameSeq = nextSeq;
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const std::bad_alloc &) {
    context.binaryFrame.clear();
    context.binaryError.clear();
    context.binaryEmergency = true;
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Native binary frame export failed");
  }
  return 1;
}

const std::uint8_t *ng_binary_frame_pointer(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end() || found->second->binaryFrame.empty()) {
    return nullptr;
  }
  return found->second->binaryFrame.data();
}

std::uint32_t ng_binary_frame_length(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return 0;
  }
  return static_cast<std::uint32_t>(found->second->binaryFrame.size());
}

std::uint32_t ng_binary_frame_seq(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return 0;
  }
  return static_cast<std::uint32_t>(found->second->binaryFrameSeq);
}

const char *ng_binary_error_pointer(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return nullptr;
  }
  if (found->second->binaryEmergency) {
    return EmergencyBinaryError.data();
  }
  return found->second->binaryError.empty() ? nullptr
                                            : found->second->binaryError.data();
}

std::uint32_t ng_binary_error_length(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return 0;
  }
  if (found->second->binaryEmergency) {
    return static_cast<std::uint32_t>(EmergencyBinaryError.size());
  }
  return static_cast<std::uint32_t>(found->second->binaryError.size());
}

int ng_push_packet(std::uint32_t handle, const std::uint8_t *packet,
                   std::uint32_t packetBytes) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.binaryEmergency = false;
  context.binaryError.clear();
  try {
    validateBufferBounds(packet, packetBytes,
                         static_cast<std::uint32_t>(kBinaryMaxPacketBytes));
    if (context.inboundPackets.size() >= MaxQueuedPackets ||
        packetBytes > MaxQueuedPacketBytes - context.inboundPacketBytes) {
      throw Error("resource_limit", "Inbound packet queue budget exceeded");
    }
    context.inboundPackets.emplace_back(packet, packet + packetBytes);
    context.inboundPacketBytes += packetBytes;
    return 0;
  } catch (const Error &error) {
    recordBinaryError(context, error.what());
  } catch (const std::bad_alloc &) {
    context.binaryError.clear();
    context.binaryEmergency = true;
  } catch (const std::exception &error) {
    recordBinaryError(context, error.what());
  } catch (...) {
    recordBinaryError(context, "Inbound packet enqueue failed");
  }
  return 1;
}

int ng_pop_packet(std::uint32_t handle) {
  if (dispatching) {
    return -2;
  }
  DispatchGuard guard;
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return -1;
  }
  auto &context = *found->second;
  context.poppedPacket.clear();
  if (context.outboundPackets.empty()) {
    return 0;
  }
  context.poppedPacket = std::move(context.outboundPackets.front());
  context.outboundPacketBytes -= context.poppedPacket.size();
  context.outboundPackets.pop_front();
  return 1;
}

const std::uint8_t *ng_packet_pointer(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end() || found->second->poppedPacket.empty()) {
    return nullptr;
  }
  return found->second->poppedPacket.data();
}

std::uint32_t ng_packet_length(std::uint32_t handle) {
  const auto found = contexts.find(handle);
  if (found == contexts.end()) {
    return 0;
  }
  return static_cast<std::uint32_t>(found->second->poppedPacket.size());
}

void ng_destroy(std::uint32_t handle) {
  if (!dispatching) {
    contexts.erase(handle);
  }
}
}
