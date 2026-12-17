# NodeTool.ProviderSettings: the provider and API key dialog. Hosts feed it a
# ProviderSettingsSource. It depends on the UI primitives and on the
# nodetool_settings and nodetool_secrets facades.
cmake_minimum_required(VERSION 3.28)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    project(NodeToolProviderSettings LANGUAGES C CXX)
    set(CMAKE_CXX_STANDARD 20)
    set(CMAKE_CXX_STANDARD_REQUIRED ON)
    include(CTest)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg)
    qt_standard_project_setup(REQUIRES 6.12)
endif()

if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()
set(_provider_settings_saved_build_testing "${BUILD_TESTING}")
set(BUILD_TESTING OFF)
if(NOT TARGET nodetool_settings)
    add_subdirectory(../settings ${CMAKE_CURRENT_BINARY_DIR}/settings EXCLUDE_FROM_ALL)
endif()
if(NOT TARGET nodetool_secrets)
    add_subdirectory(../secrets ${CMAKE_CURRENT_BINARY_DIR}/secrets EXCLUDE_FROM_ALL)
endif()
set(BUILD_TESTING "${_provider_settings_saved_build_testing}")

set_source_files_properties(qml/ProviderSettingsDialog.qml PROPERTIES QT_RESOURCE_ALIAS ProviderSettingsDialog.qml)

qt_add_library(nodetool_provider_settings STATIC)
qt_add_qml_module(nodetool_provider_settings
    URI NodeTool.ProviderSettings
    CLASS_NAME NodeTool_ProviderSettingsPlugin
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/ProviderSettings
    QML_FILES
        qml/ProviderSettingsDialog.qml
    SOURCES
        src/ProviderSettingsSource.h
        src/ProviderSettingsSource.cpp
        src/ProviderSettings.h
        src/ProviderSettings.cpp)
target_include_directories(nodetool_provider_settings PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(nodetool_provider_settings PUBLIC nodetool_ui_primitives nodetool_settings nodetool_secrets
    Qt6::Core Qt6::Gui Qt6::Qml Qt6::Quick)

function(nodetool_use_provider_settings target)
    nodetool_use_ui_primitives(${target})
    get_target_property(already_added ${target} NODETOOL_PROVIDER_SETTINGS_PLUGIN_IMPORTED)
    if(already_added)
        return()
    endif()
    set(import_file "${CMAKE_CURRENT_BINARY_DIR}/${target}_provider_settings_plugin_import.cpp")
    file(WRITE "${import_file}" "#include <QtQml/qqmlextensionplugin.h>\nQ_IMPORT_QML_PLUGIN(NodeTool_ProviderSettingsPlugin)\n")
    target_sources(${target} PRIVATE "${import_file}")
    target_link_libraries(${target} PRIVATE nodetool_provider_settings nodetool_provider_settingsplugin)
    set_property(TARGET ${target} PROPERTY NODETOOL_PROVIDER_SETTINGS_PLUGIN_IMPORTED TRUE)
endfunction()

if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR AND BUILD_TESTING)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Test)

    qt_add_executable(tst_provider_settings tests/tst_provider_settings.cpp tests/FakeProviderSettingsSource.h)
    target_link_libraries(tst_provider_settings PRIVATE nodetool_provider_settings Qt6::Test)
    add_test(NAME tst_provider_settings COMMAND tst_provider_settings)

    qt_add_executable(tst_provider_settings_dialog tests/tst_provider_settings_dialog.cpp tests/FakeProviderSettingsSource.h)
    target_link_libraries(tst_provider_settings_dialog PRIVATE Qt6::Test Qt6::Quick Qt6::QuickControls2)
    nodetool_use_provider_settings(tst_provider_settings_dialog)
    add_test(NAME tst_provider_settings_dialog COMMAND tst_provider_settings_dialog)

    set_target_properties(tst_provider_settings tst_provider_settings_dialog PROPERTIES WIN32_EXECUTABLE FALSE MACOSX_BUNDLE FALSE)
    set_tests_properties(tst_provider_settings tst_provider_settings_dialog PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()
