// The native WebGPU device behind the gpu capability: runs catalog shader
// modules and recipes the way @nodetool-ai/gpu's Executor and RecipeRunner
// encode them, and holds the textures node outputs refer to.
//
// gpu_device.cpp implements it on wgpu-native. gpu_device_none.cpp is the
// implementation of a build without GPU support, whose acquire() fails.
#pragma once

#include "host/gpu_catalog.h"
#include "host/gpu_share.h"
#include "nodetool/graph_runner.h"

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace gr::host::gpu {

// Typed non-owning borrow of the process-wide wgpu-native handles (RT-9.2).
// Valid for the lifetime of the Device (which lives for the process).
struct NativeDeviceContext {
  void* instance = nullptr;
  void* adapter = nullptr;
  void* device = nullptr;
  void* queue = nullptr;

  bool valid() const noexcept {
    return instance != nullptr && adapter != nullptr && device != nullptr && queue != nullptr;
  }
};

// Thread-safe submit gate hook attached while a realtime live session shares
// this GPU device (RT-9.2 rules 1-5, RT-F44). Every batch queue write and
// command submission runs inside submitBatch(); the session's prepare thread
// polls the device so batch readbacks wait on callbacks without calling
// wgpuDevicePoll.
class BatchGate {
public:
  virtual ~BatchGate() = default;
  virtual bool submitBatch(std::function<void()> unit) = 0;
  virtual void batchDone() = 0;
  // False once the gate runs no more units, such as after the live session
  // stops. It must then drop queued units without running them. A batch
  // thread waiting on a submitted unit polls the device itself from then on,
  // because the session's poll thread no longer does.
  virtual bool accepting() const { return true; }
};

// A GPU texture detached from a batch run's per-run table into a LiveSession's
// texture account before releaseRunResources (design 5.5 rule 2, 9.5, RT-F45).
struct DetachedTexture {
  // Owns the WGPUTexture (via custom deleter calling wgpuTextureDestroy +
  // wgpuTextureRelease, or keeping ShareState alive). Destroyed when the last
  // consumer drops it on the session's prepare thread.
  std::shared_ptr<void> texture;
  uint32_t width = 0;
  uint32_t height = 0;
  uint32_t format = 0;  // WGPUTextureFormat
  bool straightAlpha = false;
  uint64_t bytes = 0;
};

class Device {
public:
  virtual ~Device() = default;

  // The process-wide device for these options, created on first use and
  // kept for the life of the process. Returns null and sets `error` when
  // the build has no GPU support or no adapter is available.
  // native-rules #1: process-wide shared Device, comment gives no reason unique fails
  static std::shared_ptr<Device> acquire(const GpuOptions& options, std::string& error);

  // Adapter name, backend and type, for logs.
  virtual std::string description() const = 0;
  // Typed borrow of the wgpu-native handles for a live session (RT-9.2).
  virtual NativeDeviceContext nativeContext() const { return {}; }
  // Attaches or detaches a live session's SubmitGate (RT-9.2 rules 1-5).
  // Thread-safe; while attached, upload(), run(), runInto(), and read() route
  // queue writes and submits through the gate and skip concurrent error scopes.
  // Validation errors then come from the uncaptured-error callback, which also
  // reports errors of the live session's own work on the shared device.
  virtual void attachBatchGate(std::shared_ptr<BatchGate>) {}
  virtual void detachBatchGate() {}
  // Owner-scoped batch gate attachment (A6/S9): prevents a second concurrent
  // live session on the shared process-wide WGPUDevice from overwriting or
  // detaching the first session's gate. Returns false if another owner holds
  // the gate; detachBatchGateFor(ownerId) only detaches if ownerId matches.
  virtual bool tryAttachBatchGate(uint64_t /*ownerId*/, std::shared_ptr<BatchGate> gate) {
    attachBatchGate(std::move(gate));
    return true;
  }
  virtual void detachBatchGateFor(uint64_t /*ownerId*/) { detachBatchGate(); }
  // Non-blocking poll for the live session's prepare/poll thread (RT-9.2 rule 5).
  // Never takes the batch mutex.
  virtual void pollEvents() {}
  // Internal binding seam. Native handles are borrowed under the device lock.
  // native-rules #5: hands raw WGPU instance, device and queue to the callback
  virtual void compute(const std::function<void(void*, void*, void*)>&) {
    throw std::runtime_error("WebGPU compute unavailable in this build");
  }

  // Uploads straight-alpha RGBA8 as a premultiplied rgba8unorm texture, as
  // uploadStraightAlpha does, and returns its id. The texture belongs to
  // `run` in the trusted native backend. Guest ownership is enforced by
  // ContextGpu before any backend call; a guest label is never authority.
  virtual uint64_t upload(const uint8_t* straightRgba, uint32_t width, uint32_t height,
                          const std::string& run) = 0;

  // Runs a shader module or a recipe on `inputs` (input name -> texture id)
  // into a new rgba8unorm texture of the given size, as runShaderNode and
  // runRecipeNode do, and returns its id. Width and height may be
  // fractional: the texture is floored, a compute dispatch is not.
  virtual uint64_t run(const Catalog& catalog, const std::string& moduleKey, const Json& params,
                       const std::map<std::string, uint64_t>& inputs, double width, double height,
                       const std::string& run) = 0;

  // Reads a texture back to straight-alpha RGBA8 (readbackTexture).
  virtual std::vector<uint8_t> read(uint64_t id, uint32_t& width, uint32_t& height) = 0;

  virtual bool has(uint64_t id) const = 0;
  virtual void release(uint64_t id) = 0;
  // Frees every texture of `run`. Returns how many there were.
  virtual size_t releaseRun(const std::string& run) = 0;
  virtual size_t liveTextures() const = 0;

  // Detaches texture `id` from this device's per-run table without destroying
  // the underlying WGPUTexture, transferring ownership into a DetachedTexture
  // handle (design 5.5 rule 2, 9.5). Throws if `id` is unknown or released.
  virtual DetachedTexture detach(uint64_t) {
    throw std::runtime_error("GPU texture detach is unavailable in this build");
  }

  // Sharing with another GPU runtime (host/gpu_share.h). The defaults are
  // those of a build without GPU support.

  // Whether textures of this device can be shared, with which mechanism.
  virtual ShareSupport shareSupport() const { return {ShareBackend::None, "this build has no GPU support"}; }
  // Allocates an output texture that share() can hand to another GPU
  // runtime without a copy, and returns its id. It belongs to `run` like
  // any other texture. Its content is undefined until runInto() writes it.
  virtual uint64_t createShareable(uint32_t, uint32_t, ShareFormat, const std::string&) {
    throw std::runtime_error("GPU texture sharing is unavailable in this build");
  }
  // run(), writing into the existing shareable texture `target` at its own
  // size. Throws while the texture is published to a consumer.
  virtual void runInto(const Catalog&, const std::string&, const Json&, const std::map<std::string, uint64_t>&,
                       uint64_t) {
    throw std::runtime_error("GPU texture sharing is unavailable in this build");
  }
  // A hold on texture `id` for a consumer. The GPU allocation then outlives
  // release() and releaseRun(), which only remove the id. On Vulkan the
  // texture must come from createShareable(): memory of an ordinary texture
  // cannot be exported, and there is no copying fallback.
  // The result is shared between the device's table and every consumer,
  // which live on different threads and end in no fixed order.
  virtual std::shared_ptr<SharedTexture> share(uint64_t) {
    throw std::runtime_error("GPU texture sharing is unavailable in this build");
  }
};

// The straight-alpha conversions the TypeScript path applies on upload and
// readback (premultiplyInPlace / unpremultiplyInPlace in gpu-device.ts).
void premultiply(uint8_t* rgba, size_t pixels);
void unpremultiply(uint8_t* rgba, size_t pixels);

}  // namespace gr::host::gpu
