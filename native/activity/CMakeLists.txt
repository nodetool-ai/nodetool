# NodeTool.Activity: the background activity panel that the timeline hosts in
# a dock, and the generations and job queue models the node editor shows.
# Hosts feed it ActivitySource objects. It depends on the UI primitives, and
# on nodetool_rows for the server record rows. nodetool_activity_host adds
# the account jobs cache over Rows when the host defines nodetool_qt_bridge.
cmake_minimum_required(VERSION 3.28)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    project(NodeToolActivity LANGUAGES C CXX)
    set(CMAKE_CXX_STANDARD 20)
    set(CMAKE_CXX_STANDARD_REQUIRED ON)
    include(CTest)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg)
    qt_standard_project_setup(REQUIRES 6.12)
endif()

if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()
# Only the Qt-free core of nodetool_rows: its typed record decoders.
if(NOT TARGET nodetool_rows)
    set(_activity_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    set(NODETOOL_ROWS_BUILD_LOCAL OFF CACHE BOOL "" FORCE)
    set(NODETOOL_ROWS_BUILD_SERVER OFF CACHE BOOL "" FORCE)
    add_subdirectory(../rows ${CMAKE_CURRENT_BINARY_DIR}/rows EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_activity_saved_build_testing}")
endif()

foreach(name ActivityPanel ActivityRow)
    set_source_files_properties(qml/${name}.qml PROPERTIES QT_RESOURCE_ALIAS ${name}.qml)
endforeach()

qt_add_library(nodetool_activity STATIC)
qt_add_qml_module(nodetool_activity
    URI NodeTool.Activity
    CLASS_NAME NodeTool_ActivityPlugin
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/Activity
    QML_FILES
        qml/ActivityPanel.qml
        qml/ActivityRow.qml
    SOURCES
        src/ActivitySource.h
        src/ActivitySource.cpp
        src/ActivityModel.h
        src/ActivityModel.cpp
        src/ActivityRows.h
        src/ActivityRows.cpp
        src/GenerationActivity.h
        src/GenerationActivity.cpp
        src/GenerationRowsModel.h
        src/GenerationRowsModel.cpp
        src/JobQueue.h
        src/JobQueue.cpp)
target_include_directories(nodetool_activity PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(nodetool_activity PUBLIC nodetool_ui_primitives nodetool_rows Qt6::Core Qt6::Gui Qt6::Qml Qt6::Quick)

# The account's recent jobs over the hosts' Rows, shared by every tab with the
# same credentials. Only for hosts that bring nodetool_qt_bridge.
if(TARGET nodetool_qt_bridge AND NOT TARGET nodetool_activity_host)
    add_library(nodetool_activity_host STATIC src/AccountJobs.h src/AccountJobs.cpp)
    set_target_properties(nodetool_activity_host PROPERTIES AUTOMOC ON)
    target_include_directories(nodetool_activity_host PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
    target_link_libraries(nodetool_activity_host PUBLIC nodetool_rows nodetool_qt_bridge nodetool_core Qt6::Core)
endif()

function(nodetool_use_activity target)
    nodetool_use_ui_primitives(${target})
    get_target_property(already_added ${target} NODETOOL_ACTIVITY_PLUGIN_IMPORTED)
    if(already_added)
        return()
    endif()
    set(import_file "${CMAKE_CURRENT_BINARY_DIR}/${target}_activity_plugin_import.cpp")
    file(WRITE "${import_file}" "#include <QtQml/qqmlextensionplugin.h>\nQ_IMPORT_QML_PLUGIN(NodeTool_ActivityPlugin)\n")
    target_sources(${target} PRIVATE "${import_file}")
    target_link_libraries(${target} PRIVATE nodetool_activity nodetool_activityplugin)
    set_property(TARGET ${target} PROPERTY NODETOOL_ACTIVITY_PLUGIN_IMPORTED TRUE)
endfunction()

if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR AND BUILD_TESTING)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Test)

    qt_add_executable(tst_activity_model tests/tst_activity_model.cpp tests/FakeActivitySource.h)
    target_link_libraries(tst_activity_model PRIVATE nodetool_activity Qt6::Test)
    add_test(NAME tst_activity_model COMMAND tst_activity_model)

    qt_add_executable(tst_activity_panel tests/tst_activity_panel.cpp tests/FakeActivitySource.h)
    target_link_libraries(tst_activity_panel PRIVATE Qt6::Test Qt6::Quick Qt6::QuickControls2)
    nodetool_use_activity(tst_activity_panel)
    add_test(NAME tst_activity_panel COMMAND tst_activity_panel)

    set_target_properties(tst_activity_model tst_activity_panel PROPERTIES WIN32_EXECUTABLE FALSE MACOSX_BUNDLE FALSE)
    set_tests_properties(tst_activity_model tst_activity_panel PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()
