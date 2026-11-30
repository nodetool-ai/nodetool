#include "nodetool/realtime/wgpu_surface_presenter.h"

#include "nodetool/realtime/bounded_call.h"

#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <mutex>
#include <thread>
#include <type_traits>

namespace nt::realtime {
namespace {

template <class T, auto release>
struct WgpuDeleter {
    void operator()(T value) const noexcept {
        if (value) { release(value); }
    }
};
template <class T, auto release>
using Handle = std::unique_ptr<std::remove_pointer_t<T>, WgpuDeleter<T, release>>;

using Surface = Handle<WGPUSurface, wgpuSurfaceRelease>;
using Texture = Handle<WGPUTexture, wgpuTextureRelease>;
using TextureView = Handle<WGPUTextureView, wgpuTextureViewRelease>;
using CommandEncoder = Handle<WGPUCommandEncoder, wgpuCommandEncoderRelease>;
using CommandBuffer = Handle<WGPUCommandBuffer, wgpuCommandBufferRelease>;
using RenderPass = Handle<WGPURenderPassEncoder, wgpuRenderPassEncoderRelease>;

Surface createSurfaceFromDescriptor(WGPUInstance instance, const SurfaceDescriptor& desc, std::string* error) {
    WGPUSurfaceDescriptor sd = WGPU_SURFACE_DESCRIPTOR_INIT;
    WGPUSurfaceSourceMetalLayer metal = WGPU_SURFACE_SOURCE_METAL_LAYER_INIT;
    WGPUSurfaceSourceWindowsHWND win32 = WGPU_SURFACE_SOURCE_WINDOWS_HWND_INIT;
    WGPUSurfaceSourceXlibWindow xlib = WGPU_SURFACE_SOURCE_XLIB_WINDOW_INIT;
    WGPUSurfaceSourceXCBWindow xcb = WGPU_SURFACE_SOURCE_XCB_WINDOW_INIT;
    WGPUSurfaceSourceWaylandSurface wayland = WGPU_SURFACE_SOURCE_WAYLAND_SURFACE_INIT;

    switch (desc.kind) {
        case SurfaceKind::MetalLayer:
            metal.layer = desc.handleA;
            sd.nextInChain = &metal.chain;
            break;
        case SurfaceKind::WindowsHwnd:
            win32.hinstance = desc.handleA;
            win32.hwnd = desc.handleB;
            sd.nextInChain = &win32.chain;
            break;
        case SurfaceKind::XlibWindow:
            xlib.display = desc.handleA;
            xlib.window = desc.windowId;
            sd.nextInChain = &xlib.chain;
            break;
        case SurfaceKind::XcbWindow:
            xcb.connection = desc.handleA;
            xcb.window = static_cast<std::uint32_t>(desc.windowId);
            sd.nextInChain = &xcb.chain;
            break;
        case SurfaceKind::WaylandSurface:
            wayland.display = desc.handleA;
            wayland.surface = desc.handleB;
            sd.nextInChain = &wayland.chain;
            break;
        case SurfaceKind::None:
            if (error) { *error = "SurfaceDescriptor kind is None"; }
            return {};
    }
    Surface surface(wgpuInstanceCreateSurface(instance, &sd));
    if (!surface && error) {
        *error = "wgpuInstanceCreateSurface returned null for the supplied window handle";
    }
    return surface;
}

AcquireStatus mapAcquireStatus(WGPUSurfaceGetCurrentTextureStatus raw) noexcept {
    const auto code = static_cast<std::uint32_t>(raw);
    if (code == static_cast<std::uint32_t>(WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal)) {
        return AcquireStatus::Optimal;
    }
    if (code == static_cast<std::uint32_t>(WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal)) {
        return AcquireStatus::Suboptimal;
    }
    if (code == static_cast<std::uint32_t>(WGPUSurfaceGetCurrentTextureStatus_Outdated)) {
        return AcquireStatus::Outdated;
    }
    if (code == static_cast<std::uint32_t>(WGPUSurfaceGetCurrentTextureStatus_Lost)) {
        return AcquireStatus::Lost;
    }
    if (code == static_cast<std::uint32_t>(WGPUSurfaceGetCurrentTextureStatus_Timeout)) {
        return AcquireStatus::Timeout;
    }
    if (code == static_cast<std::uint32_t>(WGPUSurfaceGetCurrentTextureStatus_Occluded)) {
        return AcquireStatus::Occluded;
    }
    return AcquireStatus::Error;
}

bool submitClearPass(WGPUDevice device, WGPUQueue queue, WGPUTextureView targetView) {
    WGPUCommandEncoderDescriptor ed = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
    CommandEncoder enc(wgpuDeviceCreateCommandEncoder(device, &ed));
    if (!enc) { return false; }
    WGPURenderPassColorAttachment ca = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    ca.view = targetView;
    ca.loadOp = WGPULoadOp_Clear;
    ca.storeOp = WGPUStoreOp_Store;
    ca.clearValue = {0.0, 0.0, 0.0, 1.0};
    WGPURenderPassDescriptor rpd = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    rpd.colorAttachmentCount = 1;
    rpd.colorAttachments = &ca;
    RenderPass pass(wgpuCommandEncoderBeginRenderPass(enc.get(), &rpd));
    wgpuRenderPassEncoderEnd(pass.get());
    WGPUCommandBufferDescriptor cbd = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
    CommandBuffer cmd(wgpuCommandEncoderFinish(enc.get(), &cbd));
    if (!cmd) { return false; }
    const WGPUCommandBuffer raw = cmd.get();
    wgpuQueueSubmit(queue, 1, &raw);
    return true;
}

// RT-R1: an occluded Wayland Fifo surface can block inside
// wgpuSurfaceGetCurrentTexture. BoundedCall runs that call on a helper thread
// so the render thread can time out. The helper holds its own surface
// reference, so the surface lives until a blocked call returns. A texture
// that arrives after the owner left is released.
using SurfaceAcquire = BoundedCall<WGPUSurfaceTexture>;

std::unique_ptr<SurfaceAcquire> makeBoundedAcquire(WGPUSurface surface) {
    wgpuSurfaceAddRef(surface);
    std::shared_ptr<std::remove_pointer_t<WGPUSurface>> reference(surface, wgpuSurfaceRelease);
    return std::make_unique<SurfaceAcquire>(
        [reference] {
            WGPUSurfaceTexture texture{nullptr, nullptr, WGPUSurfaceGetCurrentTextureStatus_Error};
            wgpuSurfaceGetCurrentTexture(reference.get(), &texture);
            return texture;
        },
        [](WGPUSurfaceTexture& texture) {
            if (texture.texture) { wgpuTextureRelease(texture.texture); }
            texture.texture = nullptr;
        });
}

} // namespace

void DeviceLostSignal::mark(std::string reason) {
    {
        const std::lock_guard lock(m_mutex);
        if (m_lost.load(std::memory_order_relaxed)) { return; }
        m_reason = reason.empty() ? std::string("GPU device lost") : std::move(reason);
    }
    m_lost.store(true, std::memory_order_release);
}

std::string DeviceLostSignal::reason() const {
    if (!lost()) { return {}; }
    const std::lock_guard lock(m_mutex);
    return m_reason;
}

std::function<std::string()> DeviceLostSignal::reasonSource(std::shared_ptr<const DeviceLostSignal> signal) {
    return [signal = std::move(signal)] { return signal->reason(); };
}

void DeviceLostSignal::attach(void* deviceDescriptor, DeviceLostSignal& signal) {
    auto& descriptor = *static_cast<WGPUDeviceDescriptor*>(deviceDescriptor);
    descriptor.deviceLostCallbackInfo.mode = WGPUCallbackMode_AllowSpontaneous;
    descriptor.deviceLostCallbackInfo.callback = [](WGPUDevice const*, WGPUDeviceLostReason reason, WGPUStringView message,
                                                    void* ud, void*) {
        // A callback cancelled at instance teardown is no loss.
        if (reason == WGPUDeviceLostReason_CallbackCancelled) { return; }
        std::string text = message.data && message.length != WGPU_STRLEN ? std::string(message.data, message.length)
                           : message.data                               ? std::string(message.data)
                                                                        : std::string();
        static_cast<DeviceLostSignal*>(ud)->mark(text.empty() ? "GPU device lost" : "GPU device lost: " + text);
    };
    descriptor.deviceLostCallbackInfo.userdata1 = &signal;
    descriptor.uncapturedErrorCallbackInfo.callback = [](WGPUDevice const*, WGPUErrorType, WGPUStringView, void* ud, void*) {
        static_cast<DeviceLostSignal*>(ud)->m_uncaptured.fetch_add(1, std::memory_order_relaxed);
    };
    descriptor.uncapturedErrorCallbackInfo.userdata1 = &signal;
}

struct WgpuSurfacePresenter::Storage {
    WGPUInstance instance = nullptr;
    WGPUAdapter adapter = nullptr;
    WGPUDevice device = nullptr;
    WGPUQueue queue = nullptr;
    SurfaceDescriptor descriptor;
    Surface surface;
    WGPUTextureFormat format = WGPUTextureFormat_BGRA8Unorm;
    WGPUPresentMode presentMode = WGPUPresentMode_Fifo;
    WGPUCompositeAlphaMode alphaMode = WGPUCompositeAlphaMode_Auto;
    WgpuFrameDrawCallback drawCallback;
    bool configured = false;

