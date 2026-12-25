#include "OffscreenVulkanQpa.h"

#include <QtCore/QByteArrayList>
#include <QtCore/QString>
#include <QtCore/QStringList>
#include <QtCore/QtLogging>
#include <QtGui/private/qbasicvulkanplatforminstance_p.h>
#include <QtGui/qpa/qplatformintegration.h>
#include <QtGui/qpa/qplatformintegrationfactory_p.h>

#include <memory>

namespace {

// Thread affinity: Qt GUI / render thread owning the QVulkanInstance.
// Minimal Vulkan platform instance for displayless Linux rendering (Mesa lavapipe
// or headless GPU ICD). Uses Qt 6.12's QBasicPlatformVulkanInstance to dlopen
// libvulkan.so.1 (honoring VK_ICD_FILENAMES / VK_DRIVER_FILES) and enables
// VK_KHR_surface without any X11 or Wayland surface extensions because
// QRhiVulkan requests VK_KHR_swapchain on the logical device.
class OffscreenVulkanPlatformInstance final : public QBasicPlatformVulkanInstance
{
public:
    explicit OffscreenVulkanPlatformInstance(QVulkanInstance* instance)
        : m_instance(instance)
    {
        // QBasicPlatformVulkanInstance::loadVulkanLibrary() returns void and
        // resolves m_vkGetInstanceProcAddr on success; verify that resolution
        // succeeded before allowing instance creation.
        loadVulkanLibrary(QStringLiteral("vulkan"), 1);
        m_libraryLoaded = (m_vkGetInstanceProcAddr != nullptr);
        if (!m_libraryLoaded) {
            qWarning("OffscreenVulkanPlatformInstance: failed to load Vulkan library (libvulkan.so.1)");
        }
    }

    void createOrAdoptInstance() override
    {
        if (!m_libraryLoaded || m_instance == nullptr) {
            return;
        }
        // Request VK_KHR_surface when advertised by the loader/ICD (no WSI
        // platform surface extensions such as VK_KHR_xcb_surface or
        // VK_KHR_wayland_surface). QBasicPlatformVulkanInstance filters extraExts
        // against vkEnumerateInstanceExtensionProperties.
        initInstance(m_instance, {QByteArrayLiteral("VK_KHR_surface")});
    }

    VkResult errorCode() const override
    {
        if (!m_libraryLoaded) {
            return VK_ERROR_INITIALIZATION_FAILED;
        }
        return QBasicPlatformVulkanInstance::errorCode();
    }

    bool supportsPresent(VkPhysicalDevice /*physicalDevice*/,
                         uint32_t /*queueFamilyIndex*/,
                         QWindow* /*window*/) override
    {
        return false;
    }

private:
    QVulkanInstance* m_instance = nullptr;
    bool m_libraryLoaded = false;
};

// Thread affinity: Qt GUI main thread only.
// Wraps Qt 6.12's stock `offscreen` QPA so fonts (QFreeTypeFontDatabase /
// QGenericUnixFontDatabase), offscreen screen geometry, backing stores, and
// Unix event dispatching stay identical to `qoffscreen`, overriding only
// createPlatformVulkanInstance() and RhiBasedRendering capability.
class OffscreenVulkanIntegration final : public QPlatformIntegration
{
public:
    explicit OffscreenVulkanIntegration(std::unique_ptr<QPlatformIntegration> delegate)
        : m_delegate(std::move(delegate))
    {
    }

    bool hasCapability(Capability cap) const override
    {
        if (cap == RhiBasedRendering) {
            return true;
        }
        return m_delegate->hasCapability(cap);
    }

    QPlatformPixmap* createPlatformPixmap(QPlatformPixmap::PixelType type) const override
    {
        return m_delegate->createPlatformPixmap(type);
    }

    QPlatformWindow* createPlatformWindow(QWindow* window) const override
    {
        return m_delegate->createPlatformWindow(window);
    }

    QPlatformBackingStore* createPlatformBackingStore(QWindow* window) const override
    {
        return m_delegate->createPlatformBackingStore(window);
    }

    QAbstractEventDispatcher* createEventDispatcher() const override
    {
        return m_delegate->createEventDispatcher();
    }

    void initialize() override
    {
        m_delegate->initialize();
    }

    void destroy() override
    {
        m_delegate->destroy();
    }

    QPlatformFontDatabase* fontDatabase() const override
    {
        return m_delegate->fontDatabase();
    }

    QPlatformInputContext* inputContext() const override
    {
        return m_delegate->inputContext();
    }

    QPlatformNativeInterface* nativeInterface() const override
    {
        return m_delegate->nativeInterface();
    }

    QPlatformServices* services() const override
    {
        return m_delegate->services();
    }

    QVariant styleHint(StyleHint hint) const override
    {
        return m_delegate->styleHint(hint);
    }

    Qt::WindowState defaultWindowState(Qt::WindowFlags flags) const override
    {
        return m_delegate->defaultWindowState(flags);
    }

    QStringList themeNames() const override
    {
        return m_delegate->themeNames();
    }

    QPlatformTheme* createPlatformTheme(const QString& name) const override
    {
        return m_delegate->createPlatformTheme(name);
    }

    QPlatformOffscreenSurface* createPlatformOffscreenSurface(QOffscreenSurface* surface) const override
    {
        return m_delegate->createPlatformOffscreenSurface(surface);
    }

    void sync() override
    {
        m_delegate->sync();
    }

#if QT_CONFIG(vulkan)
    QPlatformVulkanInstance* createPlatformVulkanInstance(QVulkanInstance* instance) const override
    {
        // Ownership transfers to QVulkanInstance per Qt QPA contract.
        return std::make_unique<OffscreenVulkanPlatformInstance>(instance).release();
    }
#endif

private:
    std::unique_ptr<QPlatformIntegration> m_delegate;
};

}  // namespace

QPlatformIntegration* OffscreenVulkanIntegrationPlugin::create(const QString& system,
                                                               const QStringList& paramList,
                                                               int& argc,
                                                               char** argv)
{
    if (system.compare(QLatin1String("offscreenvulkan"), Qt::CaseInsensitive) != 0) {
        return nullptr;
    }
    std::unique_ptr<QPlatformIntegration> delegate(
        QPlatformIntegrationFactory::create(QStringLiteral("offscreen"), paramList, argc, argv));
    if (!delegate) {
        return nullptr;
    }
    // Ownership transfers to QGuiApplicationPrivate per Qt QPA plugin contract.
    return std::make_unique<OffscreenVulkanIntegration>(std::move(delegate)).release();
}
