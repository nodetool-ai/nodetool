cmake_minimum_required(VERSION 3.22)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    project(NodeToolDock LANGUAGES CXX)
    set(CMAKE_CXX_STANDARD 20)
    set(CMAKE_CXX_STANDARD_REQUIRED ON)
    include(CTest)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg)
    qt_standard_project_setup(REQUIRES 6.12)
endif()

if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()

foreach(name DockCanvas DockRegionView DockGroup DockTabStrip DockPanelHeader DockResizeHandle DockLayoutMenu StablePanelHost)
    set_source_files_properties(qml/${name}.qml PROPERTIES QT_RESOURCE_ALIAS ${name}.qml)
endforeach()

qt_add_library(nodetool_dock STATIC)
qt_add_qml_module(nodetool_dock
    URI NodeTool.Dock
    CLASS_NAME NodeTool_DockPlugin
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/Dock
    QML_FILES
        qml/DockCanvas.qml
        qml/DockRegionView.qml
        qml/DockGroup.qml
        qml/DockTabStrip.qml
        qml/DockPanelHeader.qml
        qml/DockResizeHandle.qml
        qml/DockLayoutMenu.qml
        qml/StablePanelHost.qml
    SOURCES
        src/DockLayoutModel.h
        src/DockLayoutModel.cpp
        src/DockLayoutStore.h
        src/DockLayoutStore.cpp
        src/DockSlotRegistry.h
        src/DockSlotRegistry.cpp
        src/DockPolishTick.h)

target_include_directories(nodetool_dock PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(nodetool_dock PUBLIC nodetool_ui_primitives Qt6::Core Qt6::Gui Qt6::Qml Qt6::Quick)

# Oracle helper for the dock-conformance scripts of each host's dock policy.
add_library(nodetool_dock_conformance STATIC tests/DockConformance.h tests/DockConformance.cpp)
target_include_directories(nodetool_dock_conformance PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/tests)
target_link_libraries(nodetool_dock_conformance PUBLIC nodetool_dock Qt6::Core)

function(nodetool_use_dock target)
    nodetool_use_ui_primitives(${target})
    get_target_property(already_added ${target} NODETOOL_DOCK_PLUGIN_IMPORTED)
    if(already_added)
        return()
    endif()
    set(import_file "${CMAKE_CURRENT_BINARY_DIR}/${target}_dock_plugin_import.cpp")
    file(WRITE "${import_file}" "#include <QtQml/qqmlextensionplugin.h>\nQ_IMPORT_QML_PLUGIN(NodeTool_DockPlugin)\n")
    target_sources(${target} PRIVATE "${import_file}")
    target_link_libraries(${target} PRIVATE nodetool_dock nodetool_dockplugin)
    set_property(TARGET ${target} PROPERTY NODETOOL_DOCK_PLUGIN_IMPORTED TRUE)
endfunction()

if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR AND BUILD_TESTING)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Test)

    qt_add_executable(tst_dock_model tests/tst_dock_model.cpp)
    target_link_libraries(tst_dock_model PRIVATE nodetool_dock nodetool_dock_conformance Qt6::Test)
    add_test(NAME tst_dock_model COMMAND tst_dock_model)

    find_program(NODE_EXECUTABLE node REQUIRED)
    add_test(
        NAME dock_conformance_game
        COMMAND ${NODE_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/dock-conformance-game.mjs $<TARGET_FILE:tst_dock_model>)

    qt_add_executable(tst_dock_ui tests/tst_dock_ui.cpp)
    target_link_libraries(tst_dock_ui PRIVATE Qt6::Test Qt6::Quick)
    nodetool_use_dock(tst_dock_ui)
    add_test(NAME tst_dock_ui COMMAND tst_dock_ui)

    set_target_properties(tst_dock_model tst_dock_ui PROPERTIES WIN32_EXECUTABLE FALSE)
    set_tests_properties(tst_dock_ui PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()
