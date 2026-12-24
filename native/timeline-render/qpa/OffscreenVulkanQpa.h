#pragma once

#include <QtGui/qpa/qplatformintegrationplugin.h>

// Thread affinity: Qt GUI main thread only (QPA plugin factory instantiated by QGuiApplication).
class OffscreenVulkanIntegrationPlugin final : public QPlatformIntegrationPlugin
{
    Q_OBJECT
    Q_PLUGIN_METADATA(IID QPlatformIntegrationFactoryInterface_iid FILE "offscreen-vulkan.json")

public:
    QPlatformIntegration* create(const QString& system, const QStringList& paramList, int& argc, char** argv) override;
};
