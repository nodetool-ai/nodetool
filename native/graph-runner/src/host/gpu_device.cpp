// Device on wgpu-native. The encoding follows packages/gpu/src/executor.ts
// (Executor.encode) and recipe.ts (RecipeRunner.encode) step by step:
// input validation, the alpha auto-conversion pass for inputs whose alpha
// differs from the module's contract, the uniform buffer, the bind group in
// layout order with a 1x1 white texture for unbound optional inputs, and a
// full-screen triangle (fragment) or a workgroup dispatch (compute).
#include "host/gpu_device.h"

#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

#if NODETOOL_GPU_SHARE_VULKAN
#include "host/gpu_share_vulkan.h"
#endif
#if NODETOOL_GPU_SHARE_METAL
#include <CoreFoundation/CoreFoundation.h>
#include <objc/message.h>
#include <objc/runtime.h>
#endif

#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <functional>
#include <mutex>
#include <stdexcept>
#include <unordered_map>
#include <utility>

namespace gr::host::gpu {
namespace {

WGPUStringView view(const std::string& s) { return {s.data(), s.size()}; }

std::string text(WGPUStringView v) {
  if (!v.data) return {};
  return v.length == WGPU_STRLEN ? std::string(v.data) : std::string(v.data, v.length);
}

// GPUTextureUsage and GPUShaderStage bits equal webgpu.h's flag values.
constexpr WGPUTextureUsage kInputUsage =
    WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst | WGPUTextureUsage_CopySrc;
constexpr WGPUTextureUsage kOutputUsage = WGPUTextureUsage_RenderAttachment |
                                          WGPUTextureUsage_StorageBinding |
                                          WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopySrc;
constexpr WGPUTextureUsage kAlphaScratchUsage = WGPUTextureUsage_TextureBinding |
                                                WGPUTextureUsage_StorageBinding |
                                                WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst;

WGPUTextureFormat textureFormat(const std::string& f) {
  static const std::map<std::string, WGPUTextureFormat> formats = {
      {"rgba8unorm", WGPUTextureFormat_RGBA8Unorm},
      {"rgba8unorm-srgb", WGPUTextureFormat_RGBA8UnormSrgb},
      {"bgra8unorm", WGPUTextureFormat_BGRA8Unorm},
      {"rgba16float", WGPUTextureFormat_RGBA16Float},
      {"rgba32float", WGPUTextureFormat_RGBA32Float},
      {"r8unorm", WGPUTextureFormat_R8Unorm},
      {"r16float", WGPUTextureFormat_R16Float},
      {"r32float", WGPUTextureFormat_R32Float},
      {"rg16float", WGPUTextureFormat_RG16Float},
      {"rg32float", WGPUTextureFormat_RG32Float},
  };
  auto it = formats.find(f);
  if (it == formats.end()) throw std::runtime_error("unsupported texture format " + f);
  return it->second;
}

WGPUTextureSampleType sampleType(const std::string& s) {
  if (s == "float") return WGPUTextureSampleType_Float;
  if (s == "unfilterable-float") return WGPUTextureSampleType_UnfilterableFloat;
  if (s == "depth") return WGPUTextureSampleType_Depth;
  if (s == "sint") return WGPUTextureSampleType_Sint;
  if (s == "uint") return WGPUTextureSampleType_Uint;
  throw std::runtime_error("unsupported texture sample type " + s);
}

WGPUTextureViewDimension viewDimension(const std::string& s) {
  if (s == "2d") return WGPUTextureViewDimension_2D;
  if (s == "2d-array") return WGPUTextureViewDimension_2DArray;
  if (s == "3d") return WGPUTextureViewDimension_3D;
  if (s == "cube") return WGPUTextureViewDimension_Cube;
  throw std::runtime_error("unsupported texture view dimension " + s);
}

WGPUStorageTextureAccess storageAccess(const std::string& s) {
  if (s == "write-only") return WGPUStorageTextureAccess_WriteOnly;
  if (s == "read-only") return WGPUStorageTextureAccess_ReadOnly;
  if (s == "read-write") return WGPUStorageTextureAccess_ReadWrite;
  throw std::runtime_error("unsupported storage texture access " + s);
}

WGPUSamplerBindingType samplerType(const std::string& s) {
  if (s == "filtering") return WGPUSamplerBindingType_Filtering;
  if (s == "non-filtering") return WGPUSamplerBindingType_NonFiltering;
  if (s == "comparison") return WGPUSamplerBindingType_Comparison;
  throw std::runtime_error("unsupported sampler type " + s);
}

WGPUFilterMode filterMode(const Json& d, const char* key) {
  return d.value(key, "nearest") == "linear" ? WGPUFilterMode_Linear : WGPUFilterMode_Nearest;
}

WGPUMipmapFilterMode mipmapMode(const Json& d) {
  return d.value("mipmapFilter", "nearest") == "linear" ? WGPUMipmapFilterMode_Linear
                                                        : WGPUMipmapFilterMode_Nearest;
}

WGPUAddressMode addressMode(const Json& d, const char* key) {
  const std::string m = d.value(key, "clamp-to-edge");
  if (m == "repeat") return WGPUAddressMode_Repeat;
  if (m == "mirror-repeat") return WGPUAddressMode_MirrorRepeat;
  return WGPUAddressMode_ClampToEdge;
}

WGPUInstanceBackend backendFlags(const std::string& name) {
  if (name == "primary") return WGPUInstanceBackend_Primary;
  if (name == "vulkan") return WGPUInstanceBackend_Vulkan;
  if (name == "metal") return WGPUInstanceBackend_Metal;
  if (name == "dx12") return WGPUInstanceBackend_DX12;
  if (name == "gl") return WGPUInstanceBackend_GL;
  if (name == "all") return WGPUInstanceBackend_All;
  throw std::runtime_error("unknown GPU backends \"" + name + "\"");
}

const char* backendName(WGPUBackendType t) {
  switch (t) {
    case WGPUBackendType_Vulkan: return "Vulkan";
    case WGPUBackendType_Metal: return "Metal";
    case WGPUBackendType_D3D12: return "D3D12";
    case WGPUBackendType_OpenGL: return "OpenGL";
    case WGPUBackendType_OpenGLES: return "OpenGLES";
    default: return "other";
  }
}

const char* adapterTypeName(WGPUAdapterType t) {
  switch (t) {
    case WGPUAdapterType_DiscreteGPU: return "discrete GPU";
    case WGPUAdapterType_IntegratedGPU: return "integrated GPU";
    case WGPUAdapterType_CPU: return "CPU";
    default: return "unknown type";
  }
}

// A texture as the Executor sees a LabeledTexture: size, format and the
// alpha association its metadata records.
struct Tex {
  // native-rules #6: raw WGPUTexture destroyed and released by hand
  WGPUTexture texture = nullptr;
  uint32_t width = 0;
  uint32_t height = 0;
  WGPUTextureFormat format = WGPUTextureFormat_RGBA8Unorm;
  WGPUTextureUsage usage = 0;
  bool straight = false;
};

struct PooledBuf {
  // native-rules #6: raw WGPUBuffer destroyed and released by hand
  WGPUBuffer buffer = nullptr;
  uint64_t size = 0;
};

class WgpuDevice;

// A texture that a consumer on another GPU runtime may hold (gpu_share.h).
// It owns the WGPUTexture: the device's table and every consumer share it,
// and the texture is destroyed when the last of them lets go.
//
// Thread affinity: publish() and reclaim() take the device mutex, which
// guards `written_` and `layout_`. The atomics are read from any thread.
// The destructor may run on any thread: wgpu-native objects are thread-safe
// and destroying a texture uses no queue.
class ShareState final : public SharedTexture {
public:
  // `device` is shared because consumers call publish() and open() after
  // the run that made the texture ended. The device lives as long as the
  // process (Device::acquire).
  ShareState(std::shared_ptr<WgpuDevice> device, uint64_t id, WGPUTexture texture, ShareDescriptor descriptor)
      : device_(std::move(device)), id_(id), texture_(texture), descriptor_(descriptor) {}
  ShareState(const ShareState&) = delete;
  ShareState& operator=(const ShareState&) = delete;
  ~ShareState() override {
    wgpuTextureDestroy(texture_);
    wgpuTextureRelease(texture_);
  }

  uint64_t id() const override { return id_; }
  const ShareDescriptor& descriptor() const override { return descriptor_; }
  std::chrono::nanoseconds publish() override;
  void reclaim() override;
  bool published() const override { return published_.load(); }
  NativeShareHandle open(std::string& error) const override;
  uint64_t cpuTransfers() const override { return cpuTransfers_.load(); }

  std::shared_ptr<WgpuDevice> device_;
  const uint64_t id_;
  const WGPUTexture texture_;
  const ShareDescriptor descriptor_;
  // Vulkan: the image and memory wgpu-native keeps alive for this texture.
  uint64_t vulkanImage_ = 0;
  uint64_t vulkanMemory_ = 0;
  // Guarded by the device mutex: whether a pass wrote the texture, and the
  // Vulkan layout wgpu-hal left it in after its last use.
  bool written_ = false;
  uint32_t layout_ = 0;
  std::atomic<bool> published_{false};
  std::atomic<uint64_t> cpuTransfers_{0};
};

struct Stored {
  Tex tex;
  std::string run;
  // Set for a texture that share() can hand out. It then owns the texture.
  std::shared_ptr<ShareState> share;
};

// native-rules #14: process-wide mutable texture id counter
std::atomic<uint64_t> nextTextureId{1};

// Thread affinity: thread-safe. Every public method takes `mutex_`, which
// also serializes all use of the wgpu queue and of the device-wide error
// scope stack. The methods that release it during a gated wait are serialized
// by `gatedMutex_`. openShared() takes no lock and reads only members that are
// fixed after open().
class WgpuDevice final : public Device, public std::enable_shared_from_this<WgpuDevice> {
public:
  explicit WgpuDevice(const GpuOptions& options) { open(options); }

  // Kept for the life of the process: releasing wgpu objects from static
  // destructors at exit races the driver's own teardown.
  ~WgpuDevice() override = default;

  std::string description() const override { return description_; }

  NativeDeviceContext nativeContext() const override {
    return {instance_, adapter_, device_, queue_};
  }

  void attachBatchGate(std::shared_ptr<BatchGate> gate) override {
    std::lock_guard lock(mutex_);
    flushBatch(false);
    discardUncaptured();
    std::lock_guard gateLock(gateMutex_);
    batchGateOwner_ = 0;
    batchGate_ = std::move(gate);
  }

  void detachBatchGate() override {
    {
      std::lock_guard lock(gateMutex_);
      batchGateOwner_ = 0;
      batchGate_.reset();
    }
    // An error left by gated work must not fail the next ungated scope.
    discardUncaptured();
  }

  uint64_t allocateBatchGateOwnerId() override {
    return nextBatchGateOwner_.fetch_add(1, std::memory_order_relaxed);
  }

