cmake_minimum_required(VERSION 3.28)

project(NodeToolTimelineRender VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_SCAN_FOR_MODULES OFF)

if(MSVC)
    set(NT_RENDER_WARNINGS /W4 /permissive-)
else()
    set(NT_RENDER_WARNINGS -Wall -Wextra)
endif()

# GuiPrivate carries the semi-public QRhi API (<rhi/qrhi.h>), which is pinned
# to a single Qt minor series. Zero QtQuick, QtQml, QtWidgets, QtWebSockets,
# QtMultimedia, or JUCE targets are searched or linked here.
set(QT_NO_PRIVATE_MODULE_WARNING ON)
find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui GuiPrivate ShaderTools)
if(Qt6_VERSION VERSION_GREATER_EQUAL 6.13)
    message(FATAL_ERROR "nodetool-timeline-render is pinned to Qt 6.12 (private QRhi API). Found ${Qt6_VERSION}.")
endif()
qt_standard_project_setup(REQUIRES 6.12)

find_package(PkgConfig REQUIRED)
pkg_check_modules(FFMPEG REQUIRED IMPORTED_TARGET
    libavformat
    libavcodec
    libavutil
    libswscale
    libswresample
)

qt_add_executable(nodetool-timeline-render
    src/main.cpp
)
set_target_properties(nodetool-timeline-render PROPERTIES
    MACOSX_BUNDLE FALSE
    WIN32_EXECUTABLE FALSE
)
target_compile_options(nodetool-timeline-render PRIVATE ${NT_RENDER_WARNINGS})
target_link_libraries(nodetool-timeline-render PRIVATE
    Qt6::Core
    Qt6::Gui
    Qt6::GuiPrivate
    PkgConfig::FFMPEG
)

qt_add_shaders(nodetool-timeline-render nodetool_timeline_render_probe_shaders
    PREFIX "/probe"
    BASE shaders
    GLSL "330,440"
    FILES
        shaders/alpha_gradient.vert
        shaders/alpha_gradient.frag
)

# Displayless Linux Vulkan QPA plugin (derived from Qt 6.12's offscreen QPA via
# QPlatformIntegrationFactory delegation + QBasicPlatformVulkanInstance).
# Built on Linux when Vulkan headers are available so CI can validate headless
# Vulkan/lavapipe rendering without X11, Wayland, or Xvfb.
option(NT_BUILD_LINUX_VULKAN_QPA "Build the Linux displayless offscreen-vulkan Qt platform plugin" ON)
if(CMAKE_SYSTEM_NAME STREQUAL "Linux" AND NT_BUILD_LINUX_VULKAN_QPA)
    find_package(Vulkan QUIET)
    if(Vulkan_FOUND)
        qt_add_plugin(qoffscreenvulkan SHARED
            CLASS_NAME OffscreenVulkanIntegrationPlugin
            PLUGIN_TYPE platforms
            qpa/OffscreenVulkanQpa.h
            qpa/OffscreenVulkanQpa.cpp
        )
        set_target_properties(qoffscreenvulkan PROPERTIES
            AUTOMOC ON
            LIBRARY_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/plugins/platforms"
        )
        target_compile_options(qoffscreenvulkan PRIVATE ${NT_RENDER_WARNINGS})
        target_link_libraries(qoffscreenvulkan PRIVATE
            Qt6::Core
            Qt6::Gui
            Qt6::GuiPrivate
            Vulkan::Headers
        )
    else()
        message(STATUS "nodetool-timeline-render: Vulkan headers not found; skipping qoffscreenvulkan QPA plugin")
    endif()
endif()
