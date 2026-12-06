#pragma once

#include <quickjs.h>
#include <cstdint>
#include <functional>
#include <memory>
#include <vector>

namespace nodetool::web {

// Handle for C++ host code (e.g. fetch) to push chunks, close, or error a
// native ReadableStream without touching JS closures.
// Thread affinity: QuickJS main thread only.
class NativeStreamController {
public:
  NativeStreamController() = default;
  explicit NativeStreamController(std::weak_ptr<void> core);

  void enqueueBytes(JSContext* ctx, const uint8_t* data, size_t len);
  void close(JSContext* ctx);
  void error(JSContext* ctx, JSValue errVal);
  // Ends the producer's hold on the stream without a close or an error. While
  // a read is pending, a stream that got a controller is kept alive for its
  // producer. A producer that stops for good calls close(), error() or this,
  // and it must do so before the runtime is freed.
  void detach(JSRuntime* rt);
  bool isClosedOrErrored() const;

private:
  std::weak_ptr<void> core_;
};

struct NativeStreamSource {
  // Called on QuickJS main thread when a consumer pulls and queue is empty.
  std::function<void(JSContext*, NativeStreamController&)> pull;
  // Called on QuickJS main thread when a consumer cancels the stream.
  std::function<void(JSContext*, JSValueConst reason)> cancel;
  // Called on QuickJS main thread when queued bytes are consumed or discarded.
  std::function<void(size_t bytes)> onDequeue;
  // Called on QuickJS main thread when the stream is finalized/GC'd while still readable.
  std::function<void()> onAbandon;
};

// Installs native C++ ReadableStream global on `ctx`.
void installStreams(JSContext* ctx);

// Creates a native C++ ReadableStream backed by C++ callbacks.
JSValue createNativeReadableStream(JSContext* ctx, NativeStreamSource source,
                                   NativeStreamController* outController = nullptr);

// Creates a pre-populated closed ReadableStream with one byte chunk.
JSValue createBytesReadableStream(JSContext* ctx, const uint8_t* data, size_t len);

// Returns true if `val` is a ReadableStream instance.
bool isReadableStream(JSContext* ctx, JSValueConst val);

// Consumes all Uint8Array chunks from `streamVal` and returns a Promise<Uint8Array>.
JSValue readAllReadableStreamBytes(JSContext* ctx, JSValueConst streamVal);

// Splits a ReadableStream into two branches [s1, s2] (used by Response.clone()).
bool teeReadableStream(JSContext* ctx, JSValueConst streamVal, JSValue& out1, JSValue& out2);

}  // namespace nodetool::web