  bool tryAttachBatchGate(uint64_t ownerId, std::shared_ptr<BatchGate> gate) override {
    std::lock_guard lock(mutex_);
    {
      std::lock_guard gateLock(gateMutex_);
      if (batchGate_ && batchGateOwner_ != ownerId) {
        return false;
      }
    }
    flushBatch(false);
    discardUncaptured();
    std::lock_guard gateLock(gateMutex_);
    if (batchGate_ && batchGateOwner_ != ownerId) {
      return false;
    }
    batchGateOwner_ = ownerId;
    batchGate_ = std::move(gate);
    return true;
  }

  void detachBatchGateFor(uint64_t ownerId) override {
    bool detached = false;
    {
      std::lock_guard lock(gateMutex_);
      if (batchGate_ && batchGateOwner_ == ownerId) {
        batchGateOwner_ = 0;
        batchGate_.reset();
        detached = true;
      }
    }
    if (detached) {
      discardUncaptured();
    }
  }

  void pollEvents() override {
    wgpuDevicePoll(device_, false, nullptr);
    wgpuInstanceProcessEvents(instance_);
  }

  // native-rules #5: passes raw WGPU instance, device and queue across a module boundary
  void compute(const std::function<void(void*, void*, void*)>& fn) override {
    std::lock_guard lock(mutex_);
    flushBatch();
    wgpuDevicePushErrorScope(device_, WGPUErrorFilter_Validation);
    try { fn(instance_, device_, queue_); }
    catch (...) { popErrorScope(); throw; }
    auto error = popErrorScope();
    if (!error.empty()) throw std::runtime_error("WebGPU validation: " + error);
  }

  uint64_t upload(const uint8_t* straight, uint32_t width, uint32_t height,
                  const std::string& run) override {
    const std::lock_guard gated(gatedMutex_);
    std::unique_lock lock(mutex_);
    throwDeferredBatchError();
    if (pending_.encoder) flushBatch();
    std::vector<uint8_t> pixels(straight, straight + size_t(width) * height * 4);
    premultiply(pixels.data(), size_t(width) * height);
    Tex tex = createTexture(width, height, WGPUTextureFormat_RGBA8Unorm, kInputUsage, "shader-input");
    if (auto gate = currentGate()) {
      // RT-9.2 rules 1-3: run wgpuQueueWriteTexture inside the gate so it never
      // stages ahead of a live frame, and wait for GPU completion before storing.
      lock.unlock();
      try {
        auto self = shared_from_this();
        submitThroughGate(gate, [self = std::move(self), tex, px = std::move(pixels)]() {
          self->writeTexture(tex, px.data());
          WGPUCommandEncoderDescriptor ced = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
          WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(self->device_, &ced);
          WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
          WGPUCommandBuffer cmd = wgpuCommandEncoderFinish(enc, &cbd);
          wgpuQueueSubmit(self->queue_, 1, &cmd);
          wgpuCommandBufferRelease(cmd);
          wgpuCommandEncoderRelease(enc);
        });
      } catch (...) {
        lock.lock();
        destroy(tex);
        throw;
      }
      lock.lock();
      return store(tex, run);
    }
    writeTexture(tex, pixels.data());
    return store(tex, run);
  }

  uint64_t run(const Catalog& catalog, const std::string& key, const Json& params,
               const std::map<std::string, uint64_t>& inputIds, double width, double height,
               const std::string& run) override {
    const std::lock_guard gated(gatedMutex_);
    std::unique_lock lock(mutex_);
    throwDeferredBatchError();
    if (!(width > 0 && width <= 65535 && height > 0 && height <= 65535)) {
      throw std::runtime_error("invalid GPU output dimensions");
    }
    const uint32_t w = uint32_t(std::max(1.0, std::floor(width)));
    const uint32_t h = uint32_t(std::max(1.0, std::floor(height)));
    Tex output = createTexture(w, h, WGPUTextureFormat_RGBA8Unorm, kOutputUsage, key + "-output",
                               catalog.module(key).kind == "fragment");
    try {
      encodeAndSubmit(catalog, key, params, inputIds, output, width, height, lock);
    } catch (...) {
      if (!lock.owns_lock()) lock.lock();
      destroy(output);
      throw;
    }
    return store(output, run);
  }

  ShareSupport shareSupport() const override { return shareSupport_; }

  uint64_t createShareable(uint32_t width, uint32_t height, ShareFormat format, const std::string& run) override {
    std::lock_guard lock(mutex_);
    if (shareSupport_.backend == ShareBackend::None) {
      throw std::runtime_error("GPU texture sharing is unavailable: " + shareSupport_.reason);
    }
    if (width == 0 || height == 0 || width > 65535 || height > 65535) {
      throw std::runtime_error("invalid GPU output dimensions");
    }
    ShareDescriptor descriptor;
    descriptor.backend = shareSupport_.backend;
    descriptor.width = width;
    descriptor.height = height;
    descriptor.format = format;
    descriptor.metalDeviceRegistryId = metalRegistryId_;
    const WGPUTextureFormat wgpuFormat =
        format == ShareFormat::Rgba16Float ? WGPUTextureFormat_RGBA16Float : WGPUTextureFormat_RGBA8Unorm;
    const uint64_t id = nextTextureId++;
    Tex tex;
    std::shared_ptr<ShareState> state;
#if NODETOOL_GPU_SHARE_VULKAN
    if (shareSupport_.backend == ShareBackend::Vulkan) {
      std::unique_ptr<vkshare::ExportedImage> image = vulkan_->createImage(descriptor);
      const uint64_t vkImage = image->image();
      const uint64_t vkMemory = image->memory();
      WGPUTextureDescriptor td = WGPU_TEXTURE_DESCRIPTOR_INIT;
      td.label = {"shareable-output", WGPU_STRLEN};
      td.size = {width, height, 1};
      td.format = wgpuFormat;
      td.usage = kOutputUsage;
      wgpuDevicePushErrorScope(device_, WGPUErrorFilter_Validation);
      // From here wgpu-native owns the image: the drop callback frees it
      // once no GPU work uses the texture.
      vkshare::ExportedImage* handedOver = image.release();
      tex.texture = wgpuDeviceCreateTextureFromNativeVulkanImage(
          device_, &td, vkImage,
          [](void* owned) { std::unique_ptr<vkshare::ExportedImage>(static_cast<vkshare::ExportedImage*>(owned)); },
          handedOver);
      // A null result means wgpu-native took nothing and will not call back.
      if (!tex.texture) image.reset(handedOver);
      const std::string error = popErrorScope();
      if (!tex.texture || !error.empty()) {
        if (tex.texture) wgpuTextureRelease(tex.texture);
        throw std::runtime_error("cannot wrap a shareable Vulkan image: " +
                                 (error.empty() ? std::string("wgpu-native rejected it") : error));
      }
      tex.width = width;
      tex.height = height;
      tex.format = wgpuFormat;
      state = std::make_shared<ShareState>(shared_from_this(), id, tex.texture, descriptor);
      state->vulkanImage_ = vkImage;
      state->vulkanMemory_ = vkMemory;
    }
#endif
    if (!state) {
      tex = createTexture(width, height, wgpuFormat, kOutputUsage, "shareable-output", false);
      state = std::make_shared<ShareState>(shared_from_this(), id, tex.texture, descriptor);
    }
    textures_[id] = {tex, run, state};
    return id;
  }

  void runInto(const Catalog& catalog, const std::string& key, const Json& params,
               const std::map<std::string, uint64_t>& inputIds, uint64_t target) override {
    const std::lock_guard gated(gatedMutex_);
    std::unique_lock lock(mutex_);
    throwDeferredBatchError();
    Stored& stored = find(target);
    if (!stored.share) {
      throw std::runtime_error("GPU texture " + std::to_string(target) + " was not created with createShareable");
    }
    if (stored.share->published()) {
      throw std::runtime_error("GPU texture " + std::to_string(target) +
                               " is published to a consumer: reclaim it before writing");
    }
    for (const auto& [name, id] : inputIds) {
      if (id == target) throw std::runtime_error(key + ": input \"" + name + "\" is the output texture");
    }
    // A compute module names the format of the storage texture it writes.
    const Module& module = catalog.module(key);
    if (module.kind == "compute") {
      for (const auto& entry : module.layout) {
        if (!entry.contains("storageTexture")) continue;
        if (textureFormat(entry["storageTexture"].at("format").get<std::string>()) != stored.tex.format) {
          throw std::runtime_error(key + ": the module writes " +
                                   entry["storageTexture"].at("format").get<std::string>() +
                                   " storage, which is not the format of GPU texture " + std::to_string(target));
        }
      }
    }
    // Keeps the texture alive for the whole pass.
    const std::shared_ptr<ShareState> share = stored.share;
    const Tex output = stored.tex;
    const std::string lastKind =
        encodeAndSubmit(catalog, key, params, inputIds, output, output.width, output.height, lock, true);
    share->written_ = true;
#if NODETOOL_GPU_SHARE_VULKAN
    // The layout wgpu-hal leaves a texture in after its last use: a storage
    // write is GENERAL, a color attachment COLOR_ATTACHMENT_OPTIMAL. read()
    // and a use as an input record theirs. The validation run of
    // gr_gpu_share_tests checks these against the driver's view.
    share->layout_ = lastKind == "fragment" ? vkshare::Context::layoutColorAttachment()
                                            : vkshare::Context::layoutGeneral();
#else
    (void)lastKind;
#endif
  }

  std::shared_ptr<SharedTexture> share(uint64_t id) override {
    std::lock_guard lock(mutex_);
    Stored& stored = find(id);
    if (stored.share) return stored.share;
    if (shareSupport_.backend == ShareBackend::None) {
      throw std::runtime_error("GPU texture sharing is unavailable: " + shareSupport_.reason);
    }
    if (shareSupport_.backend != ShareBackend::Metal) {
      throw std::runtime_error("GPU texture " + std::to_string(id) +
                               " was not created with createShareable, so its memory cannot be exported");
    }
    // Metal: any texture of the device can be shared. The table entry hands
    // its ownership of the texture to the share state.
    ShareDescriptor descriptor;
    descriptor.backend = ShareBackend::Metal;
    descriptor.width = stored.tex.width;
    descriptor.height = stored.tex.height;
    if (stored.tex.format == WGPUTextureFormat_RGBA16Float) {
      descriptor.format = ShareFormat::Rgba16Float;
    } else if (stored.tex.format != WGPUTextureFormat_RGBA8Unorm) {
      throw std::runtime_error("only rgba8unorm and rgba16float textures can be shared");
    }
    descriptor.premultiplied = !stored.tex.straight;
    descriptor.metalDeviceRegistryId = metalRegistryId_;
    stored.share = std::make_shared<ShareState>(shared_from_this(), id, stored.tex.texture, descriptor);
    stored.share->written_ = true;
    return stored.share;
  }

