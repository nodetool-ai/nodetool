#include "nodetool/realtime/wgpu_surface_presenter.h"

#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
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

// Helper for bounded Wayland acquire (RT-R1): an occluded Wayland Fifo surface
// can block inside wgpuSurfaceGetCurrentTexture. A dedicated helper thread runs
// the blocking call so the render thread can time out cleanly and release any
// late texture when the helper returns.
struct WaylandAcquireHelper {
    std::mutex mutex;
    std::condition_variable cv;
    bool requested = false;
    bool ready = false;
    bool stop = false;
    WGPUSurface surface = nullptr;
    WGPUSurfaceTexture result{nullptr, nullptr, WGPUSurfaceGetCurrentTextureStatus_Error};
    std::thread worker;

    WaylandAcquireHelper() {
        worker = std::thread([this] {
            for (;;) {
                WGPUSurface target = nullptr;
                {
                    std::unique_lock lock(mutex);
                    cv.wait(lock, [this] { return stop || requested; });
                    if (stop) { return; }
                    target = surface;
                }
                WGPUSurfaceTexture tex{nullptr, nullptr, WGPUSurfaceGetCurrentTextureStatus_Error};
                wgpuSurfaceGetCurrentTexture(target, &tex);
                {
                    const std::lock_guard lock(mutex);
                    if (stop) {
                        if (tex.texture) { wgpuTextureRelease(tex.texture); }
                        return;
                    }
                    result = tex;
                    ready = true;
                    requested = false;
                }
                cv.notify_one();
            }
        });
    }

    ~WaylandAcquireHelper() {
        {
            const std::lock_guard lock(mutex);
            stop = true;
        }
        cv.notify_all();
        if (worker.joinable()) { worker.join(); }
        if (result.texture) {
            wgpuTextureRelease(result.texture);
            result.texture = nullptr;
        }
    }

    WaylandAcquireHelper(const WaylandAcquireHelper&) = delete;
    WaylandAcquireHelper& operator=(const WaylandAcquireHelper&) = delete;

    bool tryAcquire(WGPUSurface target, std::chrono::milliseconds timeout, WGPUSurfaceTexture& out) {
        std::unique_lock lock(mutex);
        // If a previous timed-out call finished in the meantime, drop its stale texture first.
        if (ready) {
            if (result.texture) {
                wgpuTextureRelease(result.texture);
                result.texture = nullptr;
            }
            ready = false;
        }
        if (!requested) {
            surface = target;
            requested = true;
            cv.notify_one();
        }
        if (!cv.wait_for(lock, timeout, [this] { return ready || stop; })) {
            return false;
        }
        if (!ready) { return false; }
        out = result;
        result = {nullptr, nullptr, WGPUSurfaceGetCurrentTextureStatus_Error};
        ready = false;
        return true;
    }
};

} // namespace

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
    std::unique_ptr<WaylandAcquireHelper> waylandHelper;

    // Thread-safe device-lost state.
    std::atomic<bool> lost{false};
    mutable std::mutex lostMutex;
    std::string lostReason;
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
        st->waylandHelper = std::make_unique<WaylandAcquireHelper>();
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
    return true;
}

AcquireStatus WgpuSurfacePresenter::acquire(std::chrono::milliseconds timeout) {
    if (deviceLost()) { return AcquireStatus::DeviceLost; }
    if (!m_storage->surface || !m_storage->configured) { return AcquireStatus::Lost; }
    m_storage->currentView.reset();
    m_storage->currentTexture.reset();

    WGPUSurfaceTexture tex{nullptr, nullptr, WGPUSurfaceGetCurrentTextureStatus_Error};
    if (m_storage->waylandHelper) {
        if (!m_storage->waylandHelper->tryAcquire(m_storage->surface.get(), timeout, tex)) {
            return AcquireStatus::Timeout;
        }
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

void WgpuSurfacePresenter::unconfigure() {
    if (!m_storage) { return; }
    m_storage->currentView.reset();
    m_storage->currentTexture.reset();
    m_storage->waylandHelper.reset();
    if (m_storage->surface && m_storage->configured) {
        wgpuSurfaceUnconfigure(m_storage->surface.get());
        m_storage->configured = false;
    }
}

void WgpuSurfacePresenter::poll() {
    if (!m_storage) { return; }
    wgpuDevicePoll(m_storage->device, false, nullptr);
    wgpuInstanceProcessEvents(m_storage->instance);
}

bool WgpuSurfacePresenter::deviceLost() const {
    return m_storage && m_storage->lost.load(std::memory_order_acquire);
}

std::string WgpuSurfacePresenter::deviceLostReason() const {
    if (!m_storage) { return {}; }
    const std::lock_guard lock(m_storage->lostMutex);
    return m_storage->lostReason;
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
    return m_storage && m_storage->lost.load(std::memory_order_acquire);
}

std::string WgpuHeadlessBackend::deviceLostReason() const {
    if (!m_storage) { return {}; }
    const std::lock_guard lock(m_storage->lostMutex);
    return m_storage->lostReason;
}

void WgpuHeadlessBackend::markDeviceLost(std::string reason) {
    {
        const std::lock_guard lock(m_storage->lostMutex);
        m_storage->lostReason = std::move(reason);
    }
    m_storage->lost.store(true, std::memory_order_release);
}

} // namespace nt::realtime
