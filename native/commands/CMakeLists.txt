cmake_minimum_required(VERSION 3.22)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    project(NodeToolCommands LANGUAGES CXX)
    set(CMAKE_CXX_STANDARD 20)
    set(CMAKE_CXX_STANDARD_REQUIRED ON)
    include(CTest)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg)
    qt_standard_project_setup(REQUIRES 6.12)
endif()

if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()

foreach(name CommandPaletteDialog ShortcutsDialog)
    set_source_files_properties(qml/${name}.qml PROPERTIES QT_RESOURCE_ALIAS ${name}.qml)
endforeach()

qt_add_library(nodetool_commands STATIC)
qt_add_qml_module(nodetool_commands
    URI NodeTool.Commands
    CLASS_NAME NodeTool_CommandsPlugin
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/Commands
    QML_FILES
        qml/CommandPaletteDialog.qml
        qml/ShortcutsDialog.qml
    SOURCES
        src/CommandRegistry.h
        src/CommandRegistry.cpp
        src/CommandScore.h)

target_include_directories(nodetool_commands PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(nodetool_commands PUBLIC nodetool_ui_primitives Qt6::Core Qt6::Gui Qt6::Qml)

function(nodetool_use_commands target)
    nodetool_use_ui_primitives(${target})
    get_target_property(already_added ${target} NODETOOL_COMMANDS_PLUGIN_IMPORTED)
    if(already_added)
        return()
    endif()
    set(import_file "${CMAKE_CURRENT_BINARY_DIR}/${target}_commands_plugin_import.cpp")
    file(WRITE "${import_file}" "#include <QtQml/qqmlextensionplugin.h>\nQ_IMPORT_QML_PLUGIN(NodeTool_CommandsPlugin)\n")
    target_sources(${target} PRIVATE "${import_file}")
    target_link_libraries(${target} PRIVATE nodetool_commands nodetool_commandsplugin)
    set_property(TARGET ${target} PROPERTY NODETOOL_COMMANDS_PLUGIN_IMPORTED TRUE)
endfunction()

if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR AND BUILD_TESTING)
    find_package(Qt6 6.12 QUIET COMPONENTS Test QuickTest)
endif()
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR AND BUILD_TESTING AND TARGET Qt6::Test)
    qt_add_executable(tst_command_registry tests/tst_command_registry.cpp)
    target_link_libraries(tst_command_registry PRIVATE nodetool_commands Qt6::Test)
    add_test(NAME tst_command_registry COMMAND tst_command_registry)
    set_target_properties(tst_command_registry PROPERTIES WIN32_EXECUTABLE FALSE)
    set_tests_properties(tst_command_registry PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")

    if(TARGET Qt6::QuickTest)
        qt_add_executable(tst_command_dialogs_qml tests/tst_command_dialogs_qml.cpp)
        target_link_libraries(tst_command_dialogs_qml PRIVATE Qt6::QuickTest Qt6::Test Qt6::Quick)
        nodetool_use_commands(tst_command_dialogs_qml)
        add_test(NAME tst_command_dialogs_qml
            COMMAND tst_command_dialogs_qml -input ${CMAKE_CURRENT_SOURCE_DIR}/tests/qml)
        set_target_properties(tst_command_dialogs_qml PROPERTIES WIN32_EXECUTABLE FALSE)
        set_tests_properties(tst_command_dialogs_qml PROPERTIES
            ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
    endif()
endif()