  // SharedTexture::publish().
  std::chrono::nanoseconds publishShared(ShareState& state) {
    std::lock_guard lock(mutex_);
    throwDeferredBatchError();
    if (state.published_.load()) return std::chrono::nanoseconds(0);
    if (!state.written_) throw std::runtime_error("a shared GPU texture was published before any pass wrote it");
    if (pending_.encoder) flushBatch();
    const auto start = std::chrono::steady_clock::now();
    // Returns once every submission on the queue has completed. When a live
    // BatchGate is attached, runInto() already waited on onSubmittedWorkDone
    // and RT-9.2 rule 5 forbids polling the device from the batch thread.
    if (!currentGate()) {
      wgpuDevicePoll(device_, true, nullptr);
      wgpuInstanceProcessEvents(instance_);
    }
    const std::string lost = lostMessage();
    if (!lost.empty()) throw std::runtime_error("the GPU device was lost: " + lost);
#if NODETOOL_GPU_SHARE_VULKAN
    if (state.vulkanImage_) {
      vulkan_->transfer(state.vulkanImage_, state.layout_, vkshare::Context::layoutShaderReadOnly(), true);
    }
#endif
    state.published_.store(true);
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now() - start);
  }

  // SharedTexture::reclaim().
  void reclaimShared(ShareState& state) {
    std::lock_guard lock(mutex_);
    if (!state.published_.load()) return;
#if NODETOOL_GPU_SHARE_VULKAN
    if (state.vulkanImage_) {
      vulkan_->transfer(state.vulkanImage_, vkshare::Context::layoutShaderReadOnly(), state.layout_, false);
    }
#endif
    state.published_.store(false);
  }

  // SharedTexture::open(). Takes no lock: a consumer's render thread calls
  // it and must not wait for a run.
  NativeShareHandle openShared(const ShareState& state, std::string& error) const {
#if NODETOOL_GPU_SHARE_VULKAN
    if (state.vulkanMemory_) {
      const int fd = vulkan_->exportFd(state.vulkanMemory_, error);
      return fd < 0 ? NativeShareHandle() : NativeShareHandle::fromFd(fd);
    }
#endif
#if NODETOOL_GPU_SHARE_METAL
    if (void* texture = wgpuTextureGetNativeMetalTexture(state.texture_)) {
      CFRetain(static_cast<CFTypeRef>(texture));
      return NativeShareHandle::fromObject(texture, [](void* object) { CFRelease(static_cast<CFTypeRef>(object)); });
    }
#endif
    (void)state;
    error = "this texture has no native handle to share";
    return {};
  }

  std::vector<uint8_t> read(uint64_t id, uint32_t& width, uint32_t& height) override {
    const std::lock_guard gated(gatedMutex_);
    std::unique_lock lock(mutex_);
    throwDeferredBatchError();
    const Stored& stored = find(id);
    if (stored.share) {
      if (stored.share->published()) {
        throw std::runtime_error("GPU texture " + std::to_string(id) + " is published to a consumer");
      }
      ++stored.share->cpuTransfers_;
#if NODETOOL_GPU_SHARE_VULKAN
      stored.share->layout_ = vkshare::Context::layoutTransferSource();  // the copy below
#endif
    }
    const Tex tex = stored.tex;
    if (tex.format != WGPUTextureFormat_RGBA8Unorm) {
      throw std::runtime_error("only rgba8unorm textures can be read back");
    }
    width = tex.width;
    height = tex.height;
    const uint32_t rowStride = (tex.width * 4 + 255) / 256 * 256;
    const uint64_t readSize = uint64_t(rowStride) * tex.height;
    // native-rules #6: raw WGPUBuffer pooled or released by hand
    PooledBuf staging = acquireStaging(readSize);
    WGPUBuffer buffer = staging.buffer;
    WGPUTexelCopyTextureInfo src = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    src.texture = tex.texture;
    WGPUTexelCopyBufferInfo dst = WGPU_TEXEL_COPY_BUFFER_INFO_INIT;
    dst.buffer = buffer;
    dst.layout.bytesPerRow = rowStride;
    dst.layout.rowsPerImage = tex.height;
    WGPUExtent3D extent = {tex.width, tex.height, 1};
    WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;

    const auto gate = currentGate();
    if (gate) {
      WGPUCommandEncoderDescriptor ced = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
      // native-rules #6: raw WGPUCommandEncoder released by hand
      WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device_, &ced);
      wgpuCommandEncoderCopyTextureToBuffer(encoder, &src, &dst, &extent);
      WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, &cbd);
      wgpuCommandEncoderRelease(encoder);
      // RT-9.2 rules 1, 2, 5: submit copy through gate and wait for map
      // callback driven by the live session's prepare/poll thread (never poll here).
      lock.unlock();
      try {
        submitThroughGate(gate, [queue = queue_, commands]() {
          wgpuQueueSubmit(queue, 1, &commands);
        });
      } catch (...) {
        wgpuCommandBufferRelease(commands);
        wgpuBufferDestroy(buffer);
        wgpuBufferRelease(buffer);
        throw;
      }
      wgpuCommandBufferRelease(commands);

      auto wait = std::make_shared<MapWait>();
      wait->self = shared_from_this();
      const auto waitKey = reinterpret_cast<uintptr_t>(wait.get());
      {
        const std::lock_guard lk(inFlightMutex_);
        inFlightMapWaits_.emplace(waitKey, wait);
      }
      WGPUBufferMapCallbackInfo cb{
          nullptr,
          WGPUCallbackMode_AllowProcessEvents,
          [](WGPUMapAsyncStatus status, WGPUStringView message, void* ud1, void* ud2) {
            auto* dev = static_cast<WgpuDevice*>(ud1);
            std::shared_ptr<MapWait> w;
            {
              const std::lock_guard lk(dev->inFlightMutex_);
              auto it = dev->inFlightMapWaits_.find(reinterpret_cast<uintptr_t>(ud2));
              if (it != dev->inFlightMapWaits_.end()) {
                w = std::move(it->second);
                dev->inFlightMapWaits_.erase(it);
              }
            }
            if (!w) return;
            {
              const std::lock_guard lk(w->m);
              w->done = true;
              w->status = status;
              w->message = text(message);
            }
            w->cv.notify_one();
          },
          this,
          wait.get(),
      };
      wgpuBufferMapAsync(buffer, WGPUMapMode_Read, 0, size_t(readSize), cb);
      {
        std::unique_lock waitLock(wait->m);
        waitGated(gate, waitLock, wait->cv, [&wait] { return wait->done; });
      }
      if (wait->status != WGPUMapAsyncStatus_Success) {
        wgpuBufferDestroy(buffer);
        wgpuBufferRelease(buffer);
        throw std::runtime_error("texture readback failed: " + wait->message);
      }
      const auto* mapped =
          static_cast<const uint8_t*>(wgpuBufferGetConstMappedRange(buffer, 0, size_t(readSize)));
      if (!mapped) {
        wgpuBufferUnmap(buffer);
        wgpuBufferDestroy(buffer);
        wgpuBufferRelease(buffer);
        throw std::runtime_error("texture readback failed: mapped range unavailable");
      }
      std::vector<uint8_t> out(size_t(tex.width) * tex.height * 4);
      for (uint32_t row = 0; row < tex.height; ++row) {
        std::memcpy(out.data() + size_t(row) * tex.width * 4, mapped + size_t(row) * rowStride,
                    size_t(tex.width) * 4);
      }
      wgpuBufferUnmap(buffer);
      {
        std::lock_guard poolLock(mutex_);
        recycleStaging(staging);
      }
      unpremultiply(out.data(), size_t(tex.width) * tex.height);
      return out;
    }

    const bool mergedBatch = (pending_.encoder != nullptr);
    WGPUCommandBuffer commands = nullptr;
    if (mergedBatch) {
      // Merge the readback copy directly onto the open ungated shader batch so
      // the whole pipeline + readback submits in one command buffer.
      wgpuCommandEncoderCopyTextureToBuffer(pending_.encoder, &src, &dst, &extent);
      commands = wgpuCommandEncoderFinish(pending_.encoder, &cbd);
      const std::string encodeErr = takeUncaptured();
      if (!encodeErr.empty()) {
        wgpuCommandBufferRelease(commands);
        pending_.release();
        pendingPasses_ = 0;
        wgpuBufferDestroy(buffer);
        wgpuBufferRelease(buffer);
        throw std::runtime_error("WebGPU validation: " + encodeErr);
      }
    } else {
      WGPUCommandEncoderDescriptor ced = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
      WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device_, &ced);
      wgpuCommandEncoderCopyTextureToBuffer(encoder, &src, &dst, &extent);
      commands = wgpuCommandEncoderFinish(encoder, &cbd);
      wgpuCommandEncoderRelease(encoder);
    }

    if (mergedBatch) {
      for (const auto& write : pending_.uniformWrites) {
        wgpuQueueWriteBuffer(queue_, write.buffer, 0, write.data.data(), write.data.size());
      }
    }
    wgpuQueueSubmit(queue_, 1, &commands);
    wgpuCommandBufferRelease(commands);
    if (mergedBatch) {
      const std::string submitErr = takeUncaptured();
      const std::string lost = lostMessage();
      if (submitErr.empty() && lost.empty()) {
        for (auto& t : pending_.scratch) recycleTexture(t);
        pending_.scratch.clear();
        for (auto& b : pending_.buffers) recycleUniform(b);
        pending_.buffers.clear();
      }
      pending_.release();
      pendingPasses_ = 0;
      if (!lost.empty() || !submitErr.empty()) {
        wgpuBufferDestroy(buffer);
        wgpuBufferRelease(buffer);
        if (!lost.empty()) throw std::runtime_error("the GPU device was lost: " + lost);
        throw std::runtime_error("WebGPU validation: " + submitErr);
      }
    }

    struct MapState {
      bool done = false;
      WGPUMapAsyncStatus status = WGPUMapAsyncStatus_Error;
      std::string message;
    } state;
    WGPUBufferMapCallbackInfo cb = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_AllowProcessEvents;
    cb.callback = [](WGPUMapAsyncStatus status, WGPUStringView message, void* ud, void*) {
      auto* s = static_cast<MapState*>(ud);
      s->done = true;
      s->status = status;
      s->message = text(message);
    };
    cb.userdata1 = &state;
    wgpuBufferMapAsync(buffer, WGPUMapMode_Read, 0, size_t(readSize), cb);
    while (!state.done) {
      wgpuDevicePoll(device_, true, nullptr);
      wgpuInstanceProcessEvents(instance_);
    }
    if (state.status != WGPUMapAsyncStatus_Success) {
      wgpuBufferDestroy(buffer);
      wgpuBufferRelease(buffer);
      throw std::runtime_error("texture readback failed: " + state.message);
    }
    const auto* mapped =
        static_cast<const uint8_t*>(wgpuBufferGetConstMappedRange(buffer, 0, size_t(readSize)));
    if (!mapped) {
      wgpuBufferUnmap(buffer);
      wgpuBufferDestroy(buffer);
      wgpuBufferRelease(buffer);
      throw std::runtime_error("texture readback failed: mapped range unavailable");
    }
    std::vector<uint8_t> out(size_t(tex.width) * tex.height * 4);
    for (uint32_t row = 0; row < tex.height; ++row) {
      std::memcpy(out.data() + size_t(row) * tex.width * 4, mapped + size_t(row) * rowStride,
                  size_t(tex.width) * 4);
    }
    wgpuBufferUnmap(buffer);
    recycleStaging(staging);
    unpremultiply(out.data(), size_t(tex.width) * tex.height);
    return out;
  }

  bool has(uint64_t id) const override {
    std::lock_guard lock(mutex_);
    return textures_.count(id) > 0;
  }

  void release(uint64_t id) override {
    std::lock_guard lock(mutex_);
    auto it = textures_.find(id);
    if (it == textures_.end()) return;
    if (pending_.encoder) flushBatch(false);
    drop(it->second);
    textures_.erase(it);
  }

  size_t releaseRun(const std::string& run) override {
    std::lock_guard lock(mutex_);
    if (pending_.encoder) flushBatch(false);
    size_t freed = 0;
    for (auto it = textures_.begin(); it != textures_.end();) {
      if (it->second.run == run) {
        drop(it->second);
        it = textures_.erase(it);
        ++freed;
      } else {
        ++it;
      }
    }
    return freed;
  }

  size_t liveTextures() const override {
    std::lock_guard lock(mutex_);
    return textures_.size();
  }

  DetachedTexture detach(uint64_t id) override {
    std::lock_guard lock(mutex_);
    auto it = textures_.find(id);
    if (it == textures_.end()) throw std::runtime_error("GPU texture " + std::to_string(id) + " was released");
    if (pending_.encoder) flushBatch(false);
    Stored stored = std::move(it->second);
    textures_.erase(it);
    DetachedTexture out;
    out.width = stored.tex.width;
    out.height = stored.tex.height;
    out.format = static_cast<uint32_t>(stored.tex.format);
    out.straightAlpha = stored.tex.straight;
    const uint64_t bpp = stored.tex.format == WGPUTextureFormat_RGBA16Float ? 8u : 4u;
    out.bytes = uint64_t(stored.tex.width) * uint64_t(stored.tex.height) * bpp;
    if (stored.share) {
      // Aliasing shared_ptr keeps ShareState alive while exposing the raw WGPUTexture*.
      auto share = std::move(stored.share);
      WGPUTexture raw = stored.tex.texture;
      out.texture = std::shared_ptr<void>(std::move(share), raw);
    } else {
      WGPUTexture raw = stored.tex.texture;
      out.texture = std::shared_ptr<void>(raw, [](void* p) {
        if (p) {
          auto* t = static_cast<WGPUTexture>(p);
          wgpuTextureDestroy(t);
          wgpuTextureRelease(t);
        }
      });
    }
    return out;
  }

