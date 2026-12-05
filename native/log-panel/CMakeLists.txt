cmake_minimum_required(VERSION 3.22)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    project(NodeToolLogPanel LANGUAGES CXX)
    set(CMAKE_CXX_STANDARD 20)
    set(CMAKE_CXX_STANDARD_REQUIRED ON)
    include(CTest)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg)
    qt_standard_project_setup(REQUIRES 6.12)
endif()

if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()

set_source_files_properties(qml/LogPanel.qml PROPERTIES QT_RESOURCE_ALIAS LogPanel.qml)

qt_add_library(nodetool_log_panel STATIC)
qt_add_qml_module(nodetool_log_panel
    URI NodeTool.LogPanel
    CLASS_NAME NodeTool_LogPanelPlugin
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/LogPanel
    QML_FILES qml/LogPanel.qml
    SOURCES src/LogModel.h src/LogModel.cpp)
target_include_directories(nodetool_log_panel PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(nodetool_log_panel PUBLIC nodetool_ui_primitives Qt6::Core Qt6::Qml Qt6::Quick)

function(nodetool_use_log_panel target)
    nodetool_use_ui_primitives(${target})
    get_target_property(already_added ${target} NODETOOL_LOG_PANEL_PLUGIN_IMPORTED)
    if(already_added)
        return()
    endif()
    set(import_file "${CMAKE_CURRENT_BINARY_DIR}/${target}_log_panel_plugin_import.cpp")
    file(WRITE "${import_file}" "#include <QtQml/qqmlextensionplugin.h>\nQ_IMPORT_QML_PLUGIN(NodeTool_LogPanelPlugin)\n")
    target_sources(${target} PRIVATE "${import_file}")
    target_link_libraries(${target} PRIVATE nodetool_log_panel nodetool_log_panelplugin)
    set_property(TARGET ${target} PROPERTY NODETOOL_LOG_PANEL_PLUGIN_IMPORTED TRUE)
endfunction()

if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR AND BUILD_TESTING)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Test QuickTest)

    qt_add_executable(tst_log_model tests/tst_log_model.cpp)
    target_link_libraries(tst_log_model PRIVATE nodetool_log_panel Qt6::Test)
    add_test(NAME tst_log_model COMMAND tst_log_model)

    qt_add_executable(tst_log_panel_qml tests/tst_log_panel_qml.cpp)
    target_link_libraries(tst_log_panel_qml PRIVATE Qt6::QuickTest Qt6::Test Qt6::Quick)
    nodetool_use_log_panel(tst_log_panel_qml)
    add_test(NAME tst_log_panel_qml
        COMMAND tst_log_panel_qml -input ${CMAKE_CURRENT_SOURCE_DIR}/tests/qml)

    set_target_properties(tst_log_model tst_log_panel_qml PROPERTIES WIN32_EXECUTABLE FALSE)
    set_tests_properties(tst_log_model tst_log_panel_qml PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()