    // Render-thread current frame texture/view.
    Texture currentTexture;
    TextureView currentView;
    // Wayland only (RT-R1). A configure that arrives while a bounded acquire
    // still runs on the helper thread waits here: wgpuSurfaceConfigure must
    // not run beside wgpuSurfaceGetCurrentTexture on the same surface.
    std::unique_ptr<SurfaceAcquire> boundedAcquire;
    bool configurePending = false;
    std::uint32_t pendingWidth = 1;
    std::uint32_t pendingHeight = 1;

    // Thread-safe device-lost state: markDeviceLost, or the device owner's
    // record through sharedLost.
    std::atomic<bool> lost{false};
    mutable std::mutex lostMutex;
    std::string lostReason;
    std::function<std::string()> sharedLost;
};

WgpuSurfacePresenter::WgpuSurfacePresenter(Key, std::unique_ptr<Storage> storage)
    : m_storage(std::move(storage)) {}

WgpuSurfacePresenter::~WgpuSurfacePresenter() {
    unconfigure();
}

std::unique_ptr<WgpuSurfacePresenter> WgpuSurfacePresenter::open(const WgpuSharedDeviceContext& sharedDevice,
                                                                 const SurfaceDescriptor& surfaceDesc,
                                                                 WgpuFrameDrawCallback drawCallback,
                                                                 std::string* error) {
    const auto fail = [error](const std::string& msg) {
        if (error) { *error = msg; }
        return std::unique_ptr<WgpuSurfacePresenter>{};
    };
    if (!sharedDevice.valid()) {
        return fail("WgpuSharedDeviceContext must provide non-null instance, adapter, device, and queue");
    }
    std::string descError;
    if (!surfaceDesc.validate(&descError)) {
        return fail(descError);
    }

    auto st = std::make_unique<Storage>();
    st->instance = static_cast<WGPUInstance>(sharedDevice.instance);
    st->adapter = static_cast<WGPUAdapter>(sharedDevice.adapter);
    st->device = static_cast<WGPUDevice>(sharedDevice.device);
    st->queue = static_cast<WGPUQueue>(sharedDevice.queue);
    st->descriptor = surfaceDesc;
    st->drawCallback = std::move(drawCallback);
    st->sharedLost = sharedDevice.lostReason;

    std::string surfErr;
    st->surface = createSurfaceFromDescriptor(st->instance, surfaceDesc, &surfErr);
    if (!st->surface) {
        return fail(surfErr);
    }

    // Design 9.2: verify the device's adapter can present to this surface.
    WGPUSurfaceCapabilities caps = WGPU_SURFACE_CAPABILITIES_INIT;
    if (wgpuSurfaceGetCapabilities(st->surface.get(), st->adapter, &caps) != WGPUStatus_Success) {
        return fail("Adapter cannot present to the supplied surface (wgpuSurfaceGetCapabilities failed)");
    }
    const bool usable = caps.formatCount > 0 && caps.presentModeCount > 0 &&
                        (caps.usages & WGPUTextureUsage_RenderAttachment) != 0;
    bool hasFifo = false;
    bool hasMailbox = false;
    for (std::size_t i = 0; i < caps.presentModeCount; ++i) {
        if (caps.presentModes[i] == WGPUPresentMode_Fifo) { hasFifo = true; }
        if (caps.presentModes[i] == WGPUPresentMode_Mailbox) { hasMailbox = true; }
    }
    WGPUTextureFormat chosenFormat = usable ? caps.formats[0] : WGPUTextureFormat_Undefined;
    for (std::size_t i = 0; i < caps.formatCount; ++i) {
        if (caps.formats[i] == WGPUTextureFormat_BGRA8Unorm) {
            chosenFormat = WGPUTextureFormat_BGRA8Unorm;
            break;
        }
    }
    WGPUCompositeAlphaMode chosenAlpha = WGPUCompositeAlphaMode_Auto;
    for (std::size_t i = 0; i < caps.alphaModeCount; ++i) {
        if (caps.alphaModes[i] == WGPUCompositeAlphaMode_Opaque) {
            chosenAlpha = WGPUCompositeAlphaMode_Opaque;
            break;
        }
    }
    wgpuSurfaceCapabilitiesFreeMembers(caps);

    if (!usable) {
        return fail("Adapter reports no supported formats or RenderAttachment usage for this surface");
    }
    if (surfaceDesc.isFirstSurface && !hasFifo) {
        return fail("Adapter does not support Fifo present mode for the pacing surface");
    }
    st->format = chosenFormat;
    st->alphaMode = chosenAlpha;
    // Design 9.2 / F23: first surface paces with Fifo; secondary surfaces prefer Mailbox.
    st->presentMode = (!surfaceDesc.isFirstSurface && hasMailbox) ? WGPUPresentMode_Mailbox : WGPUPresentMode_Fifo;
    if (surfaceDesc.kind == SurfaceKind::WaylandSurface) {
        st->boundedAcquire = makeBoundedAcquire(st->surface.get());
    }
    return std::make_unique<WgpuSurfacePresenter>(Key{}, std::move(st));
}

bool WgpuSurfacePresenter::configure(std::uint32_t width, std::uint32_t height, std::string* error) {
    if (!m_storage->surface || deviceLost()) {
        if (error) { *error = deviceLost() ? deviceLostReason() : "Surface already detached"; }
        return false;
    }
    m_storage->currentView.reset();
    m_storage->currentTexture.reset();
    if (m_storage->boundedAcquire && !m_storage->boundedAcquire->waitIdle(std::chrono::milliseconds{0})) {
        // RT-R1: the helper is still inside wgpuSurfaceGetCurrentTexture. The
        // next acquire applies this configuration once it returns.
        m_storage->configurePending = true;
        m_storage->pendingWidth = width;
        m_storage->pendingHeight = height;
        m_storage->configured = true;
        return true;
    }
    applyConfiguration(width, height);
    return true;
}

void WgpuSurfacePresenter::applyConfiguration(std::uint32_t width, std::uint32_t height) {
    m_storage->configurePending = false;
    WGPUSurfaceConfiguration cfg = WGPU_SURFACE_CONFIGURATION_INIT;
    WGPUSurfaceConfigurationExtras extras{
        {nullptr, static_cast<WGPUSType>(WGPUSType_SurfaceConfigurationExtras)}, // NOLINT(clang-analyzer-optin.core.EnumCastOutOfRange): wgpu-native extension sType
        m_storage->descriptor.desiredMaxFrameLatency,
    };
    cfg.nextInChain = &extras.chain;
    cfg.device = m_storage->device;
    cfg.format = m_storage->format;
    cfg.usage = WGPUTextureUsage_RenderAttachment;
    cfg.width = std::max<std::uint32_t>(width, 1);
    cfg.height = std::max<std::uint32_t>(height, 1);
    cfg.alphaMode = m_storage->alphaMode;
    cfg.presentMode = m_storage->presentMode;
    wgpuSurfaceConfigure(m_storage->surface.get(), &cfg);
    m_storage->configured = true;
}

AcquireStatus WgpuSurfacePresenter::acquire(std::chrono::milliseconds timeout) {
    if (deviceLost()) { return AcquireStatus::DeviceLost; }
    if (!m_storage->surface || !m_storage->configured) { return AcquireStatus::Lost; }
    m_storage->currentView.reset();
    m_storage->currentTexture.reset();

    WGPUSurfaceTexture tex{nullptr, nullptr, WGPUSurfaceGetCurrentTextureStatus_Error};
    if (m_storage->boundedAcquire) {
        if (m_storage->configurePending) {
            // A texture the helper returned under the old configuration is discarded.
            if (!m_storage->boundedAcquire->waitIdle(timeout)) { return AcquireStatus::Timeout; }
            applyConfiguration(m_storage->pendingWidth, m_storage->pendingHeight);
        }
        if (!m_storage->boundedAcquire->tryRun(timeout, tex)) { return AcquireStatus::Timeout; }
    } else {
        wgpuSurfaceGetCurrentTexture(m_storage->surface.get(), &tex);
    }

    const AcquireStatus status = mapAcquireStatus(tex.status);
    if (status == AcquireStatus::Optimal || status == AcquireStatus::Suboptimal) {
        if (!tex.texture) { return AcquireStatus::Error; }
        m_storage->currentTexture.reset(tex.texture);
        m_storage->currentView.reset(wgpuTextureCreateView(m_storage->currentTexture.get(), nullptr));
        return m_storage->currentView ? status : AcquireStatus::Error;
    }
    if (tex.texture) { wgpuTextureRelease(tex.texture); }
    return status;
}

bool WgpuSurfacePresenter::renderAndSubmit(const RenderFrameContext& frame) {
    if (deviceLost() || !m_storage->currentView) { return false; }
    if (m_storage->drawCallback) {
        return m_storage->drawCallback(
            m_storage->device, m_storage->queue, m_storage->currentView.get(),
            static_cast<std::uint32_t>(m_storage->format), frame);
    }
    return submitClearPass(m_storage->device, m_storage->queue, m_storage->currentView.get());
}

void WgpuSurfacePresenter::present() {
    if (m_storage->surface && m_storage->configured && m_storage->currentTexture) {
        wgpuSurfacePresent(m_storage->surface.get());
    }
    m_storage->currentView.reset();
    m_storage->currentTexture.reset();
}

// A surface texture that was acquired must be presented before the next
// acquire. Clear it to black and present it, rather than show undefined
// contents or drop it unpresented.
void WgpuSurfacePresenter::abandonFrame() {
    if (deviceLost() || !m_storage->currentView) { return; }
    submitClearPass(m_storage->device, m_storage->queue, m_storage->currentView.get());
    present();
}

void WgpuSurfacePresenter::unconfigure() {
    if (!m_storage) { return; }
    m_storage->currentView.reset();
    m_storage->currentTexture.reset();
    bool helperIdle = true;
    if (m_storage->boundedAcquire) {
        // RT-R1: wait one acquire timeout for a running call, never longer.
        helperIdle = m_storage->boundedAcquire->waitIdle(m_storage->descriptor.acquireTimeout);
        m_storage->boundedAcquire.reset();
    }
    if (m_storage->surface && m_storage->configured && helperIdle) {
        wgpuSurfaceUnconfigure(m_storage->surface.get());
    }
    // A call that still blocks keeps its own surface reference. Its release
    // after the call returns destroys the surface and its swapchain.
    m_storage->configured = false;
    m_storage->configurePending = false;
}

void WgpuSurfacePresenter::poll() {
    if (!m_storage) { return; }
    wgpuDevicePoll(m_storage->device, false, nullptr);
    wgpuInstanceProcessEvents(m_storage->instance);
}

bool WgpuSurfacePresenter::deviceLost() const {
    if (!m_storage) { return false; }
    if (m_storage->lost.load(std::memory_order_acquire)) { return true; }
    return m_storage->sharedLost && !m_storage->sharedLost().empty();
}

std::string WgpuSurfacePresenter::deviceLostReason() const {
    if (!m_storage) { return {}; }
    if (m_storage->lost.load(std::memory_order_acquire)) {
        const std::lock_guard lock(m_storage->lostMutex);
        return m_storage->lostReason;
    }
    return m_storage->sharedLost ? m_storage->sharedLost() : std::string();
}

std::uint32_t WgpuSurfacePresenter::surfaceFormat() const noexcept {
    return static_cast<std::uint32_t>(m_storage->format);
}

std::uint32_t WgpuSurfacePresenter::presentMode() const noexcept {
    return static_cast<std::uint32_t>(m_storage->presentMode);
}

void WgpuSurfacePresenter::markDeviceLost(std::string reason) {
    {
        const std::lock_guard lock(m_storage->lostMutex);
        m_storage->lostReason = std::move(reason);
    }
    m_storage->lost.store(true, std::memory_order_release);
}

// ---- WgpuHeadlessBackend ----

struct WgpuHeadlessBackend::Storage {
    WGPUInstance instance = nullptr;
    WGPUDevice device = nullptr;
    WGPUQueue queue = nullptr;
    double pacedPeriodSeconds = 1.0 / 120.0;
    WgpuFrameDrawCallback drawCallback;
    Texture target;
    TextureView targetView;
    std::chrono::steady_clock::time_point nextFrameTime;
    bool hasNextTime = false;
    std::atomic<bool> lost{false};
    mutable std::mutex lostMutex;
    std::string lostReason;
    std::function<std::string()> sharedLost; // the device owner's record
};

WgpuHeadlessBackend::WgpuHeadlessBackend(Key, std::unique_ptr<Storage> storage)
    : m_storage(std::move(storage)) {}

WgpuHeadlessBackend::~WgpuHeadlessBackend() {
    unconfigure();
}

std::unique_ptr<WgpuHeadlessBackend> WgpuHeadlessBackend::open(const WgpuSharedDeviceContext& sharedDevice,
                                                               std::uint32_t width,
                                                               std::uint32_t height,
                                                               double pacedPeriodSeconds,
                                                               WgpuFrameDrawCallback drawCallback,
                                                               std::string* error) {
    if (!sharedDevice.valid()) {
        if (error) { *error = "WgpuSharedDeviceContext is invalid"; }
        return {};
    }
    if (width == 0 || height == 0 || width > 16384 || height > 16384) {
        if (error) { *error = "Invalid headless render target dimensions"; }
        return {};
    }
    auto st = std::make_unique<Storage>();
    st->instance = static_cast<WGPUInstance>(sharedDevice.instance);
    st->device = static_cast<WGPUDevice>(sharedDevice.device);
    st->queue = static_cast<WGPUQueue>(sharedDevice.queue);
    st->pacedPeriodSeconds = pacedPeriodSeconds > 0.0 ? pacedPeriodSeconds : 1.0 / 60.0;
    st->drawCallback = std::move(drawCallback);
    st->sharedLost = sharedDevice.lostReason;
    auto backend = std::make_unique<WgpuHeadlessBackend>(Key{}, std::move(st));
    if (!backend->configure(width, height, error)) { return {}; }
    return backend;
}

bool WgpuHeadlessBackend::configure(std::uint32_t width, std::uint32_t height, std::string* error) {
    if (deviceLost()) {
        if (error) { *error = deviceLostReason(); }
        return false;
    }
    m_storage->targetView.reset();
    m_storage->target.reset();
    WGPUTextureDescriptor td = WGPU_TEXTURE_DESCRIPTOR_INIT;
    td.size = {std::max<std::uint32_t>(width, 1), std::max<std::uint32_t>(height, 1), 1};
    td.format = WGPUTextureFormat_RGBA8Unorm;
    td.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc | WGPUTextureUsage_TextureBinding;
    m_storage->target.reset(wgpuDeviceCreateTexture(m_storage->device, &td));
    if (!m_storage->target) {
        if (error) { *error = "Failed to create headless render target texture"; }
        return false;
    }
    m_storage->targetView.reset(wgpuTextureCreateView(m_storage->target.get(), nullptr));
    if (!m_storage->targetView) {
        if (error) { *error = "Failed to create headless render target view"; }
        return false;
    }
    m_storage->hasNextTime = false;
    return true;
}

AcquireStatus WgpuHeadlessBackend::acquire(std::chrono::milliseconds) {
    if (deviceLost()) { return AcquireStatus::DeviceLost; }
    if (!m_storage->targetView) { return AcquireStatus::Lost; }
    const auto now = std::chrono::steady_clock::now();
    const auto period = std::chrono::duration_cast<std::chrono::steady_clock::duration>(
        std::chrono::duration<double>(m_storage->pacedPeriodSeconds));
    if (!m_storage->hasNextTime) {
        m_storage->nextFrameTime = now + period;
        m_storage->hasNextTime = true;
        return AcquireStatus::Optimal;
    }
    if (now < m_storage->nextFrameTime) {
        std::this_thread::sleep_until(m_storage->nextFrameTime);
    }
    m_storage->nextFrameTime = std::max(m_storage->nextFrameTime + period, std::chrono::steady_clock::now());
    return AcquireStatus::Optimal;
}

bool WgpuHeadlessBackend::renderAndSubmit(const RenderFrameContext& frame) {
    if (deviceLost() || !m_storage->targetView) { return false; }
    if (m_storage->drawCallback) {
        return m_storage->drawCallback(
            m_storage->device, m_storage->queue, m_storage->targetView.get(),
            static_cast<std::uint32_t>(WGPUTextureFormat_RGBA8Unorm), frame);
    }
    return submitClearPass(m_storage->device, m_storage->queue, m_storage->targetView.get());
}

void WgpuHeadlessBackend::present() {}

void WgpuHeadlessBackend::unconfigure() {
    if (!m_storage) { return; }
    m_storage->targetView.reset();
    m_storage->target.reset();
}

void WgpuHeadlessBackend::poll() {
    if (!m_storage) { return; }
    wgpuDevicePoll(m_storage->device, false, nullptr);
    wgpuInstanceProcessEvents(m_storage->instance);
}

bool WgpuHeadlessBackend::deviceLost() const {
    if (!m_storage) { return false; }
    if (m_storage->lost.load(std::memory_order_acquire)) { return true; }
    return m_storage->sharedLost && !m_storage->sharedLost().empty();
}

std::string WgpuHeadlessBackend::deviceLostReason() const {
    if (!m_storage) { return {}; }
    if (m_storage->lost.load(std::memory_order_acquire)) {
        const std::lock_guard lock(m_storage->lostMutex);
        return m_storage->lostReason;
    }
    return m_storage->sharedLost ? m_storage->sharedLost() : std::string();
}

void WgpuHeadlessBackend::markDeviceLost(std::string reason) {
    {
        const std::lock_guard lock(m_storage->lostMutex);
        m_storage->lostReason = std::move(reason);
    }
    m_storage->lost.store(true, std::memory_order_release);
}

} // namespace nt::realtime