private:
  struct DoneState {
    std::shared_ptr<WgpuDevice> self;
    std::shared_ptr<BatchGate> gate;
    std::function<void()> ops;
    std::mutex m;
    std::condition_variable cv;
    bool done = false;
    bool cancelled = false;
    bool submitted = false;

    void notify(bool wasCancelled) {
      {
        const std::lock_guard lk(m);
        if (done) return;
        done = true;
        cancelled = wasCancelled;
      }
      cv.notify_one();
    }
  };

  struct MapWait {
    std::shared_ptr<WgpuDevice> self;
    std::mutex m;
    std::condition_variable cv;
    bool done = false;
    WGPUMapAsyncStatus status = WGPUMapAsyncStatus_Error;
    std::string message;
  };

  std::shared_ptr<BatchGate> currentGate() const {
    const std::lock_guard lock(gateMutex_);
    return batchGate_;
  }

  std::string lostMessage() const {
    const std::lock_guard lock(errorMutex_);
    return lost_;
  }

  void discardUncaptured() {
    const std::lock_guard lock(errorMutex_);
    uncaptured_.clear();
  }

  // Error scopes are off while gated (RT-9.2 rule 4), so the uncaptured-error
  // callback is the only report of a gated validation error. Returns and
  // clears it.
  std::string takeUncaptured() {
    const std::lock_guard lock(errorMutex_);
    return std::exchange(uncaptured_, std::string{});
  }

  // Waits on `cv` under `lk` until `done`. The live session's poll thread
  // drives the callbacks that set `done` while `gate` is attached and
  // accepting. After the session stops or the gate is detached, nothing else
  // polls, so this thread polls the device itself.
  template <typename Done>
  void waitGated(const std::shared_ptr<BatchGate>& gate, std::unique_lock<std::mutex>& lk,
                 std::condition_variable& cv, Done done) {
    while (!cv.wait_for(lk, std::chrono::milliseconds(5), done)) {
      if (currentGate() == gate && gate->accepting()) continue;
      lk.unlock();
      pollEvents();
      lk.lock();
    }
  }

  // Runs `queueOps` on the live render thread through `gate` and waits until
  // the GPU finishes that submission (RT-9.2 rules 1-5). Never polls the
  // device from the batch thread: the live prepare/poll thread drives
  // wgpuQueueOnSubmittedWorkDone.
  void submitThroughGate(const std::shared_ptr<BatchGate>& gate, std::function<void()> queueOps) {
    struct CancelGuard {
      std::shared_ptr<DoneState> state;
      uintptr_t key = 0;
      CancelGuard(std::shared_ptr<DoneState> s, uintptr_t k) : state(std::move(s)), key(k) {}
      CancelGuard(const CancelGuard&) = delete;
      CancelGuard& operator=(const CancelGuard&) = delete;
      ~CancelGuard() {
        if (!state || state->submitted) return;
        {
          const std::lock_guard lk(state->self->inFlightMutex_);
          state->self->inFlightBatchStates_.erase(key);
        }
        state->notify(/*wasCancelled=*/true);
      }
    };

    auto state = std::make_shared<DoneState>();
    state->self = shared_from_this();
    state->gate = gate;
    state->ops = std::move(queueOps);
    const auto key = reinterpret_cast<uintptr_t>(state.get());
    {
      const std::lock_guard lk(inFlightMutex_);
      inFlightBatchStates_.emplace(key, state);
    }
    auto guard = std::make_shared<CancelGuard>(state, key);
    WGPUQueue queue = queue_;

    gate->submitBatch([queue, guard = std::move(guard)]() {
      auto& st = *guard->state;
      auto ops = std::move(st.ops);
      ops();
      st.submitted = true;
      WGPUQueueWorkDoneCallbackInfo cb{
          nullptr,
          WGPUCallbackMode_AllowProcessEvents,
          [](WGPUQueueWorkDoneStatus, WGPUStringView, void* ud1, void* ud2) {
            auto* dev = static_cast<WgpuDevice*>(ud1);
            std::shared_ptr<DoneState> doneState;
            {
              const std::lock_guard lk(dev->inFlightMutex_);
              auto it = dev->inFlightBatchStates_.find(reinterpret_cast<uintptr_t>(ud2));
              if (it != dev->inFlightBatchStates_.end()) {
                doneState = std::move(it->second);
                dev->inFlightBatchStates_.erase(it);
              }
            }
            if (!doneState) return;
            if (doneState->gate) {
              doneState->gate->batchDone();
            }
            doneState->notify(/*wasCancelled=*/false);
          },
          st.self.get(),
          &st,
      };
      wgpuQueueOnSubmittedWorkDone(queue, cb);
    });

    {
      std::unique_lock lk(state->m);
      waitGated(gate, lk, state->cv, [&state] { return state->done; });
    }
    if (state->cancelled) {
      throw std::runtime_error("GPU batch gate closed before submission completed");
    }
    const std::string lost = lostMessage();
    if (!lost.empty()) {
      throw std::runtime_error("the GPU device was lost: " + lost);
    }
    const std::string uncaptured = takeUncaptured();
    if (!uncaptured.empty()) {
      throw std::runtime_error("WebGPU validation: " + uncaptured);
    }
  }

  struct Dispatch {
    bool compute = false;
    uint32_t x = 0, y = 0, z = 1;
  };

  struct PendingUniformWrite {
    WGPUBuffer buffer = nullptr;
    std::vector<uint8_t> data;
  };

  // Objects one run() (or batched ungated sequence) creates, released after submission.
  struct Encoding {
    // native-rules #6: raw WGPU handles released by hand in release()
    WGPUCommandEncoder encoder = nullptr;
    // native-rules #6: raw WGPUBuffer handles pooled or released by hand in release()
    std::vector<PooledBuf> buffers;
    // native-rules #6: raw WGPUBindGroup handles released by hand in release()
    std::vector<WGPUBindGroup> bindGroups;
    std::vector<Tex> scratch;
    // When gated by a live BatchGate, uniform writes are deferred until the
    // render thread submits the command buffer (RT-9.2 rule 3).
    bool deferQueueWrites = false;
    std::vector<PendingUniformWrite> uniformWrites;
    void release() {
      for (auto& b : buffers) {
        if (b.buffer) {
          wgpuBufferDestroy(b.buffer);
          wgpuBufferRelease(b.buffer);
        }
      }
      for (auto g : bindGroups) wgpuBindGroupRelease(g);
      for (auto& t : scratch) {
        wgpuTextureDestroy(t.texture);
        wgpuTextureRelease(t.texture);
      }
      if (encoder) wgpuCommandEncoderRelease(encoder);
      buffers.clear();
      bindGroups.clear();
      scratch.clear();
      uniformWrites.clear();
      encoder = nullptr;
    }
  };

  void throwDeferredBatchError() {
    if (!deferredBatchError_.empty()) {
      auto error = std::exchange(deferredBatchError_, {});
      throw std::runtime_error(error);
    }
  }

  // Submits and clears any open ungated command batch. Caller must hold mutex_.
  void flushBatch(bool throwOnError = true) {
    if (throwOnError) {
      throwDeferredBatchError();
    }
    if (!pending_.encoder) return;
    WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(pending_.encoder, &cbd);
    const std::string encodeErr = takeUncaptured();
    if (!encodeErr.empty()) {
      wgpuCommandBufferRelease(commands);
      pending_.release();
      pendingPasses_ = 0;
      const std::string error = "WebGPU validation: " + encodeErr;
      if (throwOnError) {
        throw std::runtime_error(error);
      }
      if (deferredBatchError_.empty()) {
        deferredBatchError_ = error;
      }
      return;
    }
    for (const auto& write : pending_.uniformWrites) {
      wgpuQueueWriteBuffer(queue_, write.buffer, 0, write.data.data(), write.data.size());
    }
    wgpuQueueSubmit(queue_, 1, &commands);
    wgpuCommandBufferRelease(commands);
    const std::string submitErr = takeUncaptured();
    const std::string lost = lostMessage();
    if (submitErr.empty() && lost.empty()) {
      for (auto& t : pending_.scratch) recycleTexture(t);
      pending_.scratch.clear();
      for (auto& b : pending_.buffers) recycleUniform(b);
      pending_.buffers.clear();
    }
    pending_.release();
    pendingPasses_ = 0;
    const std::string error = !lost.empty()        ? "the GPU device was lost: " + lost
                              : !submitErr.empty() ? "WebGPU validation: " + submitErr
                                                   : std::string{};
    if (!error.empty()) {
      if (throwOnError) {
        throw std::runtime_error(error);
      }
      if (deferredBatchError_.empty()) {
        deferredBatchError_ = error;
      }
    }
  }

  // Frees a table entry's texture, unless a share state owns it: that one
  // destroys the texture when its last holder lets go.
  void drop(Stored& stored) {
    if (stored.share) {
      stored.tex.texture = nullptr;
    } else {
      recycleTexture(stored.tex);
    }
  }

  // The body of run(): encodes `key` into `output` and submits it (or appends
  // to the open ungated command batch when !gate && !forceImmediate). Returns
  // the kind of the pass that wrote `output` last ("compute" or "fragment").
  std::string encodeAndSubmit(const Catalog& catalog, const std::string& key, const Json& params,
                              const std::map<std::string, uint64_t>& inputIds, const Tex& output, double width,
                              double height, std::unique_lock<std::recursive_mutex>& lock,
                              bool forceImmediate = false) {
    const Module& module = catalog.module(key);
    if (module.kind == "compute" &&
        (module.workgroupSize[0] == 0 || module.workgroupSize[1] == 0 || module.workgroupSize[2] == 0)) {
      throw std::runtime_error(module.key + ": invalid compute workgroup size");
    }
    std::map<std::string, Tex> inputs;
    for (const auto& [name, id] : inputIds) {
      const Stored& stored = find(id);
      if (stored.share && stored.share->published()) {
        throw std::runtime_error(key + ": input \"" + name + "\" is published to a consumer");
      }
#if NODETOOL_GPU_SHARE_VULKAN
      if (stored.share) stored.share->layout_ = vkshare::Context::layoutShaderReadOnly();  // sampled below
#endif
      inputs[name] = stored.tex;
    }
    std::string lastKind = module.kind;
    if (module.kind == "recipe") {
      for (const auto& pass : module.passes) {
        if (!pass.at("out").is_string()) continue;
        lastKind = catalog
                       .module(pass.at("op").at("id").get<std::string>() + "@" +
                               std::to_string(pass.at("op").at("version").get<int>()))
                       .kind;
      }
    }

    const auto gate = currentGate();
    if (!gate && !forceImmediate) {
      // A recipe or alpha conversion can encode several passes before a later
      // validation fails. Keep earlier successful work outside that transaction.
      bool multiplePasses = module.kind == "recipe";
      for (const auto& [name, contract] : module.inputs) {
        const auto bound = inputs.find(name);
        if (bound != inputs.end() && bound->second.straight != contract.straight) {
          multiplePasses = true;
        }
      }
      if (multiplePasses && pending_.encoder) {
        flushBatch();
      }
      // Batched ungated path (O4): record consecutive shader passes into one
      // WGPUCommandEncoder and flush once on readback, sync point, or cap.
      if (!pending_.encoder) {
        discardUncaptured();
        WGPUCommandEncoderDescriptor ced = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
        pending_.encoder = wgpuDeviceCreateCommandEncoder(device_, &ced);
        pending_.deferQueueWrites = true;
        pendingPasses_ = 0;
      }
      const size_t bufsBefore = pending_.buffers.size();
      const size_t bgsBefore = pending_.bindGroups.size();
      const size_t scratchBefore = pending_.scratch.size();
      const size_t writesBefore = pending_.uniformWrites.size();
      std::string error;
      try {
        if (module.kind == "recipe") {
          encodeRecipe(pending_, catalog, module, inputs, output, params);
        } else {
          Dispatch dispatch;
          if (module.kind == "compute") {
            dispatch = {true, uint32_t(std::ceil(width / module.workgroupSize[0])),
                        uint32_t(std::ceil(height / module.workgroupSize[1])), 1};
          }
          encodeModule(pending_, catalog, module, inputs, output, params, dispatch);
        }
      } catch (const std::exception& e) {
        error = e.what();
      }
      const std::string uncaptured = takeUncaptured();
      const std::string lost = lostMessage();
      if (!uncaptured.empty() || !lost.empty()) {
        // WebGPU recorded a validation/device error on the open encoder; drop it.
        pending_.release();
        pendingPasses_ = 0;
        if (error.empty()) error = !lost.empty() ? ("the GPU device was lost: " + lost) : uncaptured;
        throw std::runtime_error(key + ": " + error);
      }
      if (!error.empty()) {
        // C++ validation threw before corrupting the encoder. If no passes were
        // recorded before this call, tear down the empty encoder cleanly;
        // otherwise keep prior valid passes intact.
        if (pendingPasses_ == 0) {
          pending_.release();
        } else if (pending_.bindGroups.size() == bgsBefore) {
          for (size_t i = bufsBefore; i < pending_.buffers.size(); ++i) {
            if (pending_.buffers[i].buffer) {
              wgpuBufferDestroy(pending_.buffers[i].buffer);
              wgpuBufferRelease(pending_.buffers[i].buffer);
            }
          }
          pending_.buffers.resize(bufsBefore);
          pending_.uniformWrites.resize(writesBefore);
          for (size_t i = scratchBefore; i < pending_.scratch.size(); ++i) {
            destroy(pending_.scratch[i]);
          }
          pending_.scratch.resize(scratchBefore);
        }
        throw std::runtime_error(key + ": " + error);
      }
      ++pendingPasses_;
      if (pendingPasses_ >= kMaxBatchPasses) flushBatch();
      return lastKind;
    }

    if (pending_.encoder) flushBatch();
    // An error reported before this run's encoding is not this run's.
    if (gate) discardUncaptured();
    Encoding enc;
    enc.deferQueueWrites = (gate != nullptr);
    WGPUCommandEncoderDescriptor ced = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
    enc.encoder = wgpuDeviceCreateCommandEncoder(device_, &ced);
    // RT-9.2 rule 4 (F44): device-wide error scopes are global on the WGPUDevice
    // and would interfere with concurrent live rendering; skip them while gated.
    if (!gate) {
      wgpuDevicePushErrorScope(device_, WGPUErrorFilter_Validation);
    }
    std::string error;
    try {
      if (module.kind == "recipe") {
        encodeRecipe(enc, catalog, module, inputs, output, params);
      } else {
        Dispatch dispatch;
        if (module.kind == "compute") {
          dispatch = {true, uint32_t(std::ceil(width / module.workgroupSize[0])),
                      uint32_t(std::ceil(height / module.workgroupSize[1])), 1};
        }
        encodeModule(enc, catalog, module, inputs, output, params, dispatch);
      }
      WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
      WGPUCommandBuffer commands = wgpuCommandEncoderFinish(enc.encoder, &cbd);
      if (gate) {
        // wgpu-native aborts the process when a submitted command buffer is
        // invalid, so an encoding error must stop the run before submission.
        const std::string encodeError = takeUncaptured();
        if (!encodeError.empty()) {
          wgpuCommandBufferRelease(commands);
          throw std::runtime_error("WebGPU validation: " + encodeError);
        }
        auto writes = std::move(enc.uniformWrites);
        WGPUQueue queue = queue_;
        lock.unlock();
        try {
          submitThroughGate(gate, [queue, writes = std::move(writes), commands]() {
            for (const auto& w : writes) {
              wgpuQueueWriteBuffer(queue, w.buffer, 0, w.data.data(), w.data.size());
            }
            wgpuQueueSubmit(queue, 1, &commands);
          });
        } catch (...) {
          wgpuCommandBufferRelease(commands);
          lock.lock();
          throw;
        }
        wgpuCommandBufferRelease(commands);
        lock.lock();
      } else {
        wgpuQueueSubmit(queue_, 1, &commands);
        wgpuCommandBufferRelease(commands);
      }
    } catch (const std::exception& e) {
      error = e.what();
    }
    const std::string scopeError = gate ? std::string{} : popErrorScope();
    if (error.empty() && scopeError.empty()) {
      for (auto& t : enc.scratch) recycleTexture(t);
      enc.scratch.clear();
      for (auto& b : enc.buffers) recycleUniform(b);
      enc.buffers.clear();
    }
    enc.release();
    if (error.empty()) error = scopeError;
    if (!error.empty()) throw std::runtime_error(key + ": " + error);
    return lastKind;
  }

  // Finds how this device can share textures (shareSupport()).
  void openSharing(WGPUBackendType backend) {
    if (backend == WGPUBackendType_Vulkan) {
#if NODETOOL_GPU_SHARE_VULKAN
      std::string reason;
      vulkan_ = vkshare::Context::create(wgpuDeviceGetNativeVulkanPhysicalDevice(device_),
                                         wgpuDeviceGetNativeVulkanDevice(device_),
                                         wgpuDeviceGetNativeVulkanQueue(device_),
                                         wgpuDeviceGetNativeVulkanQueueFamilyIndex(device_), reason);
      shareSupport_ = vulkan_ ? ShareSupport{ShareBackend::Vulkan, {}} : ShareSupport{ShareBackend::None, reason};
#else
      shareSupport_ = {ShareBackend::None,
                       "this build cannot export Vulkan textures: it needs the Vulkan headers and a wgpu-native "
                       "with the native interop functions (native/graph-runner/third_party/wgpu-native)"};
#endif
    } else if (backend == WGPUBackendType_Metal) {
#if NODETOOL_GPU_SHARE_METAL
      if (void* device = wgpuDeviceGetNativeMetalDevice(device_)) {
        using RegistryId = uint64_t (*)(id, SEL);
        metalRegistryId_ =
            reinterpret_cast<RegistryId>(objc_msgSend)(static_cast<id>(device), sel_registerName("registryID"));
        shareSupport_ = {ShareBackend::Metal, {}};
      } else {
        shareSupport_ = {ShareBackend::None, "wgpu-native returned no MTLDevice for this device"};
      }
#else
      shareSupport_ = {ShareBackend::None, "this build has no Metal texture sharing"};
#endif
    } else if (backend == WGPUBackendType_D3D12) {
      shareSupport_ = {ShareBackend::None,
                       "D3D12 texture sharing is not implemented: the resource state handoff between wgpu and "
                       "the consumer has not been built or tested on Windows"};
    } else {
      shareSupport_ = {ShareBackend::None, std::string("the ") + backendName(backend) +
                                               " backend has no texture sharing"};
    }
  }

  struct Pipeline {
    // native-rules #6: raw WGPU pipeline handles never released
    WGPUBindGroupLayout layout = nullptr;
    WGPURenderPipeline render = nullptr;
    WGPUComputePipeline compute = nullptr;
  };

  void open(const GpuOptions& options) {
    WGPUInstanceExtras extras = {};
    extras.chain.sType = static_cast<WGPUSType>(WGPUSType_InstanceExtras);
    extras.backends = backendFlags(options.backends);
    WGPUInstanceDescriptor id = WGPU_INSTANCE_DESCRIPTOR_INIT;
    id.nextInChain = &extras.chain;
    instance_ = wgpuCreateInstance(&id);
    if (!instance_) throw std::runtime_error("cannot create a WebGPU instance");

    adapter_ = requestAdapter(options.softwareOnly);
    if (!adapter_ && !options.softwareOnly) adapter_ = requestAdapter(true);
    if (!adapter_) {
      throw std::runtime_error(
          "no WebGPU adapter (wgpu-native, backends \"" + options.backends +
          "\"). On Linux without a GPU driver, install a software Vulkan driver such as "
          "lavapipe (mesa-vulkan-drivers) or point VK_DRIVER_FILES at one");
    }
    WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
    wgpuAdapterGetInfo(adapter_, &info);
    description_ = text(info.device) + " (" + backendName(info.backendType) + ", " +
                   adapterTypeName(info.adapterType) + ")";
    const WGPUBackendType backendType = info.backendType;
    wgpuAdapterInfoFreeMembers(info);

    WGPUDeviceDescriptor dd = WGPU_DEVICE_DESCRIPTOR_INIT;
    dd.label = {"nodetool-graph-runner", WGPU_STRLEN};
    dd.uncapturedErrorCallbackInfo.callback = [](WGPUDevice const*, WGPUErrorType, WGPUStringView message,
                                                 void* ud, void*) {
      auto* dev = static_cast<WgpuDevice*>(ud);
      const std::lock_guard lk(dev->errorMutex_);
      dev->uncaptured_ = text(message);
    };
    dd.uncapturedErrorCallbackInfo.userdata1 = this;
    dd.deviceLostCallbackInfo.mode = WGPUCallbackMode_AllowProcessEvents;
    dd.deviceLostCallbackInfo.callback = [](WGPUDevice const*, WGPUDeviceLostReason, WGPUStringView message,
                                            void* ud, void*) {
      auto* dev = static_cast<WgpuDevice*>(ud);
      const std::lock_guard lk(dev->errorMutex_);
      dev->lost_ = text(message);
    };
    dd.deviceLostCallbackInfo.userdata1 = this;
    struct DeviceState {
      bool done = false;
      WGPUDevice device = nullptr;
      std::string message;
    } state;
    WGPURequestDeviceCallbackInfo cb = WGPU_REQUEST_DEVICE_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_AllowProcessEvents;
    cb.callback = [](WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView message, void* ud,
                     void*) {
      auto* s = static_cast<DeviceState*>(ud);
      s->done = true;
      if (status == WGPURequestDeviceStatus_Success) s->device = device;
      s->message = text(message);
    };
    cb.userdata1 = &state;
    wgpuAdapterRequestDevice(adapter_, &dd, cb);
    while (!state.done) wgpuInstanceProcessEvents(instance_);
    if (!state.device) throw std::runtime_error("cannot create a WebGPU device: " + state.message);
    device_ = state.device;
    queue_ = wgpuDeviceGetQueue(device_);

    // The default for unbound optional inputs (getDefaultWhiteTexture).
    white_ = createTexture(1, 1, WGPUTextureFormat_RGBA8Unorm,
                           WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst, "default-white-1x1");
    const uint8_t pixel[4] = {255, 255, 255, 255};
    writeTexture(white_, pixel);
    openSharing(backendType);
  }

  WGPUAdapter requestAdapter(bool software) {
    struct AdapterState {
      bool done = false;
      WGPUAdapter adapter = nullptr;
    } state;
    WGPURequestAdapterOptions ro = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    ro.forceFallbackAdapter = software;
    WGPURequestAdapterCallbackInfo cb = WGPU_REQUEST_ADAPTER_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_AllowProcessEvents;
    cb.callback = [](WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView, void* ud, void*) {
      auto* s = static_cast<AdapterState*>(ud);
      s->done = true;
      if (status == WGPURequestAdapterStatus_Success) s->adapter = adapter;
    };
    cb.userdata1 = &state;
    wgpuInstanceRequestAdapter(instance_, &ro, cb);
    while (!state.done) wgpuInstanceProcessEvents(instance_);
    return state.adapter;
  }

  std::string popErrorScope() {
    struct ScopeState {
      bool done = false;
      std::string message;
    } state;
    WGPUPopErrorScopeCallbackInfo cb = WGPU_POP_ERROR_SCOPE_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_AllowProcessEvents;
    cb.callback = [](WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView message, void* ud,
                     void*) {
      auto* s = static_cast<ScopeState*>(ud);
      s->done = true;
      if (status != WGPUPopErrorScopeStatus_Success) {
        s->message = "error scope failed: " + text(message);
      } else if (type != WGPUErrorType_NoError) {
        s->message = text(message);
      }
    };
    cb.userdata1 = &state;
    wgpuDevicePopErrorScope(device_, cb);
    while (!state.done) wgpuInstanceProcessEvents(instance_);
    {
      const std::lock_guard lk(errorMutex_);
      if (state.message.empty() && !lost_.empty()) state.message = "the GPU device was lost: " + lost_;
      // An error outside the validation scope (out of memory, internal).
      if (state.message.empty() && !uncaptured_.empty()) state.message = uncaptured_;
      uncaptured_.clear();
    }
    return state.message;
  }

  static uint64_t textureByteEstimate(uint32_t width, uint32_t height, WGPUTextureFormat format) {
    uint64_t bpp = 4;
    if (format == WGPUTextureFormat_RGBA16Float ||
        format == WGPUTextureFormat_RG32Float)
      bpp = 8;
    else if (format == WGPUTextureFormat_RGBA32Float) bpp = 16;
    else if (format == WGPUTextureFormat_R8Unorm) bpp = 1;
    else if (format == WGPUTextureFormat_R16Float) bpp = 2;
    return uint64_t(width) * uint64_t(height) * bpp;
  }

  Tex createTexture(uint32_t width, uint32_t height, WGPUTextureFormat format, WGPUTextureUsage usage,
                    const std::string& label, bool allowPool = true) {
    const uint32_t w = std::max(1u, width);
    const uint32_t h = std::max(1u, height);
    if (allowPool) {
      for (auto it = texturePool_.begin(); it != texturePool_.end(); ++it) {
        if (it->width == w && it->height == h && it->format == format && it->usage == usage) {
          Tex reused = *it;
          reused.straight = false;
          poolTextureBytes_ -= textureByteEstimate(w, h, format);
          texturePool_.erase(it);
          return reused;
        }
      }
    }
    WGPUTextureDescriptor td = WGPU_TEXTURE_DESCRIPTOR_INIT;
    td.label = view(label);
    td.size = {w, h, 1};
    td.format = format;
    td.usage = usage;
    Tex tex;
    tex.texture = wgpuDeviceCreateTexture(device_, &td);
    if (!tex.texture) throw std::runtime_error("cannot create a texture");
    tex.width = w;
    tex.height = h;
    tex.format = format;
    tex.usage = usage;
    return tex;
  }

  void recycleTexture(Tex& tex) {
    if (!tex.texture) return;
    if (tex.texture == white_.texture || tex.usage == 0) {
      destroy(tex);
      return;
    }
    const uint64_t bytes = textureByteEstimate(tex.width, tex.height, tex.format);
    if (bytes == 0 || bytes > kMaxTexturePoolBytes) {
      destroy(tex);
      return;
    }
    while (!texturePool_.empty() &&
           (texturePool_.size() >= kMaxTexturePoolCount || poolTextureBytes_ + bytes > kMaxTexturePoolBytes)) {
      Tex evicted = texturePool_.front();
      texturePool_.erase(texturePool_.begin());
      poolTextureBytes_ -= textureByteEstimate(evicted.width, evicted.height, evicted.format);
      destroy(evicted);
    }
    texturePool_.push_back(tex);
    poolTextureBytes_ += bytes;
    tex.texture = nullptr;
  }

  PooledBuf acquireStaging(uint64_t needed) {
    auto best = stagingPool_.end();
    for (auto it = stagingPool_.begin(); it != stagingPool_.end(); ++it) {
      if (it->size >= needed && it->size <= needed * 2) {
        if (best == stagingPool_.end() || it->size < best->size) best = it;
      }
    }
    if (best != stagingPool_.end()) {
      PooledBuf reused = *best;
      poolStagingBytes_ -= reused.size;
      stagingPool_.erase(best);
      return reused;
    }
    WGPUBufferDescriptor bd = WGPU_BUFFER_DESCRIPTOR_INIT;
    bd.size = needed;
    bd.usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead;
    WGPUBuffer buffer = wgpuDeviceCreateBuffer(device_, &bd);
    if (!buffer) throw std::runtime_error("cannot create GPU readback buffer");
    return {buffer, needed};
  }

  void recycleStaging(PooledBuf& buf) {
    if (!buf.buffer) return;
    if (buf.size == 0 || buf.size > kMaxStagingPoolBytes) {
      wgpuBufferDestroy(buf.buffer);
      wgpuBufferRelease(buf.buffer);
      buf.buffer = nullptr;
      return;
    }
    while (!stagingPool_.empty() &&
           (stagingPool_.size() >= kMaxStagingPoolCount || poolStagingBytes_ + buf.size > kMaxStagingPoolBytes)) {
      PooledBuf evicted = stagingPool_.front();
      stagingPool_.erase(stagingPool_.begin());
      poolStagingBytes_ -= evicted.size;
      wgpuBufferDestroy(evicted.buffer);
      wgpuBufferRelease(evicted.buffer);
    }
    stagingPool_.push_back(buf);
    poolStagingBytes_ += buf.size;
    buf.buffer = nullptr;
  }

  PooledBuf acquireUniform(uint64_t needed) {
    const uint64_t sz = std::max<uint64_t>(16, needed);
    for (auto it = uniformPool_.begin(); it != uniformPool_.end(); ++it) {
      if (it->size == sz) {
        PooledBuf reused = *it;
        poolUniformBytes_ -= reused.size;
        uniformPool_.erase(it);
        return reused;
      }
    }
    WGPUBufferDescriptor bd = WGPU_BUFFER_DESCRIPTOR_INIT;
    bd.size = sz;
    bd.usage = WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst;
    WGPUBuffer buffer = wgpuDeviceCreateBuffer(device_, &bd);
    if (!buffer) throw std::runtime_error("cannot create GPU uniform buffer");
    return {buffer, sz};
  }

  void recycleUniform(PooledBuf& buf) {
    if (!buf.buffer) return;
    if (buf.size == 0 || buf.size > kMaxUniformPoolBytes) {
      wgpuBufferDestroy(buf.buffer);
      wgpuBufferRelease(buf.buffer);
      buf.buffer = nullptr;
      return;
    }
    while (!uniformPool_.empty() &&
           (uniformPool_.size() >= kMaxUniformPoolCount || poolUniformBytes_ + buf.size > kMaxUniformPoolBytes)) {
      PooledBuf evicted = uniformPool_.front();
      uniformPool_.erase(uniformPool_.begin());
      poolUniformBytes_ -= evicted.size;
      wgpuBufferDestroy(evicted.buffer);
      wgpuBufferRelease(evicted.buffer);
    }
    uniformPool_.push_back(buf);
    poolUniformBytes_ += buf.size;
    buf.buffer = nullptr;
  }

  void writeTexture(const Tex& tex, const uint8_t* pixels) {
    WGPUTexelCopyTextureInfo dst = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    dst.texture = tex.texture;
    WGPUTexelCopyBufferLayout layout = WGPU_TEXEL_COPY_BUFFER_LAYOUT_INIT;
    layout.bytesPerRow = tex.width * 4;
    layout.rowsPerImage = tex.height;
    WGPUExtent3D extent = {tex.width, tex.height, 1};
    wgpuQueueWriteTexture(queue_, &dst, pixels, size_t(tex.width) * tex.height * 4, &layout, &extent);
  }

  void destroy(Tex& tex) {
    if (!tex.texture) return;
    wgpuTextureDestroy(tex.texture);
    wgpuTextureRelease(tex.texture);
    tex.texture = nullptr;
  }

  uint64_t store(const Tex& tex, const std::string& run) {
    const uint64_t id = nextTextureId++;
    textures_[id] = {tex, run, nullptr};
    return id;
  }

  Stored& find(uint64_t id) {
    auto it = textures_.find(id);
    if (it == textures_.end()) throw std::runtime_error("GPU texture " + std::to_string(id) + " was released");
    return it->second;
  }

  WGPUSampler sampler(const Json& d) {
    const std::string key = d.dump();
    auto it = samplers_.find(key);
    if (it != samplers_.end()) return it->second;
    WGPUSamplerDescriptor sd = WGPU_SAMPLER_DESCRIPTOR_INIT;
    sd.addressModeU = addressMode(d, "addressModeU");
    sd.addressModeV = addressMode(d, "addressModeV");
    sd.addressModeW = addressMode(d, "addressModeW");
    sd.magFilter = filterMode(d, "magFilter");
    sd.minFilter = filterMode(d, "minFilter");
    sd.mipmapFilter = mipmapMode(d);
    sd.lodMinClamp = d.value("lodMinClamp", 0.0f);
    sd.lodMaxClamp = d.value("lodMaxClamp", 32.0f);
    sd.maxAnisotropy = d.value("maxAnisotropy", uint16_t(1));
    // native-rules #6: raw WGPUSampler kept in a map, never released
    WGPUSampler s = wgpuDeviceCreateSampler(device_, &sd);
    samplers_[key] = s;
    return s;
  }

  WGPUBindGroupLayout bindGroupLayout(const Module& module) {
    std::vector<WGPUBindGroupLayoutEntry> entries;
    for (const auto& e : module.layout) {
      WGPUBindGroupLayoutEntry entry = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
      entry.binding = e.at("binding").get<uint32_t>();
      entry.visibility = e.at("visibility").get<uint32_t>();
      if (e.contains("buffer")) {
        const std::string type = e["buffer"].value("type", "uniform");
        entry.buffer.type = type == "uniform"             ? WGPUBufferBindingType_Uniform
                            : type == "read-only-storage" ? WGPUBufferBindingType_ReadOnlyStorage
                                                          : WGPUBufferBindingType_Storage;
      } else if (e.contains("texture")) {
        entry.texture.sampleType = sampleType(e["texture"].value("sampleType", "float"));
        entry.texture.viewDimension = viewDimension(e["texture"].value("viewDimension", "2d"));
        entry.texture.multisampled = e["texture"].value("multisampled", false);
      } else if (e.contains("storageTexture")) {
        entry.storageTexture.access = storageAccess(e["storageTexture"].value("access", "write-only"));
        entry.storageTexture.format = textureFormat(e["storageTexture"].at("format").get<std::string>());
        entry.storageTexture.viewDimension = viewDimension(e["storageTexture"].value("viewDimension", "2d"));
      } else if (e.contains("sampler")) {
        entry.sampler.type = samplerType(e["sampler"].value("type", "filtering"));
      } else {
        throw std::runtime_error(module.key + ": unsupported bind group layout entry " + e.dump());
      }
      entries.push_back(entry);
    }
    WGPUBindGroupLayoutDescriptor ld = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
    ld.label = view(module.key);
    ld.entryCount = entries.size();
    ld.entries = entries.data();
    return wgpuDeviceCreateBindGroupLayout(device_, &ld);
  }

  WGPUShaderModule shaderModule(const std::string& label, const std::string& code) {
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = view(code);
    WGPUShaderModuleDescriptor md = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    md.nextInChain = &source.chain;
    md.label = view(label);
    return wgpuDeviceCreateShaderModule(device_, &md);
  }

  // getFragmentPipeline / getComputePipeline, cached per catalog, module and
  // target format.
  const Pipeline& pipeline(const Catalog& catalog, const Module& module, WGPUTextureFormat target) {
    const std::string cacheKey = std::to_string(catalog.hash) + ":" + module.key + ":" + module.kind + ":" +
                                 (module.kind == "fragment" ? std::to_string(int(target)) : "");
    auto it = pipelines_.find(cacheKey);
    if (it != pipelines_.end()) return it->second;
    Pipeline p;
    p.layout = bindGroupLayout(module);
    WGPUPipelineLayoutDescriptor pld = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    pld.bindGroupLayoutCount = 1;
    pld.bindGroupLayouts = &p.layout;
    // native-rules #6: raw WGPUPipelineLayout released by hand, leaks if creation throws
    WGPUPipelineLayout pipelineLayout = wgpuDeviceCreatePipelineLayout(device_, &pld);
    if (module.kind == "fragment") {
      // native-rules #6: raw WGPUShaderModule released by hand
      WGPUShaderModule shader = shaderModule(module.key, catalog.vertex + "\n" + module.wgsl);
      WGPUColorTargetState color = WGPU_COLOR_TARGET_STATE_INIT;
      color.format = target;
      WGPUFragmentState fragment = WGPU_FRAGMENT_STATE_INIT;
      fragment.module = shader;
      fragment.entryPoint = view(module.entryPoint);
      fragment.targetCount = 1;
      fragment.targets = &color;
      WGPURenderPipelineDescriptor rd = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
      rd.label = view(module.key);
      rd.layout = pipelineLayout;
      rd.vertex.module = shader;
      rd.vertex.entryPoint = view(catalog.vertexEntryPoint);
      rd.fragment = &fragment;
      rd.primitive.topology = WGPUPrimitiveTopology_TriangleList;
      p.render = wgpuDeviceCreateRenderPipeline(device_, &rd);
      wgpuShaderModuleRelease(shader);
    } else {
      // native-rules #6: raw WGPUShaderModule released by hand
      WGPUShaderModule shader = shaderModule(module.key, module.wgsl);
      WGPUComputePipelineDescriptor cd = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
      cd.label = view(module.key);
      cd.layout = pipelineLayout;
      cd.compute.module = shader;
      cd.compute.entryPoint = view(module.entryPoint);
      p.compute = wgpuDeviceCreateComputePipeline(device_, &cd);
      wgpuShaderModuleRelease(shader);
    }
    wgpuPipelineLayoutRelease(pipelineLayout);
    if (!p.render && !p.compute) throw std::runtime_error(module.key + ": pipeline creation failed");
    return pipelines_.emplace(cacheKey, p).first->second;
  }

  // Executor.encode: validateInputs, convertAlphaIfNeeded, then the pass.
  void encodeModule(Encoding& enc, const Catalog& catalog, const Module& module,
                    std::map<std::string, Tex> inputs, const Tex& output, const Json& params,
                    const Dispatch& dispatch) {
    for (const auto& [name, contract] : module.inputs) {
      if (!inputs.count(name) && !contract.optional) {
        throw std::runtime_error(module.key + ": missing required input \"" + name + "\"");
      }
    }
    if (module.kind != "fragment" && !dispatch.compute) {
      throw std::runtime_error(module.key + ": compute module without a dispatch size");
    }
    if (dispatch.compute) {
      WGPULimits limits = WGPU_LIMITS_INIT;
      if (wgpuDeviceGetLimits(device_, &limits) != WGPUStatus_Success ||
          dispatch.x > limits.maxComputeWorkgroupsPerDimension ||
          dispatch.y > limits.maxComputeWorkgroupsPerDimension ||
          dispatch.z > limits.maxComputeWorkgroupsPerDimension) {
        throw std::runtime_error(module.key + ": compute dispatch exceeds device limits");
      }
    }
    for (const auto& binding : module.bindings) {
      if (binding.kind == Binding::Kind::Uniform && !module.hasUniform) {
        throw std::runtime_error(module.key + ": layout declares a uniform but the module has no params");
      }
      if (binding.kind == Binding::Kind::Texture && !inputs.count(binding.name) &&
          !module.inputs.count(binding.name)) {
        throw std::runtime_error(module.key + ": layout binds undeclared texture " + binding.name);
      }
      if (binding.kind == Binding::Kind::Sampler && !module.samplers.contains(binding.name)) {
        throw std::runtime_error(module.key + ": no sampler descriptor for " + binding.name);
      }
      if (binding.kind == Binding::Kind::ExternalTexture) {
        throw std::runtime_error(module.key + ": texture_external bindings are browser-only");
      }
    }
    // Packing can throw for a missing vector. Do it before recording alpha passes.
    if (module.hasUniform) {
      (void)packUniform(module, params);
    }
    for (const auto& [name, contract] : module.inputs) {
      auto bound = inputs.find(name);
      if (bound == inputs.end() || bound->second.straight == contract.straight) continue;
      const Module& convert =
          catalog.module(contract.straight ? catalog.toStraight : catalog.toPremultiplied);
      Tex scratch = createTexture(bound->second.width, bound->second.height, WGPUTextureFormat_RGBA8Unorm,
                                  kAlphaScratchUsage, "alpha-convert-" + module.key + "-" + name, false);
      scratch.straight = contract.straight;
      enc.scratch.push_back(scratch);
      Dispatch d{true, (bound->second.width + convert.workgroupSize[0] - 1) / convert.workgroupSize[0],
                 (bound->second.height + convert.workgroupSize[1] - 1) / convert.workgroupSize[1], 1};
      encodeModule(enc, catalog, convert, {{"source", bound->second}}, scratch, convert.paramDefaults, d);
      bound->second = scratch;
    }

    const Pipeline& p = pipeline(catalog, module, output.format);
    // native-rules #6: raw WGPUBuffer pooled or released by hand through Encoding
    WGPUBuffer uniform = nullptr;
    if (module.hasUniform) {
      std::vector<uint8_t> data = packUniform(module, params);
      PooledBuf ubuf = acquireUniform(data.size());
      uniform = ubuf.buffer;
      enc.buffers.push_back(ubuf);
      if (enc.deferQueueWrites) {
        enc.uniformWrites.push_back({uniform, std::move(data)});
      } else {
        wgpuQueueWriteBuffer(queue_, uniform, 0, data.data(), data.size());
      }
    }

    std::vector<WGPUBindGroupEntry> entries;
    // native-rules #6: raw WGPUTextureView handles released by hand
    std::vector<WGPUTextureView> views;
    for (const auto& b : module.bindings) {
      WGPUBindGroupEntry entry = WGPU_BIND_GROUP_ENTRY_INIT;
      entry.binding = b.binding;
      switch (b.kind) {
        case Binding::Kind::Uniform:
          if (!uniform) throw std::runtime_error(module.key + ": layout declares a uniform but the module has no params");
          entry.buffer = uniform;
          entry.size = WGPU_WHOLE_SIZE;
          break;
        case Binding::Kind::StorageTexture:
          entry.textureView = wgpuTextureCreateView(output.texture, nullptr);
          views.push_back(entry.textureView);
          break;
        case Binding::Kind::Texture: {
          auto bound = inputs.find(b.name);
          if (bound == inputs.end()) {
            auto contract = module.inputs.find(b.name);
            if (contract == module.inputs.end()) {
              throw std::runtime_error(module.key + ": layout binds texture \"" + b.name +
                                       "\" but it is not declared in io.inputs");
            }
            if (!contract->second.optional) {
              throw std::runtime_error(module.key + ": no texture bound for required input \"" + b.name + "\"");
            }
            entry.textureView = wgpuTextureCreateView(white_.texture, nullptr);
          } else {
            entry.textureView = wgpuTextureCreateView(bound->second.texture, nullptr);
          }
          views.push_back(entry.textureView);
          break;
        }
        case Binding::Kind::Sampler: {
          if (!module.samplers.contains(b.name)) {
            throw std::runtime_error(module.key + ": no sampler descriptor for \"" + b.name + "\"");
          }
          entry.sampler = sampler(module.samplers[b.name]);
          break;
        }
        case Binding::Kind::ExternalTexture:
          throw std::runtime_error(module.key + ": texture_external bindings are browser-only");
      }
      entries.push_back(entry);
    }
    WGPUBindGroupDescriptor bgd = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
    bgd.layout = p.layout;
    bgd.entryCount = entries.size();
    bgd.entries = entries.data();
    // native-rules #6: raw WGPUBindGroup released by hand through Encoding
    WGPUBindGroup group = wgpuDeviceCreateBindGroup(device_, &bgd);
    enc.bindGroups.push_back(group);

    if (module.kind == "fragment") {
      WGPURenderPassColorAttachment color = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
      color.view = wgpuTextureCreateView(output.texture, nullptr);
      views.push_back(color.view);
      color.loadOp = WGPULoadOp_Clear;
      color.storeOp = WGPUStoreOp_Store;
      color.clearValue = {0, 0, 0, 0};
      WGPURenderPassDescriptor rpd = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
      rpd.colorAttachmentCount = 1;
      rpd.colorAttachments = &color;
      // native-rules #6: raw WGPURenderPassEncoder released by hand
      WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(enc.encoder, &rpd);
      wgpuRenderPassEncoderSetPipeline(pass, p.render);
      wgpuRenderPassEncoderSetBindGroup(pass, 0, group, 0, nullptr);
      wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
      wgpuRenderPassEncoderEnd(pass);
      wgpuRenderPassEncoderRelease(pass);
    } else {
      if (!dispatch.compute) throw std::runtime_error(module.key + ": compute module without a dispatch size");
      WGPUComputePassDescriptor cpd = WGPU_COMPUTE_PASS_DESCRIPTOR_INIT;
      // native-rules #6: raw WGPUComputePassEncoder released by hand
      WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(enc.encoder, &cpd);
      wgpuComputePassEncoderSetPipeline(pass, p.compute);
      wgpuComputePassEncoderSetBindGroup(pass, 0, group, 0, nullptr);
      wgpuComputePassEncoderDispatchWorkgroups(pass, dispatch.x, dispatch.y, dispatch.z);
      wgpuComputePassEncoderEnd(pass);
      wgpuComputePassEncoderRelease(pass);
    }
    for (auto v : views) wgpuTextureViewRelease(v);
  }

  // RecipeRunner.encode.
  void encodeRecipe(Encoding& enc, const Catalog& catalog, const Module& recipe,
                    const std::map<std::string, Tex>& inputs, const Tex& output, const Json& params) {
    auto source = inputs.find("source");
    if (source == inputs.end()) throw std::runtime_error("RecipeRunner(" + recipe.key + "): missing \"source\" input");
    std::map<std::string, Tex> intermediates;
    for (auto& [name, spec] : recipe.intermediates.items()) {
      const uint32_t w = spec.contains("width") ? spec["width"].get<uint32_t>() : source->second.width;
      const uint32_t h = spec.contains("height") ? spec["height"].get<uint32_t>() : source->second.height;
      Tex tex = createTexture(w, h, textureFormat(spec.at("format").get<std::string>()),
                              WGPUTextureUsage(spec.at("usage").get<uint64_t>()),
                              spec.value("label", recipe.key + "-" + name), false);
      enc.scratch.push_back(tex);
      intermediates[name] = tex;
    }
    auto intermediate = [&](const std::string& name) -> const Tex& {
      auto it = intermediates.find(name);
      if (it == intermediates.end()) {
        throw std::runtime_error("RecipeRunner(" + recipe.key + "): unknown intermediate \"" + name + "\"");
      }
      return it->second;
    };
    for (const auto& pass : recipe.passes) {
      const std::string opKey =
          pass.at("op").at("id").get<std::string>() + "@" + std::to_string(pass.at("op").at("version").get<int>());
      const Module& op = catalog.module(opKey);
      if (op.kind == "recipe") {
        throw std::runtime_error("Shader registry: " + opKey + " is a recipe; use getRecipe or RecipeRunner");
      }
      std::map<std::string, Tex> passInputs;
      for (auto& [bindName, ref] : pass.at("in").items()) {
        if (ref.is_string() && ref.get<std::string>() == "source") {
          passInputs[bindName] = source->second;
        } else if (ref.value("kind", "") == "intermediate") {
          passInputs[bindName] = intermediate(ref.at("name").get<std::string>());
        } else {
          const std::string inputName = ref.at("name").get<std::string>();
          auto it = inputs.find(inputName);
          if (it == inputs.end()) {
            throw std::runtime_error("RecipeRunner(" + recipe.key + "): pass binds \"" + bindName +
                                     "\" to recipe input \"" + inputName + "\" but that input is unbound");
          }
          passInputs[bindName] = it->second;
        }
      }
      const Json& out = pass.at("out");
      const Tex& target = out.is_string() ? output : intermediate(out.at("name").get<std::string>());
      Dispatch dispatch;
      if (op.kind == "compute") {
        const Json d = pass.value("dispatch", Json::object());
        const bool explicitCompute = d.value("kind", "") == "compute";
        auto size = [&](const char* axis, uint32_t extent, uint32_t wg) {
          if (wg == 0) {
            throw std::runtime_error(opKey + ": invalid compute workgroup size");
          }
          return explicitCompute && d.contains(axis) ? d[axis].get<uint32_t>() : (extent + wg - 1) / wg;
        };
        dispatch = {true, size("x", target.width, op.workgroupSize[0]), size("y", target.height, op.workgroupSize[1]),
                    explicitCompute && d.contains("z") ? d["z"].get<uint32_t>() : 1u};
      } else if (op.kind != "fragment") {
        throw std::runtime_error("RecipeRunner: op \"" + opKey + "\" has unsupported kind \"" + op.kind + "\"");
      }
      encodeModule(enc, catalog, op, passInputs, target, resolvePassParams(pass.value("params", Json::object()), params),
                   dispatch);
    }
  }

  mutable std::recursive_mutex mutex_;
  // Held for the whole of upload(), run(), runInto() and read(), and taken
  // before `mutex_`. Those methods release `mutex_` while their unit waits in
  // a BatchGate, and `uncaptured_` is the only validation report while gated.
  // Without this, a second gated call would clear or take the report of the
  // first one's encoding or submission.
  std::mutex gatedMutex_;
  mutable std::mutex gateMutex_;
  std::atomic<uint64_t> nextBatchGateOwner_{1};
  uint64_t batchGateOwner_ = 0;
  std::shared_ptr<BatchGate> batchGate_;
  mutable std::mutex errorMutex_;
  std::mutex inFlightMutex_;
  std::unordered_map<uintptr_t, std::shared_ptr<DoneState>> inFlightBatchStates_;
  std::unordered_map<uintptr_t, std::shared_ptr<MapWait>> inFlightMapWaits_;
  // native-rules #6: raw WGPU instance, adapter, device and queue are never released
  WGPUInstance instance_ = nullptr;
  WGPUAdapter adapter_ = nullptr;
  WGPUDevice device_ = nullptr;
  WGPUQueue queue_ = nullptr;
  Tex white_;
  std::string description_;
  std::string uncaptured_;
  std::string lost_;
  // Guarded by mutex_, retained until the next throwing GPU call consumes it.
  std::string deferredBatchError_;
  static constexpr size_t kMaxTexturePoolCount = 24;
  static constexpr uint64_t kMaxTexturePoolBytes = 64u << 20u;
  static constexpr size_t kMaxStagingPoolCount = 4;
  static constexpr uint64_t kMaxStagingPoolBytes = 32u << 20u;
  static constexpr size_t kMaxUniformPoolCount = 32;
  static constexpr uint64_t kMaxUniformPoolBytes = 64u << 10u;
  static constexpr size_t kMaxBatchPasses = 32;

  std::map<uint64_t, Stored> textures_;
  std::vector<Tex> texturePool_;
  uint64_t poolTextureBytes_ = 0;
  std::vector<PooledBuf> stagingPool_;
  uint64_t poolStagingBytes_ = 0;
  std::vector<PooledBuf> uniformPool_;
  uint64_t poolUniformBytes_ = 0;
  Encoding pending_;
  size_t pendingPasses_ = 0;
  std::map<std::string, Pipeline> pipelines_;
  std::map<std::string, WGPUSampler> samplers_;
  // Set once in open(), then read-only.
  ShareSupport shareSupport_;
  uint64_t metalRegistryId_ = 0;
#if NODETOOL_GPU_SHARE_VULKAN
  // Its queue and command pool are used under mutex_ only.
  std::unique_ptr<vkshare::Context> vulkan_;
#endif
};

std::chrono::nanoseconds ShareState::publish() { return device_->publishShared(*this); }
void ShareState::reclaim() { device_->reclaimShared(*this); }
NativeShareHandle ShareState::open(std::string& error) const { return device_->openShared(*this, error); }

// native-rules #14: process-wide mutex for the device registry
std::mutex devicesMutex;
std::map<std::string, std::shared_ptr<Device>>& devices() {
  // Never destroyed (see ~WgpuDevice).
  // native-rules #14: process-wide device registry, never destroyed
  // native-rules #2: naked new for a leaked registry
  static auto* map = new std::map<std::string, std::shared_ptr<Device>>();
  return *map;
}
std::map<std::string, std::string>& failures() {
  // native-rules #14: process-wide failure cache, never destroyed
  // native-rules #2: naked new for a leaked cache
  static auto* map = new std::map<std::string, std::string>();
  return *map;
}

}  // namespace

std::shared_ptr<Device> Device::acquire(const GpuOptions& options, std::string& error) {
  if (!options.enabled) {
    error = "the embedder did not enable the GPU (HostOptions::gpu.enabled)";
    return nullptr;
  }
  const std::string key = options.backends + (options.softwareOnly ? ":software" : ":any");
  std::lock_guard lock(devicesMutex);
  auto found = devices().find(key);
  if (found != devices().end()) return found->second;
  auto failed = failures().find(key);
  if (failed != failures().end()) {
    error = failed->second;
    return nullptr;
  }
  try {
    auto device = std::make_shared<WgpuDevice>(options);
    devices()[key] = device;
    return device;
  } catch (const std::exception& e) {
    error = e.what();
    failures()[key] = error;
    return nullptr;
  }
}


}  // namespace gr::host::gpu
